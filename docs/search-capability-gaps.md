# Search and retrieval: gaps and roadmap

Status: proposal · Companion to [preference-profile-design.md](preference-profile-design.md)

## 1. Summary

Casero's product research today is **one hosted-web-search model call per
item**: up to 6 searches, up to 8 returned options, a model-assigned score, and
a URL-grounding check. That makes a good first slice, but it cannot be the
engine of an agent that shops on the user's behalf every week.

The [technical design](technical-design.md) already describes the target
pipeline: briefs, capped queries, source adapters, dedup, verification and
deterministic ranking. Almost none of it is built yet. The highest-leverage
work, in order:

1. **Know the user.** Preference profile, memberships and sizes. _Started in
   this branch; see §4._
2. **Verify what was found.** Read the product page's structured data
   (JSON-LD `Product`/`Offer`) for price, stock, variant and image instead of
   trusting the model's reading of search snippets.
3. **Search wider, then narrow.** Plan queries, fan out to more than one
   source, normalize products, dedupe, filter on hard rules, then rank
   deterministically.
4. **Remember products.** Product identity across stores, price history, and
   target-price alerts.
5. **Connect the inbox to the list.** Populate the existing `OfferMatch` so
   email promotions surface against shopping-list items.

Categories in scope (owner decision, Nov 2026): **home** (furniture, decor,
kitchen, bedding and bath, home office, home improvement) and **personal**
(clothing, shoes, accessories, personal care). FitoutAgent integration and
order-history import are deferred.

## Progress (2026-11-29)

| Gap                      | Status                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| G1 user context          | Done: preference profile, memberships, sizes, region, ZIP                                                     |
| G2 verified prices       | Done: catalog APIs, merchant-page JSON-LD confirmation, 10-minute price expiry and refresh                    |
| G3 more sources          | Done for Shopify Global Catalog (live), eBay and Best Buy (key-enabled), web search; pluggable adapters       |
| G4 product identity      | Partly: same product grouped across sellers (GTIN, model, catalog id, title); no persistent product table yet |
| G6 deterministic ranking | Done: match, price vs comparables, seller trust, stock, verification; model only classifies                   |
| G9 images                | Done: listing images, shown as returned                                                                       |
| G11 location             | Done: country, region and ZIP sent to sources                                                                 |
| G5, G7, G8, G10, G12     | Open                                                                                                          |

See [product-sources.md](product-sources.md) for the implemented design.

## 2. What exists today

| Step         | Implementation                                                                                     | File                                                |
| ------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Item brief   | Free-text query plus optional max price; `category` column exists but is never set                 | `apps/web/src/app/(dashboard)/watchlist/actions.ts` |
| Discovery    | OpenAI Responses `web_search`, `max_tool_calls: 6`, medium context                                 | `packages/agent/src/shopping-research.ts`           |
| Extraction   | Model returns ≤ 8 candidates with price, shipping, stock, match quality, score                     | same                                                |
| Verification | URL must appear in observed sources. Price, stock and variant are **not** checked against the page | `packages/agent/src/web-sources.ts`                 |
| Ranking      | Model `score`; public price before membership price                                                | `groundShoppingResearch`                            |
| Persistence  | Upsert by `(intentId, url)`; previous deals deactivated                                            | `apps/worker/src/shopping-research.ts`              |
| Monitoring   | Optional daily re-run of the same search                                                           | worker scheduler                                    |
| Email ↔ list | `OfferMatch` model exists; **nothing writes it**                                                   | `schema.prisma`                                     |

## 3. Gaps, by impact

Effort uses S = up to 2 days, M = up to 1 week, L = more than 1 week.

