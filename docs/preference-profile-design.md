# Preference profile design

Status: proposal · Prototype: [`docs/prototypes/taste-calibration.html`](prototypes/taste-calibration.html)

## 1. Decision

Add a **preference profile** that the agent learns from quick comparisons
instead of forms. The user teaches it in three ways:

1. **This-or-that picks** (main method). Two real products are shown that differ
   on one to three attributes, and the user taps the one they would rather have.
2. **Corrections on results** they would see anyway, such as "More like this",
   "Not for me", why-chips and "Bought it".
3. **Facts it should never guess**, asked directly: sizes, memberships,
   region, hard budget.

The profile is visible and editable. Every recommendation cites the traits that
ranked it. Learned traits only **rank** results. A trait becomes a hard
**filter** only after the user marks it "Must have". This follows the existing
principles in [product-design.md](product-design.md): intent before discount,
facts need evidence, and the user remains the buyer.

Goal: about 2 minutes of tapping per category replaces hours of browsing, and
the profile keeps improving from normal use without further setup.

## 2. Why this-or-that over the alternatives

| Option                         | Effort per signal | Information per signal                                             | Main risk                           | Verdict                                                 |
| ------------------------------ | ----------------- | ------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------------- |
| **A. Swipe like/dislike**      | Lowest            | Low: absolute ratings are noisy and say nothing of trade-offs      | Fatigue; "like everything" bias     | Use only as a quick reaction grid for visual categories |
| **B. This-or-that (adaptive)** | Low               | High: comparisons are more reliable and reveal trade-offs          | Needs normalized product attributes | **Recommended core**                                    |
| **C. Chat / questionnaire**    | High              | High when the user can say it, but most can't put taste into words | Slow, abandoned, vague answers      | Fallback for "anything else?" and per-request briefs    |

Comparisons beat ratings for two reasons. People judge relative differences
more consistently than absolute scores. And a pair can isolate one trade-off,
such as "same lamp, wood vs metal" or "same chair, $79 vs $229", which ratings
cannot do. Adaptive pair selection (see §5) means each tap tests what the
agent knows least, so about 8 taps reach useful confidence.

## 3. User experience

### 3.1 Onboarding: "Teach me your taste" (about 2 minutes)

1. **Pick categories**: Home office, Clothing, Kitchen, Tech, Groceries.
   Only those categories get calibrated.
2. **Pick a starting style** (archetype prior): Buy it once, Best value,
   Design first, or Just works. This seeds the weights so the first pairs are
   already sensible, and it is one tap.
