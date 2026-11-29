import {
  ATTRIBUTE_LABELS,
  CATEGORY_GROUPS,
  attributeValueLabel,
  effectiveWeight,
  traitConfidence,
  traitPhrase,
  type CategoryGroup,
} from "@casero/core";
import { prisma } from "@casero/database";
import {
  learnedTraitFromRow,
  shopperFactsFromRow,
} from "@casero/database/preferences";

import type { TraitView } from "@/components/profile/trait-list";

/** Traits weaker than this are noise and stay hidden unless the user set a rule. */
const MIN_VISIBLE_WEIGHT = 0.3;

export async function getProfile(userId: string) {
  const [profile, traitRows, signalCounts] = await Promise.all([
    prisma.shopperProfile.findUnique({ where: { userId } }),
    prisma.preferenceTrait.findMany({ where: { userId } }),
    prisma.preferenceSignal.groupBy({
      by: ["group"],
      where: { userId },
      _count: { _all: true },
    }),
  ]);

  const traits = Object.fromEntries(
    CATEGORY_GROUPS.map((group) => [group, [] as TraitView[]]),
  ) as Record<CategoryGroup, TraitView[]>;

  for (const row of traitRows) {
    const trait = learnedTraitFromRow(row);
    if (!trait) continue;
    if (
      trait.rule === "PREFER" &&
      Math.abs(effectiveWeight(trait)) < MIN_VISIBLE_WEIGHT
    ) {
      continue;
    }
    traits[trait.group].push({
      id: row.id,
      attributeLabel: ATTRIBUTE_LABELS[trait.attribute],
      valueLabel: attributeValueLabel(trait.attribute, trait.value),
      phrase: traitPhrase(trait.attribute, trait.value),
      liked: trait.weight >= 0,
      confidence: traitConfidence(trait),
      evidenceCount: trait.evidenceCount,
      rule: trait.rule,
      source: trait.source,
    });
  }
  for (const group of CATEGORY_GROUPS) {
    traits[group].sort(
      (left, right) =>
        Number(right.rule !== "PREFER") - Number(left.rule !== "PREFER") ||
        right.confidence - left.confidence,
    );
  }

  const signals = Object.fromEntries(
    CATEGORY_GROUPS.map((group) => [
      group,
      signalCounts.find((entry) => entry.group === group)?._count._all ?? 0,
    ]),
  ) as Record<CategoryGroup, number>;

  return { facts: shopperFactsFromRow(profile), traits, signals };
}
