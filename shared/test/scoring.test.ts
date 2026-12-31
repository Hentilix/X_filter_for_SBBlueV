import { describe, expect, test } from "bun:test";
import {
  compileBlocklist,
  computeVoteWeight,
  deduplicateVotes,
  getAccountAgeWeight,
  getPoolThreshold,
  scoreTargetVotes,
  type VoteRecord,
} from "../src/index";

const NOW = Date.parse("2026-12-31T16:00:00.000Z");
const OLD_CREATED = "2026-01-01T00:00:00.000Z"; // > 30 days
const EXACT_30D_CREATED = "2026-12-01T16:00:00.000Z"; // exactly 30 days
const NEW_CREATED = "2026-12-20T00:00:00.000Z"; // < 30 days

function makeVote(overrides: Partial<VoteRecord> = {}): VoteRecord {
  return {
    githubUserId: "gh_1",
    githubCreatedAt: OLD_CREATED,
    targetUserId: "1234567890",
    targetHandle: "slop_bluev",
    targetIsBlue: true,
    action: "report",
    source: "human",
    tag: "ai-slop",
    updatedAt: NOW - 1000,
    ...overrides,
  };
}

describe("account age and vote weights", () => {
  test("assigns 1.0 to accounts >= 30 days old and 0.2 to accounts < 30 days", () => {
    expect(getAccountAgeWeight(OLD_CREATED, NOW)).toBe(1.0);
    expect(getAccountAgeWeight(EXACT_30D_CREATED, NOW)).toBe(1.0);
    expect(getAccountAgeWeight(NEW_CREATED, NOW)).toBe(0.2);
  });

  test("throws on invalid githubCreatedAt timestamp", () => {
    expect(() => getAccountAgeWeight("not-a-date", NOW)).toThrow();
  });

  test("combines account age weight and source weight", () => {
    expect(computeVoteWeight(OLD_CREATED, "human", NOW)).toBe(1.0);
    expect(computeVoteWeight(OLD_CREATED, "ai", NOW)).toBe(0.5);
    expect(computeVoteWeight(NEW_CREATED, "human", NOW)).toBe(0.2);
    expect(computeVoteWeight(NEW_CREATED, "ai", NOW)).toBe(0.1);
  });
});

