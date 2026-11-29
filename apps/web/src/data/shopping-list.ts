import { hasMembership, shoppingRankScore } from "@casero/core";
import { prisma } from "@casero/database";
import { JobType } from "@casero/database/generated";

/** Research stores up to 8 options per item; all are returned, ranked. */
const MAX_DEALS_PER_ITEM = 8;
/** Price re-checks are retried at most once per window. */
const REFRESH_WINDOW_MS = 600_000;

export type PriceState = "fresh" | "refreshing" | "unconfirmed";

/**
 * fresh: within the source's cache window.
 * refreshing: expired; a re-check is queued or running.
 * unconfirmed: expired, and a re-check in the last window couldn't confirm
 * it. The store's page is authoritative; it is retried next window.
 */
export function priceStateOf(
  deal: { priceExpiresAt: Date | null },
  lastPriceRefreshAt: Date | null,
  now = Date.now(),
): PriceState {
  if (deal.priceExpiresAt && deal.priceExpiresAt.getTime() > now)
    return "fresh";
  const attemptedSinceExpiry =
    lastPriceRefreshAt !== null &&
    (deal.priceExpiresAt === null ||
      lastPriceRefreshAt.getTime() >= deal.priceExpiresAt.getTime()) &&
    now - lastPriceRefreshAt.getTime() < REFRESH_WINDOW_MS;
  return attemptedSinceExpiry ? "unconfirmed" : "refreshing";
}

/** Queues one price re-check per item per 10-minute window (idempotent). */
async function queuePriceRefresh(userId: string, intentIds: string[]) {
  const bucket = Math.floor(Date.now() / REFRESH_WINDOW_MS);
  for (const intentId of intentIds) {
    const idempotencyKey = `price-refresh:${intentId}:${bucket}`;
    await prisma.outboxJob.upsert({
      where: { idempotencyKey },
      create: {
        userId,
        type: JobType.SHOPPING_PRICE_REFRESH,
        payload: { intentId },
        idempotencyKey,
        maxAttempts: 2,
      },
      update: {},
    });
  }
}

type RankableDeal = {
  trust: "TRUSTED" | "STANDARD" | "UNVERIFIED";
  score: number;
  preferenceFit: number | null;
  priceMinor: number;
  membershipRequired: boolean;
  membershipProgram: string | null;
};

/** Same ordering as research: usable prices, vouched-for sellers, blended rank, then price. */
export function compareDeals(memberships: string[]) {
  const usable = (deal: RankableDeal) =>
    !deal.membershipRequired ||
    hasMembership(deal.membershipProgram, memberships);
  return (left: RankableDeal, right: RankableDeal) =>
    Number(usable(right)) - Number(usable(left)) ||
    Number(left.trust === "UNVERIFIED") -
      Number(right.trust === "UNVERIFIED") ||
    shoppingRankScore(right.score, right.preferenceFit) -
      shoppingRankScore(left.score, left.preferenceFit) ||
    left.priceMinor - right.priceMinor;
}

export async function getShoppingList(userId: string) {
  const [rows, profile] = await Promise.all([
    prisma.shoppingIntent.findMany({
      where: { userId, active: true },
      include: { deals: { where: { active: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.shopperProfile.findUnique({
      where: { userId },
      select: { memberships: true },
    }),
  ]);
  const memberships = profile?.memberships ?? [];
  const byRank = compareDeals(memberships);

  const now = Date.now();
  const items = rows.map((row) => {
    const deals = [...row.deals]
      .sort(byRank)
      .slice(0, MAX_DEALS_PER_ITEM)
      .map((deal) => ({
        ...deal,
        priceState: priceStateOf(deal, row.lastPriceRefreshAt, now),
      }));
    return {
      ...row,
      deals,
      pricesRefreshing: deals.some((deal) => deal.priceState === "refreshing"),
    };
  });

  const needsRefresh = items
    .filter((item) => item.pricesRefreshing)
    .map((item) => item.id);
  if (needsRefresh.length > 0) {
    try {
      await queuePriceRefresh(userId, needsRefresh);
    } catch (error) {
      // The list still renders; prices stay marked as being re-checked.
      console.error("[shopping-list] could not queue price refresh", error);
    }
  }
  const topRank = (item: (typeof items)[number]) =>
    item.deals[0]
      ? shoppingRankScore(item.deals[0].score, item.deals[0].preferenceFit)
      : -1;

  items.sort((left, right) => {
    const rankDelta = topRank(right) - topRank(left);
    if (rankDelta !== 0) return rankDelta;
    const leftActive = ["PENDING", "RUNNING"].includes(left.researchStatus);
    const rightActive = ["PENDING", "RUNNING"].includes(right.researchStatus);
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    return right.createdAt.getTime() - left.createdAt.getTime();
  });

  return { items, memberships };
}

export type ShoppingListItem = Awaited<
  ReturnType<typeof getShoppingList>
>["items"][number];
