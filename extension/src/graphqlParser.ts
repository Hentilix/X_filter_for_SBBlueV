import { isValidRestId, type XUserMetadata } from "@xfilter/shared";

export interface GraphqlExtractionResult {
  users: XUserMetadata[];
  tweetAuthors: Record<string, string>;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function extractUserFromNode(node: Record<string, unknown>): XUserMetadata | null {
  const restId = node.rest_id;
  if (!isValidRestId(restId)) {
    return null;
  }

  const legacy = isRecord(node.legacy) ? node.legacy : null;
  const core = isRecord(node.core) ? node.core : null;
  const rel = isRecord(node.relationship_perspectives)
    ? node.relationship_perspectives
    : null;

  const screenName =
    (typeof core?.screen_name === "string" && core.screen_name) ||
    (typeof legacy?.screen_name === "string" && legacy.screen_name) ||
    "";

  if (!screenName) {
    return null;
  }

  const isBlueVerified =
    node.is_blue_verified === true || legacy?.verified === true;
  const following =
    rel?.following === true || legacy?.following === true;
  const bio =
    typeof legacy?.description === "string" ? legacy.description : undefined;

  return {
    restId,
    screenName,
    isBlueVerified,
    following,
    bio,
  };
}

function unwrapTweetNode(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  if (raw.__typename === "TweetWithVisibilityResults" && isRecord(raw.tweet)) {
    return raw.tweet;
  }
  return raw;
}

/**
 * Recursively extracts user metadata (keyed by rest_id) and tweetId -> authorRestId
 * mappings from any X GraphQL API JSON response.
 */
export function extractGraphqlMetadata(payload: unknown): GraphqlExtractionResult {
  const usersById = new Map<string, XUserMetadata>();
  const tweetAuthors: Record<string, string> = {};
  const visited = new Set<unknown>();

  function mergeUser(user: XUserMetadata): void {
    const existing = usersById.get(user.restId);
    if (!existing) {
      usersById.set(user.restId, user);
      return;
    }
    usersById.set(user.restId, {
      restId: user.restId,
      screenName: user.screenName || existing.screenName,
      isBlueVerified: user.isBlueVerified || existing.isBlueVerified,
      following: user.following || existing.following,
      bio: user.bio !== undefined ? user.bio : existing.bio,
    });
  }

  function walk(node: unknown): void {
    if (node === null || typeof node !== "object" || visited.has(node)) {
      return;
    }
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }

    const obj = node as Record<string, unknown>;

    // 1. Check if this node is a User object
    if (
      obj.__typename === "User" ||
      (typeof obj.rest_id === "string" &&
        (isRecord(obj.legacy) || isRecord(obj.core)) &&
        ("is_blue_verified" in obj ||
          (isRecord(obj.legacy) && "screen_name" in obj.legacy)))
    ) {
      const user = extractUserFromNode(obj);
      if (user) {
        mergeUser(user);
      }
    }

    // 2. Check if this node is a Tweet object (extract tweetId -> author rest_id)
    const tweetCandidate = unwrapTweetNode(obj);
    if (tweetCandidate && isValidRestId(tweetCandidate.rest_id)) {
      const core = isRecord(tweetCandidate.core) ? tweetCandidate.core : null;
      const userResults = core && isRecord(core.user_results) ? core.user_results : null;
      const authorNode =
        userResults && isRecord(userResults.result) ? userResults.result : null;
      if (authorNode) {
        const author = extractUserFromNode(authorNode);
        if (author) {
          mergeUser(author);
          tweetAuthors[tweetCandidate.rest_id] = author.restId;
        }
      } else if (
        isRecord(tweetCandidate.legacy) &&
        isValidRestId(tweetCandidate.legacy.user_id_str)
      ) {
        tweetAuthors[tweetCandidate.rest_id] = tweetCandidate.legacy.user_id_str;
      }
    }

    for (const value of Object.values(obj)) {
      if (value !== null && typeof value === "object") {
        walk(value);
      }
    }
  }

  walk(payload);

  return {
    users: Array.from(usersById.values()),
    tweetAuthors,
  };
}
