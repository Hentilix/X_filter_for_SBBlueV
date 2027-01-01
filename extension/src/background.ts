import { isValidRestId } from "@xfilter/shared";
import { runAiScanBatch } from "./aiScanner";
import { syncPublicBlocklist } from "./blocklistSync";
import type { RuntimeMessage } from "./messages";
import { enqueueSlowMuteIds, recordSlowMuteOutcome } from "./slowMuteQueue";
import {
  STORAGE_KEYS,
  loadExtensionState,
  saveAiScannerState,
  saveAiSettings,
  saveAuthSession,
  saveLocalBlacklist,
  saveLocalWhitelist,
  saveSettings,
  saveSlowMuteQueue,
} from "./storage";

const SYNC_ALARM_NAME = "xfilter_sync_blocklist";

async function ensureSyncAlarm(intervalMinutes: number): Promise<void> {
  const safeInterval = Math.max(15, Math.min(1440, intervalMinutes));
  await chrome.alarms.create(SYNC_ALARM_NAME, {
    periodInMinutes: safeInterval,
  });
}

async function performBlocklistSync(): Promise<{
  ok: boolean;
  status?: "updated" | "not_modified";
  source?: "cdn" | "raw";
  entryCount?: number;
  error?: string;
}> {
  const state = await loadExtensionState();
  try {
    const result = await syncPublicBlocklist({
      etag: state.publicBlocklistEtag,
    });
    const now = Date.now();
    if (result.status === "updated" && result.document) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.publicBlocklist]: result.document,
        [STORAGE_KEYS.publicBlocklistEtag]: result.etag ?? null,
        [STORAGE_KEYS.publicBlocklistLastSync]: now,
        [STORAGE_KEYS.publicBlocklistLastError]: null,
      });
      if (state.settings.slowMuteQueueEnabled) {
        const nextQueue = enqueueSlowMuteIds(
          state.slowMuteQueue,
          Object.keys(result.document.entries),
        );
        await saveSlowMuteQueue(nextQueue);
      }
      return {
        ok: true,
        status: "updated",
        source: result.source,
        entryCount: Object.keys(result.document.entries).length,
      };
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.publicBlocklistLastSync]: now,
      [STORAGE_KEYS.publicBlocklistLastError]: null,
    });
    return {
      ok: true,
      status: "not_modified",
      source: result.source,
      entryCount: Object.keys(state.publicBlocklist?.entries ?? {}).length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await chrome.storage.local.set({
      [STORAGE_KEYS.publicBlocklistLastError]: message,
    });
    return { ok: false, error: message };
  }
}

async function submitVoteToWorker(params: {
  targetUserId: string;
  targetHandle: string;
  targetIsBlue: boolean;
  action: "report" | "vouch";
  source: "human" | "ai";
  tag?: string;
}): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  if (!isValidRestId(params.targetUserId)) {
    return { ok: true, skipped: true };
  }
  const state = await loadExtensionState();
  if (!state.auth?.token || !state.settings.workerBaseUrl) {
    return { ok: true, skipped: true };
  }

  const base = state.settings.workerBaseUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/vote`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.auth.token}`,
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { ok: false, error: `Worker HTTP ${res.status}: ${text}` };
  }
  return { ok: true };
}

