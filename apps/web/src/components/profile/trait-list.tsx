"use client";

import { RotateCcwIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { resetGroup, updateTraitRule } from "@/app/(dashboard)/profile/actions";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

export type TraitView = {
  id: string;
  attributeLabel: string;
  valueLabel: string;
  /** Mid-sentence wording, e.g. "mid-range prices". */
  phrase: string;
  liked: boolean;
  confidence: number;
  evidenceCount: number;
  rule: "PREFER" | "MUST" | "IGNORE";
  source: "STATED" | "INFERRED";
};

const RULE_LABELS = {
  PREFER: "Prefer",
  MUST: "Must have",
  IGNORE: "Ignore",
} as const;

function TraitRow({ trait }: { trait: TraitView }) {
  const [rule, setRule] = useState(trait.rule);
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();
  const selectId = `trait-rule-${trait.id}`;

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">
          <span className={cn(!trait.liked && "text-destructive")}>
            {trait.liked ? "Likes" : "Avoids"}
          </span>{" "}
          {trait.phrase}
        </p>
        <p className="text-xs text-muted-foreground">
          {trait.attributeLabel} ·{" "}
          {rule === "PREFER"
            ? `learned from ${trait.evidenceCount} ${trait.evidenceCount === 1 ? "signal" : "signals"}`
            : "rule you set"}
          {error ? " · couldn't save, try again" : null}
        </p>
      </div>
      <NativeSelect
        id={selectId}
        size="sm"
        value={rule}
        disabled={pending}
        aria-label={`Rule for ${trait.valueLabel}`}
        onChange={(event) => {
          const next = event.target.value as TraitView["rule"];
          const previous = rule;
          setRule(next);
          setError(false);
          startTransition(async () => {
            try {
              await updateTraitRule(trait.id, next);
            } catch {
              setRule(previous);
              setError(true);
            }
          });
        }}
      >
        {(Object.keys(RULE_LABELS) as Array<keyof typeof RULE_LABELS>).map(
          (value) => (
            <NativeSelectOption key={value} value={value}>
              {trait.liked || value !== "MUST"
                ? RULE_LABELS[value]
                : "Must avoid"}
            </NativeSelectOption>
          ),
        )}
      </NativeSelect>
      <div
        className="col-span-2 h-1 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={`Confidence for ${trait.valueLabel}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(trait.confidence * 100)}
      >
        <div
          className={cn(
            "h-full rounded-full",
            trait.liked ? "bg-primary" : "bg-destructive/70",
            rule === "IGNORE" && "opacity-30",
          )}
          style={{ width: `${Math.max(4, trait.confidence * 100)}%` }}
        />
      </div>
    </li>
  );
}

export function TraitList({
  group,
  title,
  traits,
  signalCount,
}: {
  group: "HOME" | "PERSONAL";
  title: string;
  traits: TraitView[];
  signalCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);

  return (
    <section aria-labelledby={`traits-${group}`} className="min-w-0">
      <div className="flex items-baseline justify-between gap-3">
        <h3
          id={`traits-${group}`}
          className="font-heading text-lg font-semibold"
        >
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">
          {signalCount} {signalCount === 1 ? "signal" : "signals"}
        </p>
      </div>
      {traits.length > 0 ? (
        <ul className="mt-2 divide-y border-y">
          {traits.map((trait) => (
            <TraitRow key={trait.id} trait={trait} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 border-y py-6 text-sm text-muted-foreground">
          Nothing learned yet. Use <b>More like this</b>, <b>Not for me</b>, or{" "}
          <b>Bought it</b> on options in your shopping list.
        </p>
      )}
      {signalCount > 0 || traits.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <span className="text-xs text-muted-foreground">
                Forget everything learned for {title.toLowerCase()}?
              </span>
              <Button
                size="xs"
                variant="destructive"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    try {
                      await resetGroup(group);
                    } finally {
                      setConfirming(false);
                    }
                  })
                }
              >
                Yes, reset
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setConfirming(true)}
            >
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
              Reset {title.toLowerCase()}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}
