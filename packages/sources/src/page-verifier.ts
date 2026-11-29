/**
 * Reads price and stock from a merchant's product page (schema.org
 * Product/Offer JSON-LD, with Open Graph price tags as a fallback).
 *
 * Security: URLs come from third parties, so fetching is SSRF-guarded:
 * https only on the default port, hostnames must resolve exclusively to
 * public addresses (checked again on every redirect), bounded size and time,
 * no cookies or credentials. Residual risk: DNS can change between the check
 * and the connection; run the worker behind an egress proxy in production.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { readBounded, type FetchLike } from "./http";
import { decimalToMinor, httpsUrl, plainText } from "./text";
import type { Availability } from "./types";

export type PageVerification =
  | {
      status: "verified";
      priceMinor: number;
      currency: string;
      availability: Availability;
      gtin: string | null;
      mpn: string | null;
      brand: string | null;
      imageUrl: string | null;
      finalUrl: string;
    }
  | {
      status: "no_structured_data" | "blocked" | "error";
      reason: string;
    };

export type PageVerifierOptions = {
  fetch?: FetchLike;
  resolveHost?: (hostname: string) => Promise<string[]>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
};

const USER_AGENT = "CaseroPriceCheck/1.0 (+personal shopping assistant)";

// ---------------------------------------------------------------------------
// Address safety
// ---------------------------------------------------------------------------

const v4ToInt = (address: string) =>
  address
    .split(".")
    .reduce((value, octet) => (value << 8) + Number(octet), 0) >>> 0;
const inV4 = (address: string, base: string, bits: number) => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (v4ToInt(address) & mask) === (v4ToInt(base) & mask);
};
const PRIVATE_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !PRIVATE_V4.some(([base, bits]) => inV4(address, base, bits));
  }
  if (family === 6) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]!);
    if (lower === "::" || lower === "::1") return false;
    // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast,
    // 2001:db8::/32 documentation, 64:ff9b::/96 NAT64.
    return !/^(f[cd]|fe[89ab]|ff|2001:0?db8|64:ff9b)/.test(lower);
  }
  return false;
}

const defaultResolve = async (hostname: string) =>
  (await lookup(hostname, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

async function assertSafeUrl(
  raw: string,
  resolveHost: (hostname: string) => Promise<string[]>,
): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "https:")
    throw new Error("Only https pages are checked");
  if (url.port && url.port !== "443") throw new Error("Non-standard port");
  if (url.username || url.password) throw new Error("Credentials in URL");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new Error("Private address");
    return url;
  }
  if (
    !host.includes(".") ||
    /\.(local|internal|localhost|lan|home|corp)$/i.test(host)
  ) {
    throw new Error("Internal hostname");
  }
  const addresses = await resolveHost(host);
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new Error("Host resolves to a non-public address");
  }
  return url;
}

// ---------------------------------------------------------------------------
// Structured data extraction
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = (value: unknown): unknown[] =>
  Array.isArray(value)
    ? value
    : value === undefined || value === null
      ? []
      : [value];
const typeIncludes = (node: JsonObject, wanted: string) =>
  asArray(node["@type"]).some(
    (type) =>
      typeof type === "string" && type.replace(/^.*[/#]/, "") === wanted,
  );

function* walk(node: unknown, depth = 0): Generator<JsonObject> {
  if (depth > 6) return;
  for (const item of asArray(node)) {
    if (!isObject(item)) continue;
    yield item;
    for (const key of [
      "@graph",
      "mainEntity",
      "hasVariant",
      "itemListElement",
    ]) {
      if (key in item) yield* walk(item[key], depth + 1);
    }
  }
}

const availabilityOf = (value: unknown): Availability => {
  const text = typeof value === "string" ? value.replace(/^.*[/#]/, "") : "";
  if (/^(InStock|OnlineOnly|InStoreOnly)$/i.test(text)) return "IN_STOCK";
  if (/^(LimitedAvailability|PreOrder|BackOrder|PreSale)$/i.test(text))
    return "LIMITED";
  if (/^(OutOfStock|SoldOut|Discontinued)$/i.test(text)) return "OUT_OF_STOCK";
  return "UNKNOWN";
};

type ExtractedOffer = {
  priceMinor: number;
  currency: string;
  availability: Availability;
};

function offersOf(product: JsonObject, currencyHint: string): ExtractedOffer[] {
  const offers: ExtractedOffer[] = [];
  for (const offer of asArray(product.offers)) {
    if (!isObject(offer)) continue;
    const spec = asArray(offer.priceSpecification).find(isObject);
    const currency = String(
      offer.priceCurrency ?? spec?.priceCurrency ?? currencyHint,
    ).toUpperCase();
    const rawPrice = offer.price ?? offer.lowPrice ?? spec?.price;
    const priceMinor = decimalToMinor(rawPrice, currency);
    if (priceMinor === null || priceMinor === 0) continue;
    offers.push({
      priceMinor,
      currency,
      availability: availabilityOf(offer.availability),
    });
    // AggregateOffer may nest individual offers.
    if (typeIncludes(offer, "AggregateOffer")) {
      offers.push(...offersOf({ offers: offer.offers }, currency));
    }
  }
  return offers;
}

const metaContent = (html: string, property: string) => {
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`,
    "i",
  );
  const match = html.match(pattern);
  return match ? (match[1] ?? match[2] ?? null) : null;
};

/**
 * Extracts the offer closest to the expected price (pages list several
 * variants), so a $40 variant cannot "verify" a $400 listing or vice versa.
 */
