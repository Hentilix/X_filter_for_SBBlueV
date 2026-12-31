import type { AiScanSettings, ConfidenceLevel, FilterSettings } from "./types";

export const BLOCKLIST_SCHEMA_VERSION = 1 as const;

export const PUBLIC_BLOCKLIST_CDN_URL =
  "https://cdn.jsdelivr.net/gh/Hentilix/X_filter_for_SBBlueV@main/data/blocklist.json";

export const PUBLIC_BLOCKLIST_RAW_URL =
  "https://raw.githubusercontent.com/Hentilix/X_filter_for_SBBlueV/main/data/blocklist.json";

export const ACCOUNT_AGE_THRESHOLD_DAYS = 30;
export const OLD_ACCOUNT_WEIGHT = 1.0;
export const NEW_ACCOUNT_WEIGHT = 0.2;

export const HUMAN_SOURCE_WEIGHT = 1.0;
export const AI_SOURCE_WEIGHT = 0.5;

export const VOUCH_PENALTY_MULTIPLIER = 1.5;

export const POOL_THRESHOLD_BLUE_VERIFIED = 3.0;
export const POOL_THRESHOLD_NON_BLUE = 5.0;

/**
 * Confidence tiers for client-side filtering against the public blocklist.
 * - strict: matches the pool's baseline entry threshold (blocks all pool entries)
 * - balanced: requires moderate consensus above baseline
 * - conservative: requires strong multi-reporter consensus
 */
export const CONFIDENCE_THRESHOLDS: Record<
  ConfidenceLevel,
  { blue: number; nonBlue: number }
> = {
  strict: {
    blue: POOL_THRESHOLD_BLUE_VERIFIED,
    nonBlue: POOL_THRESHOLD_NON_BLUE,
  },
  balanced: {
    blue: 4.5,
    nonBlue: 6.5,
  },
  conservative: {
    blue: 6.0,
    nonBlue: 8.0,
  },
};

export const AI_HIGH_CONFIDENCE_THRESHOLD = 0.85;
export const AI_CONSECUTIVE_HITS_THRESHOLD = 2;
export const AI_SCAN_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const AI_DEFAULT_DAILY_BUDGET = 200;
export const AI_MAX_TWEET_CHARS = 200;
export const AI_DEFAULT_BATCH_SIZE = 6;

export const DEFAULT_SLOP_RUBRIC_PROMPT = `You are a strict classifier detecting low-effort AI-generated engagement-bait / marketing-farm accounts ("AI slop") on X (Twitter), especially Chinese-language blue-check traffic-farming accounts.

Classify each item in the input JSON array as "slop" or "normal":
- "slop": Formulaic AI-generated clickbait threads, repackaged viral news/lists with exaggerated hooks, generic motivational/wealth/AI-hype engagement farming, obvious LLM-template replies designed purely to farm impressions/revenue share.
- "normal": Genuine personal opinions, original technical/artistic/news reporting, normal human conversation, humor, or ordinary promotion by real creators/projects.

Rules:
1. Be conservative: if uncertain, classify as "normal" with low confidence.
2. Never judge solely on language or blue-check status; judge based on content + bio signals.
3. Return ONLY valid JSON matching:
   {"results":[{"restId":"<string>","label":"slop"|"normal","confidence":0.0..1.0,"reason":"<short <=40 chars>"}]}`;

export const DEFAULT_FILTER_SETTINGS: FilterSettings = {
  enabled: true,
  surfaces: {
    mainTimeline: true,
    replies: true,
    quotesAndSearch: true,
  },
  protectFollowing: true,
  hideMode: "collapse",
  confidenceLevel: "strict",
  nativeActionOnReport: "off",
  slowMuteQueueEnabled: false,
  syncIntervalMinutes: 120,
  workerBaseUrl: "",
};

export const DEFAULT_AI_SCAN_SETTINGS: AiScanSettings = {
  enabled: false,
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  blueVerifiedOnly: true,
  dailyBudget: AI_DEFAULT_DAILY_BUDGET,
  batchSize: AI_DEFAULT_BATCH_SIZE,
  customPrompt: "",
  syncToPublicPool: false,
};
