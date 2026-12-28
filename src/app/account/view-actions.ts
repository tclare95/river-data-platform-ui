"use server";

import type { ViewRequest, ViewsResult } from "@/lib/account-views";
import { community } from "@/lib/community";

const text = (value: unknown, limit: number) =>
  value === undefined || (typeof value === "string" && value.length <= limit);

/** The session decides whose views these are. A different `shownTo` refuses the call. */
export async function accountViews(shownTo: string, request: ViewRequest): Promise<ViewsResult> {
  const { action, key, name, query, version } = (request ?? {}) as Record<string, unknown>;
  if (
    typeof shownTo !== "string" ||
    !["views", "save-view", "delete-view"].includes(action as string) ||
    typeof key !== "string" ||
    !text(key, 128) ||
    !text(name, 128) ||
    !text(query, 2_000) ||
    (action === "views" ? version !== undefined : !Number.isSafeInteger(version))
  )
    return { error: "Invalid view." };
  return community(action as ViewRequest["action"], key, {
    shownTo,
    fields: { name, query, version } as { name?: string; query?: string; version?: number },
  });
}
