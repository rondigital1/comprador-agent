/**
 * Best Buy Products API (US only). https://bestbuyapis.github.io/api-documentation/
 * Best Buy is the seller, so listings are first-party.
 */
import { requestJson, type FetchLike } from "../http";
import { decimalToMinor, httpsUrl, plainText } from "../text";
import type {
  RefreshContext,
  SourceAdapter,
  SourceListing,
  SourceSearchRequest,
} from "../types";

const API = "https://api.bestbuy.com/v1/products";
const SHOW = [
  "sku",
  "name",
  "salePrice",
  "regularPrice",
  "url",
  "image",
  "manufacturer",
  "modelNumber",
  "upc",
  "onlineAvailability",
  "freeShipping",
  "shippingCost",
  "customerReviewAverage",
  "customerReviewCount",
  "shortDescription",
].join(",");
const PRICE_TTL_SECONDS = 900;

export type BestBuyOptions = {
  apiKey: string;
  fetch?: FetchLike;
  timeoutMs?: number;
};

/** Best Buy query terms: letters, digits and a few safe symbols only. */
const terms = (query: string) =>
  query
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}.-]/gu, ""))
    .filter(Boolean)
    .slice(0, 8);

export function parseBestBuyProduct(
  raw: Record<string, unknown>,
  observedAt = new Date(),
): SourceListing | null {
  const sku = raw.sku === undefined || raw.sku === null ? "" : String(raw.sku);
  const url = httpsUrl(raw.url);
  const price = decimalToMinor(raw.salePrice, "USD");
  if (!/^\d{4,12}$/.test(sku) || !url || price === null) return null;
  const regular = decimalToMinor(raw.regularPrice, "USD");
  const shipping =
    raw.freeShipping === true ? 0 : decimalToMinor(raw.shippingCost, "USD");
  return {
    source: "bestbuy",
    sourceListingId: sku,
    title: plainText(raw.name, 240) ?? `Best Buy ${sku}`,
    brand: plainText(raw.manufacturer, 60),
    description: plainText(raw.shortDescription, 600),
    url,
    imageUrl: httpsUrl(raw.image),
    price: { amountMinor: price, currency: "USD" },
    listPrice:
      regular !== null && regular > price
        ? { amountMinor: regular, currency: "USD" }
        : null,
    shipping:
      shipping === null ? null : { amountMinor: shipping, currency: "USD" },
    availability:
      raw.onlineAvailability === false ? "OUT_OF_STOCK" : "IN_STOCK",
    condition: "new",
    seller: {
      name: "Best Buy",
      domain: "bestbuy.com",
      kind: "first_party",
      ratingValue:
        typeof raw.customerReviewAverage === "number"
          ? raw.customerReviewAverage
          : null,
      ratingCount:
        typeof raw.customerReviewCount === "number"
          ? raw.customerReviewCount
          : null,
      feedbackPercent: null,
      feedbackScore: null,
      topRated: false,
    },
    shipsTo: "yes",
    identifiers: {
      gtin: typeof raw.upc === "string" ? raw.upc : null,
      mpn: plainText(raw.modelNumber, 60),
      productGroup: null,
    },
    priceVerification: "SOURCE_API",
    observedAt,
    priceTtlSeconds: PRICE_TTL_SECONDS,
  };
}

export function createBestBuyAdapter(options: BestBuyOptions): SourceAdapter {
  const get = (selector: string, pageSize: number, signal?: AbortSignal) => {
    const url = `${API}(${selector})?apiKey=${encodeURIComponent(options.apiKey)}&format=json&pageSize=${pageSize}&show=${SHOW}`;
    return requestJson<{ products?: Record<string, unknown>[] }>(
      url,
      {},
      { fetch: options.fetch, timeoutMs: options.timeoutMs, signal },
    );
  };

  return {
    id: "bestbuy",
    label: "Best Buy",
    supports: (location) => location.country === "US",

    async search(request: SourceSearchRequest) {
      const words = terms(request.query);
      if (words.length === 0) return [];
      const selector = [
        ...words.map((word) => `search=${encodeURIComponent(word)}`),
        "onlineAvailability=true",
        ...(request.maxPriceMinor !== null
          ? [`salePrice<=${(request.maxPriceMinor / 100).toFixed(2)}`]
          : []),
      ].join("&");
      const body = await get(
        selector,
        Math.min(50, request.limit),
        request.signal,
      );
      const observedAt = new Date();
      return (body.products ?? [])
        .map((raw) => parseBestBuyProduct(raw, observedAt))
        .filter((listing): listing is SourceListing => listing !== null);
    },

    async refresh(ids: string[], context: RefreshContext) {
      const results = new Map<string, SourceListing | null>();
      const valid = ids.filter((id) => /^\d{4,12}$/.test(id));
      for (let start = 0; start < valid.length; start += 50) {
        const batch = valid.slice(start, start + 50);
        const body = await get(
          `sku in(${batch.join(",")})`,
          batch.length,
          context.signal,
        );
        for (const raw of body.products ?? []) {
          const listing = parseBestBuyProduct(raw);
          if (listing) results.set(listing.sourceListingId, listing);
        }
        // Best Buy omits SKUs that no longer exist.
        for (const id of batch) if (!results.has(id)) results.set(id, null);
      }
      return results;
    },
  };
}
