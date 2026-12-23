# @casero/guardian

The start of the purchase guardian: a checker that other agents (Claude,
Grok, or you) call before paying. It answers questions; it never pays.

The first tool is **best_payment_method**: given a store and an amount, it
ranks your cards by what the purchase earns back, shows the math, lists cards
the store won't take, and points out anything you could do first to earn more
(activate a rotating bonus, add a card-linked offer).

## Your card list

1. Copy `config/cards.example.yaml` to `config/cards.yaml`. That file is
   git-ignored, so your card list stays off GitHub.
2. Replace the example cards with yours: name, network, reward currency, base
   rate and bonus rules. Delete the `example: true` line.
3. Add the stores you shop at to `merchants` with the category your issuers
   code them as.

Only card names and reward rules belong in the file. The loader refuses
unknown fields and any run of 9 or more digits anywhere in the file, comments
included, which catches card and routing numbers. It's a guard rail, not a
scanner: keep account details out of the file yourself.

To keep the file somewhere else, set `COMPRADOR_CARDS_CONFIG` to its path.
The tool rereads the file on every call, so edits apply without a restart.

## How the math works

- **Rates** are points per dollar. Cash back uses the `cash` currency at 1 cent
  per point, so 2% back is `rate: 2`.
- **Point values** are yours to set per currency (`centsPerPoint`). The tool
  compares cards in cents at those values.
- **One bonus per purchase.** A card earns its single best matching rule, or
  its base rate. Bonus categories don't stack, the same as at the issuer.
- **Caps** split the purchase: the part under the cap earns the bonus, the
  rest earns `rateAfterCap` (or the base rate). The tool can't see your
  statement, so pass spend so far in `capUsageUsd`; without it, the answer
  says it assumed $0. A key that matches no capped rule is reported, not
  silently ignored.
- **Dated and opt-in rules** (rotating 5% categories) count only between
  `validFrom` and `validUntil`, and only once `activated: true`. Until then
  they show up as an opportunity, not as earnings.
- **Card-linked offers** pay on top of the earn rate, once activated and above
  any minimum spend.
- **Ties** go to the card id that sorts first, so the answer is stable.
- **Merchant matching** is by domain (subdomains included) or exact name.
  There is no fuzzy matching: a store it doesn't know falls back to base rates
  and says so, rather than guessing a category.

## Run it as an MCP server

From the repo root, after `corepack pnpm install`:

```bash
corepack pnpm guardian:mcp
```

For Claude Desktop, add this to `claude_desktop_config.json` (use your own
absolute paths):

```json
{
  "mcpServers": {
    "comprador-guardian": {
      "command": "/path/to/comprador-agent/node_modules/.bin/tsx",
      "args": ["/path/to/comprador-agent/packages/guardian/src/mcp/server.ts"],
      "env": { "COMPRADOR_CARDS_CONFIG": "/path/to/your/cards.yaml" }
    }
  }
}
```

Then ask Claude something like "Which card should I use for $180 at Costco
in store?".

## Use it from code

```ts
import { bestCardForPurchase, loadCardsConfig } from "@casero/guardian";

const config = await loadCardsConfig();
const result = bestCardForPurchase(config, {
  merchant: "https://www.bestbuy.com/site/some-tv",
  amountMinor: 89_999,
  channel: "online",
  asOf: "2026-12-22",
});
```

## Errors

If the config is broken, the calling agent gets a short message naming where
(`cards.0.rules.1.cap`), and the full report goes to the server's stderr log.
Agents never see the file's path or contents.

## Not done yet

- Reading card-linked offer confirmations from Gmail to fill `offers`.
- Shopping portal rates (Rakuten and the like).
- Tracking cap usage from receipts instead of asking for it.
