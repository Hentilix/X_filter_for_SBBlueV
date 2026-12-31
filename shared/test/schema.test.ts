import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateBlocklistDocument, validateVotePayload } from "../src/index";

describe("schema validation", () => {
  test("validates repository data/blocklist.json", () => {
    const path = resolve(import.meta.dir, "../../data/blocklist.json");
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const doc = validateBlocklistDocument(raw);
    expect(doc.version).toBe(1);
    expect(typeof doc.updatedAt).toBe("string");
    expect(typeof doc.entries).toBe("object");
  });

  test("rejects invalid blocklist documents", () => {
    expect(() => validateBlocklistDocument(null)).toThrow();
    expect(() =>
      validateBlocklistDocument({
        version: 2,
        updatedAt: "2026-12-31T16:00:00.000Z",
        entries: {},
      }),
    ).toThrow();
    expect(() =>
      validateBlocklistDocument({
        version: 1,
        updatedAt: "2026-12-31T16:00:00.000Z",
        entries: {
          not_a_number: { h: "foo", b: 1, s: 3, t: [] },
        },
      }),
    ).toThrow();
    expect(() =>
      validateBlocklistDocument({
        version: 1,
        updatedAt: "2026-12-31T16:00:00.000Z",
        entries: {
          "12345": { h: "foo", b: 2, s: 3, t: [] },
        },
      }),
    ).toThrow();
  });

  test("validates and rejects VotePayload", () => {
    const valid = validateVotePayload({
      targetUserId: "987654321",
      targetHandle: "slop_acc_1",
      targetIsBlue: true,
      action: "report",
      source: "human",
      tag: "ai-slop",
    });
    expect(valid.targetUserId).toBe("987654321");

    expect(() =>
      validateVotePayload({
        targetUserId: "abc",
        targetHandle: "ok",
        targetIsBlue: true,
        action: "report",
        source: "human",
      }),
    ).toThrow();

    expect(() =>
      validateVotePayload({
        targetUserId: "123",
        targetHandle: "ok",
        targetIsBlue: true,
        action: "ban",
        source: "human",
      }),
    ).toThrow();
  });
});
