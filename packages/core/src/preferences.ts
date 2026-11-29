import { z } from "zod";

/*
 * Preference profile domain.
 *
 * Everything here is deterministic. The model may *propose* product
 * attributes, but only user actions (signals and rule changes) move weights,
 * and only the user can make a trait a hard rule. Vocabularies are closed so a
 * model or a product page cannot introduce sensitive attributes (health, body,
 * religion, income, ...) into the profile.
 */

// ---------------------------------------------------------------------------
// Categories and attribute vocabulary
// ---------------------------------------------------------------------------

export const CATEGORY_GROUPS = ["HOME", "PERSONAL"] as const;
export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];

export const SHOPPING_CATEGORIES = {
  HOME: [
    "furniture",
    "decor",
    "kitchen",
    "bedding_bath",
    "home_office",
    "home_improvement",
  ],
  PERSONAL: ["clothing", "shoes", "accessories", "personal_care"],
} as const satisfies Record<CategoryGroup, readonly string[]>;

export const SHOPPING_CATEGORY_VALUES = [
  ...SHOPPING_CATEGORIES.HOME,
  ...SHOPPING_CATEGORIES.PERSONAL,
  "other",
] as const;
export type ShoppingCategory = (typeof SHOPPING_CATEGORY_VALUES)[number];

export function categoryGroupOf(
  category: string | null | undefined,
): CategoryGroup | null {
  if (!category) return null;
  for (const group of CATEGORY_GROUPS) {
    if ((SHOPPING_CATEGORIES[group] as readonly string[]).includes(category)) {
      return group;
    }
  }
  return null;
}

export const STYLE_VALUES = [
  // home
  "modern",
  "mid_century",
  "scandinavian",
  "industrial",
  "traditional",
  "farmhouse",
  "coastal",
  // personal
  "casual",
  "classic",
  "streetwear",
  "athletic",
  "outdoor",
  "formal",
  "preppy",
  // shared
  "minimalist",
  "bohemian",
] as const;

export const MATERIAL_VALUES = [
  "solid_wood",
  "engineered_wood",
  "metal",
  "glass",
  "stone",
  "ceramic",
  "rattan",
  "plastic",
  "fabric",
  "leather",
  "cotton",
  "linen",
  "wool",
  "cashmere",
  "denim",
  "silk",
  "down",
  "synthetic",
] as const;

export const COLOR_FAMILY_VALUES = [
  "black",
  "white",
  "gray",
  "beige",
  "brown",
  "natural_wood",
  "blue",
  "green",
  "red",
  "yellow",
  "pink",
  "purple",
  "metallic",
  "multicolor",
] as const;

export const FIT_VALUES = ["slim", "regular", "relaxed", "oversized"] as const;
export const PRICE_TIER_VALUES = [
  "budget",
  "mid",
  "premium",
  "luxury",
] as const;

export const PREFERENCE_ATTRIBUTES = [
  "style",
  "material",
  "color_family",
  "fit",
  "price_tier",
  "brand",
] as const;
export type PreferenceAttribute = (typeof PREFERENCE_ATTRIBUTES)[number];

export const ATTRIBUTE_LABELS: Record<PreferenceAttribute, string> = {
  style: "Style",
  material: "Material",
  color_family: "Colour",
  fit: "Fit",
  price_tier: "Price",
  brand: "Brand",
};

const CLOSED_VOCABULARY: Record<
  Exclude<PreferenceAttribute, "brand">,
  readonly string[]
> = {
  style: STYLE_VALUES,
  material: MATERIAL_VALUES,
  color_family: COLOR_FAMILY_VALUES,
  fit: FIT_VALUES,
  price_tier: PRICE_TIER_VALUES,
};

const BRAND_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} &'.+-]{0,59}$/u;

export function normalizeBrand(value: string | null | undefined) {
  if (!value) return null;
  const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  return BRAND_PATTERN.test(normalized) ? normalized.toLowerCase() : null;
}

export function isValidAttributeValue(
  attribute: PreferenceAttribute,
  value: string,
) {
  if (attribute === "brand") return normalizeBrand(value) === value;
  return CLOSED_VOCABULARY[attribute].includes(value);
}

