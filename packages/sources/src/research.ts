import {
  rankShoppingDeals,
  type ProductAttributes,
  type ResolvedPreferences,
  type ShoppingCategory,
  type ShoppingDealCandidate,
} from "@casero/core";

import { median } from "./identity";
import type { PageVerifier } from "./page-verifier";
import {
  applyTrustPolicy,
  assessListings,
  type AssessedListing,
  type TrustTier,
} from "./quality";
import { titleTokens } from "./text";
import {
  landedMinor,
  type PriceVerification,
  type SellerKind,
  type SourceAdapter,
  type SourceListing,
  type SourceReport,
  type SourceSearchRequest,
} from "./types";

// ---------------------------------------------------------------------------
// Relevance classification (injected; an LLM in production)
// ---------------------------------------------------------------------------

export type Relevance = "EXACT" | "CLOSE" | "ALTERNATIVE" | "IRRELEVANT";

export type ListingForClassification = {
  id: string;
  title: string;
  brand: string | null;
  description: string | null;
  seller: string;
  priceMinor: number;
  currency: string;
};

export type ListingJudgement = {
  relevance: Relevance;
  attributes: ProductAttributes | null;
};

export type ListingClassifier = (input: {
  query: string;
  intent: string | null;
  listings: ListingForClassification[];
}) => Promise<{
  category: ShoppingCategory;
  judgements: Map<string, ListingJudgement>;
}>;

/**
 * Model-free fallback: relevance from query-term coverage in the title.
 * Never claims EXACT; attributes stay unknown.
 */
export const heuristicClassifier: ListingClassifier = async ({
  query,
  listings,
}) => {
  const wanted = titleTokens(query);
  const judgements = new Map<string, ListingJudgement>();
  for (const listing of listings) {
    const have = new Set(
      titleTokens(`${listing.title} ${listing.brand ?? ""}`),
    );
    const coverage =
      wanted.length === 0
        ? 0
        : wanted.filter((token) => have.has(token)).length / wanted.length;
    judgements.set(listing.id, {
      relevance:
        coverage >= 0.99
          ? "CLOSE"
          : coverage >= 0.5
            ? "ALTERNATIVE"
            : "IRRELEVANT",
      attributes: null,
    });
  }
  return { category: "other", judgements };
};

// ---------------------------------------------------------------------------
// Fan-out
// ---------------------------------------------------------------------------

export async function searchAllSources(
  adapters: ReadonlyArray<SourceAdapter>,
  request: SourceSearchRequest,
  timeoutMs = 15_000,
): Promise<{ listings: SourceListing[]; reports: SourceReport[] }> {
  const settled = await Promise.all(
    adapters.map(async (adapter): Promise<[SourceListing[], SourceReport]> => {
      const started = Date.now();
      const report = (
        status: SourceReport["status"],
        count: number,
        message?: string,
      ) => ({
        source: adapter.id,
        label: adapter.label,
        status,
        count,
        durationMs: Date.now() - started,
        ...(message ? { message } : {}),
      });
      if (!adapter.supports(request.location)) {
        return [
          [],
          report("skipped", 0, `Not available in ${request.location.country}`),
        ];
      }
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        const listings = await adapter.search({
          ...request,
          signal: request.signal
            ? AbortSignal.any([request.signal, timeout])
            : timeout,
        });
        return [listings, report("ok", listings.length)];
      } catch (error) {
        const timedOut =
          timeout.aborted ||
          (error instanceof Error &&
            ["TimeoutError", "AbortError"].includes(error.name));
        return [
          [],
          report(
            timedOut ? "timeout" : "error",
            0,
            timedOut ? "Took too long" : (error as Error).message.slice(0, 160),
          ),
        ];
      }
    }),
  );
  return {
    listings: settled.flatMap(([listings]) => listings),
    reports: settled.map(([, report]) => report),
  };
}

// ---------------------------------------------------------------------------
// Merchant-page verification
// ---------------------------------------------------------------------------

const NEEDS_VERIFICATION = new Set<PriceVerification>([
  "INDICATIVE",
  "MODEL_READ",
]);
/** Unconfirmed prices below this share of the typical price are dropped. */
const UNCONFIRMED_LOW_PRICE_SHARE = 0.3;
/** At most this many results from one seller, so one store can't fill the list. */
const MAX_PER_SELLER = 2;

