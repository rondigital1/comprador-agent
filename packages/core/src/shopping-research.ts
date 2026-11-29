import { z } from "zod";

import {
  ProductAttributesSchema,
  SHOPPING_CATEGORY_VALUES,
  hasMembership,
  preferenceFit,
  shoppingRankScore,
  type ResolvedPreferences,
} from "./preferences";

const boundedText = (maxLength: number) =>
  z.string().regex(new RegExp(`^[\\s\\S]{1,${maxLength}}$`));

export const ShoppingDealCandidateSchema = z.object({
  merchantName: boundedText(160),
  title: boundedText(240),
  priceMinor: z.number().int().min(0).max(1_000_000_000),
  listPriceMinor: z.number().int().min(0).max(1_000_000_000).nullable(),
  shippingCostMinor: z.number().int().min(0).max(100_000_000).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  url: z.url(),
  sourceTitle: boundedText(240),
  membershipRequired: z.boolean(),
  membershipProgram: boundedText(120).nullable(),
  availability: z.enum(["IN_STOCK", "LIMITED", "UNKNOWN"]),
  matchQuality: z.enum(["EXACT", "CLOSE", "ALTERNATIVE"]),
  score: z.number().int().min(0).max(100),
  rationale: boundedText(320),
  attributes: ProductAttributesSchema,
});

export const ShoppingResearchResultSchema = z.object({
  summary: boundedText(600),
  category: z.enum(SHOPPING_CATEGORY_VALUES),
  deals: z.array(ShoppingDealCandidateSchema).max(8),
});

export type ShoppingResearchResult = z.infer<
  typeof ShoppingResearchResultSchema
>;

export type ShoppingDealCandidate = z.infer<typeof ShoppingDealCandidateSchema>;

export type RankedShoppingDeal<
  T extends ShoppingDealCandidate = ShoppingDealCandidate,
> = T & {
  preferenceFit: number | null;
  preferenceReasons: string[];
  membershipUsable: boolean;
};

export type RankedShoppingDeals<
  T extends ShoppingDealCandidate = ShoppingDealCandidate,
> = {
  ranked: RankedShoppingDeal<T>[];
  rejected: Array<{ title: string; url: string; violations: string[] }>;
};

/**
 * Deterministic final ordering for research options:
 * 1. drop options that break a hard rule (avoided brand, user MUST rule);
 * 2. usable prices first (public, or a membership the shopper holds);
 * 3. research score blended with preference fit (see shoppingRankScore);
 * 4. lower price breaks ties.
 */
export function rankShoppingDeals<T extends ShoppingDealCandidate>(
  deals: ReadonlyArray<T>,
  preferences: ResolvedPreferences | null,
): RankedShoppingDeals<T> {
  const facts = preferences?.facts;
  const rejected: RankedShoppingDeals<T>["rejected"] = [];
  const ranked: RankedShoppingDeal<T>[] = [];

  for (const deal of deals) {
    const fit = preferences
      ? preferenceFit(deal.attributes, preferences)
      : null;
    if (fit?.verdict === "REJECT") {
      rejected.push({
        title: deal.title,
        url: deal.url,
        violations: fit.violations,
      });
      continue;
    }
    ranked.push({
      ...deal,
      preferenceFit: fit?.fit ?? null,
      preferenceReasons: [
        ...(fit?.reasons ?? []),
        ...(fit?.unknowns ?? []).map((unknown) => `Check: ${unknown}`),
      ].slice(0, 4),
      membershipUsable:
        !deal.membershipRequired ||
        hasMembership(deal.membershipProgram, facts?.memberships ?? []),
    });
  }

  ranked.sort(
    (left, right) =>
      Number(right.membershipUsable) - Number(left.membershipUsable) ||
      shoppingRankScore(right.score, right.preferenceFit) -
        shoppingRankScore(left.score, left.preferenceFit) ||
      left.priceMinor - right.priceMinor,
  );
  return { ranked, rejected };
}
