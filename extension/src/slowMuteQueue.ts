export const SLOW_MUTE_MIN_INTERVAL_MS = 30_000;
export const SLOW_MUTE_BASE_BACKOFF_MS = 5 * 60_000; // 5 minutes
export const SLOW_MUTE_MAX_BACKOFF_MS = 60 * 60_000; // 60 minutes

export interface SlowMuteQueueState {
  pendingIds: string[];
  syncedIds: string[];
  lastRunAt: number;
  pausedUntil: number;
  consecutiveErrors: number;
  lastError: string | null;
}

export const INITIAL_SLOW_MUTE_QUEUE_STATE: SlowMuteQueueState = {
  pendingIds: [],
  syncedIds: [],
  lastRunAt: 0,
  pausedUntil: 0,
  consecutiveErrors: 0,
  lastError: null,
};

export function enqueueSlowMuteIds(
  state: SlowMuteQueueState,
  restIds: readonly string[],
): SlowMuteQueueState {
  const syncedSet = new Set(state.syncedIds);
  const pendingSet = new Set(state.pendingIds);
  const nextPending = [...state.pendingIds];

  for (const id of restIds) {
    if (!syncedSet.has(id) && !pendingSet.has(id)) {
      pendingSet.add(id);
      nextPending.push(id);
    }
  }

  return {
    ...state,
    pendingIds: nextPending,
  };
}

export function canProcessNextSlowMute(
  state: SlowMuteQueueState,
  nowMs: number = Date.now(),
): { ready: boolean; reason?: string; nextTargetId?: string } {
  if (state.pendingIds.length === 0) {
    return { ready: false, reason: "queue_empty" };
  }
  if (nowMs < state.pausedUntil) {
    return { ready: false, reason: "backoff_paused" };
  }
  if (state.lastRunAt > 0 && nowMs - state.lastRunAt < SLOW_MUTE_MIN_INTERVAL_MS) {
    return { ready: false, reason: "rate_limited" };
  }
  return { ready: true, nextTargetId: state.pendingIds[0] };
}

export function recordSlowMuteOutcome(
  state: SlowMuteQueueState,
  targetId: string,
  outcome: { ok: boolean; status: number; error?: string },
  nowMs: number = Date.now(),
): SlowMuteQueueState {
  if (outcome.ok) {
    const remaining = state.pendingIds.filter((id) => id !== targetId);
    const synced = state.syncedIds.includes(targetId)
      ? state.syncedIds
      : [...state.syncedIds, targetId];
    return {
      ...state,
      pendingIds: remaining,
      syncedIds: synced,
      lastRunAt: nowMs,
      pausedUntil: 0,
      consecutiveErrors: 0,
      lastError: null,
    };
  }

  // On 429 (Too Many Requests) or 403 (Forbidden/Challenge), pause with exponential backoff
  const nextErrors = state.consecutiveErrors + 1;
  const backoffMs = Math.min(
    SLOW_MUTE_MAX_BACKOFF_MS,
    SLOW_MUTE_BASE_BACKOFF_MS * Math.pow(2, nextErrors - 1),
  );
  const shouldPause = outcome.status === 429 || outcome.status === 403;

  return {
    ...state,
    lastRunAt: nowMs,
    consecutiveErrors: nextErrors,
    pausedUntil: shouldPause ? nowMs + backoffMs : nowMs + SLOW_MUTE_MIN_INTERVAL_MS,
    lastError:
      outcome.error ??
      `Native mute failed with HTTP ${outcome.status}${shouldPause ? " (auto-paused)" : ""}`,
  };
}