export function attributeValueLabel(
  attribute: PreferenceAttribute,
  value: string,
) {
  if (attribute === "brand") {
    return value.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
  }
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const PHRASE_OVERRIDES: Record<string, string> = {
  scandinavian: "Scandinavian",
  mid_century: "mid-century",
  budget: "budget prices",
  mid: "mid-range prices",
  premium: "premium prices",
  luxury: "luxury prices",
};

/** Mid-sentence wording: "solid wood", "Scandinavian", "mid-range prices", "Nordlys". */
export function traitPhrase(attribute: PreferenceAttribute, value: string) {
  if (attribute === "brand") return attributeValueLabel(attribute, value);
  return PHRASE_OVERRIDES[value] ?? value.replaceAll("_", " ");
}

// ---------------------------------------------------------------------------
// Product attributes (proposed by the research model, validated here)
// ---------------------------------------------------------------------------

/**
 * Structured-output friendly: every field is required and nullable. Brand is
 * bounded free text and normalized before use.
 */
export const ProductAttributesSchema = z.object({
  category: z.enum(SHOPPING_CATEGORY_VALUES),
  style: z.enum(STYLE_VALUES).nullable(),
  material: z.enum(MATERIAL_VALUES).nullable(),
  colorFamily: z.enum(COLOR_FAMILY_VALUES).nullable(),
  fit: z.enum(FIT_VALUES).nullable(),
  priceTier: z.enum(PRICE_TIER_VALUES).nullable(),
  brand: z
    .string()
    .regex(/^[\s\S]{1,60}$/)
    .nullable(),
});
export type ProductAttributes = z.infer<typeof ProductAttributesSchema>;

export type Feature = { attribute: PreferenceAttribute; value: string };

export const featureKey = ({ attribute, value }: Feature) =>
  `${attribute}:${value}`;

/** The normalized features a product carries, in attribute order. */
export function productFeatures(attributes: ProductAttributes): Feature[] {
  const features: Feature[] = [];
  const push = (attribute: PreferenceAttribute, value: string | null) => {
    if (value && isValidAttributeValue(attribute, value)) {
      features.push({ attribute, value });
    }
  };
  push("style", attributes.style);
  push("material", attributes.material);
  push("color_family", attributes.colorFamily);
  if (categoryGroupOf(attributes.category) === "PERSONAL") {
    push("fit", attributes.fit);
  }
  push("price_tier", attributes.priceTier);
  push("brand", normalizeBrand(attributes.brand));
  return features;
}

// ---------------------------------------------------------------------------
// Stated facts (asked directly, never inferred)
// ---------------------------------------------------------------------------

export const TOP_SIZES = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "XXXL",
] as const;

const listOfNames = z
  .array(z.string().trim().min(1).max(60))
  .max(30)
  .transform((names) => [
    ...new Map(names.map((name) => [name.toLowerCase(), name])).values(),
  ]);

export const ShopperFactsSchema = z.object({
  sizes: z.object({
    top: z.enum(TOP_SIZES).nullable(),
    waistInches: z.number().int().min(20).max(60).nullable(),
    inseamInches: z.number().int().min(20).max(40).nullable(),
    shoeUs: z
      .number()
      .min(3)
      .max(18)
      .refine((size) => Number.isInteger(size * 2), "Use whole or half sizes")
      .nullable(),
  }),
  memberships: listOfNames,
  preferBrands: listOfNames,
  avoidBrands: listOfNames,
  country: z.string().regex(/^[A-Z]{2}$/),
  region: z.string().trim().max(60).nullable(),
  /** Used only to check delivery; never sent to a model. */
  postalCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{1,8}[A-Za-z0-9]$/)
    .nullable(),
  requiresFreeReturns: z.boolean(),
});
export type ShopperFacts = z.infer<typeof ShopperFactsSchema>;

export const EMPTY_SHOPPER_FACTS: ShopperFacts = {
  sizes: { top: null, waistInches: null, inseamInches: null, shoeUs: null },
  memberships: [],
  preferBrands: [],
  avoidBrands: [],
  country: "US",
  region: null,
  postalCode: null,
  requiresFreeReturns: false,
};

