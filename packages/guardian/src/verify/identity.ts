import { titleTokens } from "./text";
import type {
  Condition,
  MatchStrength,
  ProductFacts,
  StoreOffer,
} from "./types";

/**
 * Product identity: deciding whether two listings are the same item.
 *
 * The order of trust is GTIN (UPC/EAN, with a valid check digit), then brand
 * plus manufacturer part number, then title. Only GTIN and brand+MPN are
 * strong enough to say "the same thing is cheaper over there"; a title match
 * alone is how assistants end up quoting a refurbished or older model.
 */

/** Digits-only GTIN with a valid check digit, padded to 14 for comparison. Null if invalid. */
export function normalizeGtin(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") {
    return null;
  }
  const digits = String(value).replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) {
    return null;
  }
  const padded = digits.padStart(14, "0");
  if (/^0+$/.test(padded)) {
    return null;
  }
  return gtinCheckDigitValid(padded) ? padded : null;
}

/** GS1 mod-10 check: weights 3,1,3,1... from the right, excluding the check digit. */
export function gtinCheckDigitValid(gtin14: string): boolean {
  let sum = 0;
  for (let i = 0; i < 13; i += 1) {
    const digit = Number(gtin14[i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(gtin14[13]);
}

/** Uppercase letters and digits only, so "WH-1000XM5/B" and "wh1000xm5b" compare equal. */
export const normalizeMpn = (value: string | null | undefined) => {
  if (!value) {
    return null;
  }
  const mpn = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return mpn.length >= 3 ? mpn : null;
};

export const normalizeBrand = (value: string | null | undefined) =>
  value ? value.toLowerCase().replace(/[^a-z0-9]/g, "") || null : null;

/**
 * Condition phrasing in a listing title. Plain "used" isn't enough ("can be
 * used with iPhone"), so it only counts in listing forms like "(Used)",
 * "- Used" or "Used - Like New".
 */
export const CONDITION_IN_TITLE =
  /\b(renewed|refurbished|reconditioned|remanufactured|restored|pre-?owned|open[- ]box)\b|\(\s*used[^)]*\)|^\s*used\b(?!\s+(with|by|for|in|on)\b)|[-–|]\s*used\s*($|[-–:,)|]|\s+(like new|very good|good|acceptable|fair)\b)|\bused\s*[-–:]\s*(like new|very good|good|acceptable|fair)\b/i;

/** The condition a title announces, if it announces one. */
export function conditionInTitle(
  title: string | null | undefined,
): { condition: Condition; phrase: string } | null {
  const match = title ? CONDITION_IN_TITLE.exec(title) : null;
  if (!match) return null;
  return {
    condition: parseCondition(match[0]) ?? "used",
    phrase: match[0].trim(),
  };
}

/** Words that mark an accessory, part or multi-pack rather than the item itself. */
const ACCESSORY_WORDS = new Set([
  "case",
  "cover",
  "sleeve",
  "skin",
  "protector",
  "replacement",
  "pads",
  "earpads",
  "cushions",
  "compatible",
  "for",
  "bundle",
  "pack",
  "lot",
  "kit",
  "strap",
  "band",
  "stand",
  "mount",
  "holder",
  "cable",
  "adapter",
  "charger",
  "dock",
  "parts",
  "repair",
]);

const COLOUR_WORDS = new Set([
  "black",
  "white",
  "silver",
  "gray",
  "grey",
  "gold",
  "blue",
  "red",
  "green",
  "pink",
  "purple",
  "yellow",
  "orange",
  "beige",
  "brown",
  "midnight",
  "starlight",
  "graphite",
  "navy",
  "rose",
  "titanium",
]);

/** Maps schema.org or free-text condition to our four values. */
export function parseCondition(value: unknown): Condition | null {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.toLowerCase();
  if (/refurb|renewed|reconditioned/.test(text)) {
    return "refurbished";
  }
  if (/damaged/.test(text)) {
    return "damaged";
  }
  if (/used|pre-?owned|second[- ]?hand|open[- ]?box/.test(text)) {
    return "used";
  }
  if (/\bnew\b|newcondition/.test(text)) {
    return "new";
  }
  return null;
}

/**
 * Words in a title that look like model numbers: mixed letters and digits,
 * 4+ characters ("xm5", "a2894", "sm-s928u" -> "sms928u"). These are what
 * tell "Galaxy S24" from "Galaxy S23".
 */
export function modelTokens(title: string | null | undefined): string[] {
  return titleTokens(title).filter(
    (token) => token.length >= 3 && /\d/.test(token) && /[a-z]/.test(token),
  );
}

export type IdentityMatch = {
  strength: MatchStrength;
  reason: string;
};

/**
 * How sure we are that `offer` is the same item as the page.
 *
 * - exact: same valid GTIN.
 * - strong: same brand and same MPN (or MPN alone when the page has no brand).
 * - probable: the price source looked it up by GTIN or MPN, and the offer's
 *   title has every model-number word from the page's title and most of its
 *   other words.
 * - weak: anything else, including a conflicting GTIN or model number.
 */
export function matchOffer(
  page: ProductFacts,
  offer: StoreOffer,
): IdentityMatch {
  const pageGtin = normalizeGtin(page.gtin);
  const offerGtin = normalizeGtin(offer.gtin);
  if (pageGtin && offerGtin) {
    return pageGtin === offerGtin
      ? { strength: "exact", reason: "same UPC/EAN" }
      : { strength: "weak", reason: "different UPC/EAN" };
  }

  const pageMpn = normalizeMpn(page.mpn);
  const offerMpn = normalizeMpn(offer.mpn);
  if (pageMpn && offerMpn) {
    // StoreOffer carries no brand field, so a brand conflict shows up only
    // as a missing brand word in the offer's title.
    const pageBrand = normalizeBrand(page.brand);
    const brandConflict =
      pageBrand !== null &&
      offer.title !== null &&
      !normalizeBrand(offer.title)?.includes(pageBrand);
    if (pageMpn === offerMpn && brandConflict) {
      return {
        strength: "probable",
        reason: "same model number, brand not confirmed",
      };
    }
    return pageMpn === offerMpn
      ? { strength: "strong", reason: "same model number" }
      : { strength: "weak", reason: "different model number" };
  }

  const pageModels = modelTokens(page.title);
  const offerTokens = new Set(titleTokens(offer.title));
  const missingModel = pageModels.filter((token) => !offerTokens.has(token));
  const offerModels = modelTokens(offer.title);
  const extraModel = offerModels.filter((token) => !pageModels.includes(token));
  const pageTokens = titleTokens(page.title);
  const overlap =
    pageTokens.length === 0
      ? 0
      : pageTokens.filter((token) => offerTokens.has(token)).length /
        pageTokens.length;

  const pageWords = new Set([...pageTokens, ...titleTokens(page.variant)]);
  const offerWords = titleTokens(offer.title);
  const accessory = offerWords.find(
    (word) => ACCESSORY_WORDS.has(word) && !pageWords.has(word),
  );
  if (accessory) {
    return {
      strength: "weak",
      reason: `title says "${accessory}", like an accessory or bundle`,
    };
  }
  if (conditionInTitle(offer.title) && !conditionInTitle(page.title)) {
    return { strength: "weak", reason: "title says it isn't new" };
  }
  const pageColours = [...pageWords].filter((word) => COLOUR_WORDS.has(word));
  const otherColour = offerWords.find(
    (word) => COLOUR_WORDS.has(word) && !pageWords.has(word),
  );
  if (pageColours.length > 0 && otherColour) {
    return {
      strength: "weak",
      reason: `title names another colour (${otherColour})`,
    };
  }

  if (
    (offer.matchedBy === "gtin" || offer.matchedBy === "mpn") &&
    pageModels.length > 0 &&
    missingModel.length === 0 &&
    extraModel.length === 0 &&
    overlap >= 0.6
  ) {
    return {
      strength: "probable",
      reason: `found by ${offer.matchedBy === "gtin" ? "UPC" : "model number"}, title agrees`,
    };
  }
  if (missingModel.length > 0 || extraModel.length > 0) {
    return { strength: "weak", reason: "title names a different model" };
  }
  return { strength: "weak", reason: "only the title is similar" };
}

/** Whether a match is good enough to recommend buying there instead. */
export const isComparable = (strength: MatchStrength) =>
  strength === "exact" || strength === "strong" || strength === "probable";
