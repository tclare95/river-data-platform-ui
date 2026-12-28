"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { readExplorerState } from "@/lib/explorer-state";
import { listJoin } from "@/lib/format";
import type { Gauge } from "@/lib/my-rivers";
import { deviceStore, hasValidPeriod, serverSavedSnapshot, viewQuery } from "@/lib/saved";

/** Explorer views saved in this browser. Those that show a listed gauge come first and name it. */
export function SavedViews({ gauges }: { gauges: readonly Gauge[] }) {
  const saved = useSyncExternalStore(
    deviceStore.subscribe,
    deviceStore.getSnapshot,
    serverSavedSnapshot,
  );
  if (saved.status !== "ready" || saved.views.length === 0) return null;
  const views = saved.views
    .map(({ name, query }) => {
      const { ids, map } = readExplorerState(new URLSearchParams(query));
      const shown = gauges.filter(
        ({ measurement }) =>
          ids.includes(measurement.measurementId) || map.station === measurement.stationId,
      );
      return { name, query, shown: [...new Set(shown.map(({ measurement }) => measurement.name))] };
    })
    .sort((a, b) => Number(b.shown.length > 0) - Number(a.shown.length > 0));
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">Saved views on this device</h2>
      <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
        {views.map(({ name, query, shown }) => (
          <li key={name} className="px-4 py-1 wrap-anywhere">
            {hasValidPeriod(query) ? (
              <Link
                className="link inline-flex min-h-10 items-center font-medium"
                href={`/?${viewQuery(query)}`}
                prefetch={false}
              >
                {name}
              </Link>
            ) : (
              <span className="inline-flex min-h-10 items-center">{name} · Period unavailable</span>
            )}
            {shown.length > 0 ? (
              <span className="ml-2 text-sm text-ink-muted">{listJoin(shown)}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
