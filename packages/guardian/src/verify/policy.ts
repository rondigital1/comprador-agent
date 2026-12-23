import {
  isComparable,
  matchOffer,
  normalizeGtin,
  normalizeMpn,
  parseCondition,
} from "./identity";
import type { SaleCheck } from "./price-log";
import { titleTokens, usd } from "./text";
import type { DomainAge, KnownStore } from "./trust";
import type {
  CheckStatus,
  Condition,
  Confidence,
  MatchStrength,
  ProductFacts,
  SourceRef,
  StoreOffer,
  VerifyDecision,
} from "./types";

/**
 * The policy engine: a pure function from typed facts to a verdict.
 *
 * No model, no network, no clock (time is passed in). Every block and every
 * recommendation is a rule here with a code, so it can be unit-tested,
 * versioned, and explained line by line. A language model may phrase the
 * answer for you afterwards, but it never makes the call.
 */

export const POLICY_VERSION = "2026-12-23.1";

export type PolicyRules = {
  /** Buy elsewhere only when it saves at least this much, in cents... */
  minSavingsMinor: number;
  /** ...and at least this share of the total here. */
  minSavingsPct: number;
  /** Added to an alternative whose shipping cost is unknown, so it has to win by more. */
  unknownShippingAllowanceMinor: number;
  /** Block when the price is below this share of the median comparable price. */
  tooGoodRatio: number;
  /** Distinct stores needed before the too-good test runs. */
  tooGoodMinStores: number;
  /** Block stores whose domain was registered fewer than this many days ago. */
  youngDomainBlockDays: number;
  /** Warn below this domain age. */
  youngDomainWarnDays: number;
  /** A page price this far from the price you saw is reported (share of price). */
  priceMismatchPct: number;
};

export const DEFAULT_POLICY_RULES: PolicyRules = {
  minSavingsMinor: 500,
  minSavingsPct: 0.03,
  unknownShippingAllowanceMinor: 1_000,
  tooGoodRatio: 0.5,
  tooGoodMinStores: 3,
  youngDomainBlockDays: 90,
  youngDomainWarnDays: 365,
  priceMismatchPct: 0.01,
};

export type CardPick = {
  cardName: string;
  valueMinor: number;
  effectiveReturnPct: number;
};

export type PolicyInput = {
  request: {
    url: string;
    priceSeenMinor: number;
    quantity: number;
    expected: {
      condition: Condition;
      gtin?: string;
      mpn?: string;
      variant?: string;
      seller?: string;
    };
    /** Sales tax rate for your ship-to address, as a percent. Null: not estimated. */
    taxRatePct: number | null;
  };
  host: string;
  page: ProductFacts | null;
  pageError: string | null;
  offers: StoreOffer[];
  sources: { source: string; status: string; message?: string }[];
  sale: SaleCheck | null;
  store: {
    known: KnownStore | null;
    lookAlike: KnownStore | null;
    domainAge: DomainAge | null;
    onlyRiskyPayment: boolean;
  };
  /** Known stores, to decide which alternatives are trustworthy enough to recommend. */
  isTrustedStore: (offer: StoreOffer) => boolean;
  /** Best card for a store and an amount, from the best-card module. Null when no card applies. */
  bestCard: (merchant: string, amountMinor: number) => CardPick | null;
  now: Date;
  rules?: PolicyRules;
};

export type ReasonSeverity = "block" | "warn" | "info";

export type Reason = {
  code: string;
  severity: ReasonSeverity;
  message: string;
};

export type LandedTotal = {
  storeName: string;
  url: string | null;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  /** null when the store didn't say. */
  shippingMinor: number | null;
  /** null when no tax rate was given. Always an estimate. */
  taxMinor: number | null;
  totalMinor: number;
  /** True when shipping or tax is missing from totalMinor. */
  partial: boolean;
  card: CardPick | null;
  /** totalMinor minus what the best card earns back. */
  netMinor: number;
};

export type Alternative = LandedTotal & {
  match: { strength: MatchStrength; reason: string };
  condition: Condition | null;
  trusted: boolean;
  /** Positive when cheaper than here, after card rewards and the shipping allowance. */
  savingsMinor: number;
  source: SourceRef;
};

