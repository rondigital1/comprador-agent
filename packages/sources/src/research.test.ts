import { EMPTY_SHOPPER_FACTS } from "@casero/core";
import { describe, expect, it, vi } from "vitest";

import { listing } from "./__fixtures__/listings";
import type { PageVerifier } from "./page-verifier";
import { refreshOffers } from "./refresh";
import {
  heuristicClassifier,
  researchProducts,
  scoreOffer,
  searchAllSources,
  summarizeResearch,
  type ListingClassifier,
} from "./research";
import type {
  SourceAdapter,
  SourceListing,
  SourceSearchRequest,
} from "./types";

const request: SourceSearchRequest = {
  query: "oak desk chair",
  intent: null,
  location: { country: "US", regionCode: "CA", postalCode: "94110" },
  currency: "USD",
  maxPriceMinor: 25_000,
  condition: "new",
  limit: 10,
};

const adapter = (
  id: string,
  search: SourceAdapter["search"],
  extra: Partial<SourceAdapter> = {},
): SourceAdapter => ({
  id,
  label: id.toUpperCase(),
  supports: () => true,
  search,
  ...extra,
});

const attributes = {
  category: "home_office" as const,
  style: "scandinavian" as const,
  material: "solid_wood" as const,
  colorFamily: "natural_wood" as const,
  fit: null,
  priceTier: "mid" as const,
  brand: null,
};

/** Judges by title keywords, like a model would. */
const keywordClassifier: ListingClassifier = async ({ listings }) => ({
  category: "home_office",
  judgements: new Map(
    listings.map((l) => [
      l.id,
      {
        relevance: /lamp/i.test(l.title)
          ? "IRRELEVANT"
          : /oak desk chair/i.test(l.title)
            ? "EXACT"
            : "CLOSE",
        attributes,
      },
    ]),
  ),
});

describe("searchAllSources", () => {
  it("keeps results when one source fails, times out, or is unsupported", async () => {
    const { listings, reports } = await searchAllSources(
      [
        adapter("good", async () => [listing()]),
        adapter("broken", async () => {
          throw new Error("HTTP 500");
        }),
        adapter(
          "slow",
          (req) =>
            new Promise((_, reject) =>
              req.signal?.addEventListener("abort", () =>
                reject(
                  Object.assign(new Error("aborted"), { name: "AbortError" }),
                ),
              ),
            ),
        ),
        adapter("elsewhere", async () => [listing()], {
          supports: () => false,
        }),
      ],
      request,
      50,
    );
    expect(listings).toHaveLength(1);
    expect(reports.map((r) => [r.source, r.status])).toEqual([
      ["good", "ok"],
      ["broken", "error"],
      ["slow", "timeout"],
      ["elsewhere", "skipped"],
    ]);
  });
});

describe("scoreOffer", () => {
  it("rewards match, price, trust, stock and verification", () => {
    const best = scoreOffer({
      relevance: "EXACT",
      landedMinor: 6_000,
      medianLandedMinor: 10_000,
      trust: "TRUSTED",
      availability: "IN_STOCK",
      priceVerification: "SOURCE_API",
    });
    const worst = scoreOffer({
      relevance: "ALTERNATIVE",
      landedMinor: 20_000,
      medianLandedMinor: 10_000,
      trust: "UNVERIFIED",
      availability: "UNKNOWN",
      priceVerification: "MODEL_READ",
    });
    expect(best).toBe(100);
    expect(worst).toBe(25);
    expect(
      scoreOffer({
        relevance: "EXACT",
        landedMinor: 11_700,
        medianLandedMinor: 10_000,
        trust: "TRUSTED",
        availability: "IN_STOCK",
        priceVerification: "SOURCE_API",
      }),
    ).toBeGreaterThan(
      scoreOffer({
        relevance: "CLOSE",
        landedMinor: 8_300,
        medianLandedMinor: 10_000,
        trust: "TRUSTED",
        availability: "IN_STOCK",
        priceVerification: "SOURCE_API",
      }),
    );
  });
});

