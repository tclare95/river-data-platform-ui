import "server-only";
import { accountsEnabled } from "./accounts-enabled";
import { auth, clerkClient } from "@clerk/nextjs/server";

import { communityConfig, communityTransport } from "./rdp/community";
import { readBoundedJson } from "./rdp/transport";

let signedPost: ReturnType<typeof communityTransport> | undefined;

export type CommunityAction = "request" | "follow" | "unfollow" | "approve" | "reject";
export type Item = {
  key: string;
  label: string;
  status: "pending" | "approved" | "rejected" | "collecting" | "published" | "unavailable";
  measurementId: string | null;
  reviewIdentity?: string;
};
type Account = { following: Item[]; requests: Item[]; review: Item[] | null };
const errors: Record<string, string> = {
  verification: "Verify your primary email to request collection.",
  ineligible: "Request no longer eligible. Refresh station details.",
  busy: "Provider checks are busy. Try again in a minute.",
  capacity: "Collection capacity is full.",
  sponsored: "You’ve reached your limit for active requests.",
  daily: "You’ve reached your daily request limit. Try again after midnight UTC.",
  follows: "Unfollow another measurement first.",
  forbidden: "You don’t have permission to review requests.",
  conflict: "This request changed. Refresh to see its current status.",
};
const unavailable = "Your measurements are unavailable.";
const signIn = "Sign in to continue.";

export async function community(
  action: CommunityAction | "list" | "delete",
  key = "",
): Promise<{ account: Account } | { error: string }> {
  if (!accountsEnabled()) return { error: unavailable };
  try {
    const { userId, actor } = await auth();
    if (!userId || actor) return { error: signIn };
    let verified = false;
    if (action === "request" || action === "approve") {
      const user = await (await clerkClient()).users.getUser(userId);
      verified =
        user.id === userId && user.primaryEmailAddress?.verification?.status === "verified";
      if (!verified) return { error: errors.verification };
    }
    const url = new URL(process.env.RDP_COMMUNITY_URL!);
    if (
      url.protocol !== "https:" &&
      !(process.env.NODE_ENV === "development" && url.origin === "http://127.0.0.1:5058")
    )
      return { error: unavailable };
    const response = process.env.VERCEL_ENV
      ? await (signedPost ??= communityTransport(communityConfig()))(
          JSON.stringify({ subject: userId, verified, action, key }),
        )
      : await fetch(url.href, {
          method: "POST",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(25000),
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + process.env.RDP_COMMUNITY_SECRET,
            "X-Clerk-Subject": userId,
            "X-Verified": String(verified),
          },
          body: JSON.stringify({ action, key }),
        });
    const data = (await readBoundedJson(response, 256 * 1024)) as Account & { error: string };
    if (!response.ok) {
      if (action === "follow" && data.error === "ineligible")
        return { error: "This measurement is no longer published." };
      return { error: Object.hasOwn(errors, data.error) ? errors[data.error] : unavailable };
    }
    if (
      !Array.isArray(data.following) ||
      !Array.isArray(data.requests) ||
      !(data.review === null || Array.isArray(data.review))
    )
      return { error: unavailable };
    return { account: data };
  } catch {
    return { error: unavailable };
  }
}

/**
 * Removes the signed-in person's follows and requests, then their Clerk user. The identity goes last because every retry
 * needs it. Repeating either step is safe.
 */
export async function deleteAccount(): Promise<{ deleted: true } | { error: string }> {
  const removed = await community("delete");
  if ("error" in removed)
    return {
      error: removed.error === signIn ? signIn : "Couldn’t delete your account. Try again.",
    };
  try {
    const { userId } = await auth();
    if (!userId) return { error: signIn };
    await (await clerkClient()).users.deleteUser(userId);
  } catch (error) {
    // Already deleted by an earlier attempt whose answer was lost.
    if ((error as { status?: number } | null)?.status !== 404)
      return {
        error: "Your follows and requests were removed, but your account wasn’t. Try again.",
      };
  }
  return { deleted: true };
}
