# Product sources, listing quality, and price freshness

Status: implemented (`packages/sources`) · Companion to
[search-capability-gaps.md](search-capability-gaps.md)

## 1. What happens when Casero researches an item

```text
shopper profile (country, region, ZIP, memberships, brands, taste)
→ fan out to every enabled source in parallel (15 s cap each)
→ normalize to one listing shape
→ quality checks: hard rejections + seller trust tiers
→ confirm indexed/model-read prices on the merchant's own page
→ re-check quality with confirmed prices
→ hide unverified sellers when enough trusted options exist
→ group the same product across sellers (GTIN, model number, catalog id, title)
→ relevance + attributes (one batched model call; keyword fallback)
→ drop unconfirmed prices far below comparable products
→ deterministic score, preference fit, membership-aware ranking
→ trusted sellers first, at most 2 results per seller, up to 8 options
→ store with source, seller, trust reasons, price provenance, and expiry
```

One source failing or timing out never fails the research; the summary says
which sources answered. Research fails only when no source responds.

## 2. Sources

| Source                 | Adapter                                   | Coverage                                                                                  | Price provenance                                                                       | Needs                                  |
| ---------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------- |
| Shopify Global Catalog | `shopify-catalog.ts`                      | Millions of Shopify merchants, plus "external" offers indexed from non-Shopify sites (US) | Shopify offers: live from the store. External: indexed, confirmed on the merchant page | Nothing (agent profile URL)            |
| eBay Browse API        | `ebay-browse.ts`                          | eBay fixed-price listings that deliver to the shopper's country                           | Live from eBay                                                                         | `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` |
| Best Buy Products API  | `bestbuy.ts`                              | Best Buy (US)                                                                             | Live, first-party                                                                      | `BESTBUY_API_KEY`                      |
| Web search             | `packages/agent/src/web-search-source.ts` | Retailers without APIs (Amazon, Target, brand sites…)                                     | Model-read; confirmed on the merchant page before trusted                              | `OPENAI_API_KEY`                       |

Location: the shopper's country, region code (US states are normalized from
names), and ZIP are sent to every source that supports delivery filtering
(Shopify `ships_to`, eBay `deliveryCountry` + `X-EBAY-C-ENDUSERCTX`). Sources
that don't serve the shopper's country are skipped, not queried.

Verified live on 2026-11-29 against the Shopify Global Catalog (search and
lookup). eBay and Best Buy are implemented from their published API
specifications and fixture-tested; they activate when credentials are set.

### Adding a source

1. Implement `SourceAdapter` (`packages/sources/src/types.ts`):
   `supports(location)`, `search(request)`, and, if the source can look items
   up by id, `refresh(ids)` for cheap price re-checks.
2. Map results to `SourceListing`. Set `priceVerification` honestly
   (`SOURCE_API`, `INDICATIVE`, `MODEL_READ`) and `priceTtlSeconds` to the
   source's cache limit.
3. Register it in `registry.ts` with its enable condition (usually an env var).
4. Add fixture tests with **fictional** data in the provider's documented shape.

Nothing else changes: quality, verification, grouping, ranking, storage,
refresh, and UI are source-agnostic.

## 3. Listing quality ("no nonsense listings")

Every decision carries a human-readable reason, stored and shown to the user.

**Rejected outright**

- out of stock, used/refurbished when new is wanted, other currency, no price,
  insecure link, over budget including shipping;
- auction sites (amounts are bids, not prices);
- titles that aren't the product (replica, box only, for parts, printable…);
- a price far below every other seller of the same product (< 45% of median);
- an unconfirmed price far below comparable products (< 30% of median);
- commonly counterfeited designer brands from sellers that aren't trusted;
- anything breaking the shopper's rules (avoided brands, Must have).

**Seller trust tiers**

