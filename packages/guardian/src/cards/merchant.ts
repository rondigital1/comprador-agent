import type { Merchant } from "./schema";

export type MerchantMatch = {
  merchant: Merchant;
  matchedBy: "domain" | "name";
};

const DOMAIN_LIKE = /^[^\s/]+\.[a-z]{2,}(?:[/:?#].*)?$/i;

/** Lowercase letters and digits only: "Trader Joe's" -> "traderjoes". */
export const normalizeMerchantName = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * Returns the bare host for anything that looks like a URL or domain
 * ("https://www.Costco.com/x", "costco.com"), or null for a plain name.
 */
export function hostFromMerchantInput(input: string): string | null {
  const value = input.trim();
  const looksLikeUrl = /^https?:\/\//i.test(value);
  if (!looksLikeUrl && !DOMAIN_LIKE.test(value)) {
    return null;
  }

  try {
    const url = new URL(looksLikeUrl ? value : `https://${value}`);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return null;
  }
}

const hostMatchesDomain = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

/**
 * Finds the merchant in the directory by domain (exact or subdomain) or by
 * exact normalized name. There is no fuzzy matching on purpose: a wrong match
 * would apply the wrong category with full confidence, while no match only
 * falls back to the base rate and says so.
 */
export function resolveMerchant(
  input: string,
  merchants: readonly Merchant[],
): MerchantMatch | null {
  const host = hostFromMerchantInput(input);
  if (host) {
    // Prefer the longest matching domain so "pay.example.com" beats "example.com".
    let best: { merchant: Merchant; length: number } | null = null;
    for (const merchant of merchants) {
      for (const domain of merchant.domains) {
        if (
          hostMatchesDomain(host, domain) &&
          (!best || domain.length > best.length)
        ) {
          best = { merchant, length: domain.length };
        }
      }
    }
    if (best) {
      return { merchant: best.merchant, matchedBy: "domain" };
    }
  }

  const name = normalizeMerchantName(input);
  if (!name) {
    return null;
  }
  for (const merchant of merchants) {
    if (
      merchant.id === input.trim().toLowerCase() ||
      merchant.names.some((alias) => normalizeMerchantName(alias) === name)
    ) {
      return { merchant, matchedBy: "name" };
    }
  }
  return null;
}
