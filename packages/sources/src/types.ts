/**
 * Source adapter contract. Every product source (catalog APIs, marketplaces,
 * web discovery) maps its results into SourceListing so the rest of the
 * pipeline (verification, quality, dedupe, ranking) is source-agnostic.
 *
 * Adding a source = implement SourceAdapter and register it in registry.ts.
 */

export type Money = { amountMinor: number; currency: string };

export type ShopperLocation = {
  /** ISO 3166-1 alpha-2, e.g. "US". */
  country: string;
  /** Region code when known (e.g. "CA" for California). */
  regionCode: string | null;
  postalCode: string | null;
};

export type SourceSearchRequest = {
  query: string;
  /** Free-text buyer intent for sources that use it for relevance. */
  intent: string | null;
  location: ShopperLocation;
  currency: string;
  /** Inclusive price cap in minor units, or null. */
  maxPriceMinor: number | null;
  condition: "new" | "any";
  /** Results wanted from this source. */
  limit: number;
  signal?: AbortSignal;
};

export type Availability = "IN_STOCK" | "LIMITED" | "OUT_OF_STOCK" | "UNKNOWN";
export type Condition = "new" | "used" | "refurbished" | "unknown";

/**
 * How much the price can be trusted:
 * - SOURCE_API: the seller's own feed through an official API.
 * - MERCHANT_PAGE: read from the merchant's product page structured data.
 * - INDICATIVE: a third-party index of the merchant's page; may lag.
 * - MODEL_READ: read by a model from search results; least reliable.
 */
export type PriceVerification =
  "SOURCE_API" | "MERCHANT_PAGE" | "INDICATIVE" | "MODEL_READ";

export type SellerKind =
  | "first_party" // the source is the retailer (e.g. Best Buy API)
  | "shopify_merchant" // published through Shopify
  | "marketplace_seller" // third-party seller on a marketplace (eBay)
  | "external_store" // independent site indexed by a catalog
  | "web"; // found by open web search

export type Seller = {
  name: string;
  domain: string | null;
  kind: SellerKind;
  /** Product or offer rating, 0-5 scale. */
  ratingValue: number | null;
  ratingCount: number | null;
  /** Marketplace seller feedback, 0-100. */
  feedbackPercent: number | null;
  feedbackScore: number | null;
  topRated: boolean;
};

export type ProductIdentifiers = {
  gtin: string | null;
  mpn: string | null;
  /** Source-provided product cluster id (e.g. Shopify UPID, eBay ePID). */
  productGroup: string | null;
};

export type SourceListing = {
  source: string;
  /** Stable id the same source accepts for refresh(). */
  sourceListingId: string;
  title: string;
  brand: string | null;
  description: string | null;
  url: string;
  imageUrl: string | null;
  price: Money;
  listPrice: Money | null;
  /** null = unknown; amountMinor 0 = free. */
  shipping: Money | null;
  availability: Availability;
  condition: Condition;
  seller: Seller;
  /** "yes" when the source filtered by the shopper's ship-to location. */
  shipsTo: "yes" | "unknown";
  identifiers: ProductIdentifiers;
  priceVerification: PriceVerification;
  observedAt: Date;
  /** How long the price may be shown before it must be re-checked. */
  priceTtlSeconds: number;
  /** Optional source-specific hints (e.g. model-read attributes). */
  hints?: Record<string, unknown>;
};

export type RefreshContext = {
  location: ShopperLocation;
  currency: string;
  signal?: AbortSignal;
};

export interface SourceAdapter {
  readonly id: string;
  readonly label: string;
  /** Whether this source can serve shoppers at this location. */
  supports(location: ShopperLocation): boolean;
  search(request: SourceSearchRequest): Promise<SourceListing[]>;
  /**
   * Re-reads current price and availability. Returns one entry per id:
   * a fresh listing, or null when the listing no longer exists.
   * Ids missing from the map could not be checked this time.
   */
  refresh?(
    ids: string[],
    context: RefreshContext,
  ): Promise<Map<string, SourceListing | null>>;
}

export type SourceReport = {
  source: string;
  label: string;
  status: "ok" | "error" | "timeout" | "skipped";
  count: number;
  durationMs: number;
  message?: string;
};

export const landedMinor = (
  listing: Pick<SourceListing, "price" | "shipping">,
) => listing.price.amountMinor + (listing.shipping?.amountMinor ?? 0);
