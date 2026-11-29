import {
  researchShoppingIntent,
  type GroundedShoppingResearch,
} from "@casero/agent";
import { categoryGroupOf, relevantTraits } from "@casero/core";
import { prisma } from "@casero/database";
import { ShoppingResearchStatus } from "@casero/database/generated";
import { loadResolvedPreferences } from "@casero/database/preferences";

import { workerEnv } from "./env";

const nextDailyCheck = () => new Date(Date.now() + 24 * 60 * 60 * 1_000);

type RankedDeal = GroundedShoppingResearch["deals"][number];

/** Column values for one ranked option; drops ranking-only fields. */
const dealColumns = (deal: RankedDeal) => ({
  merchantName: deal.merchantName,
  title: deal.title,
  priceMinor: deal.priceMinor,
  listPriceMinor: deal.listPriceMinor,
  shippingCostMinor: deal.shippingCostMinor,
  currency: deal.currency,
  url: deal.url,
  sourceTitle: deal.sourceTitle,
  membershipRequired: deal.membershipRequired,
  membershipProgram: deal.membershipProgram,
  availability: deal.availability,
  matchQuality: deal.matchQuality,
  score: deal.score,
  rationale: deal.rationale,
  attributes: deal.attributes,
  preferenceFit: deal.preferenceFit,
  preferenceReasons: deal.preferenceReasons,
});

export async function runShoppingResearch(intentId: string) {
  const intent = await prisma.shoppingIntent.findUnique({
    where: { id: intentId },
  });
  if (!intent || !intent.active) return;

  await prisma.shoppingIntent.update({
    where: { id: intentId },
    data: {
      researchStatus: ShoppingResearchStatus.RUNNING,
      lastError: null,
    },
  });

  try {
    const preferences = await loadResolvedPreferences(prisma, intent.userId);
    const research = await researchShoppingIntent({
      apiKey: workerEnv.openAiApiKey,
      item: {
        name: intent.name,
        query: intent.query,
        category: intent.category,
        maxPriceMinor: intent.maxPriceMinor,
        currency: intent.currency,
      },
      preferences,
    });
    const observedAt = new Date();

    await prisma.$transaction(async (tx) => {
      const currentIntent = await tx.shoppingIntent.findUnique({
        where: { id: intentId },
        select: { watchEnabled: true },
      });
      await tx.shoppingDeal.updateMany({
        where: { intentId },
        data: { active: false },
      });
      for (const deal of research.result.deals) {
        const columns = dealColumns(deal);
        await tx.shoppingDeal.upsert({
          where: { intentId_url: { intentId, url: deal.url } },
          create: { ...columns, intentId, observedAt },
          update: { ...columns, active: true, observedAt },
        });
      }
      const category =
        research.result.category === "other" ? null : research.result.category;
      const group = categoryGroupOf(category);
      await tx.shoppingIntent.update({
        where: { id: intentId },
        data: {
          researchStatus: ShoppingResearchStatus.COMPLETED,
          researchSummary: research.result.summary,
          category: intent.category ?? category,
          preferenceSnapshot: {
            usedProfile: preferences !== null,
            group,
            memberships: preferences?.facts.memberships ?? [],
            traits: relevantTraits(preferences?.traits ?? [], group).map(
              ({ attribute, value, weight, rule }) => ({
                attribute,
                value,
                weight: Math.round(weight * 100) / 100,
                rule,
              }),
            ),
            rejectedCount: research.result.rejectedCount,
          },
          lastResearchedAt: observedAt,
          nextCheckAt: currentIntent?.watchEnabled ? nextDailyCheck() : null,
          lastError: null,
        },
      });
    });
  } catch (error) {
    const currentIntent = await prisma.shoppingIntent.findUnique({
      where: { id: intentId },
      select: { watchEnabled: true },
    });
    await prisma.shoppingIntent.update({
      where: { id: intentId },
      data: {
        researchStatus: ShoppingResearchStatus.FAILED,
        nextCheckAt: currentIntent?.watchEnabled ? nextDailyCheck() : null,
        lastError:
          error instanceof Error
            ? error.message.slice(0, 1_000)
            : String(error).slice(0, 1_000),
      },
    });
    throw error;
  }
}
