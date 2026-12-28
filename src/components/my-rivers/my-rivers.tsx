"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/button";
import { Time } from "@/components/latest-reading";
import { StationCard, shownChanges } from "@/components/my-rivers/gauge-row";
import { SavedViews } from "@/components/my-rivers/saved-views";
import { Attribution } from "@/components/provenance";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { compareHref, COMPARE_SLOTS, needsMoreCompareAxes } from "@/lib/compare";
import { cx } from "@/lib/cx";
import { measurementPath } from "@/lib/labels";
import { readMapContext } from "@/lib/map-context";
import {
  arrangeGauges,
  isOrder,
  ORDERS,
  RISE_HOURS,
  stationCards,
  type Gauge,
  type GaugesResponse,
  type Order,
} from "@/lib/my-rivers";
import { epochMs } from "@/lib/rdp/contract";
import { deviceStore, serverSavedSnapshot } from "@/lib/saved";
import { withTimeout } from "@/lib/with-timeout";

const ORDER_KEY = "rdp-ui:my-rivers-order";
/** Returning to the page after this long reads the gauges again. It matches the shared cache. */
const REFRESH_MS = 5 * 60_000;
const REQUEST_MS = 25_000;

type Follow = { key: string; label: string; measurementId: string | null };
/** One followed measurement, or one favourite station with all its measurements. */
type Listed = { id: string | null; label: string; href: string | null };
type Loaded = GaugesResponse & { receivedAt: number };

const orderListeners = new Set<() => void>();
let sessionOrder: Order | undefined;
function readOrder(): Order {
  if (sessionOrder) return sessionOrder;
  try {
    const stored = window.localStorage.getItem(ORDER_KEY);
    return isOrder(stored) ? stored : "river";
  } catch {
    return "river";
  }
}
function saveOrder(order: Order) {
  sessionOrder = order;
  try {
    window.localStorage.setItem(ORDER_KEY, order);
  } catch {
    // Storage is blocked or full, so the choice lasts until the page closes.
  }
  orderListeners.forEach((listener) => listener());
}
const subscribeOrder = (listener: () => void) => {
  orderListeners.add(listener);
  return () => void orderListeners.delete(listener);
};

/** `follows` is null when signed out: the browser then lists this device's favourites. Neither is copied. */
export function MyRivers({ follows }: { follows: readonly Follow[] | null }) {
  const saved = useSyncExternalStore(
    deviceStore.subscribe,
    deviceStore.getSnapshot,
    serverSavedSnapshot,
  );
  const listed = useMemo((): Listed[] | null => {
    if (follows)
      return follows.map(({ label, measurementId }) => ({
        id: measurementId,
        label,
        href: measurementId && measurementPath(measurementId),
      }));
    if (saved.status !== "ready") return null;
    return saved.favourites.map(({ name, query }) => ({
      id: readMapContext(new URLSearchParams(query)).station ?? null,
      label: name,
      href: `/?${query}`,
    }));
  }, [follows, saved]);

  if (!listed) {
    if (saved.status === "loading")
      return <LoadingState label="Loading your gauges" className="mt-4" />;
    return (
      <ErrorState
        className="mt-4"
        title={
          saved.status === "unavailable"
            ? "Browser storage is unavailable."
            : "Favourites on this device couldn’t be read."
        }
      />
    );
  }
  if (listed.length === 0)
    return (
      <>
        <EmptyState
          className="mt-4"
          title={follows ? "No followed gauges yet" : "No favourites on this device yet"}
          action={
            <Link className="link" href="/">
              Find a gauge
            </Link>
          }
        >
          {follows ? "Choose Follow on a gauge." : "Choose Add to My Rivers on a gauge."}
        </EmptyState>
        <SavedViews gauges={[]} />
      </>
    );
  return <Dashboard listed={listed} device={!follows} />;
}

function useGauges(listed: readonly Listed[], device: boolean) {
  // Sorted, so that reordering the list elsewhere doesn't read it again.
  const keys = listed.flatMap(({ id }) => (id ? [id] : [])).sort();
  const query =
    keys.length > 0 ? new URLSearchParams([[device ? "stations" : "ids", keys.join()]]) + "" : "";
  const [loaded, setLoaded] = useState<Loaded>();
  // The request that finished last, and whether it failed.
  const [done, setDone] = useState<{ request: string; failed: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [clock, setClock] = useState(0);
  const request = `${attempt}:${query}`;
  const loading = query !== "" && done?.request !== request;

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    void withTimeout(controller.signal, REQUEST_MS, async (signal) => {
      const response = await fetch(`/api/measurements/summaries?${query}`, { signal });
      if (!response.ok) throw new Error("Readings unavailable");
      return (await response.json()) as GaugesResponse;
    }).then(
      (data) => {
        if (controller.signal.aborted) return;
        const receivedAt = Date.now();
        setClock(receivedAt);
        setLoaded({ ...data, receivedAt });
        setDone({ request, failed: false });
      },
      () => {
        if (!controller.signal.aborted) setDone({ request, failed: true });
      },
    );
    return () => controller.abort();
  }, [query, request]);

  const receivedAt = loaded?.receivedAt;
  useEffect(() => {
    if (receivedAt === undefined) return;
    const tick = () => setClock(Date.now());
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      tick();
      if (Date.now() - receivedAt >= REFRESH_MS) setAttempt((count) => count + 1);
    };
    const timer = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [receivedAt]);

  return {
    loaded,
    loading,
    failed: !loading && query !== "" && done?.failed === true,
    // The server's clock plus the time since it answered, so a wrong device clock can't change freshness.
    now: loaded ? Date.parse(loaded.servedAt) + Math.max(0, clock - loaded.receivedAt) : 0,
    refresh: () => setAttempt((count) => count + 1),
  };
}

