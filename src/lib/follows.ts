import { accountFollows, changeMeasurement } from "@/app/account/actions";

/** One account's follows, kept in memory for this visit. */
export type Follows = {
  userId: string;
  /** Neither "loading" nor "failed" says anything about a gauge. */
  status: "loading" | "failed" | "ready";
  keys: ReadonlySet<string>;
};

let follows: Follows | null = null;
const listeners = new Set<() => void>();
/** Changes sent and not yet answered, and all changes so far. A list read across a change may miss it. */
let sending = 0;
let changes = 0;

function set(next: Follows | null) {
  follows = next;
  listeners.forEach((listener) => listener());
}
const ready = (userId: string, keys: readonly string[]) =>
  set({ userId, status: "ready", keys: new Set(keys) });

export const getFollows = () => follows;
export function subscribeFollows(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Forgets every account but this one. Null when signed out. */
export function keepFollows(userId: string | null) {
  if (follows && follows.userId !== userId) set(null);
}

export async function loadFollows(userId: string) {
  if (follows?.userId === userId && follows.status === "loading") return;
  set({ userId, status: "loading", keys: new Set() });
  const started = follows;
  const before = changes;
  const result = await accountFollows(userId).catch(() => null);
  // Another account, a change or a page's own list has taken over.
  if (follows !== started || changes !== before) return;
  if (result && "following" in result) ready(userId, result.following);
  else set({ userId, status: "failed", keys: new Set() });
}

/** Reads the list once, unless a page has already given it. */
export function needFollows(userId: string) {
  if (follows?.userId !== userId) void loadFollows(userId);
}

/** Takes the list from a page the server has just rendered for this account. */
export function giveFollows(userId: string, keys: readonly string[]) {
  if (!sending) ready(userId, keys);
}

/** Returns a message if it failed. The service answers with the whole list, so every control agrees. */
export async function changeFollow(userId: string, action: "follow" | "unfollow", key: string) {
  sending++;
  changes++;
  const result = await changeMeasurement(action, key).catch(() => ({
    error: "Couldn’t save. Try again.",
  }));
  sending--;
  // After signing out or switching account, nothing is kept.
  const shown = follows?.userId === userId;
  if ("following" in result && result.userId === userId) {
    if (shown) ready(userId, result.following);
    return undefined;
  }
  // It may have been saved even so.
  if (shown) {
    set(null);
    void loadFollows(userId);
  }
  return "error" in result ? result.error : "Your account changed. Refresh the page.";
}