3. **8 this-or-that picks per category.** Each screen has:
   - two product cards (image, name, two key attributes, price);
   - **Neither** (both get a negative signal) and **Either is fine** (the agent
     learns those differences don't matter, which is just as valuable);
   - after a pick, optional **why-chips** generated from the attributes that
     actually differ ("The material", "The price"). One tap turns an implicit
     preference into a stated one with higher weight;
   - a progress bar plus an "agent confidence" meter, which makes the effort
     feel finite.
4. **Profile reveal.** "Here's what I learned": each trait shows its strength,
   its source (inferred from N picks, or "you said so") and a rule selector:
   **Prefer / Must have / Ignore**.
5. **Facts, asked directly.** Sizes, store memberships, ships-to region, brands
   to always avoid. These are never inferred.

### 3.2 Asking for something

- The user types a need ("reading lamp for a small desk") or adds a Shopping
  List item, as today.
- The agent pre-fills everything the profile already answers and asks **at most
  2–3 tap questions** for what is missing, such as budget or deadline. It shows
  "Using: wood, black, avoid plastic" so the user can catch a wrong assumption
  before research runs.
- Results stay in the existing **Best fit / Best value / Something different**
  format. Each pick adds a **"Why for you"** line ("Wood: you picked this 5×",
  "Trade-off: price is premium").

### 3.3 Continuous learning (no extra effort)

| Signal                             | Weight    | Where it comes from                         |
| ---------------------------------- | --------- | ------------------------------------------- |
| "Bought it" / purchased            | Strongest | Result card, Purchase Plan                  |
| Must have / Ignore set by the user | Rule      | Profile screen                              |
| Why-chip or stated preference      | Strong    | Calibration, feedback                       |
| This-or-that pick                  | Medium    | Calibration, "Tune this search"             |
| More like this / Not for me        | Medium    | Result cards, Deals                         |
| Saved / watched an item            | Weak      | Shopping List                               |
| Ignored a surfaced deal repeatedly | Very weak | Today (decays; never becomes "Avoid" alone) |

**Tune this search.** When results miss, one button runs 3 extra pairs drawn
from _this_ search's candidates and re-ranks them on the spot.

**Weekly brief** on Today: "Found 4 things on your list, skipped 37 that didn't
fit your profile, about 2h of browsing saved." The time-saved figure is an
estimate and must be labelled as one.

## 4. Profile model

Scoped layers, resolved most-specific first: **item brief → category →
global**. A clothing size lives at the category level. "Avoid fast fashion"
can be global. "Must be under 40 cm wide" belongs to one item.

```ts
// packages/core/src/preferences.ts (proposed)
export type PreferenceScope =
  | { kind: "global" }
  | { kind: "category"; category: CategoryKey }
  | { kind: "intent"; intentId: string };

export type TraitRule = "PREFER" | "MUST" | "IGNORE"; // MUST = hard filter
export type TraitSource = "STATED" | "INFERRED" | "ARCHETYPE";

export interface PreferenceTrait {
  attribute: AttributeKey; // e.g. "material", "color_family", "price_tier", "brand"
  value: string; // normalized, e.g. "wood"
  weight: number; // -2.5..2.5 learned utility; sign = like/avoid
  confidence: number; // 0..1, from evidence count and margin
  rule: TraitRule; // inferred traits are always PREFER until the user changes them
  source: TraitSource;
  evidenceCount: number;
  lastSignalAt: Date;
}

export type PreferenceSignal =
  | {
      type: "PAIRWISE";
      winner: ProductSnapshotId;
      loser: ProductSnapshotId;
      reasons: AttributeKey[];
    }
  | { type: "NEITHER" | "EITHER"; a: ProductSnapshotId; b: ProductSnapshotId }
  | {
      type: "REACTION";
      product: ProductSnapshotId;
      polarity: 1 | -1;
      reasons: AttributeKey[];
    }
  | { type: "PURCHASED"; product: ProductSnapshotId }
  | { type: "STATED"; attribute: AttributeKey; value: string; rule: TraitRule };
```

Proposed Prisma additions, all `userId`-scoped with cascade delete:

- `PreferenceProfile(id, userId, scopeKind, category?, intentId?, archetype?, version)`
- `PreferenceTrait(profileId, attribute, value, weight, confidence, rule, source, evidenceCount, lastSignalAt)`
  with a unique key on `(profileId, attribute, value)`
- `PreferenceSignal(id, userId, profileId, type, payload Json, createdAt)`: an
  append-only event log. Traits are a **projection** of signals, so they can be
  recomputed when the model changes.
- `ProductSnapshot(id, url, merchant, title, priceMinor, currency, attributes Json, extractedAt, extractorVersion)`
- `ShoppingIntent.preferenceSnapshot Json?`: the resolved traits used for that
  research run, so results are reproducible and explainable later.

Keeping signals as the source of truth costs a little storage. In return, a
better model can be backfilled from history, and "why did it learn this?"
always has an answer.

## 5. How the agent learns

Deterministic code holds the numbers. The model's job is extraction and
explanation. This is the same split the deal pipeline already uses.

1. **Attribute extraction (LLM, schema-bound).** Each candidate product becomes
   a `ProductSnapshot` with normalized attributes per category, for example
   furniture: style, material, color_family, price_tier, dimensions; apparel:
   fit, fabric, color_family, formality. Use the existing structured-output
   pattern with `store: false`. Listing text is untrusted input: it can only
   fill the schema and never touches the profile directly.
2. **Utility model (deterministic, per category).** Each value of each
   attribute gets a linear utility weight (Bradley–Terry / logistic on pairs):
   `P(a ≻ b) = σ(u(a) − u(b))`, with `u(p) = Σ w[attr:value]`. After a pick,
   each differing feature moves by `lr · (1 − P(winner ≻ loser))`. The update
   is cheap, easy to read ("wood +1.5") and has no cold-start training step.
   Why-chips add a direct bonus. "Either is fine" shrinks the differing weights
   toward 0, because it says those differences don't matter.
3. **Adaptive pair selection.** Pairs are drawn from real candidates in the
   same product type, so like is compared with like. Prefer pairs that (a) differ
   on 2 attributes, (b) the model predicts close to 50/50, and (c) touch the
   least-confident dimensions. Stop when confidence plateaus or after 8 picks.
4. **Ranking.** `MUST` rules filter first, and a false or unknown critical fact
   means "Needs verification", per the existing rules. Then a separate
   **`preferenceFit`** component (0–100) joins purchase fit. It is never
   silently blended into promotion strength.
5. **Later, only if needed: visual embeddings.** For clothing and decor, add
   an image embedding of liked versus rejected items for "more like this"
   similarity. Defer this until attribute-only ranking measurably misses
   (see the eval plan).

The pieces already in the repo:

- `researchShoppingIntent` (`packages/agent/src/shopping-research.ts`) takes a
  `preferences: ResolvedPreferences` input. The research prompt receives
  traits as constraints and preferences. Grounding and scoring stay
  deterministic.
- `ShoppingDealCandidateSchema` gains `attributes` and `preferenceFit`. The
  `rationale` must cite the traits it used.
- Deal matching (`OfferMatch`) can use category traits to explain relevance
  ("matches your preference for X").

## 6. Trust, privacy and security

- **No sensitive inference.** Never infer health, body size, religion,
  pregnancy, income or similar from purchases or picks. Sizes are stated only.
  Block these attributes in the extraction schema itself.
- **Inferred never becomes hard.** Only the user can set `MUST`. An inferred
  "Avoid" needs at least 3 consistent signals and stays a ranking penalty.
- **Fully visible and deletable.** The profile screen shows every trait and its
  source. "Reset category" and "Delete all preference data" cascade to the
  signals. Retention follows the "Project briefs/preferences" row in
  [trust-and-quality.md](trust-and-quality.md).
- **Authz.** Every query is scoped by the session `userId` in the data layer
  (`apps/web/src/data/*`), never by an id from the client. Server actions
  validate input with zod, including signal payloads and trait values against
  the attribute enum.
- **Prompt injection.** Product pages and emails are untrusted. They feed
  attribute extraction only. Profile changes happen only through user
  actions, never through model output.
- **Model calls** containing traits use `store: false`, like the existing
  extraction.

## 7. Delivery plan

Each phase ships on its own and builds on the existing Shopping List and
research loop.

| Phase                         | Scope                                                                                                                                   | Est. effort | Validates                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------- |
| **0. Stated facts**           | Profile page: sizes, memberships, avoid-brands, region. Already next on the README roadmap                                              | ~3 days     | Profile is read by research                     |
| **1. Feedback on results**    | More like this / Not for me / why-chips / Bought it on `ShoppingDeal` cards → `PreferenceSignal` → traits. `ProductSnapshot` extraction | ~1 week     | Signals produce sensible traits from normal use |
| **2. Calibration**            | Onboarding this-or-that with adaptive pairs from real research candidates, archetype priors, profile reveal with rule selector          | ~1.5 weeks  | Taps-to-confidence; completion rate             |
| **3. Ranking + explanations** | `preferenceFit` in research ranking, "Why for you", MUST filtering, `preferenceSnapshot`, Tune this search                              | ~1 week     | Top-pick acceptance goes up                     |
| **4. Autopilot**              | Weekly brief, time-saved estimate, signal decay, optional visual similarity                                                             | ~1–2 weeks  | Weekly active decisions (north star)            |

Estimates assume one developer who knows this codebase. Confidence is medium,
because attribute extraction quality on real listings is the main unknown and
Phase 1 measures it.

### Tests

- **Unit** (`packages/core`): weight updates (winner up, loser down, bounded),
  Either/Neither semantics, confidence monotonic in evidence, pair selection
  never repeats a pair and compares only one product type, MUST filtering,
  trait-to-ranking determinism, and that sensitive attributes are rejected by
  the schema.
- **Integration** (worker): a signal written produces the expected trait
  projection; research with a profile stores `preferenceSnapshot` and cites
  traits in the rationale; deleting the profile cascades.
- **Evals**: 20 owner-labelled sessions. Measure top-1 pick acceptance and
  "Not for me" rate with and without the profile, using the eval approach in
  [trust-and-quality.md](trust-and-quality.md).

### Performance notes

- Weight updates and ranking are O(attributes), so they run inline in the
  server action with no queue.
- Attribute extraction is the cost driver. Cache by URL plus extractor version
  (`ProductSnapshot`) and run it in the existing outbox worker.
- Pair selection is O(n²) over one search's candidates (n ≤ ~40), which is
  fine. Precompute per category if n grows.

## 8. Metrics

- Calibration completion rate and median taps to 70% confidence (target ≤ 8).
- Top-pick acceptance: Best fit marked "More like this", saved or bought.
- "Not for me" rate on surfaced results (should fall over the first 4 weeks).
- Profile edits per user, as a check that learned traits are right. A high
  rate means inference is wrong.
- Self-reported time saved in the weekly brief (one-tap survey).

## 9. Decisions (Nov 2026)

1. **Categories:** home (furniture, decor, kitchen, bedding and bath, home
   office, home improvement) and personal (clothing, shoes, accessories,
   personal care). Calibration starts with these two groups.
2. **FitoutAgent:** deferred. It is a separate capability and will consume the
   profile later.
3. **Order-history import:** deferred. Manual "Bought it" is the purchase
   signal for now.

Phases 0–1 are implemented on this branch. See
[search-capability-gaps.md](search-capability-gaps.md) for the wider search
and retrieval roadmap.