/** Keeps rank order but caps results per seller. */
function diversify<
  T extends { sellerDomain: string | null; merchantName: string },
>(ranked: ReadonlyArray<T>, limit: number) {
  const perSeller = new Map<string, number>();
  const kept: T[] = [];
  for (const offer of ranked) {
    const key = offer.sellerDomain ?? offer.merchantName;
    const count = perSeller.get(key) ?? 0;
    if (count >= MAX_PER_SELLER) continue;
    perSeller.set(key, count + 1);
    kept.push(offer);
    if (kept.length >= limit) break;
  }
  return kept;
}
const TRUST_ORDER: Record<TrustTier, number> = {
  TRUSTED: 0,
  STANDARD: 1,
  UNVERIFIED: 2,
};

/**
 * Re-reads price/stock on the merchant's page for listings whose price came
 * from an index or a model. The page is authoritative when it can be read.
 */
export async function verifyOnMerchantPages(
  assessed: ReadonlyArray<AssessedListing>,
  verifyPage: PageVerifier,
  options: { max?: number; concurrency?: number; signal?: AbortSignal } = {},
) {
  const queue = assessed
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        !entry.rejected &&
        NEEDS_VERIFICATION.has(entry.listing.priceVerification),
    )
    .sort(
      (a, b) =>
        TRUST_ORDER[a.entry.trust] - TRUST_ORDER[b.entry.trust] ||
        landedMinor(a.entry.listing) - landedMinor(b.entry.listing),
    )
    .slice(0, options.max ?? 8);

  const updated = assessed.map((entry) => entry.listing);
  let verified = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const { entry, index } = queue[cursor++]!;
      const listing = entry.listing;
      const result = await verifyPage(
        listing.url,
        {
          priceMinor: listing.price.amountMinor,
          currency: listing.price.currency,
        },
        options.signal,
      );
      if (result.status !== "verified") continue;
      verified += 1;
      updated[index] = {
        ...listing,
        price: { amountMinor: result.priceMinor, currency: result.currency },
        listPrice:
          listing.listPrice && listing.listPrice.amountMinor > result.priceMinor
            ? listing.listPrice
            : null,
        availability:
          result.availability === "UNKNOWN"
            ? listing.availability
            : result.availability,
        priceVerification: "MERCHANT_PAGE",
        observedAt: new Date(),
        brand: listing.brand ?? result.brand,
        imageUrl: listing.imageUrl ?? result.imageUrl,
        identifiers: {
          ...listing.identifiers,
          gtin: listing.identifiers.gtin ?? result.gtin,
          mpn: listing.identifiers.mpn ?? result.mpn,
        },
      };
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(options.concurrency ?? 4, queue.length) },
      worker,
    ),
  );
  return { listings: updated, verified };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const MATCH_POINTS: Record<Exclude<Relevance, "IRRELEVANT">, number> = {
  EXACT: 50,
  CLOSE: 35,
  ALTERNATIVE: 22,
};
const TRUST_POINTS: Record<TrustTier, number> = {
  TRUSTED: 15,
  STANDARD: 9,
  UNVERIFIED: 0,
};
const VERIFICATION_POINTS: Record<PriceVerification, number> = {
  SOURCE_API: 5,
  MERCHANT_PAGE: 5,
  INDICATIVE: 2,
  MODEL_READ: 0,
};

/**
 * 0-100 option score: match (50) + price vs. comparable options (20) +
 * seller trust (15) + availability (10) + price verification (5).
 */
export function scoreOffer(input: {
  relevance: Exclude<Relevance, "IRRELEVANT">;
  landedMinor: number;
  medianLandedMinor: number | null;
  trust: TrustTier;
  availability: SourceListing["availability"];
  priceVerification: PriceVerification;
}) {
  const ratio =
    input.medianLandedMinor && input.medianLandedMinor > 0
      ? input.landedMinor / input.medianLandedMinor
      : 1;
  // At or below 60% of the median earns all 20; 150% or more earns none.
  // Match outweighs price: an exact item beats a cheaper substitute.
  const pricePoints = Math.round(
    20 * Math.min(1, Math.max(0, (1.5 - ratio) / 0.9)),
  );
  const availabilityPoints =
    input.availability === "IN_STOCK"
      ? 10
      : input.availability === "LIMITED"
        ? 7
        : 3;
  return Math.min(
    100,
    MATCH_POINTS[input.relevance] +
      pricePoints +
      TRUST_POINTS[input.trust] +
      availabilityPoints +
      VERIFICATION_POINTS[input.priceVerification],
  );
}

