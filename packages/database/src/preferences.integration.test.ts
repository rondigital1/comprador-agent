/**
 * Runs against a real PostgreSQL with migrations applied. Opt in with
 * CASERO_DB_TESTS=1 (and DATABASE_URL); skipped otherwise so `pnpm test`
 * stays hermetic.
 */
import { EMPTY_SHOPPER_FACTS } from "@casero/core";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "./client";
import {
  PreferenceNotFoundError,
  deleteAllPreferenceData,
  loadResolvedPreferences,
  recordDealFeedback,
  resetPreferenceGroup,
  saveShopperFacts,
  setTraitRule,
} from "./preferences";

const enabled = process.env.CASERO_DB_TESTS === "1";
const RUN = `itest-${Date.now()}`;

const attributes = {
  category: "furniture",
  style: "scandinavian",
  material: "solid_wood",
  colorFamily: "natural_wood",
  fit: null,
  priceTier: "mid",
  brand: "Nordlys",
};

async function seedUser(suffix: string) {
  const user = await prisma.user.create({
    data: { email: `${RUN}-${suffix}@example.test` },
  });
  const intent = await prisma.shoppingIntent.create({
    data: { userId: user.id, name: "Desk chair", query: "desk chair" },
  });
  const deal = (url: string, extra: object = {}) =>
    prisma.shoppingDeal.create({
      data: {
        intentId: intent.id,
        merchantName: "Shop",
        title: "Bentwood chair",
        priceMinor: 14_900,
        currency: "USD",
        url,
        sourceTitle: "Shop",
        score: 80,
        rationale: "Exact match",
        observedAt: new Date(),
        attributes,
        ...extra,
      },
    });
  return {
    user,
    wood: await deal("https://shop.example/wood"),
    metal: await deal("https://shop.example/metal", {
      attributes: { ...attributes, material: "metal", brand: "Pivot" },
    }),
    bare: await deal("https://shop.example/bare", { attributes: null }),
  };
}

const traitsOf = (userId: string) =>
  prisma.preferenceTrait.findMany({
    where: { userId },
    orderBy: [{ attribute: "asc" }, { value: "asc" }],
  });

describe.skipIf(!enabled)("preference store (PostgreSQL)", () => {
  let a: Awaited<ReturnType<typeof seedUser>>;
  let b: Awaited<ReturnType<typeof seedUser>>;

  beforeEach(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: RUN } } });
    a = await seedUser("a");
    b = await seedUser("b");
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.user.deleteMany({ where: { email: { startsWith: RUN } } });
    await prisma.$disconnect();
  });

  it("learns from feedback, replaces it, and clears it exactly", async () => {
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.wood.id,
      feedback: "MORE_LIKE_THIS",
      reasons: ["material"],
    });
    let wood = (await traitsOf(a.user.id)).find(
      (t) => t.value === "solid_wood",
    );
    expect(wood?.weight).toBeCloseTo(0.8);
    expect(
      (await prisma.shoppingDeal.findUnique({ where: { id: a.wood.id } }))
        ?.feedback,
    ).toBe("MORE_LIKE_THIS");

    // Changing the answer replaces the earlier signal rather than stacking.
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.wood.id,
      feedback: "NOT_FOR_ME",
      reasons: [],
    });
    wood = (await traitsOf(a.user.id)).find((t) => t.value === "solid_wood");
    expect(wood?.weight).toBeCloseTo(-0.35);
    expect(
      await prisma.preferenceSignal.count({ where: { userId: a.user.id } }),
    ).toBe(1);

    // Clearing removes every inferred trait it produced.
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.wood.id,
      feedback: null,
      reasons: [],
    });
    expect(await traitsOf(a.user.id)).toEqual([]);
  });

  it("records feedback without learning when an option has no attributes", async () => {
    const result = await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.bare.id,
      feedback: "PURCHASED",
      reasons: [],
    });
    expect(result.learned).toBe(false);
    expect(await traitsOf(a.user.id)).toEqual([]);
  });

  it("refuses another user's option", async () => {
    await expect(
      recordDealFeedback(prisma, {
        userId: a.user.id,
        dealId: b.wood.id,
        feedback: "MORE_LIKE_THIS",
        reasons: [],
      }),
    ).rejects.toBeInstanceOf(PreferenceNotFoundError);
    expect(
      await prisma.preferenceSignal.count({ where: { userId: b.user.id } }),
    ).toBe(0);
  });

  it("keeps user rules through rebuilds and scopes rule changes", async () => {
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.wood.id,
      feedback: "MORE_LIKE_THIS",
      reasons: [],
    });
    const wood = (await traitsOf(a.user.id)).find(
      (t) => t.value === "solid_wood",
    )!;
    await expect(
      setTraitRule(prisma, {
        userId: b.user.id,
        traitId: wood.id,
        rule: "MUST",
      }),
    ).rejects.toBeInstanceOf(PreferenceNotFoundError);
    await setTraitRule(prisma, {
      userId: a.user.id,
      traitId: wood.id,
      rule: "MUST",
    });

    // Undoing the only signal keeps the rule the user set.
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.wood.id,
      feedback: null,
      reasons: [],
    });
    const traits = await traitsOf(a.user.id);
    expect(traits).toHaveLength(1);
    expect(traits[0]).toMatchObject({
      value: "solid_wood",
      rule: "MUST",
      source: "STATED",
      evidenceCount: 0,
    });

    const resolved = await loadResolvedPreferences(prisma, a.user.id);
    expect(resolved?.traits[0]?.rule).toBe("MUST");
  });

  it("resets one group and deletes everything on request", async () => {
    await saveShopperFacts(prisma, a.user.id, {
      ...EMPTY_SHOPPER_FACTS,
      memberships: ["Costco"],
    });
    await recordDealFeedback(prisma, {
      userId: a.user.id,
      dealId: a.metal.id,
      feedback: "NOT_FOR_ME",
      reasons: ["brand"],
    });

    await resetPreferenceGroup(prisma, a.user.id, "HOME");
    expect(await traitsOf(a.user.id)).toEqual([]);
    expect(
      (await prisma.shoppingDeal.findUnique({ where: { id: a.metal.id } }))
        ?.feedback,
    ).toBeNull();
    expect(
      (await loadResolvedPreferences(prisma, a.user.id))?.facts.memberships,
    ).toEqual(["Costco"]);

    await recordDealFeedback(prisma, {
      userId: b.user.id,
      dealId: b.wood.id,
      feedback: "PURCHASED",
      reasons: [],
    });
    await deleteAllPreferenceData(prisma, a.user.id);
    expect(await loadResolvedPreferences(prisma, a.user.id)).toBeNull();
    // The other user's data is untouched.
    expect((await traitsOf(b.user.id)).length).toBeGreaterThan(0);
  });
});