export function extractProductOffer(
  html: string,
  expected: { priceMinor: number; currency: string },
) {
  const scripts = [
    ...html.matchAll(
      /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ].slice(0, 20);
  const products: JsonObject[] = [];
  for (const [, body] of scripts) {
    try {
      for (const node of walk(JSON.parse(body!.trim()))) {
        if (
          typeIncludes(node, "Product") ||
          typeIncludes(node, "ProductGroup")
        ) {
          products.push(node);
        }
      }
    } catch {
      // Malformed JSON-LD is common; ignore that block.
    }
  }

  const candidates: Array<ExtractedOffer & { product: JsonObject | null }> = [];
  for (const product of products) {
    for (const offer of offersOf(product, expected.currency)) {
      candidates.push({ ...offer, product });
    }
  }
  if (candidates.length === 0) {
    const amount =
      metaContent(html, "product:price:amount") ??
      metaContent(html, "og:price:amount");
    const currency = (
      metaContent(html, "product:price:currency") ??
      metaContent(html, "og:price:currency") ??
      expected.currency
    ).toUpperCase();
    const priceMinor = amount ? decimalToMinor(amount, currency) : null;
    if (priceMinor) {
      candidates.push({
        priceMinor,
        currency,
        availability: availabilityOf(metaContent(html, "product:availability")),
        product: null,
      });
    }
  }
  const sameCurrency = candidates.filter(
    (c) => c.currency === expected.currency,
  );
  if (sameCurrency.length === 0) return null;
  const best = sameCurrency.reduce((left, right) =>
    Math.abs(right.priceMinor - expected.priceMinor) <
    Math.abs(left.priceMinor - expected.priceMinor)
      ? right
      : left,
  );
  const product = best.product;
  const brand = product
    ? asArray(product.brand)
        .map((b) => (isObject(b) ? b.name : b))
        .find((b) => typeof b === "string")
    : undefined;
  const image = product
    ? asArray(product.image).map((i) => (isObject(i) ? i.url : i))[0]
    : null;
  const gtin = product
    ? ["gtin", "gtin13", "gtin12", "gtin14", "gtin8"]
        .map((key) => product[key])
        .find((value) => typeof value === "string" || typeof value === "number")
    : undefined;
  return {
    priceMinor: best.priceMinor,
    currency: best.currency,
    availability: best.availability,
    gtin: gtin === undefined ? null : String(gtin).replace(/\D/g, "") || null,
    mpn:
      product && typeof product.mpn === "string"
        ? plainText(product.mpn, 60)
        : null,
    brand: typeof brand === "string" ? plainText(brand, 60) : null,
    imageUrl: httpsUrl(image) ?? httpsUrl(metaContent(html, "og:image")),
  };
}

// ---------------------------------------------------------------------------
// Fetch + verify
// ---------------------------------------------------------------------------

export function createPageVerifier(options: PageVerifierOptions = {}) {
  const doFetch = options.fetch ?? fetch;
  const resolveHost = options.resolveHost ?? defaultResolve;
  const maxRedirects = options.maxRedirects ?? 3;

  return async function verifyPage(
    url: string,
    expected: { priceMinor: number; currency: string },
    signal?: AbortSignal,
  ): Promise<PageVerification> {
    let current: URL;
    try {
      current = await assertSafeUrl(url, resolveHost);
    } catch (error) {
      return { status: "blocked", reason: (error as Error).message };
    }
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 8_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      for (let hop = 0; ; hop += 1) {
        const response = await doFetch(current, {
          redirect: "manual",
          credentials: "omit",
          signal: combined,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml",
          },
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location || hop >= maxRedirects) {
            return { status: "error", reason: "Too many redirects" };
          }
          try {
            current = await assertSafeUrl(
              new URL(location, current).toString(),
              resolveHost,
            );
          } catch (error) {
            return { status: "blocked", reason: (error as Error).message };
          }
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          return {
            status: "error",
            reason: `Page returned HTTP ${response.status}`,
          };
        }
        if (!/html/i.test(response.headers.get("content-type") ?? "")) {
          await response.body?.cancel();
          return { status: "error", reason: "Not an HTML page" };
        }
        const html = await readBounded(
          response,
          options.maxBytes ?? 3 * 1024 * 1024,
        );
        const offer = extractProductOffer(html, expected);
        if (!offer) {
          return {
            status: "no_structured_data",
            reason: "No product price on page",
          };
        }
        return { status: "verified", ...offer, finalUrl: current.toString() };
      }
    } catch (error) {
      return {
        status: "error",
        reason:
          error instanceof Error &&
          ["TimeoutError", "AbortError"].includes(error.name)
            ? "Page took too long"
            : "Page could not be read",
      };
    }
  };
}

export type PageVerifier = ReturnType<typeof createPageVerifier>;
