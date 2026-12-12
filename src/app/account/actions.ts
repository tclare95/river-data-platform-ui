"use server";

import { revalidatePath } from "next/cache";
import { community, type CommunityAction } from "@/lib/community";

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
  return { saved: true };
}
