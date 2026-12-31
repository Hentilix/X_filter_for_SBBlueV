import {
  AI_CONSECUTIVE_HITS_THRESHOLD,
  AI_HIGH_CONFIDENCE_THRESHOLD,
  AI_SCAN_CACHE_TTL_MS,
  type AiJudgment,
  type AiScanSettings,
  type BlocklistDocument,
} from "@xfilter/shared";
import { classifyBatchWithOpenAI, type AiPromptItem } from "./aiClient";

export interface AiScanCandidate {
  tweetId: string;
  restId: string;
  screenName: string;
  isBlueVerified: boolean;
  following: boolean;
  bio: string;
  text: string;
}

export interface AiDailyUsage {
  dateKey: string; // YYYY-MM-DD (UTC)
  scannedCount: number;
}

export interface AiScannerState {
  dailyUsage: AiDailyUsage;
  /** restId -> timestamp (ms) when judged normal; valid for 7 days */
  normalCache: Record<string, number>;
  /** restId -> consecutive low/medium-confidence slop hits */
  hitCounts: Record<string, number>;
  /** tweetIds hidden due to single-tweet low/medium-confidence slop */
  hiddenTweetIds: string[];
  lastError: string | null;
}

export interface AiScanBatchContext {
  aiSettings: AiScanSettings;
  scannerState: AiScannerState;
  localWhitelistIds: ReadonlySet<string>;
  localBlacklistIds: ReadonlySet<string>;
  publicBlocklist: BlocklistDocument | null;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

export interface AiAccountBlockAction {
  restId: string;
  screenName: string;
  isBlueVerified: boolean;
  confidence: number;
  reason: string;
  allowPublicPoolSync: boolean;
}

export interface AiScanBatchResult {
  nextScannerState: AiScannerState;
  scannedCount: number;
  budgetExhausted: boolean;
  accountBlocks: AiAccountBlockAction[];
  singleTweetHides: string[];
  judgments: AiJudgment[];
}

export function getUtcDateKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function createInitialAiScannerState(
  nowMs: number = Date.now(),
): AiScannerState {
  return {
    dailyUsage: { dateKey: getUtcDateKey(nowMs), scannedCount: 0 },
    normalCache: {},
    hitCounts: {},
    hiddenTweetIds: [],
    lastError: null,
  };
}

export function normalizeDailyUsage(
  usage: AiDailyUsage,
  nowMs: number = Date.now(),
): AiDailyUsage {
  const today = getUtcDateKey(nowMs);
  if (usage.dateKey !== today) {
    return { dateKey: today, scannedCount: 0 };
  }
  return usage;
}

export function pruneExpiredNormalCache(
  normalCache: Record<string, number>,
  nowMs: number = Date.now(),
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [restId, ts] of Object.entries(normalCache)) {
    if (nowMs - ts < AI_SCAN_CACHE_TTL_MS) {
      next[restId] = ts;
    }
  }
  return next;
}

/**
 * Token-saving funnel: filters out accounts that should never be sent to LLM.
 * Deduplicates by restId within the candidate list.
 */
export function filterScanCandidates(
  candidates: readonly AiScanCandidate[],
  ctx: Pick<
    AiScanBatchContext,
    | "aiSettings"
    | "scannerState"
    | "localWhitelistIds"
    | "localBlacklistIds"
    | "publicBlocklist"
    | "nowMs"
  >,
): AiScanCandidate[] {
  if (!ctx.aiSettings.enabled) return [];

  const nowMs = ctx.nowMs ?? Date.now();
  const seenRestIds = new Set<string>();
  const eligible: AiScanCandidate[] = [];

  for (const c of candidates) {
    if (seenRestIds.has(c.restId)) continue;
    if (c.following) continue;
    if (ctx.localWhitelistIds.has(c.restId)) continue;
    if (ctx.localBlacklistIds.has(c.restId)) continue;
    if (ctx.publicBlocklist?.entries[c.restId]) continue;
    if (ctx.aiSettings.blueVerifiedOnly && !c.isBlueVerified) continue;

    const cachedNormalTs = ctx.scannerState.normalCache[c.restId];
    if (cachedNormalTs !== undefined && nowMs - cachedNormalTs < AI_SCAN_CACHE_TTL_MS) {
      continue;
    }

    seenRestIds.add(c.restId);
    eligible.push(c);
  }

  return eligible;
}

/**
 * Runs one bounded batch of BYOK AI scanning, enforcing:
 * - Hard daily budget circuit breaker
 * - Custom prompt isolation (never syncs to public pool if custom prompt is set)
 * - Anti-hallucination: low/medium confidence hides single tweet and counts hits;
 *   account-level block only on confidence >= 0.85 or >= 2 hits
 */
