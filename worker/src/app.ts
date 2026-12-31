import {
  compileBlocklist,
  getAccountAgeWeight,
  scoreTargetVotes,
  validateVotePayload,
  type AuthMeResponse,
} from "@xfilter/shared";
import type { VoteStore } from "./db";
import type { GitHubGateway } from "./githubClient";
import { signHmacText, signJwt, verifyHmacText, verifyJwt } from "./jwt";

export interface WorkerEnv {
  DB: D1Database;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_PAT: string;
  JWT_SECRET: string;
  ADMIN_SYNC_SECRET?: string;
  GITHUB_REPO_OWNER: string;
  GITHUB_REPO_NAME: string;
  GITHUB_BRANCH: string;
  BLOCKLIST_FILE_PATH: string;
}

export interface WorkerDeps {
  store: VoteStore;
  github: GitHubGateway;
  nowMs?: () => number;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  return token || null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function runBlocklistSyncJob(
  env: WorkerEnv,
  deps: WorkerDeps,
  options: { force?: boolean } = {},
): Promise<{
  synced: boolean;
  reason?: string;
  entryCount?: number;
  commitSha?: string;
}> {
  const dirty = await deps.store.isDirty();
  if (!dirty && !options.force) {
    return { synced: false, reason: "not_dirty" };
  }

  const nowMs = (deps.nowMs ?? Date.now)();
  const allVotes = await deps.store.listAllVotes();
  const doc = compileBlocklist(allVotes, nowMs);
  const entryCount = Object.keys(doc.entries).length;
  const serialized = `${JSON.stringify(doc, null, 2)}\n`;

  const { commitSha } = await deps.github.commitBlocklistFile({
    owner: env.GITHUB_REPO_OWNER,
    repo: env.GITHUB_REPO_NAME,
    branch: env.GITHUB_BRANCH,
    path: env.BLOCKLIST_FILE_PATH,
    token: env.GITHUB_PAT,
    content: serialized,
    message: `chore(blocklist): sync ${entryCount} entries (${doc.updatedAt})`,
  });

  await deps.store.clearDirty({
    syncedAt: doc.updatedAt,
    commitSha,
  });

  return { synced: true, entryCount, commitSha };
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  deps: WorkerDeps,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const nowMs = (deps.nowMs ?? Date.now)();
  const nowSec = Math.floor(nowMs / 1000);

  if (request.method === "GET" && url.pathname === "/health") {
    return jsonResponse({ ok: true });
  }

  // 1. Start GitHub OAuth flow
  if (request.method === "GET" && url.pathname === "/auth/github") {
    const nonce = `${nowMs}_${Math.random().toString(36).slice(2, 10)}`;
    const sig = await signHmacText(nonce, env.JWT_SECRET);
    const state = `${nonce}.${sig}`;
    const callbackUrl = `${url.origin}/auth/callback`;

    const ghUrl = new URL("https://github.com/login/oauth/authorize");
    ghUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
    ghUrl.searchParams.set("redirect_uri", callbackUrl);
    ghUrl.searchParams.set("scope", "read:user");
    ghUrl.searchParams.set("state", state);

    return Response.redirect(ghUrl.toString(), 302);
  }

  // 2. GitHub OAuth callback -> issue HMAC JWT
  if (request.method === "GET" && url.pathname === "/auth/callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) {
      return jsonResponse({ error: "Missing code or state parameter" }, 400);
    }

    const dotIdx = state.lastIndexOf(".");
    if (dotIdx <= 0) {
      return jsonResponse({ error: "Invalid OAuth state format" }, 400);
    }
    const nonce = state.slice(0, dotIdx);
    const sig = state.slice(dotIdx + 1);
    const validState = await verifyHmacText(nonce, sig, env.JWT_SECRET);
    if (!validState) {
      return jsonResponse({ error: "Invalid OAuth state signature" }, 403);
    }

    const accessToken = await deps.github.exchangeOAuthCode({
      code,
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
    });
    const profile = await deps.github.fetchGitHubUser(accessToken);

    const jwt = await signJwt(
      {
        sub: profile.id,
        login: profile.login,
        created_at: profile.created_at,
      },
      env.JWT_SECRET,
      30 * 24 * 60 * 60,
      nowSec,
    );

    const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>X Filter 登录成功</title></head>
<body style="font-family:system-ui,sans-serif;background:#0f1419;color:#e7e9ea;padding:32px;max-width:640px;margin:0 auto;">
  <h2>GitHub 登录成功：@${escapeHtml(profile.login)}</h2>
  <p>请复制下方 Token 并粘贴到 Chrome 扩展 Popup 的「社区协同账号」输入框中：</p>
  <textarea id="tok" readonly style="width:100%;height:110px;background:#16181c;color:#1d9bf0;border:1px solid #2f3336;border-radius:8px;padding:10px;font-family:monospace;">${escapeHtml(jwt)}</textarea>
  <p style="margin-top:12px;"><button onclick="navigator.clipboard.writeText(document.getElementById('tok').value);this.textContent='已复制！'" style="background:#1d9bf0;color:#fff;border:none;padding:8px 16px;border-radius:999px;cursor:pointer;font-weight:600;">复制 Token</button></p>
</body>
</html>`;
    return htmlResponse(html, 200);
  }

  // 3. Verify caller JWT and return account weight
  if (request.method === "GET" && url.pathname === "/api/me") {
    const token = extractBearerToken(request);
    if (!token) {
      return jsonResponse({ authenticated: false } satisfies AuthMeResponse, 401);
    }
    const claims = await verifyJwt(token, env.JWT_SECRET, nowSec);
    if (!claims) {
      return jsonResponse({ authenticated: false } satisfies AuthMeResponse, 401);
    }
    const weight = getAccountAgeWeight(claims.created_at, nowMs);
    const body: AuthMeResponse = {
      authenticated: true,
      githubUserId: claims.sub,
      githubLogin: claims.login,
      githubCreatedAt: claims.created_at,
      accountWeight: weight,
    };
    return jsonResponse(body, 200);
  }

  // 4. Submit report or vouch vote
  if (request.method === "POST" && url.pathname === "/api/vote") {
    const token = extractBearerToken(request);
    if (!token) {
      return jsonResponse({ error: "Missing Bearer token" }, 401);
    }
    const claims = await verifyJwt(token, env.JWT_SECRET, nowSec);
    if (!claims) {
      return jsonResponse({ error: "Invalid or expired token" }, 401);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    let payload;
    try {
      payload = validateVotePayload(rawBody);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Invalid vote payload" },
        400,
      );
    }

    await deps.store.upsertVote({
      githubUserId: claims.sub,
      githubCreatedAt: claims.created_at,
      targetUserId: payload.targetUserId,
      targetHandle: payload.targetHandle,
      targetIsBlue: payload.targetIsBlue,
      action: payload.action,
      source: payload.source,
      tag: payload.tag,
      updatedAt: nowMs,
    });
    await deps.store.markDirty();

    const targetVotes = await deps.store.getTargetVotes(payload.targetUserId);
    const summary = scoreTargetVotes(targetVotes, nowMs);
    return jsonResponse({ ok: true, summary }, 200);
  }

  // 5. Manual sync endpoint (protected by ADMIN_SYNC_SECRET)
  if (request.method === "POST" && url.pathname === "/api/sync") {
    if (!env.ADMIN_SYNC_SECRET) {
      return jsonResponse({ error: "ADMIN_SYNC_SECRET is not configured" }, 503);
    }
    const token = extractBearerToken(request);
    if (!token || token !== env.ADMIN_SYNC_SECRET) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const force = url.searchParams.get("force") === "1";
    const result = await runBlocklistSyncJob(env, deps, { force });
    return jsonResponse({ ok: true, ...result }, 200);
  }

  return jsonResponse({ error: "Not found" }, 404);
}
