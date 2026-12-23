import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { resolveDataDir } from "./price-log";

/**
 * An append-only, hash-chained record of every verdict.
 *
 * Each line stores what the decision rested on (a hash of the inputs, the
 * sources and when they were read, the policy version) and the hash of the
 * line before it. Editing or deleting a past line breaks the chain, which
 * verifyChain() detects. It's the same idea as a ledger's audit trail: you can
 * always answer "why did it say Buy on Dec 23?".
 *
 * Appends are serialized within one server process. Two processes writing
 * the same file (Claude Desktop and Claude Code at once) can fork the chain;
 * verifyChain() shows where.
 */

export type DecisionRecord = {
  seq: number;
  at: string;
  url: string;
  decision: string;
  confidence: string;
  reasonCodes: string[];
  policyVersion: string;
  /** sha256 of the canonical JSON of everything the policy saw. */
  inputHash: string;
  sources: { kind: string; url?: string; observedAt: string }[];
  prevHash: string;
  hash: string;
};

export const GENESIS_HASH = "0".repeat(64);

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** JSON with sorted keys, so the same value always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== "function")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const hashInputs = (inputs: unknown) => sha256(canonicalJson(inputs));

const hashRecord = (record: Omit<DecisionRecord, "hash">) =>
  sha256(canonicalJson(record));

export interface DecisionLog {
  append(
    entry: Omit<DecisionRecord, "seq" | "prevHash" | "hash">,
  ): Promise<DecisionRecord>;
}

export class JsonlDecisionLog implements DecisionLog {
  /** Serializes appends from this process so seq and prevHash stay consistent. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly path: string = join(resolveDataDir(), "decisions.jsonl"),
  ) {}

  private async last(): Promise<DecisionRecord | null> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const lines = text.trimEnd().split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]!) as DecisionRecord;
      } catch {
        // A torn last line; the chain check will report it.
      }
    }
    return null;
  }

  append(
    entry: Omit<DecisionRecord, "seq" | "prevHash" | "hash">,
  ): Promise<DecisionRecord> {
    const run = this.queue.then(async () => {
      const previous = await this.last();
      const base = {
        ...entry,
        seq: (previous?.seq ?? 0) + 1,
        prevHash: previous?.hash ?? GENESIS_HASH,
      };
      const record: DecisionRecord = { ...base, hash: hashRecord(base) };
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await appendFile(this.path, `${JSON.stringify(record)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await chmod(this.path, 0o600);
      return record;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

export class InMemoryDecisionLog implements DecisionLog {
  readonly records: DecisionRecord[] = [];
  async append(entry: Omit<DecisionRecord, "seq" | "prevHash" | "hash">) {
    const previous = this.records.at(-1);
    const base = {
      ...entry,
      seq: (previous?.seq ?? 0) + 1,
      prevHash: previous?.hash ?? GENESIS_HASH,
    };
    const record: DecisionRecord = { ...base, hash: hashRecord(base) };
    this.records.push(record);
    return record;
  }
}

/** Returns the seq of the first broken record, or null when the chain is intact. */
export function verifyChain(records: readonly DecisionRecord[]): number | null {
  let prev = GENESIS_HASH;
  for (const record of records) {
    const { hash, ...rest } = record;
    if (record.prevHash !== prev || hashRecord(rest) !== hash) {
      return record.seq;
    }
    prev = hash;
  }
  return null;
}
