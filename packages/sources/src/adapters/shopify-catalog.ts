/**
 * Shopify Global Catalog (UCP Catalog over MCP).
 * Docs: https://shopify.dev/docs/agents/catalog/global-catalog
 *
 * - No API key: requests carry an agent profile URL in meta.ucp-agent.profile.
 * - Prices are integer minor units. Cache price/availability <= 10 minutes,
 *   product metadata <= 24 hours (Catalog usage guidelines).
 * - "external" offers are indexed from merchants' own sites: price is
 *   indicative, stock is not tracked, and the listing must link to
 *   variants[].url and name the seller.
 */
import { z } from "zod";

import { requestJson, type FetchLike } from "../http";
import { httpsUrl, plainText, registrableHost } from "../text";
import type {
  Availability,
  RefreshContext,
  ShopperLocation,
  SourceAdapter,
  SourceListing,
  SourceSearchRequest,
} from "../types";

export const SHOPIFY_CATALOG_ENDPOINT =
  "https://catalog.shopify.com/api/ucp/mcp";
export const SHOPIFY_DEFAULT_AGENT_PROFILE =
  "https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/valid-with-capabilities.json";
/** Catalog usage guidelines: price and availability cache up to 10 minutes. */
export const SHOPIFY_PRICE_TTL_SECONDS = 600;
const LOOKUP_BATCH = 50;
const MAX_LIMIT = 50;

