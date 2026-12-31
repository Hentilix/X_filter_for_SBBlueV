import type { ConfidenceLevel, HideMode, NativeActionMode } from "@xfilter/shared";
import type { RuntimeMessage } from "./messages";
import type { ExtensionStorageState } from "./storage";

let currentState: ExtensionStorageState | null = null;
let activeListTab: "black" | "white" = "black";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

async function sendMessage<T = unknown>(msg: RuntimeMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

function renderLocalList(): void {
  if (!currentState) return;
  const ul = byId<HTMLUListElement>("localListContainer");
  ul.innerHTML = "";

  const entries =
    activeListTab === "black"
      ? Object.values(currentState.localBlacklist)
      : Object.values(currentState.localWhitelist);

  entries.sort((a, b) => b.addedAt - a.addedAt);

  if (entries.length === 0) {
    const li = document.createElement("li");
    li.className = "meta-text";
    li.textContent = activeListTab === "black" ? "暂无本地黑名单" : "暂无本地白名单";
    ul.appendChild(li);
    return;
  }

  for (const item of entries) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = item.screenName
      ? `@${item.screenName} (${item.restId})`
      : item.restId;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-remove";
    btn.textContent = "移除";
    btn.addEventListener("click", async () => {
      await sendMessage({
        type:
          activeListTab === "black"
            ? "REMOVE_LOCAL_BLACKLIST"
            : "REMOVE_LOCAL_WHITELIST",
        restId: item.restId,
      });
      await loadAndRender();
    });

    li.append(label, btn);
    ul.appendChild(li);
  }
}

function renderState(state: ExtensionStorageState): void {
  currentState = state;

  byId<HTMLInputElement>("enabledToggle").checked = state.settings.enabled;
  byId<HTMLInputElement>("surfaceMain").checked = state.settings.surfaces.mainTimeline;
  byId<HTMLInputElement>("surfaceReplies").checked = state.settings.surfaces.replies;
  byId<HTMLInputElement>("surfaceQuotes").checked =
    state.settings.surfaces.quotesAndSearch;
  byId<HTMLInputElement>("protectFollowing").checked = state.settings.protectFollowing;
  byId<HTMLSelectElement>("hideModeSelect").value = state.settings.hideMode;
  byId<HTMLSelectElement>("confidenceSelect").value = state.settings.confidenceLevel;
  byId<HTMLSelectElement>("nativeActionSelect").value =
    state.settings.nativeActionOnReport;
  byId<HTMLInputElement>("slowMuteToggle").checked = state.settings.slowMuteQueueEnabled;

  const publicCount = Object.keys(state.publicBlocklist?.entries ?? {}).length;
  byId("statPublicCount").textContent = String(publicCount);
  byId("statLocalBlackCount").textContent = String(
    Object.keys(state.localBlacklist).length,
  );
  byId("statLocalWhiteCount").textContent = String(
    Object.keys(state.localWhitelist).length,
  );

  const syncStatusEl = byId("syncStatus");
  if (state.publicBlocklistLastError) {
    syncStatusEl.className = "meta-text error";
    syncStatusEl.textContent = `上次同步失败: ${state.publicBlocklistLastError}`;
  } else if (state.publicBlocklistLastSync) {
    syncStatusEl.className = "meta-text";
    const dt = new Date(state.publicBlocklistLastSync).toLocaleString();
    syncStatusEl.textContent = `上次同步: ${dt}（共 ${publicCount} 条）`;
  } else {
    syncStatusEl.className = "meta-text";
    syncStatusEl.textContent = "尚未同步公共黑名单池";
  }

  const q = state.slowMuteQueue;
  const slowStatusEl = byId("slowMuteStatus");
  if (q.lastError) {
    slowStatusEl.className = "meta-text error";
    slowStatusEl.textContent = `队列状态: 待同步 ${q.pendingIds.length} / 已同步 ${q.syncedIds.length} · ${q.lastError}`;
  } else {
    slowStatusEl.className = "meta-text";
    slowStatusEl.textContent = `队列状态: 待同步 ${q.pendingIds.length} / 已同步 ${q.syncedIds.length}`;
  }

  renderLocalList();
}

async function saveCurrentSettings(): Promise<void> {
  if (!currentState) return;
  const nextSettings = {
    ...currentState.settings,
    enabled: byId<HTMLInputElement>("enabledToggle").checked,
    surfaces: {
      mainTimeline: byId<HTMLInputElement>("surfaceMain").checked,
      replies: byId<HTMLInputElement>("surfaceReplies").checked,
      quotesAndSearch: byId<HTMLInputElement>("surfaceQuotes").checked,
    },
    protectFollowing: byId<HTMLInputElement>("protectFollowing").checked,
    hideMode: byId<HTMLSelectElement>("hideModeSelect").value as HideMode,
    confidenceLevel: byId<HTMLSelectElement>("confidenceSelect")
      .value as ConfidenceLevel,
    nativeActionOnReport: byId<HTMLSelectElement>("nativeActionSelect")
      .value as NativeActionMode,
    slowMuteQueueEnabled: byId<HTMLInputElement>("slowMuteToggle").checked,
  };
  currentState.settings = nextSettings;
  await sendMessage({ type: "UPDATE_SETTINGS", settings: nextSettings });
}

async function loadAndRender(): Promise<void> {
  const state = await sendMessage<ExtensionStorageState>({ type: "GET_STATE" });
  renderState(state);
}

function bindEvents(): void {
  const settingControlIds = [
    "enabledToggle",
    "surfaceMain",
    "surfaceReplies",
    "surfaceQuotes",
    "protectFollowing",
    "hideModeSelect",
    "confidenceSelect",
    "nativeActionSelect",
    "slowMuteToggle",
  ];
  for (const id of settingControlIds) {
    byId(id).addEventListener("change", () => {
      saveCurrentSettings().catch((err) => console.error(err));
    });
  }

  byId<HTMLButtonElement>("syncNowBtn").addEventListener("click", async () => {
    const btn = byId<HTMLButtonElement>("syncNowBtn");
    btn.disabled = true;
    btn.textContent = "同步中...";
    try {
      await sendMessage({ type: "SYNC_BLOCKLIST_NOW" });
      await loadAndRender();
    } finally {
      btn.disabled = false;
      btn.textContent = "立即同步";
    }
  });

  byId("tabBlackBtn").addEventListener("click", () => {
    activeListTab = "black";
    byId("tabBlackBtn").classList.add("active");
    byId("tabWhiteBtn").classList.remove("active");
    renderLocalList();
  });

  byId("tabWhiteBtn").addEventListener("click", () => {
    activeListTab = "white";
    byId("tabWhiteBtn").classList.add("active");
    byId("tabBlackBtn").classList.remove("active");
    renderLocalList();
  });
}

bindEvents();
loadAndRender().catch((err) => {
  console.error("[XFilter Popup] Failed to initialize:", err);
});
