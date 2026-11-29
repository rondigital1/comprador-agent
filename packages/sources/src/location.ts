import type { ShopperLocation } from "./types";

const US_STATES: Record<string, string> = {
  alabama: "AL",
  alaska: "AK",
  arizona: "AZ",
  arkansas: "AR",
  california: "CA",
  colorado: "CO",
  connecticut: "CT",
  delaware: "DE",
  "district of columbia": "DC",
  florida: "FL",
  georgia: "GA",
  hawaii: "HI",
  idaho: "ID",
  illinois: "IL",
  indiana: "IN",
  iowa: "IA",
  kansas: "KS",
  kentucky: "KY",
  louisiana: "LA",
  maine: "ME",
  maryland: "MD",
  massachusetts: "MA",
  michigan: "MI",
  minnesota: "MN",
  mississippi: "MS",
  missouri: "MO",
  montana: "MT",
  nebraska: "NE",
  nevada: "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  ohio: "OH",
  oklahoma: "OK",
  oregon: "OR",
  pennsylvania: "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  tennessee: "TN",
  texas: "TX",
  utah: "UT",
  vermont: "VT",
  virginia: "VA",
  washington: "WA",
  "west virginia": "WV",
  wisconsin: "WI",
  wyoming: "WY",
  "puerto rico": "PR",
};
const US_CODES = new Set(Object.values(US_STATES));

const POSTAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 -]{1,8}[A-Za-z0-9]$/;

/** Builds a source-ready location from the shopper's stated facts. */
export function shopperLocation(input: {
  country: string;
  region: string | null;
  postalCode: string | null;
}): ShopperLocation {
  const country = /^[A-Z]{2}$/.test(input.country) ? input.country : "US";
  let regionCode: string | null = null;
  if (input.region) {
    const region = input.region.trim();
    if (country === "US") {
      const upper = region.toUpperCase();
      regionCode = US_CODES.has(upper)
        ? upper
        : (US_STATES[region.toLowerCase()] ?? null);
    } else if (/^[A-Za-z0-9]{1,3}$/.test(region)) {
      regionCode = region.toUpperCase();
    }
  }
  const postal = input.postalCode?.trim() ?? null;
  return {
    country,
    regionCode,
    postalCode:
      postal && POSTAL_PATTERN.test(postal) ? postal.toUpperCase() : null,
  };
}

/** Currency the shopper pays in, for sources that need one. */
export function currencyFor(country: string) {
  return (
    (
      {
        US: "USD",
        CA: "CAD",
        GB: "GBP",
        AU: "AUD",
        NZ: "NZD",
        IE: "EUR",
        DE: "EUR",
        FR: "EUR",
        ES: "EUR",
        IT: "EUR",
        NL: "EUR",
        AT: "EUR",
        BE: "EUR",
        JP: "JPY",
        MX: "MXN",
      } as Record<string, string>
    )[country] ?? "USD"
  );
}
