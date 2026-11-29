"use client";

import { ShoppingBagIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { setDealFeedback } from "@/app/(dashboard)/watchlist/actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Feedback = "MORE_LIKE_THIS" | "NOT_FOR_ME" | "PURCHASED";

const OPTIONS: Array<{
  value: Feedback;
  label: string;
  icon: typeof ThumbsUpIcon;
}> = [
  { value: "MORE_LIKE_THIS", label: "More like this", icon: ThumbsUpIcon },
  { value: "NOT_FOR_ME", label: "Not for me", icon: ThumbsDownIcon },
  { value: "PURCHASED", label: "Bought it", icon: ShoppingBagIcon },
];

export type ReasonOption = { attribute: string; label: string };

export function DealFeedback({
  dealId,
  initial,
  reasonOptions,
}: {
  dealId: string;
  initial: Feedback | null;
  /** Attributes this option actually states; offered as "what mattered". */
  reasonOptions: ReasonOption[];
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(initial);
  const [reasons, setReasons] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  const submit = (next: Feedback | null, nextReasons: string[]) => {
    const previous = { feedback, reasons };
    setFeedback(next);
    setReasons(nextReasons);
    startTransition(async () => {
      try {
        const { learned } = await setDealFeedback(dealId, next, nextReasons);
        setMessage(
          next === null
            ? "Feedback removed."
            : learned
              ? "Got it. Your profile has been updated."
              : "Saved. This option had no product details to learn from.",
        );
      } catch {
        setFeedback(previous.feedback);
        setReasons(previous.reasons);
        setMessage("Couldn't save that. Try again.");
      }
    });
  };

  const askWhy =
    (feedback === "MORE_LIKE_THIS" || feedback === "NOT_FOR_ME") &&
    reasonOptions.length > 0;

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label="Tell Casero about this option"
      >
        {OPTIONS.map(({ value, label, icon: Icon }) => {
          const active = feedback === value;
          return (
            <Button
              key={value}
              type="button"
              size="xs"
              variant={active ? "secondary" : "ghost"}
              aria-pressed={active}
              disabled={pending}
              onClick={() => submit(active ? null : value, [])}
            >
              <Icon data-icon="inline-start" aria-hidden="true" />
              {label}
            </Button>
          );
        })}
      </div>
      {askWhy ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">What mattered?</span>
          {reasonOptions.map(({ attribute, label }) => {
            const selected = reasons.includes(attribute);
            return (
              <button
                key={attribute}
                type="button"
                aria-pressed={selected}
                disabled={pending}
                onClick={() =>
                  submit(
                    feedback,
                    selected
                      ? reasons.filter((reason) => reason !== attribute)
                      : [...reasons, attribute],
                  )
                }
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                  selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "hover:bg-muted",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
      <p aria-live="polite" className="min-h-4 text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}