export async function runAiScanBatch(
  candidates: readonly AiScanCandidate[],
  ctx: AiScanBatchContext,
): Promise<AiScanBatchResult> {
  const nowMs = ctx.nowMs ?? Date.now();
  const usage = normalizeDailyUsage(ctx.scannerState.dailyUsage, nowMs);
  const prunedNormalCache = pruneExpiredNormalCache(ctx.scannerState.normalCache, nowMs);

  const remainingBudget = Math.max(0, ctx.aiSettings.dailyBudget - usage.scannedCount);
  if (!ctx.aiSettings.enabled || remainingBudget === 0) {
    return {
      nextScannerState: {
        ...ctx.scannerState,
        dailyUsage: usage,
        normalCache: prunedNormalCache,
      },
      scannedCount: 0,
      budgetExhausted: remainingBudget === 0,
      accountBlocks: [],
      singleTweetHides: [],
      judgments: [],
    };
  }

  const eligible = filterScanCandidates(candidates, { ...ctx, nowMs });
  const clampedBatchSize = Math.max(1, Math.min(10, ctx.aiSettings.batchSize));
  const batch = eligible.slice(0, Math.min(clampedBatchSize, remainingBudget));

  if (batch.length === 0) {
    return {
      nextScannerState: {
        ...ctx.scannerState,
        dailyUsage: usage,
        normalCache: prunedNormalCache,
      },
      scannedCount: 0,
      budgetExhausted: false,
      accountBlocks: [],
      singleTweetHides: [],
      judgments: [],
    };
  }

  const promptItems: AiPromptItem[] = batch.map((c) => ({
    restId: c.restId,
    screenName: c.screenName,
    isBlueVerified: c.isBlueVerified,
    bio: c.bio,
    text: c.text,
  }));

  const { judgments, isCustomPrompt } = await classifyBatchWithOpenAI(
    ctx.aiSettings,
    promptItems,
    { fetchImpl: ctx.fetchImpl },
  );

  const candidateByRestId = new Map(batch.map((c) => [c.restId, c]));
  const nextNormalCache = { ...prunedNormalCache };
  const nextHitCounts = { ...ctx.scannerState.hitCounts };
  const hiddenTweetSet = new Set(ctx.scannerState.hiddenTweetIds);

  const accountBlocks: AiAccountBlockAction[] = [];
  const singleTweetHides: string[] = [];

  // Custom prompt strictly disables public pool sync
  const allowPublicPoolSync = ctx.aiSettings.syncToPublicPool && !isCustomPrompt;

  for (const j of judgments) {
    const candidate = candidateByRestId.get(j.restId);
    if (!candidate) continue;

    if (j.label === "normal") {
      nextNormalCache[j.restId] = nowMs;
      delete nextHitCounts[j.restId];
      continue;
    }

    // label === "slop"
    if (j.confidence >= AI_HIGH_CONFIDENCE_THRESHOLD) {
      delete nextHitCounts[j.restId];
      accountBlocks.push({
        restId: candidate.restId,
        screenName: candidate.screenName,
        isBlueVerified: candidate.isBlueVerified,
        confidence: j.confidence,
        reason: j.reason || "AI slop (high confidence)",
        allowPublicPoolSync,
      });
    } else {
      const hits = (nextHitCounts[j.restId] ?? 0) + 1;
      nextHitCounts[j.restId] = hits;
      hiddenTweetSet.add(candidate.tweetId);
      singleTweetHides.push(candidate.tweetId);

      if (hits >= AI_CONSECUTIVE_HITS_THRESHOLD) {
        delete nextHitCounts[j.restId];
        accountBlocks.push({
          restId: candidate.restId,
          screenName: candidate.screenName,
          isBlueVerified: candidate.isBlueVerified,
          confidence: j.confidence,
          reason: j.reason || `AI slop (${hits} hits)`,
          allowPublicPoolSync,
        });
      }
    }
  }

  // Keep hiddenTweetIds bounded to latest 500
  const hiddenTweetIds = Array.from(hiddenTweetSet).slice(-500);
  const nextUsage: AiDailyUsage = {
    dateKey: usage.dateKey,
    scannedCount: usage.scannedCount + batch.length,
  };

  return {
    nextScannerState: {
      dailyUsage: nextUsage,
      normalCache: nextNormalCache,
      hitCounts: nextHitCounts,
      hiddenTweetIds,
      lastError: null,
    },
    scannedCount: batch.length,
    budgetExhausted: nextUsage.scannedCount >= ctx.aiSettings.dailyBudget,
    accountBlocks,
    singleTweetHides,
    judgments,
  };
}
