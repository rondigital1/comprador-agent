import { describe, expect, it } from "vitest";

import {
  EMPTY_SHOPPER_FACTS,
  ProductAttributesSchema,
  ShopperFactsSchema,
  WEIGHT_LIMIT,
  categoryGroupOf,
  effectiveWeight,
  hasMembership,
  isValidAttributeValue,
  preferenceFit,
  productFeatures,
  projectTraitWeights,
  researchPreferenceBrief,
  shoppingRankScore,
  traitConfidence,
  traitPhrase,
  type LearnedTrait,
  type ProductAttributes,
  type ResolvedPreferences,
} from "./preferences";

const lamp = (
  overrides: Partial<ProductAttributes> = {},
): ProductAttributes => ({
  category: "decor",
  style: "scandinavian",
  material: "solid_wood",
  colorFamily: "natural_wood",
  fit: null,
  priceTier: "mid",
  brand: "Nordlys",
  ...overrides,
});

const trait = (overrides: Partial<LearnedTrait>): LearnedTrait => ({
  group: "HOME",
  attribute: "material",
  value: "solid_wood",
  weight: 1.2,
  evidenceCount: 4,
  rule: "PREFER",
  source: "INFERRED",
  ...overrides,
});

const prefs = (
  traits: LearnedTrait[],
  facts: Partial<ResolvedPreferences["facts"]> = {},
): ResolvedPreferences => ({
  facts: { ...EMPTY_SHOPPER_FACTS, ...facts },
  traits,
});

const weightOf = (
  weights: ReturnType<typeof projectTraitWeights>,
  attribute: string,
  value: string,
) =>
  weights.find((w) => w.attribute === attribute && w.value === value)?.weight ??
  0;

describe("categories and vocabulary", () => {
  it("maps categories to groups and leaves unknown ones ungrouped", () => {
    expect(categoryGroupOf("furniture")).toBe("HOME");
    expect(categoryGroupOf("shoes")).toBe("PERSONAL");
    expect(categoryGroupOf("other")).toBeNull();
    expect(categoryGroupOf(null)).toBeNull();
  });

  it("rejects attribute values outside the closed vocabulary", () => {
    expect(isValidAttributeValue("material", "solid_wood")).toBe(true);
    expect(isValidAttributeValue("material", "pregnancy_safe")).toBe(false);
    expect(
      ProductAttributesSchema.safeParse(lamp({ style: "religious" as never }))
        .success,
    ).toBe(false);
  });

  it("only uses fit for personal items and normalizes brands", () => {
    expect(
      productFeatures(lamp({ fit: "slim" })).map((f) => f.attribute),
    ).not.toContain("fit");
    const shirt = productFeatures(
      lamp({ category: "clothing", fit: "slim", brand: "  Uniqlo " }),
    );
    expect(shirt).toContainEqual({ attribute: "fit", value: "slim" });
    expect(shirt).toContainEqual({ attribute: "brand", value: "uniqlo" });
    expect(productFeatures(lamp({ brand: "<script>" }))).not.toContainEqual(
      expect.objectContaining({ attribute: "brand" }),
    );
  });
});

describe("projectTraitWeights", () => {
  it("raises every feature for 'more like this' and lowers for 'not for me'", () => {
    const liked = projectTraitWeights([
      { type: "MORE_LIKE_THIS", product: lamp(), reasons: [] },
    ]);
    expect(weightOf(liked, "material", "solid_wood")).toBeGreaterThan(0);
    const disliked = projectTraitWeights([
      { type: "NOT_FOR_ME", product: lamp(), reasons: [] },
    ]);
    expect(weightOf(disliked, "material", "solid_wood")).toBeLessThan(0);
  });

  it("concentrates the update on the stated reason", () => {
    const weights = projectTraitWeights([
      { type: "NOT_FOR_ME", product: lamp(), reasons: ["color_family"] },
    ]);
    expect(weightOf(weights, "color_family", "natural_wood")).toBeCloseTo(-0.8);
    expect(weightOf(weights, "material", "solid_wood")).toBeCloseTo(-0.1);
  });

  it("moves only differing features in a pairwise choice", () => {
    const weights = projectTraitWeights([
      {
        type: "PAIRWISE",
        winner: lamp(),
        loser: lamp({ material: "metal" }),
        reasons: [],
      },
    ]);
    expect(weightOf(weights, "material", "solid_wood")).toBeGreaterThan(0);
    expect(weightOf(weights, "material", "metal")).toBeLessThan(0);
    expect(weightOf(weights, "style", "scandinavian")).toBe(0);
  });

  it("ignores pairs across groups and products without a group", () => {
    expect(
      projectTraitWeights([
        {
          type: "PAIRWISE",
          winner: lamp(),
          loser: lamp({ category: "clothing" }),
          reasons: [],
        },
        { type: "PURCHASED", product: lamp({ category: "other" }) },
      ]),
    ).toEqual([]);
  });

  it("stays within bounds and is deterministic", () => {
    const signals = Array.from({ length: 50 }, () => ({
      type: "PURCHASED" as const,
      product: lamp(),
    }));
    const first = projectTraitWeights(signals);
    expect(Math.max(...first.map((w) => w.weight))).toBe(WEIGHT_LIMIT);
    expect(projectTraitWeights(signals)).toEqual(first);
  });
});

