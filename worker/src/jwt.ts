export interface JwtClaims {
  sub: string;
  login: string;
  created_at: string;
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 16) {
    throw new Error("JWT_SECRET must be at least 16 characters");
  }
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signHmacText(text: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(text));
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyHmacText(
  text: string,
  signatureB64Url: string,
  secret: string,
): Promise<boolean> {
  const key = await importHmacKey(secret);
  let sigBytes: Uint8Array;
  try {
    sigBytes = fromBase64Url(signatureB64Url);
  } catch {
    return false;
  }
  return crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    encoder.encode(text),
  );
}

export async function signJwt(
  payload: Omit<JwtClaims, "iat" | "exp">,
  secret: string,
  ttlSeconds: number = 30 * 24 * 60 * 60,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const claims: JwtClaims = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const body = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const signingInput = `${header}.${body}`;
  const sig = await signHmacText(signingInput, secret);
  return `${signingInput}.${sig}`;
}

export async function verifyJwt(
  token: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<JwtClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts as [string, string, string];
  const valid = await verifyHmacText(`${header}.${body}`, sig, secret);
  if (!valid) return null;

  try {
    const parsed = JSON.parse(decoder.decode(fromBase64Url(body))) as Partial<JwtClaims>;
    if (
      typeof parsed.sub !== "string" ||
      typeof parsed.login !== "string" ||
      typeof parsed.created_at !== "string" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.iat !== "number"
    ) {
      return null;
    }
    if (parsed.exp <= nowSec) {
      return null;
    }
    return parsed as JwtClaims;
  } catch {
    return null;
  }
}
