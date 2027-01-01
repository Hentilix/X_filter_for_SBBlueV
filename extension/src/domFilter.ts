import {
  evaluateUserFilter,
  type BlocklistDocument,
  type FilterDecision,
  type FilterSettings,
  type XUserMetadata,
} from "@xfilter/shared";
import type { AiScanCandidate } from "./aiScanner";
import {
  detectTweetSurface,
  getStatusIdFromPathname,
} from "./surfaceDetector";

export interface DomFilterCallbacks {
  onQuickBlock: (user: XUserMetadata) => void;
  onWhitelist: (user: XUserMetadata) => void;
  onVouch: (user: XUserMetadata) => void;
}

export interface DomFilterState {
  settings: FilterSettings;
  publicBlocklist: BlocklistDocument | null;
  localBlacklistIds: Set<string>;
  localWhitelistIds: Set<string>;
  aiHiddenTweetIds?: Set<string>;
}

const STATUS_LINK_RE = /\/([A-Za-z0-9_]+)\/status\/(\d+)/;
const HANDLE_PATH_RE = /^\/([A-Za-z0-9_]+)$/;

export class XDomFilterController {
  private usersByRestId = new Map<string, XUserMetadata>();
  private restIdByHandle = new Map<string, string>();
  private authorByTweetId = new Map<string, string>();
  private expandedTweets = new WeakSet<HTMLElement>();

  constructor(
    private state: DomFilterState,
    private callbacks: DomFilterCallbacks,
  ) {}

  public updateState(next: DomFilterState): void {
    this.state = next;
  }

  public ingestGraphqlData(
    users: readonly XUserMetadata[],
    tweetAuthors: Record<string, string>,
  ): void {
    for (const user of users) {
      const existing = this.usersByRestId.get(user.restId);
      const merged: XUserMetadata = existing
        ? {
            restId: user.restId,
            screenName: user.screenName || existing.screenName,
            isBlueVerified: user.isBlueVerified || existing.isBlueVerified,
            following: user.following || existing.following,
            bio: user.bio !== undefined ? user.bio : existing.bio,
          }
        : user;
      this.usersByRestId.set(user.restId, merged);
      if (merged.screenName) {
        this.restIdByHandle.set(merged.screenName.toLowerCase(), merged.restId);
      }
    }

    for (const [tweetId, authorRestId] of Object.entries(tweetAuthors)) {
      this.authorByTweetId.set(tweetId, authorRestId);
    }
  }

  public getUserByRestId(restId: string): XUserMetadata | undefined {
    return this.usersByRestId.get(restId);
  }

  public extractTweetContext(article: HTMLElement): {
    tweetId: string | null;
    handle: string | null;
    user: XUserMetadata | null;
  } {
    let tweetId: string | null = null;
    let handle: string | null = null;

    const links = article.querySelectorAll<HTMLAnchorElement>("a[href]");
    for (const link of links) {
      const href = link.getAttribute("href") ?? "";
      const statusMatch = STATUS_LINK_RE.exec(href);
      if (statusMatch) {
        if (!handle) handle = statusMatch[1] ?? null;
        if (!tweetId) tweetId = statusMatch[2] ?? null;
        break;
      }
    }

    if (!handle) {
      const userNameBox = article.querySelector('[data-testid="User-Name"]');
      if (userNameBox) {
        const handleLinks = userNameBox.querySelectorAll<HTMLAnchorElement>("a[href]");
        for (const link of handleLinks) {
          const href = link.getAttribute("href") ?? "";
          const m = HANDLE_PATH_RE.exec(href);
          if (m?.[1]) {
            handle = m[1];
            break;
          }
        }
      }
    }

    // Primary lookup: tweetId -> author rest_id (immune to @handle renames)
    let restId: string | undefined =
      tweetId !== null ? this.authorByTweetId.get(tweetId) : undefined;

    // Fallback lookup: handle -> rest_id from intercepted GraphQL user cache
    if (!restId && handle) {
      restId = this.restIdByHandle.get(handle.toLowerCase());
    }

    if (!restId) {
      return { tweetId, handle, user: null };
    }

    const cached = this.usersByRestId.get(restId);
    const user: XUserMetadata = cached ?? {
      restId,
      screenName: handle ?? "",
      isBlueVerified: false,
      following: false,
    };

    return { tweetId, handle: user.screenName || handle, user };
  }

  public processAll(root: ParentNode, pathname: string): number {
    const articles = root.querySelectorAll<HTMLElement>('article[data-testid="tweet"]');
    let blockedCount = 0;
    for (const article of articles) {
      const decision = this.processTweetArticle(article, pathname);
      if (decision?.shouldBlock) {
        blockedCount++;
      }
    }
    return blockedCount;
  }

