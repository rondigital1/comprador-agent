import { EMPTY_SHOPPER_FACTS, type ResolvedPreferences } from "@casero/core";
import { describe, expect, it } from "vitest";

import { groundShoppingResearch } from "./shopping-research";

const deal = {
  merchantName: "Example",
  title: "Example product",
  priceMinor: 10_000,
  listPriceMinor: null,
  shippingCostMinor: null,
  currency: "USD",
  url: "https://example.com/product",
  sourceTitle: "Example product",
  membershipRequired: false,
  membershipProgram: null,
  availability: "IN_STOCK" as const,
  matchQuality: "EXACT" as const,
  score: 80,
  rationale: "A current exact match.",
  attributes: {
    category: "furniture" as const,
    style: "scandinavian" as const,
    material: "solid_wood" as const,
    colorFamily: "natural_wood" as const,
    fit: null,
    priceTier: "mid" as const,
    brand: "Example",
  },
};

describe("groundShoppingResearch", () => {
  it("removes unobserved URLs and keeps public prices above member prices", () => {
    const result = groundShoppingResearch(
      {
        summary: "Two verified options were found.",
        category: "furniture",
        deals: [
          {
            ...deal,
            url: "https://club.example.com/product",
            membershipRequired: true,
            membershipProgram: "Club Plus",
            score: 95,
          },
          deal,
          { ...deal, url: "https://unobserved.example/product", score: 99 },
        ],
      },
      [
        { url: "https://example.com/product" },
        { url: "https://club.example.com/product" },
      ],
    );

    expect(result.deals.map(({ url }) => url)).toEqual([
      "https://example.com/product",
      "https://club.example.com/product",
    ]);
  });

  it("drops rule-breaking options and promotes held memberships", () => {
    const preferences: ResolvedPreferences = {
      facts: {
        ...EMPTY_SHOPPER_FACTS,
        memberships: ["Club Plus"],
        avoidBrands: ["Avoided Co"],
      },
      traits: [
        {
          group: "HOME",
          attribute: "material",
          value: "solid_wood",
          weight: 1.5,
          evidenceCount: 5,
          rule: "PREFER",
          source: "INFERRED",
        },
      ],
    };
    const result = groundShoppingResearch(
      {
        summary: "Three options.",
        category: "furniture",
        deals: [
          { ...deal, score: 70 },
          {
            ...deal,
            url: "https://club.example.com/product",
            membershipRequired: true,
            membershipProgram: "Club Plus",
            score: 90,
          },
          {
            ...deal,
            url: "https://avoid.example.com/product",
            score: 99,
            attributes: { ...deal.attributes, brand: "Avoided Co" },
          },
        ],
      },
      [
        { url: "https://example.com/product" },
        { url: "https://club.example.com/product" },
        { url: "https://avoid.example.com/product" },
      ],
      preferences,
    );

    expect(result.rejectedCount).toBe(1);
    expect(result.deals.map(({ url }) => url)).toEqual([
      "https://club.example.com/product",
      "https://example.com/product",
    ]);
    expect(result.deals[0]?.preferenceReasons).toEqual([
      "Matches your taste: solid wood",
    ]);
    expect(result.deals[0]?.preferenceFit).toBeGreaterThan(50);
  });
});
