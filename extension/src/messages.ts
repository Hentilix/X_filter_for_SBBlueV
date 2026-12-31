import type {
  AiScanSettings,
  FilterSettings,
  NativeActionMode,
  VoteAction,
  VoteSource,
} from "@xfilter/shared";
import type { AiScanCandidate } from "./aiScanner";

export type RuntimeMessage =
  | { type: "GET_STATE" }
  | { type: "SYNC_BLOCKLIST_NOW" }
  | { type: "UPDATE_SETTINGS"; settings: FilterSettings }
  | { type: "UPDATE_AI_SETTINGS"; aiSettings: AiScanSettings }
  | {
      type: "LOCAL_BLOCK_USER";
      restId: string;
      screenName: string;
      isBlueVerified: boolean;
      reason?: string;
      submitReport?: boolean;
      source?: VoteSource;
    }
  | {
      type: "LOCAL_WHITELIST_USER";
      restId: string;
      screenName: string;
    }
  | {
      type: "REMOVE_LOCAL_BLACKLIST";
      restId: string;
    }
  | {
      type: "REMOVE_LOCAL_WHITELIST";
      restId: string;
    }
  | {
      type: "SUBMIT_VOTE";
      targetUserId: string;
      targetHandle: string;
      targetIsBlue: boolean;
      action: VoteAction;
      source: VoteSource;
      tag?: string;
    }
  | {
      type: "ENQUEUE_SLOW_MUTE";
      restIds: string[];
    }
  | {
      type: "RECORD_SLOW_MUTE_RESULT";
      targetId: string;
      ok: boolean;
      status: number;
      error?: string;
    }
  | {
      type: "AI_SCAN_CANDIDATES";
      candidates: AiScanCandidate[];
    }
  | {
      type: "AUTH_VERIFY_TOKEN";
      workerBaseUrl: string;
      token: string;
    }
  | {
      type: "AUTH_LOGOUT";
    };

export interface PageNativeActionRequest {
  type: "XFILTER_NATIVE_ACTION_REQ";
  requestId: string;
  action: Exclude<NativeActionMode, "off">;
  targetUserId: string;
}

export interface PageNativeActionResponse {
  type: "XFILTER_NATIVE_ACTION_RES";
  requestId: string;
  ok: boolean;
  status: number;
  error?: string;
}
