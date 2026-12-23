import { z } from "zod";

import {
  PurchaseChannelSchema,
  SpendCategorySchema,
} from "../cards/categories";
import { CardsConfigError } from "../cards/load";
import { type BestCardResult, bestCardForPurchase } from "../cards/rewards";
import type { CardsConfig } from "../cards/schema";

export const BEST_PAYMENT_METHOD_TOOL = "best_payment_method";

export const BEST_PAYMENT_METHOD_DESCRIPTION = [
  "Picks which of the owner's cards earns the most back on a purchase, before paying.",
  "Give the store (name, domain or product URL) and the amount in US dollars;",
  "add the spend category and online/in-store when you know them.",
  "Returns the ranked cards with the reward math, cards the store won't take,",
  "and steps that would earn more first (activating a bonus or a card-linked offer).",
  "It never pays and never sees card numbers.",
].join(" ");

const MAX_CAP_USAGE_KEYS = 200;

/** Tool input. Bounded so a confused or hostile caller can't send huge values. */
export const BestPaymentMethodInputShape = {
  merchant: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe(
      'Store name, domain or URL, e.g. "Costco" or "https://www.bestbuy.com/site/..."',
    ),
  amountUsd: z
    .number()
    .min(0.01)
    .max(1_000_000)
    .describe("Purchase total in US dollars, after discounts."),
  category: SpendCategorySchema.optional().describe(
    "Spend category, if you know how the issuer will code it. Otherwise the store directory decides.",
  ),
  channel: PurchaseChannelSchema.optional().describe("online or in_store"),
  date: z.iso
    .date()
    .optional()
    .describe(
      "Purchase date as YYYY-MM-DD. Defaults to today on this machine.",
    ),
  capUsageUsd: z
    .record(z.string().max(130), z.number().min(0).max(10_000_000))
    .refine((usage) => Object.keys(usage).length <= MAX_CAP_USAGE_KEYS, {
      message: `At most ${MAX_CAP_USAGE_KEYS} entries.`,
    })
    .optional()
    .describe(
      'Spend already counted toward capped bonuses this period, keyed "cardId/ruleId", in dollars.',
    ),
};

const BestPaymentMethodInputSchema = z.strictObject(
  BestPaymentMethodInputShape,
);
export type BestPaymentMethodInput = z.input<
  typeof BestPaymentMethodInputSchema
>;

/** Today's date in the machine's own time zone, as YYYY-MM-DD. */
export const localToday = (now = new Date()) =>
  [
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

const usd = (minor: number) => `$${(minor / 100).toFixed(2)}`;

export function summarize(result: BestCardResult): string {
  const lines: string[] = [];
  const where = result.merchant.name ?? `"${result.merchant.input}"`;
  if (result.best) {
    lines.push(
      `Use ${result.best.cardName}: about ${usd(result.best.valueMinor)} back (${result.best.effectiveReturnPct}%) on ${usd(result.amountMinor)} at ${where}.`,
    );
    // The top pick's caveats come right after it: they can change whether
    // the pick holds (an in-store network limit, an assumed cap).
    for (const note of result.best.notes) {
      lines.push(`Caveat: ${note}`);
    }
    for (const runnerUp of result.ranked.slice(1, 3)) {
      lines.push(
        `Next: ${runnerUp.cardName}, ${usd(runnerUp.valueMinor)} (${runnerUp.effectiveReturnPct}%).`,
      );
    }
  } else {
    lines.push(`None of the configured cards can be used at ${where}.`);
  }
  for (const opportunity of result.opportunities) {
    lines.push(
      `Before paying: ${opportunity.action} (+${usd(opportunity.extraValueMinor)})`,
    );
  }
  for (const card of result.excluded) {
    lines.push(`Not usable: ${card.cardName}. ${card.reason}`);
  }
  for (const note of result.notes) {
    lines.push(`Note: ${note}`);
  }
  return lines.join("\n");
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

/**
 * Transport-free handler, so tests and other callers (the purchase guardian)
 * can use it without an MCP connection.
 */
export async function handleBestPaymentMethod(
  rawInput: unknown,
  loadConfig: () => Promise<CardsConfig>,
  today: () => string = localToday,
  // stdout carries the MCP protocol, so details go to stderr.
  log: (message: string) => void = (message) => console.error(message),
): Promise<ToolResult> {
  const parsed = BestPaymentMethodInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Invalid input:\n${z.prettifyError(parsed.error)}`,
        },
      ],
    };
  }
  const input = parsed.data;

  let config: CardsConfig;
  try {
    config = await loadConfig();
  } catch (error) {
    // The caller gets a safe summary; the details stay in the local log.
    log(error instanceof Error ? error.message : String(error));
    const message =
      error instanceof CardsConfigError
        ? error.publicMessage
        : "Couldn't load the card config.";
    return { isError: true, content: [{ type: "text", text: message }] };
  }

  const capUsageMinor = input.capUsageUsd
    ? Object.fromEntries(
        Object.entries(input.capUsageUsd).map(([key, value]) => [
          key,
          Math.round(value * 100),
        ]),
      )
    : undefined;

  let result: BestCardResult;
  try {
    result = bestCardForPurchase(config, {
      merchant: input.merchant,
      amountMinor: Math.round(input.amountUsd * 100),
      category: input.category,
      channel: input.channel,
      asOf: input.date ?? today(),
      capUsageMinor,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: message }] };
  }

  return {
    content: [
      { type: "text", text: summarize(result) },
      { type: "text", text: JSON.stringify(result, null, 2) },
    ],
  };
}
