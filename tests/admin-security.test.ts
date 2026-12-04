import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

process.env.DATABASE_URL = "postgresql://ci_test:ci_test@127.0.0.1:5432/krishilens_test";
process.env.DATABASE_URL_UNPOOLED = "postgresql://ci_test:ci_test@127.0.0.1:5432/krishilens_test";

import {
  createAdminSessionToken,
  getAdminSessionCookieName,
  getAdminSessionCookieOptions,
  isValidAdminSession,
  setAdminRevocationStoreForTesting,
  type RevocationStore,
} from "../src/lib/admin-auth";
import {
  checkLoginRateLimit,
  createInMemoryRateLimitStore,
  LOGIN_RATE_LIMIT_WINDOW_MS,
  recordLoginFailure,
  resetLoginRateLimit,
  setLoginRateLimitStoreForTesting,
} from "../src/lib/admin-rate-limit";
import {
  adminCommodityPatchSchema,
  adminPriceCreateSchema,
} from "../src/lib/admin-validation";
import { proxy } from "../src/proxy";

const TEST_SECRET = "0123456789abcdef0123456789abcdef_strong_test_secret";

function createTestRevocationStore(): RevocationStore {
  const revoked = new Map<string, number>();
  return {
    async isRevoked(jti: string) {
      const exp = revoked.get(jti);
      return Boolean(exp && exp > Date.now());
    },
    async revoke(jti: string, expiresAt: Date) {
      revoked.set(jti, expiresAt.getTime());
    },
  };
}

function signCustomTokenForTest(claims: Record<string, unknown>, secret: string): Promise<string> {
  const toB64Url = (bytes: Uint8Array) =>
    Buffer.from(bytes).toString("base64url");
  const payload = toB64Url(new TextEncoder().encode(JSON.stringify(claims)));
  return crypto.subtle
    .importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    )
    .then((key) => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)))
    .then((sig) => `${payload}.${toB64Url(new Uint8Array(sig))}`);
}

