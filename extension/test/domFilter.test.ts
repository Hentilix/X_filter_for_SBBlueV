import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  DEFAULT_FILTER_SETTINGS,
  type BlocklistDocument,
  type XUserMetadata,
} from "@xfilter/shared";
import { XDomFilterController } from "../src/domFilter";

function buildTweetDom(
  doc: Document,
  opts: { tweetId: string; handle: string; text: string; quoted?: boolean },
): HTMLElement {
  const cell = doc.createElement("div");
  cell.setAttribute("data-testid", "cellInnerDiv");

  const host = opts.quoted ? doc.createElement("div") : cell;
  if (opts.quoted) {
    host.setAttribute("data-testid", "quoteTweet");
    cell.appendChild(host);
  }

  const article = doc.createElement("article");
  article.setAttribute("data-testid", "tweet");
  article.innerHTML = `
    <div data-testid="User-Name">
      <a href="/${opts.handle}">@${opts.handle}</a>
      <a href="/${opts.handle}/status/${opts.tweetId}">1m</a>
    </div>
    <div data-testid="tweetText">${opts.text}</div>
    <div role="group">
      <button type="button" data-testid="reply">Reply</button>
    </div>
  `;
  host.appendChild(article);
  doc.body.appendChild(cell);
  return cell;
}

const PUBLIC_POOL: BlocklistDocument = {
  version: 1,
  updatedAt: "2026-12-31T16:00:00.000Z",
  entries: {
    "777001": { h: "old_handle_before_rename", b: 1, s: 4.0, t: ["ai-slop"] },
    "777002": { h: "followed_bluev", b: 1, s: 9.0, t: ["ai-slop"] },
  },
};