function Dashboard({ listed, device }: { listed: readonly Listed[]; device: boolean }) {
  const { loaded, loading, failed, now, refresh } = useGauges(listed, device);
  const order = useSyncExternalStore(subscribeOrder, readOrder, (): Order => "river");

  const key = ({ measurement }: Gauge) =>
    device ? measurement.stationId : measurement.measurementId;
  const wanted = new Set(listed.map(({ id }) => id));
  // A gauge removed in another tab leaves at once. One just added waits for its reading.
  const gauges = (loaded?.gauges ?? []).filter((gauge) => wanted.has(key(gauge)));
  const answered = new Set([...gauges.map(key), ...(loaded?.missing ?? [])]);
  const waiting = listed.filter(({ id }) => id !== null && !answered.has(id));
  const gone = listed.filter(({ id }) => id === null || loaded?.missing.includes(id));

  const groups = arrangeGauges(gauges, order, (gauge) =>
    gauge.reading?.kind === "period_total"
      ? (gauge.reading.day?.totalMm ?? null)
      : (shownChanges(gauge, now)?.find(({ hours }) => hours === RISE_HOURS)?.change ?? null),
  );
  // Shared readings can be minutes older than this request, so "Checked" is when RDP last answered for the oldest.
  const checkedAt = gauges
    .flatMap(({ reading }) => (reading ? [reading.readAt] : []))
    .reduce<string | null>((a, b) => (a && epochMs(a) <= epochMs(b) ? a : b), null);
  const unread = gauges.filter(({ reading }) => !reading || reading.status === "unavailable");

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          Order by
          <select
            value={order}
            onChange={(event) => saveOrder(event.target.value as Order)}
            className="h-10 rounded-md border border-line-input bg-surface px-2 text-base sm:text-sm"
          >
            {Object.entries(ORDERS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {/* aria-disabled keeps keyboard focus here while the readings load. */}
        <Button aria-disabled={loading} onClick={() => !loading && refresh()}>
          Refresh
        </Button>
        <p role="status" className="text-ink-muted">
          {loading ? (
            "Loading readings"
          ) : checkedAt && !failed ? (
            <>
              Checked <Time value={checkedAt} />
            </>
          ) : null}
        </p>
        {device ? (
          <p className="text-ink-muted">Favourites on this device</p>
        ) : (
          <Link className="link inline-flex min-h-10 items-center" href="/account">
            Edit follows
          </Link>
        )}
      </div>

      {failed ? (
        <ErrorState
          className="mt-4"
          title={loaded ? "Couldn’t refresh. These are earlier readings." : "Readings unavailable"}
        >
          Choose Refresh to try again.
        </ErrorState>
      ) : unread.length > 0 && !loading ? (
        <ErrorState
          className="mt-4"
          title={`${unread.length} of ${gauges.length} readings unavailable`}
        >
          Choose Refresh to try again.
        </ErrorState>
      ) : null}

      {/* On a wide screen, rivers with one card sit side by side. A longer river takes the full width. */}
      <div className="grid gap-x-6 lg:grid-cols-2">
        {groups.map(({ title, gauges }) => {
          const cards = stationCards(gauges);
          const measurements = gauges.map(({ measurement }) => measurement);
          const comparable =
            order === "river" &&
            measurements.length > 1 &&
            measurements.length <= COMPARE_SLOTS.length &&
            !needsMoreCompareAxes(measurements);
          return (
            <section
              key={title ?? ""}
              aria-label={title ?? "Gauges"}
              className={cx("mt-6 min-w-0", cards.length > 1 && "lg:col-span-2")}
            >
              {title ? (
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
                  <h2 className="text-lg font-semibold">{title}</h2>
                  {comparable ? (
                    <Link
                      className="link text-sm"
                      href={compareHref(measurements.map(({ measurementId }) => measurementId))}
                      prefetch={false}
                      aria-label={`Compare all, ${title}`}
                    >
                      Compare all
                    </Link>
                  ) : null}
                </div>
              ) : (
                <h2 className="sr-only">Gauges</h2>
              )}
              <ul
                className={cx(
                  "grid gap-px overflow-hidden rounded-lg border border-line bg-line *:bg-surface",
                  // An odd last card fills its row.
                  cards.length > 1 && "lg:grid-cols-2 lg:[&>:last-child:nth-child(odd)]:col-span-2",
                )}
              >
                {cards.map((card) => (
                  <StationCard
                    key={card[0].measurement.measurementId}
                    gauges={card}
                    now={now}
                    showRiver={order !== "river"}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {waiting.length > 0 ? (
        <Names items={waiting} title={gauges.length > 0 ? "More gauges" : null} />
      ) : null}
      {gone.length > 0 ? (
        <Names
          items={gone}
          title="Unavailable"
          note={(id) =>
            id === null && device ? "Open the map for its status" : "No longer published"
          }
        />
      ) : null}
      <SavedViews gauges={gauges} />
      <Attribution measurements={gauges.map(({ measurement }) => measurement)} />
    </>
  );
}

/** Gauges without a reading to show keep their name and link. */
function Names({
  items,
  title,
  note,
}: {
  items: readonly Listed[];
  title: string | null;
  note?: (id: string | null) => string;
}) {
  return (
    <section aria-label={title ?? "Gauges"} className="mt-6">
      {title ? <h2 className="mb-2 text-lg font-semibold">{title}</h2> : null}
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {items.map(({ id, label, href }, index) => (
          <li key={id ?? `${label}-${index}`} className="px-4 py-3 wrap-anywhere">
            {href ? (
              <Link className="link font-semibold" href={href} prefetch={false}>
                {label}
              </Link>
            ) : (
              <span className="font-semibold">{label}</span>
            )}
            {note ? <p className="text-sm text-ink-muted">{note(id)}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
