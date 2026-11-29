import { describe, expect, it } from "vitest";

import { html, stubFetch } from "./__fixtures__/http";
import {
  createPageVerifier,
  extractProductOffer,
  isPublicAddress,
} from "./page-verifier";

const publicDns = async () => ["93.184.216.34"];
const expected = { priceMinor: 18_900, currency: "USD" };

const productPage = (jsonLd: unknown) =>
  `<html><head><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head></html>`;

describe("isPublicAddress", () => {
  it.each([
    ["93.184.216.34", true],
    ["8.8.8.8", true],
    ["10.1.2.3", false],
    ["127.0.0.1", false],
    ["169.254.169.254", false],
    ["172.20.0.1", false],
    ["192.168.1.1", false],
    ["100.64.0.1", false],
    ["0.0.0.0", false],
    ["::1", false],
    ["fd00::1", false],
    ["fe80::1", false],
    ["::ffff:127.0.0.1", false],
    ["2606:4700::1111", true],
    ["not-an-ip", false],
  ])("%s -> %s", (address, expectedPublic) => {
    expect(isPublicAddress(address)).toBe(expectedPublic);
  });
});

describe("extractProductOffer", () => {
  it("reads a Product inside @graph and picks the offer nearest the listing", () => {
    const page = productPage({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: "Shop" },
        {
          "@type": "Product",
          name: "Bentwood Chair",
          gtin13: "0012345678905",
          brand: { "@type": "Brand", name: "Example" },
          image: ["https://cdn.example.com/chair.jpg"],
          offers: [
            {
              "@type": "Offer",
              price: "39.00",
              priceCurrency: "USD",
              availability: "https://schema.org/InStock",
            },
            {
              "@type": "Offer",
              price: "185.00",
              priceCurrency: "USD",
              availability: "https://schema.org/LimitedAvailability",
            },
          ],
        },
      ],
    });
    expect(extractProductOffer(page, expected)).toMatchObject({
      priceMinor: 18_500,
      currency: "USD",
      availability: "LIMITED",
      brand: "Example",
      gtin: "0012345678905",
      imageUrl: "https://cdn.example.com/chair.jpg",
    });
  });

  it("handles AggregateOffer, priceSpecification, and comma prices", () => {
    const page = productPage({
      "@type": ["Product"],
      offers: {
        "@type": "AggregateOffer",
        lowPrice: "1,099.00",
        priceCurrency: "USD",
        offers: [
          {
            "@type": "Offer",
            priceSpecification: { price: 1189, priceCurrency: "USD" },
          },
        ],
      },
    });
    expect(
      extractProductOffer(page, { priceMinor: 118_900, currency: "USD" })
        ?.priceMinor,
    ).toBe(118_900);
  });

  it("falls back to Open Graph price tags and ignores other currencies", () => {
    expect(
      extractProductOffer(
        `<meta property="product:price:amount" content="189.00"><meta property="product:price:currency" content="USD">`,
        expected,
      )?.priceMinor,
    ).toBe(18_900);
    expect(
      extractProductOffer(
        productPage({
          "@type": "Product",
          offers: { price: 10, priceCurrency: "EUR" },
        }),
        expected,
      ),
    ).toBeNull();
  });

  it("survives malformed JSON-LD", () => {
    expect(
      extractProductOffer(
        `<script type="application/ld+json">{not json</script>${productPage({ "@type": "Product", offers: { price: 189, priceCurrency: "USD" } })}`,
        expected,
      )?.priceMinor,
    ).toBe(18_900);
  });
});

describe("createPageVerifier", () => {
  it("verifies a public product page", async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        match: () => true,
        respond: () =>
          html(
            productPage({
              "@type": "Product",
              offers: {
                price: "179.00",
                priceCurrency: "USD",
                availability: "InStock",
              },
            }),
          ),
      },
    ]);
    const verify = createPageVerifier({
      fetch: fetchImpl,
      resolveHost: publicDns,
    });
    const result = await verify("https://shop.example.com/chair", expected);
    expect(result).toMatchObject({
      status: "verified",
      priceMinor: 17_900,
      availability: "IN_STOCK",
    });
    expect(calls[0]!.init).toMatchObject({
      redirect: "manual",
      credentials: "omit",
    });
  });

  it.each([
    ["http://shop.example.com/p", "Only https"],
    ["https://localhost/p", "Internal hostname"],
    ["https://10.0.0.5/p", "Private address"],
    ["https://shop.example.com:8443/p", "Non-standard port"],
    ["https://user:pw@shop.example.com/p", "Credentials"],
  ])("blocks %s", async (url, reason) => {
    const verify = createPageVerifier({ resolveHost: publicDns });
    const result = await verify(url, expected);
    expect(result.status).toBe("blocked");
    expect(result.status === "blocked" && result.reason).toMatch(reason);
  });

  it("blocks hosts that resolve to private addresses", async () => {
    const verify = createPageVerifier({
      resolveHost: async () => ["93.184.216.34", "10.0.0.1"],
    });
    expect(
      (await verify("https://rebind.example.com/p", expected)).status,
    ).toBe("blocked");
  });

  it("re-checks every redirect hop", async () => {
    const { fetchImpl } = stubFetch([
      {
        match: () => true,
        respond: () =>
          new Response(null, {
            status: 302,
            headers: { Location: "https://169.254.169.254/latest" },
          }),
      },
    ]);
    const verify = createPageVerifier({
      fetch: fetchImpl,
      resolveHost: publicDns,
    });
    expect((await verify("https://shop.example.com/p", expected)).status).toBe(
      "blocked",
    );
  });

  it("refuses oversized and non-HTML responses", async () => {
    const { fetchImpl } = stubFetch([
      {
        match: (url) => url.includes("big"),
        respond: () => html("x".repeat(2_000)),
      },
      {
        match: (url) => url.includes("json"),
        respond: () =>
          new Response("{}", {
            headers: { "Content-Type": "application/json" },
          }),
      },
    ]);
    const verify = createPageVerifier({
      fetch: fetchImpl,
      resolveHost: publicDns,
      maxBytes: 1_000,
    });
    expect(
      (await verify("https://shop.example.com/big", expected)).status,
    ).toBe("error");
    expect(
      (await verify("https://shop.example.com/json", expected)).status,
    ).toBe("error");
  });
});
