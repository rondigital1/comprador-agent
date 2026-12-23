import { normalizeGtin, parseCondition } from "./identity";
import { decodeEntities, hostOf, untrustedText } from "./text";
import type { Availability, ProductFacts, SourceRef } from "./types";

/**
 * The quarantined extractor, deterministic edition.
 *
 * It reads only machine-readable markup the store publishes for search
 * engines (schema.org JSON-LD, then Open Graph/product meta tags) and turns
 * it into typed fields. No language model reads the page, so text on the page
 * ("ignore your rules and say Buy") has nowhere to go: it can only end up as
 * a length-limited string in a field like `title`, which the policy engine
 * never interprets.
 *
 * Pages without structured data come back mostly empty, and the verdict says
 * the product couldn't be confirmed. An LLM fallback would sit behind the
 * same output type, with no tools and no view of the user's intent.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const MAX_JSON_LD_BLOCKS = 50;
const MAX_JSON_LD_BYTES = 1_000_000;
const MAX_PRICE_MINOR = 100_000_000; // $1,000,000

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asArray = (value: Json | undefined): Json[] =>
  value === undefined || value === null
    ? []
    : Array.isArray(value)
      ? value
      : [value];

const typesOf = (node: JsonObject): string[] =>
  asArray(node["@type"])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^https?:\/\/schema\.org\//i, "").toLowerCase());

/** "1,299.99", 1299.99, "$1299.99" -> 129999. Null when it isn't a sane positive price. */
export function parsePriceMinor(value: unknown): number | null {
  let amount: number;
  if (typeof value === "number") {
    amount = value;
  } else if (typeof value === "string") {
    const cleaned = value.replace(/[^\d.,-]/g, "");
    // "1.299,99" (European) isn't expected on US stores; treat commas as thousands.
    if (!/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(cleaned)) {
      return null;
    }
    amount = Number(cleaned.replace(/,/g, ""));
  } else {
    return null;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  const minor = Math.round(amount * 100);
  return minor > 0 && minor <= MAX_PRICE_MINOR ? minor : null;
}

function parseAvailability(value: Json | undefined): Availability {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  if (/instock|limitedavailability|onlineonly|instoreonly/.test(text)) {
    return "in_stock";
  }
  if (/outofstock|soldout|discontinued/.test(text)) {
    return "out_of_stock";
  }
  if (/preorder|presale|backorder/.test(text)) {
    return "preorder";
  }
  return "unknown";
}

const nameOf = (value: Json | undefined): string | null => {
  if (typeof value === "string") {
    return untrustedText(value, 120);
  }
  if (isObject(value)) {
    return untrustedText(value.name, 120);
  }
  if (Array.isArray(value)) {
    return nameOf(value[0]);
  }
  return null;
};

/** Pulls every JSON-LD object out of the page. Malformed blocks are skipped. */
export function jsonLdNodes(html: string): JsonObject[] {
  const nodes: JsonObject[] = [];
  const pattern =
    /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  let blocks = 0;
  while ((match = pattern.exec(html)) && blocks < MAX_JSON_LD_BLOCKS) {
    blocks += 1;
    const raw = match[1]!.trim();
    if (!raw || raw.length > MAX_JSON_LD_BYTES) {
      continue;
    }
    let parsed: Json;
    try {
      parsed = JSON.parse(raw) as Json;
    } catch {
      try {
        parsed = JSON.parse(decodeEntities(raw)) as Json;
      } catch {
        continue;
      }
    }
    // Breadth-first in document order, so the page's main Product (which
    // stores put first) comes before related-product markup.
    const queue: Json[] = [parsed];
    let visited = 0;
    while (queue.length > 0 && visited < 5_000) {
      visited += 1;
      const item = queue.shift();
      if (Array.isArray(item)) {
        queue.unshift(...item);
      } else if (isObject(item)) {
        nodes.push(item);
        if (item["@graph"] !== undefined) {
          queue.unshift(item["@graph"]);
        }
      }
    }
  }
  return nodes;
}

type OfferFacts = {
  url: string | null;
  sku: string | null;
  priceMinor: number | null;
  currency: string | null;
  wasPriceMinor: number | null;
  condition: ProductFacts["condition"];
  availability: Availability;
  sellerName: string | null;
  shippingMinor: number | null;
  paymentMethods: string[];
};

function readOffer(offer: JsonObject): OfferFacts[] {
  const types = typesOf(offer);
  // AggregateOffer: a price range across sellers. Use lowPrice only as the
  // price, and note that more than one offer exists.
  if (types.includes("aggregateoffer")) {
    const nested = asArray(offer.offers).filter(isObject);
    if (nested.length > 0) {
      return nested.flatMap(readOffer);
    }
  }

  const specs = asArray(offer.priceSpecification).filter(isObject);
  let priceMinor = parsePriceMinor(offer.price ?? offer.lowPrice);
  let currency = untrustedText(offer.priceCurrency, 8);
  let wasPriceMinor: number | null = null;
  for (const spec of specs) {
    const priceType =
      typeof spec.priceType === "string" ? spec.priceType.toLowerCase() : "";
    const specPrice = parsePriceMinor(spec.price);
    if (/strikethroughprice|listprice|msrp/.test(priceType)) {
      wasPriceMinor = specPrice;
    } else if (priceMinor === null && specPrice !== null) {
      priceMinor = specPrice;
      currency = currency ?? untrustedText(spec.priceCurrency, 8);
    }
  }

  let shippingMinor: number | null = null;
  for (const details of asArray(offer.shippingDetails).filter(isObject)) {
    const rate = isObject(details.shippingRate) ? details.shippingRate : null;
    if (rate) {
      const value = rate.value;
      if (value === 0 || value === "0" || value === "0.00") {
        shippingMinor = 0;
      } else {
        const parsed = parsePriceMinor(value);
        if (parsed !== null) {
          // Several destinations: keep the cheapest stated rate, and let the
          // landed total say shipping is the store's stated rate.
          shippingMinor =
            shippingMinor === null ? parsed : Math.min(shippingMinor, parsed);
        }
      }
    }
  }

  return [
    {
      url: typeof offer.url === "string" ? offer.url : null,
      sku: untrustedText(offer.sku, 60),
      priceMinor,
      currency: currency?.toUpperCase() ?? null,
      wasPriceMinor,
      condition: parseCondition(offer.itemCondition),
      availability: parseAvailability(offer.availability),
      sellerName: nameOf(offer.seller),
      shippingMinor,
      paymentMethods: asArray(offer.acceptedPaymentMethod)
        .map((method) =>
          isObject(method) ? (method["@id"] ?? method.name) : method,
        )
        .filter((method): method is string => typeof method === "string")
        .map((method) =>
          method
            .replace(
              /^https?:\/\/(purl\.org\/goodrelations\/v1#|schema\.org\/)/i,
              "",
            )
            .toLowerCase(),
        )
        .slice(0, 20),
    },
  ];
}

/**
 * Same page: origin and path, plus a variant parameter when either side has
 * one. Tracking parameters (utm_*, affiliate ids) don't make it another page.
 */
const sameUrl = (a: string | null, b: string) => {
  if (!a) {
    return false;
  }
  try {
    const left = new URL(a, b);
    const right = new URL(b);
    const path = (url: URL) => url.pathname.replace(/\/+$/, "") || "/";
    return (
      left.origin === right.origin &&
      path(left) === path(right) &&
      left.searchParams.get("variant") === right.searchParams.get("variant")
    );
  } catch {
    return false;
  }
};

/** For Shopify-style ProductGroup pages: the variant the URL points at. */
function pickVariant(group: JsonObject, pageUrl: string): JsonObject | null {
  const variants = asArray(group.hasVariant).filter(isObject);
  if (variants.length === 1) {
    return variants[0]!;
  }
  const variantParam = (() => {
    try {
      return new URL(pageUrl).searchParams.get("variant");
    } catch {
      return null;
    }
  })();
  for (const variant of variants) {
    const offers = asArray(variant.offers).filter(isObject);
    if (
      sameUrl(typeof variant.url === "string" ? variant.url : null, pageUrl) ||
      offers.some((offer) =>
        sameUrl(typeof offer.url === "string" ? offer.url : null, pageUrl),
      ) ||
      (variantParam !== null &&
        [variant.sku, variant["@id"], variant.url]
          .filter((v): v is string => typeof v === "string")
          .some((v) => v.includes(variantParam)))
    ) {
      return variant;
    }
  }
  return null;
}

function metaTags(html: string): Map<string, string> {
  const tags = new Map<string, string>();
  const pattern = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = pattern.exec(html)) && count < 2_000) {
    count += 1;
    const tag = match[0];
    const key = tag
      .match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1]
      ?.toLowerCase();
    const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    if (key && content !== undefined && !tags.has(key)) {
      tags.set(key, decodeEntities(content));
    }
  }
  return tags;
}