test("1. Unauthorized access is blocked by both proxy and direct route handlers (with security headers)", async () => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.ADMIN_SESSION_SECRET = TEST_SECRET;

  const { GET: getCommodities, PATCH: patchCommodities } = await import(
    "../src/app/api/admin/commodities/route"
  );
  const { GET: getPrices, POST: postPrices } = await import(
    "../src/app/api/admin/prices/route"
  );

  // Proxy blocks unauthenticated API calls with 401 and redirects /admin to /admin/login
  const proxyApiRes = await proxy(new NextRequest("http://localhost:3000/api/admin/commodities"));
  assert.equal(proxyApiRes.status, 401);
  assert.match(proxyApiRes.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(proxyApiRes.headers.get("x-frame-options"), "DENY");

  const proxyPageRes = await proxy(new NextRequest("http://localhost:3000/admin"));
  assert.equal(proxyPageRes.status, 307);
  assert.equal(new URL(proxyPageRes.headers.get("location")!).pathname, "/admin/login");

  // Direct route handlers also enforce 401 without proxy
  for (const resp of [
    await getCommodities(new NextRequest("http://localhost:3000/api/admin/commodities")),
    await patchCommodities(
      new NextRequest("http://localhost:3000/api/admin/commodities", {
        method: "PATCH",
        body: JSON.stringify({ code: "101.1", imageUrl: "https://example.com/a.jpg" }),
      })
    ),
    await getPrices(new NextRequest("http://localhost:3000/api/admin/prices")),
    await postPrices(
      new NextRequest("http://localhost:3000/api/admin/prices", {
        method: "POST",
        body: JSON.stringify({}),
      })
    ),
  ]) {
    assert.equal(resp.status, 401);
    assert.match(resp.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(resp.headers.get("x-content-type-options"), "nosniff");
  }
});

test("2 & 3. Invalid sessions, weak secrets, expired sessions, and revoked (logged-out) sessions are rejected", async () => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  setAdminRevocationStoreForTesting(createTestRevocationStore());

  try {
    // Weak secret (< 32 chars) must fail token creation and verification
    process.env.ADMIN_SESSION_SECRET = "too-short-secret";
    assert.equal(await createAdminSessionToken(), null);

    // Valid strong secret
    process.env.ADMIN_SESSION_SECRET = TEST_SECRET;
    const validToken = await createAdminSessionToken();
    assert.ok(validToken);
    assert.equal(await isValidAdminSession(validToken), true);

    // Tampered signature
    const [payload, sig] = validToken.split(".");
    const tampered = `${payload}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    assert.equal(await isValidAdminSession(tampered), false);
    assert.equal(await isValidAdminSession("not-a-token"), false);

    // Expired token
    const pastSeconds = Math.floor(Date.now() / 1000) - 120;
    const expiredToken = await signCustomTokenForTest(
      { jti: "expired-1", iat: pastSeconds - 60, exp: pastSeconds },
      TEST_SECRET
    );
    assert.equal(await isValidAdminSession(expiredToken), false);

    // Token with forged far-future exp exceeding TTL window
    const nowSeconds = Math.floor(Date.now() / 1000);
    const overlongToken = await signCustomTokenForTest(
      { jti: "forged-ttl", iat: nowSeconds, exp: nowSeconds + 60 * 60 * 24 * 365 },
      TEST_SECRET
    );
    assert.equal(await isValidAdminSession(overlongToken), false);

    // Logout revokes token server-side so replay fails
    const { POST: logoutPost } = await import("../src/app/api/admin/logout/route");
    const logoutReq = new NextRequest("http://localhost:3000/api/admin/logout", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        cookie: `${getAdminSessionCookieName()}=${validToken}`,
      },
    });
    const logoutRes = await logoutPost(logoutReq);
    assert.equal(logoutRes.status, 200);
    assert.equal(await isValidAdminSession(validToken), false);

    // Proxy rejects replayed revoked cookie with 401
    const replayRes = await proxy(
      new NextRequest("http://localhost:3000/api/admin/prices", {
        headers: { cookie: `${getAdminSessionCookieName()}=${validToken}` },
      })
    );
    assert.equal(replayRes.status, 401);
  } finally {
    setAdminRevocationStoreForTesting(null);
  }
});

test("4. Login brute-force rate limiting blocks after 5 failures (429), unblocks after window expiry, and resets on valid login", async () => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.ADMIN_USERNAME = "admin";
  process.env.ADMIN_PASSWORD = "correct-horse-battery-staple";
  process.env.ADMIN_SESSION_SECRET = TEST_SECRET;

  const store = createInMemoryRateLimitStore();
  setLoginRateLimitStoreForTesting(store);
  setAdminRevocationStoreForTesting(createTestRevocationStore());

  try {
    const { POST: loginPost } = await import("../src/app/api/admin/login/route");

    // 4 failed attempts return 401; 5th triggers 429 Too Many Requests
    for (let attempt = 1; attempt <= 5; attempt++) {
      const req = new NextRequest("http://localhost:3000/api/admin/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ username: "admin", password: `wrong-${attempt}` }),
      });
      const res = await loginPost(req);
      if (attempt < 5) {
        assert.equal(res.status, 401);
      } else {
        assert.equal(res.status, 429);
        assert.ok(Number(res.headers.get("retry-after")) > 0);
      }
    }

    // Even valid credentials from blocked IP/user are blocked with 429 during cooldown
    const blockedValidReq = new NextRequest("http://localhost:3000/api/admin/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ username: "admin", password: "correct-horse-battery-staple" }),
    });
    const blockedRes = await loginPost(blockedValidReq);
    assert.equal(blockedRes.status, 429);

    // Rate limit is temporary: after window expiry, legitimate admin is unblocked
    const t0 = 1_700_000_000_000;
    const unitStore = createInMemoryRateLimitStore();
    for (let i = 0; i < 5; i++) {
      await recordLoginFailure("198.51.100.5", "admin", t0, unitStore);
    }
    assert.equal((await checkLoginRateLimit("198.51.100.5", "admin", t0 + 1000, unitStore)).allowed, false);
    assert.equal(
      (
        await checkLoginRateLimit(
          "198.51.100.5",
          "admin",
          t0 + LOGIN_RATE_LIMIT_WINDOW_MS + 1,
          unitStore
        )
      ).allowed,
      true
    );

    // Successful login from a clean IP resets counter and issues HttpOnly SameSite=Lax cookie
    await resetLoginRateLimit("203.0.113.99", "admin", store);
    const validReq = new NextRequest("http://localhost:3000/api/admin/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "x-forwarded-for": "203.0.113.99",
      },
      body: JSON.stringify({ username: "admin", password: "correct-horse-battery-staple" }),
    });
    const okRes = await loginPost(validReq);
    assert.equal(okRes.status, 200);
    const issuedCookie = okRes.cookies.get(getAdminSessionCookieName());
    assert.ok(issuedCookie?.value);
    assert.equal(await isValidAdminSession(issuedCookie.value), true);

    const cookieOpts = getAdminSessionCookieOptions();
    assert.equal(cookieOpts.httpOnly, true);
    assert.equal(cookieOpts.sameSite, "lax");

    // Cross-origin login attempt is rejected with 403
    const csrfReq = new NextRequest("http://localhost:3000/api/admin/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://attacker.example",
      },
      body: JSON.stringify({ username: "admin", password: "correct-horse-battery-staple" }),
    });
    const csrfRes = await loginPost(csrfReq);
    assert.equal(csrfRes.status, 403);
  } finally {
    setLoginRateLimitStoreForTesting(null);
    setAdminRevocationStoreForTesting(null);
  }
});

test("5. Invalid image URLs (unsafe protocols, XSS SVG data URLs, credentials, excessive length) are rejected", async () => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.ADMIN_SESSION_SECRET = TEST_SECRET;
  setAdminRevocationStoreForTesting(createTestRevocationStore());

  try {
    const token = await createAdminSessionToken();
    assert.ok(token);

    const badUrls = [
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:image/png;base64,iVBORw0KGgo=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "//evil.example/image.png",
      "/relative/path.png",
      "https://user:pass@example.com/img.png",
      "https://example.com/has space.png",
      `https://example.com/${"a".repeat(2100)}.png`,
    ];

    for (const badUrl of badUrls) {
      assert.equal(
        adminCommodityPatchSchema.safeParse({ code: "101.1", imageUrl: badUrl }).success,
        false,
        `Expected unsafe imageUrl to fail: ${badUrl.slice(0, 40)}`
      );
    }

    // Valid HTTPS/HTTP URLs and empty/null clear values succeed
    assert.equal(
      adminCommodityPatchSchema.safeParse({
        code: "101.1",
        imageUrl: "https://res.cloudinary.com/demo/image/upload/tomato.webp",
      }).success,
      true
    );
    const cleared = adminCommodityPatchSchema.safeParse({ code: "101.1", imageUrl: "" });
    assert.equal(cleared.success, true);
    if (cleared.success) {
      assert.equal(cleared.data.imageUrl, null);
    }

    // Verify authenticated PATCH /api/admin/commodities returns 400 for unsafe URL
    const { PATCH: patchCommodities } = await import(
      "../src/app/api/admin/commodities/route"
    );
    const badPatchReq = new NextRequest("http://localhost:3000/api/admin/commodities", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        cookie: `${getAdminSessionCookieName()}=${token}`,
      },
      body: JSON.stringify({
        code: "101.1",
        imageUrl: "javascript:alert(document.cookie)",
      }),
    });
    const badPatchRes = await patchCommodities(badPatchReq);
    assert.equal(badPatchRes.status, 400);
    assert.match(badPatchRes.headers.get("cache-control") ?? "", /no-store/);
  } finally {
    setAdminRevocationStoreForTesting(null);
  }
});

