import type { SourceListing } from "../types";

let counter = 0;

/** A fictional, valid listing; override what a test cares about. */
export function listing(
  overrides: Partial<SourceListing> & {
    sellerOverrides?: Partial<SourceListing["seller"]>;
  } = {},
): SourceListing {
  counter += 1;
  const { sellerOverrides, ...rest } = overrides;
  return {
    source: "shopify_catalog",
    sourceListingId: `id-${counter}`,
    title: `Bentwood Oak Desk Chair ${counter}`,
    brand: null,
    description: null,
    url: `https://store${counter}.example.com/p`,
    imageUrl: null,
    price: { amountMinor: 15_000, currency: "USD" },
    listPrice: null,
    shipping: null,
    availability: "IN_STOCK",
    condition: "new",
    seller: {
      name: `Store ${counter}`,
      domain: `store${counter}.example.com`,
      kind: "shopify_merchant",
      ratingValue: null,
      ratingCount: null,
      feedbackPercent: null,
      feedbackScore: null,
      topRated: false,
      ...sellerOverrides,
    },
    shipsTo: "yes",
    identifiers: { gtin: null, mpn: null, productGroup: null },
    priceVerification: "SOURCE_API",
    observedAt: new Date("2026-11-29T12:00:00Z"),
    priceTtlSeconds: 600,
    ...rest,
  };
}
