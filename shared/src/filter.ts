import { CONFIDENCE_THRESHOLDS } from "./constants";
import type {
  BlocklistDocument,
  ConfidenceLevel,
  FilterDecision,
  FilterSettings,
  FilterSurface,
  XUserMetadata,
} from "./types";

export interface FilterContext {
  settings: FilterSettings;
  surface: FilterSurface;
  localWhitelistIds: ReadonlySet<string>;
  localBlacklistIds: ReadonlySet<string>;
  publicBlocklist: BlocklistDocument | null;
}

export function getClientThreshold(
  level: ConfidenceLevel,
  isBlueVerified: boolean,
): number {
  const tier = CONFIDENCE_THRESHOLDS[level];
  return isBlueVerified ? tier.blue : tier.nonBlue;
}

/**
 * Core client-side filtering decision function.
 *
 * Strict priority order:
 * 1. Extension enabled & surface switch enabled
 * 2. Local whitelist -> always allow
 * 3. Following protection (user.following === true && settings.protectFollowing) -> always allow
 * 4. Local blacklist -> always block
 * 5. Public blocklist (subject to confidence tier score threshold) -> block
 * 6. Default -> allow
 */
export function evaluateUserFilter(
  user: Pick<XUserMetadata, "restId" | "following" | "isBlueVerified">,
  ctx: FilterContext,
): FilterDecision {
  const { settings, surface, localWhitelistIds, localBlacklistIds, publicBlocklist } =
    ctx;

  if (!settings.enabled) {
    return {
      shouldBlock: false,
      reason: "extension_disabled",
      hideMode: settings.hideMode,
    };
  }

  if (!settings.surfaces[surface]) {
    return {
      shouldBlock: false,
      reason: "surface_disabled",
      hideMode: settings.hideMode,
    };
  }

  if (localWhitelistIds.has(user.restId)) {
    return {
      shouldBlock: false,
      reason: "local_whitelist",
      hideMode: settings.hideMode,
    };
  }

  if (settings.protectFollowing && user.following) {
    return {
      shouldBlock: false,
      reason: "following_protected",
      hideMode: settings.hideMode,
    };
  }

  if (localBlacklistIds.has(user.restId)) {
    return {
      shouldBlock: true,
      reason: "local_blacklist",
      hideMode: settings.hideMode,
    };
  }

  const publicEntry = publicBlocklist?.entries[user.restId];
  if (publicEntry) {
    const isBlue = publicEntry.b === 1;
    const minScore = getClientThreshold(settings.confidenceLevel, isBlue);
    if (publicEntry.s >= minScore) {
      return {
        shouldBlock: true,
        reason: "public_blocklist",
        hideMode: settings.hideMode,
        publicEntry,
      };
    }
  }

  return {
    shouldBlock: false,
    reason: "not_matched",
    hideMode: settings.hideMode,
  };
}
