import { NextResponse, type NextRequest } from "next/server";
import { serverDeployment, serviceDenied } from "@/lib/deployment.server";

export function proxy(request: NextRequest) {
  const mode = serverDeployment();
  if (mode === "closed") return serviceDenied();
  if (mode === "preview") {
    const path = request.nextUrl.pathname;
    if (!["GET", "HEAD"].includes(request.method)) return serviceDenied();
    if (path === "/login" || path === "/") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
    if (path === "/_next/image" || path === "/api" || path.startsWith("/api/")) {
      return serviceDenied();
    }
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", [
      "default-src 'none'", "connect-src 'self'", "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data: blob:",
      "worker-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "form-action 'none'",
      "object-src 'none'", "base-uri 'none'",
    ].join("; "));
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  return NextResponse.next();
}
