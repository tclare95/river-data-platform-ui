import "server-only";
import { accountsEnabled } from "./accounts-enabled";
import { auth, clerkClient, reverificationError } from "@clerk/nextjs/server";

import { readAccountViews, type ViewRequest, type ViewsResult } from "./account-views";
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
const measurementsUnavailable = "Your measurements are unavailable.";
const viewsUnavailable = "Your account’s views are unavailable.";
// A service from before account views answers "invalid".
const viewErrors = new Set("conflict name view duplicate limit full gone invalid".split(" "));
const switched = "You’re now signed in to a different account. Refresh the page.";
const signIn = "Sign in to continue.";
const notDeleted = "Couldn’t delete your account. Try again.";

/** `shownTo` is the account on screen. It can only refuse a call, after another tab changed account. */
type Shown = { shownTo: string };
type ViewCall = Shown & { fields: { name?: string; query?: string; version?: number } };

export async function community(
  action: ViewRequest["action"],
  key: string,
  view: ViewCall,
): Promise<ViewsResult>;
export async function community(
  action: CommunityAction | "list" | "delete",
  key?: string,
  shown?: Shown,
): Promise<
  { userId: string; account: Account } | { error: string; switched?: true; unchanged?: true }
>;
export async function community(
  action: CommunityAction | "list" | "delete" | ViewRequest["action"],
  key = "",
  shown?: Shown | ViewCall,
): Promise<
  { userId: string; account: Account } | ViewsResult | { error: string; unchanged: true }
> {
  const view = shown && "fields" in shown ? shown : undefined;
  // Only a deletion needs to know that a failure changed nothing.
  const unchanged = action === "delete" ? { unchanged: true as const } : undefined;
  const unavailable = view ? viewsUnavailable : measurementsUnavailable;
  if (!accountsEnabled()) return { error: unavailable };
  try {
    const { userId, actor } = await auth();
    if (!userId || actor) return { error: signIn };
    if (shown && shown.shownTo !== userId) return { error: switched, switched: true };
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
          JSON.stringify({ subject: userId, verified, action, key, ...view?.fields }),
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
          body: JSON.stringify({ action, key, ...view?.fields }),
        });
    const data = (await readBoundedJson(response, 256 * 1024)) as Account & { error: string };
    if (view) {
      const saved = readAccountViews(data);
      if (response.ok) return saved ? { saved } : { error: unavailable };
      return viewErrors.has(data.error)
        ? { error: unavailable, code: data.error, current: saved }
        : { error: unavailable };
    }
    if (!response.ok) {
      // Refused, or throttled and never run. A 409 or 5xx can follow part of a deletion.
      if (unchanged && [400, 403, 429].includes(response.status))
        return { error: unavailable, ...unchanged };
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
    return { userId, account: data };
  } catch (error) {
    if (unchanged && (error as { notSent?: boolean } | null)?.notSent)
      return { error: unavailable, ...unchanged };
    return { error: unavailable };
  }
}

/**
 * Removes the signed-in person's follows and their link to requests, then their Clerk user. Nothing is cleared without a
 * recent sign-in check. The identity goes last because every retry needs it. Repeating any step is safe.
 *
 * The session alone decides whose account goes. `shownTo` is the account the person was looking at when they confirmed. It
 * can only stop a deletion, when another tab has since signed in to a different account.
 */
export async function deleteAccount(shownTo: string) {
  if (!accountsEnabled()) return { error: measurementsUnavailable };
  let userId: string;
  try {
    const session = await auth();
    if (!session.userId || session.actor) return { error: signIn };
    if (session.userId !== shownTo) return { error: switched };
    // Second factor when the person has one, otherwise first factor, within 10 minutes.
    if (!session.has({ reverification: "strict" })) return reverificationError("strict");
    userId = session.userId;
  } catch {
    return { error: notDeleted };
  }
  const cleared = await community("delete");
  if ("error" in cleared) {
    // An earlier attempt may have removed something, so this says nothing about the data.
    if (cleared.unchanged) return { error: notDeleted, unchanged: true as const };
    return {
      error: "Couldn’t delete your account. Some of your data may already be removed. Try again.",
    };
  }
  try {
    await (await clerkClient()).users.deleteUser(userId);
  } catch (error) {
    // Already deleted by an earlier attempt whose answer was lost.
    if ((error as { status?: number } | null)?.status !== 404)
      return {
        error:
          "Your follows and saved views are deleted and your requests no longer link to you, but your account remains. Try again.",
      };
  }
  // Another tab may have saved something meanwhile. The account is gone, so a failure here changes nothing for the person.
  await community("delete");
  return { deleted: true as const };
}
