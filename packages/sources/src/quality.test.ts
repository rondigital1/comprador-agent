import { describe, expect, it } from "vitest";

import { listing } from "./__fixtures__/listings";
import { groupSameProduct, modelTokens, normalizeGtin } from "./identity";
import { applyTrustPolicy, assessListings } from "./quality";

const policy = {
  currency: "USD",
  maxPriceMinor: 25_000,
  condition: "new" as const,
};

describe("identity", () => {
  it("validates GTIN check digits and pads to 14", () => {
    expect(normalizeGtin("012345678905")).toBe("00012345678905");
    expect(normalizeGtin("012345678906")).toBeNull();
    expect(normalizeGtin("abc")).toBeNull();
  });

  it("finds model numbers but not plain words or sizes", () => {
    expect(
      modelTokens("Four Hands Reuben Desk Chair CABT-9121 Harbor 105577-009"),
    ).toEqual(["CABT-9121", "105577-009"]);
    expect(modelTokens("Queen size 60 inch chair")).toEqual([]);
  });

  it("groups the same product across sellers by model, GTIN, or title", () => {
    const groups = groupSameProduct([
      listing({ title: "Reuben Desk Chair - Harbor Natural CABT-9121" }),
      listing({ title: "Four Hands Reuben chair CABT9121" }),
      listing({
        title: "Some Other Lamp",
        identifiers: { gtin: "012345678905", mpn: null, productGroup: null },
      }),
      listing({
        title: "Different Lamp Name",
        identifiers: { gtin: "0012345678905", mpn: null, productGroup: null },
      }),
      listing({ title: "Unrelated Rug Wool Large" }),
    ]);
    expect(groups.map((g) => g.length).sort()).toEqual([1, 2, 2]);
  });
});

describe("assessListings", () => {
  it("assigns trust tiers with reasons", () => {
    const result = assessListings(
      [
        listing({ sellerOverrides: { kind: "first_party", name: "Best Buy" } }),
        listing({
          sellerOverrides: { kind: "external_store", domain: "wayfair.com" },
        }),
        listing({
          brand: "Nordlys",
          sellerOverrides: { kind: "external_store", domain: "nordlys.com" },
        }),
        listing({
          sellerOverrides: {
            kind: "shopify_merchant",
            ratingValue: 4.6,
            ratingCount: 120,
          },
        }),
        listing({ sellerOverrides: { kind: "shopify_merchant" } }),
        listing({
          sellerOverrides: {
            kind: "marketplace_seller",
            feedbackPercent: 99.2,
            feedbackScore: 4_000,
          },
        }),
        listing({
          sellerOverrides: {
            kind: "marketplace_seller",
            feedbackPercent: 91,
            feedbackScore: 12,
          },
        }),
        listing({
          sellerOverrides: { kind: "external_store", domain: "homelyoaks.com" },
        }),
      ],
      policy,
    );
    expect(result.map((r) => r.trust)).toEqual([
      "TRUSTED",
      "TRUSTED",
      "TRUSTED",
      "TRUSTED",
      "STANDARD",
      "TRUSTED",
      "UNVERIFIED",
      "UNVERIFIED",
    ]);
    expect(result[2]!.trustReasons).toEqual(["Official brand store"]);
  });

  it("demotes risky storefront domains but not known retailers", () => {
    const [risky, odd, known] = assessListings(
      [
        listing({
          sellerOverrides: {
            kind: "shopify_merchant",
            domain: "best-deals-chairs.shop",
          },
        }),
        listing({
          sellerOverrides: {
            kind: "shopify_merchant",
            domain: "home-deal-hub-2024.com",
          },
        }),
        listing({
          sellerOverrides: { kind: "external_store", domain: "target.com" },
        }),
      ],
      policy,
    );
    expect(risky!.trust).toBe("UNVERIFIED");
    expect(risky!.trustReasons).toContain(".shop storefront domain");
    expect(odd!.trustReasons).toContain("Unusual store domain");
    expect(known!.trust).toBe("TRUSTED");
  });

  it.each([
    [{ availability: "OUT_OF_STOCK" as const }, "Out of stock"],
    [{ condition: "used" as const }, "Condition is used"],
    [
      { title: "Replica Eames Lounge Chair" },
      "Listing isn't the product itself",
    ],
    [{ title: "Box only for desk chair" }, "Listing isn't the product itself"],
    [{ price: { amountMinor: 30_000, currency: "USD" } }, "Over your budget"],
    [
      { price: { amountMinor: 30_000, currency: "CAD" } },
      "Priced in another currency",
    ],
    [{ url: "http://store.example.com/p" }, "Link is not secure"],
  ])("rejects %o", (overrides, reason) => {
    expect(assessListings([listing(overrides)], policy)[0]!.rejected).toBe(
      reason,
    );
  });

  it("counts shipping toward the budget", () => {
    const [entry] = assessListings(
      [
        listing({
          price: { amountMinor: 24_000, currency: "USD" },
          shipping: { amountMinor: 4_000, currency: "USD" },
        }),
      ],
      policy,
    );
    expect(entry!.rejected).toBe("Over your budget");
  });

  it("rejects prices far below other sellers of the same product", () => {
    const same = (amountMinor: number) =>
      listing({
        title: "Reuben Desk Chair CABT-9121",
        price: { amountMinor, currency: "USD" },
      });
    const result = assessListings(
      [same(14_900), same(14_700), same(14_800), same(4_900)],
      policy,
    );
    expect(result.map((r) => r.rejected)).toEqual([
      null,
      null,
      null,
      "Price is far below every other seller",
    ]);
  });

  it("flags the same product resold by many unknown stores", () => {
    const resold = (domain: string) =>
      listing({
        title: "Reuben Desk Chair CABT-9121",
        sellerOverrides: { kind: "external_store", domain },
      });
    const result = assessListings(
      [resold("a-shop.com"), resold("bnest.com"), resold("cliving.com")],
      policy,
    );
    expect(result[0]!.trustReasons).toContain(
      "Same product resold by 3 unknown stores",
    );
  });
});