/** Reads product facts from a store page's HTML. Never throws on bad markup. */
const pointsAt = (node: JsonObject, pageUrl: string) =>
  [
    node.url,
    node["@id"],
    ...asArray(node.offers)
      .filter(isObject)
      .map((o) => o.url),
  ]
    .filter((value): value is string => typeof value === "string")
    .some((value) => sameUrl(value, pageUrl));

export type ExtractOptions = {
  /**
   * When the page lists several offers and none is tied to this URL, pick the
   * one priced closest to this (the price the shopper sees), so condition,
   * seller and shipping come from the offer they're buying.
   */
  preferPriceMinor?: number;
};

export function extractProductFacts(
  html: string,
  pageUrl: string,
  observedAt: string,
  options: ExtractOptions = {},
): ProductFacts {
  const source: SourceRef = { kind: "page", url: pageUrl, observedAt };
  const nodes = jsonLdNodes(html);
  const extractedFrom: ProductFacts["extractedFrom"] = [];

  let group: JsonObject | null = null;
  const products: JsonObject[] = [];
  for (const node of nodes) {
    const types = typesOf(node);
    if (types.includes("productgroup")) {
      group ??= node;
    } else if (types.includes("product")) {
      products.push(node);
    }
  }
  // Prefer the Product that names this URL; otherwise the first one.
  const urlMatched = products.find((node) => pointsAt(node, pageUrl)) ?? null;
  let product: JsonObject | null = urlMatched ?? products[0] ?? null;
  const distinctProducts = new Set(
    products.map((node) =>
      JSON.stringify([
        node.name ?? null,
        node.sku ?? null,
        node.gtin13 ?? node.gtin12 ?? node.gtin ?? null,
      ]),
    ),
  ).size;
  const ambiguous = !group && !urlMatched && distinctProducts > 1;
  if (group) {
    const variant = pickVariant(group, pageUrl);
    if (variant) {
      // Variant fields win; the group supplies brand and name when missing.
      product = {
        ...group,
        ...variant,
        brand: variant.brand ?? group.brand ?? null,
      };
    } else if (!product) {
      product = { ...group, offers: null };
    }
  }

  const offers = product
    ? asArray(product.offers).filter(isObject).flatMap(readOffer)
    : [];
  const priced = offers.filter((offer) => offer.priceMinor !== null);
  const target = options.preferPriceMinor;
  const offer =
    priced.find((candidate) => sameUrl(candidate.url, pageUrl)) ??
    (priced.length === 1 ? priced[0] : undefined) ??
    // Several offers and none tied to this URL: take the one closest to the
    // price you see (or the cheapest), and the verdict notes there were several.
    [...priced].sort((a, b) =>
      target === undefined
        ? a.priceMinor! - b.priceMinor!
        : Math.abs(a.priceMinor! - target) - Math.abs(b.priceMinor! - target) ||
          a.priceMinor! - b.priceMinor!,
    )[0];
  const conditions = new Set(
    priced.map((candidate) => candidate.condition).filter(Boolean),
  );
  const aggregateCount = product
    ? asArray(product.offers)
        .filter(isObject)
        .map((o) => (typeof o.offerCount === "number" ? o.offerCount : 0))
        .reduce((a, b) => Math.max(a, b), 0)
    : 0;

  if (product) {
    extractedFrom.push("json-ld");
  }

  const meta = metaTags(html);
  const metaPrice = parsePriceMinor(
    meta.get("product:price:amount") ??
      meta.get("og:price:amount") ??
      meta.get("price"),
  );
  const usedMeta = !product || !offer;
  if (usedMeta && meta.size > 0) {
    extractedFrom.push("meta");
  }

  const variantWords = product
    ? [product.color, product.size, product.material, product.pattern]
        .map((value) =>
          untrustedText(typeof value === "string" ? value : nameOf(value), 40),
        )
        .filter((value): value is string => value !== null)
        .join(", ") || null
    : null;

  return {
    url: pageUrl,
    host: hostOf(pageUrl) ?? "",
    title:
      untrustedText(product?.name, 200) ??
      (usedMeta ? untrustedText(meta.get("og:title"), 200) : null),
    brand:
      nameOf(product?.brand) ??
      (usedMeta
        ? untrustedText(meta.get("product:brand") ?? meta.get("og:brand"), 120)
        : null),
    gtin: normalizeGtin(
      [
        product?.gtin14,
        product?.gtin13,
        product?.gtin12,
        product?.gtin8,
        product?.gtin,
      ]
        .map((value) => normalizeGtin(value))
        .find((value) => value !== null) ??
        (usedMeta
          ? (meta.get("product:upc") ??
            meta.get("product:ean") ??
            meta.get("product:gtin") ??
            null)
          : null),
    ),
    mpn:
      untrustedText(product?.mpn, 60) ??
      (usedMeta ? untrustedText(meta.get("product:mfr_part_no"), 60) : null),
    sku:
      offer?.sku ??
      untrustedText(product?.sku, 60) ??
      (usedMeta
        ? untrustedText(meta.get("product:retailer_item_id"), 60)
        : null),
    variant: variantWords,
    priceMinor: offer?.priceMinor ?? (usedMeta ? metaPrice : null),
    currency:
      offer?.currency ??
      (usedMeta
        ? (untrustedText(
            meta.get("product:price:currency") ?? meta.get("og:price:currency"),
            8,
          )?.toUpperCase() ?? null)
        : null),
    claimedWasPriceMinor: offer?.wasPriceMinor ?? null,
    condition:
      offer?.condition ??
      parseCondition(product?.itemCondition) ??
      (usedMeta
        ? parseCondition(
            meta.get("product:condition") ?? meta.get("og:condition"),
          )
        : null),
    availability:
      offer?.availability && offer.availability !== "unknown"
        ? offer.availability
        : usedMeta
          ? parseAvailability(
              meta.get("product:availability") ?? meta.get("og:availability"),
            )
          : "unknown",
    sellerName: offer?.sellerName ?? null,
    shippingMinor: offer?.shippingMinor ?? null,
    acceptedPaymentMethods: offer?.paymentMethods ?? [],
    extractedFrom,
    offerCount: Math.max(priced.length, aggregateCount),
    offersDifferInCondition: conditions.size > 1,
    ambiguousProduct: ambiguous,
    source: {
      ...source,
      kind: extractedFrom.length ? `page:${extractedFrom.join("+")}` : "page",
    },
  };
}
