import type { PageVerifier } from "./page-verifier";
import type {
  Availability,
  PriceVerification,
  RefreshContext,
  SourceAdapter,
} from "./types";

/** What the store knows about one saved option. */
export type StoredOffer = {
  id: string;
  source: string;
  sourceListingId: string | null;
  url: string;
  priceMinor: number;
  currency: string;
};

export type OfferUpdate =
  | {
      id: string;
      status: "updated";
      priceMinor: number;
      listPriceMinor: number | null;
      shippingCostMinor: number | null;
      availability: Availability;
      priceVerification: PriceVerification;
      priceCheckedAt: Date;
      priceExpiresAt: Date;
    }
  /** The source says the listing no longer exists. */
  | { id: string; status: "gone" }
  /** Could not be checked this time; keep it marked stale. */
  | { id: string; status: "unchecked"; reason: string };

/** Sources without a refresh API are re-checked on the merchant page. */
const PAGE_RECHECK_TTL_SECONDS = 3_600;

/**
 * Re-checks prices: batched through each source's refresh API, falling back
 * to the merchant page. Never throws; failures become "unchecked".
 */
export async function refreshOffers(
  offers: ReadonlyArray<StoredOffer>,
  adapters: ReadonlyArray<SourceAdapter>,
  context: RefreshContext,
  verifyPage?: PageVerifier,
): Promise<OfferUpdate[]> {
  const updates: OfferUpdate[] = [];
  const bySource = new Map<string, StoredOffer[]>();
  for (const offer of offers) {
    bySource.set(offer.source, [...(bySource.get(offer.source) ?? []), offer]);
  }

  for (const [source, group] of bySource) {
    const adapter = adapters.find((candidate) => candidate.id === source);
    const viaApi = group.filter(
      (offer) => adapter?.refresh && offer.sourceListingId,
    );
    const viaPage = group.filter((offer) => !viaApi.includes(offer));

    if (viaApi.length > 0 && adapter?.refresh) {
      try {
        const results = await adapter.refresh(
          viaApi.map((offer) => offer.sourceListingId!),
          context,
        );
        for (const offer of viaApi) {
          const result = results.get(offer.sourceListingId!);
          if (result === undefined) {
            updates.push({
              id: offer.id,
              status: "unchecked",
              reason: "Not returned by source",
            });
          } else if (
            result === null ||
            result.availability === "OUT_OF_STOCK"
          ) {
            updates.push({ id: offer.id, status: "gone" });
          } else {
            const checkedAt = new Date();
            updates.push({
              id: offer.id,
              status: "updated",
              priceMinor: result.price.amountMinor,
              listPriceMinor: result.listPrice?.amountMinor ?? null,
              shippingCostMinor: result.shipping?.amountMinor ?? null,
              availability: result.availability,
              priceVerification: result.priceVerification,
              priceCheckedAt: checkedAt,
              priceExpiresAt: new Date(
                checkedAt.getTime() + result.priceTtlSeconds * 1_000,
              ),
            });
          }
        }
      } catch (error) {
        for (const offer of viaApi) {
          updates.push({
            id: offer.id,
            status: "unchecked",
            reason: (error as Error).message.slice(0, 120),
          });
        }
      }
    }

    for (const offer of viaPage) {
      if (!verifyPage) {
        updates.push({
          id: offer.id,
          status: "unchecked",
          reason: "No way to re-check",
        });
        continue;
      }
      const result = await verifyPage(
        offer.url,
        { priceMinor: offer.priceMinor, currency: offer.currency },
        context.signal,
      );
      if (result.status === "verified") {
        if (result.availability === "OUT_OF_STOCK") {
          updates.push({ id: offer.id, status: "gone" });
          continue;
        }
        const checkedAt = new Date();
        updates.push({
          id: offer.id,
          status: "updated",
          priceMinor: result.priceMinor,
          listPriceMinor: null,
          shippingCostMinor: null,
          availability: result.availability,
          priceVerification: "MERCHANT_PAGE",
          priceCheckedAt: checkedAt,
          priceExpiresAt: new Date(
            checkedAt.getTime() + PAGE_RECHECK_TTL_SECONDS * 1_000,
          ),
        });
      } else {
        updates.push({
          id: offer.id,
          status: "unchecked",
          reason: result.reason,
        });
      }
    }
  }
  return updates;
}
