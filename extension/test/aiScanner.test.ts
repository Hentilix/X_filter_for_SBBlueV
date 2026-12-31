import { describe, expect, test } from "bun:test";
import {
  DEFAULT_AI_SCAN_SETTINGS,
  type AiScanSettings,
} from "@xfilter/shared";
import {
  createInitialAiScannerState,
  filterScanCandidates,
  runAiScanBatch,
  type AiScanCandidate,
} from "../src/aiScanner";

const NOW = Date.parse("2026-12-31T16:00:00.000Z");

function makeCandidate(overrides: Partial<AiScanCandidate> = {}): AiScanCandidate {
  return {
    tweetId: "t_100",
    restId: "9001",
    screenName: "blue_slop",
    isBlueVerified: true,
    following: false,
    bio: "AI wealth & growth hacks",
    text: "震惊！只要用这3个提示词，明天就能月入十万，点赞转发领取！",
    ...overrides,
  };
}

function makeAiSettings(overrides: Partial<AiScanSettings> = {}): AiScanSettings {
  return {
    ...DEFAULT_AI_SCAN_SETTINGS,
    enabled: true,
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-test-local-only",
    model: "gpt-4o-mini",
    dailyBudget: 200,
    batchSize: 6,
    blueVerifiedOnly: true,
    syncToPublicPool: true,
    customPrompt: "",
    ...overrides,
  };
}

