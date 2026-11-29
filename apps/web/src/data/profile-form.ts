import { ShopperFactsSchema, TOP_SIZES, type ShopperFacts } from "@casero/core";

export type ProfileFormField =
  | "top"
  | "waistInches"
  | "inseamInches"
  | "shoeUs"
  | "memberships"
  | "preferBrands"
  | "avoidBrands"
  | "country"
  | "region"
  | "postalCode";

export type ProfileFormResult =
  | { success: true; facts: ShopperFacts }
  | {
      success: false;
      errors: Partial<Record<ProfileFormField, string[]>>;
    };

type FormLike = { get(name: string): FormDataEntryValue | null };

const text = (form: FormLike, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/** "Costco, REI Co-op\nTarget Circle" -> ["Costco", "REI Co-op", "Target Circle"] */
export const splitList = (value: string) =>
  value
    .split(/[,\n]/)
    .map((entry) => entry.trim().replace(/\s+/g, " "))
    .filter(Boolean);

const numberOrNull = (value: string) => {
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const FIELD_FOR_PATH: Record<string, ProfileFormField> = {
  "sizes.top": "top",
  "sizes.waistInches": "waistInches",
  "sizes.inseamInches": "inseamInches",
  "sizes.shoeUs": "shoeUs",
  memberships: "memberships",
  preferBrands: "preferBrands",
  avoidBrands: "avoidBrands",
  country: "country",
  region: "region",
  postalCode: "postalCode",
};

const FRIENDLY: Partial<Record<ProfileFormField, string>> = {
  waistInches: "Enter a waist between 20 and 60 inches.",
  inseamInches: "Enter an inseam between 20 and 40 inches.",
  shoeUs: "Enter a US shoe size like 9 or 10.5.",
  memberships: "Up to 30 names, each under 60 characters.",
  preferBrands: "Up to 30 brands, each under 60 characters.",
  avoidBrands: "Up to 30 brands, each under 60 characters.",
  country: "Use a two-letter country code such as US.",
  region: "Keep the region under 60 characters.",
  postalCode: "Enter a ZIP or postal code like 94110.",
};

export function parseProfileForm(form: FormLike): ProfileFormResult {
  const top = text(form, "top");
  const region = text(form, "region");
  const candidate = {
    sizes: {
      top: top === "" ? null : top,
      waistInches: numberOrNull(text(form, "waistInches")),
      inseamInches: numberOrNull(text(form, "inseamInches")),
      shoeUs: numberOrNull(text(form, "shoeUs")),
    },
    memberships: splitList(text(form, "memberships")),
    preferBrands: splitList(text(form, "preferBrands")),
    avoidBrands: splitList(text(form, "avoidBrands")),
    country: text(form, "country").toUpperCase() || "US",
    region: region === "" ? null : region,
    postalCode: text(form, "postalCode").toUpperCase() || null,
    requiresFreeReturns: form.get("requiresFreeReturns") === "on",
  };

  const parsed = ShopperFactsSchema.safeParse(candidate);
  if (parsed.success) return { success: true, facts: parsed.data };

  const errors: Partial<Record<ProfileFormField, string[]>> = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.slice(0, 2).join(".");
    const field = FIELD_FOR_PATH[path] ?? FIELD_FOR_PATH[String(issue.path[0])];
    if (!field || errors[field]) continue;
    errors[field] = [
      field === "top"
        ? `Choose one of ${TOP_SIZES.join(", ")}.`
        : (FRIENDLY[field] ?? issue.message),
    ];
  }
  return { success: false, errors };
}
