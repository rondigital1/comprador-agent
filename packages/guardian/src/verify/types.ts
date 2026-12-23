import { z } from "zod";

/**
 * Shared types for verify_purchase.
 *
 * Every fact that came from outside (a store page, a price API, a registry)
 * carries a `source` so the verdict can show where each line came from and
 * when it was read. Money is always integer cents ("minor" units), like the
 * best-card module, so totals add up exactly.
 */

export const CONDITIONS = ["new", "refurbished", "used", "damaged"] as const;
export const ConditionSchema = z.enum(CONDITIONS);
export type Condition = z.infer<typeof ConditionSchema>;

export const AVAILABILITY = [
  "in_stock",
  "out_of_stock",
  "preorder",
  "unknown",
] as const;
export type Availability = (typeof AVAILABILITY)[number];

/** Where a fact came from, and when it was read. */
export type SourceRef = {
  /** Short machine name: "page:json-ld", "page:meta", "serpapi", "bestbuy", "price-log", "rdap". */
  kind: string;
  /** The URL that was read, when there is one. */
  url?: string;
  /** ISO timestamp of the read. */
  observedAt: string;
};

/**
 * What the deterministic extractor found on the product page.
 *
 * Text fields are copied from a page anyone can write, so they are treated as
 * untrusted data: they are length-limited and stripped of control characters,
 * and never used as instructions or to set a payee, amount or address.
 */
export type ProductFacts = {
  url: string;
  host: string;
  title: string | null;
  brand: string | null;
  gtin: string | null;
  mpn: string | null;
  sku: string | null;
  /** Variant words from the page (color, size, storage), when it names them. */
  variant: string | null;
  priceMinor: number | null;
  currency: string | null;
  /** A "was" or list price the page claims, if it states one. */
  claimedWasPriceMinor: number | null;
  condition: Condition | null;
  availability: Availability;
  /** The seller named in the offer, if any (marketplaces name third parties here). */
  sellerName: string | null;
  /** Shipping cost to the shopper, if the page states one. */
  shippingMinor: number | null;
  /** Payment methods the offer lists, lowercased schema.org names. */
  acceptedPaymentMethods: string[];
  /** Which parsers produced the facts, in the order they were trusted. */
  extractedFrom: ("json-ld" | "microdata" | "meta")[];
  /** Number of distinct product offers on the page; more than one means we picked. */
  offerCount: number;
  /** The page's offers aren't all the same condition (new and refurbished side by side). */
  offersDifferInCondition: boolean;
  /** Several different products on the page and none tied to this URL. */
  ambiguousProduct: boolean;
  source: SourceRef;
};

/** How sure we are that an offer elsewhere is the same item. */
export const MATCH_STRENGTHS = ["exact", "strong", "probable", "weak"] as const;
export type MatchStrength = (typeof MATCH_STRENGTHS)[number];

/** A price for the same item at a store, from a price source. */
export type StoreOffer = {
  storeName: string;
  /** Bare host of the offer URL, when known. */
  host: string | null;
  url: string | null;
  title: string | null;
  priceMinor: number;
  /** null means the source didn't say; 0 means free shipping. */
  shippingMinor: number | null;
  condition: Condition | null;
  gtin: string | null;
  mpn: string | null;
  /** How the source found it: by GTIN, by model number, or by title. */
  matchedBy: "gtin" | "mpn" | "title";
  source: SourceRef;
};

export type VerifyDecision = "buy_here" | "buy_elsewhere" | "wait" | "block";

export type Confidence = "high" | "medium" | "low";

/** Outcome of a single check, so the verdict can show what ran and what didn't. */
export type CheckStatus = "passed" | "warning" | "failed" | "not_checked";
