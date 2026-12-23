import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  checkSale,
  itemKeyFor,
  JsonlPriceLog,
  type PriceObservation,
} from "./price-log";
import { UPC_A } from "./test-fixtures";

const NOW = new Date("2026-12-23T12:00:00Z");
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 86_400_000).toISOString();
const obs = (
  days: number,
  priceMinor: number,
  host = "bestbuy.com",
  condition: PriceObservation["condition"] = "new",
): PriceObservation => ({
  at: daysAgo(days),
  itemKey: "gtin:x",
  host,
  storeName: host,
  priceMinor,
  condition,
  origin: "page",
});

describe("itemKeyFor", () => {
  it("prefers the GTIN and otherwise uses host and path", () => {
    expect(itemKeyFor(UPC_A, "https://x.com/a")).toBe(`gtin:00${UPC_A}`);
    expect(
      itemKeyFor(null, "https://www.Shop.com/p/kettle/?utm_source=x"),
    ).toBe("page:shop.com/p/kettle");
    expect(
      itemKeyFor(null, "https://shop.com/products/t?variant=9&ref=1"),
    ).toBe("page:shop.com/products/t?variant=9");
  });
});

describe("checkSale", () => {
  const base = {
    claimedWasPriceMinor: null,
    condition: "new" as const,
    host: "bestbuy.com",
    now: NOW,
  };

  it("needs enough history over enough days", () => {
    const result = checkSale({
      ...base,
      history: [obs(1, 30_000), obs(2, 30_000), obs(3, 30_000)],
      priceMinor: 30_000,
    });
    expect(result.status).toBe("insufficient_history");
  });

  it("calls a price well above the median 'above usual'", () => {
    const history = [
      obs(60, 28_000),
      obs(40, 28_000),
      obs(20, 29_000),
      obs(5, 28_000),
    ];
    const result = checkSale({ ...base, history, priceMinor: 33_000 });
    expect(result).toMatchObject({
      status: "above_usual",
      medianMinor: 28_000,
      lowMinor: 28_000,
      observationCount: 4,
    });
  });

  it("calls a price at the low 'good price'", () => {
    const history = [obs(60, 32_000), obs(40, 30_000), obs(20, 31_000)];
    expect(checkSale({ ...base, history, priceMinor: 30_000 }).status).toBe(
      "good_price",
    );
  });

  it("ignores observations outside the window, in the future, or of another condition", () => {
    const history = [
      obs(200, 10_000),
      obs(-1, 10_000),
      obs(30, 10_000, "bestbuy.com", "refurbished"),
      obs(60, 30_000),
      obs(40, 30_000),
      obs(20, 30_000),
    ];
    expect(checkSale({ ...base, history, priceMinor: 30_000 }).lowMinor).toBe(
      30_000,
    );
  });

  it("tests a 'was' price against this store's own history only", () => {
    const history = [
      obs(60, 30_000),
      obs(40, 30_500),
      obs(20, 30_000),
      obs(30, 40_000, "other.com"),
    ];
    expect(
      checkSale({
        ...base,
        history,
        priceMinor: 25_000,
        claimedWasPriceMinor: 40_000,
      }).claimedWasPriceSeen,
    ).toBe(false);
    expect(
      checkSale({
        ...base,
        history,
        priceMinor: 25_000,
        claimedWasPriceMinor: 30_500,
      }).claimedWasPriceSeen,
    ).toBe(true);
    expect(
      checkSale({
        ...base,
        history: history.slice(0, 1),
        priceMinor: 25_000,
        claimedWasPriceMinor: 40_000,
      }).claimedWasPriceSeen,
    ).toBeNull();
  });
});

describe("JsonlPriceLog", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("appends, reads by key, skips bad lines and keeps the file private", async () => {
    dir = await mkdtemp(join(tmpdir(), "price-log-"));
    const path = join(dir, "nested", "price-log.jsonl");
    const log = new JsonlPriceLog(path);
    expect(await log.read("gtin:x")).toEqual([]);
    await log.append([obs(1, 100), { ...obs(1, 200), itemKey: "gtin:y" }]);
    await writeFile(
      path,
      `${await readFile(path, "utf8")}{torn\n{"priceMinor":-1}\n`,
    );
    await log.append([obs(0, 300)]);
    expect((await log.read("gtin:x")).map((row) => row.priceMinor)).toEqual([
      100, 300,
    ]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});
