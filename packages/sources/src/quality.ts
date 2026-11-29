/**
 * Listing quality: decides which listings are worth showing and how much the
 * seller can be trusted. Deterministic and explainable: every decision
 * carries a human-readable reason.
 */
import { groupSameProduct, median } from "./identity";
import {
  COUNTERFEIT_PRONE_BRANDS,
  GENERIC_CC_TLDS,
  RISKY_TLDS,
  isAuctionSite,
  isKnownRetailer,
} from "./merchants";
import { landedMinor, type SourceListing } from "./types";

export type TrustTier = "TRUSTED" | "STANDARD" | "UNVERIFIED";

export type AssessedListing = {
  listing: SourceListing;
  trust: TrustTier;
  trustReasons: string[];
  /** Set when the listing must not be shown. */
  rejected: string | null;
  /** Index of the same-product group (across sellers). */
  productGroup: number;
};

export type QualityPolicy = {
  /** Shopper's country (ISO alpha-2), for foreign-storefront checks. */
  country?: string;
  currency: string;
  maxPriceMinor: number | null;
  condition: "new" | "any";
};

const SPAM_TITLE =
  /\b(replica|knock-?offs?|counterfeit|dupes?|fake|wholesale lot|bulk lot|lot of \d+|for parts|not working|as[- ]is|empty box|box only|digital download|printable|pdf|sewing pattern|svg file|custom order|deposit|reservation fee)\b/i;
/** Below this share of the same product's median price is "too good to be true". */
const OUTLIER_SHARE = 0.45;

