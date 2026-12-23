import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadCardsConfig, resolveCardsConfigPath } from "../cards/load";
import {
  BEST_PAYMENT_METHOD_DESCRIPTION,
  BEST_PAYMENT_METHOD_TOOL,
  BestPaymentMethodInputShape,
  handleBestPaymentMethod,
} from "./best-payment-method";

/**
 * Stdio MCP server for Claude Desktop, Claude Code or any MCP client.
 * Read-only: one tool, no network calls, no payments.
 */
async function main() {
  const configPath = resolveCardsConfigPath();
  const server = new McpServer({
    name: "comprador-guardian",
    version: "0.1.0",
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

  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; logs go to stderr.
  console.error(`comprador-guardian MCP server ready (cards: ${configPath})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
