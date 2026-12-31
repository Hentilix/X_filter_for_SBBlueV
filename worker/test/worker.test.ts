import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  validateBlocklistDocument,
  type AuthMeResponse,
  type VoteRecord,
} from "@xfilter/shared";
import {
  handleWorkerRequest,
  runBlocklistSyncJob,
  type WorkerEnv,
} from "../src/app";
import { rowToVoteRecord, type VoteRow, type VoteStore } from "../src/db";
import type {
  CommitBlocklistParams,
  GitHubGateway,
  GitHubUserProfile,
} from "../src/githubClient";
import { signJwt } from "../src/jwt";

const MIGRATION_SQL = readFileSync(
  resolve(import.meta.dir, "../migrations/0001_init.sql"),
  "utf8",
);

class SqliteVoteStore implements VoteStore {
  private db: Database;

  constructor() {
    this.db = new Database(":memory:");
    this.db.exec(MIGRATION_SQL);
  }

  async upsertVote(vote: VoteRecord): Promise<void> {
    this.db
      .query(
        `INSERT INTO votes (
          github_user_id, github_created_at, target_user_id, target_handle,
          target_is_blue, action, source, tag, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
        ON CONFLICT(github_user_id, target_user_id) DO UPDATE SET
          github_created_at = excluded.github_created_at,
          target_handle = excluded.target_handle,
          target_is_blue = excluded.target_is_blue,
          action = excluded.action,
          source = excluded.source,
          tag = excluded.tag,
          updated_at = excluded.updated_at`,
      )
      .run(
        vote.githubUserId,
        vote.githubCreatedAt,
        vote.targetUserId,
        vote.targetHandle,
        vote.targetIsBlue ? 1 : 0,
        vote.action,
        vote.source,
        vote.tag ?? null,
        vote.updatedAt,
      );
  }

  async getTargetVotes(targetUserId: string): Promise<VoteRecord[]> {
    const rows = this.db
      .query("SELECT * FROM votes WHERE target_user_id = ?1")
      .all(targetUserId) as VoteRow[];
    return rows.map(rowToVoteRecord);
  }

  async listAllVotes(): Promise<VoteRecord[]> {
    const rows = this.db.query("SELECT * FROM votes").all() as VoteRow[];
    return rows.map(rowToVoteRecord);
  }

  async isDirty(): Promise<boolean> {
    const row = this.db
      .query("SELECT value FROM sync_meta WHERE key = 'dirty'")
      .get() as { value: string } | null;
    return row?.value === "1";
  }

  async markDirty(): Promise<void> {
    this.db
      .query(
        "INSERT INTO sync_meta (key, value) VALUES ('dirty', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
      )
      .run();
  }

