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

  // AI Scanner section
  byId<HTMLInputElement>("aiEnabledToggle").checked = state.aiSettings.enabled;
  byId<HTMLInputElement>("aiBaseUrlInput").value = state.aiSettings.baseUrl;
  byId<HTMLInputElement>("aiApiKeyInput").value = state.aiSettings.apiKey;
  byId<HTMLInputElement>("aiModelInput").value = state.aiSettings.model;
  byId<HTMLInputElement>("aiBudgetInput").value = String(state.aiSettings.dailyBudget);
  byId<HTMLInputElement>("aiBlueOnlyToggle").checked = state.aiSettings.blueVerifiedOnly;
  byId<HTMLTextAreaElement>("aiCustomPromptInput").value = state.aiSettings.customPrompt;

  const isCustomPrompt = state.aiSettings.customPrompt.trim().length > 0;
  const aiSyncToggle = byId<HTMLInputElement>("aiSyncPublicToggle");
  aiSyncToggle.checked = isCustomPrompt ? false : state.aiSettings.syncToPublicPool;
  aiSyncToggle.disabled = isCustomPrompt;

  byId("aiUsageText").textContent =
    `今日已扫描：${state.aiScannerState.dailyUsage.scannedCount} / ${state.aiSettings.dailyBudget} 账号（API Key 仅存本地）`;
  byId("aiPromptNotice").textContent = isCustomPrompt
    ? "已启用自定义 Prompt：仅本地生效，已自动禁止同步至公共池。"
    : "";
  byId("aiErrorText").textContent = state.aiScannerState.lastError
    ? `上次 AI 扫描错误: ${state.aiScannerState.lastError}`
    : "";

  // Worker & GitHub Auth section
  byId<HTMLInputElement>("workerUrlInput").value = state.settings.workerBaseUrl;
  const loggedOutBox = byId("authLoggedOutBox");
  const loggedInBox = byId("authLoggedInBox");
  if (state.auth) {
    loggedOutBox.style.display = "none";
    loggedInBox.style.display = "block";
    byId("authUserText").textContent = `已登录：@${state.auth.githubLogin}（可上报 / 误杀反票）`;
  } else {
    loggedOutBox.style.display = "block";
    loggedInBox.style.display = "none";
  }

  renderLocalList();
}

async function saveCurrentAiSettings(): Promise<void> {
  if (!currentState) return;
  const customPrompt = byId<HTMLTextAreaElement>("aiCustomPromptInput").value;
  const isCustom = customPrompt.trim().length > 0;
  const rawBudget = Number(byId<HTMLInputElement>("aiBudgetInput").value);
  const dailyBudget = Number.isFinite(rawBudget) && rawBudget >= 1 ? Math.floor(rawBudget) : 200;

  const nextAi = {
    ...currentState.aiSettings,
    enabled: byId<HTMLInputElement>("aiEnabledToggle").checked,
    baseUrl: byId<HTMLInputElement>("aiBaseUrlInput").value.trim(),
    apiKey: byId<HTMLInputElement>("aiApiKeyInput").value.trim(),
    model: byId<HTMLInputElement>("aiModelInput").value.trim(),
    dailyBudget,
    blueVerifiedOnly: byId<HTMLInputElement>("aiBlueOnlyToggle").checked,
    customPrompt,
    syncToPublicPool: isCustom
      ? false
      : byId<HTMLInputElement>("aiSyncPublicToggle").checked,
  };
  currentState.aiSettings = nextAi;
  await sendMessage({ type: "UPDATE_AI_SETTINGS", aiSettings: nextAi });
  renderState(currentState);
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
    workerBaseUrl: byId<HTMLInputElement>("workerUrlInput").value.trim(),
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
    "workerUrlInput",
  ];
  for (const id of settingControlIds) {
    byId(id).addEventListener("change", () => {
      saveCurrentSettings().catch((err) => console.error(err));
    });
  }

  const aiControlIds = [
    "aiEnabledToggle",
    "aiBaseUrlInput",
    "aiApiKeyInput",
    "aiModelInput",
    "aiBudgetInput",
    "aiBlueOnlyToggle",
    "aiCustomPromptInput",
    "aiSyncPublicToggle",
  ];
  for (const id of aiControlIds) {
    byId(id).addEventListener("change", () => {
      saveCurrentAiSettings().catch((err) => console.error(err));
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

  byId("openGithubAuthBtn").addEventListener("click", () => {
    const base = byId<HTMLInputElement>("workerUrlInput").value.trim().replace(/\/+$/, "");
    if (!base) {
      const status = byId("authStatusText");
      status.className = "meta-text error";
      status.textContent = "请先填写 Worker 服务地址";
      return;
    }
    window.open(`${base}/auth/github`, "_blank", "noopener");
  });

  byId("saveAuthTokenBtn").addEventListener("click", async () => {
    const base = byId<HTMLInputElement>("workerUrlInput").value.trim().replace(/\/+$/, "");
    const token = byId<HTMLInputElement>("authTokenInput").value.trim();
    const status = byId("authStatusText");
    status.className = "meta-text";
    status.textContent = "验证 Token 中...";
    const res = await sendMessage<{
      ok: boolean;
      githubLogin?: string;
      accountWeight?: number;
      error?: string;
    }>({
      type: "AUTH_VERIFY_TOKEN",
      workerBaseUrl: base,
      token,
    });
    if (res.ok) {
      byId<HTMLInputElement>("authTokenInput").value = "";
      status.className = "meta-text";
      status.textContent = `登录成功 @${res.githubLogin}（权重 ${res.accountWeight ?? 1.0}）`;
      await loadAndRender();
    } else {
      status.className = "meta-text error";
      status.textContent = res.error ?? "验证失败";
    }
  });

  byId("authLogoutBtn").addEventListener("click", async () => {
    await sendMessage({ type: "AUTH_LOGOUT" });
    byId("authStatusText").textContent = "已退出登录";
    await loadAndRender();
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
