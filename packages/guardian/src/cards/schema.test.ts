import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CARDS_CONFIG_ENV,
  CardsConfigError,
  EXAMPLE_CARDS_CONFIG_PATH,
  loadCardsConfig,
  parseCardsConfig,
  resolveCardsConfigPath,
} from "./load";
import { bestCardForPurchase } from "./rewards";
import { CardsConfigSchema } from "./schema";

const minimal = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  currencies: { cash: { name: "Cash back", centsPerPoint: 1 } },
  cards: [
    {
      id: "flat",
      name: "Flat 2%",
      network: "visa",
      currency: "cash",
      baseRate: 2,
    },
  ],
  ...extra,
});

const issues = (input: unknown) => {
  const result = CardsConfigSchema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.message);
};

describe("CardsConfigSchema", () => {
  it("fills defaults and converts dollars to cents", () => {
    const config = CardsConfigSchema.parse(
      minimal({
        cards: [
          {
            id: "capped",
            name: "Capped",
            network: "visa",
            currency: "cash",
            baseRate: 1,
            rules: [
              {
                id: "r",
                label: "5% gas",
                rate: 5,
                categories: ["GAS"],
                cap: { amountUsd: 1500.5, period: "quarter" },
              },
            ],
          },
        ],
      }),
    );

    expect(config.example).toBe(false);
    expect(config.merchants).toEqual([]);
    expect(config.cards[0]?.rules[0]?.cap).toEqual({
      amountMinor: 150_050,
      period: "quarter",
    });
    expect(config.cards[0]?.rules[0]).toMatchObject({
      requiresActivation: false,
      activated: false,
    });
  });

  it("refuses anything that looks like a card number", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Visa 4111 1111 1111 1111",
            network: "visa",
            currency: "cash",
            baseRate: 2,
          },
        ],
      }),
    );
    expect(messages.join(" ")).toContain("card or account number");
  });

  it("names amounts in cents after parsing", () => {
    const config = CardsConfigSchema.parse(
      minimal({
        merchants: [{ id: "m", names: ["M"], category: "OTHER" }],
        offers: [
          {
            id: "p",
            cardId: "flat",
            merchant: "m",
            kind: "percent_back",
            label: "p",
            percent: 5,
            maxRewardUsd: 20,
            minSpendUsd: 50,
            activated: true,
          },
          {
            id: "a",
            cardId: "flat",
            merchant: "m",
            kind: "amount_back",
            label: "a",
            amountUsd: 7.5,
            activated: true,
          },
        ],
      }),
    );

    expect(config.offers[0]).toMatchObject({
      maxRewardMinor: 2_000,
      minSpendMinor: 5_000,
    });
    expect(config.offers[1]).toMatchObject({
      amountMinor: 750,
      minSpendMinor: undefined,
    });
    expect(config.offers[0]).not.toHaveProperty("maxRewardUsd");
  });

  it("refuses amounts under a cent", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Flat",
            network: "visa",
            currency: "cash",
            baseRate: 2,
            rules: [
              {
                id: "r",
                label: "r",
                rate: 3,
                categories: ["GAS"],
                cap: { amountUsd: 0.004, period: "month" },
              },
            ],
          },
        ],
      }),
    );
    expect(messages.length).toBeGreaterThan(0);
  });

  it("refuses number-like ids and inherited currency names", () => {
    const digits = issues(
      minimal({
        cards: [
          {
            id: "411111111111",
            name: "Flat",
            network: "visa",
            currency: "cash",
            baseRate: 2,
          },
        ],
      }),
    );
    expect(digits.join(" ")).toContain("card or account number");

    const inherited = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Flat",
            network: "visa",
            currency: "constructor",
            baseRate: 2,
          },
        ],
      }),
    );
    expect(inherited).toContain('Unknown currency "constructor".');
  });

  it("refuses www. domains, in-store networks the store doesn't take, and shared names", () => {
    const messages = issues(
      minimal({
        merchants: [
          {
            id: "a",
            names: ["Shop"],
            domains: ["www.shop.test"],
            category: "OTHER",
          },
          {
            id: "b",
            names: ["shop"],
            category: "OTHER",
            acceptedNetworks: ["visa"],
            acceptedNetworksInStore: ["amex"],
          },
        ],
      }),
    );

    expect(messages).toEqual(
      expect.arrayContaining([
        'Leave off "www."; costco.com also covers www.costco.com.',
        'acceptedNetworksInStore for "b" lists a network missing from acceptedNetworks.',
        'Name "shop" is listed for both "a" and "b".',
      ]),
    );
  });

  it("refuses unknown fields", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Flat",
            network: "visa",
            currency: "cash",
            baseRate: 2,
            expiry: "12/29",
          },
        ],
      }),
    );
    expect(messages.length).toBeGreaterThan(0);
  });

  it("checks references between cards, currencies, merchants and offers", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Flat",
            network: "visa",
            currency: "nope",
            baseRate: 2,
            rules: [{ id: "r", label: "r", rate: 3, merchants: ["ghost"] }],
          },
        ],
        offers: [
          {
            id: "o",
            cardId: "missing",
            merchant: "ghost",
            kind: "amount_back",
            label: "x",
            amountUsd: 5,
            activated: true,
          },
        ],
      }),
    );

    expect(messages).toEqual(
      expect.arrayContaining([
        'Unknown currency "nope".',
        'Unknown merchant id "ghost".',
        'Unknown card id "missing".',
      ]),
    );
  });

  it("refuses duplicate ids and a domain claimed by two merchants", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "A",
            network: "visa",
            currency: "cash",
            baseRate: 2,
          },
          {
            id: "flat",
            name: "B",
            network: "visa",
            currency: "cash",
            baseRate: 2,
          },
        ],
        merchants: [
          { id: "a", names: ["A"], domains: ["shop.test"], category: "OTHER" },
          { id: "b", names: ["B"], domains: ["shop.test"], category: "OTHER" },
        ],
      }),
    );

    expect(messages).toEqual(
      expect.arrayContaining([
        'Duplicate card id "flat".',
        'Domain "shop.test" is listed for both "a" and "b".',
      ]),
    );
  });

  it("needs each rule to target something and dates in order", () => {
    const messages = issues(
      minimal({
        cards: [
          {
            id: "flat",
            name: "Flat",
            network: "visa",
            currency: "cash",
            baseRate: 2,
            rules: [
              { id: "empty", label: "empty", rate: 3 },
              {
                id: "backwards",
                label: "backwards",
                rate: 3,
                categories: ["GAS"],
                validFrom: "2027-02-01",
                validUntil: "2027-01-01",
              },
            ],
          },
        ],
      }),
    );

    expect(messages).toEqual(
      expect.arrayContaining([
        "A rule needs at least one category or merchant.",
        "validFrom must be on or before validUntil.",
      ]),
    );
  });
});

