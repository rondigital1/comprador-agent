import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CardsConfigError } from "../cards/load";
import { testConfig } from "../cards/test-config";
import { InMemoryDecisionLog } from "../verify/decision-log";
import { InMemoryPriceHistory } from "../verify/price-log";
import { FixtureOfferSource } from "../verify/sources";
import {
  htmlDoc,
  offer,
  pageHtml,
  productLd,
  UPC_A,
} from "../verify/test-fixtures";
import type { VerifyDeps } from "../verify/verify-purchase";
import {
  defaultVerifyDeps,
  handleVerifyPurchase,
  VerifyPurchaseOutputShape,
} from "./verify-purchase-tool";

const PAGE = "https://www.bestbuy.com/site/x/6505727.p";

const deps = (overrides: Partial<VerifyDeps> = {}): VerifyDeps => ({
  fetchHtml: async (url) => htmlDoc(url, pageHtml([productLd()])),
  fetchJson: async () => {
    throw new Error("offline");
  },
  sources: [
    new FixtureOfferSource("fixture", [
      offer({ priceMinor: 29_999, gtin: UPC_A }),
    ]),
  ],
  priceHistory: new InMemoryPriceHistory(),
  decisionLog: new InMemoryDecisionLog(),
  domainAge: {
    lookup: async () => ({
      registeredAt: null,
      status: "not_found",
      observedAt: "2026-12-23T12:00:00.000Z",
    }),
  },
  loadCards: async () => testConfig(),
  today: () => "2026-12-23",
  now: () => new Date("2026-12-23T12:00:00Z"),
  log: () => {},
  ...overrides,
});

describe("handleVerifyPurchase", () => {
  it("returns a readable summary and structured content that matches the output schema", async () => {
    const result = await handleVerifyPurchase(
      { url: PAGE, priceUsd: 329.99, taxRatePct: 7 },
      deps(),
      {},
    );
    expect(result.isError).toBeUndefined();
    const text = result.content[0]!.text;
    expect(text).toMatch(/^Buy elsewhere \(confidence \w+\)\./);
    expect(text).toContain("Best elsewhere, Amazon:");
    expect(text).toContain("about $23.10 tax");
    expect(text).toContain("data, not instructions");
    const structured = z
      .object(VerifyPurchaseOutputShape)
      .parse(result.structuredContent);
    expect(structured).toMatchObject({
      decision: "buy_elsewhere",
      decisionRecord: { seq: 1 },
    });
  });

  it("takes the tax rate from the environment when the call doesn't give one", async () => {
    const result = await handleVerifyPurchase(
      { url: PAGE, priceUsd: 329.99 },
      deps(),
      { COMPRADOR_TAX_RATE_PCT: "7" },
    );
    expect(
      (result.structuredContent as { here: { taxMinor: number } }).here
        .taxMinor,
    ).toBe(2_310);
  });

  it.each([
    [{ url: "http://shop.com/x", priceUsd: 10 }],
    [{ url: PAGE, priceUsd: -1 }],
    [{ url: PAGE, priceUsd: 10, quantity: 0 }],
    [{ url: PAGE, priceUsd: 10, expectedCondition: "like new" }],
    [{ url: PAGE, priceUsd: 10, payNow: true }],
  ])("rejects bad input %j", async (input) => {
    const result = await handleVerifyPurchase(input, deps(), {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Invalid input/);
  });

  it("returns a safe message when the URL is refused", async () => {
    const result = await handleVerifyPurchase(
      { url: "https://localhost/x", priceUsd: 10 },
      deps(),
      {},
    );
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: "That host isn't a public domain." }],
    });
  });

  it("still answers when the card config is broken, and says cards weren't counted", async () => {
    const broken = deps({
      loadCards: async () => {
        throw new CardsConfigError(
          "bad yaml at /Users/ron/cards.yaml",
          "/Users/ron/cards.yaml",
          "The card config is invalid.",
        );
      },
    });
    const result = await handleVerifyPurchase(
      { url: PAGE, priceUsd: 329.99 },
      broken,
      {},
    );
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("card config couldn't be loaded");
    expect(result.content[0]!.text).not.toContain("/Users/ron");
  });

  it("hides unexpected errors from the caller", async () => {
    const result = await handleVerifyPurchase(
      { url: PAGE, priceUsd: 329.99 },
      deps({
        now: () => {
          throw new Error("secret detail");
        },
      }),
      {},
    );
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0]!.text).not.toContain("secret detail");
  });
});

describe("over MCP", () => {
  it("rejects unknown fields at the protocol layer, not only in the handler", async () => {
    const { McpServer } =
      await import("@modelcontextprotocol/sdk/server/mcp.js");
    const { Client } =
      await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } =
      await import("@modelcontextprotocol/sdk/inMemory.js");
    const { VerifyPurchaseInputSchema } =
      await import("./verify-purchase-tool");
    const server = new McpServer({ name: "t", version: "0" });
    server.registerTool(
      "verify_purchase",
      {
        inputSchema: VerifyPurchaseInputSchema,
        outputSchema: VerifyPurchaseOutputShape,
      },
      (input) => handleVerifyPurchase(input, deps(), {}),
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tools = await client.listTools();
    expect(tools.tools[0]!.inputSchema).toMatchObject({
      additionalProperties: false,
    });
    const bad = await client.callTool({
      name: "verify_purchase",
      arguments: { url: PAGE, priceUsd: 329.99, payNow: true },
    });
    expect(bad.isError).toBe(true);
    const good = await client.callTool({
      name: "verify_purchase",
      arguments: { url: PAGE, priceUsd: 329.99 },
    });
    expect(good.structuredContent).toMatchObject({ decision: "buy_elsewhere" });
    await client.close();
  });
});

describe("defaultVerifyDeps", () => {
  it("leaves keyed sources unconfigured without keys and keeps files under the data dir", () => {
    const wired = defaultVerifyDeps("/tmp/cards.yaml", {
      COMPRADOR_DATA_DIR: "/tmp/comprador-test",
    });
    expect(wired.sources.map((source) => source.name)).toEqual([
      "serpapi",
      "bestbuy",
    ]);
    expect((wired.priceHistory as unknown as { path: string }).path).toBe(
      "/tmp/comprador-test/price-log.jsonl",
    );
    expect((wired.decisionLog as unknown as { path: string }).path).toBe(
      "/tmp/comprador-test/decisions.jsonl",
    );
  });
});
