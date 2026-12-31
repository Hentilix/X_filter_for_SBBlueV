export type FilterSurface = "mainTimeline" | "replies" | "quotesAndSearch";

export type ConfidenceLevel = "strict" | "balanced" | "conservative";

export type HideMode = "hide" | "collapse";

export type NativeActionMode = "off" | "mute" | "block";

export type VoteAction = "report" | "vouch";

export type VoteSource = "human" | "ai";

export interface BlocklistEntry {
  /** Last known @handle (screen_name), informational only; rest_id is primary key */
  h: string;
  /** 1 if X Blue verified, 0 otherwise */
  b: 0 | 1;
  /** Net weighted consensus score */
  s: number;
  /** Short classification tags */
  t: string[];
}

export interface BlocklistDocument {
  version: 1;
  updatedAt: string;
  entries: Record<string, BlocklistEntry>;
}

export interface XUserMetadata {
  restId: string;
  screenName: string;
  isBlueVerified: boolean;
  following: boolean;
  bio?: string;
  updatedAt?: number;
}

export interface LocalUserEntry {
  restId: string;
  screenName: string;
  addedAt: number;
  reason?: string;
}

export interface FilterSettings {
  enabled: boolean;
  surfaces: Record<FilterSurface, boolean>;
  protectFollowing: boolean;
  hideMode: HideMode;
  confidenceLevel: ConfidenceLevel;
  nativeActionOnReport: NativeActionMode;
  slowMuteQueueEnabled: boolean;
  syncIntervalMinutes: number;
  workerBaseUrl: string;
}

export type FilterDecisionReason =
  | "extension_disabled"
  | "surface_disabled"
  | "local_whitelist"
  | "following_protected"
  | "local_blacklist"
  | "public_blocklist"
  | "not_matched";

export interface FilterDecision {
  shouldBlock: boolean;
  reason: FilterDecisionReason;
  hideMode: HideMode;
  publicEntry?: BlocklistEntry;
}

export interface VoteRecord {
  githubUserId: string;
  githubCreatedAt: string;
  targetUserId: string;
  targetHandle: string;
  targetIsBlue: boolean;
  action: VoteAction;
  source: VoteSource;
  tag?: string;
  updatedAt: number;
}

export interface TargetScoreSummary {
  targetUserId: string;
  targetHandle: string;
  targetIsBlue: boolean;
  reportWeight: number;
  vouchWeight: number;
  netScore: number;
  threshold: number;
  included: boolean;
  tags: string[];
  voteCount: number;
}

export interface VotePayload {
  targetUserId: string;
  targetHandle: string;
  targetIsBlue: boolean;
  action: VoteAction;
  source: VoteSource;
  tag?: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  githubUserId?: string;
  githubLogin?: string;
  githubCreatedAt?: string;
  accountWeight?: number;
}

export interface AiScanSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  blueVerifiedOnly: boolean;
  dailyBudget: number;
  batchSize: number;
  customPrompt: string;
  syncToPublicPool: boolean;
}

export interface AiJudgment {
  restId: string;
  label: "slop" | "normal";
  confidence: number;
  reason: string;
}