  async clearDirty(meta: { syncedAt: string; commitSha: string }): Promise<void> {
    this.db
      .query(
        "INSERT INTO sync_meta (key, value) VALUES ('dirty', '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
      )
      .run();
    this.db
      .query(
        "INSERT INTO sync_meta (key, value) VALUES ('last_synced_at', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(meta.syncedAt);
    this.db
      .query(
        "INSERT INTO sync_meta (key, value) VALUES ('last_commit_sha', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(meta.commitSha);
  }
}

class MockGitHubGateway implements GitHubGateway {
  public committedFiles: CommitBlocklistParams[] = [];
  public profileToReturn: GitHubUserProfile = {
    id: "1001",
    login: "alice_dev",
    created_at: "2020-05-01T00:00:00Z",
  };

  async exchangeOAuthCode(): Promise<string> {
    return "gho_mock_access_token";
  }

  async fetchGitHubUser(): Promise<GitHubUserProfile> {
    return this.profileToReturn;
  }

  async commitBlocklistFile(
    params: CommitBlocklistParams,
  ): Promise<{ commitSha: string }> {
    this.committedFiles.push(params);
    return { commitSha: `sha_${this.committedFiles.length}` };
  }
}

const NOW_MS = Date.parse("2026-12-31T16:00:00.000Z");
const NOW_SEC = Math.floor(NOW_MS / 1000);

function makeEnv(): WorkerEnv {
  return {
    DB: {} as D1Database,
    GITHUB_CLIENT_ID: "client_123",
    GITHUB_CLIENT_SECRET: "secret_456",
    GITHUB_PAT: "ghp_mock_pat",
    JWT_SECRET: "super-secret-hmac-key-for-tests-12345",
    ADMIN_SYNC_SECRET: "admin-sync-secret",
    GITHUB_REPO_OWNER: "Hentilix",
    GITHUB_REPO_NAME: "X_filter_for_SBBlueV",
    GITHUB_BRANCH: "main",
    BLOCKLIST_FILE_PATH: "data/blocklist.json",
  };
}

describe("Cloudflare Worker full end-to-end flow (real SQLite + mock GitHub)", () => {
  test("GitHub OAuth /auth/github -> /auth/callback issues valid JWT verified by /api/me", async () => {
    const env = makeEnv();
    const store = new SqliteVoteStore();
    const github = new MockGitHubGateway();
    const deps = { store, github, nowMs: () => NOW_MS };

    // 1. Start OAuth
    const authRes = await handleWorkerRequest(
      new Request("https://worker.example.com/auth/github"),
      env,
      deps,
    );
    expect(authRes.status).toBe(302);
    const location = authRes.headers.get("Location")!;
    const ghUrl = new URL(location);
    expect(ghUrl.origin).toBe("https://github.com");
    const state = ghUrl.searchParams.get("state")!;
    expect(state).toContain(".");

    // 2. Callback with tampered state is rejected
    const badStateRes = await handleWorkerRequest(
      new Request(
        "https://worker.example.com/auth/callback?code=abc&state=fake.sig",
      ),
      env,
      deps,
    );
    expect(badStateRes.status).toBe(403);

    // 3. Callback with valid state issues JWT
    const cbRes = await handleWorkerRequest(
      new Request(
        `https://worker.example.com/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
      ),
      env,
      deps,
    );
    expect(cbRes.status).toBe(200);
    const html = await cbRes.text();
    const tokenMatch = /<textarea[^>]*>([^<]+)<\/textarea>/.exec(html);
    expect(tokenMatch).not.toBeNull();
    const jwt = tokenMatch![1]!;

    // 4. Verify JWT via /api/me
    const meRes = await handleWorkerRequest(
      new Request("https://worker.example.com/api/me", {
        headers: { Authorization: `Bearer ${jwt}` },
      }),
      env,
      deps,
    );
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as AuthMeResponse;
    expect(me.authenticated).toBe(true);
    expect(me.githubLogin).toBe("alice_dev");
    expect(me.accountWeight).toBe(1.0);

    // 5. Tampered JWT is rejected with 401
    const badMeRes = await handleWorkerRequest(
      new Request("https://worker.example.com/api/me", {
        headers: { Authorization: `Bearer ${jwt}tampered` },
      }),
      env,
      deps,
    );
    expect(badMeRes.status).toBe(401);
  });

  test("handles voting, deduplication, pool inclusion, vouch self-healing, and GitHub sync", async () => {
    const env = makeEnv();
    const store = new SqliteVoteStore();
    const github = new MockGitHubGateway();
    const deps = { store, github, nowMs: () => NOW_MS };

    // When not dirty, sync job is a no-op
    const initialSync = await runBlocklistSyncJob(env, deps);
    expect(initialSync.synced).toBe(false);
    expect(github.committedFiles).toHaveLength(0);

    // Helper to issue JWT for a user
    const tokenFor = (id: string, createdAt = "2020-01-01T00:00:00Z") =>
      signJwt({ sub: id, login: `user_${id}`, created_at: createdAt }, env.JWT_SECRET, 3600, NOW_SEC);

    const vote = async (token: string, body: unknown) =>
      handleWorkerRequest(
        new Request("https://worker.example.com/api/vote", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        }),
        env,
        deps,
      );

    // Reject unauthenticated & invalid payloads
    const unauthRes = await handleWorkerRequest(
      new Request("https://worker.example.com/api/vote", { method: "POST" }),
      env,
      deps,
    );
    expect(unauthRes.status).toBe(401);

    const t1 = await tokenFor("u1");
    const t2 = await tokenFor("u2");
    const t3 = await tokenFor("u3");
    const t4 = await tokenFor("u4");

    const badPayloadRes = await vote(t1, { targetUserId: "not_numeric" });
    expect(badPayloadRes.status).toBe(400);

    // Same user voting twice does NOT double-count (deduplicated by PK)
    await vote(t1, {
      targetUserId: "5550001",
      targetHandle: "slop_blue",
      targetIsBlue: true,
      action: "report",
      source: "human",
      tag: "ai-slop",
    });
    const dupRes = await vote(t1, {
      targetUserId: "5550001",
      targetHandle: "slop_blue",
      targetIsBlue: true,
      action: "report",
      source: "human",
      tag: "ai-slop",
    });
    const dupJson = (await dupRes.json()) as { summary: { netScore: number; voteCount: number } };
    expect(dupJson.summary.voteCount).toBe(1);
    expect(dupJson.summary.netScore).toBe(1.0);

    // Two more old users report -> netScore = 3.0 -> included in blocklist.json
    await vote(t2, {
      targetUserId: "5550001",
      targetHandle: "slop_blue",
      targetIsBlue: true,
      action: "report",
      source: "human",
      tag: "ai-slop",
    });
    const thirdRes = await vote(t3, {
      targetUserId: "5550001",
      targetHandle: "slop_blue",
      targetIsBlue: true,
      action: "report",
      source: "human",
      tag: "ai-slop",
    });
    const thirdJson = (await thirdRes.json()) as {
      summary: { netScore: number; included: boolean };
    };
    expect(thirdJson.summary.netScore).toBe(3.0);
    expect(thirdJson.summary.included).toBe(true);

    // Cron sync compiles & commits valid blocklist.json
    const sync1 = await runBlocklistSyncJob(env, deps);
    expect(sync1.synced).toBe(true);
    expect(sync1.entryCount).toBe(1);
    expect(github.committedFiles).toHaveLength(1);

    const committedDoc1 = validateBlocklistDocument(
      JSON.parse(github.committedFiles[0]!.content),
    );
    expect(committedDoc1.entries["5550001"]).toEqual({
      h: "slop_blue",
      b: 1,
      s: 3,
      t: ["ai-slop"],
    });

    // Dirty flag is now cleared -> immediate second sync is skipped
    const syncIdle = await runBlocklistSyncJob(env, deps);
    expect(syncIdle.synced).toBe(false);

    // User 4 submits a Vouch (-1.5) -> netScore = 1.5 < 3.0 -> self-heals & removes entry
    await vote(t4, {
      targetUserId: "5550001",
      targetHandle: "slop_blue",
      targetIsBlue: true,
      action: "vouch",
      source: "human",
    });

    const sync2 = await runBlocklistSyncJob(env, deps);
    expect(sync2.synced).toBe(true);
    expect(sync2.entryCount).toBe(0);
    const committedDoc2 = validateBlocklistDocument(
      JSON.parse(github.committedFiles[1]!.content),
    );
    expect(Object.keys(committedDoc2.entries)).toHaveLength(0);
  });
});
