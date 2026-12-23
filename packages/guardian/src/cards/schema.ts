import { z } from "zod";

import {
  CardNetworkSchema,
  PurchaseChannelSchema,
  SpendCategorySchema,
} from "./categories";
import { normalizeMerchantName } from "./merchant";

/**
 * Schema for the card rewards config (`cards.yaml`).
 *
 * The file is written by hand, so amounts are in dollars with an explicit
 * `Usd` suffix. Parsing converts every amount to integer minor units (cents),
 * which is what the rest of the repo uses, so the engine never does float
 * arithmetic on money it got from a person.
 *
 * Objects are strict: an unknown key is an error, not silently ignored. That
 * catches typos (`baseRates:`) and keeps anything that is not a reward rule
 * (a card number, an expiry date) out of the file.
 */

export const CARDS_CONFIG_VERSION = 1;

/**
 * Card numbers have 13 to 19 digits and US bank routing numbers 9. Nothing in
 * this file needs 9 digits in a row (amounts top out at 8), so refuse any run
 * of 9 or more, spaced or dashed or not.
 */
export const LONG_DIGIT_RUN = /\d(?:[\s-]?\d){8,}/;

export const NUMBER_LIKE_MESSAGE =
  "Looks like it contains a card or account number. Only card names and reward rules belong in this file.";

const noLongDigits = (value: string) => !LONG_DIGIT_RUN.test(value);

const safeText = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine(noLongDigits, { message: NUMBER_LIKE_MESSAGE });

const IdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,63}$/,
    "Use lowercase letters, digits, '-' or '_' (max 64 characters).",
  )
  .refine(noLongDigits, { message: NUMBER_LIKE_MESSAGE });

/**
 * A dollar amount from the file, converted to whole cents. The parsed objects
 * rename every `...Usd` field to `...Minor`, so a field's name always says
 * which unit it holds.
 */
const UsdSchema = z
  .number()
  .min(0.01)
  .max(10_000_000)
  .transform((usd) => Math.round(usd * 100));

/** Points (or cents) earned per dollar. 2% cash back is `2`. */
const RateSchema = z.number().min(0).max(100);

const DateRangeShape = {
  validFrom: z.iso.date().optional(),
  validUntil: z.iso.date().optional(),
};

const checkDateRange = (
  value: { validFrom?: string; validUntil?: string },
  ctx: z.RefinementCtx,
) => {
  if (
    value.validFrom &&
    value.validUntil &&
    value.validFrom > value.validUntil
  ) {
    ctx.addIssue({
      code: "custom",
      message: "validFrom must be on or before validUntil.",
      path: ["validUntil"],
    });
  }
};

export const RewardCurrencySchema = z.strictObject({
  name: safeText(80),
  /** Your valuation of one point, in cents. Cash back is 1. */
  centsPerPoint: z.number().positive().max(10),
});

export const CapSchema = z
  .strictObject({
    /** Spend that earns the bonus rate before it drops, in dollars. */
    amountUsd: UsdSchema,
    period: z.enum(["month", "quarter", "year"]),
    /** Rate after the cap. Defaults to the card's base rate. */
    rateAfterCap: RateSchema.optional(),
  })
  .transform(({ amountUsd, ...cap }) => ({ ...cap, amountMinor: amountUsd }));

export const EarnRuleSchema = z
  .strictObject({
    id: IdSchema,
    label: safeText(120),
    rate: RateSchema,
    /** The rule applies when the merchant's category is one of these... */
    categories: z.array(SpendCategorySchema).max(30).optional(),
    /** ...or when the merchant is one of these merchant ids. */
    merchants: z.array(IdSchema).max(100).optional(),
    /** Merchants the issuer codes outside the category (e.g. superstores). */
    excludeMerchants: z.array(IdSchema).max(100).optional(),
    /** Limit to online or in-store purchases. Omit for both. */
    channels: z.array(PurchaseChannelSchema).min(1).optional(),
    cap: CapSchema.optional(),
    /** Rotating or opt-in bonuses: true when the issuer wants you to enroll. */
    requiresActivation: z.boolean().default(false),
    activated: z.boolean().default(false),
    ...DateRangeShape,
  })
  .superRefine((rule, ctx) => {
    if (!rule.categories?.length && !rule.merchants?.length) {
      ctx.addIssue({
        code: "custom",
        message: "A rule needs at least one category or merchant.",
        path: ["categories"],
      });
    }
    checkDateRange(rule, ctx);
  });

