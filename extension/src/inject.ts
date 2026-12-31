import { extractGraphqlMetadata } from "./graphqlParser";
import type {
  PageNativeActionRequest,
  PageNativeActionResponse,
} from "./messages";

/**
 * X Web App's public static guest/session bearer token (standard across x.com web client).
 */
const X_WEB_BEARER =
  "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

const GRAPHQL_URL_HINT = "/i/api/graphql/";

function isGraphqlUrl(url: string): boolean {
  return url.includes(GRAPHQL_URL_HINT);
}

function getCookieValue(name: string): string | null {
  const prefix = `${name}=`;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

function publishGraphqlPayload(payload: unknown): void {
  const extracted = extractGraphqlMetadata(payload);
  if (
    extracted.users.length === 0 &&
    Object.keys(extracted.tweetAuthors).length === 0
  ) {
    return;
  }
  window.postMessage(
    {
      type: "XFILTER_GRAPHQL_DATA",
      users: extracted.users,
      tweetAuthors: extracted.tweetAuthors,
    },
    window.location.origin,
  );
}

function hookFetch(): void {
  const originalFetch = window.fetch.bind(window);
  const wrappedFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const response = await originalFetch(input, init);
    if (url && isGraphqlUrl(url) && response.ok) {
      response
        .clone()
        .json()
        .then(publishGraphqlPayload)
        .catch(() => {
          // Non-JSON GraphQL response (e.g. empty/aborted) — ignore
        });
    }
    return response;
  };
  window.fetch = wrappedFetch as typeof window.fetch;
}

function hookXhr(): void {
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ): void {
    (this as XMLHttpRequest & { __xfilterUrl?: string }).__xfilterUrl =
      typeof url === "string" ? url : url.href;
    origOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const trackedUrl = (this as XMLHttpRequest & { __xfilterUrl?: string })
      .__xfilterUrl;
    if (trackedUrl && isGraphqlUrl(trackedUrl)) {
      this.addEventListener("load", () => {
        if (this.status >= 200 && this.status < 300 && typeof this.responseText === "string") {
          try {
            const parsed: unknown = JSON.parse(this.responseText);
            publishGraphqlPayload(parsed);
          } catch {
            // Non-JSON response
          }
        }
      });
    }
    origSend.call(this, body ?? null);
  };
}

async function executeNativeAction(
  req: PageNativeActionRequest,
): Promise<PageNativeActionResponse> {
  const ct0 = getCookieValue("ct0");
  if (!ct0) {
    return {
      type: "XFILTER_NATIVE_ACTION_RES",
      requestId: req.requestId,
      ok: false,
      status: 0,
      error: "Missing ct0 CSRF cookie (not logged into X)",
    };
  }

  const endpoint =
    req.action === "block"
      ? "/i/api/1.1/blocks/create.json"
      : "/i/api/1.1/mutes/users/create.json";

  try {
    const body = new URLSearchParams({ user_id: req.targetUserId });
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: {
        authorization: X_WEB_BEARER,
        "x-csrf-token": ct0,
        "x-twitter-active-user": "yes",
        "x-twitter-auth-type": "OAuth2Session",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    return {
      type: "XFILTER_NATIVE_ACTION_RES",
      requestId: req.requestId,
      ok: res.ok,
      status: res.status,
      error: res.ok ? undefined : `X API returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      type: "XFILTER_NATIVE_ACTION_RES",
      requestId: req.requestId,
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function listenNativeActions(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }
    const data = event.data as PageNativeActionRequest | undefined;
    if (!data || data.type !== "XFILTER_NATIVE_ACTION_REQ") {
      return;
    }
    executeNativeAction(data).then((res) => {
      window.postMessage(res, window.location.origin);
    });
  });
}

hookFetch();
hookXhr();
listenNativeActions();
