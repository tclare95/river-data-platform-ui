"use server";

import { revalidatePath } from "next/cache";
import { community, deleteAccount, type CommunityAction } from "@/lib/community";

/** The session decides whose list changes. A different `shownTo` is refused, so one account's page can't change another. */
export async function changeMeasurement(action: CommunityAction, key: string, shownTo: string) {
  if (
    !["request", "follow", "unfollow", "approve", "reject"].includes(action) ||
    typeof key !== "string" ||
    typeof shownTo !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(key)
  )
    return { error: "Invalid measurement." };
  const result = await community(action, key, { shownTo });
  if ("error" in result) return result;
  revalidatePath("/account");
  return { following: result.account.following.map((item) => item.key) };
}

/** The session decides whose follows these are. A different `shownTo` is refused. */
export async function accountFollows(shownTo: string) {
  const result = await community("list", "", { shownTo: String(shownTo) });
  if ("error" in result) return result;
  return { following: result.account.following.map((item) => item.key) };
}

/** The session decides whose account is deleted. A different `shownTo` refuses it. */
export async function deleteMyAccount(shownTo: string) {
  const result = await deleteAccount(shownTo);
  // Data may be gone even though the account remains, so the page must not keep showing it. When nothing changed, reading
  // the list again would only add to the load that may have caused the failure.
  if ("error" in result && !("unchanged" in result)) revalidatePath("/account");
  return result;
}
