import { describe, expect, it } from "vitest";

import {
  findKnownStore,
  KNOWN_STORES,
  lookAlikeOf,
  onlyRiskyPayment,
  parseRdapRegistration,
  RdapDomainAge,
  registrableDomain,
} from "./trust";

describe("registrableDomain", () => {
  it.each([
    ["www.bestbuy.com", "bestbuy.com"],
    ["bestbuy.com", "bestbuy.com"],
    ["a.b.amazon.co.uk", "amazon.co.uk"],
  ])("%s -> %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("findKnownStore", () => {
  it("matches by domain and subdomain", () => {
    expect(findKnownStore("bestbuy.com", null, KNOWN_STORES)?.name).toBe(
      "Best Buy",
    );
    expect(findKnownStore("shop.costco.com", null, KNOWN_STORES)?.name).toBe(
      "Costco",
    );
  });

  it("matches by name only when there is no host", () => {
    expect(findKnownStore(null, "Best Buy", KNOWN_STORES)?.name).toBe(
      "Best Buy",
    );
    expect(
      findKnownStore("bestbuy-deals.shop", "Best Buy", KNOWN_STORES),
    ).toBeNull();
  });
});

describe("lookAlikeOf", () => {
  it.each([
    ["amaz0n.com", "Amazon"],
    ["bestbuuy.com", "Best Buy"],
    ["bestbuy-outlet.shop", "Best Buy"],
    ["walmart.deals-today.com", "Walmart"],
    ["rnacys.com", "Macy's"],
  ])("flags %s as imitating %s", (host, name) => {
    expect(lookAlikeOf(host, KNOWN_STORES)?.name).toBe(name);
  });

  it.each([
    "bestbuy.com",
    "applebees.com",
    "targus.com",
    "smallbizshop.com",
    "pineapplestore.com",
  ])("leaves %s alone", (host) => {
    expect(lookAlikeOf(host, KNOWN_STORES)).toBeNull();
  });

  it("flags punycode hosts", () => {
    expect(lookAlikeOf("xn--mazon-3ve.com", KNOWN_STORES)).not.toBeNull();
  });
});

describe("onlyRiskyPayment", () => {
  it("is true only when every listed method lacks buyer protection", () => {
    expect(onlyRiskyPayment(["bybanktransferinadvance", "bitcoin"])).toBe(true);
    expect(onlyRiskyPayment(["bybanktransferinadvance", "visa"])).toBe(false);
    expect(onlyRiskyPayment([])).toBe(false);
  });
});

describe("RDAP", () => {
  it("reads the registration event", () => {
    const payload = {
      events: [
        { eventAction: "last changed", eventDate: "2026-01-01T00:00:00Z" },
        { eventAction: "registration", eventDate: "2026-11-30T10:00:00Z" },
      ],
    };
    expect(parseRdapRegistration(payload)).toEqual({
      registeredAt: "2026-11-30T10:00:00.000Z",
      status: "ok",
    });
    expect(parseRdapRegistration({})).toEqual({
      registeredAt: null,
      status: "not_found",
    });
  });

  it("refuses odd domains without a request and survives a failed lookup", async () => {
    const lookup = new RdapDomainAge();
    let calls = 0;
    const fetchJson = async () => {
      calls += 1;
      throw new Error("down");
    };
    expect((await lookup.lookup("bad domain/../x", fetchJson)).status).toBe(
      "error",
    );
    expect(calls).toBe(0);
    expect((await lookup.lookup("example.com", fetchJson)).status).toBe(
      "error",
    );
    expect(calls).toBe(1);
  });
});
