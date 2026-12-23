import { describe, expect, it } from "vitest";

import {
  hostFromMerchantInput,
  normalizeMerchantName,
  resolveMerchant,
} from "./merchant";
import { MerchantSchema } from "./schema";

const merchants = [
  {
    id: "shop",
    names: ["Example Shop"],
    domains: ["example.test"],
    category: "ONLINE_RETAIL",
  },
  {
    id: "shop-pay",
    names: ["Example Shop Pay"],
    domains: ["pay.example.test"],
    category: "OTHER",
  },
  { id: "joes", names: ["Trader Joe's"], domains: [], category: "GROCERY" },
].map((merchant) => MerchantSchema.parse(merchant));

describe("hostFromMerchantInput", () => {
  it("reads the host from URLs and bare domains", () => {
    expect(hostFromMerchantInput("https://www.Example.test/item/123?x=1")).toBe(
      "example.test",
    );
    expect(hostFromMerchantInput("example.test")).toBe("example.test");
    expect(hostFromMerchantInput("shop.example.test/path")).toBe(
      "shop.example.test",
    );
  });

  it("returns null for plain names", () => {
    expect(hostFromMerchantInput("Example Shop")).toBeNull();
    expect(hostFromMerchantInput("Trader Joe's")).toBeNull();
  });
});

describe("normalizeMerchantName", () => {
  it("keeps only letters and digits", () => {
    expect(normalizeMerchantName("Trader Joe's")).toBe("traderjoes");
    expect(normalizeMerchantName("  CAFÉ 21 ")).toBe("cafe21");
  });
});

describe("resolveMerchant", () => {
  it("matches by domain, including subdomains", () => {
    expect(
      resolveMerchant("https://www.example.test/x", merchants)?.merchant.id,
    ).toBe("shop");
    expect(resolveMerchant("deals.example.test", merchants)).toMatchObject({
      merchant: { id: "shop" },
      matchedBy: "domain",
    });
  });

  it("prefers the most specific domain", () => {
    expect(
      resolveMerchant("https://pay.example.test/checkout", merchants)?.merchant
        .id,
    ).toBe("shop-pay");
  });

  it("matches by exact normalized name or id", () => {
    expect(resolveMerchant("trader joes", merchants)).toMatchObject({
      merchant: { id: "joes" },
      matchedBy: "name",
    });
    expect(resolveMerchant("SHOP", merchants)?.merchant.id).toBe("shop");
  });

  it("does not guess", () => {
    expect(resolveMerchant("Example Shop Outlet", merchants)).toBeNull();
    expect(resolveMerchant("notexample.test", merchants)).toBeNull();
    // A look-alike that only contains the real domain must not match.
    expect(
      resolveMerchant("https://example.test.attacker.test/", merchants),
    ).toBeNull();
    expect(resolveMerchant("   ", merchants)).toBeNull();
  });
});