function mockOpenAiResponse(results: unknown[], wrapMarkdown = false): typeof fetch {
  const jsonText = JSON.stringify({ results });
  const content = wrapMarkdown ? `\`\`\`json\n${jsonText}\n\`\`\`` : jsonText;
  return (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as unknown as typeof fetch;
}

describe("BYOK AI scanner funnel and batch engine", () => {
  test("funnel skips following, whitelist, blacklist, public pool, non-blue, and 7-day normal cache", () => {
    const state = createInitialAiScannerState(NOW);
    state.normalCache["9006"] = NOW - 2 * 24 * 60 * 60 * 1000; // 2 days ago (fresh)
    state.normalCache["9007"] = NOW - 8 * 24 * 60 * 60 * 1000; // 8 days ago (expired -> eligible)

    const candidates: AiScanCandidate[] = [
      makeCandidate({ restId: "9001", following: true }),
      makeCandidate({ restId: "9002" }), // whitelisted
      makeCandidate({ restId: "9003" }), // blacklisted
      makeCandidate({ restId: "9004" }), // public pool
      makeCandidate({ restId: "9005", isBlueVerified: false }), // non-blue skipped
      makeCandidate({ restId: "9006" }), // cached normal (2d)
      makeCandidate({ restId: "9007" }), // expired cache (8d) -> eligible
      makeCandidate({ restId: "9008" }), // eligible
      makeCandidate({ restId: "9008", tweetId: "t_dup" }), // duplicate restId in same batch
    ];

    const eligible = filterScanCandidates(candidates, {
      aiSettings: makeAiSettings({ blueVerifiedOnly: true }),
      scannerState: state,
      localWhitelistIds: new Set(["9002"]),
      localBlacklistIds: new Set(["9003"]),
      publicBlocklist: {
        version: 1,
        updatedAt: "2026-12-31T16:00:00.000Z",
        entries: { "9004": { h: "pub", b: 1, s: 4, t: ["ai-slop"] } },
      },
      nowMs: NOW,
    });

    expect(eligible.map((c) => c.restId)).toEqual(["9007", "9008"]);
  });

  test("parses batched OpenAI response, truncates text <=200 chars, caches normal, blocks high-confidence slop", async () => {
    let capturedBody = "";
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"results":[{"restId":"9001","label":"slop","confidence":0.92,"reason":"AI clickbait"},{"restId":"9002","label":"normal","confidence":0.1,"reason":"Genuine dev"}]}\n```',
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const longText = "A".repeat(400);
    const res = await runAiScanBatch(
      [
        makeCandidate({ restId: "9001", tweetId: "t1", text: longText }),
        makeCandidate({ restId: "9002", tweetId: "t2", text: "Just shipped v1.0!" }),
      ],
      {
        aiSettings: makeAiSettings({ syncToPublicPool: true }),
        scannerState: createInitialAiScannerState(NOW),
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW,
        fetchImpl: mockFetch,
      },
    );

    // Verify truncation <= 200 chars in request payload
    const parsedReq = JSON.parse(capturedBody) as {
      messages: Array<{ role: string; content: string }>;
    };
    const userMsg = JSON.parse(parsedReq.messages[1]!.content) as {
      items: Array<{ restId: string; text: string }>;
    };
    expect(userMsg.items[0]!.text.length).toBeLessThanOrEqual(200);

    expect(res.scannedCount).toBe(2);
    expect(res.accountBlocks).toHaveLength(1);
    expect(res.accountBlocks[0]!.restId).toBe("9001");
    expect(res.accountBlocks[0]!.allowPublicPoolSync).toBe(true);
    expect(res.nextScannerState.normalCache["9002"]).toBe(NOW);
    expect(res.nextScannerState.dailyUsage.scannedCount).toBe(2);
  });

  test("forbids syncing to public pool when customPrompt is non-empty", async () => {
    const res = await runAiScanBatch([makeCandidate({ restId: "9010" })], {
      aiSettings: makeAiSettings({
        customPrompt: "Block anyone talking about crypto memecoins",
        syncToPublicPool: true,
      }),
      scannerState: createInitialAiScannerState(NOW),
      localWhitelistIds: new Set(),
      localBlacklistIds: new Set(),
      publicBlocklist: null,
      nowMs: NOW,
      fetchImpl: mockOpenAiResponse([
        { restId: "9010", label: "slop", confidence: 0.99, reason: "crypto" },
      ]),
    });

    expect(res.accountBlocks).toHaveLength(1);
    expect(res.accountBlocks[0]!.allowPublicPoolSync).toBe(false);
  });

  test("does not block account on single low/medium confidence hit; escalates on 2nd hit", async () => {
    const initialState = createInitialAiScannerState(NOW);

    // Hit 1 (confidence 0.65 < 0.85): hide tweet only, no account block
    const r1 = await runAiScanBatch(
      [makeCandidate({ restId: "9020", tweetId: "tweet_first" })],
      {
        aiSettings: makeAiSettings(),
        scannerState: initialState,
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW,
        fetchImpl: mockOpenAiResponse([
          { restId: "9020", label: "slop", confidence: 0.65, reason: "borderline" },
        ]),
      },
    );
    expect(r1.accountBlocks).toHaveLength(0);
    expect(r1.singleTweetHides).toEqual(["tweet_first"]);
    expect(r1.nextScannerState.hitCounts["9020"]).toBe(1);

    // Hit 2 for same account (confidence 0.70): escalates to account block
    const r2 = await runAiScanBatch(
      [makeCandidate({ restId: "9020", tweetId: "tweet_second" })],
      {
        aiSettings: makeAiSettings(),
        scannerState: r1.nextScannerState,
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW + 1000,
        fetchImpl: mockOpenAiResponse([
          { restId: "9020", label: "slop", confidence: 0.7, reason: "repeat slop" },
        ]),
      },
    );
    expect(r2.accountBlocks).toHaveLength(1);
    expect(r2.accountBlocks[0]!.restId).toBe("9020");
    expect(r2.nextScannerState.hitCounts["9020"]).toBeUndefined();
  });

  test("enforces daily budget circuit breaker without calling OpenAI API once exhausted", async () => {
    let apiCalls = 0;
    const mockFetch = (async () => {
      apiCalls++;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  results: [
                    { restId: "9031", label: "normal", confidence: 0.1, reason: "ok" },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const state = createInitialAiScannerState(NOW);
    state.dailyUsage.scannedCount = 4; // budget 5 -> only 1 slot left

    const r1 = await runAiScanBatch(
      [
        makeCandidate({ restId: "9031", tweetId: "t1" }),
        makeCandidate({ restId: "9032", tweetId: "t2" }),
      ],
      {
        aiSettings: makeAiSettings({ dailyBudget: 5 }),
        scannerState: state,
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW,
        fetchImpl: mockFetch,
      },
    );
    expect(apiCalls).toBe(1);
    expect(r1.scannedCount).toBe(1);
    expect(r1.budgetExhausted).toBe(true);

    // Next call must NOT invoke fetch at all
    const r2 = await runAiScanBatch(
      [makeCandidate({ restId: "9032", tweetId: "t2" })],
      {
        aiSettings: makeAiSettings({ dailyBudget: 5 }),
        scannerState: r1.nextScannerState,
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW + 1000,
        fetchImpl: mockFetch,
      },
    );
    expect(apiCalls).toBe(1);
    expect(r2.scannedCount).toBe(0);
    expect(r2.budgetExhausted).toBe(true);
  });

  test("propagates network/HTTP/malformed JSON errors explicitly instead of swallowing", async () => {
    const http500Fetch = (async () =>
      new Response("rate limit exceeded", { status: 429 })) as unknown as typeof fetch;

    await expect(
      runAiScanBatch([makeCandidate()], {
        aiSettings: makeAiSettings(),
        scannerState: createInitialAiScannerState(NOW),
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW,
        fetchImpl: http500Fetch,
      }),
    ).rejects.toThrow(/AI API error HTTP 429/);

    const badJsonFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "not json at all" } }],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    await expect(
      runAiScanBatch([makeCandidate()], {
        aiSettings: makeAiSettings(),
        scannerState: createInitialAiScannerState(NOW),
        localWhitelistIds: new Set(),
        localBlacklistIds: new Set(),
        publicBlocklist: null,
        nowMs: NOW,
        fetchImpl: badJsonFetch,
      }),
    ).rejects.toThrow(/AI response is not valid JSON/);
  });
});