describe("researchProducts", () => {
  it("filters junk, merges sellers, verifies indicative prices, and ranks", async () => {
    const sameChair = (
      overrides: Partial<SourceListing>,
      seller: Partial<SourceListing["seller"]>,
    ) =>
      listing({
        title: "Oak Desk Chair CABT-9121",
        ...overrides,
        sellerOverrides: seller,
      });
    const sources = [
      adapter("shop", async () => [
        sameChair(
          { price: { amountMinor: 18_900, currency: "USD" } },
          { kind: "first_party", name: "Big Box" },
        ),
        sameChair(
          {
            price: { amountMinor: 17_900, currency: "USD" },
            priceVerification: "INDICATIVE",
            availability: "UNKNOWN",
          },
          { kind: "external_store", domain: "wayfair.com", name: "Wayfair" },
        ),
        listing({
          title: "Walnut Office Chair Mesh",
          price: { amountMinor: 12_000, currency: "USD" },
          sellerOverrides: { kind: "first_party" },
        }),
        listing({
          title: "Arc Floor Lamp Brass",
          sellerOverrides: { kind: "first_party" },
        }),
        listing({
          title: "Replica Oak Desk Chair",
          sellerOverrides: { kind: "first_party" },
        }),
      ]),
      adapter("down", async () => {
        throw new Error("HTTP 503");
      }),
    ];
    const verifyPage: PageVerifier = vi.fn(async () => ({
      status: "verified" as const,
      priceMinor: 16_900,
      currency: "USD",
      availability: "IN_STOCK" as const,
      gtin: null,
      mpn: null,
      brand: null,
      imageUrl: null,
      finalUrl: "https://wayfair.com/p",
    }));

    const result = await researchProducts({
      request,
      adapters: sources,
      classify: keywordClassifier,
      verifyPage,
      preferences: null,
    });

    expect(verifyPage).toHaveBeenCalledTimes(1);
    expect(result.category).toBe("home_office");
    expect(result.stats).toMatchObject({
      found: 5,
      irrelevant: 1,
      verifiedOnPage: 1,
      products: 2,
      rejected: { "Listing isn't the product itself": 1 },
    });
    const [chair, mesh] = result.offers;
    expect(chair).toMatchObject({
      merchantName: "Wayfair",
      priceMinor: 16_900,
      priceVerification: "MERCHANT_PAGE",
      matchQuality: "EXACT",
      trust: "TRUSTED",
      otherOffers: [{ seller: "Big Box", priceMinor: 18_900 }],
    });
    expect(chair!.rationale).toContain("lowest of 2 sellers");
    expect(mesh!.matchQuality).toBe("CLOSE");
    expect(
      chair!.priceExpiresAt.getTime() - chair!.priceCheckedAt.getTime(),
    ).toBeLessThanOrEqual(600_000);

    const summary = summarizeResearch(
      result.reports,
      result.stats,
      result.offers.length,
    );
    expect(summary).toContain("Checked SHOP (5).");
    expect(summary).toContain("DOWN didn't respond.");
    expect(summary).toContain("1 prices confirmed on the store's own page.");
  });

  it("applies avoided brands from the profile", async () => {
    const result = await researchProducts({
      request,
      adapters: [
        adapter("shop", async () => [listing({ title: "Oak Desk Chair" })]),
      ],
      classify: async ({ listings }) => ({
        category: "home_office",
        judgements: new Map(
          listings.map((l) => [
            l.id,
            {
              relevance: "EXACT",
              attributes: { ...attributes, brand: "Blocked Co" },
            },
          ]),
        ),
      }),
      preferences: {
        facts: { ...EMPTY_SHOPPER_FACTS, avoidBrands: ["Blocked Co"] },
        traits: [],
      },
    });
    expect(result.offers).toHaveLength(0);
    expect(result.stats.rejected["Breaks your rules"]).toBe(1);
  });

  it("works without a model using the heuristic classifier", async () => {
    const result = await researchProducts({
      request,
      adapters: [
        adapter("shop", async () => [
          listing({
            title: "Solid Oak Desk Chair",
            sellerOverrides: { kind: "first_party" },
          }),
          listing({
            title: "Ceramic Vase Blue",
            sellerOverrides: { kind: "first_party" },
          }),
        ]),
      ],
      classify: heuristicClassifier,
      preferences: null,
    });
    expect(result.offers.map((o) => [o.title, o.matchQuality])).toEqual([
      ["Solid Oak Desk Chair", "CLOSE"],
    ]);
  });
});

describe("researchProducts guards", () => {
  const trustedFirstParty = (
    title: string,
    amountMinor: number,
    extra: Partial<SourceListing> = {},
  ) =>
    listing({
      title,
      price: { amountMinor, currency: "USD" },
      sellerOverrides: { kind: "first_party" },
      ...extra,
    });

  it("drops unconfirmed prices far below comparable products", async () => {
    const result = await researchProducts({
      request,
      adapters: [
        adapter("shop", async () => [
          trustedFirstParty("Walnut Desk Chair Classic", 15_000),
          trustedFirstParty("Maple Desk Chair Modern", 16_000),
          trustedFirstParty("Ash Desk Chair Swivel", 14_000),
          listing({
            title: "Antique Oak Desk Chair",
            price: { amountMinor: 2_000, currency: "USD" },
            priceVerification: "INDICATIVE",
            sellerOverrides: { kind: "external_store", domain: "wayfair.com" },
          }),
          trustedFirstParty("Budget Desk Chair Basic", 4_000),
        ]),
      ],
      classify: keywordClassifier,
      preferences: null,
    });
    expect(result.stats.rejected["Price looks wrong for this product"]).toBe(1);
    // A cheap price from the store's own API is kept.
    expect(result.offers.map((o) => o.title)).toContain(
      "Budget Desk Chair Basic",
    );
  });

  it("shows at most two results per seller", async () => {
    const sameStore = (title: string) =>
      listing({
        title,
        sellerOverrides: {
          kind: "first_party",
          domain: "onestore.com",
          name: "One Store",
        },
      });
    const result = await researchProducts({
      request,
      adapters: [
        adapter("shop", async () => [
          sameStore("Oak Desk Chair Alpha"),
          sameStore("Oak Desk Chair Beta"),
          sameStore("Oak Desk Chair Gamma"),
          trustedFirstParty("Pine Desk Chair Delta", 15_000),
        ]),
      ],
      classify: keywordClassifier,
      preferences: null,
    });
    expect(
      result.offers.filter((o) => o.sellerDomain === "onestore.com"),
    ).toHaveLength(2);
    expect(result.offers).toHaveLength(3);
  });
});

