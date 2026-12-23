import { describe, expect, it } from "vitest";

import { extractProductFacts } from "./extract";
import {
  gtinCheckDigitValid,
  matchOffer,
  modelTokens,
  normalizeGtin,
  normalizeMpn,
  parseCondition,
} from "./identity";
import { offer, pageHtml, productLd, UPC_A, UPC_B } from "./test-fixtures";

const page = (overrides: Record<string, unknown> = {}) =>
  extractProductFacts(
    pageHtml([productLd(overrides)]),
    "https://www.bestbuy.com/site/x.p",
    "2026-12-23T12:00:00.000Z",
  );

describe("GTIN", () => {
  it("accepts valid UPC-A, EAN-13 and GTIN-8 and pads to 14", () => {
    expect(normalizeGtin(UPC_A)).toBe(`00${UPC_A}`);
    expect(normalizeGtin("4006381333931")).toBe("04006381333931");
    expect(normalizeGtin("96385074")).toBe("00000096385074");
    expect(normalizeGtin("0 12345-67890 5")).toBe(`00${UPC_A}`);
  });

  it("rejects bad check digits, wrong lengths and all zeros", () => {
    expect(normalizeGtin("012345678901")).toBeNull();
    expect(normalizeGtin("12345")).toBeNull();
    expect(normalizeGtin("000000000000")).toBeNull();
    expect(normalizeGtin("abc")).toBeNull();
    expect(gtinCheckDigitValid(`00${UPC_B}`)).toBe(true);
  });
});

describe("normalizers", () => {
  it("compares model numbers without punctuation or case", () => {
    expect(normalizeMpn("WH-1000XM5/B")).toBe(normalizeMpn("wh1000xm5b"));
    expect(normalizeMpn("ab")).toBeNull();
  });

  it.each([
    ["https://schema.org/NewCondition", "new"],
    ["https://schema.org/RefurbishedCondition", "refurbished"],
    ["Renewed", "refurbished"],
    ["Open Box", "used"],
    ["pre-owned", "used"],
    ["DamagedCondition", "damaged"],
    ["mystery", null],
  ])("parses condition %s", (input, expected) => {
    expect(parseCondition(input)).toBe(expected);
  });

  it("finds model-number words in titles", () => {
    expect(modelTokens("Samsung Galaxy S24 Ultra 256GB SM-S928U")).toEqual([
      "s24",
      "256gb",
      "s928u",
    ]);
  });
});

describe("matchOffer", () => {
  it("is exact on the same GTIN and weak on a different one", () => {
    expect(matchOffer(page(), offer({ gtin: UPC_A })).strength).toBe("exact");
    expect(matchOffer(page(), offer({ gtin: UPC_B })).strength).toBe("weak");
  });

  it("is strong on the same brand and model number", () => {
    const facts = page({ gtin12: undefined });
    expect(matchOffer(facts, offer({ mpn: "WH-1000XM5/B" })).strength).toBe(
      "strong",
    );
    expect(matchOffer(facts, offer({ mpn: "WH-1000XM4/B" })).strength).toBe(
      "weak",
    );
  });

  it("downgrades a model-number match whose title lacks the brand", () => {
    const facts = page({ gtin12: undefined });
    expect(
      matchOffer(
        facts,
        offer({ mpn: "WH1000XM5B", title: "Generic WH1000XM5B headphones" }),
      ).strength,
    ).toBe("probable");
  });

  it("is probable when found by GTIN and the title agrees", () => {
    expect(
      matchOffer(page({ gtin12: undefined, mpn: undefined }), offer()).strength,
    ).toBe("probable");
  });

  it("is weak when the title names another model, even if found by GTIN", () => {
    const older = offer({
      title: "Sony WH-1000XM4 Wireless Noise Canceling Headphones, Black",
    });
    const facts = page({
      gtin12: undefined,
      mpn: undefined,
      name: "Sony WH-1000XM5 Wireless Noise Canceling Headphones, Black",
    });
    expect(matchOffer(facts, older)).toEqual({
      strength: "weak",
      reason: "title names a different model",
    });
  });

  it("never trusts a title-only search", () => {
    expect(
      matchOffer(
        page({ gtin12: undefined, mpn: undefined }),
        offer({ matchedBy: "title" }),
      ).strength,
    ).toBe("weak");
  });
});
