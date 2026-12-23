import { normalizeGtin, parseCondition } from "./identity";
import { parsePriceMinor } from "./extract";
import { FetchRefusedError } from "./fetch-page";
import { hostOf, untrustedText } from "./text";
import type { StoreOffer } from "./types";

/**
 * Price sources: where verify_purchase looks for the same item elsewhere.
 *
 * Each source sits behind one small interface so the orchestrator and the
 * tests don't care which APIs are configured. A source that has no API key
 * says "not_configured" rather than failing, and the verdict lists it under
 * what wasn't checked.
 */

export type OfferQuery = {
  gtin: string | null;
  mpn: string | null;
  brand: string | null;
  title: string | null;
};

export type SourceStatus = "ok" | "no_results" | "not_configured" | "error";

export type SourceResult = {
  source: string;
  status: SourceStatus;
  offers: StoreOffer[];
  /** Caller-safe note: never includes keys or full request URLs. */
  message?: string;
};

export type FetchJson = (
  url: string,
  headers?: Record<string, string>,
) => Promise<{ body: string; fetchedAt: string }>;

export interface OfferSource {
  readonly name: string;
  findOffers(query: OfferQuery, fetchJson: FetchJson): Promise<SourceResult>;
}

const MAX_OFFERS_PER_SOURCE = 20;

const errorResult = (source: string, error: unknown): SourceResult => ({
  source,
  status: "error",
  offers: [],
  message:
    error instanceof FetchRefusedError
      ? error.message
      : error instanceof SyntaxError
        ? "The price service sent back something that wasn't JSON."
        : "The price service failed.",
});

/** An https URL from a feed, normalized and capped, or null. */
export function safeOfferUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const text = url.toString();
    return text.length <= 500 ? text : null;
  } catch {
    return null;
  }
}

/** The GTIN as stores index it: 12-digit UPC-A, 8-digit EAN-8, else 13/14 digits. */
export function searchableGtin(gtin14: string): string {
  if (gtin14.startsWith("000000")) return gtin14.slice(6);
  if (gtin14.startsWith("00")) return gtin14.slice(2);
  return gtin14.startsWith("0") ? gtin14.slice(1) : gtin14;
}

/** Picks the most specific search the query allows. */
function searchTerms(
  query: OfferQuery,
): { q: string; matchedBy: StoreOffer["matchedBy"] } | null {
  const gtin = normalizeGtin(query.gtin);
  if (gtin) {
    // Google and Best Buy index UPC-A as 12 digits; drop GTIN-14 padding.
    return {
      q: searchableGtin(gtin),
      matchedBy: "gtin",
    };
  }
  if (query.mpn) {
    return {
      q: [query.brand, query.mpn].filter(Boolean).join(" "),
      matchedBy: "mpn",
    };
  }
  if (query.title) {
    return { q: query.title.slice(0, 150), matchedBy: "title" };
  }
  return null;
}

/**
 * Google Shopping results through SerpApi (https://serpapi.com/google-shopping-api).
 * Needs SERPAPI_API_KEY. Free plan: 250 searches a month as of Dec 2026.
 *
 * Field names follow SerpApi's documented `shopping_results`; the tests use
 * a fixture in that shape, not a live response.
 */
export class SerpApiShoppingSource implements OfferSource {
  readonly name = "serpapi";

  constructor(private readonly apiKey: string | undefined) {}

  async findOffers(
    query: OfferQuery,
    fetchJson: FetchJson,
  ): Promise<SourceResult> {
    if (!this.apiKey) {
      return {
        source: this.name,
        status: "not_configured",
        offers: [],
        message: "Set SERPAPI_API_KEY to compare Google Shopping prices.",
      };
    }
    const terms = searchTerms(query);
    if (!terms) {
      return {
        source: this.name,
        status: "no_results",
        offers: [],
        message: "Nothing on the page to search by.",
      };
    }
    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_shopping");
    url.searchParams.set("q", terms.q);
    url.searchParams.set("gl", "us");
    url.searchParams.set("hl", "en");
    url.searchParams.set("api_key", this.apiKey);

    try {
      const response = await fetchJson(url.toString());
      return parseSerpApiShopping(
        JSON.parse(response.body),
        terms.matchedBy,
        response.fetchedAt,
      );
    } catch (error) {
      return errorResult(this.name, error);
    }
  }
}

export function parseSerpApiShopping(
  payload: unknown,
  matchedBy: StoreOffer["matchedBy"],
  fetchedAt: string,
): SourceResult {
  const record = (payload ?? {}) as Record<string, unknown>;
  if (typeof record.error === "string") {
    return {
      source: "serpapi",
      status: record.error.includes("hasn't returned any results")
        ? "no_results"
        : "error",
      offers: [],
      message: "SerpApi returned an error.",
    };
  }
  const results = Array.isArray(record.shopping_results)
    ? record.shopping_results
    : [];
  const offers: StoreOffer[] = [];
  for (const item of results.slice(0, MAX_OFFERS_PER_SOURCE)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const priceMinor = parsePriceMinor(row.extracted_price ?? row.price);
    const storeName = untrustedText(row.source, 80);
    if (priceMinor === null || !storeName) continue;
    const link = safeOfferUrl(row.link);
    // A Google redirect link names Google, not the store; drop the host so
    // the store is known by its name instead.
    const linkHost = hostOf(link);
    const aggregator =
      linkHost !== null && /(^|\.)google\.[a-z.]+$/.test(linkHost);
    offers.push({
      storeName,
      host: aggregator ? null : linkHost,
      url: link ?? safeOfferUrl(row.product_link),
      title: untrustedText(row.title, 200),
      priceMinor,
      shippingMinor: parseDelivery(row.delivery ?? row.shipping),
      // Google Shopping marks used and refurbished listings with
      // second_hand_condition; a listing without it is sold as new.
      condition:
        typeof row.second_hand_condition === "string"
          ? (parseCondition(row.second_hand_condition) ?? "used")
          : "new",
      gtin: null,
      mpn: null,
      matchedBy,
      source: {
        kind: "serpapi",
        url: link ?? undefined,
        observedAt: fetchedAt,
      },
    });
  }
  return {
    source: "serpapi",
    status: offers.length ? "ok" : "no_results",
    offers,
  };
}

