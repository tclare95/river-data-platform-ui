import { useSyncExternalStore, type ReactNode } from "react";

const subscribe = () => () => undefined;

/** A chart's fixed space. Recharts can't draw until it has measured this in the browser, so say so until then. */
export function ChartFrame({ label, children }: { label: string; children: ReactNode }) {
  const inBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <div role="img" aria-label={label} className="h-64 w-full sm:h-80">
      {inBrowser ? (
        children
      ) : (
        <p className="text-sm text-ink-muted [@media(scripting:none)]:hidden">Loading chart…</p>
      )}
    </div>
  );
}
