import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { accountsEnabled } from "@/lib/accounts-enabled";

const production = process.env.VERCEL_ENV === "production";
const origin = "https://rivers.tomclare.co.uk";
const middleware = accountsEnabled()
  ? clerkMiddleware(production ? { authorizedParties: [origin] } : {})
  : undefined;

export default function proxy(
  request: import("next/server").NextRequest,
  event: import("next/server").NextFetchEvent,
) {
  if (!middleware) return NextResponse.next();
  if (production && request.headers.get("host") !== new URL(origin).host) {
    // Clerk production cookies belong to the custom domain. Keep the path and query on old Explorer links.
    const target = new URL(origin);
    target.pathname = request.nextUrl.pathname;
    target.search = request.nextUrl.search;
    return NextResponse.redirect(target);
  }
  return middleware(request, event);
}

export const config = {
  matcher: ["/((?!_next|.*\\.[^/]+$).*)", "/api/(.*)"],
};
