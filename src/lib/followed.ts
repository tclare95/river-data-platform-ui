import "server-only";
import { auth } from "@clerk/nextjs/server";
import { accountsEnabled } from "@/lib/accounts-enabled";
import { community, type Item } from "@/lib/community";

/** Account follows when signed in. Otherwise the browser reads this device's favourites itself. */
export async function loadFollowed(): Promise<
  | { source: "account"; userId: string; follows: Item[] }
  | { source: "device" }
  | { source: "error"; title: string }
> {
  if (!accountsEnabled()) return { source: "device" };
  try {
    if (!(await auth()).userId) return { source: "device" };
  } catch {
    return { source: "error", title: "Your gauges are unavailable" };
  }
  const result = await community("list");
  return "error" in result
    ? { source: "error", title: result.error }
    : { source: "account", userId: result.userId, follows: result.account.following };
}
