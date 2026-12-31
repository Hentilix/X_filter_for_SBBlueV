import { describe, expect, test } from "bun:test";
import {
  DEFAULT_FILTER_SETTINGS,
  evaluateUserFilter,
  type BlocklistDocument,
  type FilterContext,
  type FilterSettings,
} from "../src/index";

const SAMPLE_BLOCKLIST: BlocklistDocument = {
  version: 1,
  updatedAt: "2026-12-31T16:00:00.000Z",
  entries: {
    "1001": { h: "blue_low", b: 1, s: 3.2, t: ["ai-slop"] },
    "1002": { h: "blue_mid", b: 1, s: 5.0, t: ["ai-slop"] },
    "1003": { h: "blue_high", b: 1, s: 7.5, t: ["ai-slop"] },
    "2001": { h: "nonblue_low", b: 0, s: 5.5, t: ["marketing"] },
    "2002": { h: "nonblue_high", b: 0, s: 8.5, t: ["marketing"] },
  },
};

function makeContext(overrides: Partial<FilterContext> = {}): FilterContext {
  const settings: FilterSettings = {
    ...DEFAULT_FILTER_SETTINGS,
    surfaces: { ...DEFAULT_FILTER_SETTINGS.surfaces },
  };
  return {
    settings,
    surface: "mainTimeline",
    localWhitelistIds: new Set(),
    localBlacklistIds: new Set(),
    publicBlocklist: SAMPLE_BLOCKLIST,
    ...overrides,
  };
}

describe("evaluateUserFilter priority and surface rules", () => {
  test("strict priority: localWhitelist > following > localBlacklist > publicBlocklist", () => {
    const user = { restId: "1003", following: true, isBlueVerified: true };

    // 1. Whitelist beats everything (even localBlacklist & publicBlocklist)
    const d1 = evaluateUserFilter(
      user,
      makeContext({
        localWhitelistIds: new Set(["1003"]),
        localBlacklistIds: new Set(["1003"]),
      }),
    );
    expect(d1.shouldBlock).toBe(false);
    expect(d1.reason).toBe("local_whitelist");

    // 2. Following protection beats localBlacklist & publicBlocklist
    const d2 = evaluateUserFilter(
      user,
      makeContext({
        localBlacklistIds: new Set(["1003"]),
      }),
    );
    expect(d2.shouldBlock).toBe(false);
    expect(d2.reason).toBe("following_protected");

    // 3. Disabling protectFollowing lets localBlacklist trigger
    const ctxNoProtect = makeContext({
      localBlacklistIds: new Set(["1003"]),
    });
    ctxNoProtect.settings.protectFollowing = false;
    const d3 = evaluateUserFilter(user, ctxNoProtect);
    expect(d3.shouldBlock).toBe(true);
    expect(d3.reason).toBe("local_blacklist");

    // 4. Unfollowed user in localBlacklist is blocked even if not in public pool
    const d4 = evaluateUserFilter(
      { restId: "9999", following: false, isBlueVerified: false },
      makeContext({ localBlacklistIds: new Set(["9999"]) }),
    );
    expect(d4.shouldBlock).toBe(true);
    expect(d4.reason).toBe("local_blacklist");
  });

  test("respects master switch and three independent surface switches", () => {
    const user = { restId: "1003", following: false, isBlueVerified: true };

    const ctxDisabled = makeContext();
    ctxDisabled.settings.enabled = false;
    expect(evaluateUserFilter(user, ctxDisabled).reason).toBe("extension_disabled");

    const ctxRepliesOff = makeContext({ surface: "replies" });
    ctxRepliesOff.settings.surfaces.replies = false;
    expect(evaluateUserFilter(user, ctxRepliesOff).shouldBlock).toBe(false);
    expect(evaluateUserFilter(user, ctxRepliesOff).reason).toBe("surface_disabled");

    const ctxMainOn = makeContext({ surface: "mainTimeline" });
    ctxMainOn.settings.surfaces.replies = false;
    expect(evaluateUserFilter(user, ctxMainOn).shouldBlock).toBe(true);

    const ctxQuotesOff = makeContext({ surface: "quotesAndSearch" });
    ctxQuotesOff.settings.surfaces.quotesAndSearch = false;
    expect(evaluateUserFilter(user, ctxQuotesOff).shouldBlock).toBe(false);
  });

  test("applies confidence tier thresholds for blue and non-blue public entries", () => {
    const blueLow = { restId: "1001", following: false, isBlueVerified: true };
    const blueMid = { restId: "1002", following: false, isBlueVerified: true };
    const blueHigh = { restId: "1003", following: false, isBlueVerified: true };
    const nonBlueLow = { restId: "2001", following: false, isBlueVerified: false };
    const nonBlueHigh = { restId: "2002", following: false, isBlueVerified: false };

    // Strict: blocks all pool entries (blue >= 3.0, nonBlue >= 5.0)
    const strictCtx = makeContext();
    strictCtx.settings.confidenceLevel = "strict";
    expect(evaluateUserFilter(blueLow, strictCtx).shouldBlock).toBe(true);
    expect(evaluateUserFilter(nonBlueLow, strictCtx).shouldBlock).toBe(true);

    // Balanced: blue >= 4.5, nonBlue >= 6.5
    const balancedCtx = makeContext();
    balancedCtx.settings.confidenceLevel = "balanced";
    expect(evaluateUserFilter(blueLow, balancedCtx).shouldBlock).toBe(false);
    expect(evaluateUserFilter(blueMid, balancedCtx).shouldBlock).toBe(true);
    expect(evaluateUserFilter(nonBlueLow, balancedCtx).shouldBlock).toBe(false);
    expect(evaluateUserFilter(nonBlueHigh, balancedCtx).shouldBlock).toBe(true);

    // Conservative: blue >= 6.0, nonBlue >= 8.0
    const consCtx = makeContext();
    consCtx.settings.confidenceLevel = "conservative";
    expect(evaluateUserFilter(blueMid, consCtx).shouldBlock).toBe(false);
    expect(evaluateUserFilter(blueHigh, consCtx).shouldBlock).toBe(true);
    expect(evaluateUserFilter(nonBlueHigh, consCtx).shouldBlock).toBe(true);
  });

  test("propagates hideMode setting", () => {
    const ctx = makeContext();
    ctx.settings.hideMode = "hide";
    const d = evaluateUserFilter(
      { restId: "1003", following: false, isBlueVerified: true },
      ctx,
    );
    expect(d.shouldBlock).toBe(true);
    expect(d.hideMode).toBe("hide");
    expect(d.publicEntry?.h).toBe("blue_high");
  });
});