// ---------------------------------------------------------------------------
// End-to-end product research
// ---------------------------------------------------------------------------

export type OtherOffer = {
  seller: string;
  domain: string | null;
  priceMinor: number;
  url: string;
  trust: TrustTier;
};

export type ResearchedOffer = ShoppingDealCandidate & {
  source: string;
  sourceListingId: string;
  sellerDomain: string | null;
  sellerKind: SellerKind;
  imageUrl: string | null;
  condition: SourceListing["condition"];
  trust: TrustTier;
  trustReasons: string[];
  priceVerification: PriceVerification;
  priceCheckedAt: Date;
  priceExpiresAt: Date;
  ratingValue: number | null;
  ratingCount: number | null;
  otherOffers: OtherOffer[];
};

export type ResearchStats = {
  found: number;
  rejected: Record<string, number>;
  hiddenUnverified: number;
  irrelevant: number;
  verifiedOnPage: number;
  products: number;
};

const DEAL_AVAILABILITY = (value: SourceListing["availability"]) =>
  value === "IN_STOCK"
    ? "IN_STOCK"
    : value === "LIMITED"
      ? "LIMITED"
      : "UNKNOWN";

const fallbackAttributes = (category: ShoppingCategory): ProductAttributes => ({
  category,
  style: null,
  material: null,
  colorFamily: null,
  fit: null,
  priceTier: null,
  brand: null,
});

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    minor / 100,
  );

function rationaleFor(
  best: AssessedListing,
  relevance: Exclude<Relevance, "IRRELEVANT">,
  others: number,
  cheapest: boolean,
) {
  const listing = best.listing;
  const parts = [
    relevance === "EXACT"
      ? "Exact match"
      : relevance === "CLOSE"
        ? "Close match"
        : "Alternative",
    listing.availability === "IN_STOCK"
      ? "in stock"
      : listing.availability === "LIMITED"
        ? "low stock"
        : "stock not confirmed",
    listing.shipping?.amountMinor === 0
      ? "free shipping"
      : listing.shipping
        ? `${money(listing.shipping.amountMinor, listing.shipping.currency)} shipping`
        : "shipping shown at checkout",
  ];
  if (others > 0) {
    parts.push(
      cheapest ? `lowest of ${others + 1} sellers` : `${others} other sellers`,
    );
  }
  return parts.join(" · ").slice(0, 320);
}