// ---------------------------------------------------------------------------
// Signals and learned traits
// ---------------------------------------------------------------------------

export const PREFERENCE_RULES = ["PREFER", "MUST", "IGNORE"] as const;
export type PreferenceRule = (typeof PREFERENCE_RULES)[number];

export type PreferenceSignal =
  | {
      type: "MORE_LIKE_THIS" | "NOT_FOR_ME";
      product: ProductAttributes;
      reasons: PreferenceAttribute[];
    }
  | { type: "PURCHASED"; product: ProductAttributes }
  | {
      type: "PAIRWISE";
      winner: ProductAttributes;
      loser: ProductAttributes;
      reasons: PreferenceAttribute[];
    };

export type TraitWeight = {
  group: CategoryGroup;
  attribute: PreferenceAttribute;
  value: string;
  weight: number;
  evidenceCount: number;
};

export type LearnedTrait = TraitWeight & {
  rule: PreferenceRule;
  /** STATED when the user set a rule on it; otherwise learned from signals. */
  source: "STATED" | "INFERRED";
};

export const WEIGHT_LIMIT = 2.5;
const REACTION_STEP = 0.35;
const REASON_STEP = 0.8;
const UNREASONED_STEP = 0.1;
const PURCHASE_STEP = 0.6;
const PAIRWISE_RATE = 0.9;

const clamp = (value: number) =>
  Math.max(-WEIGHT_LIMIT, Math.min(WEIGHT_LIMIT, value));
const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));
const traitMapKey = (group: CategoryGroup, feature: Feature) =>
  `${group}|${featureKey(feature)}`;

/**
 * Replays signals in order and returns the projected weights. Signals are the
 * source of truth; replaying makes undo and model changes exact.
 */
export function projectTraitWeights(
  signals: ReadonlyArray<PreferenceSignal>,
): TraitWeight[] {
  const weights = new Map<string, TraitWeight>();

  const bump = (group: CategoryGroup, feature: Feature, delta: number) => {
    const key = traitMapKey(group, feature);
    const current = weights.get(key) ?? {
      group,
      ...feature,
      weight: 0,
      evidenceCount: 0,
    };
    current.weight = clamp(current.weight + delta);
    current.evidenceCount += 1;
    weights.set(key, current);
  };
  const utility = (group: CategoryGroup, features: Feature[]) =>
    features.reduce(
      (sum, feature) =>
        sum + (weights.get(traitMapKey(group, feature))?.weight ?? 0),
      0,
    );

  for (const signal of signals) {
    if (signal.type === "PAIRWISE") {
      const group = categoryGroupOf(signal.winner.category);
      if (!group || categoryGroupOf(signal.loser.category) !== group) continue;
      const winner = productFeatures(signal.winner);
      const loser = productFeatures(signal.loser);
      const winnerKeys = new Set(winner.map(featureKey));
      const loserKeys = new Set(loser.map(featureKey));
      const surprise =
        1 - sigmoid(utility(group, winner) - utility(group, loser));
      const step = (feature: Feature) =>
        PAIRWISE_RATE *
        surprise *
        (signal.reasons.includes(feature.attribute) ? 1.5 : 1);
      for (const feature of winner) {
        if (!loserKeys.has(featureKey(feature))) {
          bump(group, feature, step(feature));
        }
      }
      for (const feature of loser) {
        if (!winnerKeys.has(featureKey(feature))) {
          bump(group, feature, -step(feature));
        }
      }
      continue;
    }

    const group = categoryGroupOf(signal.product.category);
    if (!group) continue;
    const features = productFeatures(signal.product);

    if (signal.type === "PURCHASED") {
      for (const feature of features) bump(group, feature, PURCHASE_STEP);
      continue;
    }

    const polarity = signal.type === "MORE_LIKE_THIS" ? 1 : -1;
    const reasons = new Set(signal.reasons);
    for (const feature of features) {
      const magnitude =
        reasons.size === 0
          ? REACTION_STEP
          : reasons.has(feature.attribute)
            ? REASON_STEP
            : UNREASONED_STEP;
      bump(group, feature, polarity * magnitude);
    }
  }

  return [...weights.values()];
}

