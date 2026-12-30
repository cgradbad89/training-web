import { NextResponse, type NextRequest } from "next/server";
import { serverDeployment, serviceDenied } from "@/lib/deployment.server";

export function proxy(request: NextRequest) {
  const mode = serverDeployment();
  if (mode === "closed") return serviceDenied();
  if (mode === "preview") {
    const path = request.nextUrl.pathname;
    if (path === "/api" || path.startsWith("/api/") || !["GET", "HEAD"].includes(request.method)) {
      return serviceDenied();
    }
  }
  return NextResponse.next();
}
