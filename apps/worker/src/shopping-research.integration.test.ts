/**
 * Worker persistence against a real PostgreSQL; the model call is mocked.
 * Opt in with CASERO_DB_TESTS=1.
 */
import { EMPTY_SHOPPER_FACTS, type ResolvedPreferences } from "@casero/core";
import { prisma } from "@casero/database";
import { saveShopperFacts } from "@casero/database/preferences";
import { afterAll, describe, expect, it, vi } from "vitest";

const enabled = process.env.CASERO_DB_TESTS === "1";
const RUN = `wtest-${Date.now()}`;
const seenPreferences: Array<ResolvedPreferences | null> = [];

vi.mock("./env", () => ({ workerEnv: { openAiApiKey: "test-key" } }));
vi.mock("@casero/agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@casero/agent")>();
  const attributes = {
    category: "furniture" as const,
    style: "scandinavian" as const,
    material: "solid_wood" as const,
    colorFamily: "natural_wood" as const,
    fit: null,
    priceTier: "mid" as const,
    brand: "Nordlys",
  };
  const deal = {
    merchantName: "Shop",
    title: "Oak chair",
    priceMinor: 19_900,
    listPriceMinor: null,
    shippingCostMinor: 0,
    currency: "USD",
    url: "https://shop.example/oak",
    sourceTitle: "Shop",
    membershipRequired: false,
    membershipProgram: null,
    availability: "IN_STOCK" as const,
    matchQuality: "EXACT" as const,
    score: 82,
    rationale: "Exact match in stock.",
    attributes,
  };
  return {
    ...actual,
    researchShoppingIntent: vi.fn(async ({ preferences }) => {
      seenPreferences.push(preferences ?? null);
      const sources = [
        { title: "shop", url: deal.url },
        { title: "shop", url: "https://shop.example/avoid" },
      ];
      return {
        model: "mock",
        webSources: sources,
        result: actual.groundShoppingResearch(
          {
            summary: "One option fits.",
            category: "furniture",
            deals: [
              deal,
              {
                ...deal,
                url: "https://shop.example/avoid",
                attributes: { ...attributes, brand: "Avoided Co" },
              },
            ],
          },
          sources,
          preferences ?? null,
        ),
      };
    }),
  };
});

describe.skipIf(!enabled)("runShoppingResearch persistence", () => {
  afterAll(async () => {
    if (!enabled) return;
    await prisma.user.deleteMany({ where: { email: { startsWith: RUN } } });
    await prisma.$disconnect();
  });

  it("passes the profile to research and stores fit, attributes, and snapshot", async () => {
    const { runShoppingResearch } = await import("./shopping-research");
    const user = await prisma.user.create({
      data: { email: `${RUN}@example.test` },
    });
    await saveShopperFacts(prisma, user.id, {
      ...EMPTY_SHOPPER_FACTS,
      avoidBrands: ["Avoided Co"],
      preferBrands: ["Nordlys"],
    });
    const intent = await prisma.shoppingIntent.create({
      data: { userId: user.id, name: "Chair", query: "oak chair" },
    });

    await runShoppingResearch(intent.id);

    expect(seenPreferences.at(-1)?.facts.avoidBrands).toEqual(["Avoided Co"]);
    const stored = await prisma.shoppingIntent.findUniqueOrThrow({
      where: { id: intent.id },
      include: { deals: true },
    });
    expect(stored.researchStatus).toBe("COMPLETED");
    expect(stored.category).toBe("furniture");
    expect(stored.preferenceSnapshot).toMatchObject({
      usedProfile: true,
      group: "HOME",
      rejectedCount: 1,
    });
    expect(stored.deals).toHaveLength(1);
    expect(stored.deals[0]).toMatchObject({
      url: "https://shop.example/oak",
      preferenceReasons: ["Matches your taste: Nordlys"],
      attributes: expect.objectContaining({ brand: "Nordlys" }),
    });
    expect(stored.deals[0]?.preferenceFit).toBeGreaterThan(50);
  });
});