/** "Free delivery" -> 0, "$5.99 delivery" -> 599, anything else -> unknown. */
export function parseDelivery(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  if (/free/i.test(value)) {
    // "Free delivery on $35+ orders" depends on the cart; treat as unknown.
    return /\$\s?\d|over|orders|min/i.test(value) ? null : 0;
  }
  const amount = value.match(/\$\s?(\d{1,4}(?:,\d{3})*(?:\.\d{2})?)/);
  return amount ? parsePriceMinor(amount[1]) : null;
}

/**
 * Best Buy's Products API (https://bestbuyapis.github.io/api-documentation/).
 * Needs BESTBUY_API_KEY (free developer key). Looks items up by UPC, or by
 * model number when the page has no UPC.
 */
export class BestBuySource implements OfferSource {
  readonly name = "bestbuy";

  constructor(private readonly apiKey: string | undefined) {}

  async findOffers(
    query: OfferQuery,
    fetchJson: FetchJson,
  ): Promise<SourceResult> {
    if (!this.apiKey) {
      return {
        source: this.name,
        status: "not_configured",
        offers: [],
        message: "Set BESTBUY_API_KEY to check Best Buy's price.",
      };
    }
    const gtin = normalizeGtin(query.gtin);
    // A GTIN-14 that starts "00" is a 12-digit UPC-A, the form Best Buy indexes.
    const upc =
      gtin?.startsWith("00") && !gtin.startsWith("000000")
        ? gtin.slice(2)
        : null;
    // Model numbers go into the API's path syntax, so allow only safe characters.
    const model =
      query.mpn && /^[A-Za-z0-9.-]{3,40}$/.test(query.mpn) ? query.mpn : null;
    if (!upc && !model) {
      return {
        source: this.name,
        status: "no_results",
        offers: [],
        message: "Best Buy needs a UPC or a plain model number.",
      };
    }
    const filter = upc ? `upc=${upc}` : `modelNumber=${model}`;
    const url = new URL(`https://api.bestbuy.com/v1/products(${filter})`);
    url.searchParams.set("format", "json");
    url.searchParams.set(
      "show",
      "sku,name,salePrice,regularPrice,url,upc,modelNumber,condition,shippingCost,freeShipping",
    );
    url.searchParams.set("apiKey", this.apiKey);

    try {
      const response = await fetchJson(url.toString());
      return parseBestBuyProducts(
        JSON.parse(response.body),
        upc ? "gtin" : "mpn",
        response.fetchedAt,
      );
    } catch (error) {
      return errorResult(this.name, error);
    }
  }
}

export function parseBestBuyProducts(
  payload: unknown,
  matchedBy: StoreOffer["matchedBy"],
  fetchedAt: string,
): SourceResult {
  const record = (payload ?? {}) as Record<string, unknown>;
  const products = Array.isArray(record.products) ? record.products : [];
  const offers: StoreOffer[] = [];
  for (const item of products.slice(0, MAX_OFFERS_PER_SOURCE)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const priceMinor = parsePriceMinor(row.salePrice ?? row.regularPrice);
    if (priceMinor === null) continue;
    const url = safeOfferUrl(row.url);
    const shipping =
      row.freeShipping === true
        ? 0
        : typeof row.shippingCost === "number"
          ? Math.round(row.shippingCost * 100)
          : parsePriceMinor(row.shippingCost);
    offers.push({
      storeName: "Best Buy",
      host: hostOf(url) ?? "bestbuy.com",
      url,
      title: untrustedText(row.name, 200),
      priceMinor,
      shippingMinor: shipping,
      condition: parseCondition(row.condition) ?? "new",
      gtin: normalizeGtin(row.upc),
      mpn: untrustedText(row.modelNumber, 60),
      matchedBy,
      source: { kind: "bestbuy", url: url ?? undefined, observedAt: fetchedAt },
    });
  }
  return {
    source: "bestbuy",
    status: offers.length ? "ok" : "no_results",
    offers,
  };
}

/** A source with canned offers, for tests and for trying the tool without API keys. */
export class FixtureOfferSource implements OfferSource {
  constructor(
    readonly name: string,
    private readonly offers: StoreOffer[],
  ) {}

  async findOffers(): Promise<SourceResult> {
    return {
      source: this.name,
      status: this.offers.length ? "ok" : "no_results",
      offers: this.offers,
    };
  }
}
