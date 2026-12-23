# @casero/guardian

The start of the purchase guardian: a checker that other agents (Claude,
Grok, or you) call before paying. It answers questions; it never pays.

It has two tools: **verify_purchase** (below) and **best_payment_method**.

**best_payment_method**: given a store and an amount, it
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

## verify_purchase: check a purchase before paying

Give it a product link and the price you see. It answers **buy_here**,
**buy_elsewhere**, **wait** or **block**, with the reasons, a landed total for
each store, the best card at each, what it couldn't check, and a timestamped
source on every price. It reads pages and price APIs; it never adds to cart,
signs in or pays.

Ask Claude something like "Check this before I buy:
https://www.bestbuy.com/site/... at $329.99".

What it checks, in order:

1. **The link.** https only, a public host (no local or private addresses,
   checked again on every redirect), size and time limits, no cookies. A
   redirect to another domain counts as unreadable.
2. **The exact item.** Read from the store's own schema.org data (JSON-LD,
   then product meta tags). No language model reads the page, so text on it
   can't steer the verdict. It binds the price you saw to the page's price,
   condition, seller and identifiers (UPC/EAN with check digit, model number).
   Condition other than what you asked for (default new) is blocked, including
   "Renewed" in the title of a listing marked new. Pass `gtin`, `mpn`,
   `variant` or `seller` to have it hold the listing to those too.
3. **Other stores.** Looks up the same item by UPC, then model number, then
   title. Only exact, model-number or UPC-plus-title matches count, and only
   at stores it knows (the built-in list plus your cards.yaml merchants). A
   title-only match or an unknown shop is shown but never recommended.
4. **Landed total.** Price times quantity, plus shipping, plus estimated tax
   (`taxRatePct`, or `COMPRADOR_TAX_RATE_PCT`), minus what the best card for
   that store earns back. Unknown shipping costs an alternative a $10
   allowance. "Buy elsewhere" needs at least $5 and 3% saved.
5. **Real sale.** Every check writes the prices it saw to your local price
   log. With 3+ prices over 14+ days in the last 90, it says whether this
   price is good, typical or above usual (wait), and whether the page's "was"
   price ever showed up at that store.
6. **Store trust.** Look-alike domains (amaz0n, bestbuy-outlet.shop,
   punycode), domains registered under 90 days ago (RDAP, no key needed),
   stores that only take wire, crypto or gift cards, and prices under half the
   median of 3+ stores are all hard blocks.

The verdict comes from `verify/policy.ts`, a pure function with no model, no
network and no clock, so every rule has a code and a unit test. Each verdict
is appended to a hash-chained decision log, so you can later see what a
decision rested on and tell if the log was edited.

### Setup

| Variable                 | What for                                                                                                                  | Needed?            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `SERPAPI_API_KEY`        | Google Shopping prices across stores ([SerpApi](https://serpapi.com/google-shopping-api); free tier 250 searches a month) | Strongly suggested |
| `BESTBUY_API_KEY`        | Best Buy's price by UPC ([developer key](https://developer.bestbuy.com/), free)                                           | Optional           |
| `COMPRADOR_TAX_RATE_PCT` | Sales tax at your ship-to address, e.g. `7`                                                                               | Suggested          |
| `COMPRADOR_DATA_DIR`     | Where the price log and decision log live; default `~/.comprador`                                                         | Optional           |

Without a price-source key it still checks the page, the store and your
price history, but it never says buy_here: with no other store compared, the
best it can say is wait (or block). It answers wait the same way when the
page has no product data, isn't in dollars, describes several products, or
is on a store it can't vouch for (an unknown domain under a year old, or a
shop on a platform like Shopify or Wix whose age can't be checked). Put the variables in the `env` block of
`claude_desktop_config.json`, never in the repo.

### Files it writes

Only `price-log.jsonl` and `decisions.jsonl` in the data directory, created
with owner-only permissions. Nothing is sent anywhere except the page fetch,
the price APIs and the RDAP lookup.

### Known limits

- Stores that block automated readers (common for big retailers) come back
  "couldn't read the page": the verdict is wait, with low confidence.
- Tax is a flat estimate; member prices, cart fees and coupons aren't seen.
- Store hosting platforms are a hand-kept list; a full Public Suffix List
  (the `tldts` package) would cover every platform but adds a dependency.
- The decision log is chained per process; two MCP servers writing the same
  file at once can fork it, which `verifyChain` shows.

## Not done yet

- Reading card-linked offer confirmations from Gmail to fill `offers`.
- Shopping portal rates (Rakuten and the like).
- Tracking cap usage from receipts instead of asking for it.
- verify_purchase: Shop MCP as a price source, Keepa history behind the
  `PriceHistory` interface, a Shopify `.json` reader for stores without
  JSON-LD, and coupon codes proven in a real cart.