export async function researchProducts(input: {
  request: SourceSearchRequest;
  adapters: ReadonlyArray<SourceAdapter>;
  classify: ListingClassifier;
  verifyPage?: PageVerifier;
  preferences: ResolvedPreferences | null;
  maxResults?: number;
  sourceTimeoutMs?: number;
}) {
  const { request } = input;
  const policy = {
    country: request.location.country,
    currency: request.currency,
    maxPriceMinor: request.maxPriceMinor,
    condition: request.condition,
  };
  const { listings: found, reports } = await searchAllSources(
    input.adapters,
    request,
    input.sourceTimeoutMs,
  );

  let assessed = assessListings(found, policy);
  let verifiedOnPage = 0;
  if (input.verifyPage) {
    const verification = await verifyOnMerchantPages(
      assessed,
      input.verifyPage,
      {
        signal: request.signal,
      },
    );
    verifiedOnPage = verification.verified;
    assessed = assessListings(verification.listings, policy);
  }
  const { kept, hiddenUnverified, rejected } = applyTrustPolicy(assessed);

  // Classify one representative per product group to bound model cost.
  const byGroup = new Map<number, AssessedListing[]>();
  for (const entry of kept) {
    byGroup.set(entry.productGroup, [
      ...(byGroup.get(entry.productGroup) ?? []),
      entry,
    ]);
  }
  const ordered = (entries: AssessedListing[]) =>
    [...entries].sort(
      (a, b) =>
        TRUST_ORDER[a.trust] - TRUST_ORDER[b.trust] ||
        landedMinor(a.listing) - landedMinor(b.listing),
    );
  const groups = [...byGroup.values()].map(ordered).slice(0, 40);
  const representatives = groups.map((entries) => entries[0]!);
  const idOf = (entry: AssessedListing) =>
    `${entry.listing.source}:${entry.listing.sourceListingId}`;

  const { category, judgements } =
    representatives.length > 0
      ? await input.classify({
          query: request.query,
          intent: request.intent,
          listings: representatives.map((entry) => ({
            id: idOf(entry),
            title: entry.listing.title,
            brand: entry.listing.brand,
            description: entry.listing.description?.slice(0, 300) ?? null,
            seller: entry.listing.seller.name,
            priceMinor: entry.listing.price.amountMinor,
            currency: entry.listing.price.currency,
          })),
        })
      : { category: "other" as ShoppingCategory, judgements: new Map() };

  let irrelevant = 0;
  const relevantGroups: Array<{
    entries: AssessedListing[];
    judgement: ListingJudgement & {
      relevance: Exclude<Relevance, "IRRELEVANT">;
    };
  }> = [];
  for (const entries of groups) {
    const judgement = judgements.get(idOf(entries[0]!));
    if (!judgement || judgement.relevance === "IRRELEVANT") {
      irrelevant += 1;
      continue;
    }
    relevantGroups.push({
      entries,
      judgement: judgement as ListingJudgement & {
        relevance: Exclude<Relevance, "IRRELEVANT">;
      },
    });
  }

  // An unconfirmed price far below comparable products is usually a bid, a
  // deposit, an accessory, or a scraping error rather than a real bargain.
  const typicalLanded = median(
    relevantGroups.map(({ entries }) => landedMinor(entries[0]!.listing)),
  );
  let implausible = 0;
  if (typicalLanded !== null && relevantGroups.length >= 4) {
    for (let index = relevantGroups.length - 1; index >= 0; index -= 1) {
      const listing = relevantGroups[index]!.entries[0]!.listing;
      if (
        NEEDS_VERIFICATION.has(listing.priceVerification) &&
        landedMinor(listing) < typicalLanded * UNCONFIRMED_LOW_PRICE_SHARE
      ) {
        relevantGroups.splice(index, 1);
        implausible += 1;
      }
    }
  }
  const medianLanded = median(
    relevantGroups.map(({ entries }) => landedMinor(entries[0]!.listing)),
  );
  const now = Date.now();
  const offers: ResearchedOffer[] = relevantGroups.map(
    ({ entries, judgement }) => {
      const best = entries[0]!;
      const listing = best.listing;
      const cheapest = entries.every(
        (other) => landedMinor(other.listing) >= landedMinor(listing),
      );
      const hints = listing.hints ?? {};
      return {
        merchantName: listing.seller.name.slice(0, 160),
        title: listing.title.slice(0, 240),
        priceMinor: listing.price.amountMinor,
        listPriceMinor: listing.listPrice?.amountMinor ?? null,
        shippingCostMinor: listing.shipping?.amountMinor ?? null,
        currency: listing.price.currency,
        url: listing.url,
        sourceTitle:
          input.adapters.find((adapter) => adapter.id === listing.source)
            ?.label ?? listing.source,
        membershipRequired: hints.membershipRequired === true,
        membershipProgram:
          typeof hints.membershipProgram === "string"
            ? hints.membershipProgram
            : null,
        availability: DEAL_AVAILABILITY(listing.availability),
        matchQuality:
          judgement.relevance === "EXACT"
            ? "EXACT"
            : judgement.relevance === "CLOSE"
              ? "CLOSE"
              : "ALTERNATIVE",
        score: scoreOffer({
          relevance: judgement.relevance,
          landedMinor: landedMinor(listing),
          medianLandedMinor: medianLanded,
          trust: best.trust,
          availability: listing.availability,
          priceVerification: listing.priceVerification,
        }),
        rationale: rationaleFor(
          best,
          judgement.relevance,
          entries.length - 1,
          cheapest,
        ),
        // Source-provided brand backs up the model so avoided brands are
        // filtered even when classification falls back to heuristics.
        attributes: {
          ...(judgement.attributes ?? fallbackAttributes(category)),
          brand: judgement.attributes?.brand ?? listing.brand,
        },
        source: listing.source,
        sourceListingId: listing.sourceListingId,
        sellerDomain: listing.seller.domain,
        sellerKind: listing.seller.kind,
        imageUrl: listing.imageUrl,
        condition: listing.condition,
        trust: best.trust,
        trustReasons: best.trustReasons.slice(0, 4),
        priceVerification: listing.priceVerification,
        priceCheckedAt: listing.observedAt,
        priceExpiresAt: new Date(
          Math.min(now, listing.observedAt.getTime()) +
            listing.priceTtlSeconds * 1_000,
        ),
        ratingValue: listing.seller.ratingValue,
        ratingCount: listing.seller.ratingCount,
        otherOffers: entries
          .slice(1)
          .filter(
            (other) =>
              (other.listing.seller.domain ?? other.listing.seller.name) !==
              (listing.seller.domain ?? listing.seller.name),
          )
          .slice(0, 4)
          .map((other) => ({
            seller: other.listing.seller.name,
            domain: other.listing.seller.domain,
            priceMinor: landedMinor(other.listing),
            url: other.listing.url,
            trust: other.trust,
          })),
      };
    },
  );

  const { ranked, rejected: ruleRejected } = rankShoppingDeals(
    offers,
    input.preferences,
  );
  const rejectedCounts: Record<string, number> = {};
  for (const entry of rejected) {
    rejectedCounts[entry.rejected!] =
      (rejectedCounts[entry.rejected!] ?? 0) + 1;
  }
  if (ruleRejected.length > 0)
    rejectedCounts["Breaks your rules"] = ruleRejected.length;
  if (implausible > 0) {
    rejectedCounts["Price looks wrong for this product"] = implausible;
  }

  const stats: ResearchStats = {
    found: found.length,
    rejected: rejectedCounts,
    hiddenUnverified,
    irrelevant,
    verifiedOnPage,
    products: relevantGroups.length,
  };
  return {
    category,
    // Sellers Casero can vouch for come first; unverified ones follow, labelled.
    offers: diversify(
      [...ranked].sort(
        (left, right) =>
          Number(left.trust === "UNVERIFIED") -
          Number(right.trust === "UNVERIFIED"),
      ),
      input.maxResults ?? 8,
    ),
    reports,
    stats,
  };
}

