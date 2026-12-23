import {
  conditionInTitle,
  isComparable,
  matchOffer,
  normalizeGtin,
  normalizeMpn,
  parseCondition,
} from "./identity";
import type { SaleCheck } from "./price-log";
import { titleTokens, untrustedText, usd } from "./text";
import { type DomainAge, type KnownStore, registrableDomain } from "./trust";
import type {
  CheckStatus,
  Condition,
  Confidence,
  MatchStrength,
  ProductFacts,
  SourceRef,
  StoreOffer,
  VerifyDecision,
} from "./types";

/**
 * The policy engine: a pure function from typed facts to a verdict.
 *
 * No model, no network, no clock (time is passed in). Every block and every
 * recommendation is a rule here with a code, so it can be unit-tested,
 * versioned, and explained line by line. A language model may phrase the
 * answer for you afterwards, but it never makes the call.
 */

export const POLICY_VERSION = "2026-12-23.2";

export type PolicyRules = {
  /** Buy elsewhere only when it saves at least this much, in cents... */
  minSavingsMinor: number;
  /** ...and at least this share of the total here. */
  minSavingsPct: number;
  /** Added to an alternative whose shipping cost is unknown, so it has to win by more. */
  unknownShippingAllowanceMinor: number;
  /** Block when the price is below this share of the median comparable price. */
  tooGoodRatio: number;
  /** Distinct stores needed before the too-good test runs. */
  tooGoodMinStores: number;
  /** Block stores whose domain was registered fewer than this many days ago. */
  youngDomainBlockDays: number;
  /** Warn below this domain age. */
  youngDomainWarnDays: number;
  /** A page price this far from the price you saw is reported (share of price). */
  priceMismatchPct: number;
};

export const DEFAULT_POLICY_RULES: PolicyRules = {
  minSavingsMinor: 500,
  minSavingsPct: 0.03,
  unknownShippingAllowanceMinor: 1_000,
  tooGoodRatio: 0.5,
  tooGoodMinStores: 3,
  youngDomainBlockDays: 90,
  youngDomainWarnDays: 365,
  priceMismatchPct: 0.01,
};

export type CardPick = {
  cardName: string;
  valueMinor: number;
  effectiveReturnPct: number;
};

export type PolicyInput = {
  request: {
    url: string;
    priceSeenMinor: number;
    quantity: number;
    expected: {
      condition: Condition;
      gtin?: string;
      mpn?: string;
      variant?: string;
      seller?: string;
    };
    /** Sales tax rate for your ship-to address, as a percent. Null: not estimated. */
    taxRatePct: number | null;
  };
  host: string;
  page: ProductFacts | null;
  pageError: string | null;
  offers: StoreOffer[];
  sources: { source: string; status: string; message?: string }[];
  sale: SaleCheck | null;
  store: {
    known: KnownStore | null;
    lookAlike: KnownStore | null;
    /** The same brand's site for another country (amazon.co.uk). */
    otherCountry: KnownStore | null;
    /** Hosting platform when the shop is a subdomain of one (myshopify.com). */
    platform: string | null;
    /** The link is a bare IP address. */
    ipHost: boolean;
    domainAge: DomainAge | null;
    onlyRiskyPayment: boolean;
  };
  /** Known stores, to decide which alternatives are trustworthy enough to recommend. */
  isTrustedStore: (offer: StoreOffer) => boolean;
  /** Best card for a store and an amount, from the best-card module. Null when no card applies. */
  bestCard: (merchant: string, amountMinor: number) => CardPick | null;
  now: Date;
  rules?: PolicyRules;
};

export type ReasonSeverity = "block" | "warn" | "info";

export type Reason = {
  code: string;
  severity: ReasonSeverity;
  message: string;
};

export type LandedTotal = {
  storeName: string;
  url: string | null;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  /** null when the store didn't say. */
  shippingMinor: number | null;
  /** null when no tax rate was given. Always an estimate. */
  taxMinor: number | null;
  totalMinor: number;
  /** True when shipping or tax is missing from totalMinor. */
  partial: boolean;
  card: CardPick | null;
  /** totalMinor minus what the best card earns back. */
  netMinor: number;
};

