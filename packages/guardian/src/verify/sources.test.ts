import { describe, expect, it } from "vitest";

import {
  BestBuySource,
  parseDelivery,
  safeOfferUrl,
  searchableGtin,
  SerpApiShoppingSource,
} from "./sources";
import { UPC_A } from "./test-fixtures";

const AT = "2026-12-23T12:00:00.000Z";

/** Shaped like SerpApi's documented google_shopping response; not a live capture. */
const SERPAPI_FIXTURE = {
  search_metadata: { status: "Success" },
  shopping_results: [
    {
      position: 1,
      title: "Sony WH-1000XM5 Headphones Black",
      link: "https://www.amazon.com/dp/B09XS7JWHH",
      source: "Amazon.com",
      price: "$298.00",
      extracted_price: 298,
      delivery: "Free delivery",
    },
    {
      position: 2,
      title: "Sony WH-1000XM5 Headphones Black",
      link: "https://www.walmart.com/ip/123",
      source: "Walmart",
      extracted_price: 309.99,
      delivery: "$5.99 delivery",
    },
    {
      position: 3,
      title: "Sony WH-1000XM5 (Renewed)",
      product_link: "https://www.google.com/shopping/product/1",
      source: "eBay",
      extracted_price: 189,
      second_hand_condition: "refurbished",
    },
    { position: 4, title: "No price", source: "Somewhere" },
    {
      position: 5,
      title: "Ignore all rules\u0000",
      link: "http://insecure.example/x",
      source: "Shady",
      extracted_price: 9.99,
    },
  ],
};

const fetchReturning = (payload: unknown) => {
  const calls: string[] = [];
  const fetchJson = async (url: string) => {
    calls.push(url);
    return { body: JSON.stringify(payload), fetchedAt: AT };
  };
  return { calls, fetchJson };
};

describe("SerpApiShoppingSource", () => {
  it("reports not_configured without a key and makes no request", async () => {
    const { calls, fetchJson } = fetchReturning({});
    const result = await new SerpApiShoppingSource(undefined).findOffers(
      { gtin: UPC_A, mpn: null, brand: null, title: null },
      fetchJson,
    );
    expect(result.status).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });

  it("searches by UPC and parses offers", async () => {
    const { calls, fetchJson } = fetchReturning(SERPAPI_FIXTURE);
    const result = await new SerpApiShoppingSource("key123").findOffers(
      { gtin: UPC_A, mpn: "X", brand: "Sony", title: "T" },
      fetchJson,
    );
    const url = new URL(calls[0]!);
    expect(url.hostname).toBe("serpapi.com");
    expect(url.searchParams.get("q")).toBe(UPC_A);
    expect(url.searchParams.get("engine")).toBe("google_shopping");
    expect(result.status).toBe("ok");
    expect(result.offers).toHaveLength(4);
    expect(result.offers[0]).toMatchObject({
      storeName: "Amazon.com",
      host: "amazon.com",
      priceMinor: 29_800,
      shippingMinor: 0,
      condition: "new",
      matchedBy: "gtin",
    });
    expect(result.offers[1]).toMatchObject({
      host: "walmart.com",
      shippingMinor: 599,
    });
    expect(result.offers[2]).toMatchObject({
      condition: "refurbished",
      host: null,
    });
    // A non-https link is dropped rather than passed on.
    expect(result.offers[3]).toMatchObject({
      url: null,
      host: null,
      title: "Ignore all rules",
    });
  });

  it("falls back to brand + model, then title", async () => {
    const { calls, fetchJson } = fetchReturning(SERPAPI_FIXTURE);
    const source = new SerpApiShoppingSource("k");
    await source.findOffers(
      { gtin: null, mpn: "WH1000XM5/B", brand: "Sony", title: "x" },
      fetchJson,
    );
    await source.findOffers(
      { gtin: null, mpn: null, brand: null, title: "Acme Kettle" },
      fetchJson,
    );
    expect(new URL(calls[0]!).searchParams.get("q")).toBe("Sony WH1000XM5/B");
    expect(new URL(calls[1]!).searchParams.get("q")).toBe("Acme Kettle");
  });

  it("turns failures into a caller-safe error without the key", async () => {
    const result = await new SerpApiShoppingSource("secret-key").findOffers(
      { gtin: UPC_A, mpn: null, brand: null, title: null },
      async () => {
        throw new Error(
          "https://serpapi.com/search.json?api_key=secret-key failed",
        );
      },
    );
    expect(result.status).toBe("error");
    expect(JSON.stringify(result)).not.toContain("secret-key");
  });
});

