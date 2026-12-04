import { createHash } from "crypto";
import type { NextRequest } from "next/server";

export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const LOGIN_MAX_FAILURES_PER_ACCOUNT_IP = 5;
export const LOGIN_MAX_FAILURES_PER_IP = 20;

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimitAttemptRecord {
  failedCount: number;
  windowStartedAtMs: number;
  blockedUntilMs: number | null;
}

export interface RateLimitStore {
  getAttempt(keyHash: string): Promise<RateLimitAttemptRecord | null>;
  upsertAttempt(keyHash: string, record: RateLimitAttemptRecord): Promise<void>;
  deleteAttempt(keyHash: string): Promise<void>;
}

const inMemoryAttempts = new Map<string, RateLimitAttemptRecord>();

export function createInMemoryRateLimitStore(): RateLimitStore {
  const map = new Map<string, RateLimitAttemptRecord>();
  return {
    async getAttempt(keyHash) {
      return map.get(keyHash) ?? null;
    },
    async upsertAttempt(keyHash, record) {
      map.set(keyHash, record);
    },
    async deleteAttempt(keyHash) {
      map.delete(keyHash);
    },
  };
}

const fallbackInMemoryStore: RateLimitStore = {
  async getAttempt(keyHash) {
    return inMemoryAttempts.get(keyHash) ?? null;
  },
  async upsertAttempt(keyHash, record) {
    inMemoryAttempts.set(keyHash, record);
  },
  async deleteAttempt(keyHash) {
    inMemoryAttempts.delete(keyHash);
  },
};

let customRateLimitStore: RateLimitStore | null = null;
let rateLimitTableEnsured = false;

export function setLoginRateLimitStoreForTesting(store: RateLimitStore | null): void {
  customRateLimitStore = store;
  if (!store) {
    inMemoryAttempts.clear();
  }
}

async function getPersistentRateLimitStore(): Promise<RateLimitStore> {
  if (customRateLimitStore) return customRateLimitStore;

  const rawUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!rawUrl) {
    return fallbackInMemoryStore;
  }

  try {
    const { neon } = await import("@neondatabase/serverless");
    const sqlClient = neon(rawUrl.replace("-pooler", ""));

    const ensureTable = async () => {
      if (rateLimitTableEnsured) return;
      await sqlClient`
        CREATE TABLE IF NOT EXISTS admin_login_attempts (
          key_hash text PRIMARY KEY,
          failed_count integer NOT NULL DEFAULT 0,
          window_started_at timestamptz NOT NULL DEFAULT NOW(),
          blocked_until timestamptz
        );
      `;
      rateLimitTableEnsured = true;
    };

    return {
      async getAttempt(keyHash: string): Promise<RateLimitAttemptRecord | null> {
        try {
          await ensureTable();
          const rows = (await sqlClient`
            SELECT failed_count, window_started_at, blocked_until
            FROM admin_login_attempts
            WHERE key_hash = ${keyHash}
            LIMIT 1
          `) as Array<{
            failed_count: number;
            window_started_at: string | Date;
            blocked_until: string | Date | null;
          }>;
          const row = rows[0];
          if (!row) return fallbackInMemoryStore.getAttempt(keyHash);
          return {
            failedCount: Number(row.failed_count),
            windowStartedAtMs: new Date(row.window_started_at).getTime(),
            blockedUntilMs: row.blocked_until ? new Date(row.blocked_until).getTime() : null,
          };
        } catch {
          return fallbackInMemoryStore.getAttempt(keyHash);
        }
      },
      async upsertAttempt(keyHash: string, record: RateLimitAttemptRecord): Promise<void> {
        await fallbackInMemoryStore.upsertAttempt(keyHash, record);
        try {
          await ensureTable();
          const windowIso = new Date(record.windowStartedAtMs).toISOString();
          const blockedIso = record.blockedUntilMs ? new Date(record.blockedUntilMs).toISOString() : null;
          await sqlClient`
            INSERT INTO admin_login_attempts (key_hash, failed_count, window_started_at, blocked_until)
            VALUES (${keyHash}, ${record.failedCount}, ${windowIso}, ${blockedIso})
            ON CONFLICT (key_hash) DO UPDATE SET
              failed_count = EXCLUDED.failed_count,
              window_started_at = EXCLUDED.window_started_at,
              blocked_until = EXCLUDED.blocked_until
          `;
        } catch {
          // Keep in-memory fallback updated if DB write fails transiently
        }
      },
      async deleteAttempt(keyHash: string): Promise<void> {
        await fallbackInMemoryStore.deleteAttempt(keyHash);
        try {
          await ensureTable();
          await sqlClient`DELETE FROM admin_login_attempts WHERE key_hash = ${keyHash}`;
        } catch {
          // Ignore transient DB delete errors
        }
      },
    };
  } catch {
    return fallbackInMemoryStore;
  }
}

