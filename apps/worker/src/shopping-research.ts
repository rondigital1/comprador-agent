import { createListingClassifier, createWebSearchSource } from "@casero/agent";
import {
  categoryGroupOf,
  relevantTraits,
  type ResolvedPreferences,
} from "@casero/core";
import { prisma, type Prisma } from "@casero/database";
import { ShoppingResearchStatus } from "@casero/database/generated";
import { loadResolvedPreferences } from "@casero/database/preferences";
import {
  createPageVerifier,
  createSourceRegistry,
  currencyFor,
  heuristicClassifier,
  refreshOffers,
  researchProducts,
  shopperLocation,
  summarizeResearch,
  type ResearchedOffer,
  type ShopperLocation,
  type SourceAdapter,
} from "@casero/sources";

import { workerEnv } from "./env";

const nextDailyCheck = () => new Date(Date.now() + 24 * 60 * 60 * 1_000);
/** Results wanted from each source before filtering. */
const PER_SOURCE_LIMIT = 20;

const verifyPage = createPageVerifier();

type RankedOffer = Awaited<
  ReturnType<typeof researchProducts>
>["offers"][number];

/** Column values for one ranked option. */
const dealColumns = (offer: RankedOffer) => ({
  merchantName: offer.merchantName,
  title: offer.title,
  priceMinor: offer.priceMinor,
  listPriceMinor: offer.listPriceMinor,
  shippingCostMinor: offer.shippingCostMinor,
  currency: offer.currency,
  url: offer.url,
  sourceTitle: offer.sourceTitle,
  membershipRequired: offer.membershipRequired,
  membershipProgram: offer.membershipProgram,
  availability: offer.availability,
  matchQuality: offer.matchQuality,
  score: offer.score,
  rationale: offer.rationale,
  attributes: offer.attributes,
  preferenceFit: offer.preferenceFit,
  preferenceReasons: offer.preferenceReasons,
  source: offer.source,
  sourceListingId: offer.sourceListingId,
  sellerDomain: offer.sellerDomain,
  sellerKind: offer.sellerKind,
  imageUrl: offer.imageUrl,
  condition: offer.condition,
  trust: offer.trust,
  trustReasons: offer.trustReasons,
  priceVerification: offer.priceVerification,
  priceCheckedAt: offer.priceCheckedAt,
  priceExpiresAt: offer.priceExpiresAt,
  ratingValue: offer.ratingValue,
  ratingCount: offer.ratingCount,
  otherOffers: offer.otherOffers satisfies ResearchedOffer["otherOffers"],
});

const locationOf = (preferences: ResolvedPreferences | null): ShopperLocation =>
  shopperLocation({
    country: preferences?.facts.country ?? "US",
    region: preferences?.facts.region ?? null,
    postalCode: preferences?.facts.postalCode ?? null,
  });

function adaptersFor(
  intent: { name: string; category: string | null },
  preferences: ResolvedPreferences | null,
): SourceAdapter[] {
  const apiKey = workerEnv.optionalOpenAiApiKey;
  const extra =
    apiKey && process.env.SOURCE_WEB_SEARCH !== "0"
      ? [
          createWebSearchSource({
            apiKey,
            name: intent.name,
            category: intent.category,
            preferences,
          }),
        ]
      : [];
  return createSourceRegistry(process.env, extra).adapters;
}

