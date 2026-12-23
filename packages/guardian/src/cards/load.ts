import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { type CardsConfig, CardsConfigSchema, LONG_DIGIT_RUN } from "./schema";

const MAX_CONFIG_BYTES = 1_000_000;

export const CARDS_CONFIG_ENV = "COMPRADOR_CARDS_CONFIG";

const configDir = fileURLToPath(new URL("../../config/", import.meta.url));
export const DEFAULT_CARDS_CONFIG_PATH = `${configDir}cards.yaml`;
export const EXAMPLE_CARDS_CONFIG_PATH = `${configDir}cards.example.yaml`;

/**
 * `message` has the details for the owner (file path, the YAML parser's
 * excerpt of the bad line, zod's report) and belongs in a local log.
 * `publicMessage` is safe to hand to whichever agent called the tool: it
 * names what's wrong and where, without quoting the file.
 */
export class CardsConfigError extends Error {
  constructor(
    message: string,
    readonly path: string,
    readonly publicMessage: string,
  ) {
    super(message);
    this.name = "CardsConfigError";
  }
}

/** Field names the schema defines; any other path segment came from the file. */
const SCHEMA_FIELDS = new Set([
  "version",
  "example",
  "currencies",
  "cards",
  "merchants",
  "offers",
  "name",
  "centsPerPoint",
  "id",
  "issuer",
  "network",
  "currency",
  "baseRate",
  "rules",
  "notes",
  "label",
  "rate",
  "categories",
  "excludeMerchants",
  "channels",
  "cap",
  "amountUsd",
  "period",
  "rateAfterCap",
  "requiresActivation",
  "activated",
  "validFrom",
  "validUntil",
  "names",
  "domains",
  "category",
  "acceptedNetworks",
  "acceptedNetworksInStore",
  "cardId",
  "merchant",
  "kind",
  "percent",
  "maxRewardUsd",
  "minSpendUsd",
  "points",
]);

/**
 * An issue path that is safe to show the calling agent: array positions and
 * schema field names pass, but record keys (which are the owner's own text)
 * become "<key>".
 */
const publicPath = (path: readonly PropertyKey[]) =>
  path
    .map((segment) =>
      typeof segment === "number" ||
      (typeof segment === "string" && SCHEMA_FIELDS.has(segment))
        ? String(segment)
        : "<key>",
    )
    .join(".");

/** Parses config text (YAML or JSON, since JSON is valid YAML). */
export function parseCardsConfig(text: string, path = "<inline>"): CardsConfig {
  // Checked on the raw text so comments count too: a card number in a YAML
  // comment is still a card number on disk and in backups.
  const numberLine = text
    .split("\n")
    .findIndex((line) => LONG_DIGIT_RUN.test(line));
  if (numberLine !== -1) {
    const where = `line ${numberLine + 1}`;
    throw new CardsConfigError(
      `${path} ${where} looks like it holds a card or account number (9 or more digits in a row). Only card names and reward rules belong in this file.`,
      path,
      `The card config has 9 or more digits in a row on ${where}, which looks like a card or account number.`,
    );
  }

  let raw: unknown;
  try {
    // Pins the yaml package's default alias limit, which stops alias-expansion
    // ("billion laughs") files, so an upgrade can't quietly loosen it.
    raw = parseYaml(text, { maxAliasCount: 100 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CardsConfigError(
      `${path} is not valid YAML: ${reason}`,
      path,
      "The card config isn't valid YAML.",
    );
  }

  const result = CardsConfigSchema.safeParse(raw);
  if (!result.success) {
    const places = [
      ...new Set(
        result.error.issues.map(
          (issue) => publicPath(issue.path) || "(top level)",
        ),
      ),
    ];
    throw new CardsConfigError(
      `${path} has problems:\n${z.prettifyError(result.error)}`,
      path,
      `The card config has problems at: ${places.slice(0, 10).join(", ")}.`,
    );
  }
  return result.data;
}

/**
 * Which file to read: the env var if set, else your own cards.yaml next to the
 * example, else the example. The path never comes from a tool call, so an
 * agent calling the tool can't point it at another file.
 */
export function resolveCardsConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env[CARDS_CONFIG_ENV]?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return existsSync(DEFAULT_CARDS_CONFIG_PATH)
    ? DEFAULT_CARDS_CONFIG_PATH
    : EXAMPLE_CARDS_CONFIG_PATH;
}

export async function loadCardsConfig(
  path = resolveCardsConfigPath(),
): Promise<CardsConfig> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    throw new CardsConfigError(
      `Can't read the card config at ${path}.`,
      path,
      "The card config file can't be read.",
    );
  }
  if (size > MAX_CONFIG_BYTES) {
    throw new CardsConfigError(
      `${path} is larger than ${MAX_CONFIG_BYTES} bytes.`,
      path,
      "The card config file is too large.",
    );
  }
  return parseCardsConfig(await readFile(path, "utf8"), path);
}
