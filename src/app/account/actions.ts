"use server";

import { revalidatePath } from "next/cache";
import { community, deleteAccount, type CommunityAction } from "@/lib/community";

export async function changeMeasurement(action: CommunityAction, key: string) {
  if (
    !["request", "follow", "unfollow", "approve", "reject"].includes(action) ||
    typeof key !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(key)
  )
    return { error: "Invalid measurement." };
  const result = await community(action, key);
  if ("error" in result) return result;
  revalidatePath("/account");
  return { userId: result.userId, following: result.account.following.map((item) => item.key) };
}

/** The session decides whose follows these are. A different `shownTo` is refused. */
export async function accountFollows(shownTo: string) {
  const result = await community("list");
  if ("error" in result) return result;
  if (result.userId !== shownTo) return { error: "Your account changed. Refresh the page." };
  return { following: result.account.following.map((item) => item.key) };
}

/** The session decides whose account is deleted. A different `shownTo` refuses it. */
export async function deleteMyAccount(shownTo: string) {
  const result = await deleteAccount(shownTo);
  // Data may be gone even though the account remains, so the page must not keep showing it.
  if ("error" in result) revalidatePath("/account");
  return result;
}
