/**
 * eBay Browse API (Buy APIs). OpenAPI:
 * https://developer.ebay.com/api-docs/master/buy/browse/openapi/3/buy_browse_v1_oas3.json
 *
 * Auth: OAuth client-credentials token (scope https://api.ebay.com/oauth/api_scope),
 * cached until shortly before expiry. Search is limited to fixed-price
 * listings that deliver to the shopper's country, with the shopper's
 * country/ZIP sent as X-EBAY-C-ENDUSERCTX for shipping estimates.
 */
import { z } from "zod";

import { requestJson, SourceHttpError, type FetchLike } from "../http";
import { decimalToMinor, httpsUrl, plainText, registrableHost } from "../text";
import type {
  Availability,
  Condition,
  RefreshContext,
  ShopperLocation,
  SourceAdapter,
  SourceListing,
  SourceSearchRequest,
} from "../types";

const API = "https://api.ebay.com";
const SCOPE = "https://api.ebay.com/oauth/api_scope";
/** eBay data has no published cache cap; re-check prices on the same cadence. */
const PRICE_TTL_SECONDS = 900;
const MAX_LIMIT = 50;

const MARKETPLACES: Record<string, string> = {
  US: "EBAY_US",
  GB: "EBAY_GB",
  CA: "EBAY_CA",
  AU: "EBAY_AU",
  DE: "EBAY_DE",
  FR: "EBAY_FR",
  IT: "EBAY_IT",
  ES: "EBAY_ES",
};

const Amount = z
  .object({ value: z.union([z.string(), z.number()]), currency: z.string() })
  .nullish();
const ItemSchema = z
  .object({
    itemId: z.string().min(1),
    title: z.string().nullish(),
    shortDescription: z.string().nullish(),
    brand: z.string().nullish(),
    gtin: z.string().nullish(),
    mpn: z.string().nullish(),
    epid: z.string().nullish(),
    price: Amount,
    marketingPrice: z.object({ originalPrice: Amount }).partial().nullish(),
    condition: z.string().nullish(),
    conditionId: z.string().nullish(),
    itemWebUrl: z.string().nullish(),
    itemAffiliateWebUrl: z.string().nullish(),
    image: z.object({ imageUrl: z.string().nullish() }).nullish(),
    buyingOptions: z.array(z.string()).nullish(),
    topRatedBuyingExperience: z.boolean().nullish(),
    seller: z
      .object({
        username: z.string().nullish(),
        feedbackPercentage: z.union([z.string(), z.number()]).nullish(),
        feedbackScore: z.number().nullish(),
      })
      .nullish(),
    shippingOptions: z
      .array(
        z.object({
          shippingCost: Amount,
          shippingCostType: z.string().nullish(),
        }),
      )
      .nullish(),
    estimatedAvailabilities: z
      .array(z.object({ estimatedAvailabilityStatus: z.string().nullish() }))
      .nullish(),
  })
  .passthrough();

export type EbayBrowseOptions = {
  clientId: string;
  clientSecret: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
};

const condition = (id: string | null | undefined): Condition => {
  const code = Number(id);
  if (code === 1000) return "new";
  if (code >= 1500 && code <= 2990) return "refurbished";
  if (code >= 3000) return "used";
  return "unknown";
};

const availability = (status: string | null | undefined): Availability =>
  status === "OUT_OF_STOCK"
    ? "OUT_OF_STOCK"
    : status === "LIMITED_STOCK"
      ? "LIMITED"
      : "IN_STOCK"; // active fixed-price listings are purchasable

export function parseEbayItem(
  raw: unknown,
  currency: string,
  observedAt = new Date(),
): SourceListing | null {
  const parsed = ItemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  if (!item.price || item.price.currency !== currency) return null;
  const price = decimalToMinor(item.price.value, currency);
  const url = httpsUrl(item.itemAffiliateWebUrl) ?? httpsUrl(item.itemWebUrl);
  if (price === null || !url) return null;
  if (item.buyingOptions && !item.buyingOptions.includes("FIXED_PRICE"))
    return null;

  const original = item.marketingPrice?.originalPrice;
  const listPrice =
    original && original.currency === currency
      ? decimalToMinor(original.value, currency)
      : null;
  const firstShipping = item.shippingOptions?.[0];
  const shippingMinor =
    firstShipping?.shippingCost &&
    firstShipping.shippingCost.currency === currency
      ? decimalToMinor(firstShipping.shippingCost.value, currency)
      : null;
  const feedback = Number(item.seller?.feedbackPercentage);
  return {
    source: "ebay",
    sourceListingId: item.itemId,
    title: plainText(item.title, 240) ?? "eBay listing",
    brand: plainText(item.brand, 60),
    description: plainText(item.shortDescription, 600),
    url,
    imageUrl: httpsUrl(item.image?.imageUrl),
    price: { amountMinor: price, currency },
    listPrice:
      listPrice !== null && listPrice > price
        ? { amountMinor: listPrice, currency }
        : null,
    shipping:
      shippingMinor === null ? null : { amountMinor: shippingMinor, currency },
    availability: availability(
      item.estimatedAvailabilities?.[0]?.estimatedAvailabilityStatus,
    ),
    condition: condition(item.conditionId),
    seller: {
      name: plainText(item.seller?.username, 80) ?? "eBay seller",
      domain: registrableHost(url),
      kind: "marketplace_seller",
      ratingValue: null,
      ratingCount: null,
      feedbackPercent: Number.isFinite(feedback) ? feedback : null,
      feedbackScore: item.seller?.feedbackScore ?? null,
      topRated: item.topRatedBuyingExperience === true,
    },
    shipsTo: "yes",
    identifiers: {
      gtin: item.gtin ?? null,
      mpn: plainText(item.mpn, 60),
      productGroup: item.epid ? `epid:${item.epid}` : null,
    },
    priceVerification: "SOURCE_API",
    observedAt,
    priceTtlSeconds: PRICE_TTL_SECONDS,
  };
}

