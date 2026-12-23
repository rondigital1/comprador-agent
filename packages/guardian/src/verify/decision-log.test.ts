import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  canonicalJson,
  type DecisionRecord,
  GENESIS_HASH,
  hashInputs,
  InMemoryDecisionLog,
  JsonlDecisionLog,
  verifyChain,
} from "./decision-log";

const entry = (decision: string) => ({
  at: "2026-12-23T12:00:00.000Z",
  url: "https://shop.com/p",
  decision,
  confidence: "high",
  reasonCodes: [],
  policyVersion: "test",
  inputHash: hashInputs({ decision }),
  sources: [],
});

describe("canonicalJson", () => {
  it("sorts keys so equal values hash equally", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe(
      '{"a":[{"d":2}],"b":1}',
    );
    expect(hashInputs({ a: 1, b: 2 })).toBe(hashInputs({ b: 2, a: 1 }));
  });
});

describe("decision log", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("chains records and detects tampering", async () => {
    const log = new InMemoryDecisionLog();
    await log.append(entry("buy_here"));
    await log.append(entry("block"));
    await log.append(entry("wait"));
    expect(log.records[0]!.prevHash).toBe(GENESIS_HASH);
    expect(verifyChain(log.records)).toBeNull();

    const tampered = log.records.map((r) => ({ ...r }));
    tampered[1]!.decision = "buy_here";
    expect(verifyChain(tampered)).toBe(2);
    expect(verifyChain([log.records[0]!, log.records[2]!])).toBe(3);
  });

  it("persists a valid chain across instances, even with concurrent appends", async () => {
    dir = await mkdtemp(join(tmpdir(), "decisions-"));
    const path = join(dir, "decisions.jsonl");
    const first = new JsonlDecisionLog(path);
    await Promise.all([
      first.append(entry("a")),
      first.append(entry("b")),
      first.append(entry("c")),
    ]);
    await new JsonlDecisionLog(path).append(entry("d"));
    const records = (await readFile(path, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as DecisionRecord);
    expect(records.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(verifyChain(records)).toBeNull();
  });
});
