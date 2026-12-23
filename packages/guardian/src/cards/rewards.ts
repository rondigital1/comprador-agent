import { z } from "zod";

import type { PurchaseChannel, SpendCategory } from "./categories";
import { resolveMerchant } from "./merchant";
import type { Card, CardsConfig, EarnRule, Merchant, Offer } from "./schema";

export type BestCardRequest = {
  /** A store name, domain or URL: "Costco", "costco.com", "https://...". */
  merchant: string;
  /** Overrides the category from the merchant directory when the caller knows better. */
  category?: SpendCategory;
  /** Purchase amount in cents. */
  amountMinor: number;
  channel?: PurchaseChannel;
  /** The purchase date as YYYY-MM-DD; decides which dated rules and offers are live. */
  asOf: string;
  /**
   * Spend already counted toward a capped bonus this period, in cents, keyed
   * by "cardId/ruleId". Missing keys are treated as 0 and reported.
   */
  capUsageMinor?: Readonly<Record<string, number>>;
};

export type EarnLine = {
  ruleId: string | null;
  label: string;
  amountMinor: number;
  rate: number;
  points: number;
};

export type OfferLine = {
  offerId: string;
  label: string;
  valueMinor: number;
};

export type CardRecommendation = {
  cardId: string;
  cardName: string;
  currency: string;
  /** Points (or cents, for cash back) earned from the card's earn rate. */
  points: number;
  /** Everything the purchase earns, in cents, at your point valuation. */
  valueMinor: number;
  /** valueMinor as a percentage of the purchase. */
  effectiveReturnPct: number;
  earn: EarnLine[];
  offers: OfferLine[];
  notes: string[];
};

export type ExcludedCard = { cardId: string; cardName: string; reason: string };

/** Something you could do before paying to earn more than the top pick. */
export type Opportunity = {
  cardId: string;
  cardName: string;
  action: string;
  extraValueMinor: number;
  /** An assumption behind extraValueMinor, if any. */
  note?: string;
};

export type BestCardResult = {
  merchant: {
    input: string;
    id: string | null;
    name: string | null;
    matchedBy: "domain" | "name" | null;
  };
  category: SpendCategory | null;
  categorySource: "caller" | "merchant_directory" | "unknown";
  amountMinor: number;
  asOf: string;
  best: CardRecommendation | null;
  ranked: CardRecommendation[];
  excluded: ExcludedCard[];
  opportunities: Opportunity[];
  notes: string[];
};

const isLive = (
  item: { validFrom?: string; validUntil?: string },
  asOf: string,
) =>
  (!item.validFrom || item.validFrom <= asOf) &&
  (!item.validUntil || asOf <= item.validUntil);

const pointsFor = (amountMinor: number, rate: number) =>
  (amountMinor / 100) * rate;

/** Code-point order, so ties never depend on the machine's locale. */
const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const round2 = (value: number) => Math.round(value * 100) / 100;

type RuleContext = {
  merchant: Merchant | null;
  category: SpendCategory | null;
  channel: PurchaseChannel | undefined;
  asOf: string;
};

/** Whether the rule covers this purchase, ignoring activation. */
function ruleCovers(
  rule: EarnRule,
  context: RuleContext,
): { covers: boolean; note?: string } {
  if (!isLive(rule, context.asOf)) {
    return { covers: false };
  }
  const merchantId = context.merchant?.id;
  if (merchantId && rule.excludeMerchants?.includes(merchantId)) {
    return { covers: false };
  }
  const byMerchant = Boolean(
    merchantId && rule.merchants?.includes(merchantId),
  );
  const byCategory = Boolean(
    context.category && rule.categories?.includes(context.category),
  );
  if (!byMerchant && !byCategory) {
    return { covers: false };
  }
  if (rule.channels) {
    if (!context.channel) {
      return {
        covers: false,
        note: `"${rule.label}" only counts for ${rule.channels.join(" or ")} purchases; pass a channel to use it.`,
      };
    }
    if (!rule.channels.includes(context.channel)) {
      return { covers: false };
    }
  }
  return { covers: true };
}

/**
 * Splits the purchase between the bonus rate and the after-cap rate. Returns
 * the earn lines plus a note when cap usage was assumed rather than given.
 */
