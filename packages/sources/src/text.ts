const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Strips tags (search highlights, HTML descriptions) and decodes entities. */
export function plainText(value: unknown, maxLength = 2_000): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, code: string) => {
      const named = ENTITIES[code.toLowerCase()];
      if (named) return named;
      const num = /^#x/i.test(code)
        ? Number.parseInt(code.slice(2), 16)
        : code.startsWith("#")
          ? Number.parseInt(code.slice(1), 10)
          : Number.NaN;
      return Number.isInteger(num) && num > 0 && num <= 0x10ffff
        ? String.fromCodePoint(num)
        : match;
    })
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, maxLength) : null;
}

/** Only absolute https URLs survive. */
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** "www.Example.com" -> "example.com"; null for invalid input. */
export function registrableHost(value: string | null | undefined) {
  if (!value) return null;
  try {
    const host = (
      value.includes("://") ? new URL(value) : new URL(`https://${value}`)
    ).hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/\.$/, "");
    return host || null;
  } catch {
    return null;
  }
}

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "HUF", "TWD"]);

/** Decimal price ("1,299.00", 1299, "1299") to integer minor units. */
export function decimalToMinor(
  value: unknown,
  currency: string,
): number | null {
  const raw =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.replace(/[,\s]/g, ""))
        : Number.NaN;
  if (!Number.isFinite(raw) || raw < 0 || raw > 10_000_000) return null;
  return Math.round(raw * (ZERO_DECIMAL.has(currency) ? 1 : 100));
}

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "for",
  "with",
  "in",
  "of",
  "by",
  "to",
  "new",
  "free",
  "shipping",
  "sale",
]);

/** Lowercase alphanumeric tokens without filler words. */
export function titleTokens(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOPWORDS.has(token));
}
