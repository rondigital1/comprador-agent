import {
  type CardsConfig,
  type CardsConfigInput,
  CardsConfigSchema,
} from "./schema";

/** A small, fictional config for tests. Override any top-level part. */
export function testConfig(
  overrides: Partial<CardsConfigInput> = {},
): CardsConfig {
  const base: CardsConfigInput = {
    version: 1,
    currencies: {
      cash: { name: "Cash back", centsPerPoint: 1 },
      pts: { name: "Test Points", centsPerPoint: 1.5 },
    },
    cards: [
      {
        id: "flat",
        name: "Flat 2%",
        network: "visa",
        currency: "cash",
        baseRate: 2,
      },
      {
        id: "dining",
        name: "Dining 3x",
        network: "mastercard",
        currency: "pts",
        baseRate: 1,
        rules: [
          { id: "dining", label: "3x dining", rate: 3, categories: ["DINING"] },
        ],
      },
      {
        id: "grocer",
        name: "Grocery 4x",
        network: "amex",
        currency: "cash",
        baseRate: 1,
        rules: [
          {
            id: "grocery",
            label: "4% grocery",
            rate: 4,
            categories: ["GROCERY"],
            excludeMerchants: ["superstore"],
          },
        ],
      },
    ],
    merchants: [
      {
        id: "cafe",
        names: ["Corner Cafe"],
        domains: ["cornercafe.test"],
        category: "DINING",
      },
      {
        id: "market",
        names: ["Fresh Market"],
        domains: ["freshmarket.test"],
        category: "GROCERY",
      },
      {
        id: "superstore",
        names: ["Big Superstore"],
        domains: ["superstore.test"],
        category: "GROCERY",
      },
      {
        id: "club",
        names: ["Warehouse Club"],
        domains: ["club.test"],
        category: "WAREHOUSE_CLUB",
        acceptedNetworks: ["visa", "mastercard"],
        acceptedNetworksInStore: ["visa"],
      },
    ],
    offers: [],
  };
  return CardsConfigSchema.parse({ ...base, ...overrides });
}
