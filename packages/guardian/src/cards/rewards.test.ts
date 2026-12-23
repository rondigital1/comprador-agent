import { describe, expect, it } from "vitest";

import { type BestCardRequest, bestCardForPurchase } from "./rewards";
import type { CardsConfigInput } from "./schema";
import { testConfig } from "./test-config";

const request = (
  overrides: Partial<BestCardRequest> = {},
): BestCardRequest => ({
  merchant: "Corner Cafe",
  amountMinor: 10_000,
  asOf: "2026-12-22",
  ...overrides,
});

const rotatingCard = (
  rule: Partial<
    NonNullable<CardsConfigInput["cards"][number]["rules"]>[number]
  > = {},
): CardsConfigInput["cards"][number] => ({
  id: "rotating",
  name: "Rotating 5%",
  network: "discover",
  currency: "cash",
  baseRate: 1,
  rules: [
    {
      id: "q4",
      label: "5% groceries",
      rate: 5,
      categories: ["GROCERY"],
      cap: { amountUsd: 1500, period: "quarter" },
      ...rule,
    },
  ],
});

describe("bestCardForPurchase", () => {
  it("picks the card whose category bonus is worth the most", () => {
    const result = bestCardForPurchase(testConfig(), request());

    expect(result.merchant).toEqual({
      input: "Corner Cafe",
      id: "cafe",
      name: "Corner Cafe",
      matchedBy: "name",
    });
    expect(result.category).toBe("DINING");
    expect(result.categorySource).toBe("merchant_directory");
    // 3 points/$ at 1.5c = 4.5% beats a flat 2%.
    expect(result.best?.cardId).toBe("dining");
    expect(result.best?.valueMinor).toBe(450);
    expect(result.best?.effectiveReturnPct).toBe(4.5);
    expect(result.ranked.map((card) => card.cardId)).toEqual([
      "dining",
      "flat",
      "grocer",
    ]);
  });

  it("falls back to base rates for an unknown store and says so", () => {
    const result = bestCardForPurchase(
      testConfig(),
      request({ merchant: "Mystery Shop" }),
    );

    expect(result.merchant.id).toBeNull();
    expect(result.categorySource).toBe("unknown");
    expect(result.best?.cardId).toBe("flat");
    expect(result.notes.join(" ")).toContain("isn't in the merchant directory");
  });

  it("uses the caller's category and warns when it disagrees with the directory", () => {
    const unknown = bestCardForPurchase(
      testConfig(),
      request({ merchant: "Mystery Shop", category: "GROCERY" }),
    );
    expect(unknown.categorySource).toBe("caller");
    expect(unknown.best?.cardId).toBe("grocer");

    const disagree = bestCardForPurchase(
      testConfig(),
      request({ category: "GROCERY" }),
    );
    expect(disagree.best?.cardId).toBe("grocer");
    expect(disagree.notes.join(" ")).toContain(
      "usually code Corner Cafe as DINING",
    );
  });

  it("skips a bonus at merchants the issuer excludes", () => {
    const result = bestCardForPurchase(
      testConfig(),
      request({ merchant: "superstore.test" }),
    );

    const grocer = result.ranked.find((card) => card.cardId === "grocer");
    expect(grocer?.earn).toEqual([
      {
        ruleId: null,
        label: "Base rate",
        amountMinor: 10_000,
        rate: 1,
        points: 100,
      },
    ]);
    expect(result.best?.cardId).toBe("flat");
  });

  it("splits a purchase across a spending cap", () => {
    const config = testConfig({ cards: [rotatingCard()] });
    const result = bestCardForPurchase(
      config,
      request({
        merchant: "Fresh Market",
        amountMinor: 30_000,
        capUsageMinor: { "rotating/q4": 130_000 },
      }),
    );

    // $200 of cap left at 5%, the other $100 at the 1% base rate.
    expect(result.best?.earn).toEqual([
      {
        ruleId: "q4",
        label: "5% groceries",
        amountMinor: 20_000,
        rate: 5,
        points: 1_000,
      },
      {
        ruleId: null,
        label: "5% groceries (over the quarterly cap)",
        amountMinor: 10_000,
        rate: 1,
        points: 100,
      },
    ]);
    expect(result.best?.valueMinor).toBe(1_100);
    expect(result.best?.notes).toEqual([]);
  });

  it("says when it assumed nothing was spent toward a cap", () => {
    const config = testConfig({ cards: [rotatingCard()] });
    const result = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market" }),
    );

    expect(result.best?.valueMinor).toBe(500);
    expect(result.best?.notes.join(" ")).toContain("Assumed nothing spent yet");
  });

  it("uses rateAfterCap once the cap is used up", () => {
    const config = testConfig({
      cards: [
        rotatingCard({
          cap: { amountUsd: 100, period: "month", rateAfterCap: 2 },
        }),
      ],
    });
    const result = bestCardForPurchase(
      config,
      request({
        merchant: "Fresh Market",
        capUsageMinor: { "rotating/q4": 10_000 },
      }),
    );

    expect(result.best?.earn).toHaveLength(1);
    expect(result.best?.earn[0]).toMatchObject({
      ruleId: null,
      rate: 2,
      amountMinor: 10_000,
    });
  });

  it("doesn't count a bonus you haven't activated, but suggests activating it", () => {
    const config = testConfig({
      cards: [
        {
          id: "flat",
          name: "Flat 2%",
          network: "visa",
          currency: "cash",
          baseRate: 2,
        },
        rotatingCard({ requiresActivation: true, activated: false }),
      ],
    });
    const result = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market" }),
    );

    expect(result.best?.cardId).toBe("flat");
    expect(result.opportunities).toEqual([
      {
        cardId: "rotating",
        cardName: "Rotating 5%",
        action: 'Activate "5% groceries" on Rotating 5%.',
        // 5% instead of the 1% base on $100.
        extraValueMinor: 400,
        note: 'Assumed nothing spent yet toward the quarterly cap on "5% groceries".',
      },
    ]);
  });

  it("only suggests an activation that would beat the top pick", () => {
    const config = testConfig({
      cards: [
        {
          id: "flat",
          name: "Flat 6%",
          network: "visa",
          currency: "cash",
          baseRate: 6,
        },
        rotatingCard({ requiresActivation: true, activated: false }),
      ],
    });
    const result = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market" }),
    );

    expect(result.opportunities).toEqual([]);
  });

  it("adds up a card's steps when judging whether they're worth it", () => {
    const config = testConfig({
      cards: [
        {
          id: "flat",
          name: "Flat 5.5%",
          network: "visa",
          currency: "cash",
          baseRate: 5.5,
        },
        rotatingCard({ requiresActivation: true, activated: false }),
      ],
      offers: [
        {
          id: "o",
          cardId: "rotating",
          merchant: "market",
          kind: "amount_back",
          label: "$1.50 back",
          amountUsd: 1.5,
          activated: false,
        },
      ],
    });
    const result = bestCardForPurchase(
      config,
      request({
        merchant: "Fresh Market",
        capUsageMinor: { "rotating/q4": 0 },
      }),
    );

    // Flat earns $5.50. Rotating earns $1, +$4 if activated and +$1.50 for
    // the offer: neither step alone beats $5.50, but together they reach $6.50.
    expect(result.best?.cardId).toBe("flat");
    expect(result.opportunities.map((step) => step.extraValueMinor)).toEqual([
      400, 150,
    ]);
  });

  it("only counts the best inactive bonus once", () => {
    const config = testConfig({
      cards: [
        {
          id: "flat",
          name: "Flat 2%",
          network: "visa",
          currency: "cash",
          baseRate: 2,
        },
        {
          ...rotatingCard(),
          rules: [
            {
              id: "a",
              label: "5% grocery",
              rate: 5,
              categories: ["GROCERY"],
              requiresActivation: true,
            },
            {
              id: "b",
              label: "3% grocery",
              rate: 3,
              categories: ["GROCERY"],
              requiresActivation: true,
            },
          ],
        },
      ],
    });
    const result = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market" }),
    );

    expect(result.opportunities).toHaveLength(1);
    expect(result.opportunities[0]?.action).toContain("5% grocery");
  });

  it("says when cap usage names no capped rule, in one note", () => {
    const usage = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`flat/typo-${i}`, 5_000]),
    );
    const result = bestCardForPurchase(
      testConfig(),
      request({ capUsageMinor: usage }),
    );
    const ignored = result.notes.filter((note) => note.startsWith("Cap usage"));

    expect(ignored).toHaveLength(1);
    expect(ignored[0]).toContain('"flat/typo-0"');
    expect(ignored[0]).toContain("and 2 more was ignored");
  });

  it("rejects cap usage that isn't a sensible number", () => {
    const config = testConfig();
    for (const used of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(() =>
        bestCardForPurchase(
          config,
          request({ capUsageMinor: { "flat/x": used } }),
        ),
      ).toThrow(RangeError);
    }
  });

  it("orders tied card ids by code point, not locale", () => {
    const config = testConfig({
      cards: ["ab", "a_b", "a-b"].map((id) => ({
        id,
        name: id,
        network: "visa" as const,
        currency: "cash",
        baseRate: 2,
      })),
    });
    expect(
      bestCardForPurchase(config, request()).ranked.map((card) => card.cardId),
    ).toEqual(["a-b", "a_b", "ab"]);
  });

  it("respects the dates on rotating rules", () => {
    const config = testConfig({
      cards: [
        rotatingCard({ validFrom: "2026-10-01", validUntil: "2026-12-31" }),
      ],
    });

    const inside = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market", asOf: "2026-12-31" }),
    );
    const after = bestCardForPurchase(
      config,
      request({ merchant: "Fresh Market", asOf: "2027-01-01" }),
    );

    expect(inside.best?.valueMinor).toBe(500);
    expect(after.best?.valueMinor).toBe(100);
  });

  it("leaves out cards the store doesn't take", () => {
    const result = bestCardForPurchase(
      testConfig(),
      request({ merchant: "club.test" }),
    );

    expect(result.excluded).toEqual([
      {
        cardId: "grocer",
        cardName: "Grocery 4x",
        reason: "Warehouse Club doesn't take amex.",
      },
    ]);
    expect(result.ranked.map((card) => card.cardId)).toEqual([
      "flat",
      "dining",
    ]);
  });

  it("applies in-store network limits only to in-store purchases", () => {
    const config = testConfig();
    const inStore = bestCardForPurchase(
      config,
      request({ merchant: "club.test", channel: "in_store" }),
    );
    const online = bestCardForPurchase(
      config,
      request({ merchant: "club.test", channel: "online" }),
    );
    const unknown = bestCardForPurchase(
      config,
      request({ merchant: "club.test" }),
    );

    expect(inStore.ranked.map((card) => card.cardId)).toEqual(["flat"]);
    expect(online.ranked.map((card) => card.cardId)).toEqual([
      "flat",
      "dining",
    ]);
    expect(
      unknown.ranked.find((card) => card.cardId === "dining")?.notes,
    ).toEqual([
      "Warehouse Club doesn't take mastercard in store; this only works online.",
    ]);
  });

  it("needs a channel for channel-limited rules", () => {
    const config = testConfig({
      cards: [
        {
          id: "online",
          name: "Online 5%",
          network: "visa",
          currency: "cash",
          baseRate: 1,
          rules: [
            {
              id: "web",
              label: "5% online grocery",
              rate: 5,
              categories: ["GROCERY"],
              channels: ["online"],
            },
          ],
        },
      ],
    });
    const market = { merchant: "Fresh Market" };

    expect(
      bestCardForPurchase(config, request({ ...market, channel: "online" }))
        .best?.valueMinor,
    ).toBe(500);
    expect(
      bestCardForPurchase(config, request({ ...market, channel: "in_store" }))
        .best?.valueMinor,
    ).toBe(100);
    const unknown = bestCardForPurchase(config, request(market));
    expect(unknown.best?.valueMinor).toBe(100);
    expect(unknown.best?.notes.join(" ")).toContain("pass a channel");
  });

  it("matches rules that name a merchant directly", () => {
    const config = testConfig({
      cards: [
        {
          id: "cobrand",
          name: "Cafe Co-brand",
          network: "visa",
          currency: "cash",
          baseRate: 1,
          rules: [
            {
              id: "cafe",
              label: "6% at Corner Cafe",
              rate: 6,
              merchants: ["cafe"],
            },
          ],
        },
      ],
    });

    expect(bestCardForPurchase(config, request()).best?.valueMinor).toBe(600);
  });

  describe("card-linked offers", () => {
    const offer = (extra: Record<string, unknown> = {}) =>
      ({
        id: "cafe-offer",
        cardId: "flat",
        merchant: "cafe",
        kind: "percent_back",
        label: "10% back at Corner Cafe, up to $5",
        percent: 10,
        maxRewardUsd: 5,
        activated: true,
        ...extra,
      }) as const;

    it("adds an activated offer on top of the earn rate", () => {
      const result = bestCardForPurchase(
        testConfig({ offers: [offer()] }),
        request(),
      );

      // $2 from 2% plus the $5 offer cap beats 4.5% points.
      expect(result.best?.cardId).toBe("flat");
      expect(result.best?.offers).toEqual([
        {
          offerId: "cafe-offer",
          label: "10% back at Corner Cafe, up to $5",
          valueMinor: 500,
        },
      ]);
      expect(result.best?.valueMinor).toBe(700);
    });

    it("suggests adding an offer that isn't activated yet", () => {
      const result = bestCardForPurchase(
        testConfig({ offers: [offer({ activated: false })] }),
        request(),
      );

      expect(result.best?.cardId).toBe("dining");
      expect(result.opportunities).toEqual([
        {
          cardId: "flat",
          cardName: "Flat 2%",
          action:
            'Add the offer "10% back at Corner Cafe, up to $5" to Flat 2%.',
          extraValueMinor: 500,
        },
      ]);
    });

    it("skips an offer below its minimum spend and says why", () => {
      const result = bestCardForPurchase(
        testConfig({ offers: [offer({ minSpendUsd: 150 })] }),
        request(),
      );
      const flat = result.ranked.find((card) => card.cardId === "flat");

      expect(flat?.offers).toEqual([]);
      expect(flat?.notes).toEqual([
        '"10% back at Corner Cafe, up to $5" needs at least $150.00.',
      ]);
    });

    it("ignores expired offers", () => {
      const result = bestCardForPurchase(
        testConfig({ offers: [offer({ validUntil: "2026-12-01" })] }),
        request(),
      );

      expect(
        result.ranked.find((card) => card.cardId === "flat")?.offers,
      ).toEqual([]);
    });

    it("values amount-back and bonus-point offers", () => {
      const config = testConfig({
        offers: [
          {
            id: "a",
            cardId: "flat",
            merchant: "cafe",
            kind: "amount_back",
            label: "$15 back",
            amountUsd: 15,
            activated: true,
          },
          {
            id: "b",
            cardId: "dining",
            merchant: "cafe",
            kind: "bonus_points",
            label: "1,000 bonus points",
            points: 1_000,
            activated: true,
          },
        ],
      });
      const result = bestCardForPurchase(
        config,
        request({ amountMinor: 1_000 }),
      );
      const value = (id: string) =>
        result.ranked.find((card) => card.cardId === id)?.valueMinor;

      // Amount-back is capped at the purchase: $10 back, plus 20c of 2%.
      expect(value("flat")).toBe(1_020);
      // 1,000 points at 1.5c = $15, plus 30 points (45c).
      expect(value("dining")).toBe(1_545);
    });
  });

  it("breaks ties the same way every time", () => {
    const config = testConfig({
      cards: [
        {
          id: "b-card",
          name: "B",
          network: "visa",
          currency: "cash",
          baseRate: 2,
        },
        {
          id: "a-card",
          name: "A",
          network: "visa",
          currency: "cash",
          baseRate: 2,
        },
      ],
    });

    expect(
      bestCardForPurchase(config, request()).ranked.map((card) => card.cardId),
    ).toEqual(["a-card", "b-card"]);
  });

  it("flags answers that come from the example config", () => {
    const result = bestCardForPurchase(
      testConfig({ example: true }),
      request(),
    );
    expect(result.notes[0]).toContain("example card config");
  });

  it("rejects bad amounts and dates", () => {
    const config = testConfig();
    expect(() =>
      bestCardForPurchase(config, request({ amountMinor: 0 })),
    ).toThrow(RangeError);
    expect(() =>
      bestCardForPurchase(config, request({ amountMinor: 12.5 })),
    ).toThrow(RangeError);
    expect(() =>
      bestCardForPurchase(config, request({ asOf: "12/22/2026" })),
    ).toThrow(RangeError);
    expect(() =>
      bestCardForPurchase(config, request({ asOf: "2026-13-45" })),
    ).toThrow(RangeError);
  });
});
