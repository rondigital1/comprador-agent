/**
 * Fixtures are fictional and follow the shapes in each provider's published
 * docs. (Shopify's terms forbid redistributing real catalog data.)
 */
import { describe, expect, it } from "vitest";

import { json, stubFetch } from "../__fixtures__/http";
import type { ShopperLocation, SourceSearchRequest } from "../types";
import { createBestBuyAdapter } from "./bestbuy";
import { createEbayBrowseAdapter } from "./ebay-browse";
import {
  SHOPIFY_CATALOG_ENDPOINT,
  createShopifyCatalogAdapter,
  parseShopifyCatalogResponse,
} from "./shopify-catalog";

const location: ShopperLocation = {
  country: "US",
  regionCode: "CA",
  postalCode: "94110",
};
const request: SourceSearchRequest = {
  query: "oak desk chair",
  intent: "Desk chair for a small home office",
  location,
  currency: "USD",
  maxPriceMinor: 25_000,
  condition: "new",
  limit: 10,
};

const shopifyVariant = (overrides: Record<string, unknown> = {}) => ({
  id: "gid://shopify/ProductVariant/1001",
  title: "Natural Oak",
  source: "shopify",
  url: "https://example-furniture.myshopify.com/products/bentwood-chair?variant=1001",
  price: { amount: 18900, currency: "USD" },
  list_price: { amount: 22900, currency: "USD" },
  availability: { available: true },
  condition: ["new"],
  rating: { value: 4.6, count: 120 },
  seller: {
    name: "Example Furniture",
    domain: "example-furniture.myshopify.com",
    url: "https://example-furniture.myshopify.com",
  },
  ...overrides,
});

const shopifyResponse = (products: unknown[], messages: unknown[] = []) => ({
  jsonrpc: "2.0",
  id: 1,
  result: {
    structuredContent: { ucp: { version: "2026-08-25" }, products, messages },
  },
});

describe("Shopify Catalog adapter", () => {
  it("sends location, budget, condition and both offer sources", async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        match: (url) => url === SHOPIFY_CATALOG_ENDPOINT,
        respond: () =>
          json(
            shopifyResponse([
              {
                id: "gid://shopify/p/abc",
                title: "Bentwood <b>Desk</b> Chair",
                description: { plain: "Steam-bent oak." },
                media: [
                  { type: "image", url: "https://cdn.shopify.com/a.jpg" },
                ],
                variants: [shopifyVariant()],
              },
            ]),
          ),
      },
    ]);
    const listings = await createShopifyCatalogAdapter({
      fetch: fetchImpl,
    }).search(request);

    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.params.name).toBe("search_catalog");
    expect(body.params.arguments.meta["ucp-agent"].profile).toMatch(
      /^https:\/\/shopify\.dev\//,
    );
    expect(body.params.arguments.catalog).toMatchObject({
      query: "oak desk chair",
      sources: ["shopify", "external"],
      filters: {
        available: true,
        ships_to: { country: "US", region: "CA", postal_code: "94110" },
        price: { max: 25_000 },
        condition: ["new"],
      },
      context: { address_country: "US", currency: "USD", postal_code: "94110" },
      pagination: { limit: 10 },
    });

    expect(listings).toHaveLength(1);
    expect(listings[0]).toMatchObject({
      source: "shopify_catalog",
      sourceListingId: "gid://shopify/ProductVariant/1001",
      title: "Bentwood Desk Chair (Natural Oak)",
      price: { amountMinor: 18_900, currency: "USD" },
      listPrice: { amountMinor: 22_900 },
      availability: "IN_STOCK",
      condition: "new",
      priceVerification: "SOURCE_API",
      priceTtlSeconds: 600,
      imageUrl: "https://cdn.shopify.com/a.jpg",
      seller: {
        kind: "shopify_merchant",
        domain: "example-furniture.myshopify.com",
        ratingCount: 120,
      },
      identifiers: { productGroup: "gid://shopify/p/abc" },
    });
  });

  it("marks external offers indicative with untracked stock", () => {
    const { listings } = parseShopifyCatalogResponse(
      shopifyResponse([
        {
          id: "gid://shopify/p/x",
          title: "Linen Pillow",
          variants: [
            shopifyVariant({
              id: "gid://catalog/ExternalVariant/9",
              source: "external",
              url: "https://www.example-linen.com/products/pillow",
              seller: {
                name: "Example Linen Co.",
                url: "https://www.example-linen.com",
              },
            }),
          ],
        },
      ]),
      "USD",
    );
    expect(listings[0]!.listing).toMatchObject({
      availability: "UNKNOWN",
      priceVerification: "INDICATIVE",
      seller: { kind: "external_store", domain: "example-linen.com" },
    });
  });

  it("drops variants in other currencies, without prices, or with insecure links", () => {
    const { listings } = parseShopifyCatalogResponse(
      shopifyResponse([
        {
          id: "gid://shopify/p/y",
          title: "Chair",
          variants: [
            shopifyVariant({
              id: "a",
              price: { amount: 100, currency: "CAD" },
            }),
            shopifyVariant({ id: "b", price: null }),
            shopifyVariant({ id: "c", url: "http://insecure.example/p" }),
            shopifyVariant({ id: "d", availability: { available: false } }),
          ],
        },
      ]),
      "USD",
    );
    expect(
      listings.map(({ listing }) => [
        listing.sourceListingId,
        listing.availability,
      ]),
    ).toEqual([["d", "OUT_OF_STOCK"]]);
  });

  it("surfaces tool errors", () => {
    expect(() =>
      parseShopifyCatalogResponse(
        {
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ text: "invalid profile" }] },
        },
        "USD",
      ),
    ).toThrow(/invalid profile/);
  });

  it("refreshes in batches and reports listings that are gone", async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        match: () => true,
        respond: () =>
          json(
            shopifyResponse(
              [
                {
                  id: "gid://shopify/p/abc",
                  title: "Bentwood Desk Chair",
                  variants: [
                    shopifyVariant({
                      price: { amount: 17_500, currency: "USD" },
                      inputs: [
                        {
                          id: "gid://shopify/ProductVariant/1001",
                          match: "exact",
                        },
                      ],
                    }),
                  ],
                },
              ],
              [
                {
                  type: "info",
                  code: "not_found",
                  content: "gid://shopify/ProductVariant/404",
                },
              ],
            ),
          ),
      },
    ]);
    const results = await createShopifyCatalogAdapter({ fetch: fetchImpl })
      .refresh!(
      ["gid://shopify/ProductVariant/1001", "gid://shopify/ProductVariant/404"],
      { location, currency: "USD" },
    );
    const body = JSON.parse(String(calls[0]!.init!.body));
    expect(body.params.name).toBe("lookup_catalog");
    expect(body.params.arguments.catalog.filters.available).toBe(false);
    expect(
      results.get("gid://shopify/ProductVariant/1001")?.price.amountMinor,
    ).toBe(17_500);
    expect(results.get("gid://shopify/ProductVariant/404")).toBeNull();
  });

  it("only requests external offers for US shoppers", async () => {
    const { fetchImpl, calls } = stubFetch([
      { match: () => true, respond: () => json(shopifyResponse([])) },
    ]);
    await createShopifyCatalogAdapter({ fetch: fetchImpl }).search({
      ...request,
      location: { country: "CA", regionCode: null, postalCode: null },
      currency: "CAD",
    });
    expect(
      JSON.parse(String(calls[0]!.init!.body)).params.arguments.catalog.sources,
    ).toBeUndefined();
  });
});