export type Check = { name: string; status: CheckStatus; detail: string };

export type Verdict = {
  decision: VerifyDecision;
  confidence: Confidence;
  headline: string;
  reasons: Reason[];
  product: {
    title: string | null;
    brand: string | null;
    gtin: string | null;
    mpn: string | null;
    variant: string | null;
    condition: Condition | null;
    seller: string | null;
    pagePriceMinor: number | null;
  };
  here: LandedTotal;
  bestAlternative: Alternative | null;
  alternatives: Alternative[];
  sale: SaleCheck | null;
  checks: Check[];
  notChecked: string[];
  policyVersion: string;
};

const DAY_MS = 86_400_000;
const REFURB_WORDS =
  /\b(refurbished|renewed|reconditioned|pre-?owned|open[- ]box|used)\b/i;

function landed(input: {
  storeName: string;
  url: string | null;
  unitPriceMinor: number;
  quantity: number;
  shippingMinor: number | null;
  taxRatePct: number | null;
  merchantForCard: string;
  bestCard: PolicyInput["bestCard"];
}): LandedTotal {
  const subtotalMinor = input.unitPriceMinor * input.quantity;
  // Tax on goods only; whether shipping is taxed varies by state.
  const taxMinor =
    input.taxRatePct === null
      ? null
      : Math.round((subtotalMinor * input.taxRatePct) / 100);
  const totalMinor =
    subtotalMinor + (input.shippingMinor ?? 0) + (taxMinor ?? 0);
  const card = input.bestCard(input.merchantForCard, totalMinor);
  return {
    storeName: input.storeName,
    url: input.url,
    unitPriceMinor: input.unitPriceMinor,
    quantity: input.quantity,
    subtotalMinor,
    shippingMinor: input.shippingMinor,
    taxMinor,
    totalMinor,
    partial: input.shippingMinor === null || taxMinor === null,
    card,
    netMinor: totalMinor - (card?.valueMinor ?? 0),
  };
}

