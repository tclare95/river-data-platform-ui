import { useCallback, useEffect, useState } from "react";
import { accountViews } from "@/app/account/view-actions";
import type { AccountViews, ViewRequest, ViewsResult } from "@/lib/account-views";

/** Loads one account's views while `open`. Key the component by `userId`, so no state passes between accounts. */
export function useAccountViews(userId: string, open: boolean) {
  const [saved, setSaved] = useState<AccountViews>();
  /** An older service has no account views. */
  const [unsupported, setUnsupported] = useState(false);
  const [loadError, setLoadError] = useState("");

  const send = useCallback(
    async (request: ViewRequest): Promise<ViewsResult> => {
      try {
        return await accountViews(userId, request);
      } catch {
        return { error: "Your account’s views are unavailable." };
      }
    },
    [userId],
  );
  // A slow load must not undo a change that finished after it started.
  const show = useCallback(
    (next: AccountViews) =>
      setSaved((current) => (current && current.version > next.version ? current : next)),
    [],
  );
  const load = useCallback(async () => {
    const result = await send({ action: "views", key: "" });
    if ("saved" in result) show(result.saved);
    const older = "code" in result && result.code === "invalid";
    setUnsupported(older);
    setLoadError("saved" in result || older ? "" : result.error);
    return "saved" in result || older;
  }, [send, show]);
  useEffect(() => {
    // State changes only after the answer arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) void load();
  }, [open, load]);

  return { saved, unsupported, loadError, load, send, show };
}
