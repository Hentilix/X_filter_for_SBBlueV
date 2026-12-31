import {
  PUBLIC_BLOCKLIST_CDN_URL,
  PUBLIC_BLOCKLIST_RAW_URL,
  validateBlocklistDocument,
  type BlocklistDocument,
} from "@xfilter/shared";

export interface SyncBlocklistOptions {
  etag?: string | null;
  cdnUrl?: string;
  rawUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface SyncBlocklistResult {
  status: "updated" | "not_modified";
  source: "cdn" | "raw";
  document?: BlocklistDocument;
  etag?: string | null;
}

async function fetchAndValidate(
  url: string,
  etag: string | null | undefined,
  fetchImpl: typeof fetch,
): Promise<{
  notModified: boolean;
  document?: BlocklistDocument;
  etag: string | null;
}> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (etag) {
    headers["If-None-Match"] = etag;
  }

  const response = await fetchImpl(url, {
    method: "GET",
    headers,
    cache: "no-cache",
  });

  if (response.status === 304) {
    return { notModified: true, etag: etag ?? null };
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }

  const rawJson: unknown = await response.json();
  const document = validateBlocklistDocument(rawJson);
  return {
    notModified: false,
    document,
    etag: response.headers.get("etag"),
  };
}

/**
 * Fetches public blocklist.json from jsDelivr CDN with ETag conditional request,
 * falling back automatically to GitHub Raw on network/HTTP/schema failure.
 */
export async function syncPublicBlocklist(
  options: SyncBlocklistOptions = {},
): Promise<SyncBlocklistResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cdnUrl = options.cdnUrl ?? PUBLIC_BLOCKLIST_CDN_URL;
  const rawUrl = options.rawUrl ?? PUBLIC_BLOCKLIST_RAW_URL;

  let cdnError: unknown;
  try {
    const res = await fetchAndValidate(cdnUrl, options.etag, fetchImpl);
    if (res.notModified) {
      return { status: "not_modified", source: "cdn", etag: res.etag };
    }
    return {
      status: "updated",
      source: "cdn",
      document: res.document,
      etag: res.etag,
    };
  } catch (err) {
    cdnError = err;
  }

  try {
    const res = await fetchAndValidate(rawUrl, options.etag, fetchImpl);
    if (res.notModified) {
      return { status: "not_modified", source: "raw", etag: res.etag };
    }
    return {
      status: "updated",
      source: "raw",
      document: res.document,
      etag: res.etag,
    };
  } catch (rawError) {
    const cdnMsg = cdnError instanceof Error ? cdnError.message : String(cdnError);
    const rawMsg = rawError instanceof Error ? rawError.message : String(rawError);
    throw new Error(
      `Failed to sync blocklist from both CDN (${cdnMsg}) and GitHub Raw (${rawMsg})`,
    );
  }
}