export const CardSchema = z.strictObject({
  id: IdSchema,
  name: safeText(80),
  issuer: safeText(80).optional(),
  network: CardNetworkSchema,
  /** Key into `currencies`. */
  currency: IdSchema,
  baseRate: RateSchema,
  rules: z.array(EarnRuleSchema).max(50).default([]),
  notes: safeText(500).optional(),
});

export const MerchantSchema = z.strictObject({
  id: IdSchema,
  names: z.array(safeText(80)).min(1).max(20),
  domains: z
    .array(
      z
        .string()
        .toLowerCase()
        .regex(
          /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/,
          "Use a bare domain like costco.com.",
        )
        .refine((domain) => !domain.startsWith("www."), {
          message: 'Leave off "www."; costco.com also covers www.costco.com.',
        })
        .refine(noLongDigits, { message: NUMBER_LIKE_MESSAGE }),
    )
    .max(20)
    .default([]),
  /** The category issuers usually code this merchant as. */
  category: SpendCategorySchema,
  /** Networks the merchant takes. Omit if it takes all of them. */
  acceptedNetworks: z.array(CardNetworkSchema).min(1).optional(),
  /** Narrower list for in-store purchases (Costco warehouses take only Visa). */
  acceptedNetworksInStore: z.array(CardNetworkSchema).min(1).optional(),
});

const OfferBaseShape = {
  id: IdSchema,
  cardId: IdSchema,
  merchant: IdSchema,
  label: safeText(160),
  minSpendUsd: UsdSchema.optional(),
  /** Card-linked offers must be added to the card before you pay. */
  activated: z.boolean(),
  ...DateRangeShape,
};

/**
 * Card-linked offers (Amex Offers, Chase Offers and the like). They pay on
 * top of the card's normal earn rate, as a statement credit or bonus points.
 */
export const OfferSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...OfferBaseShape,
      kind: z.literal("percent_back"),
      percent: z.number().positive().max(100),
      maxRewardUsd: UsdSchema.optional(),
    }),
    z.strictObject({
      ...OfferBaseShape,
      kind: z.literal("amount_back"),
      amountUsd: UsdSchema,
    }),
    z.strictObject({
      ...OfferBaseShape,
      kind: z.literal("bonus_points"),
      points: z.number().positive().max(1_000_000),
    }),
  ])
  .superRefine(checkDateRange)
  .transform((offer) => {
    const { minSpendUsd, ...rest } = offer;
    const base = { ...rest, minSpendMinor: minSpendUsd };
    switch (base.kind) {
      case "percent_back": {
        const { maxRewardUsd, ...percent } = base;
        return { ...percent, maxRewardMinor: maxRewardUsd };
      }
      case "amount_back": {
        const { amountUsd, ...amount } = base;
        return { ...amount, amountMinor: amountUsd };
      }
      case "bonus_points":
        return base;
    }
  });

