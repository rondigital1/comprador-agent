import { titleTokens } from "./text";
import type { SourceListing } from "./types";

/** GTIN-8/12/13/14 normalized to 14 digits, with check-digit validation. */
export function normalizeGtin(value: string | null | undefined) {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return null;
  const padded = digits.padStart(14, "0");
  const body = padded.slice(0, 13);
  const sum = [...body].reduce(
    (total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1),
    0,
  );
  return (10 - (sum % 10)) % 10 === Number(padded[13]) ? padded : null;
}

/**
 * Model-number-like tokens ("CABT-9121", "105577-009", "WH1000XM5"): mixed
 * letters and digits, or long digit runs with a separator.
 */
export function modelTokens(title: string) {
  const tokens =
    title.toUpperCase().match(/\b[A-Z0-9]+(?:[-/][A-Z0-9]+)*\b/g) ?? [];
  return tokens.filter((token) => {
    const letters = /[A-Z]/.test(token);
    const digits = (token.match(/\d/g) ?? []).length;
    return token.length >= 5 && digits >= 3 && (letters || /[-/]/.test(token));
  });
}

/** A coarse title key: the first meaningful tokens, order kept. */
export function titleKey(title: string) {
  // Variant details in brackets ("(Forest)", "[Queen]") don't change the product.
  const base = title.replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  const tokens = titleTokens(base).slice(0, 7);
  return tokens.length >= 3 ? tokens.join(" ") : null;
}

/** Identity keys for a listing; listings sharing any key are one product. */
export function identityKeys(listing: SourceListing): string[] {
  const keys: string[] = [];
  const gtin = normalizeGtin(listing.identifiers.gtin);
  if (gtin) keys.push(`gtin:${gtin}`);
  if (listing.identifiers.productGroup) {
    keys.push(`group:${listing.source}:${listing.identifiers.productGroup}`);
  }
  for (const token of modelTokens(
    `${listing.title} ${listing.identifiers.mpn ?? ""}`,
  )) {
    keys.push(`model:${token.replace(/[-/]/g, "")}`);
  }
  const key = titleKey(listing.title);
  if (key) keys.push(`title:${key}`);
  return keys;
}

/**
 * Groups listings for the same product across sellers and sources using
 * union-find over identity keys. Returns groups of listing indexes.
 */
export function groupSameProduct(listings: ReadonlyArray<SourceListing>) {
  const parent = listings.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const owner = new Map<string, number>();
  listings.forEach((listing, index) => {
    for (const key of identityKeys(listing)) {
      const seen = owner.get(key);
      if (seen === undefined) owner.set(key, index);
      else parent[find(index)] = find(seen);
    }
  });
  const groups = new Map<number, number[]>();
  listings.forEach((_, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), index]);
  });
  return [...groups.values()];
}

export const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
};