/** 0..1, grows with evidence and with how decisive the weight is. */
export function traitConfidence(
  trait: Pick<TraitWeight, "weight" | "evidenceCount">,
) {
  const evidence = 1 - Math.exp(-trait.evidenceCount / 3);
  const decisiveness = Math.min(1, Math.abs(trait.weight) / 1.5);
  return Math.round(evidence * decisiveness * 100) / 100;
}

/**
 * Inferred dislikes stay weak until they are consistent: fewer than three
 * signals halve a negative weight. User rules are never discounted.
 */
export function effectiveWeight(trait: LearnedTrait) {
  if (trait.rule === "IGNORE") return 0;
  if (
    trait.source === "INFERRED" &&
    trait.weight < 0 &&
    trait.evidenceCount < 3
  ) {
    return trait.weight / 2;
  }
  return trait.weight;
}

// ---------------------------------------------------------------------------
// Resolution, fit, and the research brief
// ---------------------------------------------------------------------------

export type ResolvedPreferences = {
  facts: ShopperFacts;
  traits: LearnedTrait[];
};

const MIN_RELEVANT_WEIGHT = 0.4;
const TRAITS_PER_GROUP_IN_BRIEF = 8;

export function relevantTraits(
  traits: ReadonlyArray<LearnedTrait>,
  group?: CategoryGroup | null,
) {
  return traits
    .filter(
      (trait) =>
        (!group || trait.group === group) &&
        trait.rule !== "IGNORE" &&
        (trait.rule === "MUST" ||
          Math.abs(effectiveWeight(trait)) >= MIN_RELEVANT_WEIGHT),
    )
    .sort(
      (left, right) =>
        Number(right.rule === "MUST") - Number(left.rule === "MUST") ||
        Math.abs(effectiveWeight(right)) - Math.abs(effectiveWeight(left)),
    );
}

export type PreferenceFit = {
  verdict: "PASS" | "REJECT";
  /** 0..100, or null when no preference applies to this product. */
  fit: number | null;
  reasons: string[];
  violations: string[];
  /** Must-have rules whose attribute the product did not state. */
  unknowns: string[];
};

const brandMatches = (brand: string | null, names: string[]) =>
  Boolean(brand) && names.some((name) => normalizeBrand(name) === brand);

/**
 * Deterministic preference fit for one product. Hard rules (avoided brands and
 * user-set MUST traits) reject; everything else only ranks.
 */
export function preferenceFit(
  attributes: ProductAttributes,
  preferences: ResolvedPreferences,
): PreferenceFit {
  const group = categoryGroupOf(attributes.category);
  const features = productFeatures(attributes);
  const present = new Map(features.map((f) => [f.attribute, f.value]));
  const brand = present.get("brand") ?? null;
  const violations: string[] = [];
  const unknowns: string[] = [];
  const reasons: string[] = [];

  if (brandMatches(brand, preferences.facts.avoidBrands)) {
    violations.push(`You avoid ${attributeValueLabel("brand", brand!)}`);
  }

  const groupTraits = group
    ? preferences.traits.filter((trait) => trait.group === group)
    : [];

  // MUST rules: positive ones on the same attribute are alternatives (OR);
  // negative ones are each forbidden.
  const mustByAttribute = new Map<PreferenceAttribute, LearnedTrait[]>();
  for (const trait of groupTraits) {
    if (trait.rule !== "MUST") continue;
    const value = present.get(trait.attribute);
    const label = attributeValueLabel(
      trait.attribute,
      trait.value,
    ).toLowerCase();
    if (trait.weight < 0) {
      if (value === trait.value) violations.push(`Must avoid ${label}`);
      continue;
    }
    mustByAttribute.set(trait.attribute, [
      ...(mustByAttribute.get(trait.attribute) ?? []),
      trait,
    ]);
  }
  for (const [attribute, required] of mustByAttribute) {
    const value = present.get(attribute);
    const labels = required
      .map((trait) => traitPhrase(attribute, trait.value))
      .join(" or ");
    if (value === undefined) {
      unknowns.push(
        `${ATTRIBUTE_LABELS[attribute]} not stated (must be ${labels})`,
      );
    } else if (!required.some((trait) => trait.value === value)) {
      violations.push(`Must be ${labels}`);
    }
  }

  if (violations.length > 0) {
    return { verdict: "REJECT", fit: null, reasons: [], violations, unknowns };
  }

  const contributions: Array<{ label: string; weight: number }> = [];
  for (const trait of groupTraits) {
    if (present.get(trait.attribute) !== trait.value) continue;
    const weight = effectiveWeight(trait);
    if (weight === 0) continue;
    contributions.push({
      label: traitPhrase(trait.attribute, trait.value),
      weight,
    });
  }
  if (brandMatches(brand, preferences.facts.preferBrands)) {
    contributions.push({ label: traitPhrase("brand", brand!), weight: 0.8 });
  }

  if (contributions.length === 0) {
    return { verdict: "PASS", fit: null, reasons: [], violations, unknowns };
  }

  const utility = contributions.reduce((sum, { weight }) => sum + weight, 0);
  const fit = Math.round(50 + 50 * Math.tanh(utility / 2));
  const positives = contributions
    .filter(({ weight }) => weight > 0)
    .sort((left, right) => right.weight - left.weight)
    .slice(0, 2);
  const negative = contributions
    .filter(({ weight }) => weight < 0)
    .sort((left, right) => left.weight - right.weight)[0];
  for (const { label } of positives)
    reasons.push(`Matches your taste: ${label}`);
  if (negative) reasons.push(`Trade-off: ${negative.label}`);

  return { verdict: "PASS", fit, reasons, violations, unknowns };
}

