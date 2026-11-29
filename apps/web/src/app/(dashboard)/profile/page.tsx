import { ShieldCheckIcon } from "lucide-react";
import type { Metadata } from "next";

import { DeletePreferences } from "@/components/profile/delete-preferences";
import { FactsForm } from "@/components/profile/facts-form";
import { TraitList } from "@/components/profile/trait-list";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { getProfile } from "@/data/profile";
import { requireUserId } from "@/lib/session";

export const metadata: Metadata = {
  title: "Profile",
};

export default async function ProfilePage() {
  const userId = await requireUserId();
  const { facts, traits, signals } = await getProfile(userId);

  return (
    <div className="flex flex-col gap-10">
      <header>
        <p className="mb-2 text-sm font-medium text-muted-foreground">
          Profile
        </p>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">
          What Casero knows about you
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
          The facts you enter here and the taste Casero learns from your
          feedback shape every search. You can see, change, or delete all of it.
        </p>
      </header>

      <section aria-labelledby="facts-heading" className="flex flex-col gap-5">
        <div>
          <h2
            id="facts-heading"
            className="font-heading text-2xl font-semibold"
          >
            About you
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Things Casero asks for directly instead of guessing.
          </p>
        </div>
        <FactsForm facts={facts} />
      </section>

      <Separator />

      <section aria-labelledby="taste-heading" className="flex flex-col gap-5">
        <div>
          <h2
            id="taste-heading"
            className="font-heading text-2xl font-semibold"
          >
            Learned taste
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Learned traits only change the order of results. Set one to{" "}
            <b>Must have</b> to make it a rule that filters results, or{" "}
            <b>Ignore</b> to stop it affecting anything.
          </p>
        </div>
        <div className="grid gap-8 lg:grid-cols-2">
          <TraitList
            group="HOME"
            title="Home"
            traits={traits.HOME}
            signalCount={signals.HOME}
          />
          <TraitList
            group="PERSONAL"
            title="Personal"
            traits={traits.PERSONAL}
            signalCount={signals.PERSONAL}
          />
        </div>
      </section>

      <Separator />

      <section
        aria-labelledby="privacy-heading"
        className="flex flex-col gap-4"
      >
        <h2
          id="privacy-heading"
          className="font-heading text-2xl font-semibold"
        >
          Your data
        </h2>
        <Alert>
          <ShieldCheckIcon aria-hidden="true" />
          <AlertTitle>What Casero never infers</AlertTitle>
          <AlertDescription>
            Learning is limited to style, material, colour, fit, price tier, and
            brand. Sizes come only from you. Nothing about health, body,
            beliefs, or income is inferred from what you look at or buy.
          </AlertDescription>
        </Alert>
        <div>
          <DeletePreferences />
        </div>
      </section>
    </div>
  );
}
