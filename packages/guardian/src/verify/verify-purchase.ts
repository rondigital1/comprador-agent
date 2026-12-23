import { isIP } from "node:net";

import { bestCardForPurchase } from "../cards/rewards";
import type { CardsConfig } from "../cards/schema";
import {
  type DecisionLog,
  type DecisionRecord,
  hashInputs,
} from "./decision-log";
import { extractProductFacts } from "./extract";
import {
  checkUrlShape,
  type FetchedDocument,
  FetchRefusedError,
} from "./fetch-page";
import { isComparable, matchOffer } from "./identity";
import {
  checkSale,
  itemKeyFor,
  type PriceHistory,
  type PriceObservation,
} from "./price-log";
import {
  type CardPick,
  decide,
  type PolicyRules,
  type Verdict,
} from "./policy";
import type { FetchJson, OfferSource, SourceResult } from "./sources";
import { hostOf, untrustedText } from "./text";
import {
  type DomainAge,
  type DomainAgeLookup,
  findKnownStore,
  KNOWN_STORES,
  type KnownStore,
  lookAlikeOf,
  onlyRiskyPayment,
  platformOf,
  registrableDomain,
  sameBrandOtherCountry,
} from "./trust";
import type { Condition, ProductFacts, SourceRef, StoreOffer } from "./types";

/**
 * verify_purchase, end to end. The steps run in a fixed order and each one
 * hands typed data to the next:
 *
 *   URL check -> read page -> extract facts (no LLM) -> look up the same item
 *   elsewhere -> store trust -> your price history -> best card per store ->
 *   policy engine -> append to price log and decision log.
 *
 * Everything with side effects (network, files, clock) comes in through
 * `VerifyDeps`, so tests run the real pipeline against fixtures.
 */

export type VerifyRequest = {
  url: string;
  /** The item price you see, per unit, before tax and shipping, in cents. */
  priceSeenMinor: number;
  quantity: number;
  expected: {
    condition: Condition;
    gtin?: string;
    mpn?: string;
    variant?: string;
    seller?: string;
  };
  taxRatePct: number | null;
};

export type VerifyDeps = {
  fetchHtml: (url: string) => Promise<FetchedDocument>;
  fetchJson: FetchJson;
  sources: OfferSource[];
  priceHistory: PriceHistory;
  decisionLog: DecisionLog;
  domainAge: DomainAgeLookup;
  /** Your card config. Null or a throw means the card step is skipped and the verdict says so. */
  loadCards: () => Promise<CardsConfig | null>;
  today: () => string;
  now: () => Date;
  knownStores?: KnownStore[];
  rules?: PolicyRules;
  log?: (message: string) => void;
};

export type VerifyResult = {
  verdict: Verdict;
  decision: Pick<DecisionRecord, "seq" | "hash"> | null;
  sources: SourceRef[];
};

/** Merges the built-in store list with the merchants in your card config. */
function storesWith(
  config: CardsConfig | null,
  base: KnownStore[],
): KnownStore[] {
  if (!config) return base;
  const extra = config.merchants
    .filter((merchant) => merchant.domains.length > 0)
    .map((merchant) => ({
      name: merchant.names[0]!,
      domains: merchant.domains,
    }));
  return [...base, ...extra];
}