test("6. Invalid prices (negative, NaN, Infinity, inverted min/max, out-of-range rep) are rejected with 400", async () => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.ADMIN_SESSION_SECRET = TEST_SECRET;
  setAdminRevocationStoreForTesting(createTestRevocationStore());

  try {
    const token = await createAdminSessionToken();
    assert.ok(token);

    const invalidPayloads = [
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: -5, maxPrice: 50, representativePrice: 20 },
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: "NaN", maxPrice: 50, representativePrice: 20 },
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: 10, maxPrice: Infinity, representativePrice: 20 },
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: 60, maxPrice: 40, representativePrice: 50 },
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: 40, maxPrice: 60, representativePrice: 70 },
      { marketSlug: "kalimati", commodityCode: "101.1", minPrice: 40, maxPrice: 60, representativePrice: 30 },
      { marketSlug: "", commodityCode: "101.1", minPrice: 40, maxPrice: 60, representativePrice: 50 },
    ];

    for (const payload of invalidPayloads) {
      assert.equal(
        adminPriceCreateSchema.safeParse(payload).success,
        false,
        `Expected invalid price payload to fail: ${JSON.stringify(payload)}`
      );
    }

    // Valid benchmark payload passes schema
    assert.equal(
      adminPriceCreateSchema.safeParse({
        marketSlug: "kalimati",
        commodityCode: "101.1",
        minPrice: 45,
        maxPrice: 55,
        representativePrice: 50,
        sourceLabel: "DDC Benchmark",
      }).success,
      true
    );

    // Verify authenticated POST /api/admin/prices returns 400 on invalid prices
    const { POST: postPrices } = await import("../src/app/api/admin/prices/route");
    const badPriceReq = new NextRequest("http://localhost:3000/api/admin/prices", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        cookie: `${getAdminSessionCookieName()}=${token}`,
      },
      body: JSON.stringify({
        marketSlug: "kalimati",
        commodityCode: "101.1",
        minPrice: 60,
        maxPrice: 40,
        representativePrice: 50,
      }),
    });
    const badPriceRes = await postPrices(badPriceReq);
    assert.equal(badPriceRes.status, 400);

    // Verify proxy permits authenticated valid token through to /admin and /api/admin/prices
    const proxyOk = await proxy(
      new NextRequest("http://localhost:3000/admin", {
        headers: { cookie: `${getAdminSessionCookieName()}=${token}` },
      })
    );
    assert.equal(proxyOk.status, 200);
    assert.match(proxyOk.headers.get("cache-control") ?? "", /no-store/);
  } finally {
    setAdminRevocationStoreForTesting(null);
  }
});

