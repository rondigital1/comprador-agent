import { hasMembership, shoppingRankScore } from "@casero/core";
import { prisma } from "@casero/database";

const VISIBLE_DEALS_PER_ITEM = 4;

type RankableDeal = {
  score: number;
  preferenceFit: number | null;
  priceMinor: number;
  membershipRequired: boolean;
  membershipProgram: string | null;
};

/** Same ordering as research: usable prices, blended rank, then price. */
export function compareDeals(memberships: string[]) {
  const usable = (deal: RankableDeal) =>
    !deal.membershipRequired ||
    hasMembership(deal.membershipProgram, memberships);
  return (left: RankableDeal, right: RankableDeal) =>
    Number(usable(right)) - Number(usable(left)) ||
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

  const items = rows.map((row) => ({
    ...row,
    deals: [...row.deals].sort(byRank).slice(0, VISIBLE_DEALS_PER_ITEM),
  }));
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
