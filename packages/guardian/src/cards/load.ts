import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { type CardsConfig, CardsConfigSchema } from "./schema";

const MAX_CONFIG_BYTES = 1_000_000;

export const CARDS_CONFIG_ENV = "COMPRADOR_CARDS_CONFIG";

const configDir = fileURLToPath(new URL("../../config/", import.meta.url));
export const DEFAULT_CARDS_CONFIG_PATH = `${configDir}cards.yaml`;
export const EXAMPLE_CARDS_CONFIG_PATH = `${configDir}cards.example.yaml`;

export class CardsConfigError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "CardsConfigError";
  }
}

/** Parses config text (YAML or JSON, since JSON is valid YAML). */
export function parseCardsConfig(text: string, path = "<inline>"): CardsConfig {
  let raw: unknown;
  try {
    // maxAliasCount guards against alias-expansion ("billion laughs") files.
    raw = parseYaml(text, { maxAliasCount: 100 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CardsConfigError(`${path} is not valid YAML: ${reason}`, path);
  }

  const result = CardsConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new CardsConfigError(
      `${path} has problems:\n${z.prettifyError(result.error)}`,
      path,
    );
  }
  return result.data;
}

/**
 * Which file to read: the env var if set, else your own cards.yaml next to the
 * example, else the example. The path never comes from a tool call, so an
 * agent calling the tool can't point it at another file.
 */
export function resolveCardsConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env[CARDS_CONFIG_ENV]?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return existsSync(DEFAULT_CARDS_CONFIG_PATH)
    ? DEFAULT_CARDS_CONFIG_PATH
    : EXAMPLE_CARDS_CONFIG_PATH;
}

export async function loadCardsConfig(path = resolveCardsConfigPath()): Promise<CardsConfig> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    throw new CardsConfigError(`Can't read the card config at ${path}.`, path);
  }
  if (size > MAX_CONFIG_BYTES) {
    throw new CardsConfigError(`${path} is larger than ${MAX_CONFIG_BYTES} bytes.`, path);
  }
  return parseCardsConfig(await readFile(path, "utf8"), path);
}