function earnForRule(
  card: Card,
  rule: EarnRule,
  amountMinor: number,
  capUsageMinor: Readonly<Record<string, number>> | undefined,
): { lines: EarnLine[]; note?: string } {
  if (!rule.cap) {
    return {
      lines: [
        {
          ruleId: rule.id,
          label: rule.label,
          amountMinor,
          rate: rule.rate,
          points: pointsFor(amountMinor, rule.rate),
        },
      ],
    };
  }

  const key = `${card.id}/${rule.id}`;
  const known = capUsageMinor?.[key];
  const used = Math.max(0, known ?? 0);
  const remaining = Math.max(0, rule.cap.amountMinor - used);
  const bonusAmount = Math.min(amountMinor, remaining);
  const restAmount = amountMinor - bonusAmount;
  const afterRate = rule.cap.rateAfterCap ?? card.baseRate;

  const lines: EarnLine[] = [];
  if (bonusAmount > 0) {
    lines.push({
      ruleId: rule.id,
      label: rule.label,
      amountMinor: bonusAmount,
      rate: rule.rate,
      points: pointsFor(bonusAmount, rule.rate),
    });
  }
  if (restAmount > 0) {
    lines.push({
      ruleId: null,
      label: `${rule.label} (over the ${rule.cap.period}ly cap)`,
      amountMinor: restAmount,
      rate: afterRate,
      points: pointsFor(restAmount, afterRate),
    });
  }

  return {
    lines,
    note:
      known === undefined
        ? `Assumed nothing spent yet toward the ${rule.cap.period}ly cap on "${rule.label}".`
        : undefined,
  };
}

function offerValueMinor(
  offer: Offer,
  amountMinor: number,
  centsPerPoint: number,
): number {
  if (offer.minSpendMinor !== undefined && amountMinor < offer.minSpendMinor) {
    return 0;
  }
  switch (offer.kind) {
    case "percent_back": {
      const raw = (amountMinor * offer.percent) / 100;
      return offer.maxRewardMinor === undefined
        ? raw
        : Math.min(raw, offer.maxRewardMinor);
    }
    case "amount_back":
      return Math.min(offer.amountMinor, amountMinor);
    case "bonus_points":
      return offer.points * centsPerPoint;
  }
}

const offerSpendNote = (offer: Offer) =>
  offer.minSpendMinor === undefined
    ? undefined
    : `"${offer.label}" needs at least $${(offer.minSpendMinor / 100).toFixed(2)}.`;

