import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadCardsConfig, resolveCardsConfigPath } from "../cards/load";
import {
  BEST_PAYMENT_METHOD_DESCRIPTION,
  BEST_PAYMENT_METHOD_TOOL,
  BestPaymentMethodInputShape,
  handleBestPaymentMethod,
} from "./best-payment-method";
import {
  defaultVerifyDeps,
  handleVerifyPurchase,
  VERIFY_PURCHASE_DESCRIPTION,
  VERIFY_PURCHASE_TOOL,
  VerifyPurchaseInputSchema,
  VerifyPurchaseOutputShape,
} from "./verify-purchase-tool";

/**
 * Stdio MCP server for Claude Desktop, Claude Code or any MCP client.
 * Read-only tools, no payments:
 * - best_payment_method: local only, no network.
 * - verify_purchase: reads the product page and price APIs; writes only to
 *   your local price log and decision log (COMPRADOR_DATA_DIR).
 */
async function main() {
  const configPath = resolveCardsConfigPath();
  const server = new McpServer({
    name: "comprador-guardian",
    version: "0.2.0",
  });

  server.registerTool(
    BEST_PAYMENT_METHOD_TOOL,
    {
      title: "Best card for a purchase",
      description: BEST_PAYMENT_METHOD_DESCRIPTION,
      inputSchema: BestPaymentMethodInputShape,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    // Reload on every call so edits to cards.yaml apply without a restart.
    (input) =>
      handleBestPaymentMethod(input, () => loadCardsConfig(configPath)),
  );

  const verifyDeps = defaultVerifyDeps(configPath);
  server.registerTool(
    VERIFY_PURCHASE_TOOL,
    {
      title: "Check a purchase before paying",
      description: VERIFY_PURCHASE_DESCRIPTION,
      inputSchema: VerifyPurchaseInputSchema,
      outputSchema: VerifyPurchaseOutputShape,
      annotations: {
        // Reads the web, writes nothing outside this machine's own logs.
        readOnlyHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input) => handleVerifyPurchase(input, verifyDeps),
  );

  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; logs go to stderr.
  console.error(`comprador-guardian MCP server ready (cards: ${configPath})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
