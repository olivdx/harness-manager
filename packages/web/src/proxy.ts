import { NextResponse, type NextRequest } from "next/server";
import { isAllowedHost } from "@/lib/host";

/**
 * Next 16 request interception (the renamed `middleware`). With no `matcher` it runs on every
 * request, static assets included: a request whose Host is not a loopback name gets a bare 403
 * before anything renders (DNS-rebinding guard, see lib/host.ts).
 */
export function proxy(request: NextRequest): NextResponse {
  if (!isAllowedHost(request.headers.get("host"))) {
    return new NextResponse("Forbidden host", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return NextResponse.next();
}