const Amount = z.object({
  amount: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const Rating = z
  .object({ value: z.number(), count: z.number().int().nullish() })
  .partial()
  .nullish();
const Variant = z.object({
  id: z.string().min(1),
  title: z.string().nullish(),
  source: z.string().nullish(),
  url: z.string().nullish(),
  price: Amount.nullish(),
  list_price: Amount.nullish(),
  availability: z
    .object({
      available: z.boolean().nullish(),
      running_low: z.boolean().nullish(),
    })
    .nullish(),
  condition: z.array(z.string()).nullish(),
  rating: Rating,
  media: z
    .array(z.object({ url: z.string().nullish() }).passthrough())
    .nullish(),
  seller: z
    .object({
      name: z.string().nullish(),
      domain: z.string().nullish(),
      url: z.string().nullish(),
    })
    .passthrough()
    .nullish(),
  inputs: z.array(z.object({ id: z.string() }).passthrough()).nullish(),
});
const Product = z.object({
  id: z.string(),
  title: z.string().nullish(),
  description: z
    .object({ plain: z.string().nullish() })
    .passthrough()
    .nullish(),
  media: z
    .array(z.object({ type: z.string().nullish(), url: z.string().nullish() }))
    .nullish(),
  rating: Rating,
  variants: z.array(z.unknown()).nullish(),
});
const Envelope = z.object({
  result: z
    .object({
      isError: z.boolean().nullish(),
      content: z
        .array(z.object({ text: z.string().nullish() }).passthrough())
        .nullish(),
      structuredContent: z
        .object({
          products: z.array(z.unknown()).nullish(),
          messages: z
            .array(
              z
                .object({
                  type: z.string().nullish(),
                  code: z.string().nullish(),
                  content: z.string().nullish(),
                })
                .passthrough(),
            )
            .nullish(),
        })
        .passthrough()
        .nullish(),
    })
    .nullish(),
  error: z.object({ message: z.string().nullish() }).passthrough().nullish(),
});

export type ShopifyCatalogOptions = {
  fetch?: FetchLike;
  endpoint?: string;
  agentProfileUrl?: string;
  /** Include offers indexed from non-Shopify sites (US only). */
  includeExternal?: boolean;
  timeoutMs?: number;
};

type ParsedVariant = z.infer<typeof Variant>;
type ParsedProduct = z.infer<typeof Product>;

function toListing(
  product: ParsedProduct,
  variant: ParsedVariant,
  currency: string,
  observedAt: Date,
): SourceListing | null {
  if (!variant.price || variant.price.currency !== currency) return null;
  const url = httpsUrl(variant.url);
  if (!url) return null;
  const external = variant.source === "external";
  const sellerDomain =
    registrableHost(variant.seller?.domain) ??
    registrableHost(variant.seller?.url) ??
    registrableHost(url);
  const sellerName =
    plainText(variant.seller?.name, 120) ?? sellerDomain ?? "Unknown seller";
  const available = variant.availability?.available;
  const availability: Availability = external
    ? "UNKNOWN" // stock is not tracked for external offers
    : available === false
      ? "OUT_OF_STOCK"
      : variant.availability?.running_low
        ? "LIMITED"
        : "IN_STOCK";
  // Only the offer's own rating speaks to this seller; product-level ratings
  // aggregate every merchant selling the product.
  const rating = variant.rating;
  const conditions = variant.condition ?? [];
  const variantTitle = plainText(variant.title, 160);
  const productTitle =
    plainText(product.title, 240) ?? variantTitle ?? "Product";
  return {
    source: "shopify_catalog",
    sourceListingId: variant.id,
    title:
      variantTitle &&
      variantTitle !== productTitle &&
      !productTitle.includes(variantTitle)
        ? `${productTitle} (${variantTitle})`.slice(0, 240)
        : productTitle,
    brand: null,
    description: plainText(product.description?.plain, 600),
    url,
    imageUrl:
      httpsUrl(variant.media?.[0]?.url) ??
      httpsUrl(
        product.media?.find((m) => m.type === "image")?.url ??
          product.media?.[0]?.url,
      ),
    price: { amountMinor: variant.price.amount, currency },
    listPrice:
      variant.list_price && variant.list_price.amount > variant.price.amount
        ? { amountMinor: variant.list_price.amount, currency }
        : null,
    shipping: null,
    availability,
    condition: conditions.includes("secondhand")
      ? "used"
      : conditions.includes("new")
        ? "new"
        : "unknown",
    seller: {
      name: sellerName,
      domain: sellerDomain,
      kind: external ? "external_store" : "shopify_merchant",
      ratingValue: typeof rating?.value === "number" ? rating.value : null,
      ratingCount: typeof rating?.count === "number" ? rating.count : null,
      feedbackPercent: null,
      feedbackScore: null,
      topRated: false,
    },
    shipsTo: "yes",
    identifiers: { gtin: null, mpn: null, productGroup: product.id },
    priceVerification: external ? "INDICATIVE" : "SOURCE_API",
    observedAt,
    priceTtlSeconds: SHOPIFY_PRICE_TTL_SECONDS,
  };
}

/** Parses a search or lookup envelope into listings (all priced variants). */
export function parseShopifyCatalogResponse(
  body: unknown,
  currency: string,
  observedAt = new Date(),
) {
  const envelope = Envelope.parse(body);
  if (envelope.error || envelope.result?.isError) {
    const detail =
      envelope.error?.message ??
      envelope.result?.content
        ?.map((part) => part.text)
        .filter(Boolean)
        .join(" ") ??
      "unknown error";
    throw new Error(`Shopify Catalog error: ${detail.slice(0, 200)}`);
  }
  const content = envelope.result?.structuredContent;
  if (!content)
    throw new Error("Shopify Catalog returned no structured content");

  const listings: Array<{ listing: SourceListing; inputIds: string[] }> = [];
  for (const rawProduct of content.products ?? []) {
    const product = Product.safeParse(rawProduct);
    if (!product.success) continue;
    for (const rawVariant of product.data.variants ?? []) {
      const variant = Variant.safeParse(rawVariant);
      if (!variant.success) continue;
      const listing = toListing(
        product.data,
        variant.data,
        currency,
        observedAt,
      );
      if (listing) {
        listings.push({
          listing,
          inputIds: (variant.data.inputs ?? []).map((input) => input.id),
        });
      }
    }
  }
  const notFound = (content.messages ?? [])
    .filter((message) => message.code === "not_found" && message.content)
    .map((message) => message.content as string);
  return { listings, notFound };
}

const shipsTo = (location: ShopperLocation) => ({
  country: location.country,
  ...(location.regionCode ? { region: location.regionCode } : {}),
  ...(location.postalCode ? { postal_code: location.postalCode } : {}),
});

export function createShopifyCatalogAdapter(
  options: ShopifyCatalogOptions = {},
): SourceAdapter {
  const endpoint = options.endpoint ?? SHOPIFY_CATALOG_ENDPOINT;
  const profile = options.agentProfileUrl ?? SHOPIFY_DEFAULT_AGENT_PROFILE;
  const includeExternal = options.includeExternal ?? true;

  const call = (
    name: string,
    catalog: Record<string, unknown>,
    signal?: AbortSignal,
  ) =>
    requestJson(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "tools/call",
          id: 1,
          params: {
            name,
            arguments: { meta: { "ucp-agent": { profile } }, catalog },
          },
        }),
      },
      { fetch: options.fetch, timeoutMs: options.timeoutMs, signal },
    );

  return {
    id: "shopify_catalog",
    label: "Shopify Catalog",
    supports: () => true,

    async search(request: SourceSearchRequest) {
      // External offers only cover merchants selling to the US.
      const external = includeExternal && request.location.country === "US";
      const body = await call(
        "search_catalog",
        {
          query: request.query,
          view: "compact",
          ...(external ? { sources: ["shopify", "external"] } : {}),
          filters: {
            available: true,
            ships_to: shipsTo(request.location),
            ...(request.maxPriceMinor !== null
              ? { price: { max: request.maxPriceMinor } }
              : {}),
            ...(request.condition === "new" ? { condition: ["new"] } : {}),
          },
          context: {
            address_country: request.location.country,
            ...(request.location.regionCode
              ? { address_region: request.location.regionCode }
              : {}),
            ...(request.location.postalCode
              ? { postal_code: request.location.postalCode }
              : {}),
            currency: request.currency,
            ...(request.intent ? { intent: request.intent.slice(0, 300) } : {}),
          },
          pagination: {
            limit: Math.min(MAX_LIMIT, Math.max(1, request.limit)),
          },
        },
        request.signal,
      );
      return parseShopifyCatalogResponse(body, request.currency).listings.map(
        ({ listing }) => listing,
      );
    },

    async refresh(ids: string[], context: RefreshContext) {
      const results = new Map<string, SourceListing | null>();
      for (let start = 0; start < ids.length; start += LOOKUP_BATCH) {
        const batch = ids.slice(start, start + LOOKUP_BATCH);
        const body = await call(
          "lookup_catalog",
          {
            ids: batch,
            view: "compact",
            // Include unavailable variants so sold-out items are reported as such.
            filters: { available: false, ships_to: shipsTo(context.location) },
            context: {
              address_country: context.location.country,
              currency: context.currency,
            },
          },
          context.signal,
        );
        const { listings, notFound } = parseShopifyCatalogResponse(
          body,
          context.currency,
        );
        for (const { listing, inputIds } of listings) {
          for (const id of [listing.sourceListingId, ...inputIds]) {
            if (batch.includes(id)) results.set(id, listing);
          }
        }
        for (const id of notFound)
          if (batch.includes(id)) results.set(id, null);
      }
      return results;
    },
  };
}