export function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

function hashRateLimitKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

function buildBucketKeys(ip: string, username?: string): Array<{ keyHash: string; maxFailures: number }> {
  const buckets = [
    {
      keyHash: hashRateLimitKey(`ip:${ip}`),
      maxFailures: LOGIN_MAX_FAILURES_PER_IP,
    },
  ];
  if (username && username.trim()) {
    buckets.push({
      keyHash: hashRateLimitKey(`ip:${ip}:user:${username.trim().toLowerCase()}`),
      maxFailures: LOGIN_MAX_FAILURES_PER_ACCOUNT_IP,
    });
  }
  return buckets;
}

export async function checkLoginRateLimit(
  ip: string,
  username?: string,
  nowMs = Date.now(),
  store?: RateLimitStore
): Promise<RateLimitDecision> {
  const activeStore = store ?? (await getPersistentRateLimitStore());
  const buckets = buildBucketKeys(ip, username);
  let maxRetryAfterSeconds = 0;

  for (const bucket of buckets) {
    const record = await activeStore.getAttempt(bucket.keyHash);
    if (!record) continue;

    if (record.blockedUntilMs && record.blockedUntilMs > nowMs) {
      const retrySeconds = Math.max(1, Math.ceil((record.blockedUntilMs - nowMs) / 1000));
      maxRetryAfterSeconds = Math.max(maxRetryAfterSeconds, retrySeconds);
    } else if (nowMs - record.windowStartedAtMs >= LOGIN_RATE_LIMIT_WINDOW_MS) {
      // Window expired: automatically unblocks legitimate admins
      await activeStore.deleteAttempt(bucket.keyHash);
    }
  }

  return {
    allowed: maxRetryAfterSeconds === 0,
    retryAfterSeconds: maxRetryAfterSeconds,
  };
}

export async function recordLoginFailure(
  ip: string,
  username?: string,
  nowMs = Date.now(),
  store?: RateLimitStore
): Promise<RateLimitDecision> {
  const activeStore = store ?? (await getPersistentRateLimitStore());
  const buckets = buildBucketKeys(ip, username);
  let maxRetryAfterSeconds = 0;

  for (const bucket of buckets) {
    const existing = await activeStore.getAttempt(bucket.keyHash);
    const windowExpired =
      !existing || nowMs - existing.windowStartedAtMs >= LOGIN_RATE_LIMIT_WINDOW_MS;

    const failedCount = windowExpired ? 1 : existing.failedCount + 1;
    const windowStartedAtMs = windowExpired ? nowMs : existing.windowStartedAtMs;
    const blockedUntilMs =
      failedCount >= bucket.maxFailures ? nowMs + LOGIN_RATE_LIMIT_WINDOW_MS : null;

    await activeStore.upsertAttempt(bucket.keyHash, {
      failedCount,
      windowStartedAtMs,
      blockedUntilMs,
    });

    if (blockedUntilMs && blockedUntilMs > nowMs) {
      const retrySeconds = Math.max(1, Math.ceil((blockedUntilMs - nowMs) / 1000));
      maxRetryAfterSeconds = Math.max(maxRetryAfterSeconds, retrySeconds);
    }
  }

  return {
    allowed: maxRetryAfterSeconds === 0,
    retryAfterSeconds: maxRetryAfterSeconds,
  };
}

export async function resetLoginRateLimit(
  ip: string,
  username?: string,
  store?: RateLimitStore
): Promise<void> {
  const activeStore = store ?? (await getPersistentRateLimitStore());
  const buckets = buildBucketKeys(ip, username);
  for (const bucket of buckets) {
    await activeStore.deleteAttempt(bucket.keyHash);
  }
}
