import type { NextRequest, NextResponse } from "next/server";

const SESSION_COOKIE = "krishilens_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const MIN_SESSION_SECRET_LENGTH = 32;

export interface AdminSessionClaims {
  jti: string;
  iat: number;
  exp: number;
}

export interface RevocationStore {
  isRevoked(jti: string): Promise<boolean>;
  revoke(jti: string, expiresAt: Date): Promise<void>;
}

const inMemoryRevoked = new Map<string, number>();

function cleanupInMemoryRevoked(nowMs = Date.now()) {
  for (const [jti, expMs] of inMemoryRevoked.entries()) {
    if (expMs <= nowMs) {
      inMemoryRevoked.delete(jti);
    }
  }
}

let customRevocationStore: RevocationStore | null = null;
let revocationTableEnsured = false;

export function setAdminRevocationStoreForTesting(store: RevocationStore | null): void {
  customRevocationStore = store;
  if (!store) {
    inMemoryRevoked.clear();
  }
}

async function ensureRevocationTable(sqlClient: { query?: unknown } & ((strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>)): Promise<void> {
  if (revocationTableEnsured) return;
  await sqlClient`
    CREATE TABLE IF NOT EXISTS admin_revoked_sessions (
      jti text PRIMARY KEY,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz NOT NULL DEFAULT NOW()
    );
  `;
  revocationTableEnsured = true;
}

async function getDbRevocationStore(): Promise<RevocationStore | null> {
  if (customRevocationStore) return customRevocationStore;
  // Avoid importing Neon inside Edge runtime if DATABASE_URL is absent or Edge restricts it
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
    return null;
  }
  try {
    const { neon } = await import("@neondatabase/serverless");
    const rawUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
    if (!rawUrl) return null;
    const sqlClient = neon(rawUrl.replace("-pooler", ""));
    return {
      async isRevoked(jti: string): Promise<boolean> {
        await ensureRevocationTable(sqlClient);
        const rows = (await sqlClient`
          SELECT jti FROM admin_revoked_sessions
          WHERE jti = ${jti} AND expires_at > NOW()
          LIMIT 1
        `) as Array<{ jti: string }>;
        return rows.length > 0;
      },
      async revoke(jti: string, expiresAt: Date): Promise<void> {
        await ensureRevocationTable(sqlClient);
        await sqlClient`
          INSERT INTO admin_revoked_sessions (jti, expires_at)
          VALUES (${jti}, ${expiresAt.toISOString()})
          ON CONFLICT (jti) DO NOTHING
        `;
      },
    };
  } catch {
    return null;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function getValidatedSecret(): string | null {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) return null;
  const trimmed = secret.trim();
  if (trimmed.length < MIN_SESSION_SECRET_LENGTH) {
    return null;
  }
  return secret;
}

async function importHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
}

async function createSignature(payload: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return toBase64Url(new Uint8Array(signature));
}

async function verifySignature(payload: string, signature: string, secret: string): Promise<boolean> {
  try {
    const key = await importHmacKey(secret, ["verify"]);
    const signatureBytes = fromBase64Url(signature);
    const payloadBytes = new TextEncoder().encode(payload);
    return await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes as BufferSource,
      payloadBytes
    );
  } catch {
    return false;
  }
}

export function getAdminSessionCookieName(): string {
  return SESSION_COOKIE;
}

export function getAdminSessionCookieOptions(): {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export async function createAdminSessionToken(): Promise<string | null> {
  const secret = getValidatedSecret();
  if (!secret) return null;

  const nowSeconds = Math.floor(Date.now() / 1000);
  const claims: AdminSessionClaims = {
    jti: crypto.randomUUID(),
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
  };

  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const signature = await createSignature(payload, secret);
  return `${payload}.${signature}`;
}

export async function parseAndVerifyAdminSession(
  token: string | undefined,
  options?: { checkRevocation?: boolean }
): Promise<{ valid: true; claims: AdminSessionClaims } | { valid: false }> {
  const secret = getValidatedSecret();
  if (!secret || !token) return { valid: false };

  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };
  const [payload, signature] = parts;
  if (!payload || !signature) return { valid: false };

  try {
    const isValidSig = await verifySignature(payload, signature, secret);
    if (!isValidSig) return { valid: false };

    const parsedPayload: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    if (typeof parsedPayload !== "object" || parsedPayload === null) {
      return { valid: false };
    }

    const record = parsedPayload as Record<string, unknown>;
    const exp = record.exp;
    const iat = record.iat;
    const jti = record.jti;

    if (typeof exp !== "number" || !Number.isFinite(exp)) {
      return { valid: false };
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (exp <= nowSeconds) {
      return { valid: false };
    }

    if (typeof iat === "number") {
      if (!Number.isFinite(iat) || iat > nowSeconds + 60 || exp > iat + SESSION_TTL_SECONDS + 60) {
        return { valid: false };
      }
    }

    const claims: AdminSessionClaims = {
      jti: typeof jti === "string" && jti.trim() ? jti : "",
      iat: typeof iat === "number" ? iat : nowSeconds,
      exp,
    };

    if (options?.checkRevocation !== false && claims.jti) {
      cleanupInMemoryRevoked();
      const memExp = inMemoryRevoked.get(claims.jti);
      if (memExp && memExp > Date.now()) {
        return { valid: false };
      }
      const dbStore = await getDbRevocationStore();
      if (dbStore) {
        try {
          if (await dbStore.isRevoked(claims.jti)) {
            return { valid: false };
          }
        } catch {
          // If DB check fails transiently, do not crash valid signed cookie check
        }
      }
    }

    return { valid: true, claims };
  } catch {
    return { valid: false };
  }
}

export async function isValidAdminSession(token: string | undefined): Promise<boolean> {
  const result = await parseAndVerifyAdminSession(token, { checkRevocation: true });
  return result.valid;
}

export async function revokeAdminSessionToken(token: string | undefined): Promise<void> {
  const result = await parseAndVerifyAdminSession(token, { checkRevocation: false });
  if (!result.valid || !result.claims.jti) return;

  const expiresAt = new Date(result.claims.exp * 1000);
  inMemoryRevoked.set(result.claims.jti, expiresAt.getTime());

  const dbStore = await getDbRevocationStore();
  if (dbStore) {
    try {
      await dbStore.revoke(result.claims.jti, expiresAt);
    } catch {
      // Best-effort DB persistence; in-memory revocation still applied
    }
  }
}

export async function requireAdminSession(
  request: NextRequest
): Promise<{ ok: true; claims: AdminSessionClaims } | { ok: false }> {
  const token = request.cookies.get(getAdminSessionCookieName())?.value;
  const verified = await parseAndVerifyAdminSession(token, { checkRevocation: true });
  if (!verified.valid) {
    return { ok: false };
  }
  return { ok: true, claims: verified.claims };
}

export function verifySameOrigin(request: NextRequest): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }

  const origin = request.headers.get("origin");
  if (!origin) {
    // Allow non-browser API clients without Origin, or check Referer if present
    const referer = request.headers.get("referer");
    if (!referer) return true;
    try {
      return new URL(referer).origin === request.nextUrl.origin;
    } catch {
      return false;
    }
  }

  return origin === request.nextUrl.origin;
}

export function applyAdminSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return response;
}