export type Alternative = LandedTotal & {
  host: string | null;
  match: { strength: MatchStrength; reason: string };
  condition: Condition | null;
  trusted: boolean;
  /** Positive when cheaper than here, after card rewards and the shipping allowance. */
  savingsMinor: number;
  source: SourceRef;
};

export type Check = { name: string; status: CheckStatus; detail: string };

export type Verdict = {
  decision: VerifyDecision;
  confidence: Confidence;
  headline: string;
  reasons: Reason[];
  product: {
    title: string | null;
    brand: string | null;
    gtin: string | null;
    mpn: string | null;
    variant: string | null;
    condition: Condition | null;
    seller: string | null;
    pagePriceMinor: number | null;
  };
  here: LandedTotal;
  bestAlternative: Alternative | null;
  alternatives: Alternative[];
  sale: SaleCheck | null;
  checks: Check[];
  notChecked: string[];
  /** Whether the store is known, or its domain is old enough to trust. */
  storeVerified: boolean;
  policyVersion: string;
};

const DAY_MS = 86_400_000;

/** Seller-name words that don't change who the seller is ("Amazon.com Services LLC"). */
const SELLER_FILLER = new Set([
  "com",
  "inc",
  "llc",
  "ltd",
  "co",
  "corp",
  "corporation",
  "services",
  "usa",
  "us",
  "the",
  // Store-format words: "Costco Wholesale", "Apple Store", "Lowe's Home Centers".
  "wholesale",
  "store",
  "stores",
  "home",
  "centers",
  "center",
  "retail",
  "online",
]);

/**
 * A model number that only adds a colour or region code after a separator:
 * "WH1000XM5/B", "MU963LL/A", "XYZ-BLK". "RTX4070TI" or "SM-S928U1" is
 * another model, not a suffix.
 */
export function isMpnSuffixOf(longer: string, shorter: string): boolean {
  const base = longer.replace(
    /(?:[\/-][A-Za-z]{1,3}|LL\/A|[A-Z]{1,2}\/A)$/,
    "",
  );
  return base !== longer && normalizeMpn(base) === normalizeMpn(shorter);
}

/** "Amazon.com Services LLC" -> "amazon"; "Best Buy" -> "bestbuy". Empty when nothing is left. */
export const sellerKey = (name: string) =>
  titleTokens(name)
    .filter((word) => !SELLER_FILLER.has(word))
    .join("");

/** Below this share of the price here, a "same item" offer is treated as suspect, not as savings. */
const SUSPECT_CHEAP_RATIO = 0.6;

function landed(input: {
  storeName: string;
  url: string | null;
  unitPriceMinor: number;
  quantity: number;
  shippingMinor: number | null;
  taxRatePct: number | null;
  merchantForCard: string;
  bestCard: PolicyInput["bestCard"];
}): LandedTotal {
  const subtotalMinor = input.unitPriceMinor * input.quantity;
  // Tax on goods only; whether shipping is taxed varies by state.
  const taxMinor =
    input.taxRatePct === null
      ? null
      : Math.round((subtotalMinor * input.taxRatePct) / 100);
  const totalMinor =
    subtotalMinor + (input.shippingMinor ?? 0) + (taxMinor ?? 0);
  const card = input.bestCard(input.merchantForCard, totalMinor);
  return {
    storeName: input.storeName,
    url: input.url,
    unitPriceMinor: input.unitPriceMinor,
    quantity: input.quantity,
    subtotalMinor,
    shippingMinor: input.shippingMinor,
    taxMinor,
    totalMinor,
    partial: input.shippingMinor === null || taxMinor === null,
    card,
    netMinor: totalMinor - (card?.valueMinor ?? 0),
  };
}

