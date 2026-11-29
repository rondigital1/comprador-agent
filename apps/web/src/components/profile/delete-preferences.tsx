"use client";

import { Trash2Icon } from "lucide-react";
import { useState, useTransition } from "react";

import { deleteAllPreferences } from "@/app/(dashboard)/profile/actions";
import { Button } from "@/components/ui/button";

export function DeletePreferences() {
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  if (done) {
    return (
      <p aria-live="polite" className="text-sm text-muted-foreground">
        All preference data was deleted.
      </p>
    );
  }

  return confirming ? (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm">
        Delete sizes, memberships, brands, learned taste, and option feedback?
      </span>
      <Button
        variant="destructive"
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            try {
              setFailed(false);
              await deleteAllPreferences();
              setDone(true);
            } catch {
              setFailed(true);
            }
          })
        }
      >
        {pending ? "Deleting…" : "Delete everything"}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
      {failed ? (
        <span aria-live="polite" className="text-sm text-destructive">
          Couldn&apos;t delete. Try again.
        </span>
      ) : null}
    </div>
  ) : (
    <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
      <Trash2Icon data-icon="inline-start" aria-hidden="true" />
      Delete all preference data
    </Button>
  );
}