function evaluateCard(
  card: Card,
  config: CardsConfig,
  context: RuleContext,
  request: BestCardRequest,
): { recommendation: CardRecommendation; opportunities: Opportunity[] } {
  const currency = Object.hasOwn(config.currencies, card.currency)
    ? config.currencies[card.currency]
    : undefined;
  if (!currency) {
    // The schema rejects this; guard anyway so a hand-built config can't crash the tool.
    throw new Error(
      `Card "${card.id}" uses unknown currency "${card.currency}".`,
    );
  }
  const cpp = currency.centsPerPoint;
  const notes: string[] = [];
  const opportunities: Opportunity[] = [];

  // Pick the single best rule the card gives this purchase. Issuers apply one
  // multiplier per purchase; bonus categories don't stack with each other.
  const baseLine: EarnLine = {
    ruleId: null,
    label: "Base rate",
    amountMinor: request.amountMinor,
    rate: card.baseRate,
    points: pointsFor(request.amountMinor, card.baseRate),
  };
  let bestEarn: { lines: EarnLine[]; points: number; note?: string } = {
    lines: [baseLine],
    points: baseLine.points,
  };

  // Only one rule applies per purchase, so only the best inactive one matters.
  let bestInactive: { rule: EarnRule; points: number; note?: string } | null =
    null;
  for (const rule of card.rules) {
    const coverage = ruleCovers(rule, context);
    if (coverage.note) {
      notes.push(coverage.note);
    }
    if (!coverage.covers) {
      continue;
    }

    const earned = earnForRule(
      card,
      rule,
      request.amountMinor,
      request.capUsageMinor,
    );
    const points = earned.lines.reduce((sum, line) => sum + line.points, 0);

    if (rule.requiresActivation && !rule.activated) {
      if (!bestInactive || points > bestInactive.points) {
        bestInactive = { rule, points, note: earned.note };
      }
      continue;
    }

    if (points > bestEarn.points) {
      bestEarn = { ...earned, points };
    }
  }
  if (bestEarn.note) {
    notes.push(bestEarn.note);
  }
  if (bestInactive) {
    const extra = (bestInactive.points - bestEarn.points) * cpp;
    if (extra > 0) {
      opportunities.push({
        cardId: card.id,
        cardName: card.name,
        action: `Activate "${bestInactive.rule.label}" on ${card.name}.`,
        extraValueMinor: Math.round(extra),
        ...(bestInactive.note ? { note: bestInactive.note } : {}),
      });
    }
  }

  const offerLines: OfferLine[] = [];
  if (context.merchant) {
    for (const offer of config.offers) {
      if (offer.cardId !== card.id || offer.merchant !== context.merchant.id) {
        continue;
      }
      if (!isLive(offer, request.asOf)) {
        continue;
      }
      const value = offerValueMinor(offer, request.amountMinor, cpp);
      if (value <= 0) {
        const note = offerSpendNote(offer);
        if (note) {
          notes.push(note);
        }
        continue;
      }
      if (!offer.activated) {
        opportunities.push({
          cardId: card.id,
          cardName: card.name,
          action: `Add the offer "${offer.label}" to ${card.name}.`,
          extraValueMinor: Math.round(value),
        });
        continue;
      }
      offerLines.push({
        offerId: offer.id,
        label: offer.label,
        valueMinor: Math.round(value),
      });
    }
  }

  const earnValue = bestEarn.points * cpp;
  const offerValue = offerLines.reduce((sum, line) => sum + line.valueMinor, 0);
  const valueMinor = Math.round(earnValue + offerValue);

  return {
    recommendation: {
      cardId: card.id,
      cardName: card.name,
      currency: currency.name,
      points: round2(bestEarn.points),
      valueMinor,
      effectiveReturnPct: round2((valueMinor / request.amountMinor) * 100),
      earn: bestEarn.lines.map((line) => ({
        ...line,
        points: round2(line.points),
      })),
      offers: offerLines,
      notes,
    },
    opportunities,
  };
}

/**
 * Keeps the steps that would make a card beat the top pick. A card's steps
 * add up (activating a bonus and adding an offer both count), so they're
 * judged together per card, then listed best card first.
 */
function worthwhileOpportunities(
  opportunities: Opportunity[],
  ranked: CardRecommendation[],
  bestValue: number,
): Opportunity[] {
  const byCard = new Map<string, Opportunity[]>();
  for (const opportunity of opportunities) {
    byCard.set(opportunity.cardId, [
      ...(byCard.get(opportunity.cardId) ?? []),
      opportunity,
    ]);
  }
  return [...byCard.entries()]
    .map(([cardId, steps]) => {
      const current =
        ranked.find((card) => card.cardId === cardId)?.valueMinor ?? 0;
      const extra = steps.reduce((sum, step) => sum + step.extraValueMinor, 0);
      return { cardId, steps, total: current + extra };
    })
    .filter(({ total }) => total > bestValue)
    .sort((a, b) => b.total - a.total || compareIds(a.cardId, b.cardId))
    .flatMap(({ steps }) => steps);
}

function checkAcceptance(
  merchant: Merchant | null,
  card: Card,
  channel: PurchaseChannel | undefined,
): { excludedReason?: string; note?: string } {
  if (!merchant) {
    return {};
  }
  const name = merchant.names[0];
  if (
    merchant.acceptedNetworks &&
    !merchant.acceptedNetworks.includes(card.network)
  ) {
    return { excludedReason: `${name} doesn't take ${card.network}.` };
  }
  const inStore = merchant.acceptedNetworksInStore;
  if (inStore && !inStore.includes(card.network)) {
    if (channel === "in_store") {
      return {
        excludedReason: `${name} doesn't take ${card.network} in store.`,
      };
    }
    if (!channel) {
      return {
        note: `${name} doesn't take ${card.network} in store; this only works online.`,
      };
    }
  }
  return {};
}