describe("confidence and effective weight", () => {
  it("grows with evidence", () => {
    expect(traitConfidence({ weight: 1.5, evidenceCount: 6 })).toBeGreaterThan(
      traitConfidence({ weight: 1.5, evidenceCount: 1 }),
    );
  });

  it("halves weak inferred dislikes but never user rules", () => {
    expect(effectiveWeight(trait({ weight: -1, evidenceCount: 1 }))).toBe(-0.5);
    expect(effectiveWeight(trait({ weight: -1, evidenceCount: 3 }))).toBe(-1);
    expect(
      effectiveWeight(
        trait({ weight: -1, evidenceCount: 1, source: "STATED" }),
      ),
    ).toBe(-1);
    expect(effectiveWeight(trait({ rule: "IGNORE" }))).toBe(0);
  });
});

describe("preferenceFit", () => {
  it("returns null fit when nothing applies", () => {
    expect(preferenceFit(lamp(), prefs([]))).toMatchObject({
      verdict: "PASS",
      fit: null,
    });
  });

  it("scores matches above 50 and explains them", () => {
    const result = preferenceFit(lamp(), prefs([trait({})]));
    expect(result.fit).toBeGreaterThan(50);
    expect(result.reasons).toEqual(["Matches your taste: solid wood"]);
  });

  it("names the trade-off when a disliked feature is present", () => {
    const result = preferenceFit(
      lamp(),
      prefs([
        trait({}),
        trait({ attribute: "price_tier", value: "mid", weight: -1.5 }),
      ]),
    );
    expect(result.reasons).toContain("Trade-off: mid-range prices");
  });

  it("never lets an inferred trait reject a product", () => {
    const result = preferenceFit(
      lamp({ material: "metal" }),
      prefs([trait({ weight: 2.5 })]),
    );
    expect(result.verdict).toBe("PASS");
  });

  it("rejects on user-set MUST rules, treating several as alternatives", () => {
    const rules = [
      trait({ rule: "MUST", source: "STATED" }),
      trait({ value: "rattan", rule: "MUST", source: "STATED" }),
    ];
    expect(
      preferenceFit(lamp({ material: "rattan" }), prefs(rules)).verdict,
    ).toBe("PASS");
    expect(
      preferenceFit(lamp({ material: "metal" }), prefs(rules)),
    ).toMatchObject({
      verdict: "REJECT",
      violations: ["Must be solid wood or rattan"],
    });
  });

  it("flags MUST rules the product did not state instead of rejecting", () => {
    const result = preferenceFit(
      lamp({ material: null }),
      prefs([trait({ rule: "MUST", source: "STATED" })]),
    );
    expect(result.verdict).toBe("PASS");
    expect(result.unknowns).toHaveLength(1);
  });

  it("rejects negative MUST rules and avoided brands", () => {
    expect(
      preferenceFit(
        lamp({ material: "plastic" }),
        prefs([trait({ value: "plastic", weight: -1, rule: "MUST" })]),
      ).verdict,
    ).toBe("REJECT");
    expect(
      preferenceFit(lamp(), prefs([], { avoidBrands: ["NORDLYS"] })).violations,
    ).toEqual(["You avoid Nordlys"]);
  });

  it("does not apply home traits to personal products", () => {
    expect(
      preferenceFit(lamp({ category: "clothing" }), prefs([trait({})])).fit,
    ).toBeNull();
  });
});

describe("traitPhrase", () => {
  it("reads naturally mid-sentence", () => {
    expect(traitPhrase("material", "solid_wood")).toBe("solid wood");
    expect(traitPhrase("style", "scandinavian")).toBe("Scandinavian");
    expect(traitPhrase("price_tier", "mid")).toBe("mid-range prices");
    expect(traitPhrase("brand", "nordlys")).toBe("Nordlys");
  });
});

describe("ranking, brief, and memberships", () => {
  it("blends fit at 30% only when known", () => {
    expect(shoppingRankScore(80, null)).toBe(80);
    expect(shoppingRankScore(80, 100)).toBe(86);
  });

  it("summarizes rules and strong traits for the research model", () => {
    const brief = researchPreferenceBrief(
      prefs(
        [
          trait({ rule: "MUST", source: "STATED" }),
          trait({ attribute: "color_family", value: "black", weight: 1.1 }),
          trait({ attribute: "style", value: "farmhouse", weight: 0.1 }),
          trait({ attribute: "style", value: "industrial", rule: "IGNORE" }),
        ],
        { memberships: ["Costco"] },
      ),
    );
    expect(brief.mustHave).toEqual(["home material: solid wood"]);
    expect(brief.prefers).toEqual(["home colour: black"]);
    expect(brief.dislikes).toEqual([]);
    expect(brief.memberships).toEqual(["Costco"]);
    expect(brief.shipsTo).toBe("US");
  });

  it("matches membership programs loosely but not on tiny fragments", () => {
    expect(hasMembership("Costco Executive Membership", ["costco"])).toBe(true);
    expect(hasMembership("Amazon Prime", ["Prime"])).toBe(true);
    expect(hasMembership("Target Circle 360", ["Costco"])).toBe(false);
    expect(hasMembership("Club", ["a"])).toBe(false);
    expect(hasMembership(null, ["Costco"])).toBe(false);
  });

  it("validates and de-duplicates stated facts", () => {
    const parsed = ShopperFactsSchema.parse({
      ...EMPTY_SHOPPER_FACTS,
      memberships: ["Costco", "costco", "REI Co-op"],
      sizes: { ...EMPTY_SHOPPER_FACTS.sizes, shoeUs: 10.5 },
    });
    expect(parsed.memberships).toEqual(["costco", "REI Co-op"]);
    expect(
      ShopperFactsSchema.safeParse({
        ...EMPTY_SHOPPER_FACTS,
        sizes: { ...EMPTY_SHOPPER_FACTS.sizes, shoeUs: 10.3 },
      }).success,
    ).toBe(false);
  });
});