const medianOf = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function decide(input: PolicyInput): Verdict {
  const rules = input.rules ?? DEFAULT_POLICY_RULES;
  const { request, page } = input;
  const reasons: Reason[] = [];
  const checks: Check[] = [];
  const notChecked: string[] = [];
  // Messages quote page and API text (titles, sellers, hosts), so they go
  // through the same sanitizer as any page-sourced string.
  const add = (severity: ReasonSeverity, code: string, rawMessage: string) => {
    const message = untrustedText(rawMessage, 400) ?? code;
    reasons.push({ code, severity, message });
  };

  const storeName = input.store.known?.name ?? input.host;

  // --- The page itself -----------------------------------------------------
  if (!page) {
    add(
      "warn",
      "page_unreadable",
      `I couldn't read the product page${input.pageError ? `: ${input.pageError}` : "."}`,
    );
    checks.push({
      name: "product page",
      status: "failed",
      detail: input.pageError ?? "not read",
    });
  } else if (page.extractedFrom.length === 0) {
    add(
      "warn",
      "no_structured_data",
      "The page has no machine-readable product data, so the exact item couldn't be confirmed.",
    );
    checks.push({
      name: "product page",
      status: "warning",
      detail: "no structured product data",
    });
  } else {
    checks.push({
      name: "product page",
      status: "passed",
      detail: `read from ${page.extractedFrom.join(" and ")}`,
    });
  }

  if (page?.currency && page.currency !== "USD") {
    add(
      "warn",
      "currency",
      `The page prices this in ${page.currency}, so dollar comparisons were skipped.`,
    );
  }
  const usdOk = !page?.currency || page.currency === "USD";

  // --- Price binding -------------------------------------------------------
  if (page?.priceMinor != null) {
    const diff = Math.abs(page.priceMinor - request.priceSeenMinor);
    if (diff > Math.max(50, request.priceSeenMinor * rules.priceMismatchPct)) {
      add(
        "warn",
        "price_mismatch",
        `The page lists ${usd(page.priceMinor)}, not the ${usd(request.priceSeenMinor)} you saw. A member, cart or variant price can explain it; check before paying.`,
      );
      checks.push({
        name: "price matches page",
        status: "warning",
        detail: `${usd(page.priceMinor)} on page`,
      });
    } else {
      checks.push({
        name: "price matches page",
        status: "passed",
        detail: `${usd(page.priceMinor)} on page`,
      });
    }
    if (page.offerCount > 1) {
      add(
        "info",
        "several_offers",
        `The page lists ${page.offerCount} offers; I used the one for this link, or the one priced closest to yours.`,
      );
    }
    if (page.offersDifferInCondition) {
      add(
        "warn",
        "mixed_condition_offers",
        "The page sells this in more than one condition; make sure the one in your cart is the one you want.",
      );
    }
  } else if (page) {
    checks.push({
      name: "price matches page",
      status: "not_checked",
      detail: "the page doesn't state a readable price",
    });
  }

  // --- Exact item: condition, identifiers, variant, seller -----------------
  const expected = request.expected;
  if (page?.ambiguousProduct) {
    add(
      "warn",
      "ambiguous_product",
      "The page describes several different products and none is tied to this link, so I may have read the wrong one.",
    );
  }
  if (page) {
    const titleSays = conditionInTitle(page.title);
    const titleCondition = titleSays?.condition ?? null;
    const condition = page.condition;
    if (condition && condition !== expected.condition) {
      add(
        "block",
        "condition_mismatch",
        `The listing is ${condition}, not ${expected.condition}.`,
      );
      checks.push({ name: "condition", status: "failed", detail: condition });
    } else if (titleCondition && titleCondition !== expected.condition) {
      // Marked new in the data, but the title says renewed/refurbished/open box.
      add(
        "block",
        "condition_conflict",
        `The title says "${titleSays!.phrase}" though the listing data says ${condition ?? "nothing"}.`,
      );
      checks.push({
        name: "condition",
        status: "failed",
        detail: `title says ${titleSays!.phrase}`,
      });
    } else if (!condition) {
      add("warn", "condition_unknown", "The page doesn't state the condition.");
      checks.push({
        name: "condition",
        status: "warning",
        detail: "not stated",
      });
    } else {
      checks.push({ name: "condition", status: "passed", detail: condition });
    }

    const expectedGtin = normalizeGtin(expected.gtin);
    const pageGtin = normalizeGtin(page.gtin);
    if (expected.gtin && !expectedGtin) {
      add(
        "warn",
        "expected_gtin_invalid",
        "The UPC/EAN you gave isn't valid, so it wasn't compared.",
      );
    } else if (
      expectedGtin &&
      pageGtin &&
      expectedGtin !== pageGtin &&
      page.ambiguousProduct
    ) {
      // The UPC may belong to a related product on the page, not this one.
      add(
        "warn",
        "gtin_unconfirmed",
        "The page's UPC/EAN doesn't match yours, but the page is ambiguous, so I may have read another product.",
      );
    } else if (expectedGtin && pageGtin && expectedGtin !== pageGtin) {
      add(
        "block",
        "gtin_mismatch",
        "The page's UPC/EAN is a different item from the one you asked for.",
      );
      checks.push({
        name: "exact item",
        status: "failed",
        detail: "different UPC/EAN",
      });
    }
    const expectedMpn = normalizeMpn(expected.mpn);
    const pageMpn = normalizeMpn(page.mpn);
    const mpnSuffix =
      expectedMpn !== null &&
      pageMpn !== null &&
      (isMpnSuffixOf(page.mpn!, expected.mpn!) ||
        isMpnSuffixOf(expected.mpn!, page.mpn!));
    if (expectedMpn && pageMpn && expectedMpn !== pageMpn && mpnSuffix) {
      // "WH1000XM5" vs "WH1000XM5/B": a colour or region suffix, not another model.
      add(
        "warn",
        "mpn_suffix",
        `The page's model number ${page.mpn} differs from ${expected.mpn} only by a colour or region code; check it.`,
      );
      checks.push({
        name: "exact item",
        status: "warning",
        detail: "model number differs by a suffix",
      });
    } else if (expectedMpn && pageMpn && expectedMpn !== pageMpn) {
      add(
        "block",
        "mpn_mismatch",
        `The page's model number is ${page.mpn}, not ${expected.mpn}.`,
      );
      checks.push({
        name: "exact item",
        status: "failed",
        detail: "different model number",
      });
    }
    if (!checks.some((check) => check.name === "exact item")) {
      const confirmed = (expectedGtin && pageGtin) || (expectedMpn && pageMpn);
      if (expectedGtin && !pageGtin) {
        add(
          "warn",
          "expected_gtin_unchecked",
          "The page has no UPC/EAN, so the one you gave couldn't be compared.",
        );
      }
      checks.push({
        name: "exact item",
        status: confirmed
          ? "passed"
          : pageGtin || pageMpn
            ? "passed"
            : "warning",
        detail: confirmed
          ? "matches the identifier you gave"
          : pageGtin
            ? "page has a valid UPC/EAN"
            : pageMpn
              ? "page has a model number"
              : "no UPC/EAN or model number on the page",
      });
      if (!pageGtin && !pageMpn) {
        add(
          "warn",
          "no_identifier",
          "The page has no UPC/EAN or model number, so other stores were matched by title only.",
        );
      }
    }

    if (expected.variant) {
      const have = new Set(
        titleTokens(
          [page.title, page.variant, page.sku].filter(Boolean).join(" "),
        ),
      );
      const missing = titleTokens(expected.variant).filter(
        (token) => !have.has(token),
      );
      if (missing.length > 0) {
        add(
          "warn",
          "variant_unconfirmed",
          `I couldn't find "${missing.join(" ")}" in the listing; check the selected options.`,
        );
        checks.push({
          name: "variant",
          status: "warning",
          detail: `missing: ${missing.join(", ")}`,
        });
      } else {
        checks.push({
          name: "variant",
          status: "passed",
          detail: "all words found",
        });
      }
    }

    const seller = page.sellerName;
    const storeKeys = new Set(
      [
        storeName,
        input.host.split(".")[0]!,
        ...(input.store.known?.domains.map((d) => d.split(".")[0]!) ?? []),
      ]
        .map(sellerKey)
        .filter(Boolean),
    );
    const key = seller ? sellerKey(seller) : "";
    const sellerIsStore = storeKeys.has(key);
    const expectedKey = expected.seller ? sellerKey(expected.seller) : "";
    if (seller && !key) {
      add("warn", "seller_unreadable", "The page names a seller I can't read.");
    }
    const expectedWords = expected.seller
      ? titleTokens(expected.seller).filter((w) => !SELLER_FILLER.has(w))
      : [];
    const sellerWords = new Set(seller ? titleTokens(seller) : []);
    const namesOverlap =
      expectedWords.length > 0 &&
      expectedWords.every((w) => sellerWords.has(w));
    if (expectedKey && key && key !== expectedKey && namesOverlap) {
      // "Best Buy Marketplace Deals" when you asked for "Best Buy": close, not the same.
      add(
        "warn",
        "seller_name_differs",
        `It's sold by "${seller}", which isn't exactly ${expected.seller}; check who ships it.`,
      );
      checks.push({ name: "seller", status: "warning", detail: seller ?? "" });
    } else if (expectedKey && key && key !== expectedKey) {
      add(
        "block",
        "seller_mismatch",
        `It's sold by "${seller}", not ${expected.seller}.`,
      );
      checks.push({ name: "seller", status: "failed", detail: seller ?? "" });
    } else if (seller && key && !sellerIsStore) {
      add(
        input.store.known?.marketplace ? "warn" : "info",
        "third_party_seller",
        `It's sold by "${seller}", a third-party seller on ${storeName}. Returns and warranty may differ.`,
      );
      checks.push({
        name: "seller",
        status: "warning",
        detail: `third party: ${seller}`,
      });
    } else if (seller && key) {
      checks.push({ name: "seller", status: "passed", detail: seller });
    } else {
      checks.push({
        name: "seller",
        status: input.store.known?.marketplace ? "warning" : "not_checked",
        detail: "not stated",
      });
      if (input.store.known?.marketplace) {
        add(
          "warn",
          "seller_unknown",
          `${storeName} has third-party sellers and the page doesn't say who sells this one.`,
        );
      }
    }

    if (page.availability === "out_of_stock") {
      add("warn", "out_of_stock", "The page says it's out of stock.");
    } else if (page.availability === "preorder") {
      add("info", "preorder", "It's a preorder or backorder.");
    }
  }

  // --- Store trust ---------------------------------------------------------
  // "verified" means we know who runs the store, or its domain is old enough.
  let storeVerified = false;
  if (input.store.ipHost) {
    add(
      "block",
      "ip_host",
      "The link is a bare IP address, not a store's domain.",
    );
    checks.push({ name: "store", status: "failed", detail: "IP address" });
  } else if (input.store.lookAlike) {
    add(
      "block",
      "look_alike_domain",
      `${input.host} looks like an imitation of ${input.store.lookAlike.name}.`,
    );
    checks.push({
      name: "store",
      status: "failed",
      detail: `look-alike of ${input.store.lookAlike.name}`,
    });
  } else if (input.store.known) {
    storeVerified = true;
    checks.push({
      name: "store",
      status: "passed",
      detail: `${input.store.known.name}'s own domain`,
    });
  } else if (input.store.otherCountry) {
    storeVerified = true;
    add(
      "warn",
      "other_country_store",
      `${input.host} looks like ${input.store.otherCountry.name}'s site for another country; prices may not be in dollars or ship to you.`,
    );
    checks.push({
      name: "store",
      status: "warning",
      detail: `${input.store.otherCountry.name}, another country`,
    });
  } else if (input.store.platform) {
    add(
      "warn",
      "platform_store",
      `This shop is a subdomain on ${input.store.platform}, where anyone can open a store, so its age can't be checked.`,
    );
    checks.push({
      name: "store",
      status: "warning",
      detail: `shop on ${input.store.platform}`,
    });
  } else {
    const age = input.store.domainAge;
    const days = age?.registeredAt
      ? Math.floor(
          (input.now.getTime() - Date.parse(age.registeredAt)) / DAY_MS,
        )
      : null;
    if (days !== null && days < rules.youngDomainBlockDays) {
      add(
        "block",
        "young_domain",
        `${input.host} was registered ${days} days ago. New shops selling below market are the commonest scam.`,
      );
      checks.push({
        name: "store",
        status: "failed",
        detail: `domain ${days} days old`,
      });
    } else if (days !== null && days < rules.youngDomainWarnDays) {
      add(
        "warn",
        "young_domain",
        `${input.host} is under a year old (${days} days).`,
      );
      checks.push({
        name: "store",
        status: "warning",
        detail: `domain ${days} days old`,
      });
    } else if (days !== null) {
      storeVerified = true;
      add(
        "info",
        "unknown_store",
        `${input.host} isn't a store I know; its domain is ${Math.floor(days / 365)}+ years old.`,
      );
      checks.push({
        name: "store",
        status: "passed",
        detail: `domain ${Math.floor(days / 365)}+ years old`,
      });
    } else {
      add(
        "warn",
        "unknown_store",
        `${input.host} isn't a store I know, and I couldn't read its registration date.`,
      );
      checks.push({
        name: "store",
        status: "warning",
        detail: "unknown store, age not found",
      });
    }
  }
  if (input.store.onlyRiskyPayment) {
    add(
      "block",
      "risky_payment",
      "The store only lists payment methods with no buyer protection (wire, crypto, gift cards, Zelle and the like).",
    );
  }

  // --- Landed totals -------------------------------------------------------
  const here = landed({
    storeName,
    url: request.url,
    unitPriceMinor: request.priceSeenMinor,
    quantity: request.quantity,
    shippingMinor: page?.shippingMinor ?? null,
    taxRatePct: request.taxRatePct,
    merchantForCard: request.url,
    bestCard: input.bestCard,
  });
  if (request.taxRatePct === null) {
    notChecked.push(
      "Sales tax (set taxRatePct or COMPRADOR_TAX_RATE_PCT for landed totals).",
    );
  }
  if (here.shippingMinor === null) {
    notChecked.push("Shipping here: the page doesn't state it.");
  }

  // --- Alternatives --------------------------------------------------------
  const alternatives: Alternative[] = [];
  if (page && usdOk) {
    for (const offer of input.offers) {
      // Skip this store itself, whether the source gave its domain
      // (api.bestbuy.com on a bestbuy.com page) or only its name.
      const sameStore = offer.host
        ? registrableDomain(offer.host) === registrableDomain(input.host)
        : sellerKey(offer.storeName) !== "" &&
          sellerKey(offer.storeName) === sellerKey(storeName);
      if (sameStore) continue;
      const match = matchOffer(page, offer);
      const total = landed({
        storeName: offer.storeName,
        url: offer.url,
        unitPriceMinor: offer.priceMinor,
        quantity: request.quantity,
        shippingMinor: offer.shippingMinor,
        taxRatePct: request.taxRatePct,
        merchantForCard: offer.host ?? offer.storeName,
        bestCard: input.bestCard,
      });
      const allowance =
        offer.shippingMinor === null ? rules.unknownShippingAllowanceMinor : 0;
      alternatives.push({
        ...total,
        host: offer.host,
        match,
        condition: offer.condition,
        trusted: input.isTrustedStore(offer),
        // Unknown shipping here counts as free, so switching stores has to
        // win on what is known (conservative on the "go elsewhere" path).
        savingsMinor: here.netMinor - (total.netMinor + allowance),
        source: offer.source,
      });
    }
  }
  alternatives.sort((a, b) => b.savingsMinor - a.savingsMinor);

  const comparable = alternatives.filter(
    (alt) =>
      isComparable(alt.match.strength) &&
      (alt.condition === null || alt.condition === expected.condition),
  );
  // Far cheaper than here for a title-only match usually means it isn't the
  // same item: an accessory, a used unit. Show it, never recommend it. An
  // exact UPC or model match that cheap is still recommended, with a warning.
  const deepDiscount = (alt: Alternative) =>
    alt.unitPriceMinor < request.priceSeenMinor * SUSPECT_CHEAP_RATIO;
  const suspect = (alt: Alternative) =>
    alt.match.strength === "probable" && deepDiscount(alt);
  const recommendable = comparable.filter(
    (alt) => alt.trusted && !suspect(alt),
  );
  const suspicious = comparable.filter((alt) => alt.trusted && suspect(alt));
  if (suspicious.length > 0) {
    add(
      "info",
      "suspect_cheap_offer",
      `${suspicious[0]!.storeName} lists it at ${usd(suspicious[0]!.unitPriceMinor)}, far below here; that's usually a different item or condition, so I didn't recommend it.`,
    );
  }
  const threshold = Math.max(
    rules.minSavingsMinor,
    Math.round(here.totalMinor * rules.minSavingsPct),
  );
  const bestAlternative =
    recommendable.find((alt) => alt.savingsMinor >= threshold) ?? null;
  if (bestAlternative && deepDiscount(bestAlternative)) {
    add(
      "warn",
      "deep_discount",
      `${bestAlternative.storeName}'s price is less than 60% of this one for the same UPC or model; check it's new, sold by ${bestAlternative.storeName} and in stock before switching.`,
    );
  }

  const ran = input.sources.filter(
    (s) => s.status === "ok" || s.status === "no_results",
  );
  for (const source of input.sources) {
    if (source.status === "not_configured" || source.status === "error") {
      notChecked.push(`${source.source}: ${source.message ?? source.status}`);
    }
  }
  checks.push({
    name: "other stores",
    status:
      ran.length === 0
        ? "not_checked"
        : comparable.length > 0
          ? "passed"
          : "warning",
    detail:
      ran.length === 0
        ? "no price source ran"
        : `${comparable.length} matching offer${comparable.length === 1 ? "" : "s"} from ${ran.map((s) => s.source).join(", ")}`,
  });

  // Too good to be true: well below the median of several stores.
  const comparableStores = new Map<string, number>();
  for (const alt of comparable) {
    const key = alt.host
      ? registrableDomain(alt.host)
      : sellerKey(alt.storeName);
    comparableStores.set(
      key,
      Math.min(comparableStores.get(key) ?? Infinity, alt.unitPriceMinor),
    );
  }
  if (comparableStores.size >= rules.tooGoodMinStores) {
    const median = medianOf([...comparableStores.values()]);
    if (request.priceSeenMinor < median * rules.tooGoodRatio) {
      add(
        "block",
        "too_good_to_be_true",
        `${usd(request.priceSeenMinor)} is less than half the ${usd(Math.round(median))} median at ${comparableStores.size} other stores.`,
      );
    }
  }

  // --- Real-sale test ------------------------------------------------------
  const sale = input.sale;
  if (!sale || sale.status === "insufficient_history") {
    checks.push({
      name: "real sale",
      status: "not_checked",
      detail: sale
        ? `${sale.observationCount} past observations over ${sale.spanDays} days; need more`
        : "no history",
    });
    notChecked.push(
      "Price history: your log doesn't have enough past prices for this item yet. It grows with each check.",
    );
  } else {
    if (sale.status === "above_usual") {
      add(
        "warn",
        "above_usual_price",
        `${usd(request.priceSeenMinor)} is above the ${usd(sale.medianMinor!)} median of the last ${sale.windowDays} days (low ${usd(sale.lowMinor!)}).`,
      );
    } else if (sale.status === "good_price") {
      add(
        "info",
        "good_price",
        `It's at or near the ${sale.windowDays}-day low of ${usd(sale.lowMinor!)}.`,
      );
    }
    checks.push({
      name: "real sale",
      status: sale.status === "above_usual" ? "warning" : "passed",
      detail: `${sale.observationCount} prices over ${sale.spanDays} days, median ${usd(sale.medianMinor!)}`,
    });
  }
  if (
    sale?.claimedWasPriceSeen === false &&
    page?.claimedWasPriceMinor != null
  ) {
    add(
      "warn",
      "fake_was_price",
      `The "was ${usd(page.claimedWasPriceMinor)}" price doesn't appear in your log for this store, so the discount may be inflated.`,
    );
  }

  notChecked.push(
    "Coupon codes, shopping-portal cashback and card-linked offers on these stores (later phases).",
    "Member-only prices and cart-level fees.",
  );

  // --- Decision ------------------------------------------------------------
  const blocks = reasons.filter((reason) => reason.severity === "block");
  let decision: VerifyDecision;
  let headline: string;
  if (blocks.length > 0) {
    decision = "block";
    headline = `Don't buy this: ${blocks[0]!.message}`;
  } else if (bestAlternative) {
    decision = "buy_elsewhere";
    headline = `${bestAlternative.storeName} is ${usd(bestAlternative.savingsMinor)} cheaper after card rewards.`;
  } else if (!page) {
    decision = "wait";
    headline =
      "I couldn't verify this listing; check again or give me the UPC.";
  } else if (page.extractedFrom.length === 0) {
    decision = "wait";
    headline =
      "I couldn't confirm the exact item from this page, so I can't say buy.";
  } else if (!usdOk || (input.store.otherCountry && page.currency !== "USD")) {
    decision = "wait";
    headline = page.currency
      ? `The page isn't priced in US dollars (${page.currency}), so I couldn't compare it.`
      : "This store's site is for another country and doesn't say its currency, so I couldn't compare it.";
  } else if (page.ambiguousProduct) {
    decision = "wait";
    headline =
      "The page describes several products and I couldn't tell which one this link is.";
  } else if (!storeVerified) {
    decision = "wait";
    headline =
      "I couldn't establish that this store is trustworthy, so I can't say buy.";
  } else if (ran.length === 0) {
    decision = "wait";
    headline =
      "The listing checks out, but no price source ran, so I couldn't compare other stores.";
  } else if (
    reasons.some(
      (r) => r.code === "above_usual_price" || r.code === "out_of_stock",
    )
  ) {
    decision = "wait";
    headline =
      reasons.find((r) => r.code === "above_usual_price")?.message ??
      "It's out of stock here and no other store beats it.";
  } else {
    decision = "buy_here";
    headline = here.card
      ? `Buy here with ${here.card.cardName}; nothing checked beats ${usd(here.netMinor)} net.`
      : `Buy here; nothing checked beats ${usd(here.totalMinor)}.`;
  }

  // --- Confidence ----------------------------------------------------------
  const hasIdentity = !!(
    page &&
    (normalizeGtin(page.gtin) || normalizeMpn(page.mpn))
  );
  let confidence: Confidence;
  if (
    decision === "block" &&
    blocks.some((b) =>
      [
        "look_alike_domain",
        "young_domain",
        "risky_payment",
        "condition_mismatch",
        "gtin_mismatch",
        "mpn_mismatch",
        "ip_host",
      ].includes(b.code),
    )
  ) {
    confidence = "high";
  } else if (!page || page.extractedFrom.length === 0 || ran.length === 0) {
    confidence = "low";
  } else if (
    hasIdentity &&
    page.condition &&
    page.extractedFrom.includes("json-ld") &&
    storeVerified
  ) {
    confidence = reasons.some((r) => r.severity === "warn") ? "medium" : "high";
  } else {
    confidence = "medium";
  }
  // A recommendation is only as sure as the match behind it.
  if (
    decision === "buy_elsewhere" &&
    bestAlternative &&
    bestAlternative.match.strength === "probable" &&
    confidence === "high"
  ) {
    confidence = "medium";
  }

  return {
    decision,
    confidence,
    headline,
    reasons,
    product: {
      title: page?.title ?? null,
      brand: page?.brand ?? null,
      gtin: page?.gtin ?? null,
      mpn: page?.mpn ?? null,
      variant: page?.variant ?? null,
      condition: page?.condition ?? null,
      seller: page?.sellerName ?? null,
      pagePriceMinor: page?.priceMinor ?? null,
    },
    here,
    bestAlternative,
    alternatives: alternatives.slice(0, 10),
    sale,
    checks,
    notChecked,
    storeVerified,
    policyVersion: POLICY_VERSION,
  };
}