  public processTweetArticle(
    article: HTMLElement,
    pathname: string,
  ): FilterDecision | null {
    const { tweetId, user } = this.extractTweetContext(article);
    if (!user) {
      return null;
    }

    this.ensureShieldButton(article, user);

    const focalStatusId = getStatusIdFromPathname(pathname);
    const isFocalStatusTweet = focalStatusId !== null && tweetId === focalStatusId;
    const isInsideQuotedTweet =
      article.parentElement?.closest('[data-testid="quoteTweet"], [role="blockquote"]') !==
      null;

    const surface = detectTweetSurface({
      pathname,
      isInsideQuotedTweet,
      isFocalStatusTweet,
    });

    const decision = evaluateUserFilter(user, {
      settings: this.state.settings,
      surface,
      localWhitelistIds: this.state.localWhitelistIds,
      localBlacklistIds: this.state.localBlacklistIds,
      publicBlocklist: this.state.publicBlocklist,
    });

    const effectiveDecision: FilterDecision =
      !decision.shouldBlock &&
      tweetId !== null &&
      this.state.aiHiddenTweetIds?.has(tweetId) &&
      decision.reason === "not_matched"
        ? {
            shouldBlock: true,
            reason: "local_blacklist",
            hideMode: this.state.settings.hideMode,
          }
        : decision;

    this.applyDecisionToArticle(article, user, effectiveDecision);
    return effectiveDecision;
  }

  public collectAiScanCandidates(root: ParentNode): AiScanCandidate[] {
    const articles = root.querySelectorAll<HTMLElement>('article[data-testid="tweet"]');
    const candidates: AiScanCandidate[] = [];
    for (const article of articles) {
      const { tweetId, user } = this.extractTweetContext(article);
      if (!tweetId || !user) continue;
      const textEl = article.querySelector<HTMLElement>('[data-testid="tweetText"]');
      const text = textEl?.textContent?.trim() ?? "";
      if (!text) continue;
      candidates.push({
        tweetId,
        restId: user.restId,
        screenName: user.screenName,
        isBlueVerified: user.isBlueVerified,
        following: user.following,
        bio: user.bio ?? "",
        text,
      });
    }
    return candidates;
  }

  private findActionBar(article: HTMLElement): HTMLElement | null {
    const groups = Array.from(article.querySelectorAll<HTMLElement>('[role="group"]'));
    if (groups.length === 0) return null;

    const engagementGroup = groups.find(
      (g) =>
        g.querySelector('[data-testid="reply"], [data-testid="like"], [data-testid="bookmark"]') !==
        null,
    );
    return engagementGroup ?? groups[groups.length - 1] ?? null;
  }

  private ensureShieldButton(article: HTMLElement, user: XUserMetadata): void {
    const actionBar = this.findActionBar(article);
    if (!actionBar) return;

    const existing = actionBar.querySelector<HTMLButtonElement>(".xfilter-shield-btn");
    if (existing) {
      existing.dataset.restId = user.restId;
      return;
    }

    const btn = article.ownerDocument.createElement("button");
    btn.type = "button";
    btn.className = "xfilter-shield-btn";
    btn.dataset.restId = user.restId;
    btn.title = `屏蔽 @${user.screenName} (X Filter)`;
    btn.setAttribute("aria-label", `屏蔽 @${user.screenName}`);
    btn.textContent = "🛡️";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onQuickBlock(user);
    });
    actionBar.appendChild(btn);
  }

  private applyDecisionToArticle(
    article: HTMLElement,
    user: XUserMetadata,
    decision: FilterDecision,
  ): void {
    const container =
      article.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? article;
    const existingPlaceholder = container.querySelector<HTMLElement>(
      ":scope > .xfilter-placeholder",
    );

    if (!decision.shouldBlock || this.expandedTweets.has(article)) {
      container.classList.remove("xfilter-hidden");
      article.classList.remove("xfilter-collapsed-body");
      if (existingPlaceholder) {
        existingPlaceholder.remove();
      }
      return;
    }

    if (decision.hideMode === "hide") {
      if (existingPlaceholder) {
        existingPlaceholder.remove();
      }
      article.classList.remove("xfilter-collapsed-body");
      container.classList.add("xfilter-hidden");
      return;
    }

    // Collapse mode: hide tweet body and render single-line placeholder bar
    container.classList.remove("xfilter-hidden");
    article.classList.add("xfilter-collapsed-body");

    if (existingPlaceholder) {
      return;
    }

    const doc = article.ownerDocument;
    const bar = doc.createElement("div");
    bar.className = "xfilter-placeholder";
    bar.dataset.xfilterRestId = user.restId;

    const info = doc.createElement("span");
    info.className = "xfilter-placeholder-info";
    const reasonLabel =
      decision.reason === "local_blacklist"
        ? "本地黑名单"
        : `公共黑名单 (score ${decision.publicEntry?.s ?? "?"})`;
    info.textContent = `已折叠 @${user.screenName || user.restId} · ${reasonLabel}`;

    const actions = doc.createElement("span");
    actions.className = "xfilter-placeholder-actions";

    const expandBtn = doc.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "xfilter-btn";
    expandBtn.dataset.action = "expand";
    expandBtn.textContent = "展开查看";
    expandBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.expandedTweets.add(article);
      article.classList.remove("xfilter-collapsed-body");
      bar.remove();
    });

    const whitelistBtn = doc.createElement("button");
    whitelistBtn.type = "button";
    whitelistBtn.className = "xfilter-btn";
    whitelistBtn.dataset.action = "whitelist";
    whitelistBtn.textContent = "加入白名单";
    whitelistBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onWhitelist(user);
    });

    const vouchBtn = doc.createElement("button");
    vouchBtn.type = "button";
    vouchBtn.className = "xfilter-btn";
    vouchBtn.dataset.action = "vouch";
    vouchBtn.textContent = "误杀反票(Vouch)";
    vouchBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onVouch(user);
    });

    actions.append(expandBtn, whitelistBtn, vouchBtn);
    bar.append(info, actions);
    container.insertBefore(bar, container.firstChild);
  }
}
