import { NextRequest, NextResponse } from "next/server";
import {
  applyAdminSecurityHeaders,
  getAdminSessionCookieName,
  isValidAdminSession,
  verifySameOrigin,
} from "./lib/admin-auth";

export const config = {
  matcher: ["/admin/:path*", "/api/admin/:path*"],
};

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const isLoginPage = pathname === "/admin/login";
  const isLoginApi = pathname === "/api/admin/login";

  if (pathname.startsWith("/api/admin/") && !verifySameOrigin(request)) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
  }

  if (isLoginPage || isLoginApi) {
    return applyAdminSecurityHeaders(NextResponse.next());
  }

  const token = request.cookies.get(getAdminSessionCookieName())?.value;
  if (await isValidAdminSession(token)) {
    return applyAdminSecurityHeaders(NextResponse.next());
  }

  if (pathname.startsWith("/api/admin/")) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/admin/login";
  loginUrl.search = "";
  return applyAdminSecurityHeaders(NextResponse.redirect(loginUrl));
}