export async function verifyPurchase(
  request: VerifyRequest,
  deps: VerifyDeps,
): Promise<VerifyResult> {
  const log = deps.log ?? ((message: string) => console.error(message));
  const url = checkUrlShape(request.url).toString();
  const host = hostOf(url)!;
  const now = deps.now();

  let cards: CardsConfig | null = null;
  let cardsNote: string | null = null;
  try {
    cards = await deps.loadCards();
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    cardsNote = "Best card: the card config couldn't be loaded.";
  }
  if (cards?.example) {
    cardsNote = "Best card: using the example card list, not your real cards.";
  } else if (!cards && !cardsNote) {
    cardsNote = "Best card: no card config, so card rewards weren't counted.";
  }
  const stores = storesWith(cards, deps.knownStores ?? KNOWN_STORES);
  const pageOutcome = await deps.fetchHtml(url).then(
    (doc) => ({ doc: doc as typeof doc | null, error: null as string | null }),
    (error: unknown) => ({
      doc: null,
      error:
        error instanceof FetchRefusedError
          ? error.message
          : "the page couldn't be loaded",
    }),
  );

  // Affiliate and short links redirect to the real store. Judge the store by
  // where the page actually is, but accept a jump to another domain only when
  // it lands on a store we know.
  let pageUrl = url;
  let redirectNote: string | null = null;
  if (pageOutcome.doc) {
    const finalHost = hostOf(pageOutcome.doc.url);
    if (finalHost && registrableDomain(finalHost) !== registrableDomain(host)) {
      const landedOn = findKnownStore(finalHost, null, stores);
      if (landedOn) {
        pageUrl = pageOutcome.doc.url;
        redirectNote = `The link redirected to ${landedOn.name} (${finalHost}); I checked that page.`;
      } else {
        pageOutcome.error = `the link redirected to ${untrustedText(finalHost, 80)}`;
        pageOutcome.doc = null;
      }
    }
  }
  const pageHost = hostOf(pageUrl)!;
  const bareHost = pageHost.replace(/^\[|\]$/g, "");
  const ipHost = isIP(bareHost) !== 0;
  const known = ipHost ? null : findKnownStore(pageHost, null, stores);
  const lookAlike = known || ipHost ? null : lookAlikeOf(pageHost, stores);
  const otherCountry =
    known || lookAlike || ipHost
      ? null
      : sameBrandOtherCountry(pageHost, stores);
  const platform = platformOf(pageHost);
  const domainAge =
    known || lookAlike || otherCountry || platform || ipHost
      ? null
      : await deps.domainAge
          .lookup(registrableDomain(pageHost), deps.fetchJson)
          .catch(() => null);

  const page: ProductFacts | null = pageOutcome.doc
    ? extractProductFacts(
        pageOutcome.doc.body,
        pageUrl,
        pageOutcome.doc.fetchedAt,
        {
          preferPriceMinor: request.priceSeenMinor,
        },
      )
    : null;

  // On an ambiguous page the identifiers may belong to a related product, so
  // search only by what you gave.
  const trustIds = page !== null && !page.ambiguousProduct;
  const query = {
    gtin: (trustIds ? page.gtin : null) ?? request.expected.gtin ?? null,
    mpn: (trustIds ? page.mpn : null) ?? request.expected.mpn ?? null,
    brand: page?.brand ?? null,
    title: page?.title ?? null,
  };
  const sourceResults: SourceResult[] =
    query.gtin || query.mpn || query.title
      ? await Promise.all(
          deps.sources.map((source) =>
            source
              .findOffers(query, deps.fetchJson)
              .catch((): SourceResult => ({
                source: source.name,
                status: "error",
                offers: [],
                message: "The price source failed.",
              })),
          ),
        )
      : deps.sources.map((source) => ({
          source: source.name,
          status: "no_results" as const,
          offers: [],
          message: "Nothing to search by.",
        }));
  const offers: StoreOffer[] = sourceResults.flatMap((result) => result.offers);

  const itemKey = itemKeyFor(
    (trustIds ? page.gtin : null) ?? request.expected.gtin ?? null,
    pageUrl,
  );
  let history: PriceObservation[] = [];
  try {
    history = await deps.priceHistory.read(itemKey);
  } catch (error) {
    log(
      `price log read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const sale = page
    ? checkSale({
        history,
        priceMinor: request.priceSeenMinor,
        claimedWasPriceMinor: page.claimedWasPriceMinor,
        condition: request.expected.condition,
        host: pageHost,
        now,
      })
    : null;

  const asOf = deps.today();
  const bestCard = (merchant: string, amountMinor: number): CardPick | null => {
    if (!cards || amountMinor <= 0) return null;
    try {
      const result = bestCardForPurchase(cards, {
        merchant,
        amountMinor,
        channel: "online",
        asOf,
      });
      return result.best
        ? {
            cardName: result.best.cardName,
            valueMinor: result.best.valueMinor,
            effectiveReturnPct: result.best.effectiveReturnPct,
          }
        : null;
    } catch {
      return null;
    }
  };

  const verdict = decide({
    request: { ...request, url: pageUrl },
    host: pageHost,
    page,
    pageError: pageOutcome.error,
    offers,
    sources: sourceResults.map(({ source, status, message }) => ({
      source,
      status,
      message,
    })),
    sale,
    store: {
      known,
      lookAlike,
      otherCountry,
      platform,
      ipHost,
      domainAge,
      onlyRiskyPayment: page
        ? onlyRiskyPayment(page.acceptedPaymentMethods)
        : false,
    },
    isTrustedStore: (offer) =>
      findKnownStore(offer.host, offer.storeName, stores) !== null &&
      !(offer.host && lookAlikeOf(offer.host, stores)),
    bestCard,
    now,
    rules: deps.rules,
  });
  if (cardsNote) verdict.notChecked.unshift(cardsNote);
  if (redirectNote)
    verdict.reasons.push({
      code: "redirected",
      severity: "info",
      message: redirectNote,
    });

  const isTrusted = (offer: StoreOffer) =>
    findKnownStore(offer.host, offer.storeName, stores) !== null &&
    !(offer.host && lookAlikeOf(offer.host, stores));

  // Record what was seen, after deciding, so this check never counts as its own history.
  const observations: PriceObservation[] = [];
  // An unverified store's own price stays out too: a scam shop's fake low
  // price shouldn't become your "usual" price.
  if (page && verdict.decision !== "block" && verdict.storeVerified) {
    observations.push({
      at: now.toISOString(),
      itemKey,
      host: pageHost,
      storeName: verdict.here.storeName,
      priceMinor: page.priceMinor ?? request.priceSeenMinor,
      condition: page.condition,
      origin: "page",
    });
    for (const offer of offers) {
      // Only trusted stores feed your history, so a junk listing can't drag
      // the "usual price" down.
      if (isTrusted(offer) && isComparable(matchOffer(page, offer).strength)) {
        observations.push({
          at: offer.source.observedAt,
          itemKey,
          host: offer.host,
          storeName: offer.storeName,
          priceMinor: offer.priceMinor,
          condition: offer.condition,
          origin: "offer",
        });
      }
    }
  }
  try {
    await deps.priceHistory.append(observations);
  } catch (error) {
    log(
      `price log write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const sources: SourceRef[] = [
    ...(page ? [page.source] : []),
    ...offers.map((offer) => offer.source),
    ...(domainAge ? [{ kind: "rdap", observedAt: domainAge.observedAt }] : []),
  ];

  let decision: VerifyResult["decision"] = null;
  try {
    const record = await deps.decisionLog.append({
      at: now.toISOString(),
      url: pageUrl,
      decision: verdict.decision,
      confidence: verdict.confidence,
      reasonCodes: verdict.reasons.map((reason) => reason.code),
      policyVersion: verdict.policyVersion,
      inputHash: hashInputs({
        request,
        page,
        offers,
        sale,
        domainAge,
        known: known?.name ?? null,
      }),
      sources: sources.slice(0, 50),
    });
    decision = { seq: record.seq, hash: record.hash };
  } catch (error) {
    log(
      `decision log write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { verdict, decision, sources };
}