describe("parseCardsConfig", () => {
  it("reports bad YAML and schema problems as CardsConfigError", () => {
    expect(() => parseCardsConfig("cards: [", "bad.yaml")).toThrow(
      CardsConfigError,
    );
    expect(() => parseCardsConfig("version: 2", "old.yaml")).toThrow(
      /old\.yaml has problems/,
    );
  });

  it("keeps the public message free of paths and file contents", () => {
    const caught = (text: string) => {
      try {
        parseCardsConfig(text, "/home/me/private/cards.yaml");
      } catch (error) {
        return error as CardsConfigError;
      }
      throw new Error("expected a CardsConfigError");
    };

    const yaml = caught("note: secret-comment-value\ncards: [");
    expect(yaml.message).toContain("/home/me/private/cards.yaml");
    expect(yaml.publicMessage).toBe("The card config isn't valid YAML.");

    const schema = caught(
      "version: 1\ncurrencies: {}\ncards: []\nsecretKey: hunter2",
    );
    expect(schema.publicMessage).toBe(
      "The card config has problems at: (top level).",
    );
    expect(schema.publicMessage).not.toContain("secretKey");

    const recordKey = caught(
      'version: 1\ncurrencies:\n  "My private label": { name: x, centsPerPoint: 1 }\ncards: []',
    );
    expect(recordKey.publicMessage).toBe(
      "The card config has problems at: currencies.<key>.",
    );
  });

  it("refuses a card number even in a comment", () => {
    const text =
      "version: 1 # my card 4111 1111 1111 1111\ncurrencies: {}\ncards: []";
    expect(() => parseCardsConfig(text)).toThrow(
      /line 1 looks like it holds a card or account number/,
    );
  });

  it("refuses alias bombs", () => {
    const bomb = [
      "a: &a [x, x, x, x, x, x, x, x, x, x]",
      ...Array.from({ length: 12 }, (_, i) => {
        const prev = i === 0 ? "a" : `l${i - 1}`;
        return `l${i}: &l${i} [${Array(10).fill(`*${prev}`).join(", ")}]`;
      }),
    ].join("\n");
    expect(() => parseCardsConfig(bomb)).toThrow(CardsConfigError);
  });
});

describe("the example config", () => {
  it("parses, is marked as an example, and gives sensible answers", async () => {
    const config = await loadCardsConfig(EXAMPLE_CARDS_CONFIG_PATH);
    expect(config.example).toBe(true);

    const dinner = bestCardForPurchase(config, {
      merchant: "Starbucks",
      amountMinor: 2_000,
      asOf: "2026-12-22",
    });
    // 4x at 1.2c (4.8%) beats 3x at 1.5c (4.5%).
    expect(dinner.best?.cardId).toBe("example-grocery");

    const costco = bestCardForPurchase(config, {
      merchant: "costco.com",
      amountMinor: 20_000,
      channel: "in_store",
      asOf: "2026-12-22",
    });
    expect(
      costco.ranked.every((card) => card.cardId.startsWith("example-")),
    ).toBe(true);
    expect(costco.excluded.map((card) => card.cardId).sort()).toEqual([
      "example-grocery",
      "example-rotating",
    ]);
  });
});

describe("loadCardsConfig and resolveCardsConfigPath", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cards-config-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses the env var when it's set", () => {
    expect(
      resolveCardsConfigPath({ [CARDS_CONFIG_ENV]: "/tmp/mine.yaml" }),
    ).toBe("/tmp/mine.yaml");
    expect(resolveCardsConfigPath({})).toMatch(/cards(\.example)?\.yaml$/);
  });

  it("loads a JSON file too, and explains a missing one", async () => {
    const path = join(dir, "cards.json");
    await writeFile(path, JSON.stringify(minimal()));

    expect((await loadCardsConfig(path)).cards[0]?.id).toBe("flat");
    await expect(loadCardsConfig(join(dir, "missing.yaml"))).rejects.toThrow(
      /Can't read/,
    );
  });

  it("refuses an oversized file", async () => {
    const path = join(dir, "huge.yaml");
    await writeFile(path, `# ${"x".repeat(1_000_001)}\n`);
    await expect(loadCardsConfig(path)).rejects.toThrow(/larger than/);
  });
});