/** One-paragraph, factual summary of what the search did. */
export function summarizeResearch(
  reports: ReadonlyArray<SourceReport>,
  stats: ResearchStats,
  shown: number,
) {
  const ok = reports.filter((r) => r.status === "ok");
  const failed = reports.filter(
    (r) => r.status === "error" || r.status === "timeout",
  );
  const parts = [
    `Checked ${ok.map((r) => `${r.label} (${r.count})`).join(", ") || "no sources"}.`,
  ];
  if (failed.length > 0) {
    parts.push(`${failed.map((r) => r.label).join(", ")} didn't respond.`);
  }
  const removed = Object.values(stats.rejected).reduce((a, b) => a + b, 0);
  const filtered = [
    removed > 0 ? `${removed} failed price, stock or listing checks` : null,
    stats.hiddenUnverified > 0
      ? `${stats.hiddenUnverified} from unverified sellers hidden`
      : null,
    stats.irrelevant > 0
      ? `${stats.irrelevant} weren't the right product`
      : null,
  ].filter(Boolean);
  if (filtered.length > 0)
    parts.push(`Of ${stats.found} listings, ${filtered.join(", ")}.`);
  if (stats.verifiedOnPage > 0) {
    parts.push(
      `${stats.verifiedOnPage} prices confirmed on the store's own page.`,
    );
  }
  parts.push(
    shown > 0
      ? `Showing the best ${shown} of ${stats.products} matching products.`
      : "No option passed every check.",
  );
  return parts.join(" ").slice(0, 600);
}