| Tier       | How a seller gets there                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trusted    | First-party source, established retailer list (`merchants.ts`), the brand's own store, eBay top-rated, Shopify store with strong offer reviews and its own domain |
| Standard   | Shopify store with its own domain; eBay seller with solid feedback                                                                                                |
| Unverified | Independent stores Casero can't vouch for; stores on a bare `*.myshopify.com` address, risky TLDs, odd domains, or another country's domain                       |

Ratings published by an independent store about itself never earn trust.
Product-level ratings (shared across all sellers of a product) are not used
as seller ratings.

**Display policy:** when at least three products have a trusted or standard
seller, unverified sellers are hidden (and counted in the summary). Otherwise
they are shown, ranked after vouched-for sellers, badged, with their reasons
and an item-level notice.

## 4. Price freshness

- Each stored option has `priceCheckedAt` and `priceExpiresAt`. Shopify's
  Catalog terms allow caching price and availability for **10 minutes** and
  product data for **24 hours**; other sources use 15 minutes, page-confirmed
  prices one hour.
- Opening the shopping list queues one `SHOPPING_PRICE_REFRESH` job per item
  with expired prices (idempotent per 10-minute window). The page shows
  "Re-checking price…" and refreshes itself.
- Refresh uses the source's lookup API in batches (Shopify `lookup_catalog`,
  50 ids per call; eBay `getItem`; Best Buy SKU query), falling back to the
  merchant page. Listings the source reports gone or sold out are retired.
- If a re-check can't confirm a price, it is shown muted as "Couldn't
  re-check; confirm on the store's page" and retried next window.
- The scheduler retires Shopify Catalog options not re-checked within 24 hours.

## 5. Merchant-page verification and security

`page-verifier.ts` reads schema.org `Product`/`Offer` JSON-LD (falling back to
Open Graph price tags) and picks the offer closest to the listed price so a
cheap variant can't "confirm" an expensive listing. Because URLs come from
third parties, fetching is SSRF-guarded: https on port 443 only, no
credentials in URLs, hostnames must resolve only to public addresses
(re-checked on every redirect, max 3), no cookies, 8 s timeout, 3 MB cap,
HTML only. Residual risk: DNS can change between check and connect; run
the worker behind an egress proxy in production.

## 6. Compliance notes (Shopify Catalog)

- Every option links to the URL the catalog returned and names the seller
  (and domain) — required for external offers.
- No Shopify checkout is offered for external offers.
- Images are displayed from the returned URL; they are not proxied or stored.
- Price/availability older than 10 minutes is re-checked before it is shown
  as current; product data older than 24 hours is retired.
- Test fixtures are fictional; real catalog responses are not committed.

## 7. Configuration

| Variable                               | Default                   | Effect                                |
| -------------------------------------- | ------------------------- | ------------------------------------- |
| `SOURCE_SHOPIFY_CATALOG`               | on                        | `0` disables Shopify Catalog          |
| `SHOPIFY_CATALOG_EXTERNAL_OFFERS`      | on                        | `0` limits to Shopify merchants       |
| `SHOPIFY_UCP_AGENT_PROFILE`            | Shopify's example profile | Your own hosted UCP agent profile URL |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | unset                     | Enables eBay                          |
| `BESTBUY_API_KEY`                      | unset                     | Enables Best Buy                      |
| `SOURCE_WEB_SEARCH`                    | on with `OPENAI_API_KEY`  | `0` disables model web search         |
| `OPENAI_CLASSIFIER_MODEL`              | `OPENAI_EXTRACTION_MODEL` | Model for relevance/attributes        |

Without `OPENAI_API_KEY`, research still runs: catalog sources plus a keyword
relevance check (never claims an exact match).

**Before production:** host your own UCP agent profile instead of Shopify's
example profile, and review Shopify's API terms for your use.

## 8. Known limits and next steps

- Shopify Catalog alone surfaces many independent stores; trusted coverage
  improves with eBay, Best Buy and web search enabled.
- Shipping cost is often unknown for catalog offers ("shown at checkout").
- No price history yet (gap G5): observations aren't kept, so "lowest in 30
  days" isn't available.
- The established-retailer list is curated by hand; make it user-editable.