describe("XDomFilterController", () => {
  test("blocks by rest_id even after handle rename, renders collapse bar, and handles actions", () => {
    const win = new Window();
    const doc = win.document as unknown as Document;

    const blockedCalls: XUserMetadata[] = [];
    const whitelistedCalls: XUserMetadata[] = [];
    const vouchedCalls: XUserMetadata[] = [];

    const controller = new XDomFilterController(
      {
        settings: {
          ...DEFAULT_FILTER_SETTINGS,
          hideMode: "collapse",
          surfaces: { mainTimeline: true, replies: true, quotesAndSearch: true },
        },
        publicBlocklist: PUBLIC_POOL,
        localBlacklistIds: new Set(),
        localWhitelistIds: new Set(),
      },
      {
        onQuickBlock: (u) => blockedCalls.push(u),
        onWhitelist: (u) => whitelistedCalls.push(u),
        onVouch: (u) => vouchedCalls.push(u),
      },
    );

    // Account 777001 renamed handle to "new_slop_name"
    controller.ingestGraphqlData(
      [
        {
          restId: "777001",
          screenName: "new_slop_name",
          isBlueVerified: true,
          following: false,
        },
        {
          restId: "777002",
          screenName: "followed_bluev",
          isBlueVerified: true,
          following: true,
        },
      ],
      {
        "10001": "777001",
        "10002": "777002",
      },
    );

    const slopCell = buildTweetDom(doc, {
      tweetId: "10001",
      handle: "new_slop_name",
      text: "AI slop thread",
    });
    const followedCell = buildTweetDom(doc, {
      tweetId: "10002",
      handle: "followed_bluev",
      text: "Friend tweet",
    });

    const blockedCount = controller.processAll(doc, "/home");
    expect(blockedCount).toBe(1);

    // Slop tweet is collapsed with placeholder bar
    const slopArticle = slopCell.querySelector("article")!;
    expect(slopArticle.classList.contains("xfilter-collapsed-body")).toBe(true);
    const bar = slopCell.querySelector(".xfilter-placeholder");
    expect(bar).not.toBeNull();
    expect(bar!.textContent).toContain("@new_slop_name");

    // Followed user is protected even though score is 9.0
    const followedArticle = followedCell.querySelector("article")!;
    expect(followedArticle.classList.contains("xfilter-collapsed-body")).toBe(false);
    expect(followedCell.querySelector(".xfilter-placeholder")).toBeNull();

    // Clicking shield button on followed tweet invokes onQuickBlock
    const shieldBtn = followedArticle.querySelector<HTMLButtonElement>(".xfilter-shield-btn");
    expect(shieldBtn).not.toBeNull();
    shieldBtn!.click();
    expect(blockedCalls).toHaveLength(1);
    expect(blockedCalls[0]!.restId).toBe("777002");

    // Clicking whitelist & vouch on collapse bar invokes callbacks
    bar!.querySelector<HTMLButtonElement>('[data-action="whitelist"]')!.click();
    bar!.querySelector<HTMLButtonElement>('[data-action="vouch"]')!.click();
    expect(whitelistedCalls[0]!.restId).toBe("777001");
    expect(vouchedCalls[0]!.restId).toBe("777001");

    // Clicking expand reveals the tweet and removes the bar
    bar!.querySelector<HTMLButtonElement>('[data-action="expand"]')!.click();
    expect(slopArticle.classList.contains("xfilter-collapsed-body")).toBe(false);
    expect(slopCell.querySelector(".xfilter-placeholder")).toBeNull();
  });

  test("respects independent surface switches and hide mode", () => {
    const win = new Window();
    const doc = win.document as unknown as Document;

    const controller = new XDomFilterController(
      {
        settings: {
          ...DEFAULT_FILTER_SETTINGS,
          hideMode: "hide",
          surfaces: {
            mainTimeline: true,
            replies: false,
            quotesAndSearch: false,
          },
        },
        publicBlocklist: PUBLIC_POOL,
        localBlacklistIds: new Set(),
        localWhitelistIds: new Set(),
      },
      {
        onQuickBlock: () => {},
        onWhitelist: () => {},
        onVouch: () => {},
      },
    );

    controller.ingestGraphqlData(
      [
        {
          restId: "777001",
          screenName: "slop_acc",
          isBlueVerified: true,
          following: false,
        },
      ],
      { "20001": "777001" },
    );

    const cell = buildTweetDom(doc, {
      tweetId: "20001",
      handle: "slop_acc",
      text: "Reply slop",
    });

    // On status page (non-focal tweet => replies surface), replies is OFF -> not hidden
    expect(controller.processAll(doc, "/someone/status/99999")).toBe(0);
    expect(cell.classList.contains("xfilter-hidden")).toBe(false);

    // On search page (quotesAndSearch surface), quotesAndSearch is OFF -> not hidden
    expect(controller.processAll(doc, "/search")).toBe(0);
    expect(cell.classList.contains("xfilter-hidden")).toBe(false);

    // On /home (mainTimeline surface), mainTimeline is ON -> hidden completely
    expect(controller.processAll(doc, "/home")).toBe(1);
    expect(cell.classList.contains("xfilter-hidden")).toBe(true);
  });

  test("injects shield button into the engagement action bar when multiple role=group exist", () => {
    const win = new Window();
    const doc = win.document as unknown as Document;

    const controller = new XDomFilterController(
      {
        settings: DEFAULT_FILTER_SETTINGS,
        publicBlocklist: null,
        localBlacklistIds: new Set(),
        localWhitelistIds: new Set(),
      },
      {
        onQuickBlock: () => {},
        onWhitelist: () => {},
        onVouch: () => {},
      },
    );

    controller.ingestGraphqlData(
      [
        {
          restId: "888001",
          screenName: "normal_user",
          isBlueVerified: true,
          following: false,
        },
      ],
      { "30001": "888001" },
    );

    const cell = buildTweetDom(doc, {
      tweetId: "30001",
      handle: "normal_user",
      text: "Tweet with media group and engagement group",
    });
    const article = cell.querySelector("article")!;
    const existingGroup = article.querySelector('[role="group"]')!;
    existingGroup.innerHTML = `<button data-testid="reply">1</button><button data-testid="like">8</button>`;

    const mediaGroup = doc.createElement("div");
    mediaGroup.setAttribute("role", "group");
    mediaGroup.dataset.testid = "mediaGroup";
    article.insertBefore(mediaGroup, existingGroup);

    controller.processAll(doc, "/home");

    expect(mediaGroup.querySelector(".xfilter-shield-btn")).toBeNull();
    expect(existingGroup.querySelector(".xfilter-shield-btn")).not.toBeNull();
  });

  test("supports modern X DOM (zero data-testid, div[role=article] inside li, aria-label buttons) even before GraphQL arrives", () => {
    const win = new Window();
    const doc = win.document as unknown as Document;
    const blockedCalls: XUserMetadata[] = [];

    const controller = new XDomFilterController(
      {
        settings: DEFAULT_FILTER_SETTINGS,
        publicBlocklist: null,
        localBlacklistIds: new Set(),
        localWhitelistIds: new Set(),
      },
      {
        onQuickBlock: (u) => blockedCalls.push(u),
        onWhitelist: () => {},
        onVouch: () => {},
      },
    );

    const ul = doc.createElement("ul");
    const li = doc.createElement("li");
    li.innerHTML = `
      <div role="article">
        <a href="/iCosint/status/2138813236468433040">4h</a>
        <button aria-label="More">...</button>
        <div lang="zh">这是一条新版 X 页面上的推文正文</div>
        <div class="action-bar">
          <button aria-label="1 Reply. Reply">1</button>
          <button aria-label="0 reposts. Repost">0</button>
          <button aria-label="9 Likes. Like">9</button>
          <button aria-label="Bookmark">B</button>
          <button aria-label="Share">S</button>
        </div>
      </div>
    `;
    ul.appendChild(li);
    doc.body.appendChild(ul);

    // Works without GraphQL payload (uses handle:icosint local fallback)
    controller.processAll(doc, "/home");

    const actionBar = li.querySelector(".action-bar")!;
    const shieldBtn = actionBar.querySelector<HTMLButtonElement>(".xfilter-shield-btn");
    expect(shieldBtn).not.toBeNull();
    shieldBtn!.click();
    expect(blockedCalls).toHaveLength(1);
    expect(blockedCalls[0]!.restId).toBe("handle:icosint");
    expect(blockedCalls[0]!.screenName).toBe("iCosint");

    // Blocking handle:icosint collapses the tweet inside li
    controller.updateState({
      settings: DEFAULT_FILTER_SETTINGS,
      publicBlocklist: null,
      localBlacklistIds: new Set(["handle:icosint"]),
      localWhitelistIds: new Set(),
    });
    expect(controller.processAll(doc, "/home")).toBe(1);
    expect(li.querySelector(".xfilter-placeholder")).not.toBeNull();

    // AI scanner can also extract tweet text without data-testid
    const candidates = controller.collectAiScanCandidates(doc);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.text).toContain("新版 X 页面");
  });
});
