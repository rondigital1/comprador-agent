import { appendFile, chmod, mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { normalizeGtin } from "./identity";
import type { Condition } from "./types";

/**
 * Your own price log, and the "is this sale real?" test on top of it.
 *
 * Every check appends what it saw (the page's price and each comparable
 * offer) to a local JSONL file. Over weeks that becomes a price history for
 * the things you actually look at, with no paid API. Keepa or another
 * history service can sit behind the same PriceHistory interface later.
 */

export const DATA_DIR_ENV = "COMPRADOR_DATA_DIR";

export const resolveDataDir = (env: NodeJS.ProcessEnv = process.env) =>
  env[DATA_DIR_ENV] || join(homedir(), ".comprador");

export type PriceObservation = {
  at: string;
  /** "gtin:<14 digits>" when the item has a GTIN, else "page:<host><path>". */
  itemKey: string;
  host: string | null;
  storeName: string;
  priceMinor: number;
  condition: Condition | null;
  origin: "page" | "offer";
};

export interface PriceHistory {
  read(itemKey: string): Promise<PriceObservation[]>;
  append(observations: PriceObservation[]): Promise<void>;
}

/** The key that ties observations of one item together across checks. */
export function itemKeyFor(gtin: string | null, pageUrl: string): string {
  const normalized = normalizeGtin(gtin);
  if (normalized) {
    return `gtin:${normalized}`;
  }
  try {
    const url = new URL(pageUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    // Keep a variant query parameter (Shopify), drop tracking parameters.
    const variant = url.searchParams.get("variant");
    return `page:${host}${url.pathname.replace(/\/+$/, "")}${variant ? `?variant=${variant}` : ""}`;
  } catch {
    return `page:${pageUrl.slice(0, 200)}`;
  }
}

const MAX_LOG_BYTES = 50 * 1024 * 1024;

const isObservation = (value: unknown): value is PriceObservation => {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.at === "string" &&
    typeof row.itemKey === "string" &&
    typeof row.priceMinor === "number" &&
    Number.isInteger(row.priceMinor) &&
    row.priceMinor > 0 &&
    typeof row.storeName === "string"
  );
};

/** Append-only JSONL file, private to this user (mode 600). */
export class JsonlPriceLog implements PriceHistory {
  constructor(
    readonly path: string = join(resolveDataDir(), "price-log.jsonl"),
  ) {}

  async read(itemKey: string): Promise<PriceObservation[]> {
    let text: string;
    try {
      const info = await stat(this.path);
      if (info.size > MAX_LOG_BYTES) {
        // A log this big needs a real index; say so rather than read it as empty.
        throw new Error(
          `${this.path} is over ${MAX_LOG_BYTES} bytes; rotate it to keep the real-sale test working.`,
        );
      }
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const rows: PriceObservation[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row: unknown = JSON.parse(line);
        if (isObservation(row) && row.itemKey === itemKey) rows.push(row);
      } catch {
        // A torn or hand-edited line; skip it rather than lose the rest.
      }
    }
    return rows;
  }

  async append(observations: PriceObservation[]): Promise<void> {
    if (observations.length === 0) return;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const text =
      observations.map((row) => JSON.stringify(row)).join("\n") + "\n";
    await appendFile(this.path, text, { encoding: "utf8", mode: 0o600 });
    // mode applies only on create; tighten a file that already existed.
    await chmod(this.path, 0o600);
  }
}

export class InMemoryPriceHistory implements PriceHistory {
  readonly rows: PriceObservation[] = [];
  constructor(seed: PriceObservation[] = []) {
    this.rows.push(...seed);
  }
  async read(itemKey: string) {
    return this.rows.filter((row) => row.itemKey === itemKey);
  }
  async append(observations: PriceObservation[]) {
    this.rows.push(...observations);
  }
}

export type SaleCheck = {
  status: "insufficient_history" | "good_price" | "typical" | "above_usual";
  /** Whether the page's "was" price shows up in your log for this store. Null when untestable. */
  claimedWasPriceSeen: boolean | null;
  observationCount: number;
  spanDays: number;
  medianMinor: number | null;
  lowMinor: number | null;
  highMinor: number | null;
  windowDays: number;
};

export type SaleCheckRules = {
  windowDays: number;
  minObservations: number;
  minSpanDays: number;
  /** "above usual" when the price is this much over the median (0.1 = 10%). */
  aboveMedianPct: number;
  /** "good price" when within this much of the window's low. */
  nearLowPct: number;
};

export const DEFAULT_SALE_RULES: SaleCheckRules = {
  windowDays: 90,
  minObservations: 3,
  minSpanDays: 14,
  aboveMedianPct: 0.1,
  nearLowPct: 0.02,
};

const DAY_MS = 86_400_000;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

/**
 * The real-sale test. Uses only past observations in the window, of the same
 * condition. Price levels use every store; the "was price" test uses only
 * this store's own history, because that is what a "was" price claims.
 */
export function checkSale(input: {
  history: PriceObservation[];
  priceMinor: number;
  claimedWasPriceMinor: number | null;
  condition: Condition | null;
  host: string;
  now: Date;
  rules?: SaleCheckRules;
}): SaleCheck {
  const rules = input.rules ?? DEFAULT_SALE_RULES;
  const since = input.now.getTime() - rules.windowDays * DAY_MS;
  const rows = input.history.filter((row) => {
    const at = Date.parse(row.at);
    return (
      Number.isFinite(at) &&
      at >= since &&
      at < input.now.getTime() &&
      (input.condition === null ||
        row.condition === null ||
        row.condition === input.condition)
    );
  });
  const times = rows.map((row) => Date.parse(row.at));
  const spanDays = times.length
    ? Math.floor((Math.max(...times) - Math.min(...times)) / DAY_MS)
    : 0;
  const enough =
    rows.length >= rules.minObservations && spanDays >= rules.minSpanDays;

  const prices = rows.map((row) => row.priceMinor);
  const medianMinor = prices.length ? median(prices) : null;
  const lowMinor = prices.length ? Math.min(...prices) : null;
  const highMinor = prices.length ? Math.max(...prices) : null;

  let claimedWasPriceSeen: boolean | null = null;
  if (input.claimedWasPriceMinor !== null) {
    const ownStore = rows.filter((row) => row.host === input.host);
    const ownTimes = ownStore.map((row) => Date.parse(row.at));
    const ownSpan = ownTimes.length
      ? Math.floor((Math.max(...ownTimes) - Math.min(...ownTimes)) / DAY_MS)
      : 0;
    if (
      ownStore.length >= rules.minObservations &&
      ownSpan >= rules.minSpanDays
    ) {
      // Within 2%: stores round and run small promos around the list price.
      claimedWasPriceSeen = ownStore.some(
        (row) => row.priceMinor >= input.claimedWasPriceMinor! * 0.98,
      );
    }
  }

  let status: SaleCheck["status"] = "insufficient_history";
  if (enough && medianMinor !== null && lowMinor !== null) {
    if (input.priceMinor > medianMinor * (1 + rules.aboveMedianPct)) {
      status = "above_usual";
    } else if (input.priceMinor <= lowMinor * (1 + rules.nearLowPct)) {
      status = "good_price";
    } else {
      status = "typical";
    }
  }

  return {
    status,
    claimedWasPriceSeen,
    observationCount: rows.length,
    spanDays,
    medianMinor,
    lowMinor,
    highMinor,
    windowDays: rules.windowDays,
  };
}