describe("eBay Browse adapter", () => {
  const summary = (overrides: Record<string, unknown> = {}) => ({
    itemId: "v1|1234|0",
    title: "Oak Bentwood Desk Chair",
    price: { value: "149.99", currency: "USD" },
    marketingPrice: { originalPrice: { value: "199.99", currency: "USD" } },
    conditionId: "1000",
    itemWebUrl: "https://www.ebay.com/itm/1234",
    image: { imageUrl: "https://i.ebayimg.com/1234.jpg" },
    buyingOptions: ["FIXED_PRICE"],
    seller: {
      username: "oakworks",
      feedbackPercentage: "99.6",
      feedbackScore: 5_400,
    },
    shippingOptions: [
      {
        shippingCost: { value: "0.00", currency: "USD" },
        shippingCostType: "FIXED",
      },
    ],
    epid: "555",
    ...overrides,
  });

  it("authenticates once, filters by delivery country, and parses listings", async () => {
    let now = 1_000_000;
    const { fetchImpl, calls } = stubFetch([
      {
        match: (url) => url.includes("/oauth2/token"),
        respond: () => json({ access_token: "tok", expires_in: 7_200 }),
      },
      {
        match: (url) => url.includes("/item_summary/search"),
        respond: () =>
          json({
            itemSummaries: [
              summary(),
              summary({ itemId: "auction", buyingOptions: ["AUCTION"] }),
              summary({ itemId: "used", conditionId: "3000" }),
            ],
          }),
      },
    ]);
    const adapter = createEbayBrowseAdapter({
      clientId: "id",
      clientSecret: "secret",
      fetch: fetchImpl,
      now: () => now,
    });
    const listings = await adapter.search(request);
    now += 60_000;
    await adapter.search(request);

    expect(calls.filter((c) => c.url.includes("/oauth2/token"))).toHaveLength(
      1,
    );
    const tokenCall = calls[0]!;
    expect(
      (tokenCall.init!.headers as Record<string, string>).Authorization,
    ).toBe(`Basic ${Buffer.from("id:secret").toString("base64")}`);
    const search = new URL(calls[1]!.url);
    expect(search.searchParams.get("filter")).toBe(
      "buyingOptions:{FIXED_PRICE},deliveryCountry:US,priceCurrency:USD,conditions:{NEW},price:[..250.00]",
    );
    const headers = calls[1]!.init!.headers as Record<string, string>;
    expect(headers["X-EBAY-C-MARKETPLACE-ID"]).toBe("EBAY_US");
    expect(headers["X-EBAY-C-ENDUSERCTX"]).toBe(
      "contextualLocation=country%3DUS%2Czip%3D94110",
    );

    expect(listings.map((l) => l.sourceListingId)).toEqual([
      "v1|1234|0",
      "used",
    ]);
    expect(listings[0]).toMatchObject({
      price: { amountMinor: 14_999 },
      listPrice: { amountMinor: 19_999 },
      shipping: { amountMinor: 0 },
      condition: "new",
      seller: {
        kind: "marketplace_seller",
        feedbackPercent: 99.6,
        feedbackScore: 5_400,
      },
      identifiers: { productGroup: "epid:555" },
    });
    expect(listings[1]!.condition).toBe("used");
  });

  it("treats 404 on refresh as gone and keeps other failures unchecked", async () => {
    const { fetchImpl } = stubFetch([
      {
        match: (url) => url.includes("/oauth2/token"),
        respond: () => json({ access_token: "t", expires_in: 7200 }),
      },
      {
        match: (url) => url.includes("/item/gone"),
        respond: () => json({}, 404),
      },
      {
        match: (url) => url.includes("/item/flaky"),
        respond: () => json({}, 400),
      },
      {
        match: (url) => url.includes("/item/ok"),
        respond: () => json(summary({ itemId: "ok" })),
      },
    ]);
    const results = await createEbayBrowseAdapter({
      clientId: "id",
      clientSecret: "s",
      fetch: fetchImpl,
    }).refresh!(["gone", "flaky", "ok"], { location, currency: "USD" });
    expect(results.get("gone")).toBeNull();
    expect(results.has("flaky")).toBe(false);
    expect(results.get("ok")?.price.amountMinor).toBe(14_999);
  });

  it("is unavailable where eBay has no marketplace", () => {
    const adapter = createEbayBrowseAdapter({
      clientId: "a",
      clientSecret: "b",
    });
    expect(
      adapter.supports({ country: "BR", regionCode: null, postalCode: null }),
    ).toBe(false);
  });
});

