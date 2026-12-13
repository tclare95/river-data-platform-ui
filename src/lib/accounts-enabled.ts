import "server-only";

export function accountsEnabled() {
  return Boolean(
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    process.env.CLERK_SECRET_KEY &&
    process.env.RDP_COMMUNITY_URL &&
    (process.env.VERCEL_ENV || process.env.RDP_COMMUNITY_SECRET) &&
    process.env.RDP_DATA_MODE === "live",
  );
}