const medianOf = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function decide(input: PolicyInput): Verdict {
  const rules = input.rules ?? DEFAULT_POLICY_RULES;
  const { request, page } = input;
  const reasons: Reason[] = [];
  const checks: Check[] = [];
  const notChecked: string[] = [];
  const add = (severity: ReasonSeverity, code: string, message: string) =>
    reasons.push({ code, severity, message });

  const storeName = input.store.known?.name ?? input.host;

  // --- The page itself -----------------------------------------------------
  if (!page) {
    add(
      "warn",
      "page_unreadable",
      `I couldn't read the product page${input.pageError ? `: ${input.pageError}` : "."}`,
    );
    checks.push({
      name: "product page",
      status: "failed",
      detail: input.pageError ?? "not read",
    });
  } else if (page.extractedFrom.length === 0) {
    add(
      "warn",
      "no_structured_data",
      "The page has no machine-readable product data, so the exact item couldn't be confirmed.",
    );
    checks.push({
      name: "product page",
      status: "warning",
      detail: "no structured product data",
    });
  } else {
    checks.push({
      name: "product page",
      status: "passed",
      detail: `read from ${page.extractedFrom.join(" and ")}`,
    });
  }

  if (page?.currency && page.currency !== "USD") {
    add(
      "warn",
      "currency",
      `The page prices this in ${page.currency}, so dollar comparisons were skipped.`,
    );
  }
  const usdOk = !page?.currency || page.currency === "USD";

  // --- Price binding -------------------------------------------------------
  if (page?.priceMinor != null) {
    const diff = Math.abs(page.priceMinor - request.priceSeenMinor);
    if (diff > Math.max(50, request.priceSeenMinor * rules.priceMismatchPct)) {
      add(
        "warn",
        "price_mismatch",
        `The page lists ${usd(page.priceMinor)}, not the ${usd(request.priceSeenMinor)} you saw. A member, cart or variant price can explain it; check before paying.`,
      );
      checks.push({
        name: "price matches page",
        status: "warning",
        detail: `${usd(page.priceMinor)} on page`,
      });
    } else {
      checks.push({
        name: "price matches page",
        status: "passed",
        detail: `${usd(page.priceMinor)} on page`,
      });
    }
    if (page.offerCount > 1) {
      add(
        "info",
        "several_offers",
        `The page lists ${page.offerCount} offers; I compared the one for this link, or the cheapest.`,
      );
    }
  } else if (page) {
    checks.push({
      name: "price matches page",
      status: "not_checked",
      detail: "the page doesn't state a readable price",
    });
  }

  // --- Exact item: condition, identifiers, variant, seller -----------------
  const expected = request.expected;
  if (page) {
    const titleSaysUsed = page.title ? REFURB_WORDS.exec(page.title) : null;
    const titleCondition = titleSaysUsed
      ? parseCondition(titleSaysUsed[0])
      : null;
    const condition = page.condition;
    if (condition && condition !== expected.condition) {
      add(
        "block",
        "condition_mismatch",
        `The listing is ${condition}, not ${expected.condition}.`,
      );
      checks.push({ name: "condition", status: "failed", detail: condition });
    } else if (titleCondition && titleCondition !== expected.condition) {
      // Marked new in the data, but the title says renewed/refurbished/open box.
      add(
        "block",
        "condition_conflict",
        `The title says "${titleSaysUsed![0]}" though the listing data says ${condition ?? "nothing"}.`,
      );
      checks.push({
        name: "condition",
        status: "failed",
        detail: `title says ${titleSaysUsed![0]}`,
      });
    } else if (!condition) {
      add("warn", "condition_unknown", "The page doesn't state the condition.");
      checks.push({
        name: "condition",
        status: "warning",
        detail: "not stated",
      });
    } else {
      checks.push({ name: "condition", status: "passed", detail: condition });
    }

    const expectedGtin = normalizeGtin(expected.gtin);
    const pageGtin = normalizeGtin(page.gtin);
    if (expected.gtin && !expectedGtin) {
      add(
        "warn",
        "expected_gtin_invalid",
        "The UPC/EAN you gave isn't valid, so it wasn't compared.",
      );
    } else if (expectedGtin && pageGtin && expectedGtin !== pageGtin) {
      add(
        "block",
        "gtin_mismatch",
        "The page's UPC/EAN is a different item from the one you asked for.",
      );
      checks.push({
        name: "exact item",
        status: "failed",
        detail: "different UPC/EAN",
      });
    }
    const expectedMpn = normalizeMpn(expected.mpn);
    const pageMpn = normalizeMpn(page.mpn);
    if (expectedMpn && pageMpn && expectedMpn !== pageMpn) {
      add(
        "block",
        "mpn_mismatch",
        `The page's model number is ${page.mpn}, not ${expected.mpn}.`,
      );
      checks.push({
        name: "exact item",
        status: "failed",
        detail: "different model number",
      });
    }
    if (!checks.some((check) => check.name === "exact item")) {
      const confirmed = (expectedGtin && pageGtin) || (expectedMpn && pageMpn);
      checks.push({
        name: "exact item",
        status: confirmed
          ? "passed"
          : pageGtin || pageMpn
            ? "passed"
            : "warning",
        detail: confirmed
          ? "matches the identifier you gave"
          : pageGtin
            ? "page has a valid UPC/EAN"
            : pageMpn
              ? "page has a model number"
              : "no UPC/EAN or model number on the page",
      });
      if (!pageGtin && !pageMpn) {
        add(
          "warn",
          "no_identifier",
          "The page has no UPC/EAN or model number, so other stores were matched by title only.",
        );
      }
    }

    if (expected.variant) {
      const have = new Set(
        titleTokens(
          [page.title, page.variant, page.sku].filter(Boolean).join(" "),
        ),
      );
      const missing = titleTokens(expected.variant).filter(
        (token) => !have.has(token),
      );
      if (missing.length > 0) {
        add(
          "warn",
          "variant_unconfirmed",
          `I couldn't find "${missing.join(" ")}" in the listing; check the selected options.`,
        );
        checks.push({
          name: "variant",
          status: "warning",
          detail: `missing: ${missing.join(", ")}`,
        });
      } else {
        checks.push({
          name: "variant",
          status: "passed",
          detail: "all words found",
        });
      }
    }

    const seller = page.sellerName;
    const sellerIsStore = (name: string) => {
      const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
      const s = storeName.toLowerCase().replace(/[^a-z0-9]/g, "");
      return (
        n.includes(s) ||
        s.includes(n) ||
        n.includes(input.host.split(".")[0]!.replace(/-/g, ""))
      );
    };
    if (
      expected.seller &&
      seller &&
      !titleTokens(seller)
        .join(" ")
        .includes(titleTokens(expected.seller).join(" "))
    ) {
      add(
        "block",
        "seller_mismatch",
        `It's sold by "${seller}", not ${expected.seller}.`,
      );
      checks.push({ name: "seller", status: "failed", detail: seller });
    } else if (seller && !sellerIsStore(seller)) {
      add(
        input.store.known?.marketplace ? "warn" : "info",
        "third_party_seller",
        `It's sold by "${seller}", a third-party seller on ${storeName}. Returns and warranty may differ.`,
      );
      checks.push({
        name: "seller",
        status: "warning",
        detail: `third party: ${seller}`,
      });
    } else if (seller) {
      checks.push({ name: "seller", status: "passed", detail: seller });
    } else {
      checks.push({
        name: "seller",
        status: input.store.known?.marketplace ? "warning" : "not_checked",
        detail: "not stated",
      });
      if (input.store.known?.marketplace) {
        add(
          "warn",
          "seller_unknown",
          `${storeName} has third-party sellers and the page doesn't say who sells this one.`,
        );
      }
    }

    if (page.availability === "out_of_stock") {
      add("warn", "out_of_stock", "The page says it's out of stock.");
    } else if (page.availability === "preorder") {
      add("info", "preorder", "It's a preorder or backorder.");
    }
  }

  // --- Store trust ---------------------------------------------------------
  if (input.store.lookAlike) {
    add(
      "block",
      "look_alike_domain",
      `${input.host} looks like an imitation of ${input.store.lookAlike.name}.`,
    );
    checks.push({
      name: "store",
      status: "failed",
      detail: `look-alike of ${input.store.lookAlike.name}`,
    });
  } else if (input.store.known) {
    checks.push({
      name: "store",
      status: "passed",
      detail: `${input.store.known.name}'s own domain`,
    });
  } else {
    const age = input.store.domainAge;
    const days = age?.registeredAt
      ? Math.floor(
          (input.now.getTime() - Date.parse(age.registeredAt)) / DAY_MS,
        )
      : null;
    if (days !== null && days < rules.youngDomainBlockDays) {
      add(
        "block",
        "young_domain",
        `${input.host} was registered ${days} days ago. New shops selling below market are the commonest scam.`,
      );
      checks.push({
        name: "store",
        status: "failed",
        detail: `domain ${days} days old`,
      });
    } else if (days !== null && days < rules.youngDomainWarnDays) {
      add(
        "warn",
        "young_domain",
        `${input.host} is under a year old (${days} days).`,
      );
      checks.push({
        name: "store",
        status: "warning",
        detail: `domain ${days} days old`,
      });
    } else if (days !== null) {
      add(
        "info",
        "unknown_store",
        `${input.host} isn't a store I know; its domain is ${Math.floor(days / 365)}+ years old.`,
      );
      checks.push({
        name: "store",
        status: "passed",
        detail: `domain ${Math.floor(days / 365)}+ years old`,
      });
    } else {
      add(
        "warn",
        "unknown_store",
        `${input.host} isn't a store I know, and I couldn't read its registration date.`,
      );
      checks.push({
        name: "store",
        status: "warning",
        detail: "unknown store, age not found",
      });
    }
  }
  if (input.store.onlyRiskyPayment) {
    add(
      "block",
      "risky_payment",
      "The store only lists payment methods with no buyer protection (wire, crypto, gift cards, Zelle and the like).",
    );
  }

  // --- Landed totals -------------------------------------------------------
  const here = landed({
    storeName,
    url: request.url,
    unitPriceMinor: request.priceSeenMinor,
    quantity: request.quantity,
    shippingMinor: page?.shippingMinor ?? null,
    taxRatePct: request.taxRatePct,
    merchantForCard: request.url,
    bestCard: input.bestCard,
  });
  if (request.taxRatePct === null) {
    notChecked.push(
      "Sales tax (set taxRatePct or COMPRADOR_TAX_RATE_PCT for landed totals).",
    );
  }
  if (here.shippingMinor === null) {
    notChecked.push("Shipping here: the page doesn't state it.");
  }

  // --- Alternatives --------------------------------------------------------
  const alternatives: Alternative[] = [];
  if (page && usdOk) {
    for (const offer of input.offers) {
      if (offer.host && offer.host === input.host) continue;
      const match = matchOffer(page, offer);
      const total = landed({
        storeName: offer.storeName,
        url: offer.url,
        unitPriceMinor: offer.priceMinor,
        quantity: request.quantity,
        shippingMinor: offer.shippingMinor,
        taxRatePct: request.taxRatePct,
        merchantForCard: offer.host ?? offer.storeName,
        bestCard: input.bestCard,
      });
      const allowance =
        offer.shippingMinor === null ? rules.unknownShippingAllowanceMinor : 0;
      // Compare like with like: if here has no shipping figure, don't let a
      // store that states shipping lose just for being honest.
      const hereShipping =
        here.shippingMinor === null ? (offer.shippingMinor ?? 0) : 0;
      alternatives.push({
        ...total,
        match,
        condition: offer.condition,
        trusted: input.isTrustedStore(offer),
        savingsMinor:
          here.netMinor + hereShipping - (total.netMinor + allowance),
        source: offer.source,
      });
    }
  }
  alternatives.sort((a, b) => b.savingsMinor - a.savingsMinor);

  const comparable = alternatives.filter(
    (alt) =>
      isComparable(alt.match.strength) &&
      (alt.condition === null || alt.condition === expected.condition),
  );
  const recommendable = comparable.filter((alt) => alt.trusted);
  const threshold = Math.max(
    rules.minSavingsMinor,
    Math.round(here.totalMinor * rules.minSavingsPct),
  );
  const bestAlternative =
    recommendable.find((alt) => alt.savingsMinor >= threshold) ?? null;

  const ran = input.sources.filter(
    (s) => s.status === "ok" || s.status === "no_results",
  );
  for (const source of input.sources) {
    if (source.status === "not_configured" || source.status === "error") {
      notChecked.push(`${source.source}: ${source.message ?? source.status}`);
    }
  }
  checks.push({
    name: "other stores",
    status:
      ran.length === 0
        ? "not_checked"
        : comparable.length > 0
          ? "passed"
          : "warning",
    detail:
      ran.length === 0
        ? "no price source ran"
        : `${comparable.length} matching offer${comparable.length === 1 ? "" : "s"} from ${ran.map((s) => s.source).join(", ")}`,
  });

  // Too good to be true: well below the median of several stores.
  const comparableStores = new Map<string, number>();
  for (const alt of comparable) {
    const key = alt.storeName.toLowerCase();
    comparableStores.set(
      key,
      Math.min(comparableStores.get(key) ?? Infinity, alt.unitPriceMinor),
    );
  }
  if (comparableStores.size >= rules.tooGoodMinStores) {
    const median = medianOf([...comparableStores.values()]);
    if (request.priceSeenMinor < median * rules.tooGoodRatio) {
      add(
        "block",
        "too_good_to_be_true",
        `${usd(request.priceSeenMinor)} is less than half the ${usd(Math.round(median))} median at ${comparableStores.size} other stores.`,
      );
    }
  }

  // --- Real-sale test ------------------------------------------------------
  const sale = input.sale;
  if (!sale || sale.status === "insufficient_history") {
    checks.push({
      name: "real sale",
      status: "not_checked",
      detail: sale
        ? `${sale.observationCount} past observations over ${sale.spanDays} days; need more`
        : "no history",
    });
    notChecked.push(
      "Price history: your log doesn't have enough past prices for this item yet. It grows with each check.",
    );
  } else {
    if (sale.status === "above_usual") {
      add(
        "warn",
        "above_usual_price",
        `${usd(request.priceSeenMinor)} is above the ${usd(sale.medianMinor!)} median of the last ${sale.windowDays} days (low ${usd(sale.lowMinor!)}).`,
      );
    } else if (sale.status === "good_price") {
      add(
        "info",
        "good_price",
        `It's at or near the ${sale.windowDays}-day low of ${usd(sale.lowMinor!)}.`,
      );
    }
    checks.push({
      name: "real sale",
      status: sale.status === "above_usual" ? "warning" : "passed",
      detail: `${sale.observationCount} prices over ${sale.spanDays} days, median ${usd(sale.medianMinor!)}`,
    });
  }
  if (
    sale?.claimedWasPriceSeen === false &&
    page?.claimedWasPriceMinor != null
  ) {
    add(
      "warn",
      "fake_was_price",
      `The "was ${usd(page.claimedWasPriceMinor)}" price doesn't appear in your log for this store, so the discount may be inflated.`,
    );
  }

  notChecked.push(
    "Coupon codes, shopping-portal cashback and card-linked offers on these stores (later phases).",
    "Member-only prices and cart-level fees.",
  );

  // --- Decision ------------------------------------------------------------
  const blocks = reasons.filter((reason) => reason.severity === "block");
  let decision: VerifyDecision;
  let headline: string;
  if (blocks.length > 0) {
    decision = "block";
    headline = `Don't buy this: ${blocks[0]!.message}`;
  } else if (bestAlternative) {
    decision = "buy_elsewhere";
    headline = `${bestAlternative.storeName} is ${usd(bestAlternative.savingsMinor)} cheaper after card rewards.`;
  } else if (!page) {
    decision = "wait";
    headline =
      "I couldn't verify this listing; check again or give me the UPC.";
  } else if (
    reasons.some(
      (r) => r.code === "above_usual_price" || r.code === "out_of_stock",
    )
  ) {
    decision = "wait";
    headline =
      reasons.find((r) => r.code === "above_usual_price")?.message ??
      "It's out of stock here and no other store beats it.";
  } else {
    decision = "buy_here";
    headline = here.card
      ? `Buy here with ${here.card.cardName}; nothing checked beats ${usd(here.netMinor)} net.`
      : `Buy here; nothing checked beats ${usd(here.totalMinor)}.`;
  }

  // --- Confidence ----------------------------------------------------------
  const hasIdentity = !!(
    page &&
    (normalizeGtin(page.gtin) || normalizeMpn(page.mpn))
  );
  let confidence: Confidence;
  if (
    decision === "block" &&
    blocks.some((b) =>
      [
        "look_alike_domain",
        "young_domain",
        "risky_payment",
        "condition_mismatch",
        "gtin_mismatch",
        "mpn_mismatch",
      ].includes(b.code),
    )
  ) {
    confidence = "high";
  } else if (!page || page.extractedFrom.length === 0 || ran.length === 0) {
    confidence = "low";
  } else if (
    hasIdentity &&
    page.condition &&
    page.extractedFrom.includes("json-ld") &&
    (input.store.known || input.store.domainAge?.registeredAt)
  ) {
    confidence = reasons.some((r) => r.severity === "warn") ? "medium" : "high";
  } else {
    confidence = "medium";
  }

  return {
    decision,
    confidence,
    headline,
    reasons,
    product: {
      title: page?.title ?? null,
      brand: page?.brand ?? null,
      gtin: page?.gtin ?? null,
      mpn: page?.mpn ?? null,
      variant: page?.variant ?? null,
      condition: page?.condition ?? null,
      seller: page?.sellerName ?? null,
      pagePriceMinor: page?.priceMinor ?? null,
    },
    here,
    bestAlternative,
    alternatives: alternatives.slice(0, 10),
    sale,
    checks,
    notChecked,
    policyVersion: POLICY_VERSION,
  };
}
