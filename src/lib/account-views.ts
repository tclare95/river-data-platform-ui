import { cleanName, MAX_VIEW_NAME, type SavedItem } from "@/lib/saved";

/** One account's views as RDP returned them. `version` goes back with the next change. */
export type AccountViews = { version: number; views: readonly SavedItem[] };
export type ViewChange =
  | { action: "save-view"; key: string; name?: string; query?: string }
  | { action: "delete-view"; key: string };
export type ViewRequest =
  { action: "views"; key: ""; version?: undefined } | (ViewChange & { version: number });
/** `code` is the service's own refusal. Without one, the service gave no usable answer. */
export type ViewsResult =
  | { saved: AccountViews }
  | { error: string; code?: string; current?: AccountViews; switched?: true };

export function readAccountViews(data: unknown): AccountViews | undefined {
  const { version, views } = (data ?? {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(version) || !Array.isArray(views)) return;
  const items: SavedItem[] = [];
  for (const view of views) {
    const { name, query } = (view ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || typeof query !== "string") return;
    items.push({ name, query });
  }
  return { version: version as number, views: items };
}

/** The service compares names this way. */
const fold = (name: string) => cleanName(name, MAX_VIEW_NAME).normalize("NFC").toLowerCase();
export const sameViewName = (a: string, b: string) => fold(a) === fold(b);

/**
 * What to do when the account changed since `before`. A lost answer also looks like this, so the change may already be
 * there. It is repeated only when nobody else touched the same view.
 */
function settle(change: ViewChange, before: AccountViews, current: AccountViews) {
  const was = before.views.find(({ name }) => name === change.key);
  const now = current.views.find(({ name }) => name === change.key);
  if (change.action === "delete-view") {
    if (now) return now.query === was?.query ? "retry" : "changed";
    // Another device may have renamed it rather than removed it.
    const renamed = current.views.some(
      (view) => view.query === was?.query && !before.views.some(({ name }) => name === view.name),
    );
    return renamed ? "changed" : "done";
  }
  const wanted = cleanName(change.name, MAX_VIEW_NAME);
  const query = change.query ?? was?.query;
  if (current.views.some((view) => view.name === wanted && view.query === query)) return "done";
  return !change.key || now ? "retry" : "changed";
}

export type ChangeResult = { saved: AccountViews; code: string; error?: string };

/** Applies one change. `code` is "saved", the service's refusal, "changed" or "unavailable". */
export async function changeAccountViews(
  send: (request: ViewRequest) => Promise<ViewsResult>,
  before: AccountViews,
  change: ViewChange,
): Promise<ChangeResult> {
  let saved = before;
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await send({ ...change, version: saved.version });
    if ("saved" in result) return { saved: result.saved, code: "saved" };
    if (result.code !== "conflict" || !result.current)
      return { saved, code: result.code ?? "unavailable", error: result.error };
    saved = result.current;
    const next = settle(change, before, saved);
    if (next !== "retry") return { saved, code: next === "done" ? "saved" : next };
  }
  return { saved, code: "changed" };
}
