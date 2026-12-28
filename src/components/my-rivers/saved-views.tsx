"use client";

import Link from "next/link";
import { useRef, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Button } from "@/components/button";
import { ForAccount } from "@/components/community";
import { useAccountViews } from "@/components/use-account-views";
import { readExplorerState } from "@/lib/explorer-state";
import { listJoin } from "@/lib/format";
import type { Gauge } from "@/lib/my-rivers";
import {
  deviceStore,
  hasValidPeriod,
  serverSavedSnapshot,
  viewQuery,
  type SavedItem,
} from "@/lib/saved";

/** Explorer views in the signed-in account, then those in this browser. Each list is read from its own store. */
export function SavedViews({ gauges }: { gauges: readonly Gauge[] }) {
  const device = useSyncExternalStore(
    deviceStore.subscribe,
    deviceStore.getSnapshot,
    serverSavedSnapshot,
  );
  return (
    <>
      <ForAccount fallback={null}>
        {/* Keyed, so nothing from one account is left on screen for the next. */}
        {(userId) => <AccountViewList key={userId} userId={userId} gauges={gauges} />}
      </ForAccount>
      {device.status === "ready" && device.views.length > 0 ? (
        <Section title="Saved views on this device">
          <ViewLinks views={device.views} gauges={gauges} />
        </Section>
      ) : null}
    </>
  );
}

function AccountViewList({ userId, gauges }: { userId: string; gauges: readonly Gauge[] }) {
  const { saved, unsupported, loadError, load } = useAccountViews(userId, true);
  const heading = useRef<HTMLHeadingElement>(null);
  if (unsupported || (saved && !saved.views.length && !loadError)) return null;
  return (
    <Section title="Account views" heading={heading}>
      {loadError ? (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <p>{loadError}</p>
          <Button
            onClick={async () => {
              // Retry goes away once the views load.
              if (await load()) heading.current?.focus();
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {saved ? (
        <ViewLinks views={saved.views} gauges={gauges} />
      ) : loadError ? null : (
        <p className="mt-2 text-sm">Loading account views…</p>
      )}
    </Section>
  );
}

function Section({
  title,
  heading,
  children,
}: {
  title: string;
  heading?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mt-8">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Views that show a listed gauge come first and name it. */
function ViewLinks({ views, gauges }: { views: readonly SavedItem[]; gauges: readonly Gauge[] }) {
  const items = views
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
    <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
      {items.map(({ name, query, shown }) => (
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
  );
}
