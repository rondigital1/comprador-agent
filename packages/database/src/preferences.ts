import {
  EMPTY_SHOPPER_FACTS,
  PREFERENCE_ATTRIBUTES,
  ProductAttributesSchema,
  ShopperFactsSchema,
  categoryGroupOf,
  isValidAttributeValue,
  projectTraitWeights,
  type CategoryGroup,
  type LearnedTrait,
  type PreferenceAttribute,
  type PreferenceRule,
  type PreferenceSignal,
  type ResolvedPreferences,
  type ShopperFacts,
} from "@casero/core";
import { z } from "zod";

import { Prisma, type PrismaClient } from "./generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/** Upper bound on signals replayed per group; far above single-owner use. */
const MAX_REPLAYED_SIGNALS = 5_000;

// ---------------------------------------------------------------------------
// Row <-> domain codecs
// ---------------------------------------------------------------------------

const ReasonsSchema = z.array(z.enum(PREFERENCE_ATTRIBUTES)).max(6);

const SignalPayloadSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.enum(["MORE_LIKE_THIS", "NOT_FOR_ME"]),
    title: z.string().max(240).optional(),
    product: ProductAttributesSchema,
    reasons: ReasonsSchema,
  }),
  z.object({
    type: z.literal("PURCHASED"),
    title: z.string().max(240).optional(),
    product: ProductAttributesSchema,
  }),
  z.object({
    type: z.literal("PAIRWISE"),
    winner: ProductAttributesSchema,
    loser: ProductAttributesSchema,
    reasons: ReasonsSchema,
  }),
]);