/**
 * Combined rank for a shopping option. The research score (price, match,
 * availability) leads; preference fit contributes 30% when known. Both
 * components stay visible in the UI.
 */
export function shoppingRankScore(score: number, fit: number | null) {
  return fit === null ? score : Math.round(score * 0.7 + fit * 0.3);
}

export type ResearchPreferenceBrief = {
  sizes: ShopperFacts["sizes"];
  memberships: string[];
  preferBrands: string[];
  avoidBrands: string[];
  shipsTo: string;
  requiresFreeReturns: boolean;
  mustHave: string[];
  mustAvoid: string[];
  prefers: string[];
  dislikes: string[];
};

/** Compact, model-facing summary. Contains no free text written by a model. */
export function researchPreferenceBrief(
  preferences: ResolvedPreferences,
): ResearchPreferenceBrief {
  const describe = (trait: LearnedTrait) =>
    `${trait.group.toLowerCase()} ${ATTRIBUTE_LABELS[trait.attribute].toLowerCase()}: ${traitPhrase(trait.attribute, trait.value)}`;
  const brief: ResearchPreferenceBrief = {
    sizes: preferences.facts.sizes,
    memberships: preferences.facts.memberships,
    preferBrands: preferences.facts.preferBrands,
    avoidBrands: preferences.facts.avoidBrands,
    shipsTo: [preferences.facts.region, preferences.facts.country]
      .filter(Boolean)
      .join(", "),
    requiresFreeReturns: preferences.facts.requiresFreeReturns,
    mustHave: [],
    mustAvoid: [],
    prefers: [],
    dislikes: [],
  };
  for (const group of CATEGORY_GROUPS) {
    for (const trait of relevantTraits(preferences.traits, group).slice(
      0,
      TRAITS_PER_GROUP_IN_BRIEF,
    )) {
      const bucket =
        trait.rule === "MUST"
          ? trait.weight < 0
            ? brief.mustAvoid
            : brief.mustHave
          : effectiveWeight(trait) > 0
            ? brief.prefers
            : brief.dislikes;
      bucket.push(describe(trait));
    }
  }
  return brief;
}

/** True when a membership-only price is usable by this shopper. */
export function hasMembership(
  program: string | null | undefined,
  memberships: ReadonlyArray<string>,
) {
  if (!program) return false;
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const target = normalize(program);
  return memberships.some((membership) => {
    const name = normalize(membership);
    return (
      name.length >= 3 &&
      target.length >= 3 &&
      (target.includes(name) || name.includes(target))
    );
  });
}