/**
 * Ranks the cards in the config for one purchase. Pure and deterministic:
 * same config and request, same answer. It reads nothing from the network
 * and never pays; it only says which card to use and why.
 */
export function bestCardForPurchase(
  config: CardsConfig,
  request: BestCardRequest,
): BestCardResult {
  if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0) {
    throw new RangeError(
      "amountMinor must be a positive whole number of cents.",
    );
  }
  if (!z.iso.date().safeParse(request.asOf).success) {
    throw new RangeError("asOf must be a date in YYYY-MM-DD form.");
  }
  for (const [key, used] of Object.entries(request.capUsageMinor ?? {})) {
    if (!Number.isFinite(used) || used < 0) {
      throw new RangeError(
        `capUsageMinor["${key}"] must be a number of cents, 0 or more.`,
      );
    }
  }

  const match = resolveMerchant(request.merchant, config.merchants);
  const merchant = match?.merchant ?? null;
  const category = request.category ?? merchant?.category ?? null;
  const categorySource = request.category
    ? "caller"
    : merchant
      ? "merchant_directory"
      : "unknown";

  const notes: string[] = [];
  if (config.example) {
    notes.push(
      "This answer uses the example card config, not your real cards. Point COMPRADOR_CARDS_CONFIG at your own cards.yaml.",
    );
  }
  if (!merchant) {
    notes.push(
      category
        ? `"${request.merchant}" isn't in the merchant directory; used the category you gave.`
        : `"${request.merchant}" isn't in the merchant directory and no category was given, so only base rates and merchant-free rules count.`,
    );
  }
  if (merchant && request.category && request.category !== merchant.category) {
    notes.push(
      `You said ${request.category}, but issuers usually code ${merchant.names[0]} as ${merchant.category}. The bonus may not apply.`,
    );
  }

  const context: RuleContext = {
    merchant,
    category,
    channel: request.channel,
    asOf: request.asOf,
  };
  const ranked: CardRecommendation[] = [];
  const excluded: ExcludedCard[] = [];
  const opportunities: Opportunity[] = [];

  for (const card of config.cards) {
    const acceptance = checkAcceptance(merchant, card, request.channel);
    if (acceptance.excludedReason) {
      excluded.push({
        cardId: card.id,
        cardName: card.name,
        reason: acceptance.excludedReason,
      });
      continue;
    }
    const evaluated = evaluateCard(card, config, context, request);
    if (acceptance.note) {
      evaluated.recommendation.notes.push(acceptance.note);
    }
    ranked.push(evaluated.recommendation);
    opportunities.push(...evaluated.opportunities);
  }

  // Equal value: the card id decides (plain code-point order), so the
  // answer never depends on how many caveats a card happens to carry.
  ranked.sort(
    (a, b) => b.valueMinor - a.valueMinor || compareIds(a.cardId, b.cardId),
  );

  const best = ranked[0] ?? null;
  const worthIt = worthwhileOpportunities(
    opportunities,
    ranked,
    best?.valueMinor ?? 0,
  );

  const cappedKeys = new Set(
    config.cards.flatMap((card) =>
      card.rules
        .filter((rule) => rule.cap)
        .map((rule) => `${card.id}/${rule.id}`),
    ),
  );
  const ignored = Object.keys(request.capUsageMinor ?? {}).filter(
    (key) => !cappedKeys.has(key),
  );
  if (ignored.length > 0) {
    const shown = ignored
      .slice(0, 10)
      .map((key) => `"${key}"`)
      .join(", ");
    const more = ignored.length > 10 ? ` and ${ignored.length - 10} more` : "";
    notes.push(
      `Cap usage for ${shown}${more} was ignored: no capped rule has that card/rule id.`,
    );
  }

  if (!best) {
    notes.push("No card in the config can be used here.");
  }

  return {
    merchant: {
      input: request.merchant,
      id: merchant?.id ?? null,
      name: merchant?.names[0] ?? null,
      matchedBy: match?.matchedBy ?? null,
    },
    category,
    categorySource,
    amountMinor: request.amountMinor,
    asOf: request.asOf,
    best,
    ranked,
    excluded,
    opportunities: worthIt,
    notes,
  };
}
