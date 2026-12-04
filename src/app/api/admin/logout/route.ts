import { NextRequest, NextResponse } from "next/server";
import {
  applyAdminSecurityHeaders,
  getAdminSessionCookieName,
  getAdminSessionCookieOptions,
  revokeAdminSessionToken,
  verifySameOrigin,
} from "../../../../lib/admin-auth";

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!verifySameOrigin(request)) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
  }

  const token = request.cookies.get(getAdminSessionCookieName())?.value;
  await revokeAdminSessionToken(token);

  const response = NextResponse.json({ success: true });
  response.cookies.set(getAdminSessionCookieName(), "", {
    ...getAdminSessionCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  });
  return applyAdminSecurityHeaders(response);
}