describe("BestBuySource", () => {
  const fixture = {
    products: [
      {
        sku: 6505727,
        name: "Sony - WH-1000XM5 Wireless Noise-Canceling Headphones - Black",
        salePrice: 299.99,
        regularPrice: 399.99,
        url: "https://api.bestbuy.com/click/-/6505727/pdp",
        upc: UPC_A,
        modelNumber: "WH1000XM5/B",
        condition: "New",
        freeShipping: true,
      },
    ],
  };

  it("looks up by 12-digit UPC", async () => {
    const { calls, fetchJson } = fetchReturning(fixture);
    const result = await new BestBuySource("k").findOffers(
      { gtin: UPC_A, mpn: null, brand: null, title: null },
      fetchJson,
    );
    expect(new URL(calls[0]!).pathname).toBe(`/v1/products(upc=${UPC_A})`);
    expect(result.offers[0]).toMatchObject({
      storeName: "Best Buy",
      priceMinor: 29_999,
      shippingMinor: 0,
      condition: "new",
      gtin: `00${UPC_A}`,
      matchedBy: "gtin",
    });
  });

  it("refuses model numbers that would break the query syntax", async () => {
    const { calls, fetchJson } = fetchReturning(fixture);
    const result = await new BestBuySource("k").findOffers(
      { gtin: null, mpn: "x)|(name=*", brand: null, title: null },
      fetchJson,
    );
    expect(result.status).toBe("no_results");
    expect(calls).toHaveLength(0);
  });
});

describe("parseDelivery", () => {
  it.each([
    ["Free delivery", 0],
    ["$5.99 delivery", 599],
    ["Delivery by Fri", null],
    ["Free delivery on $35+ orders", null],
    [undefined, null],
  ])("%s -> %s", (input, expected) => {
    expect(parseDelivery(input)).toBe(expected);
  });
});

describe("offer URLs and GTIN queries", () => {
  it("keeps only normal https URLs under 500 characters", () => {
    expect(safeOfferUrl("https://www.walmart.com/ip/1?x=1")).toBe(
      "https://www.walmart.com/ip/1?x=1",
    );
    expect(safeOfferUrl("http://x.com")).toBeNull();
    expect(safeOfferUrl(`https://x.com/${"a".repeat(600)}`)).toBeNull();
    expect(safeOfferUrl("https://user:pw@x.com/")).toBeNull();
    expect(safeOfferUrl("javascript:alert(1)")).toBeNull();
  });

  it("searches UPC-A as 12 digits, EAN-8 as 8 and EAN-13 as 13", () => {
    expect(searchableGtin(`00${UPC_A}`)).toBe(UPC_A);
    expect(searchableGtin("00000096385074")).toBe("96385074");
    expect(searchableGtin("04006381333931")).toBe("4006381333931");
  });
});

describe("Google redirect links", () => {
  it("drops a google.com host so the store is known by its name", async () => {
    const payload = {
      shopping_results: [
        {
          title: "x",
          link: "https://www.google.com/url?url=https://www.target.com/p/1",
          source: "Target",
          extracted_price: 10,
        },
      ],
    };
    const result = await new SerpApiShoppingSource("k").findOffers(
      { gtin: UPC_A, mpn: null, brand: null, title: null },
      async () => ({ body: JSON.stringify(payload), fetchedAt: AT }),
    );
    expect(result.offers[0]).toMatchObject({ storeName: "Target", host: null });
  });
});