describe("seller ordering", () => {
  it("ranks vouched-for sellers above unverified ones", async () => {
    const result = await researchProducts({
      request,
      adapters: [
        adapter("shop", async () => [
          listing({
            title: "Oak Desk Chair Cheap",
            price: { amountMinor: 9_000, currency: "USD" },
            sellerOverrides: {
              kind: "shopify_merchant",
              domain: "x1y2z3-ab.myshopify.com",
            },
          }),
          listing({
            title: "Walnut Desk Chair Pricier",
            price: { amountMinor: 19_000, currency: "USD" },
            sellerOverrides: { kind: "first_party" },
          }),
        ]),
      ],
      classify: keywordClassifier,
      preferences: null,
    });
    expect(result.offers.map((o) => o.trust)).toEqual([
      "TRUSTED",
      "UNVERIFIED",
    ]);
  });
});

describe("refreshOffers", () => {
  it("uses source refresh, falls back to pages, and reports gone listings", async () => {
    const fresh = listing({ price: { amountMinor: 14_500, currency: "USD" } });
    const source = adapter("shop", async () => [], {
      refresh: async () =>
        new Map<string, SourceListing | null>([
          ["a", fresh],
          ["b", null],
          ["c", { ...fresh, availability: "OUT_OF_STOCK" }],
        ]),
    });
    const verifyPage: PageVerifier = async (url) =>
      url.includes("good")
        ? {
            status: "verified",
            priceMinor: 9_900,
            currency: "USD",
            availability: "IN_STOCK",
            gtin: null,
            mpn: null,
            brand: null,
            imageUrl: null,
            finalUrl: url,
          }
        : { status: "error", reason: "Page took too long" };

    const updates = await refreshOffers(
      [
        {
          id: "1",
          source: "shop",
          sourceListingId: "a",
          url: "https://x.example.com",
          priceMinor: 15_000,
          currency: "USD",
        },
        {
          id: "2",
          source: "shop",
          sourceListingId: "b",
          url: "https://x.example.com",
          priceMinor: 15_000,
          currency: "USD",
        },
        {
          id: "3",
          source: "shop",
          sourceListingId: "c",
          url: "https://x.example.com",
          priceMinor: 15_000,
          currency: "USD",
        },
        {
          id: "4",
          source: "shop",
          sourceListingId: "missing",
          url: "https://x.example.com",
          priceMinor: 15_000,
          currency: "USD",
        },
        {
          id: "5",
          source: "web_search",
          sourceListingId: null,
          url: "https://good.example.com",
          priceMinor: 10_000,
          currency: "USD",
        },
        {
          id: "6",
          source: "web_search",
          sourceListingId: null,
          url: "https://slow.example.com",
          priceMinor: 10_000,
          currency: "USD",
        },
      ],
      [source],
      { location: request.location, currency: "USD" },
      verifyPage,
    );
    const byId = Object.fromEntries(updates.map((u) => [u.id, u]));
    expect(byId["1"]).toMatchObject({
      status: "updated",
      priceMinor: 14_500,
      priceVerification: "SOURCE_API",
    });
    expect(byId["2"]).toEqual({ id: "2", status: "gone" });
    expect(byId["3"]).toEqual({ id: "3", status: "gone" });
    expect(byId["4"]).toMatchObject({ status: "unchecked" });
    expect(byId["5"]).toMatchObject({
      status: "updated",
      priceMinor: 9_900,
      priceVerification: "MERCHANT_PAGE",
    });
    expect(byId["6"]).toMatchObject({
      status: "unchecked",
      reason: "Page took too long",
    });
  });

  it("never throws when a source refresh fails", async () => {
    const source = adapter("shop", async () => [], {
      refresh: async () => {
        throw new Error("HTTP 502");
      },
    });
    const updates = await refreshOffers(
      [
        {
          id: "1",
          source: "shop",
          sourceListingId: "a",
          url: "https://x.example.com",
          priceMinor: 1,
          currency: "USD",
        },
      ],
      [source],
      { location: request.location, currency: "USD" },
    );
    expect(updates).toEqual([
      { id: "1", status: "unchecked", reason: "HTTP 502" },
    ]);
  });
});
