import { describe, expect, test } from "bun:test";
import { syncPublicBlocklist } from "../src/blocklistSync";

const VALID_DOC = {
  version: 1,
  updatedAt: "2026-12-31T16:00:00.000Z",
  entries: {
    "12345": { h: "bot1", b: 1, s: 4.5, t: ["ai-slop"] },
  },
};

describe("syncPublicBlocklist", () => {
  test("fetches from CDN and returns updated document with ETag", async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify(VALID_DOC), {
        status: 200,
        headers: { etag: '"v1-etag"' },
      })) as unknown as typeof fetch;

    const res = await syncPublicBlocklist({ fetchImpl: mockFetch });
    expect(res.status).toBe("updated");
    expect(res.source).toBe("cdn");
    expect(res.etag).toBe('"v1-etag"');
    expect(res.document?.entries["12345"]?.h).toBe("bot1");
  });

  test("sends If-None-Match and handles 304 Not Modified", async () => {
    let seenHeader: string | null = null;
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seenHeader = headers["If-None-Match"] ?? null;
      return new Response(null, { status: 304 });
    }) as unknown as typeof fetch;

    const res = await syncPublicBlocklist({
      etag: '"v1-etag"',
      fetchImpl: mockFetch,
    });
    expect(seenHeader as string | null).toBe('"v1-etag"');
    expect(res.status).toBe("not_modified");
    expect(res.source).toBe("cdn");
  });

  test("falls back to GitHub Raw when CDN fails or returns invalid schema", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls++;
      if (calls === 1) {
        return new Response("upstream error", { status: 503 });
      }
      return new Response(JSON.stringify(VALID_DOC), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await syncPublicBlocklist({ fetchImpl: mockFetch });
    expect(calls).toBe(2);
    expect(res.status).toBe("updated");
    expect(res.source).toBe("raw");
  });

  test("throws explicit error when both CDN and Raw fail", async () => {
    const mockFetch = (async () =>
      new Response("not found", { status: 404 })) as unknown as typeof fetch;

    await expect(syncPublicBlocklist({ fetchImpl: mockFetch })).rejects.toThrow(
      /Failed to sync blocklist/,
    );
  });
});
