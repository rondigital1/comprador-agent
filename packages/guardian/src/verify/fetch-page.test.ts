import { describe, expect, it } from "vitest";

import {
  checkUrlShape,
  FetchRefusedError,
  isNonPublicAddress,
  safeFetch,
  USER_AGENT,
} from "./fetch-page";

const publicLookup = async () => ["93.184.216.34"];

const response = (
  status: number,
  body: string,
  headers: Record<string, string> = {},
) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html", ...headers },
  });

describe("checkUrlShape", () => {
  it.each([
    ["http://shop.com/x", "bad_url"],
    ["https://user:pw@shop.com/x", "bad_url"],
    ["https://shop.com:8443/x", "bad_url"],
    ["https://localhost/x", "blocked_address"],
    ["https://printer.local/x", "blocked_address"],
    ["https://intranet/x", "bad_url"],
    ["not a url", "bad_url"],
  ])("refuses %s", (url, reason) => {
    expect(() => checkUrlShape(url)).toThrow(
      expect.objectContaining({ reason }),
    );
  });

  it("accepts a normal https product link and drops the fragment", () => {
    expect(
      checkUrlShape(
        "https://www.bestbuy.com/site/x.p?skuId=1#reviews",
      ).toString(),
    ).toBe("https://www.bestbuy.com/site/x.p?skuId=1");
  });
});

describe("isNonPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "224.0.0.1",
  ])("blocks %s", (address) => {
    expect(isNonPublicAddress(address)).toBe(true);
  });

  it.each(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"])(
    "allows %s",
    (address) => {
      expect(isNonPublicAddress(address)).toBe(false);
    },
  );
});

describe("safeFetch", () => {
  it("fetches HTML with the agent's user agent and no cookies", async () => {
    let seen: RequestInit | undefined;
    const doc = await safeFetch(
      "https://shop.com/p",
      { accept: "html" },
      {
        lookup: publicLookup,
        now: () => new Date("2026-12-23T12:00:00Z"),
        fetchImpl: async (_url, init) => {
          seen = init;
          return response(200, "<html>ok</html>");
        },
      },
    );
    expect(doc).toMatchObject({
      url: "https://shop.com/p",
      body: "<html>ok</html>",
      fetchedAt: "2026-12-23T12:00:00.000Z",
    });
    const headers = seen!.headers as Record<string, string>;
    expect(headers["user-agent"]).toBe(USER_AGENT);
    expect(headers.cookie).toBeUndefined();
    expect(seen!.redirect).toBe("manual");
  });

  it("refuses a host that resolves to a private address", async () => {
    await expect(
      safeFetch(
        "https://evil.example/p",
        { accept: "html" },
        {
          lookup: async () => ["10.0.0.5"],
          fetchImpl: async () => response(200, "x"),
        },
      ),
    ).rejects.toMatchObject({ reason: "blocked_address" });
  });

  it("re-checks every redirect hop", async () => {
    const fetchImpl = async (url: string | URL | Request) =>
      String(url).includes("shop.com")
        ? response(302, "", { location: "https://internal.example/admin" })
        : response(200, "secret");
    const lookup = async (host: string) =>
      host === "internal.example" ? ["127.0.0.1"] : ["93.184.216.34"];
    await expect(
      safeFetch(
        "https://shop.com/p",
        { accept: "html" },
        { lookup, fetchImpl },
      ),
    ).rejects.toMatchObject({ reason: "blocked_address" });
  });

  it("refuses a redirect to http", async () => {
    const fetchImpl = async () =>
      response(301, "", { location: "http://shop.com/p" });
    await expect(
      safeFetch(
        "https://shop.com/p",
        { accept: "html" },
        { lookup: publicLookup, fetchImpl },
      ),
    ).rejects.toBeInstanceOf(FetchRefusedError);
  });

  it("stops after too many redirects", async () => {
    let n = 0;
    const fetchImpl = async () =>
      response(302, "", { location: `https://shop.com/${(n += 1)}` });
    await expect(
      safeFetch(
        "https://shop.com/0",
        { accept: "html", maxRedirects: 3 },
        { lookup: publicLookup, fetchImpl },
      ),
    ).rejects.toMatchObject({
      reason: "too_many_redirects",
    });
  });

  it("enforces content type and size", async () => {
    await expect(
      safeFetch(
        "https://shop.com/p",
        { accept: "html" },
        {
          lookup: publicLookup,
          fetchImpl: async () =>
            response(200, "{}", { "content-type": "application/json" }),
        },
      ),
    ).rejects.toMatchObject({ reason: "wrong_content_type" });
    await expect(
      safeFetch(
        "https://shop.com/p",
        { accept: "html", maxBytes: 10 },
        {
          lookup: publicLookup,
          fetchImpl: async () => response(200, "x".repeat(100)),
        },
      ),
    ).rejects.toMatchObject({ reason: "too_large" });
  });

  it("explains a bot block", async () => {
    await expect(
      safeFetch(
        "https://shop.com/p",
        { accept: "html" },
        { lookup: publicLookup, fetchImpl: async () => response(403, "no") },
      ),
    ).rejects.toThrow(/block automated readers/);
  });
});
