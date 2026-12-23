import { describe, expect, it } from "vitest";

import { CardsConfigError } from "../cards/load";
import type { BestCardResult } from "../cards/rewards";
import { testConfig } from "../cards/test-config";
import { handleBestPaymentMethod, localToday } from "./best-payment-method";

const load = async () => testConfig();
const today = () => "2026-12-22";

const textOf = (result: Awaited<ReturnType<typeof handleBestPaymentMethod>>) =>
  result.content.map((part) => part.text);

describe("handleBestPaymentMethod", () => {
  it("returns a readable summary and the full result as JSON", async () => {
    const result = await handleBestPaymentMethod(
      { merchant: "https://www.cornercafe.test/menu", amountUsd: 40 },
      load,
      today,
    );

    expect(result.isError).toBeUndefined();
    const [summary, json] = textOf(result);
    expect(summary).toMatch(
      /^Use Dining 3x: about \$1\.80 back \(4\.5%\) on \$40\.00 at Corner Cafe\./,
    );
    const parsed = JSON.parse(json ?? "") as BestCardResult;
    expect(parsed.asOf).toBe("2026-12-22");
    expect(parsed.amountMinor).toBe(4_000);
    expect(parsed.best?.cardId).toBe("dining");
  });

  it("converts cap usage from dollars", async () => {
    const config = testConfig({
      cards: [
        {
          id: "capped",
          name: "Capped 5%",
          network: "visa",
          currency: "cash",
          baseRate: 1,
          rules: [
            {
              id: "g",
              label: "5% grocery",
              rate: 5,
              categories: ["GROCERY"],
              cap: { amountUsd: 100, period: "month" },
            },
          ],
        },
      ],
    });
    const result = await handleBestPaymentMethod(
      {
        merchant: "Fresh Market",
        amountUsd: 100,
        capUsageUsd: { "capped/g": 60 },
      },
      async () => config,
      today,
    );
    const parsed = JSON.parse(textOf(result)[1] ?? "") as BestCardResult;

    // $40 left at 5% and $60 at 1%.
    expect(parsed.best?.valueMinor).toBe(260);
  });

  it("rejects bad input without loading the config", async () => {
    let loaded = false;
    const result = await handleBestPaymentMethod(
      { merchant: "", amountUsd: -5, extra: true },
      async () => {
        loaded = true;
        return testConfig();
      },
      today,
    );

    expect(result.isError).toBe(true);
    expect(textOf(result)[0]).toContain("Invalid input");
    expect(loaded).toBe(false);
  });

  it("rejects amounts under a cent", async () => {
    const result = await handleBestPaymentMethod(
      { merchant: "x", amountUsd: 0.004 },
      load,
      today,
    );
    expect(result.isError).toBe(true);
  });

  it("gives the caller a safe summary of config errors and logs the details", async () => {
    const logged: string[] = [];
    const log = (message: string) => logged.push(message);

    const configError = await handleBestPaymentMethod(
      { merchant: "x", amountUsd: 5 },
      async () => {
        throw new CardsConfigError(
          "/home/me/cards.yaml has problems: bad rate",
          "/home/me/cards.yaml",
          "The card config has problems at: cards.0.baseRate.",
        );
      },
      today,
      log,
    );
    expect(configError.isError).toBe(true);
    expect(textOf(configError)).toEqual([
      "The card config has problems at: cards.0.baseRate.",
    ]);

    const other = await handleBestPaymentMethod(
      { merchant: "x", amountUsd: 5 },
      async () => {
        throw new Error("EACCES /home/someone/secret");
      },
      today,
      log,
    );
    expect(textOf(other)).toEqual(["Couldn't load the card config."]);
    expect(logged).toEqual([
      "/home/me/cards.yaml has problems: bad rate",
      "EACCES /home/someone/secret",
    ]);
  });

  it("mentions cards the store won't take and better options", async () => {
    const config = testConfig({
      offers: [
        {
          id: "o",
          cardId: "flat",
          merchant: "club",
          kind: "amount_back",
          label: "$20 back at Warehouse Club",
          amountUsd: 20,
          activated: false,
        },
      ],
    });
    const result = await handleBestPaymentMethod(
      { merchant: "club.test", amountUsd: 100, channel: "online" },
      async () => config,
      today,
    );
    const summary = textOf(result)[0] ?? "";

    expect(summary).toContain(
      'Before paying: Add the offer "$20 back at Warehouse Club" to Flat 2%. (+$20.00)',
    );
    expect(summary).toContain(
      "Not usable: Grocery 4x. Warehouse Club doesn't take amex.",
    );
  });
});

describe("summary caveats", () => {
  it("puts the top pick's caveats right under it", async () => {
    const config = testConfig({
      cards: [
        {
          id: "mc",
          name: "MC 3%",
          network: "mastercard",
          currency: "cash",
          baseRate: 3,
        },
      ],
    });
    const result = await handleBestPaymentMethod(
      { merchant: "club.test", amountUsd: 100 },
      async () => config,
      today,
    );
    const lines = (textOf(result)[0] ?? "").split("\n");

    expect(lines[0]).toMatch(/^Use MC 3%/);
    expect(lines[1]).toBe(
      "Caveat: Warehouse Club doesn't take mastercard in store; this only works online.",
    );
  });

  it("refuses too many cap usage entries", async () => {
    const capUsageUsd = Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => [`card/rule-${i}`, 1]),
    );
    const result = await handleBestPaymentMethod(
      { merchant: "x", amountUsd: 5, capUsageUsd },
      load,
      today,
    );
    expect(result.isError).toBe(true);
  });
});

describe("localToday", () => {
  it("formats as YYYY-MM-DD", () => {
    expect(localToday(new Date(2027, 0, 5, 12))).toBe("2027-01-05");
    expect(localToday(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
  });
});
