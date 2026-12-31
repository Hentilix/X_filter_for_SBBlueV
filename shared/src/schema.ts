import { BLOCKLIST_SCHEMA_VERSION } from "./constants";
import type { BlocklistDocument, BlocklistEntry, VotePayload } from "./types";

const REST_ID_RE = /^\d{1,25}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{0,50}$/;

export function isValidRestId(value: unknown): value is string {
  return typeof value === "string" && REST_ID_RE.test(value);
}

export function validateBlocklistEntry(
  restId: string,
  raw: unknown,
): BlocklistEntry {
  if (!isValidRestId(restId)) {
    throw new Error(`Invalid rest_id key in blocklist: "${restId}"`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Blocklist entry for ${restId} must be an object`);
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.h !== "string") {
    throw new Error(`Blocklist entry ${restId}.h must be a string`);
  }
  if (obj.b !== 0 && obj.b !== 1) {
    throw new Error(`Blocklist entry ${restId}.b must be 0 or 1`);
  }
  if (typeof obj.s !== "number" || !Number.isFinite(obj.s)) {
    throw new Error(`Blocklist entry ${restId}.s must be a finite number`);
  }
  if (!Array.isArray(obj.t) || !obj.t.every((item) => typeof item === "string")) {
    throw new Error(`Blocklist entry ${restId}.t must be a string array`);
  }

  return {
    h: obj.h,
    b: obj.b,
    s: obj.s,
    t: obj.t,
  };
}

export function validateBlocklistDocument(raw: unknown): BlocklistDocument {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Blocklist document must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  if (obj.version !== BLOCKLIST_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported blocklist version: ${String(obj.version)} (expected ${BLOCKLIST_SCHEMA_VERSION})`,
    );
  }
  if (typeof obj.updatedAt !== "string" || Number.isNaN(Date.parse(obj.updatedAt))) {
    throw new Error("Blocklist updatedAt must be a valid ISO timestamp string");
  }
  if (
    typeof obj.entries !== "object" ||
    obj.entries === null ||
    Array.isArray(obj.entries)
  ) {
    throw new Error("Blocklist entries must be an object map");
  }

  const entries: Record<string, BlocklistEntry> = {};
  for (const [restId, entryRaw] of Object.entries(
    obj.entries as Record<string, unknown>,
  )) {
    entries[restId] = validateBlocklistEntry(restId, entryRaw);
  }

  return {
    version: BLOCKLIST_SCHEMA_VERSION,
    updatedAt: obj.updatedAt,
    entries,
  };
}

export function validateVotePayload(raw: unknown): VotePayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Vote payload must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  if (!isValidRestId(obj.targetUserId)) {
    throw new Error("targetUserId must be a numeric X rest_id string");
  }
  if (typeof obj.targetHandle !== "string" || !HANDLE_RE.test(obj.targetHandle)) {
    throw new Error("targetHandle must be a valid X screen_name (or empty string)");
  }
  if (typeof obj.targetIsBlue !== "boolean") {
    throw new Error("targetIsBlue must be a boolean");
  }
  if (obj.action !== "report" && obj.action !== "vouch") {
    throw new Error('action must be "report" or "vouch"');
  }
  if (obj.source !== "human" && obj.source !== "ai") {
    throw new Error('source must be "human" or "ai"');
  }
  if (obj.tag !== undefined) {
    if (typeof obj.tag !== "string" || obj.tag.length > 32) {
      throw new Error("tag must be a string up to 32 characters");
    }
  }

  return {
    targetUserId: obj.targetUserId,
    targetHandle: obj.targetHandle,
    targetIsBlue: obj.targetIsBlue,
    action: obj.action,
    source: obj.source,
    tag: obj.tag?.trim() || undefined,
  };
}
