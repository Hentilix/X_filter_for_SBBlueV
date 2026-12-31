import {
  ACCOUNT_AGE_THRESHOLD_DAYS,
  AI_SOURCE_WEIGHT,
  BLOCKLIST_SCHEMA_VERSION,
  HUMAN_SOURCE_WEIGHT,
  NEW_ACCOUNT_WEIGHT,
  OLD_ACCOUNT_WEIGHT,
  POOL_THRESHOLD_BLUE_VERIFIED,
  POOL_THRESHOLD_NON_BLUE,
  VOUCH_PENALTY_MULTIPLIER,
} from "./constants";
import type {
  BlocklistDocument,
  BlocklistEntry,
  TargetScoreSummary,
  VoteRecord,
  VoteSource,
} from "./types";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function roundScore(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function computeAccountAgeDays(
  githubCreatedAtIso: string,
  nowMs: number = Date.now(),
): number {
  const createdMs = Date.parse(githubCreatedAtIso);
  if (Number.isNaN(createdMs)) {
    throw new Error(`Invalid githubCreatedAt timestamp: "${githubCreatedAtIso}"`);
  }
  return Math.max(0, (nowMs - createdMs) / MS_PER_DAY);
}

export function getAccountAgeWeight(
  githubCreatedAtIso: string,
  nowMs: number = Date.now(),
): number {
  const ageDays = computeAccountAgeDays(githubCreatedAtIso, nowMs);
  return ageDays >= ACCOUNT_AGE_THRESHOLD_DAYS
    ? OLD_ACCOUNT_WEIGHT
    : NEW_ACCOUNT_WEIGHT;
}

export function getSourceWeight(source: VoteSource): number {
  return source === "human" ? HUMAN_SOURCE_WEIGHT : AI_SOURCE_WEIGHT;
}

export function computeVoteWeight(
  githubCreatedAtIso: string,
  source: VoteSource,
  nowMs: number = Date.now(),
): number {
  return roundScore(
    getAccountAgeWeight(githubCreatedAtIso, nowMs) * getSourceWeight(source),
  );
}

export function getPoolThreshold(isBlueVerified: boolean): number {
  return isBlueVerified ? POOL_THRESHOLD_BLUE_VERIFIED : POOL_THRESHOLD_NON_BLUE;
}

/**
 * Deduplicate votes by (githubUserId, targetUserId), keeping the record with the
 * largest `updatedAt` (on ties, the later record in the array wins).
 */
export function deduplicateVotes(votes: readonly VoteRecord[]): VoteRecord[] {
  const byPair = new Map<string, VoteRecord>();
  for (const vote of votes) {
    const key = `${vote.githubUserId}:${vote.targetUserId}`;
    const existing = byPair.get(key);
    if (!existing || vote.updatedAt >= existing.updatedAt) {
      byPair.set(key, vote);
    }
  }
  return Array.from(byPair.values());
}

/**
 * Compute net weighted consensus score for all votes targeting a single X user.
 */
export function scoreTargetVotes(
  votes: readonly VoteRecord[],
  nowMs: number = Date.now(),
): TargetScoreSummary {
  if (votes.length === 0) {
    throw new Error("scoreTargetVotes requires at least one vote");
  }

  const deduped = deduplicateVotes(votes);
  const first = deduped[0]!;
  const targetUserId = first.targetUserId;

  let latestMetaVote = first;
  let reportWeight = 0;
  let vouchWeight = 0;
  const tagCounts = new Map<string, number>();

  for (const vote of deduped) {
    if (vote.targetUserId !== targetUserId) {
      throw new Error(
        `Mixed targetUserId in scoreTargetVotes: expected ${targetUserId}, got ${vote.targetUserId}`,
      );
    }
    if (vote.updatedAt >= latestMetaVote.updatedAt) {
      latestMetaVote = vote;
    }

    const weight = computeVoteWeight(vote.githubCreatedAt, vote.source, nowMs);
    if (vote.action === "report") {
      reportWeight += weight;
      if (vote.tag) {
        tagCounts.set(vote.tag, (tagCounts.get(vote.tag) ?? 0) + 1);
      }
    } else {
      vouchWeight += weight;
    }
  }

  const roundedReport = roundScore(reportWeight);
  const roundedVouch = roundScore(vouchWeight);
  const netScore = roundScore(
    roundedReport - VOUCH_PENALTY_MULTIPLIER * roundedVouch,
  );
  const threshold = getPoolThreshold(latestMetaVote.targetIsBlue);
  const tags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([tag]) => tag);

  return {
    targetUserId,
    targetHandle: latestMetaVote.targetHandle,
    targetIsBlue: latestMetaVote.targetIsBlue,
    reportWeight: roundedReport,
    vouchWeight: roundedVouch,
    netScore,
    threshold,
    included: netScore >= threshold,
    tags: tags.length > 0 ? tags : ["ai-slop"],
    voteCount: deduped.length,
  };
}

/**
 * Compile all raw votes into the compact public `blocklist.json` document.
 * Entries are sorted deterministically by rest_id so git diffs stay clean.
 */
export function compileBlocklist(
  allVotes: readonly VoteRecord[],
  nowMs: number = Date.now(),
): BlocklistDocument {
  const deduped = deduplicateVotes(allVotes);
  const grouped = new Map<string, VoteRecord[]>();

  for (const vote of deduped) {
    const list = grouped.get(vote.targetUserId);
    if (list) {
      list.push(vote);
    } else {
      grouped.set(vote.targetUserId, [vote]);
    }
  }

  const includedPairs: Array<[string, BlocklistEntry]> = [];
  for (const [targetUserId, targetVotes] of grouped.entries()) {
    const summary = scoreTargetVotes(targetVotes, nowMs);
    if (summary.included) {
      includedPairs.push([
        targetUserId,
        {
          h: summary.targetHandle,
          b: summary.targetIsBlue ? 1 : 0,
          s: Math.round(summary.netScore * 100) / 100,
          t: summary.tags,
        },
      ]);
    }
  }

  includedPairs.sort((a, b) => a[0].localeCompare(b[0]));

  const entries: Record<string, BlocklistEntry> = {};
  for (const [restId, entry] of includedPairs) {
    entries[restId] = entry;
  }

  return {
    version: BLOCKLIST_SCHEMA_VERSION,
    updatedAt: new Date(nowMs).toISOString(),
    entries,
  };
}