const hostLabels = (domain: string | null) => (domain ?? "").split(".");
const brandSlug = (brand: string | null) =>
  (brand ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function baseTrust(listing: SourceListing): {
  tier: TrustTier;
  reason: string;
} {
  const { seller } = listing;
  if (seller.kind === "first_party") {
    return { tier: "TRUSTED", reason: `Sold by ${seller.name}` };
  }
  if (isKnownRetailer(seller.domain)) {
    return { tier: "TRUSTED", reason: "Established retailer" };
  }
  const slug = brandSlug(listing.brand);
  if (
    slug.length >= 4 &&
    hostLabels(seller.domain)[0]?.replace(/-/g, "") === slug
  ) {
    return { tier: "TRUSTED", reason: "Official brand store" };
  }
  if (seller.kind === "marketplace_seller") {
    const percent = seller.feedbackPercent ?? 0;
    const score = seller.feedbackScore ?? 0;
    if (seller.topRated || (percent >= 98.5 && score >= 1_000)) {
      return {
        tier: "TRUSTED",
        reason: `Top-rated seller (${percent}% positive)`,
      };
    }
    if (percent >= 97 && score >= 100) {
      return {
        tier: "STANDARD",
        reason: `Seller ${percent}% positive, ${score} ratings`,
      };
    }
    return { tier: "UNVERIFIED", reason: "Seller has little or weak feedback" };
  }
  const rated =
    (seller.ratingCount ?? 0) >= 20 && (seller.ratingValue ?? 0) >= 4;
  if (seller.kind === "shopify_merchant") {
    return rated
      ? {
          tier: "TRUSTED",
          reason: `Rated ${seller.ratingValue?.toFixed(1)} from ${seller.ratingCount} reviews`,
        }
      : { tier: "STANDARD", reason: "Shopify store" };
  }
  // Independent stores' ratings come from their own sites; they don't earn trust.
  return {
    tier: "UNVERIFIED",
    reason: "Independent store Casero can't vouch for",
  };
}

const mentionsCounterfeitProneBrand = (listing: SourceListing) => {
  const text = `${listing.brand ?? ""} ${listing.title}`.toLowerCase();
  return COUNTERFEIT_PRONE_BRANDS.some((brand) =>
    new RegExp(
      `(^|[^a-z])${brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`,
    ).test(text),
  );
};

function hardRejection(
  listing: SourceListing,
  policy: QualityPolicy,
): string | null {
  if (!listing.url.startsWith("https://")) return "Link is not secure";
  if (isAuctionSite(listing.seller.domain)) {
    return "Auction listing, not a fixed price";
  }
  if (listing.price.currency !== policy.currency)
    return "Priced in another currency";
  if (listing.price.amountMinor <= 0) return "No usable price";
  if (listing.availability === "OUT_OF_STOCK") return "Out of stock";
  if (
    policy.condition === "new" &&
    ["used", "refurbished"].includes(listing.condition)
  ) {
    return `Condition is ${listing.condition}`;
  }
  if (SPAM_TITLE.test(listing.title)) return "Listing isn't the product itself";
  if (
    policy.maxPriceMinor !== null &&
    landedMinor(listing) > Math.round(policy.maxPriceMinor * 1.02)
  ) {
    return "Over your budget";
  }
  return null;
}

const demote = (tier: TrustTier): TrustTier =>
  tier === "TRUSTED" ? "STANDARD" : "UNVERIFIED";

export function assessListings(
  listings: ReadonlyArray<SourceListing>,
  policy: QualityPolicy,
): AssessedListing[] {
  const groups = groupSameProduct(listings);
  const groupOf = new Map<number, number>();
  groups.forEach((members, groupIndex) => {
    for (const member of members) groupOf.set(member, groupIndex);
  });

  const assessed: AssessedListing[] = listings.map((listing, index) => {
    const { tier, reason } = baseTrust(listing);
    const reasons = [reason];
    let trust = tier;
    const domain = listing.seller.domain;
    const tld = hostLabels(domain).at(-1) ?? "";
    const vouched =
      tier === "TRUSTED" && listing.seller.kind !== "shopify_merchant";
    if (!vouched) {
      const firstLabel = hostLabels(domain)[0] ?? "";
      if (domain?.endsWith(".myshopify.com")) {
        // Established Shopify stores almost always use their own domain;
        // a bare (often random) myshopify.com address is a dropship signal.
        trust = demote(trust);
        reasons.push("Store has no domain of its own");
      } else if (RISKY_TLDS.has(tld)) {
        trust = demote(trust);
        reasons.push(`.${tld} storefront domain`);
      } else if (domain && /(-.*-)|\d{3,}/.test(firstLabel)) {
        trust = demote(trust);
        reasons.push("Unusual store domain");
      }
      if (
        policy.country &&
        tld.length === 2 &&
        !GENERIC_CC_TLDS.has(tld) &&
        tld !== policy.country.toLowerCase()
      ) {
        trust = demote(trust);
        reasons.push(`Store appears to be outside ${policy.country}`);
      }
    }
    let rejected = hardRejection(listing, policy);
    if (
      !rejected &&
      trust !== "TRUSTED" &&
      mentionsCounterfeitProneBrand(listing)
    ) {
      rejected = "Designer brand from a seller that isn't an authorized store";
    }
    return {
      listing,
      trust,
      trustReasons: reasons,
      rejected,
      productGroup: groupOf.get(index) ?? index,
    };
  });

  // Cross-seller checks within each same-product group.
  for (const members of groups) {
    const live = members.filter((m) => !assessed[m]!.rejected);
    if (live.length >= 3) {
      const mid = median(live.map((m) => landedMinor(assessed[m]!.listing)))!;
      for (const m of live) {
        if (landedMinor(assessed[m]!.listing) < mid * OUTLIER_SHARE) {
          assessed[m]!.rejected = "Price is far below every other seller";
        }
      }
    }
    const unknownStores = new Set(
      live
        .map((m) => assessed[m]!)
        .filter((a) => a.trust === "UNVERIFIED")
        .map((a) => a.listing.seller.domain ?? a.listing.seller.name),
    );
    if (unknownStores.size >= 3) {
      for (const m of live) {
        if (assessed[m]!.trust === "UNVERIFIED") {
          assessed[m]!.trustReasons.push(
            `Same product resold by ${unknownStores.size} unknown stores`,
          );
        }
      }
    }
  }
  return assessed;
}

/**
 * Hides unverified sellers when enough trustworthy options exist; otherwise
 * keeps them (labelled) so the shopper is not left with nothing.
 */
export function applyTrustPolicy(
  assessed: ReadonlyArray<AssessedListing>,
  minimumTrusted = 3,
) {
  const usable = assessed.filter((a) => !a.rejected);
  const trusted = usable.filter((a) => a.trust !== "UNVERIFIED");
  const productsWithTrusted = new Set(trusted.map((a) => a.productGroup)).size;
  const hideUnverified = productsWithTrusted >= minimumTrusted;
  return {
    kept: hideUnverified ? trusted : usable,
    hiddenUnverified: hideUnverified ? usable.length - trusted.length : 0,
    rejected: assessed.filter((a) => a.rejected),
  };
}
