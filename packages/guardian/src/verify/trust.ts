import { isIP } from "node:net";

import type { FetchJson } from "./sources";
import { normalizeMerchantName } from "../cards/merchant";

/**
 * Store trust signals. All deterministic; the only network call is an RDAP
 * lookup (the public registry protocol that replaced WHOIS, no key needed)
 * for the domain's registration date, and only for stores we don't know.
 */

export type KnownStore = {
  name: string;
  domains: string[];
  /** Third-party sellers list on this site, so "sold by" matters. */
  marketplace?: boolean;
  /** The same company's sites for other countries. Only these count as "abroad", never a guess from the name. */
  countryDomains?: string[];
};

/**
 * Large US retailers. Not an endorsement, just "this domain is the real
 * store", so a look-alike of one stands out. Your cards.yaml merchant
 * directory is merged in at run time.
 */
export const KNOWN_STORES: KnownStore[] = [
  {
    name: "Amazon",
    domains: ["amazon.com"],
    marketplace: true,
    countryDomains: [
      "amazon.ca",
      "amazon.com.mx",
      "amazon.co.uk",
      "amazon.de",
      "amazon.fr",
      "amazon.it",
      "amazon.es",
      "amazon.nl",
      "amazon.com.be",
      "amazon.se",
      "amazon.pl",
      "amazon.com.tr",
      "amazon.co.jp",
      "amazon.com.au",
      "amazon.com.br",
      "amazon.in",
      "amazon.sg",
      "amazon.ae",
      "amazon.sa",
      "amazon.eg",
    ],
  },
  {
    name: "Walmart",
    domains: ["walmart.com"],
    marketplace: true,
    countryDomains: ["walmart.ca", "walmart.com.mx"],
  },
  { name: "Target", domains: ["target.com"], marketplace: true },
  {
    name: "Best Buy",
    domains: ["bestbuy.com"],
    marketplace: true,
    countryDomains: ["bestbuy.ca"],
  },
  {
    name: "eBay",
    domains: ["ebay.com"],
    marketplace: true,
    countryDomains: [
      "ebay.ca",
      "ebay.co.uk",
      "ebay.de",
      "ebay.fr",
      "ebay.it",
      "ebay.es",
      "ebay.com.au",
    ],
  },
  { name: "Etsy", domains: ["etsy.com"], marketplace: true },
  { name: "Newegg", domains: ["newegg.com"], marketplace: true },
  {
    name: "Costco",
    domains: ["costco.com"],
    countryDomains: [
      "costco.ca",
      "costco.co.uk",
      "costco.com.mx",
      "costco.com.au",
      "costco.co.jp",
    ],
  },
  { name: "Sam's Club", domains: ["samsclub.com"] },
  { name: "BJ's", domains: ["bjs.com"] },
  { name: "The Home Depot", domains: ["homedepot.com"], marketplace: true },
  { name: "Lowe's", domains: ["lowes.com"] },
  { name: "Apple", domains: ["apple.com"] },
  { name: "B&H Photo", domains: ["bhphotovideo.com"] },
  { name: "Adorama", domains: ["adorama.com"] },
  { name: "Micro Center", domains: ["microcenter.com"] },
  { name: "Crutchfield", domains: ["crutchfield.com"] },
  { name: "Dell", domains: ["dell.com"] },
  { name: "Lenovo", domains: ["lenovo.com"] },
  { name: "HP", domains: ["hp.com"] },
  { name: "Samsung", domains: ["samsung.com"] },
  { name: "Macy's", domains: ["macys.com"], marketplace: true },
  { name: "Nordstrom", domains: ["nordstrom.com"] },
  { name: "Kohl's", domains: ["kohls.com"] },
  { name: "Wayfair", domains: ["wayfair.com"] },
  { name: "IKEA", domains: ["ikea.com"] },
  { name: "Williams Sonoma", domains: ["williams-sonoma.com"] },
  { name: "Crate & Barrel", domains: ["crateandbarrel.com"] },
  { name: "Chewy", domains: ["chewy.com"] },
  { name: "REI", domains: ["rei.com"] },
  { name: "Dick's Sporting Goods", domains: ["dickssportinggoods.com"] },
  { name: "Staples", domains: ["staples.com"] },
  { name: "Office Depot", domains: ["officedepot.com"] },
  { name: "Nike", domains: ["nike.com"] },
  { name: "Adidas", domains: ["adidas.com"] },
  { name: "Sephora", domains: ["sephora.com"] },
  { name: "Ulta", domains: ["ulta.com"] },
  { name: "CVS", domains: ["cvs.com"] },
  { name: "Walgreens", domains: ["walgreens.com"] },
  { name: "Zappos", domains: ["zappos.com"] },
  { name: "Uniqlo", domains: ["uniqlo.com"] },
];

