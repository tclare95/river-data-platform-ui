"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { noteServerTime, serverNow } from "@/lib/server-clock";

const Now = createContext<number | null>(null);

/** The server's time, to the minute while the page stays open. Null where no server time is known. */
export const useServerNow = () => useContext(Now);

export function ServerClock({ servedAt, children }: { servedAt: number; children: ReactNode }) {
  // The router can restore a page from earlier in this visit, whose own time is then too old.
  const [now, setNow] = useState(() => Math.max(servedAt, serverNow() ?? servedAt));
  useEffect(() => {
    noteServerTime(servedAt);
    const tick = () => setNow(serverNow() ?? servedAt);
    const timer = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [servedAt]);
  return <Now value={now}>{children}</Now>;
}
