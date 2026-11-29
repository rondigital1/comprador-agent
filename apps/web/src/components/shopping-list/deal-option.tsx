import {
  ATTRIBUTE_LABELS,
  ProductAttributesSchema,
  attributeValueLabel,
  productFeatures,
} from "@casero/core";
import {
  ArrowUpRightIcon,
  BadgeCheckIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  SparklesIcon,
} from "lucide-react";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ShoppingListItem } from "@/data/shopping-list";

import { DealFeedback, type ReasonOption } from "./deal-feedback";
import { DealImage } from "./deal-image";

type Deal = ShoppingListItem["deals"][number];

const formatMoney = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);

/** Attributes the option states, offered as "what mattered?" reasons. */
const reasonOptions = (attributes: unknown): ReasonOption[] => {
  const parsed = ProductAttributesSchema.safeParse(attributes);
  if (!parsed.success) return [];
  return productFeatures(parsed.data).map(({ attribute, value }) => ({
    attribute,
    label:
      attribute === "price_tier"
        ? ATTRIBUTE_LABELS.price_tier
        : attributeValueLabel(attribute, value),
  }));
};

const OtherOffersSchema = z
  .array(
    z.object({
      seller: z.string(),
      domain: z.string().nullable(),
      priceMinor: z.number().int(),
      url: z.string().url(),
      trust: z.enum(["TRUSTED", "STANDARD", "UNVERIFIED"]),
    }),
  )
  .catch([]);

const VERIFICATION_LABEL: Record<Deal["priceVerification"], string> = {
  SOURCE_API: "Live price from the store",
  MERCHANT_PAGE: "Price confirmed on the store's page",
  INDICATIVE: "Indexed price; confirm on the store's page",
  MODEL_READ: "Price read from search; confirm on the store's page",
};

const minutesAgo = (date: Date | null) => {
  if (!date) return null;
  const minutes = Math.max(
    0,
    Math.round((Date.now() - date.getTime()) / 60_000),
  );
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
};

const fitLabel = (fit: number) =>
  fit >= 65 ? "Fits you" : fit >= 40 ? "Partial fit" : "Weak fit";

export function DealOption({
  deal,
  best,
  membershipHeld,
}: {
  deal: Deal;
  best: boolean;
  membershipHeld: boolean;
}) {
  const saving =
    deal.listPriceMinor && deal.listPriceMinor > deal.priceMinor
      ? deal.listPriceMinor - deal.priceMinor
      : null;
  const otherOffers = OtherOffersSchema.parse(deal.otherOffers ?? []);
  const checked = minutesAgo(deal.priceCheckedAt);
  const stale = deal.priceState !== "fresh";
  return (
    <div className="group/deal grid gap-3 py-4 transition-colors sm:grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:items-start">
      <div className="hidden size-18 overflow-hidden rounded-lg border bg-muted sm:block">
        <DealImage src={deal.imageUrl} />
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {best ? <Badge>Top pick</Badge> : null}
          <Badge variant="outline">
            {deal.matchQuality.toLowerCase()} match
          </Badge>
          {deal.trust === "TRUSTED" ? (
            <Badge variant="outline" title={deal.trustReasons.join(" · ")}>
              <BadgeCheckIcon aria-hidden="true" />
              Trusted seller
            </Badge>
          ) : deal.trust === "UNVERIFIED" ? (
            <Badge variant="destructive" title={deal.trustReasons.join(" · ")}>
              <CircleAlertIcon aria-hidden="true" />
              Unverified seller
            </Badge>
          ) : null}
          {deal.membershipRequired ? (
            <Badge variant="secondary">
              <LockKeyholeIcon aria-hidden="true" />
              {deal.membershipProgram ?? "Membership required"}
              {membershipHeld ? " · you're a member" : null}
            </Badge>
          ) : null}
          {deal.preferenceFit !== null ? (
            <Badge
              variant="outline"
              title="How well this matches your profile, 0 to 100"
            >
              <SparklesIcon aria-hidden="true" />
              {fitLabel(deal.preferenceFit)} · {deal.preferenceFit}
            </Badge>
          ) : null}
        </div>
        <h3 className="mt-2 text-sm font-medium">
          <a
            href={deal.url}
            target="_blank"
            rel="noreferrer"
            className="line-clamp-2 underline-offset-4 hover:underline"
          >
            {deal.title}
          </a>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Sold by{" "}
          <span className="text-foreground">
            {deal.merchantName.length > 40
              ? `${deal.merchantName.slice(0, 38)}…`
              : deal.merchantName}
          </span>
          {deal.sellerDomain &&
          deal.sellerDomain !== deal.merchantName.toLowerCase()
            ? ` (${deal.sellerDomain})`
            : null}{" "}
          · via {deal.sourceTitle}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{deal.rationale}</p>
        {deal.trust === "UNVERIFIED" && deal.trustReasons.length > 0 ? (
          <p className="mt-1 text-xs text-destructive">
            {deal.trustReasons.join(" · ")}
          </p>
        ) : null}
        {deal.preferenceReasons.length > 0 ? (
          <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {deal.preferenceReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {otherOffers.length > 0 ? (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Also at{" "}
            {otherOffers.map((offer, index) => (
              <span key={offer.url}>
                {index > 0 ? ", " : null}
                <a
                  href={offer.url}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-4"
                >
                  {offer.seller}
                </a>{" "}
                {formatMoney(offer.priceMinor, deal.currency)}
              </span>
            ))}
          </p>
        ) : null}
        <DealFeedback
          dealId={deal.id}
          initial={deal.feedback}
          reasonOptions={reasonOptions(deal.attributes)}
        />
      </div>
      <div className="flex items-start justify-between gap-4 sm:flex-col sm:items-end">
        <div className="text-left sm:text-right">
          <p
            className={
              stale
                ? "font-heading text-lg font-semibold text-muted-foreground tabular-nums"
                : "font-heading text-lg font-semibold tabular-nums"
            }
          >
            {formatMoney(deal.priceMinor, deal.currency)}
          </p>
          {saving && !stale ? (
            <p className="text-xs text-muted-foreground">
              {formatMoney(saving, deal.currency)} below list price
            </p>
          ) : null}
          {deal.shippingCostMinor !== null ? (
            <p className="text-xs text-muted-foreground">
              {deal.shippingCostMinor === 0
                ? "Free shipping"
                : `+ ${formatMoney(deal.shippingCostMinor, deal.currency)} shipping`}
            </p>
          ) : null}
          <p className="mt-1 max-w-48 text-xs text-muted-foreground">
            {deal.priceState === "refreshing" ? (
              <span className="inline-flex items-center gap-1">
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="size-3 animate-spin"
                />
                Re-checking price…
              </span>
            ) : deal.priceState === "unconfirmed" ? (
              `Couldn't re-check${checked ? ` (last ${checked})` : ""}; confirm on the store's page`
            ) : (
              `${VERIFICATION_LABEL[deal.priceVerification]}${checked ? ` · ${checked}` : ""}`
            )}
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <a href={deal.url} target="_blank" rel="noreferrer">
            View at{" "}
            {deal.merchantName.length > 18 ? "store" : deal.merchantName}{" "}
            <ArrowUpRightIcon data-icon="inline-end" />
          </a>
        </Button>
      </div>
    </div>
  );
}
