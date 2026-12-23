import type { FetchedDocument } from "./fetch-page";
import type { StoreOffer } from "./types";

/**
 * Test-only builders. Valid GTINs used below:
 * - 0012345678905 family: UPC-A 012345678905 (the textbook example)
 * - UPC-A 036000291452
 */
export const UPC_A = "012345678905";
export const UPC_B = "036000291452";

type ProductLd = Record<string, unknown>;

export function productLd(
  overrides: ProductLd = {},
  offer: Record<string, unknown> = {},
): ProductLd {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Sony WH-1000XM5 Wireless Noise Canceling Headphones, Black",
    brand: { "@type": "Brand", name: "Sony" },
    gtin12: UPC_A,
    mpn: "WH1000XM5/B",
    sku: "6505727",
    color: "Black",
    offers: {
      "@type": "Offer",
      price: "329.99",
      priceCurrency: "USD",
      itemCondition: "https://schema.org/NewCondition",
      availability: "https://schema.org/InStock",
      seller: { "@type": "Organization", name: "Best Buy" },
      shippingDetails: {
        "@type": "OfferShippingDetails",
        shippingRate: { "@type": "MonetaryAmount", value: 0, currency: "USD" },
      },
      ...offer,
    },
    ...overrides,
  };
}

export function pageHtml(
  jsonLd: unknown[] | null,
  extraHead = "",
  body = "<h1>Product</h1>",
): string {
  const scripts = (jsonLd ?? [])
    .map(
      (block) =>
        `<script type="application/ld+json">${JSON.stringify(block)}</script>`,
    )
    .join("\n");
  return `<!doctype html><html><head><title>Store</title>${extraHead}${scripts}</head><body>${body}</body></html>`;
}

export function htmlDoc(
  url: string,
  body: string,
  fetchedAt = "2026-12-23T12:00:00.000Z",
): FetchedDocument {
  return {
    url,
    status: 200,
    contentType: "text/html; charset=utf-8",
    body,
    fetchedAt,
  };
}

export function offer(overrides: Partial<StoreOffer> = {}): StoreOffer {
  return {
    storeName: "Amazon",
    host: "amazon.com",
    url: "https://www.amazon.com/dp/B09XS7JWHH",
    title: "Sony WH-1000XM5 Wireless Noise Canceling Headphones, Black",
    priceMinor: 29_999,
    shippingMinor: 0,
    condition: "new",
    gtin: null,
    mpn: null,
    matchedBy: "gtin",
    source: { kind: "fixture", observedAt: "2026-12-23T12:00:00.000Z" },
    ...overrides,
  };
}
