import type { ResolvedPreferences } from "@casero/core";
import {
  registrableHost,
  type SourceAdapter,
  type SourceListing,
} from "@casero/sources";

import { researchShoppingIntent } from "./shopping-research";

/** Model-read prices are rechecked on the merchant page within the hour. */
const MODEL_READ_TTL_SECONDS = 3_600;

/**
 * Open-web discovery through the model's web search, as one more source.
 * Covers retailers without an API; prices are model-read, so the pipeline
 * verifies them on the merchant's page before trusting them.
 */
export function createWebSearchSource(input: {
  apiKey: string;
  name: string;
  category: string | null;
  preferences: ResolvedPreferences | null;
  model?: string;
}): SourceAdapter {
  return {
    id: "web_search",
    label: "Web search",
    supports: () => true,
    async search(request) {
      const research = await researchShoppingIntent({
        apiKey: input.apiKey,
        model: input.model,
        preferences: input.preferences,
        item: {
          name: input.name,
          query: request.query,
          category: input.category,
          maxPriceMinor: request.maxPriceMinor,
          currency: request.currency,
        },
      });
      const observedAt = new Date();
      return research.result.deals
        .filter((deal) => deal.currency === request.currency)
        .map((deal): SourceListing => ({
          source: "web_search",
          sourceListingId: deal.url,
          title: deal.title,
          brand: deal.attributes.brand,
          description: null,
          url: deal.url,
          imageUrl: null,
          price: { amountMinor: deal.priceMinor, currency: deal.currency },
          listPrice:
            deal.listPriceMinor && deal.listPriceMinor > deal.priceMinor
              ? { amountMinor: deal.listPriceMinor, currency: deal.currency }
              : null,
          shipping:
            deal.shippingCostMinor === null
              ? null
              : {
                  amountMinor: deal.shippingCostMinor,
                  currency: deal.currency,
                },
          availability: deal.availability,
          condition: "unknown",
          seller: {
            name: deal.merchantName,
            domain: registrableHost(deal.url),
            kind: "web",
            ratingValue: null,
            ratingCount: null,
            feedbackPercent: null,
            feedbackScore: null,
            topRated: false,
          },
          shipsTo: "unknown",
          identifiers: { gtin: null, mpn: null, productGroup: null },
          priceVerification: "MODEL_READ",
          observedAt,
          priceTtlSeconds: MODEL_READ_TTL_SECONDS,
          hints: {
            membershipRequired: deal.membershipRequired,
            membershipProgram: deal.membershipProgram,
          },
        }));
    },
  };
}
