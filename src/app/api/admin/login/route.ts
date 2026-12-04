import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  applyAdminSecurityHeaders,
  createAdminSessionToken,
  getAdminSessionCookieName,
  getAdminSessionCookieOptions,
  verifySameOrigin,
} from "../../../../lib/admin-auth";
import {
  checkLoginRateLimit,
  extractClientIp,
  recordLoginFailure,
  resetLoginRateLimit,
} from "../../../../lib/admin-rate-limit";

const loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required").max(128),
  password: z.string().min(1, "Password is required").max(256),
});

function safeEqual(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!verifySameOrigin(request)) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
  }

  try {
    const expectedUsername = process.env.ADMIN_USERNAME;
    const expectedPassword = process.env.ADMIN_PASSWORD;
    if (!expectedUsername || !expectedPassword) {
      console.error("Admin authentication credentials are not configured");
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 })
      );
    }

    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return applyAdminSecurityHeaders(
        NextResponse.json(
          { success: false, error: "गलत युजरनेम वा पासवर्ड (Invalid credentials)" },
          { status: 400 }
        )
      );
    }

    const { username, password } = parsed.data;
    const clientIp = extractClientIp(request);

    const rateLimit = await checkLoginRateLimit(clientIp, username);
    if (!rateLimit.allowed) {
      const response = NextResponse.json(
        {
          success: false,
          error:
            "धेरै पटक गलत प्रयास भयो। कृपया केही मिनेटपछि पुन: प्रयास गर्नुहोस्। (Too many failed attempts. Please try again later.)",
        },
        { status: 429 }
      );
      response.headers.set("Retry-After", String(rateLimit.retryAfterSeconds));
      return applyAdminSecurityHeaders(response);
    }

    const credentialsValid =
      safeEqual(username, expectedUsername) && safeEqual(password, expectedPassword);

    if (!credentialsValid) {
      const afterFailure = await recordLoginFailure(clientIp, username);
      if (!afterFailure.allowed) {
        const blockedResponse = NextResponse.json(
          {
            success: false,
            error:
              "धेरै पटक गलत प्रयास भयो। कृपया केही मिनेटपछि पुन: प्रयास गर्नुहोस्। (Too many failed attempts. Please try again later.)",
          },
          { status: 429 }
        );
        blockedResponse.headers.set("Retry-After", String(afterFailure.retryAfterSeconds));
        return applyAdminSecurityHeaders(blockedResponse);
      }

      return applyAdminSecurityHeaders(
        NextResponse.json(
          { success: false, error: "गलत युजरनेम वा पासवर्ड (Invalid credentials)" },
          { status: 401 }
        )
      );
    }

    const token = await createAdminSessionToken();
    if (!token) {
      console.error("Admin session secret is missing or below minimum strength");
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
      );
    }

    await resetLoginRateLimit(clientIp, username);

    const response = NextResponse.json({ success: true });
    response.cookies.set(getAdminSessionCookieName(), token, getAdminSessionCookieOptions());
    return applyAdminSecurityHeaders(response);
  } catch (error: unknown) {
    console.error("Admin login failed:", error instanceof Error ? error.message : "Unknown error");
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
    );
  }
}