describe("vote deduplication and consensus scoring", () => {
  test("deduplicates by (githubUserId, targetUserId) keeping latest updatedAt", () => {
    const votes: VoteRecord[] = [
      makeVote({ githubUserId: "u1", action: "report", updatedAt: 100 }),
      makeVote({ githubUserId: "u1", action: "vouch", updatedAt: 200 }),
      makeVote({ githubUserId: "u1", action: "report", updatedAt: 150 }),
    ];
    const deduped = deduplicateVotes(votes);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]!.action).toBe("vouch");
    expect(deduped[0]!.updatedAt).toBe(200);
  });

  test("enforces dual thresholds: 3.0 for blue verified, 5.0 for non-blue", () => {
    expect(getPoolThreshold(true)).toBe(3.0);
    expect(getPoolThreshold(false)).toBe(5.0);

    // 3 old human reports -> net 3.0 -> included for blueV, excluded for non-blue
    const threeReports = ["u1", "u2", "u3"].map((id) =>
      makeVote({ githubUserId: id, targetIsBlue: true }),
    );
    const blueSummary = scoreTargetVotes(threeReports, NOW);
    expect(blueSummary.netScore).toBe(3.0);
    expect(blueSummary.included).toBe(true);

    const nonBlueReports = ["u1", "u2", "u3", "u4"].map((id) =>
      makeVote({ githubUserId: id, targetIsBlue: false }),
    );
    const nonBlueBelow = scoreTargetVotes(nonBlueReports, NOW);
    expect(nonBlueBelow.netScore).toBe(4.0);
    expect(nonBlueBelow.included).toBe(false);

    const nonBlueAtThreshold = [
      ...nonBlueReports,
      makeVote({ githubUserId: "u5", targetIsBlue: false }),
    ];
    const nonBlueIncluded = scoreTargetVotes(nonBlueAtThreshold, NOW);
    expect(nonBlueIncluded.netScore).toBe(5.0);
    expect(nonBlueIncluded.included).toBe(true);
  });

  test("prevents sybil spam from brand-new accounts and AI-only low weight", () => {
    // 10 brand-new accounts reporting = 10 * 0.2 = 2.0 < 3.0
    const newSybilVotes = Array.from({ length: 10 }, (_, i) =>
      makeVote({
        githubUserId: `new_${i}`,
        githubCreatedAt: NEW_CREATED,
        source: "human",
      }),
    );
    const sybilSummary = scoreTargetVotes(newSybilVotes, NOW);
    expect(sybilSummary.netScore).toBe(2.0);
    expect(sybilSummary.included).toBe(false);

    // 6 old accounts with AI source = 6 * 0.5 = 3.0 >= 3.0
    const sixAiVotes = Array.from({ length: 6 }, (_, i) =>
      makeVote({
        githubUserId: `ai_${i}`,
        githubCreatedAt: OLD_CREATED,
        source: "ai",
      }),
    );
    const aiSummary = scoreTargetVotes(sixAiVotes, NOW);
    expect(aiSummary.netScore).toBe(3.0);
    expect(aiSummary.included).toBe(true);
  });

  test("self-heals when vouch votes push net score below threshold", () => {
    // 4 old human reports (4.0) + 1 old human vouch (-1.5) = 2.5 < 3.0
    const votes: VoteRecord[] = [
      makeVote({ githubUserId: "u1", action: "report" }),
      makeVote({ githubUserId: "u2", action: "report" }),
      makeVote({ githubUserId: "u3", action: "report" }),
      makeVote({ githubUserId: "u4", action: "report" }),
      makeVote({ githubUserId: "v1", action: "vouch" }),
    ];
    const summary = scoreTargetVotes(votes, NOW);
    expect(summary.reportWeight).toBe(4.0);
    expect(summary.vouchWeight).toBe(1.0);
    expect(summary.netScore).toBe(2.5);
    expect(summary.included).toBe(false);

    const compiled = compileBlocklist(votes, NOW);
    expect(Object.keys(compiled.entries)).toHaveLength(0);
  });

  test("compiles deterministic blocklist.json with sorted keys and top tags", () => {
    const votes: VoteRecord[] = [
      // Target 999 (blue, 3.0 -> included)
      makeVote({
        githubUserId: "u1",
        targetUserId: "999",
        targetHandle: "bot_b",
        tag: "engagement-bait",
      }),
      makeVote({
        githubUserId: "u2",
        targetUserId: "999",
        targetHandle: "bot_b",
        tag: "ai-slop",
      }),
      makeVote({
        githubUserId: "u3",
        targetUserId: "999",
        targetHandle: "bot_b_renamed",
        tag: "ai-slop",
        updatedAt: NOW,
      }),
      // Target 111 (blue, 3.5 -> included, sorts before 999)
      makeVote({ githubUserId: "u1", targetUserId: "111", targetHandle: "bot_a" }),
      makeVote({ githubUserId: "u2", targetUserId: "111", targetHandle: "bot_a" }),
      makeVote({ githubUserId: "u3", targetUserId: "111", targetHandle: "bot_a" }),
      makeVote({
        githubUserId: "u4",
        targetUserId: "111",
        targetHandle: "bot_a",
        source: "ai",
      }),
      // Target 555 (only 1 report -> excluded)
      makeVote({ githubUserId: "u1", targetUserId: "555", targetHandle: "innocent" }),
    ];

    const doc = compileBlocklist(votes, NOW);
    expect(doc.version).toBe(1);
    expect(doc.updatedAt).toBe("2026-12-31T16:00:00.000Z");
    expect(Object.keys(doc.entries)).toEqual(["111", "999"]);
    expect(doc.entries["999"]).toEqual({
      h: "bot_b_renamed",
      b: 1,
      s: 3,
      t: ["ai-slop", "engagement-bait"],
    });
    expect(doc.entries["111"]).toEqual({
      h: "bot_a",
      b: 1,
      s: 3.5,
      t: ["ai-slop"],
    });
  });

  test("rejects empty or mixed targetUserId arrays in scoreTargetVotes", () => {
    expect(() => scoreTargetVotes([], NOW)).toThrow();
    expect(() =>
      scoreTargetVotes(
        [
          makeVote({ targetUserId: "100" }),
          makeVote({ githubUserId: "u2", targetUserId: "200" }),
        ],
        NOW,
      ),
    ).toThrow();
  });
});
