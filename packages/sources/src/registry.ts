import { createBestBuyAdapter } from "./adapters/bestbuy";
import { createEbayBrowseAdapter } from "./adapters/ebay-browse";
import { createShopifyCatalogAdapter } from "./adapters/shopify-catalog";
import type { FetchLike } from "./http";
import type { SourceAdapter } from "./types";

type Env = Record<string, string | undefined>;

export type SourceConfig = {
  id: string;
  enabled: boolean;
  /** Why it is off, for the settings/diagnostics view. */
  reason?: string;
};

/**
 * Builds the enabled adapters from environment configuration.
 * To add a source: write an adapter implementing SourceAdapter, then add one
 * entry here with its enable condition.
 */
export function createSourceRegistry(
  env: Env = process.env,
  extra: ReadonlyArray<SourceAdapter> = [],
  fetchImpl?: FetchLike,
) {
  const adapters: SourceAdapter[] = [];
  const config: SourceConfig[] = [];
  const off = (value: string | undefined) => value === "0" || value === "false";

  if (off(env.SOURCE_SHOPIFY_CATALOG)) {
    config.push({
      id: "shopify_catalog",
      enabled: false,
      reason: "Turned off",
    });
  } else {
    adapters.push(
      createShopifyCatalogAdapter({
        fetch: fetchImpl,
        agentProfileUrl: env.SHOPIFY_UCP_AGENT_PROFILE || undefined,
        includeExternal: !off(env.SHOPIFY_CATALOG_EXTERNAL_OFFERS),
      }),
    );
    config.push({ id: "shopify_catalog", enabled: true });
  }

  if (env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET) {
    adapters.push(
      createEbayBrowseAdapter({
        clientId: env.EBAY_CLIENT_ID,
        clientSecret: env.EBAY_CLIENT_SECRET,
        fetch: fetchImpl,
      }),
    );
    config.push({ id: "ebay", enabled: true });
  } else {
    config.push({
      id: "ebay",
      enabled: false,
      reason: "Set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET",
    });
  }

  if (env.BESTBUY_API_KEY) {
    adapters.push(
      createBestBuyAdapter({ apiKey: env.BESTBUY_API_KEY, fetch: fetchImpl }),
    );
    config.push({ id: "bestbuy", enabled: true });
  } else {
    config.push({
      id: "bestbuy",
      enabled: false,
      reason: "Set BESTBUY_API_KEY",
    });
  }

  for (const adapter of extra) {
    adapters.push(adapter);
    config.push({ id: adapter.id, enabled: true });
  }
  return { adapters, config };
}