export const CardsConfigSchema = z
  .strictObject({
    version: z.literal(CARDS_CONFIG_VERSION),
    /** Set to true in the example file so nobody mistakes it for real data. */
    example: z.boolean().default(false),
    currencies: z.record(IdSchema, RewardCurrencySchema),
    cards: z.array(CardSchema).max(50),
    merchants: z.array(MerchantSchema).max(2_000).default([]),
    offers: z.array(OfferSchema).max(500).default([]),
  })
  .superRefine((config, ctx) => {
    const duplicates = (ids: string[]) =>
      ids.filter((id, index) => ids.indexOf(id) !== index);

    config.merchants.forEach((merchant, index) => {
      const all = merchant.acceptedNetworks;
      const inStore = merchant.acceptedNetworksInStore;
      if (all && inStore?.some((network) => !all.includes(network))) {
        ctx.addIssue({
          code: "custom",
          message: `acceptedNetworksInStore for "${merchant.id}" lists a network missing from acceptedNetworks.`,
          path: ["merchants", index, "acceptedNetworksInStore"],
        });
      }
    });

    const nameOwners = new Map<string, string>();
    config.merchants.forEach((merchant, index) => {
      for (const name of merchant.names) {
        const key = normalizeMerchantName(name);
        const owner = nameOwners.get(key);
        if (owner && owner !== merchant.id) {
          ctx.addIssue({
            code: "custom",
            message: `Name "${name}" is listed for both "${owner}" and "${merchant.id}".`,
            path: ["merchants", index, "names"],
          });
        }
        nameOwners.set(key, merchant.id);
      }
    });

    const cardIds = config.cards.map((card) => card.id);
    const merchantIds = new Set(
      config.merchants.map((merchant) => merchant.id),
    );

    for (const id of duplicates(cardIds)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate card id "${id}".`,
        path: ["cards"],
      });
    }
    for (const id of duplicates(config.merchants.map((m) => m.id))) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate merchant id "${id}".`,
        path: ["merchants"],
      });
    }
    for (const id of duplicates(config.offers.map((o) => o.id))) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate offer id "${id}".`,
        path: ["offers"],
      });
    }

    const domainOwners = new Map<string, string>();
    config.merchants.forEach((merchant, index) => {
      for (const domain of merchant.domains) {
        const owner = domainOwners.get(domain);
        if (owner && owner !== merchant.id) {
          ctx.addIssue({
            code: "custom",
            message: `Domain "${domain}" is listed for both "${owner}" and "${merchant.id}".`,
            path: ["merchants", index, "domains"],
          });
        }
        domainOwners.set(domain, merchant.id);
      }
    });

    const checkMerchantRefs = (
      ids: string[] | undefined,
      path: (string | number)[],
    ) => {
      for (const id of ids ?? []) {
        if (!merchantIds.has(id)) {
          ctx.addIssue({
            code: "custom",
            message: `Unknown merchant id "${id}".`,
            path,
          });
        }
      }
    };

    config.cards.forEach((card, cardIndex) => {
      if (!Object.hasOwn(config.currencies, card.currency)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown currency "${card.currency}".`,
          path: ["cards", cardIndex, "currency"],
        });
      }
      for (const id of duplicates(card.rules.map((rule) => rule.id))) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate rule id "${id}" on card "${card.id}".`,
          path: ["cards", cardIndex, "rules"],
        });
      }
      card.rules.forEach((rule, ruleIndex) => {
        const base = ["cards", cardIndex, "rules", ruleIndex];
        checkMerchantRefs(rule.merchants, [...base, "merchants"]);
        checkMerchantRefs(rule.excludeMerchants, [...base, "excludeMerchants"]);
      });
    });

    config.offers.forEach((offer, index) => {
      if (!cardIds.includes(offer.cardId)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown card id "${offer.cardId}".`,
          path: ["offers", index, "cardId"],
        });
      }
      checkMerchantRefs([offer.merchant], ["offers", index, "merchant"]);
    });
  });

/** The config as written by hand (dollars). */
export type CardsConfigInput = z.input<typeof CardsConfigSchema>;
/** The config after parsing (cents, defaults filled in). */
export type CardsConfig = z.output<typeof CardsConfigSchema>;
export type Card = CardsConfig["cards"][number];
export type EarnRule = Card["rules"][number];
export type Merchant = CardsConfig["merchants"][number];
export type Offer = CardsConfig["offers"][number];
export type RewardCurrency = z.output<typeof RewardCurrencySchema>;