describe("Best Buy adapter", () => {
  const product = (overrides: Record<string, unknown> = {}) => ({
    sku: 6505727,
    name: "Example Noise-Cancelling Headphones",
    salePrice: 279.99,
    regularPrice: 349.99,
    url: "https://www.bestbuy.com/site/6505727.p",
    image: "https://pisces.bbystatic.com/6505727.jpg",
    manufacturer: "Example Audio",
    modelNumber: "EA-1000",
    upc: "012345678905",
    onlineAvailability: true,
    freeShipping: true,
    customerReviewAverage: 4.7,
    customerReviewCount: 2_100,
    ...overrides,
  });

  it("builds a safe selector and parses first-party listings", async () => {
    const { fetchImpl, calls } = stubFetch([
      { match: () => true, respond: () => json({ products: [product()] }) },
    ]);
    const listings = await createBestBuyAdapter({
      apiKey: "k",
      fetch: fetchImpl,
    }).search({
      ...request,
      query: "noise (cancelling) headphones&apiKey=evil",
    });
    expect(decodeURIComponent(calls[0]!.url)).toContain(
      "products(search=noise&search=cancelling&search=headphonesapiKeyevil&onlineAvailability=true&salePrice<=250.00)",
    );
    expect(listings[0]).toMatchObject({
      source: "bestbuy",
      sourceListingId: "6505727",
      price: { amountMinor: 27_999 },
      listPrice: { amountMinor: 34_999 },
      shipping: { amountMinor: 0 },
      seller: { kind: "first_party", name: "Best Buy" },
      identifiers: { gtin: "012345678905", mpn: "EA-1000" },
    });
  });

  it("marks SKUs missing from a refresh as gone", async () => {
    const { fetchImpl } = stubFetch([
      {
        match: () => true,
        respond: () => json({ products: [product({ salePrice: 249.99 })] }),
      },
    ]);
    const results = await createBestBuyAdapter({
      apiKey: "k",
      fetch: fetchImpl,
    }).refresh!(["6505727", "1111111"], { location, currency: "USD" });
    expect(results.get("6505727")?.price.amountMinor).toBe(24_999);
    expect(results.get("1111111")).toBeNull();
  });
});
