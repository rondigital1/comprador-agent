/**
 * Worker persistence against a real PostgreSQL. Network sources and models
 * are replaced by a fake source; ranking, filtering and storage are real.
 * Opt in with CASERO_DB_TESTS=1.
 */
import { EMPTY_SHOPPER_FACTS } from "@casero/core";
import { prisma } from "@casero/database";
import { saveShopperFacts } from "@casero/database/preferences";
import type { SourceListing, SourceSearchRequest } from "@casero/sources";
import { afterAll, describe, expect, it, vi } from "vitest";

const enabled = process.env.CASERO_DB_TESTS === "1";
const RUN = `wtest-${Date.now()}`;
const searches: SourceSearchRequest[] = [];
let refreshPrice = 17_500;

const listing = (overrides: Partial<SourceListing>): SourceListing => ({
  source: "fake",
  sourceListingId: "chair-1",
  title: "Oak Desk Chair",
  brand: "Nordlys",
  description: null,
  url: "https://shop.example.com/oak",
  imageUrl: "https://cdn.example.com/oak.jpg",
  price: { amountMinor: 19_900, currency: "USD" },
  listPrice: null,
  shipping: { amountMinor: 0, currency: "USD" },
  availability: "IN_STOCK",
  condition: "new",
  seller: {
    name: "Nordlys",
    domain: "nordlys.com",
    kind: "external_store",
    ratingValue: null,
    ratingCount: null,
    feedbackPercent: null,
    feedbackScore: null,
    topRated: false,
  },
  shipsTo: "yes",
  identifiers: { gtin: null, mpn: null, productGroup: null },
  priceVerification: "SOURCE_API",
  observedAt: new Date(),
  priceTtlSeconds: 600,
  ...overrides,
});

vi.mock("./env", () => ({ workerEnv: { optionalOpenAiApiKey: null } }));
vi.mock("@casero/sources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@casero/sources")>();
  const fake = {
    id: "fake",
    label: "Fake Catalog",
    supports: () => true,
    search: async (request: SourceSearchRequest) => {
      searches.push(request);
      return [
        listing({}),
        listing({
          sourceListingId: "avoid-1",
          url: "https://shop.example.com/avoid",
          title: "Oak Desk Chair by Avoided Co",
          brand: "Avoided Co",
        }),
        listing({
          sourceListingId: "lamp-1",
          url: "https://shop.example.com/lamp",
          title: "Brass Floor Lamp",
        }),
      ];
    },
    refresh: async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          listing({ price: { amountMinor: refreshPrice, currency: "USD" } }),
        ]),
      ),
  };
  return {
    ...actual,
    createSourceRegistry: () => ({ adapters: [fake], config: [] }),
    createPageVerifier: () => async () => ({
      status: "error" as const,
      reason: "offline",
    }),
  };
});

describe.skipIf(!enabled)("worker shopping research (PostgreSQL)", () => {
  afterAll(async () => {
    if (!enabled) return;
    await prisma.user.deleteMany({ where: { email: { startsWith: RUN } } });
    await prisma.$disconnect();
  });

  it("searches with the shopper's location, filters, ranks, and stores provenance", async () => {
    const { runShoppingResearch, runPriceRefresh } =
      await import("./shopping-research");
    const user = await prisma.user.create({
      data: { email: `${RUN}@example.test` },
    });
    await saveShopperFacts(prisma, user.id, {
      ...EMPTY_SHOPPER_FACTS,
      region: "California",
      postalCode: "94110",
      avoidBrands: ["Avoided Co"],
    });
    const intent = await prisma.shoppingIntent.create({
      data: {
        userId: user.id,
        name: "Desk chair",
        query: "oak desk chair",
        currency: "USD",
      },
    });

    await runShoppingResearch(intent.id);

    expect(searches.at(-1)?.location).toEqual({
      country: "US",
      regionCode: "CA",
      postalCode: "94110",
    });
    const stored = await prisma.shoppingIntent.findUniqueOrThrow({
      where: { id: intent.id },
      include: { deals: { where: { active: true } } },
    });
    expect(stored.researchStatus).toBe("COMPLETED");
    expect(stored.researchSummary).toContain("Checked Fake Catalog (3).");
    // Lamp is irrelevant (heuristic classifier); Avoided Co breaks a rule.
    expect(stored.deals).toHaveLength(1);
    const [deal] = stored.deals;
    expect(deal).toMatchObject({
      source: "fake",
      sourceListingId: "chair-1",
      trust: "TRUSTED",
      trustReasons: ["Official brand store"],
      priceVerification: "SOURCE_API",
      imageUrl: "https://cdn.example.com/oak.jpg",
      sellerDomain: "nordlys.com",
    });
    expect(deal!.priceExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(stored.sourceReport).toMatchObject({
      reports: [{ source: "fake", status: "ok", count: 3 }],
      stats: { irrelevant: 1, rejected: { "Breaks your rules": 1 } },
    });

    // Prices that expired are re-checked through the source.
    await prisma.shoppingDeal.update({
      where: { id: deal!.id },
      data: { priceExpiresAt: new Date(Date.now() - 1_000) },
    });
    refreshPrice = 16_900;
    await runPriceRefresh(intent.id);
    const refreshed = await prisma.shoppingDeal.findUniqueOrThrow({
      where: { id: deal!.id },
    });
    expect(refreshed.priceMinor).toBe(16_900);
    expect(refreshed.priceExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });
});
