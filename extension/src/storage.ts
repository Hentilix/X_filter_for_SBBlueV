import {
  DEFAULT_AI_SCAN_SETTINGS,
  DEFAULT_FILTER_SETTINGS,
  type AiScanSettings,
  type BlocklistDocument,
  type FilterSettings,
  type LocalUserEntry,
} from "@xfilter/shared";
import {
  createInitialAiScannerState,
  normalizeDailyUsage,
  type AiScannerState,
} from "./aiScanner";
import {
  INITIAL_SLOW_MUTE_QUEUE_STATE,
  type SlowMuteQueueState,
} from "./slowMuteQueue";

export interface AuthSession {
  token: string;
  githubUserId: string;
  githubLogin: string;
  githubCreatedAt: string;
}

export interface ExtensionStorageState {
  settings: FilterSettings;
  aiSettings: AiScanSettings;
  publicBlocklist: BlocklistDocument | null;
  publicBlocklistEtag: string | null;
  publicBlocklistLastSync: number | null;
  publicBlocklistLastError: string | null;
  localBlacklist: Record<string, LocalUserEntry>;
  localWhitelist: Record<string, LocalUserEntry>;
  auth: AuthSession | null;
  slowMuteQueue: SlowMuteQueueState;
  aiScannerState: AiScannerState;
}

export const STORAGE_KEYS = {
  settings: "xfilter_settings",
  aiSettings: "xfilter_ai_settings",
  publicBlocklist: "xfilter_public_blocklist",
  publicBlocklistEtag: "xfilter_public_blocklist_etag",
  publicBlocklistLastSync: "xfilter_public_blocklist_last_sync",
  publicBlocklistLastError: "xfilter_public_blocklist_last_error",
  localBlacklist: "xfilter_local_blacklist",
  localWhitelist: "xfilter_local_whitelist",
  auth: "xfilter_auth",
  slowMuteQueue: "xfilter_slow_mute_queue",
  aiScannerState: "xfilter_ai_scanner_state",
} as const;

export async function loadExtensionState(): Promise<ExtensionStorageState> {
  const raw = await chrome.storage.local.get(Object.values(STORAGE_KEYS));

  const savedSettings = raw[STORAGE_KEYS.settings] as Partial<FilterSettings> | undefined;
  const settings: FilterSettings = {
    ...DEFAULT_FILTER_SETTINGS,
    ...savedSettings,
    surfaces: {
      ...DEFAULT_FILTER_SETTINGS.surfaces,
      ...(savedSettings?.surfaces ?? {}),
    },
  };

  const savedAi = raw[STORAGE_KEYS.aiSettings] as Partial<AiScanSettings> | undefined;
  const aiSettings: AiScanSettings = {
    ...DEFAULT_AI_SCAN_SETTINGS,
    ...savedAi,
  };

  const savedScanner = raw[STORAGE_KEYS.aiScannerState] as AiScannerState | undefined;
  const aiScannerState: AiScannerState = savedScanner
    ? {
        ...savedScanner,
        dailyUsage: normalizeDailyUsage(savedScanner.dailyUsage),
      }
    : createInitialAiScannerState();

  return {
    settings,
    aiSettings,
    publicBlocklist: (raw[STORAGE_KEYS.publicBlocklist] as BlocklistDocument | null) ?? null,
    publicBlocklistEtag: (raw[STORAGE_KEYS.publicBlocklistEtag] as string | null) ?? null,
    publicBlocklistLastSync:
      (raw[STORAGE_KEYS.publicBlocklistLastSync] as number | null) ?? null,
    publicBlocklistLastError:
      (raw[STORAGE_KEYS.publicBlocklistLastError] as string | null) ?? null,
    localBlacklist:
      (raw[STORAGE_KEYS.localBlacklist] as Record<string, LocalUserEntry>) ?? {},
    localWhitelist:
      (raw[STORAGE_KEYS.localWhitelist] as Record<string, LocalUserEntry>) ?? {},
    auth: (raw[STORAGE_KEYS.auth] as AuthSession | null) ?? null,
    slowMuteQueue:
      (raw[STORAGE_KEYS.slowMuteQueue] as SlowMuteQueueState | undefined) ??
      INITIAL_SLOW_MUTE_QUEUE_STATE,
    aiScannerState,
  };
}

export async function saveSettings(settings: FilterSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
}

export async function saveAiSettings(aiSettings: AiScanSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.aiSettings]: aiSettings });
}

export async function saveLocalBlacklist(
  localBlacklist: Record<string, LocalUserEntry>,
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.localBlacklist]: localBlacklist });
}

export async function saveLocalWhitelist(
  localWhitelist: Record<string, LocalUserEntry>,
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.localWhitelist]: localWhitelist });
}

export async function saveAuthSession(auth: AuthSession | null): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.auth]: auth });
}

export async function saveSlowMuteQueue(
  queue: SlowMuteQueueState,
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.slowMuteQueue]: queue });
}

export async function saveAiScannerState(
  scannerState: AiScannerState,
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.aiScannerState]: scannerState });
}
