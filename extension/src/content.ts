import { isValidRestId, type NativeActionMode, type XUserMetadata } from "@xfilter/shared";
import { XDomFilterController, type DomFilterState } from "./domFilter";
import type {
  PageNativeActionRequest,
  PageNativeActionResponse,
  RuntimeMessage,
} from "./messages";
import { canProcessNextSlowMute } from "./slowMuteQueue";
import { loadExtensionState, type ExtensionStorageState } from "./storage";

let currentStorage: ExtensionStorageState | null = null;
let pendingScanRaf: number | null = null;

function toDomState(s: ExtensionStorageState): DomFilterState {
  return {
    settings: s.settings,
    publicBlocklist: s.publicBlocklist,
    localBlacklistIds: new Set(Object.keys(s.localBlacklist)),
    localWhitelistIds: new Set(Object.keys(s.localWhitelist)),
    aiHiddenTweetIds: new Set(s.aiScannerState.hiddenTweetIds),
  };
}

function sendPageNativeAction(
  action: Exclude<NativeActionMode, "off">,
  targetUserId: string,
): Promise<PageNativeActionResponse> {
  return new Promise((resolve) => {
    const requestId = `xf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", onMsg);
      resolve({
        type: "XFILTER_NATIVE_ACTION_RES",
        requestId,
        ok: false,
        status: 0,
        error: "Native X action timed out",
      });
    }, 10_000);

    function onMsg(event: MessageEvent): void {
      if (event.source !== window || event.origin !== window.location.origin) {
        return;
      }
      const data = event.data as PageNativeActionResponse | undefined;
      if (!data || data.type !== "XFILTER_NATIVE_ACTION_RES" || data.requestId !== requestId) {
        return;
      }
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMsg);
      resolve(data);
    }

    window.addEventListener("message", onMsg);
    const req: PageNativeActionRequest = {
      type: "XFILTER_NATIVE_ACTION_REQ",
      requestId,
      action,
      targetUserId,
    };
    window.postMessage(req, window.location.origin);
  });
}

async function sendRuntimeMessage<T = unknown>(msg: RuntimeMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

const controller = new XDomFilterController(
  {
    settings: {
      enabled: true,
      surfaces: { mainTimeline: true, replies: true, quotesAndSearch: true },
      protectFollowing: true,
      hideMode: "collapse",
      confidenceLevel: "strict",
      nativeActionOnReport: "off",
      slowMuteQueueEnabled: false,
      syncIntervalMinutes: 120,
      workerBaseUrl: "",
    },
    publicBlocklist: null,
    localBlacklistIds: new Set(),
    localWhitelistIds: new Set(),
  },
  {
    onQuickBlock: async (user: XUserMetadata) => {
      await sendRuntimeMessage({
        type: "LOCAL_BLOCK_USER",
        restId: user.restId,
        screenName: user.screenName,
        isBlueVerified: user.isBlueVerified,
        reason: "manual_shield",
        submitReport: true,
        source: "human",
      });

      const mode = currentStorage?.settings.nativeActionOnReport ?? "off";
      if (mode !== "off" && isValidRestId(user.restId)) {
        await sendPageNativeAction(mode, user.restId);
      }
    },
    onWhitelist: async (user: XUserMetadata) => {
      await sendRuntimeMessage({
        type: "LOCAL_WHITELIST_USER",
        restId: user.restId,
        screenName: user.screenName,
      });
    },
    onVouch: async (user: XUserMetadata) => {
      await sendRuntimeMessage({
        type: "LOCAL_WHITELIST_USER",
        restId: user.restId,
        screenName: user.screenName,
      });
      await sendRuntimeMessage({
        type: "SUBMIT_VOTE",
        targetUserId: user.restId,
        targetHandle: user.screenName,
        targetIsBlue: user.isBlueVerified,
        action: "vouch",
        source: "human",
      });
    },
  },
);

let pendingAiTimer: number | null = null;
const dispatchedAiTweets = new Set<string>();

function scheduleAiCandidateFlush(): void {
  if (!currentStorage?.aiSettings.enabled) return;
  if (pendingAiTimer !== null) return;
  pendingAiTimer = window.setTimeout(() => {
    pendingAiTimer = null;
    const all = controller.collectAiScanCandidates(document);
    const fresh = all.filter((c) => !dispatchedAiTweets.has(c.tweetId));
    if (fresh.length === 0) return;
    for (const c of fresh) {
      dispatchedAiTweets.add(c.tweetId);
    }
    sendRuntimeMessage({
      type: "AI_SCAN_CANDIDATES",
      candidates: fresh,
    }).catch((err) => {
      console.error("[XFilter] AI scan dispatch failed:", err);
    });
  }, 2500);
}

function scheduleDomScan(): void {
  if (pendingScanRaf !== null) return;
  pendingScanRaf = window.requestAnimationFrame(() => {
    pendingScanRaf = null;
    controller.processAll(document, window.location.pathname);
    scheduleAiCandidateFlush();
  });
}

async function refreshStateAndScan(): Promise<void> {
  currentStorage = await loadExtensionState();
  controller.updateState(toDomState(currentStorage));
  scheduleDomScan();
}

async function tickSlowMuteQueue(): Promise<void> {
  if (!currentStorage?.settings.slowMuteQueueEnabled) return;
  const check = canProcessNextSlowMute(currentStorage.slowMuteQueue);
  if (!check.ready || !check.nextTargetId) return;

  const res = await sendPageNativeAction("mute", check.nextTargetId);
  await sendRuntimeMessage({
    type: "RECORD_SLOW_MUTE_RESULT",
    targetId: check.nextTargetId,
    ok: res.ok,
    status: res.status,
    error: res.error,
  });
}

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) {
    return;
  }
  const data = event.data as
    | {
        type: "XFILTER_GRAPHQL_DATA";
        users: XUserMetadata[];
        tweetAuthors: Record<string, string>;
      }
    | undefined;
  if (!data || data.type !== "XFILTER_GRAPHQL_DATA") {
    return;
  }
  controller.ingestGraphqlData(data.users, data.tweetAuthors);
  scheduleDomScan();
});

chrome.storage.onChanged.addListener(() => {
  refreshStateAndScan().catch((err) => {
    console.error("[XFilter] Failed to reload storage state:", err);
  });
});

const observer = new MutationObserver(() => {
  scheduleDomScan();
});

function startObserving(): void {
  if (!document.body) return;
  observer.observe(document.body, { childList: true, subtree: true });
  scheduleDomScan();
}

if (document.body) {
  startObserving();
} else {
  window.addEventListener("DOMContentLoaded", startObserving, { once: true });
}

// Request replay of any GraphQL payloads intercepted before content script mounted
window.postMessage({ type: "XFILTER_CONTENT_READY" }, window.location.origin);

refreshStateAndScan().catch((err) => {
  console.error("[XFilter] Initial state load failed:", err);
});

// Check slow mute queue every 35s (only executes if enabled and rate limit allows)
window.setInterval(() => {
  tickSlowMuteQueue().catch((err) => {
    console.error("[XFilter] Slow mute tick error:", err);
  });
}, 35_000);
