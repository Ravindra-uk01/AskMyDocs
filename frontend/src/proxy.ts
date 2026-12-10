import { NextResponse, type NextRequest } from "next/server";

/**
 * Fast redirect based on whether a session cookie EXISTS. It does not verify the token —
 * Express does that on every API call, and the dashboard sends the user back to /login
 * (clearing the cookie) if /api/auth/me returns 401.
 *
 * Deliberately NOT matched on /api/*: the proxy buffers request bodies (10 MB default),
 * which would truncate PDF uploads.
 */
const SESSION_COOKIE = "amd_session";

export function proxy(request: NextRequest) {
  const hasSession = request.cookies.has(SESSION_COOKIE);
  const { pathname, search } = request.nextUrl;
  const isAuthPage = pathname === "/login" || pathname === "/signup";

  if (!hasSession && pathname.startsWith("/dashboard")) {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  }
  if (hasSession && isAuthPage) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }
  return NextResponse.next();
}

// Must be a static literal (Next reads it at build time).
// `missing` skips router prefetches: redirecting a background prefetch of the /login link
// (after signing in) made Next request the login segment from /dashboard -> 404.
export const config = {
  matcher: [
    {
      source: "/dashboard/:path*",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    {
      source: "/(login|signup)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
