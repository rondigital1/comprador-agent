import { describe, expect, it } from "vitest";

import { priceStateOf } from "./shopping-list";

const now = Date.parse("2026-11-29T12:00:00Z");
const at = (offsetMs: number) => new Date(now + offsetMs);

describe("priceStateOf", () => {
  it("is fresh until the source's cache window ends", () => {
    expect(priceStateOf({ priceExpiresAt: at(60_000) }, null, now)).toBe(
      "fresh",
    );
  });

  it("asks for a re-check once expired", () => {
    expect(
      priceStateOf({ priceExpiresAt: at(-1_000) }, at(-700_000), now),
    ).toBe("refreshing");
    expect(priceStateOf({ priceExpiresAt: null }, null, now)).toBe(
      "refreshing",
    );
  });

  it("shows unconfirmed after a re-check in this window couldn't confirm it", () => {
    expect(
      priceStateOf({ priceExpiresAt: at(-120_000) }, at(-30_000), now),
    ).toBe("unconfirmed");
  });

  it("tries again in the next window", () => {
    expect(
      priceStateOf({ priceExpiresAt: at(-1_200_000) }, at(-900_000), now),
    ).toBe("refreshing");
  });
});
