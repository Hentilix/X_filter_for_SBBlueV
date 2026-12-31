import type { VoteAction, VoteRecord, VoteSource } from "@xfilter/shared";

export interface VoteRow {
  github_user_id: string;
  github_created_at: string;
  target_user_id: string;
  target_handle: string;
  target_is_blue: number;
  action: VoteAction;
  source: VoteSource;
  tag: string | null;
  updated_at: number;
}

export interface VoteStore {
  upsertVote(vote: VoteRecord): Promise<void>;
  getTargetVotes(targetUserId: string): Promise<VoteRecord[]>;
  listAllVotes(): Promise<VoteRecord[]>;
  isDirty(): Promise<boolean>;
  markDirty(): Promise<void>;
  clearDirty(meta: { syncedAt: string; commitSha: string }): Promise<void>;
}

export function rowToVoteRecord(row: VoteRow): VoteRecord {
  return {
    githubUserId: row.github_user_id,
    githubCreatedAt: row.github_created_at,
    targetUserId: row.target_user_id,
    targetHandle: row.target_handle,
    targetIsBlue: row.target_is_blue === 1,
    action: row.action,
    source: row.source,
    tag: row.tag ?? undefined,
    updatedAt: row.updated_at,
  };
}

export class D1VoteStore implements VoteStore {
  constructor(private db: D1Database) {}

  async upsertVote(vote: VoteRecord): Promise<void> {
    await this.db
      .prepare(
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
      .bind(
        vote.githubUserId,
        vote.githubCreatedAt,
        vote.targetUserId,
        vote.targetHandle,
        vote.targetIsBlue ? 1 : 0,
        vote.action,
        vote.source,
        vote.tag ?? null,
        vote.updatedAt,
      )
      .run();
  }

  async getTargetVotes(targetUserId: string): Promise<VoteRecord[]> {
    const res = await this.db
      .prepare("SELECT * FROM votes WHERE target_user_id = ?1")
      .bind(targetUserId)
      .all<VoteRow>();
    return (res.results ?? []).map(rowToVoteRecord);
  }

  async listAllVotes(): Promise<VoteRecord[]> {
    const res = await this.db.prepare("SELECT * FROM votes").all<VoteRow>();
    return (res.results ?? []).map(rowToVoteRecord);
  }

  async isDirty(): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT value FROM sync_meta WHERE key = 'dirty'")
      .first<{ value: string }>();
    return row?.value === "1";
  }

  async markDirty(): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO sync_meta (key, value) VALUES ('dirty', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
      )
      .run();
  }

  async clearDirty(meta: { syncedAt: string; commitSha: string }): Promise<void> {
    await this.db.batch([
      this.db.prepare(
        "INSERT INTO sync_meta (key, value) VALUES ('dirty', '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
      ),
      this.db
        .prepare(
          "INSERT INTO sync_meta (key, value) VALUES ('last_synced_at', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(meta.syncedAt),
      this.db
        .prepare(
          "INSERT INTO sync_meta (key, value) VALUES ('last_commit_sha', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(meta.commitSha),
    ]);
  }
}
