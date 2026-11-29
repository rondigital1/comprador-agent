"use server";

import { CATEGORY_GROUPS, PREFERENCE_RULES } from "@casero/core";
import { prisma } from "@casero/database";
import {
  deleteAllPreferenceData,
  resetPreferenceGroup,
  saveShopperFacts,
  setTraitRule,
} from "@casero/database/preferences";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { parseProfileForm, type ProfileFormField } from "@/data/profile-form";
import { requireUserId } from "@/lib/session";

export type ProfileFormState = {
  status: "idle" | "error" | "success";
  message: string;
  errors?: Partial<Record<ProfileFormField, string[]>>;
  /** What the user submitted, so a rejected form keeps their input. */
  values?: Record<string, string>;
};

const SUBMITTED_FIELDS = [
  "top",
  "waistInches",
  "inseamInches",
  "shoeUs",
  "memberships",
  "preferBrands",
  "avoidBrands",
  "country",
  "region",
  "postalCode",
  "requiresFreeReturns",
] as const;

const revalidate = () => {
  revalidatePath("/profile");
  revalidatePath("/watchlist");
};

export async function saveProfile(
  _previous: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const userId = await requireUserId();
  const parsed = parseProfileForm(formData);
  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields and try again.",
      errors: parsed.errors,
      values: Object.fromEntries(
        SUBMITTED_FIELDS.map((name) => {
          const value = formData.get(name);
          return [name, typeof value === "string" ? value.slice(0, 2_000) : ""];
        }),
      ),
    };
  }
  await saveShopperFacts(prisma, userId, parsed.facts);
  revalidate();
  return {
    status: "success",
    message: "Saved. New research will use these details.",
  };
}

const ruleInput = z.object({
  traitId: z.string().min(1).max(64),
  rule: z.enum(PREFERENCE_RULES),
});

export async function updateTraitRule(traitId: string, rule: string) {
  const userId = await requireUserId();
  const input = ruleInput.parse({ traitId, rule });
  await setTraitRule(prisma, { userId, ...input });
  revalidate();
}

const groupInput = z.enum(CATEGORY_GROUPS);

export async function resetGroup(group: string) {
  const userId = await requireUserId();
  await resetPreferenceGroup(prisma, userId, groupInput.parse(group));
  revalidate();
}

export async function deleteAllPreferences() {
  const userId = await requireUserId();
  await deleteAllPreferenceData(prisma, userId);
  revalidate();
}