chrome.runtime.onInstalled.addListener(() => {
  loadExtensionState()
    .then(async (state) => {
      await ensureSyncAlarm(state.settings.syncIntervalMinutes);
      await performBlocklistSync();
    })
    .catch((err) => {
      console.error("[XFilter] onInstalled init failed:", err);
    });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    performBlocklistSync().catch((err) => {
      console.error("[XFilter] Alarm sync failed:", err);
    });
  }
});

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, _sender, sendResponse) => {
    (async () => {
      switch (message.type) {
        case "GET_STATE":
          return await loadExtensionState();

        case "SYNC_BLOCKLIST_NOW":
          return await performBlocklistSync();

        case "UPDATE_SETTINGS": {
          await saveSettings(message.settings);
          await ensureSyncAlarm(message.settings.syncIntervalMinutes);
          return { ok: true };
        }

        case "UPDATE_AI_SETTINGS": {
          await saveAiSettings(message.aiSettings);
          return { ok: true };
        }

        case "LOCAL_BLOCK_USER": {
          const state = await loadExtensionState();
          const nextBlacklist = {
            ...state.localBlacklist,
            [message.restId]: {
              restId: message.restId,
              screenName: message.screenName,
              addedAt: Date.now(),
              reason: message.reason,
            },
          };
          // Blocking locally removes from local whitelist if present
          const nextWhitelist = { ...state.localWhitelist };
          delete nextWhitelist[message.restId];
          await saveLocalBlacklist(nextBlacklist);
          await saveLocalWhitelist(nextWhitelist);

          if (message.submitReport) {
            await submitVoteToWorker({
              targetUserId: message.restId,
              targetHandle: message.screenName,
              targetIsBlue: message.isBlueVerified,
              action: "report",
              source: message.source ?? "human",
              tag: "ai-slop",
            });
          }
          return { ok: true };
        }

        case "LOCAL_WHITELIST_USER": {
          const state = await loadExtensionState();
          const nextWhitelist = {
            ...state.localWhitelist,
            [message.restId]: {
              restId: message.restId,
              screenName: message.screenName,
              addedAt: Date.now(),
            },
          };
          const nextBlacklist = { ...state.localBlacklist };
          delete nextBlacklist[message.restId];
          await saveLocalWhitelist(nextWhitelist);
          await saveLocalBlacklist(nextBlacklist);
          return { ok: true };
        }

        case "REMOVE_LOCAL_BLACKLIST": {
          const state = await loadExtensionState();
          const nextBlacklist = { ...state.localBlacklist };
          delete nextBlacklist[message.restId];
          await saveLocalBlacklist(nextBlacklist);
          return { ok: true };
        }

        case "REMOVE_LOCAL_WHITELIST": {
          const state = await loadExtensionState();
          const nextWhitelist = { ...state.localWhitelist };
          delete nextWhitelist[message.restId];
          await saveLocalWhitelist(nextWhitelist);
          return { ok: true };
        }

        case "SUBMIT_VOTE":
          return await submitVoteToWorker(message);

        case "ENQUEUE_SLOW_MUTE": {
          const state = await loadExtensionState();
          const nextQueue = enqueueSlowMuteIds(state.slowMuteQueue, message.restIds);
          await saveSlowMuteQueue(nextQueue);
          return { ok: true, pendingCount: nextQueue.pendingIds.length };
        }

        case "RECORD_SLOW_MUTE_RESULT": {
          const state = await loadExtensionState();
          const nextQueue = recordSlowMuteOutcome(
            state.slowMuteQueue,
            message.targetId,
            {
              ok: message.ok,
              status: message.status,
              error: message.error,
            },
          );
          await saveSlowMuteQueue(nextQueue);
          return { ok: true };
        }

        case "AI_SCAN_CANDIDATES": {
          const state = await loadExtensionState();
          try {
            const result = await runAiScanBatch(message.candidates, {
              aiSettings: state.aiSettings,
              scannerState: state.aiScannerState,
              localWhitelistIds: new Set(Object.keys(state.localWhitelist)),
              localBlacklistIds: new Set(Object.keys(state.localBlacklist)),
              publicBlocklist: state.publicBlocklist,
            });
            await saveAiScannerState(result.nextScannerState);

            if (result.accountBlocks.length > 0) {
              const nextBlacklist = { ...state.localBlacklist };
              for (const blk of result.accountBlocks) {
                nextBlacklist[blk.restId] = {
                  restId: blk.restId,
                  screenName: blk.screenName,
                  addedAt: Date.now(),
                  reason: `ai:${blk.reason}`,
                };
              }
              await saveLocalBlacklist(nextBlacklist);

              for (const blk of result.accountBlocks) {
                if (blk.allowPublicPoolSync) {
                  await submitVoteToWorker({
                    targetUserId: blk.restId,
                    targetHandle: blk.screenName,
                    targetIsBlue: blk.isBlueVerified,
                    action: "report",
                    source: "ai",
                    tag: "ai-slop",
                  });
                }
              }
            }

            return {
              ok: true,
              scannedCount: result.scannedCount,
              budgetExhausted: result.budgetExhausted,
              blockedAccounts: result.accountBlocks.length,
              hiddenTweets: result.singleTweetHides.length,
            };
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            await saveAiScannerState({
              ...state.aiScannerState,
              lastError: errMsg,
            });
            return { ok: false, error: errMsg };
          }
        }

        case "AUTH_VERIFY_TOKEN": {
          const base = message.workerBaseUrl.trim().replace(/\/+$/, "");
          const token = message.token.trim();
          if (!base || !token) {
            return { ok: false, error: "Worker URL 和 Token 不能为空" };
          }
          const res = await fetch(`${base}/api/me`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!res.ok) {
            return { ok: false, error: `验证失败 (HTTP ${res.status})` };
          }
          const data = (await res.json()) as {
            authenticated?: boolean;
            githubUserId?: string;
            githubLogin?: string;
            githubCreatedAt?: string;
            accountWeight?: number;
          };
          if (!data.authenticated || !data.githubUserId || !data.githubLogin || !data.githubCreatedAt) {
            return { ok: false, error: "Token 无效或已过期" };
          }
          const state = await loadExtensionState();
          await saveSettings({ ...state.settings, workerBaseUrl: base });
          await saveAuthSession({
            token,
            githubUserId: data.githubUserId,
            githubLogin: data.githubLogin,
            githubCreatedAt: data.githubCreatedAt,
          });
          return {
            ok: true,
            githubLogin: data.githubLogin,
            accountWeight: data.accountWeight,
          };
        }

        case "AUTH_LOGOUT":
          await saveAuthSession(null);
          return { ok: true };

        default:
          return { ok: false, error: "Unknown message type" };
      }
    })()
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  },
);
