import { describe, expect, it } from "vitest";

import { parseProfileForm, splitList } from "./profile-form";

const form = (values: Record<string, string>) => ({
  get: (name: string) => values[name] ?? null,
});

describe("parseProfileForm", () => {
  it("parses a complete profile", () => {
    const result = parseProfileForm(
      form({
        top: "M",
        waistInches: "32",
        inseamInches: "30",
        shoeUs: "10.5",
        memberships: "Costco, REI Co-op\nTarget Circle",
        preferBrands: "Uniqlo",
        avoidBrands: "",
        country: "us",
        region: "California",
        postalCode: "94110",
        requiresFreeReturns: "on",
      }),
    );
    expect(result).toEqual({
      success: true,
      facts: {
        sizes: { top: "M", waistInches: 32, inseamInches: 30, shoeUs: 10.5 },
        memberships: ["Costco", "REI Co-op", "Target Circle"],
        preferBrands: ["Uniqlo"],
        avoidBrands: [],
        country: "US",
        region: "California",
        postalCode: "94110",
        requiresFreeReturns: true,
      },
    });
  });

  it("treats blanks as unknown and defaults the country", () => {
    const result = parseProfileForm(form({}));
    expect(result.success && result.facts.sizes).toEqual({
      top: null,
      waistInches: null,
      inseamInches: null,
      shoeUs: null,
    });
    expect(result.success && result.facts.country).toBe("US");
  });

  it("reports friendly field errors", () => {
    const result = parseProfileForm(
      form({
        top: "XM",
        shoeUs: "10.3",
        waistInches: "abc",
        country: "USA",
        postalCode: "<script>",
      }),
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(Object.keys(result.errors).sort()).toEqual([
      "country",
      "postalCode",
      "shoeUs",
      "top",
      "waistInches",
    ]);
  });

  it("rejects overlong entries", () => {
    const result = parseProfileForm(form({ avoidBrands: "x".repeat(61) }));
    expect(result.success).toBe(false);
  });
});

describe("splitList", () => {
  it("splits on commas and newlines and collapses whitespace", () => {
    expect(splitList(" a ,, b  c\n\nd ")).toEqual(["a", "b c", "d"]);
  });
});