const endUserContext = (location: ShopperLocation) =>
  `contextualLocation=${encodeURIComponent(
    `country=${location.country}${location.postalCode ? `,zip=${location.postalCode}` : ""}`,
  )}`;

export function createEbayBrowseAdapter(
  options: EbayBrowseOptions,
): SourceAdapter {
  const now = options.now ?? Date.now;
  let token: { value: string; expiresAt: number } | null = null;

  const accessToken = async (signal?: AbortSignal) => {
    if (token && token.expiresAt > now()) return token.value;
    const basic = Buffer.from(
      `${options.clientId}:${options.clientSecret}`,
    ).toString("base64");
    const body = await requestJson<{
      access_token?: string;
      expires_in?: number;
    }>(
      `${API}/identity/v1/oauth2/token`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          scope: SCOPE,
        }),
      },
      {
        fetch: options.fetch,
        timeoutMs: options.timeoutMs,
        signal,
        retries: 0,
      },
    );
    if (!body.access_token) throw new Error("eBay token response had no token");
    token = {
      value: body.access_token,
      // Refresh a minute early; default to 1 hour if expiry is missing.
      expiresAt: now() + Math.max(60, (body.expires_in ?? 3_600) - 60) * 1_000,
    };
    return token.value;
  };

  const headers = async (location: ShopperLocation, signal?: AbortSignal) => ({
    Authorization: `Bearer ${await accessToken(signal)}`,
    "X-EBAY-C-MARKETPLACE-ID": MARKETPLACES[location.country] ?? "EBAY_US",
    "X-EBAY-C-ENDUSERCTX": endUserContext(location),
  });

  return {
    id: "ebay",
    label: "eBay",
    supports: (location) => location.country in MARKETPLACES,

    async search(request: SourceSearchRequest) {
      const filters = [
        "buyingOptions:{FIXED_PRICE}",
        `deliveryCountry:${request.location.country}`,
        `priceCurrency:${request.currency}`,
        ...(request.condition === "new" ? ["conditions:{NEW}"] : []),
        ...(request.maxPriceMinor !== null
          ? [`price:[..${(request.maxPriceMinor / 100).toFixed(2)}]`]
          : []),
      ];
      const url = new URL(`${API}/buy/browse/v1/item_summary/search`);
      url.searchParams.set("q", request.query.slice(0, 300));
      url.searchParams.set(
        "limit",
        String(Math.min(MAX_LIMIT, Math.max(1, request.limit))),
      );
      url.searchParams.set("filter", filters.join(","));
      const body = await requestJson<{ itemSummaries?: unknown[] }>(
        url,
        { headers: await headers(request.location, request.signal) },
        {
          fetch: options.fetch,
          timeoutMs: options.timeoutMs,
          signal: request.signal,
        },
      );
      const observedAt = new Date();
      return (body.itemSummaries ?? [])
        .map((item) => parseEbayItem(item, request.currency, observedAt))
        .filter((listing): listing is SourceListing => listing !== null);
    },

    async refresh(ids: string[], context: RefreshContext) {
      const results = new Map<string, SourceListing | null>();
      const requestHeaders = await headers(context.location, context.signal);
      let next = 0;
      const worker = async () => {
        while (next < ids.length) {
          const id = ids[next++]!;
          try {
            const body = await requestJson(
              `${API}/buy/browse/v1/item/${encodeURIComponent(id)}?fieldgroups=COMPACT`,
              { headers: requestHeaders },
              {
                fetch: options.fetch,
                timeoutMs: options.timeoutMs,
                signal: context.signal,
              },
            );
            const listing = parseEbayItem(body, context.currency);
            if (listing) results.set(id, listing);
          } catch (error) {
            if (
              error instanceof SourceHttpError &&
              [404, 410].includes(error.status)
            ) {
              results.set(id, null);
            }
            // Other failures leave the id unchecked for this round.
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(4, ids.length) }, worker),
      );
      return results;
    },
  };
}
