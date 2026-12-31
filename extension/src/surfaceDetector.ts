import type { FilterSurface } from "@xfilter/shared";

export interface SurfaceCheckInput {
  pathname: string;
  isInsideQuotedTweet: boolean;
  isFocalStatusTweet: boolean;
}

const STATUS_PATH_RE = /^\/[^/]+\/status\/(\d+)/;

export function getStatusIdFromPathname(pathname: string): string | null {
  const match = STATUS_PATH_RE.exec(pathname);
  return match?.[1] ?? null;
}

/**
 * Classifies a tweet element into one of the three independent filtering surfaces:
 * - quotesAndSearch: search results (/search, /explore, /hashtag) or quoted tweet cards
 * - replies: non-focal tweets on a status detail page (/<user>/status/<id>)
 * - mainTimeline: home feed (/home), profile timelines, lists, etc.
 */
export function detectTweetSurface(input: SurfaceCheckInput): FilterSurface {
  if (input.isInsideQuotedTweet) {
    return "quotesAndSearch";
  }

  const path = input.pathname.toLowerCase();
  if (
    path.startsWith("/search") ||
    path.startsWith("/explore") ||
    path.startsWith("/hashtag")
  ) {
    return "quotesAndSearch";
  }

  if (STATUS_PATH_RE.test(input.pathname)) {
    return input.isFocalStatusTweet ? "mainTimeline" : "replies";
  }

  return "mainTimeline";
}