/** Returns null for payloads written by an older or unknown schema. */
export function parseSignalPayload(payload: unknown): PreferenceSignal | null {
  const parsed = SignalPayloadSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

type ProfileRow = {
  sizes: unknown;
  memberships: string[];
  preferBrands: string[];
  avoidBrands: string[];
  country: string;
  region: string | null;
  postalCode: string | null;
  requiresFreeReturns: boolean;
};

export function shopperFactsFromRow(row: ProfileRow | null): ShopperFacts {
  if (!row) return EMPTY_SHOPPER_FACTS;
  const sizes = ShopperFactsSchema.shape.sizes.safeParse(row.sizes);
  const parsed = ShopperFactsSchema.safeParse({
    sizes: sizes.success ? sizes.data : EMPTY_SHOPPER_FACTS.sizes,
    memberships: row.memberships,
    preferBrands: row.preferBrands,
    avoidBrands: row.avoidBrands,
    country: row.country,
    region: row.region,
    postalCode: row.postalCode,
    requiresFreeReturns: row.requiresFreeReturns,
  });
  return parsed.success ? parsed.data : EMPTY_SHOPPER_FACTS;
}

type TraitRow = {
  group: CategoryGroup;
  attribute: string;
  value: string;
  weight: number;
  evidenceCount: number;
  rule: PreferenceRule;
  source: "STATED" | "INFERRED";
};

const isAttribute = (value: string): value is PreferenceAttribute =>
  (PREFERENCE_ATTRIBUTES as readonly string[]).includes(value);

export function learnedTraitFromRow(row: TraitRow): LearnedTrait | null {
  if (!isAttribute(row.attribute)) return null;
  if (!isValidAttributeValue(row.attribute, row.value)) return null;
  return { ...row, attribute: row.attribute };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The shopper's facts and traits, or null when nothing has been recorded. */
export async function loadResolvedPreferences(
  db: Db,
  userId: string,
): Promise<ResolvedPreferences | null> {
  const [profile, traits] = await Promise.all([
    db.shopperProfile.findUnique({ where: { userId } }),
    db.preferenceTrait.findMany({ where: { userId } }),
  ]);
  if (!profile && traits.length === 0) return null;
  return {
    facts: shopperFactsFromRow(profile),
    traits: traits
      .map(learnedTraitFromRow)
      .filter((trait): trait is LearnedTrait => trait !== null),
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function saveShopperFacts(
  db: Db,
  userId: string,
  facts: ShopperFacts,
) {
  const data = {
    sizes: facts.sizes,
    memberships: facts.memberships,
    preferBrands: facts.preferBrands,
    avoidBrands: facts.avoidBrands,
    country: facts.country,
    region: facts.region,
    postalCode: facts.postalCode,
    requiresFreeReturns: facts.requiresFreeReturns,
  };
  await db.shopperProfile.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}

/**
 * Replays the group's signal log into PreferenceTrait rows. Rules the user set
 * (MUST / IGNORE) survive even when no signal supports the trait any more.
 */
export async function rebuildPreferenceTraits(
  db: Db,
  userId: string,
  group: CategoryGroup,
) {
  const signals = await db.preferenceSignal.findMany({
    where: { userId, group },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_REPLAYED_SIGNALS,
    select: { payload: true },
  });
  const projected = projectTraitWeights(
    signals
      .map(({ payload }) => parseSignalPayload(payload))
      .filter((signal): signal is PreferenceSignal => signal !== null),
  ).filter((trait) => trait.group === group);

  const existing = await db.preferenceTrait.findMany({
    where: { userId, group },
  });
  const keyOf = (trait: { attribute: string; value: string }) =>
    `${trait.attribute}:${trait.value}`;
  const projectedKeys = new Set(projected.map(keyOf));

  for (const trait of projected) {
    await db.preferenceTrait.upsert({
      where: {
        userId_group_attribute_value: {
          userId,
          group,
          attribute: trait.attribute,
          value: trait.value,
        },
      },
      create: {
        userId,
        group,
        attribute: trait.attribute,
        value: trait.value,
        weight: trait.weight,
        evidenceCount: trait.evidenceCount,
      },
      update: { weight: trait.weight, evidenceCount: trait.evidenceCount },
    });
  }

  const orphaned = existing.filter((trait) => !projectedKeys.has(keyOf(trait)));
  const removable = orphaned
    .filter((trait) => trait.rule === "PREFER")
    .map(({ id }) => id);
  if (removable.length > 0) {
    await db.preferenceTrait.deleteMany({ where: { id: { in: removable } } });
  }
  const kept = orphaned
    .filter((trait) => trait.rule !== "PREFER")
    .map(({ id }) => id);
  if (kept.length > 0) {
    await db.preferenceTrait.updateMany({
      where: { id: { in: kept } },
      data: { evidenceCount: 0 },
    });
  }
}

export class PreferenceNotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "PreferenceNotFoundError";
  }
}

export type DealFeedbackKind = "MORE_LIKE_THIS" | "NOT_FOR_ME" | "PURCHASED";

/**
 * Sets (or clears, with feedback null) the shopper's feedback on one option.
 * Replaces any earlier signal from the same option, then rebuilds traits.
 * Returns whether the option carried attributes the profile could learn from.
 */
export async function recordDealFeedback(
  db: PrismaClient,
  input: {
    userId: string;
    dealId: string;
    feedback: DealFeedbackKind | null;
    reasons: PreferenceAttribute[];
  },
): Promise<{ learned: boolean }> {
  const deal = await db.shoppingDeal.findFirst({
    where: { id: input.dealId, intent: { userId: input.userId } },
    select: { id: true, title: true, attributes: true },
  });
  if (!deal) throw new PreferenceNotFoundError("Shopping option");

  const attributes = ProductAttributesSchema.safeParse(deal.attributes);
  const group = attributes.success
    ? categoryGroupOf(attributes.data.category)
    : null;
  const reasons = ReasonsSchema.parse([...new Set(input.reasons)]);

  await db.$transaction(async (tx) => {
    const previous = await tx.preferenceSignal.findMany({
      where: { userId: input.userId, shoppingDealId: deal.id },
      select: { group: true },
    });
    await tx.preferenceSignal.deleteMany({
      where: { userId: input.userId, shoppingDealId: deal.id },
    });

    if (input.feedback && group && attributes.success) {
      const payload =
        input.feedback === "PURCHASED"
          ? {
              type: input.feedback,
              title: deal.title,
              product: attributes.data,
            }
          : {
              type: input.feedback,
              title: deal.title,
              product: attributes.data,
              reasons,
            };
      await tx.preferenceSignal.create({
        data: {
          userId: input.userId,
          type: input.feedback,
          group,
          shoppingDealId: deal.id,
          payload,
        },
      });
    }

    await tx.shoppingDeal.update({
      where: { id: deal.id },
      data: {
        feedback: input.feedback,
        feedbackAt: input.feedback ? new Date() : null,
      },
    });

    const touched = new Set<CategoryGroup>(previous.map((s) => s.group));
    if (group && input.feedback) touched.add(group);
    for (const affected of touched) {
      await rebuildPreferenceTraits(tx, input.userId, affected);
    }
  });

  return { learned: Boolean(group && input.feedback) };
}

/** Lets the user turn a trait into a hard rule, ignore it, or reset it. */
export async function setTraitRule(
  db: Db,
  input: { userId: string; traitId: string; rule: PreferenceRule },
) {
  const trait = await db.preferenceTrait.findFirst({
    where: { id: input.traitId, userId: input.userId },
  });
  if (!trait) throw new PreferenceNotFoundError("Preference");
  if (input.rule === "PREFER" && trait.evidenceCount === 0) {
    await db.preferenceTrait.delete({ where: { id: trait.id } });
    return;
  }
  await db.preferenceTrait.update({
    where: { id: trait.id },
    data: {
      rule: input.rule,
      source: input.rule === "PREFER" ? "INFERRED" : "STATED",
    },
  });
}

/** Forgets everything learned for one group; stated facts are kept. */
export async function resetPreferenceGroup(
  db: PrismaClient,
  userId: string,
  group: CategoryGroup,
) {
  await db.$transaction(async (tx) => {
    const signals = await tx.preferenceSignal.findMany({
      where: { userId, group, shoppingDealId: { not: null } },
      select: { shoppingDealId: true },
    });
    const dealIds = signals
      .map(({ shoppingDealId }) => shoppingDealId)
      .filter((id): id is string => id !== null);
    if (dealIds.length > 0) {
      await tx.shoppingDeal.updateMany({
        where: { id: { in: dealIds }, intent: { userId } },
        data: { feedback: null, feedbackAt: null },
      });
    }
    await tx.preferenceSignal.deleteMany({ where: { userId, group } });
    await tx.preferenceTrait.deleteMany({ where: { userId, group } });
  });
}

/** Deletes stated facts, learned traits, signals, and option feedback. */
export async function deleteAllPreferenceData(
  db: PrismaClient,
  userId: string,
) {
  await db.$transaction([
    db.shoppingDeal.updateMany({
      where: { intent: { userId }, feedback: { not: null } },
      data: { feedback: null, feedbackAt: null },
    }),
    db.preferenceSignal.deleteMany({ where: { userId } }),
    db.preferenceTrait.deleteMany({ where: { userId } }),
    db.shopperProfile.deleteMany({ where: { userId } }),
    db.shoppingIntent.updateMany({
      where: { userId },
      data: { preferenceSnapshot: Prisma.DbNull },
    }),
  ]);
}