export async function runShoppingResearch(intentId: string) {
  const intent = await prisma.shoppingIntent.findUnique({
    where: { id: intentId },
  });
  if (!intent || !intent.active) return;

  await prisma.shoppingIntent.update({
    where: { id: intentId },
    data: { researchStatus: ShoppingResearchStatus.RUNNING, lastError: null },
  });

  try {
    const preferences = await loadResolvedPreferences(prisma, intent.userId);
    const location = locationOf(preferences);
    const apiKey = workerEnv.optionalOpenAiApiKey;
    const research = await researchProducts({
      request: {
        query: intent.query,
        intent: intent.name !== intent.query ? intent.name : null,
        location,
        currency: intent.currency ?? currencyFor(location.country),
        maxPriceMinor: intent.maxPriceMinor,
        condition: "new",
        limit: PER_SOURCE_LIMIT,
      },
      adapters: adaptersFor(intent, preferences),
      classify: apiKey
        ? createListingClassifier({ apiKey })
        : heuristicClassifier,
      verifyPage,
      preferences,
    });
    if (!research.reports.some((report) => report.status === "ok")) {
      throw new Error(
        `No product source responded: ${research.reports
          .map((report) => `${report.label} ${report.status}`)
          .join(", ")}`,
      );
    }

    const observedAt = new Date();
    const category = research.category === "other" ? null : research.category;
    const group = categoryGroupOf(intent.category ?? category);
    await prisma.$transaction(async (tx) => {
      const current = await tx.shoppingIntent.findUnique({
        where: { id: intentId },
        select: { watchEnabled: true },
      });
      await tx.shoppingDeal.updateMany({
        where: { intentId },
        data: { active: false },
      });
      for (const offer of research.offers) {
        const columns = dealColumns(offer);
        await tx.shoppingDeal.upsert({
          where: { intentId_url: { intentId, url: offer.url } },
          create: { ...columns, intentId, observedAt },
          update: { ...columns, active: true, observedAt },
        });
      }
      await tx.shoppingIntent.update({
        where: { id: intentId },
        data: {
          researchStatus: ShoppingResearchStatus.COMPLETED,
          researchSummary: summarizeResearch(
            research.reports,
            research.stats,
            research.offers.length,
          ),
          category: intent.category ?? category,
          sourceReport: {
            reports: research.reports,
            stats: research.stats,
          } as unknown as Prisma.InputJsonValue,
          lastResearchedAt: observedAt,
          lastPriceRefreshAt: observedAt,
          nextCheckAt: current?.watchEnabled ? nextDailyCheck() : null,
          lastError: null,
          preferenceSnapshot: {
            usedProfile: preferences !== null,
            group,
            location: {
              country: location.country,
              region: location.regionCode,
            },
            memberships: preferences?.facts.memberships ?? [],
            traits: relevantTraits(preferences?.traits ?? [], group).map(
              ({ attribute, value, weight, rule }) => ({
                attribute,
                value,
                weight: Math.round(weight * 100) / 100,
                rule,
              }),
            ),
            rejectedCount: research.stats.rejected["Breaks your rules"] ?? 0,
          },
        },
      });
    });
  } catch (error) {
    const current = await prisma.shoppingIntent.findUnique({
      where: { id: intentId },
      select: { watchEnabled: true },
    });
    await prisma.shoppingIntent.update({
      where: { id: intentId },
      data: {
        researchStatus: ShoppingResearchStatus.FAILED,
        nextCheckAt: current?.watchEnabled ? nextDailyCheck() : null,
        lastError:
          error instanceof Error
            ? error.message.slice(0, 1_000)
            : String(error).slice(0, 1_000),
      },
    });
    throw error;
  }
}

/** Re-checks prices that expired (or expire within a minute) for one item. */
export async function runPriceRefresh(intentId: string) {
  const intent = await prisma.shoppingIntent.findUnique({
    where: { id: intentId },
    select: {
      id: true,
      userId: true,
      active: true,
      name: true,
      category: true,
    },
  });
  if (!intent?.active) return;
  const soon = new Date(Date.now() + 60_000);
  const stale = await prisma.shoppingDeal.findMany({
    where: {
      intentId,
      active: true,
      OR: [{ priceExpiresAt: null }, { priceExpiresAt: { lte: soon } }],
    },
    select: {
      id: true,
      source: true,
      sourceListingId: true,
      url: true,
      priceMinor: true,
      currency: true,
    },
  });
  if (stale.length === 0) return;

  const preferences = await loadResolvedPreferences(prisma, intent.userId);
  const location = locationOf(preferences);
  const updates = await refreshOffers(
    stale,
    // Refresh never needs the model-backed web search source.
    createSourceRegistry(process.env).adapters,
    { location, currency: stale[0]!.currency },
    verifyPage,
  );

  await prisma.$transaction(async (tx) => {
    for (const update of updates) {
      if (update.status === "gone") {
        await tx.shoppingDeal.update({
          where: { id: update.id },
          data: { active: false },
        });
      } else if (update.status === "updated") {
        await tx.shoppingDeal.update({
          where: { id: update.id },
          data: {
            priceMinor: update.priceMinor,
            listPriceMinor: update.listPriceMinor,
            ...(update.shippingCostMinor !== null
              ? { shippingCostMinor: update.shippingCostMinor }
              : {}),
            availability:
              update.availability === "OUT_OF_STOCK"
                ? "UNKNOWN"
                : update.availability,
            priceVerification: update.priceVerification,
            priceCheckedAt: update.priceCheckedAt,
            priceExpiresAt: update.priceExpiresAt,
          },
        });
      }
    }
    await tx.shoppingIntent.update({
      where: { id: intentId },
      data: { lastPriceRefreshAt: new Date() },
    });
  });
}

/**
 * Shopify Catalog terms: product data may be cached up to 24 hours. Options
 * not re-checked within that window are retired; research brings them back.
 */
export async function retireExpiredCatalogData(now = new Date()) {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1_000);
  const { count } = await prisma.shoppingDeal.updateMany({
    where: {
      active: true,
      source: "shopify_catalog",
      OR: [{ priceCheckedAt: null }, { priceCheckedAt: { lt: cutoff } }],
    },
    data: { active: false },
  });
  return count;
}
