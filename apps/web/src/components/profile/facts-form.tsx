"use client";

import { TOP_SIZES, type ShopperFacts } from "@casero/core";
import { LoaderCircleIcon, SaveIcon } from "lucide-react";
import { useActionState } from "react";

import {
  saveProfile,
  type ProfileFormState,
} from "@/app/(dashboard)/profile/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { ProfileFormField } from "@/data/profile-form";

const initialState: ProfileFormState = { status: "idle", message: "" };

export function FactsForm({ facts }: { facts: ShopperFacts }) {
  const [state, formAction, pending] = useActionState(
    saveProfile,
    initialState,
  );
  const errorFor = (field: ProfileFormField) =>
    state.errors?.[field]?.map((message) => ({ message }));
  const invalid = (field: ProfileFormField) => Boolean(state.errors?.[field]);
  // React resets uncontrolled fields to their defaults after an action, so a
  // rejected submission must feed the user's input back in as the default.
  const initial = (name: string, saved: string | number | null) =>
    state.status === "error" && state.values
      ? (state.values[name] ?? "")
      : (saved ?? "");

  return (
    <form action={formAction} className="flex flex-col gap-8">
      <FieldSet>
        <FieldLegend>Sizes</FieldLegend>
        <FieldDescription>
          Used for clothing and shoes. Casero never guesses these.
        </FieldDescription>
        <FieldGroup className="grid gap-4 sm:grid-cols-4">
          <Field data-invalid={invalid("top")}>
            <FieldLabel htmlFor="profile-top">Tops</FieldLabel>
            <NativeSelect
              id="profile-top"
              name="top"
              defaultValue={initial("top", facts.sizes.top)}
              className="w-full"
            >
              <NativeSelectOption value="">Not set</NativeSelectOption>
              {TOP_SIZES.map((size) => (
                <NativeSelectOption key={size} value={size}>
                  {size}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldError errors={errorFor("top")} />
          </Field>
          <Field data-invalid={invalid("waistInches")}>
            <FieldLabel htmlFor="profile-waist">Waist (in)</FieldLabel>
            <Input
              id="profile-waist"
              name="waistInches"
              inputMode="numeric"
              placeholder="32"
              defaultValue={initial("waistInches", facts.sizes.waistInches)}
              aria-invalid={invalid("waistInches") || undefined}
            />
            <FieldError errors={errorFor("waistInches")} />
          </Field>
          <Field data-invalid={invalid("inseamInches")}>
            <FieldLabel htmlFor="profile-inseam">Inseam (in)</FieldLabel>
            <Input
              id="profile-inseam"
              name="inseamInches"
              inputMode="numeric"
              placeholder="30"
              defaultValue={initial("inseamInches", facts.sizes.inseamInches)}
              aria-invalid={invalid("inseamInches") || undefined}
            />
            <FieldError errors={errorFor("inseamInches")} />
          </Field>
          <Field data-invalid={invalid("shoeUs")}>
            <FieldLabel htmlFor="profile-shoe">Shoe (US)</FieldLabel>
            <Input
              id="profile-shoe"
              name="shoeUs"
              inputMode="decimal"
              placeholder="10.5"
              defaultValue={initial("shoeUs", facts.sizes.shoeUs)}
              aria-invalid={invalid("shoeUs") || undefined}
            />
            <FieldError errors={errorFor("shoeUs")} />
          </Field>
        </FieldGroup>
      </FieldSet>

      <FieldSet>
        <FieldLegend>Stores and brands</FieldLegend>
        <FieldDescription>Separate names with commas.</FieldDescription>
        <FieldGroup className="gap-4">
          <Field data-invalid={invalid("memberships")}>
            <FieldLabel htmlFor="profile-memberships">
              Memberships you hold
            </FieldLabel>
            <Input
              id="profile-memberships"
              name="memberships"
              placeholder="Costco, Amazon Prime, REI Co-op"
              defaultValue={initial(
                "memberships",
                facts.memberships.join(", "),
              )}
              aria-invalid={invalid("memberships") || undefined}
            />
            <FieldDescription>
              Member-only prices from these programs rank as usable.
            </FieldDescription>
            <FieldError errors={errorFor("memberships")} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={invalid("preferBrands")}>
              <FieldLabel htmlFor="profile-prefer">Brands you like</FieldLabel>
              <Input
                id="profile-prefer"
                name="preferBrands"
                placeholder="Uniqlo, IKEA"
                defaultValue={initial(
                  "preferBrands",
                  facts.preferBrands.join(", "),
                )}
                aria-invalid={invalid("preferBrands") || undefined}
              />
              <FieldDescription>
                Ranked higher, never required.
              </FieldDescription>
              <FieldError errors={errorFor("preferBrands")} />
            </Field>
            <Field data-invalid={invalid("avoidBrands")}>
              <FieldLabel htmlFor="profile-avoid">
                Brands to never show
              </FieldLabel>
              <Input
                id="profile-avoid"
                name="avoidBrands"
                placeholder="Brands you've had bad luck with"
                defaultValue={initial(
                  "avoidBrands",
                  facts.avoidBrands.join(", "),
                )}
                aria-invalid={invalid("avoidBrands") || undefined}
              />
              <FieldDescription>
                Options from these are removed.
              </FieldDescription>
              <FieldError errors={errorFor("avoidBrands")} />
            </Field>
          </div>
        </FieldGroup>
      </FieldSet>

      <FieldSet>
        <FieldLegend>Delivery and returns</FieldLegend>
        <FieldGroup className="grid gap-4 sm:grid-cols-[6rem_minmax(0,1fr)_9rem]">
          <Field data-invalid={invalid("country")}>
            <FieldLabel htmlFor="profile-country">Country</FieldLabel>
            <Input
              id="profile-country"
              name="country"
              maxLength={2}
              defaultValue={initial("country", facts.country)}
              aria-invalid={invalid("country") || undefined}
            />
            <FieldError errors={errorFor("country")} />
          </Field>
          <Field data-invalid={invalid("region")}>
            <FieldLabel htmlFor="profile-region">State or region</FieldLabel>
            <Input
              id="profile-region"
              name="region"
              placeholder="California"
              defaultValue={initial("region", facts.region)}
              aria-invalid={invalid("region") || undefined}
            />
            <FieldDescription>
              Coarse region only. Your address stays at checkout.
            </FieldDescription>
            <FieldError errors={errorFor("region")} />
          </Field>
          <Field data-invalid={invalid("postalCode")}>
            <FieldLabel htmlFor="profile-postal">ZIP code</FieldLabel>
            <Input
              id="profile-postal"
              name="postalCode"
              placeholder="94110"
              autoComplete="postal-code"
              maxLength={10}
              defaultValue={initial("postalCode", facts.postalCode)}
              aria-invalid={invalid("postalCode") || undefined}
            />
            <FieldDescription>Optional. Checks delivery only.</FieldDescription>
            <FieldError errors={errorFor("postalCode")} />
          </Field>
        </FieldGroup>
        <Field orientation="horizontal">
          <Checkbox
            id="profile-returns"
            name="requiresFreeReturns"
            defaultChecked={
              state.status === "error" && state.values
                ? state.values.requiresFreeReturns === "on"
                : facts.requiresFreeReturns
            }
          />
          <FieldLabel htmlFor="profile-returns" className="font-normal">
            Prefer sellers with free returns
          </FieldLabel>
        </Field>
      </FieldSet>

      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={pending}>
          {pending ? (
            <LoaderCircleIcon
              data-icon="inline-start"
              className="animate-spin"
            />
          ) : (
            <SaveIcon data-icon="inline-start" />
          )}
          {pending ? "Saving…" : "Save profile"}
        </Button>
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {state.message}
        </p>
      </div>
    </form>
  );
}
