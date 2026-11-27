// src/proxy.ts
import { SESSION_COOKIE_NAME, verifySession } from "@/lib/auth-custom";
import { NextRequest, NextResponse } from "next/server";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const publicPaths = [
    "/api/webhook",
    "/login",
    "/api/auth/login",
    "/api/auth/logout",
    "/privacy",
    "/terms",
    "/data-deletion",
    "/_next",
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
  ];

  const isPublic = publicPaths.some(
    (path) => pathname === path || pathname.startsWith(path + "/")
  );

  if (isPublic) {
    return NextResponse.next();
  }

  if (pathname.includes(".") && !pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // Verify custom session
  const user = await verifySession(request.cookies.get(SESSION_COOKIE_NAME)?.value);

  if (!user) {
    // API callers get a 401 they can act on, not an HTML redirect
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    loginUrl.searchParams.set("error", "session_expired");
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|api/webhook|login|api/auth|privacy|terms|data-deletion).*)",
  ],
};