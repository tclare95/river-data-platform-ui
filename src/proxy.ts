import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { accountsEnabled } from "@/lib/community";

export default accountsEnabled() ? clerkMiddleware() : () => NextResponse.next();

export const config = {
  matcher: ["/((?!_next|.*\\.[^/]+$).*)", "/api/(.*)"],
};