describe("applyTrustPolicy", () => {
  const trusted = () => listing({ sellerOverrides: { kind: "first_party" } });
  const unknown = () =>
    listing({
      sellerOverrides: { kind: "external_store", domain: "unknown-store.com" },
    });

  it("hides unverified sellers once three trusted products exist", () => {
    const result = applyTrustPolicy(
      assessListings([trusted(), trusted(), trusted(), unknown()], policy),
    );
    expect(result.kept).toHaveLength(3);
    expect(result.hiddenUnverified).toBe(1);
  });

  it("keeps unverified sellers when there aren't enough trusted options", () => {
    const result = applyTrustPolicy(
      assessListings([trusted(), unknown()], policy),
    );
    expect(result.kept).toHaveLength(2);
    expect(result.hiddenUnverified).toBe(0);
  });
});

describe("junk-listing rules found in live catalog data", () => {
  const usPolicy = { ...policy, country: "US" };

  it("rejects auction listings", () => {
    const [entry] = assessListings(
      [
        listing({
          sellerOverrides: {
            kind: "external_store",
            domain: "liveauctioneers.com",
          },
        }),
      ],
      usPolicy,
    );
    expect(entry!.rejected).toBe("Auction listing, not a fixed price");
  });

  it("doesn't let independent stores earn trust from their own ratings", () => {
    const [entry] = assessListings(
      [
        listing({
          sellerOverrides: {
            kind: "external_store",
            domain: "resale.example",
            ratingValue: 4.9,
            ratingCount: 900,
          },
        }),
      ],
      usPolicy,
    );
    expect(entry!.trust).toBe("UNVERIFIED");
  });

  it("demotes Shopify stores without their own domain", () => {
    const [bare, rated] = assessListings(
      [
        listing({
          sellerOverrides: {
            kind: "shopify_merchant",
            domain: "x7kq2p-ab.myshopify.com",
          },
        }),
        listing({
          sellerOverrides: {
            kind: "shopify_merchant",
            domain: "oakworks.myshopify.com",
            ratingValue: 4.8,
            ratingCount: 50,
          },
        }),
      ],
      usPolicy,
    );
    expect(bare!.trust).toBe("UNVERIFIED");
    expect(bare!.trustReasons).toContain("Store has no domain of its own");
    expect(rated!.trust).toBe("STANDARD");
  });

  it("demotes storefronts in another country but not generic TLDs", () => {
    const [foreign, generic] = assessListings(
      [
        listing({
          sellerOverrides: { kind: "shopify_merchant", domain: "sweaters.in" },
        }),
        listing({
          sellerOverrides: { kind: "shopify_merchant", domain: "sweaters.co" },
        }),
      ],
      usPolicy,
    );
    expect(foreign!.trustReasons).toContain("Store appears to be outside US");
    expect(generic!.trust).toBe("STANDARD");
  });

  it("only accepts commonly counterfeited brands from trusted sellers", () => {
    const [unknown, official, unrelated] = assessListings(
      [
        listing({
          title: "Thom Browne Men's Crew Neck Merino Sweater",
          sellerOverrides: {
            kind: "shopify_merchant",
            domain: "deals.myshopify.com",
          },
        }),
        listing({
          title: "Thom Browne Crew Neck Sweater",
          sellerOverrides: { kind: "external_store", domain: "nordstrom.com" },
        }),
        listing({
          title: "Ugglebo Pine Shelf",
          sellerOverrides: { kind: "shopify_merchant", domain: "pinehome.com" },
        }),
      ],
      usPolicy,
    );
    expect(unknown!.rejected).toBe(
      "Designer brand from a seller that isn't an authorized store",
    );
    expect(official!.rejected).toBeNull();
    expect(unrelated!.rejected).toBeNull();
  });

  it("groups color variants written in brackets", () => {
    const groups = groupSameProduct([
      listing({ title: "Linen Market Duvet Cover Queen (Forest)" }),
      listing({ title: "Linen Market Duvet Cover Queen (Gray)" }),
    ]);
    expect(groups).toHaveLength(1);
  });
});
