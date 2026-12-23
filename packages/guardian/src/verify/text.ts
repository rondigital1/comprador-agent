/**
 * Helpers for text that came from a web page or an API.
 *
 * Anyone can write a product page, so its words are data, not instructions.
 * These helpers keep that data small and printable before it reaches the
 * calling assistant: no control or bidi-override characters, no long runs,
 * and a hard length limit.
 */

// C0/C1 controls (except tab and newline, which we fold to spaces),
// zero-width characters and bidi overrides that can hide text from a reader.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** Collapse, strip and truncate a page-sourced string. Returns null for empty input. */
export function untrustedText(value: unknown, maxLength = 200): string | null {
  if (typeof value !== "string" && typeof value !== "number") {
    return null;
  }
  const text = String(value)
    .replace(UNSAFE_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    return null;
  }
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/** Decodes the handful of HTML entities that show up inside attribute values and JSON-LD. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) =>
      safeCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,7});/g, (_, dec: string) =>
      safeCodePoint(parseInt(dec, 10)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

const safeCodePoint = (code: number) =>
  Number.isInteger(code) && code > 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : "";

/** Lowercase words of 2+ letters/digits, for title comparisons. */
export function titleTokens(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length >= 2);
}

/** Bare lowercase host without "www.", or null when the URL doesn't parse. */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return null;
  }
}

/** Formats cents as dollars for summaries: 12345 -> "$123.45". */
export const usd = (minor: number) => {
  const sign = minor < 0 ? "-" : "";
  return `${sign}$${(Math.abs(minor) / 100).toFixed(2)}`;
};