const MULTI_PART_SUFFIXES = new Set([
  "co.uk",
  "com.au",
  "co.jp",
  "com.br",
  "co.nz",
  "com.mx",
  "co.in",
  "com.sg",
  "co.za",
]);

/**
 * Hosting platforms where anyone can open a store on a subdomain. The
 * platform's own domain is decades old, so its registration date says
 * nothing about the shop; for these the shop is the subdomain.
 */
export const PLATFORM_SUFFIXES = [
  "myshopify.com",
  "square.site",
  "wixsite.com",
  "mybigcartel.com",
  "bigcartel.com",
  "weebly.com",
  "squarespace.com",
  "godaddysites.com",
  "webflow.io",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "github.io",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "blogspot.com",
  "wordpress.com",
  "carrd.co",
  "storenvy.com",
  "ecwid.com",
  "company.site",
  "mystrikingly.com",
  "mybigcommerce.com",
  "jimdosite.com",
  "sellfy.store",
  "onrender.com",
  "azurewebsites.net",
  "amplifyapp.com",
  "framer.website",
  "glitch.me",
  "surge.sh",
  "business.site",
  "tilda.ws",
  "myshopline.com",
  "shopbase.com",
];

/** The platform a host is a store subdomain of, or null. */
export function platformOf(host: string): string | null {
  const lower = host.toLowerCase().replace(/\.$/, "");
  return (
    PLATFORM_SUFFIXES.find((suffix) => lower.endsWith(`.${suffix}`)) ?? null
  );
}

/** "shop.bestbuy.com" -> "bestbuy.com", "x.amazon.co.uk" -> "amazon.co.uk". Approximate, no PSL. */
export function registrableDomain(host: string): string {
  const lower = host.toLowerCase().replace(/\.$/, "");
  if (isIP(lower.replace(/^\[|\]$/g, ""))) return lower;
  const platform = platformOf(lower);
  if (platform) {
    // "shop.cheap-deals.myshopify.com" -> "cheap-deals.myshopify.com"
    const rest = lower.slice(0, -platform.length - 1).split(".");
    return `${rest.at(-1)}.${platform}`;
  }
  const labels = lower.split(".");
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  return MULTI_PART_SUFFIXES.has(lastTwo)
    ? labels.slice(-3).join(".")
    : lastTwo;
}

export function findKnownStore(
  host: string | null,
  storeName: string | null,
  stores: readonly KnownStore[],
): KnownStore | null {
  if (host) {
    const domain = registrableDomain(host);
    const byDomain = stores.find((store) =>
      store.domains.some(
        (d) => domain === d || host === d || host.endsWith(`.${d}`),
      ),
    );
    if (byDomain) return byDomain;
    // A host was given and it isn't a known domain: don't fall back to the
    // name, or "Best Buy" on bestbuy-deals.shop would pass.
    return null;
  }
  if (storeName) {
    const name = normalizeMerchantName(storeName);
    return (
      stores.find((store) => normalizeMerchantName(store.name) === name) ?? null
    );
  }
  return null;
}

function editDistance(a: string, b: string): number {
  const rows = Array.from(
    { length: a.length + 1 },
    (_, i) => [i, ...Array(b.length).fill(0)] as number[],
  );
  for (let j = 1; j <= b.length; j += 1) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i]![j] = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i]![j] = Math.min(rows[i]![j]!, rows[i - 2]![j - 2]! + 1);
      }
    }
  }
  return rows[a.length]![b.length]!;
}

/** Common character swaps in look-alike domains: 0->o, 1->l, rn->m, vv->w. */
const unconfuse = (label: string) =>
  label
    .replace(/0/g, "o")
    .replace(/[1|]/g, "l")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
    .replace(/-/g, "");