test("7. IP-wide rate limit, misconfigured secret handling, malformed JSON, and cross-origin mutation blocking", async () => {
  process.env.ADMIN_USERNAME = "admin";
  process.env.ADMIN_PASSWORD = "correct-horse-battery-staple";
  process.env.ADMIN_SESSION_SECRET = TEST_SECRET;

  const store = createInMemoryRateLimitStore();
  setLoginRateLimitStoreForTesting(store);
  setAdminRevocationStoreForTesting(createTestRevocationStore());

  try {
    const { POST: loginPost } = await import("../src/app/api/admin/login/route");
    const { PATCH: patchCommodities } = await import(
      "../src/app/api/admin/commodities/route"
    );
    const { POST: postPrices } = await import("../src/app/api/admin/prices/route");

    // 20 failed attempts across distinct usernames from one IP triggers IP-level 429
    for (let i = 1; i <= 20; i++) {
      const req = new NextRequest("http://localhost:3000/api/admin/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "x-forwarded-for": "198.51.100.77",
        },
        body: JSON.stringify({ username: `user-${i}`, password: "wrong" }),
      });
      const res = await loginPost(req);
      assert.equal(res.status, i < 20 ? 401 : 429);
    }

    // Weak/missing ADMIN_SESSION_SECRET returns generic 500 without leaking secret details
    process.env.ADMIN_SESSION_SECRET = "weak";
    const weakSecretLogin = await loginPost(
      new NextRequest("http://localhost:3000/api/admin/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "x-forwarded-for": "198.51.100.88",
        },
        body: JSON.stringify({ username: "admin", password: "correct-horse-battery-staple" }),
      })
    );
    assert.equal(weakSecretLogin.status, 500);
    const weakBody = await weakSecretLogin.json();
    assert.equal(weakBody.error, "Internal Server Error");

    // Restore strong secret for authenticated mutation checks
    process.env.ADMIN_SESSION_SECRET = TEST_SECRET;
    const token = await createAdminSessionToken();
    assert.ok(token);

    // Malformed JSON on PATCH/POST returns 400
    const badPatchJson = await patchCommodities(
      new NextRequest("http://localhost:3000/api/admin/commodities", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          cookie: `${getAdminSessionCookieName()}=${token}`,
        },
        body: "{bad",
      })
    );
    assert.equal(badPatchJson.status, 400);

    const badPriceJson = await postPrices(
      new NextRequest("http://localhost:3000/api/admin/prices", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          cookie: `${getAdminSessionCookieName()}=${token}`,
        },
        body: "{bad",
      })
    );
    assert.equal(badPriceJson.status, 400);

    // Cross-origin authenticated mutation is blocked with 403
    const crossOriginPatch = await patchCommodities(
      new NextRequest("http://localhost:3000/api/admin/commodities", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          cookie: `${getAdminSessionCookieName()}=${token}`,
        },
        body: JSON.stringify({ code: "101.1", imageUrl: null }),
      })
    );
    assert.equal(crossOriginPatch.status, 403);

    const crossOriginPrice = await postPrices(
      new NextRequest("http://localhost:3000/api/admin/prices", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          cookie: `${getAdminSessionCookieName()}=${token}`,
        },
        body: JSON.stringify({
          marketSlug: "kalimati",
          commodityCode: "101.1",
          minPrice: 40,
          maxPrice: 60,
          representativePrice: 50,
        }),
      })
    );
    assert.equal(crossOriginPrice.status, 403);
  } finally {
    setLoginRateLimitStoreForTesting(null);
    setAdminRevocationStoreForTesting(null);
  }
});