| #   | Gap                                                                                                                            | Why it matters                                                                                       | Fix                                                                                                                                                                                                     | Effort |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| G1  | **No user context.** No memberships, sizes, brands or taste; the prompt says "the user has not supplied store memberships yet" | Results are generic. Clothing without a size is mostly noise                                         | Preference profile (this branch)                                                                                                                                                                        | M      |
| G2  | **Facts are model-read, not verified.** Price and stock come from the model's reading of search results                        | Wrong prices destroy trust; the README promises "verified public offers"                             | `verify` step: fetch top N URLs and parse JSON-LD `Offer` (`price`, `priceCurrency`, `availability`), `og:image`, canonical URL, GTIN/MPN. Allowlisted fetch, size and time caps, no JS execution       | M      |
| G3  | **Single source, low recall.** One model call, 6 searches, ≤ 8 results                                                         | Misses obvious retailers; no way to say how much was checked                                         | Query planner (3–5 queries: exact, generic, retailer-scoped), plus source adapters: Best Buy Products, eBay Browse, Shopify Catalog (FitoutAgent already has an adapter to port later), user-pasted URL | L      |
| G4  | **No product identity or dedup**                                                                                               | The same couch at three stores shows as three unrelated rows; no "cheapest place to buy _this_ item" | `Product` (GTIN/MPN/brand+model fingerprint) and `Listing` (merchant, url, variant, condition). Dedupe after normalization                                                                              | M      |
| G5  | **No price history for products**                                                                                              | Can't say "lowest in 60 days" or alert on a real drop. Daily watch only re-runs search               | `ListingObservation(listingId, priceMinor, availability, observedAt)` written on every verify; target-price threshold on `ShoppingIntent`                                                               | M      |
| G6  | **Ranking is a model score**                                                                                                   | Non-deterministic, unexplainable, conflicts with "deterministic scoring" in product-design           | Deterministic ranker: hard rules → landed price vs alternatives → `preferenceFit` → seller/returns → freshness. The model only explains                                                                 | M      |
| G7  | **Thin item brief**                                                                                                            | "Jacket" with no size, colour, use or budget can't produce three good picks                          | Brief builder: profile pre-fills, model proposes ≤ 3 blocking questions, user answers by tapping                                                                                                        | M      |
| G8  | **Inbox not connected to the list**                                                                                            | Casero's unique data (your promo emails) never informs your shopping items                           | Populate `OfferMatch` when an offer is extracted: merchant, category and keyword match against active intents, scored deterministically                                                                 | S–M    |
| G9  | **No product images**                                                                                                          | Needed for this-or-that calibration and for scanning results quickly                                 | `imageUrl` from JSON-LD/`og:image` in G2, served through the existing image proxy pattern (`/api/deal-images`)                                                                                          | S      |
| G10 | **No landed cost**                                                                                                             | Tax, shipping thresholds and return shipping change the real winner, especially for furniture        | Shipping from page data; tax as an estimate by coarse region; return-window field                                                                                                                       | M      |
| G11 | **US/USD hardcoded**                                                                                                           | Fine for a single owner; blocks anyone else                                                          | Region/currency from the profile (stored in this branch)                                                                                                                                                | S      |
| G12 | **No cost and run budget per research**                                                                                        | Daily watches across many items get expensive                                                        | Per-run search/model budget, a cache keyed by query + day, and skipping unchanged verified listings                                                                                                     | S      |

## 4. What this branch delivers (preference profile phases 0–1)

Covers G1, part of G6 and part of G11:

- **Stated facts** (`ShopperProfile`): clothing sizes, store memberships,
  preferred and avoided brands, ships-to country and region, free-returns
  requirement.
- **Learned traits** (`PreferenceTrait`) from an append-only
  `PreferenceSignal` log: "More like this", "Not for me" with optional reasons,
  and "Bought it" on shopping-list options.
- **Research uses the profile.** The research request carries memberships,
  sizes, brands and top traits. The model returns normalized attributes per
  option and an item category (home or personal).
- **Deterministic `preferenceFit`** (0–100) with cited reasons. Avoided brands
  and user-set **Must have** rules filter options out; inferred traits only
  rank.
- **Profile page** to edit facts, review learned traits (Prefer / Must have /
  Ignore), reset a category, or delete all preference data.

## 5. Recommended next slices (after this branch)

1. **G2 + G9: page verification and images** (M). Biggest trust win. It also
   unlocks real images for the this-or-that calibration screen.
2. **G8: inbox-to-list matching** (S–M). Cheap, and unique to Casero.
3. **Calibration UI** (preference phase 2), now that options carry attributes
   and images.
4. **G4 + G5: product identity and price history**, then target-price alerts.
5. **G3: source adapters**, starting with user-pasted URLs (free, highest
   precision), then one catalog API per category where the terms fit.
6. **G6 + G7: deterministic ranker and brief builder**, replacing the model
   score entirely.

### Risks and trade-offs

- **Page fetching (G2):** retailer anti-bot measures and terms. Fetch only
  pages the search already surfaced, read only structured data, respect
  robots.txt, and fall back to "unverified" rather than scraping harder.
  Generic scraping stays out of scope, per the technical design.
- **Catalog APIs (G3):** each one is credentialed, rate-limited and partial.
  Treat coverage as a visible fact ("checked 4 sources"), not a promise.
- **Cost:** verification adds one fetch per candidate (cheap). More model calls
  for query planning add about 1 call per run. A budget cap (G12) should land
  before widening the daily watches.