/**
 * The known store this host imitates, if any: a near-miss spelling
 * ("bestbuuy.com"), character swaps ("amaz0n.com"), punycode look-alikes, or
 * a known brand name inside another domain ("bestbuy-outlet.shop").
 */
export function lookAlikeOf(
  host: string,
  stores: readonly KnownStore[],
): KnownStore | null {
  const domain = registrableDomain(host);
  if (stores.some((store) => store.domains.includes(domain))) return null;
  if (sameBrandOtherCountry(host, stores)) return null;
  const label = domain.split(".")[0] ?? "";
  // Whole words only, so "applebees.com" isn't taken for Apple but
  // "apple-deals.com" and "bestbuy.outlet-shop.com" are.
  const hostWords = new Set(host.split(/[.-]/));
  for (const store of stores) {
    for (const known of store.domains) {
      const knownLabel = known.split(".")[0] ?? "";
      if (knownLabel.length < 4) continue;
      if (unconfuse(label) === unconfuse(knownLabel)) return store;
      if (
        knownLabel.length >= 6 &&
        editDistance(label, knownLabel) <= (knownLabel.length >= 9 ? 2 : 1)
      )
        return store;
      if (knownLabel.length >= 4 && hostWords.has(knownLabel)) return store;
    }
  }
  if (host.split(".").some((part) => part.startsWith("xn--"))) {
    // Internationalized domain that isn't a known store: flag it without naming one.
    return {
      name: "a known brand (non-Latin look-alike characters)",
      domains: [],
    };
  }
  return null;
}

/**
 * The known store whose listed country site this is ("amazon.co.uk",
 * "bestbuy.ca"): the real store abroad, worth a warning about currency and
 * shipping, not a block. Only listed domains count; "bestbuy.us" registered
 * last week stays a look-alike.
 */
export function sameBrandOtherCountry(
  host: string,
  stores: readonly KnownStore[],
): KnownStore | null {
  const domain = registrableDomain(host);
  return stores.find((store) => store.countryDomains?.includes(domain)) ?? null;
}

/** Payment methods that leave a buyer with no chargeback. */
const RISKY_PAYMENT =
  /banktransferinadvance|checkinadvance|^cash$|crypto|bitcoin|wire|giftcard|gift card|zelle|cashapp|western ?union|moneygram/;

/** True when the page lists payment methods and every one of them is unprotected. */
export function onlyRiskyPayment(methods: readonly string[]): boolean {
  return (
    methods.length > 0 && methods.every((method) => RISKY_PAYMENT.test(method))
  );
}

export type DomainAge = {
  registeredAt: string | null;
  status: "ok" | "not_found" | "error";
  observedAt: string;
};

export interface DomainAgeLookup {
  lookup(domain: string, fetchJson: FetchJson): Promise<DomainAge>;
}

/** Registration date from RDAP via the rdap.org bootstrap redirector. */
export class RdapDomainAge implements DomainAgeLookup {
  async lookup(domain: string, fetchJson: FetchJson): Promise<DomainAge> {
    const observedAt = new Date().toISOString();
    if (!/^[a-z0-9.-]{3,253}$/.test(domain)) {
      return { registeredAt: null, status: "error", observedAt };
    }
    try {
      const response = await fetchJson(`https://rdap.org/domain/${domain}`);
      return {
        ...parseRdapRegistration(JSON.parse(response.body)),
        observedAt: response.fetchedAt,
      };
    } catch {
      return { registeredAt: null, status: "error", observedAt };
    }
  }
}

export function parseRdapRegistration(
  payload: unknown,
): Pick<DomainAge, "registeredAt" | "status"> {
  const events = Array.isArray((payload as { events?: unknown })?.events)
    ? ((payload as { events: unknown[] }).events as Record<string, unknown>[])
    : [];
  const registration = events.find(
    (event) => event?.eventAction === "registration",
  );
  const date =
    typeof registration?.eventDate === "string" ? registration.eventDate : null;
  if (date && Number.isFinite(Date.parse(date))) {
    return { registeredAt: new Date(date).toISOString(), status: "ok" };
  }
  return { registeredAt: null, status: "not_found" };
}
