import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { ageInDays, formatClock, formatNumber } from "@/lib/format";
import { shownFreshness } from "@/lib/freshness";
import {
  isRecentReading,
  supportsObservationSummary,
  type ObservationSummary,
} from "@/lib/history/observation-summary";
import { epochMs } from "@/lib/rdp/contract";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";
import { noteResponseTime, serverNow } from "@/lib/server-clock";
import type { StationFilters } from "@/lib/station-markers";
import { withTimeout } from "@/lib/with-timeout";

const MIN_ZOOM = 11;
const MAX_LABELS = 4;
const SETTLE_MS = 400;
const SUMMARY_TIMEOUT_MS = 30_000;
const CACHE_MS = 60_000;
const RETRY_MS = 15_000;
const MAX_CACHE_ENTRIES = 128;

type SummaryResponse = { latest: PublicLatest | null; summary: ObservationSummary };
type CacheEntry = { data: SummaryResponse | null; expiresAt: number };
type Gauge = {
  measurement: PublicMeasurement;
  position: { latitude: number; longitude: number };
  selected: boolean;
};

export function conditionsMeasurement(
  measurements: readonly PublicMeasurement[],
  type: StationFilters["type"],
) {
  const supported = measurements.filter(supportsObservationSummary);
  if (type === "flow" || type === "level") {
    return supported.find(({ parameter }) => parameter === type);
  }
  return supported.find(({ parameter }) => parameter === "level") ?? supported[0];
}

function conditionsLabel(measurement: PublicMeasurement, data: SummaryResponse | null) {
  const latest = data?.latest;
  if (latest?.status === "no_observations") return "No latest reading";
  if (
    latest?.kind !== "instantaneous" ||
    latest.status !== "available" ||
    latest.value === null ||
    latest.observedAt === null
  )
    return "Reading unavailable";
  const value = formatNumber(latest.value, measurement.unit);
  const interval = measurement.expectedIntervalSeconds * 1000;
  const now = serverNow();
  const freshness = shownFreshness(
    { freshness: latest.freshness, time: latest.observedAt, usable: true },
    measurement.expectedIntervalSeconds,
    now,
  );
  if (freshness === "stale")
    return `${value} · ${ageInDays(latest.observedAt, now ?? undefined) ?? "Stale"}`;
  if (freshness === "unknown") return `${value} · Freshness unknown`;
  // A trend carries no time. Where the reading is too old for one, or may be, say when it was read instead.
  if (now === null || now - epochMs(latest.observedAt) > 2 * interval) {
    return `${value} · ${formatClock(latest.observedAt)}`;
  }
  const summary = data?.summary;
  const trend =
    summary?.status === "available" && isRecentReading(latest, interval, now)
      ? summary.recent?.trend
      : undefined;
  const indicators = { Rising: "↑ Rising", Falling: "↓ Falling", "Broadly stable": "→ Stable" };
  return `${value} · ${trend ? indicators[trend] : "Trend unavailable"}`;
}

function nearbyGauges(map: MapLibreMap, gauges: readonly Gauge[]) {
  const bounds = map.getBounds();
  const centre = map.getCenter().wrap();
  const centrePixel = map.project([centre.lng, centre.lat]);
  // Clustered stations have no individual marker to annotate.
  const markerIds = new Set(
    Array.from(
      map.getContainer().querySelectorAll<HTMLElement>("[data-condition-id]"),
      ({ dataset }) => dataset.conditionId,
    ),
  );
  const visible = gauges.flatMap((gauge) => {
    const { longitude, latitude } = gauge.position;
    if (
      !markerIds.has(gauge.measurement.measurementId) ||
      longitude < bounds.getWest() ||
      longitude > bounds.getEast() ||
      latitude < bounds.getSouth() ||
      latitude > bounds.getNorth()
    )
      return [];
    const pixel = map.project([longitude, latitude]);
    return [
      { ...gauge, pixel, distance: Math.hypot(pixel.x - centrePixel.x, pixel.y - centrePixel.y) },
    ];
  });
  visible.sort((a, b) => Number(b.selected) - Number(a.selected) || a.distance - b.distance);
  const picked: typeof visible = [];
  for (const gauge of visible) {
    if (
      picked.some(
        ({ measurement, pixel }) =>
          measurement.measurementId === gauge.measurement.measurementId ||
          (Math.abs(pixel.x - gauge.pixel.x) < 170 && Math.abs(pixel.y - gauge.pixel.y) < 36),
      )
    )
      continue;
    picked.push(gauge);
    if (picked.length === MAX_LABELS) break;
  }
  return picked;
}

export function useConditionsMap(
  map: MapLibreMap | undefined,
  enabled: boolean,
  gauges: readonly Gauge[],
  gaugesSettled: boolean,
) {
  const cache = useRef(new Map<string, CacheEntry>());
  const waitingSince = useRef<number>(undefined);
  // Inventory refreshes can recreate an otherwise identical set of candidates. Wait for the area
  // inventory, because a changed set cancels reads that have already reached the server.
  const gaugeKey = useMemo(
    () =>
      enabled && gaugesSettled && gauges.length
        ? JSON.stringify(
            gauges.map(({ measurement, position, selected }) => [
              measurement.measurementId,
              position.longitude,
              position.latitude,
              selected,
            ]),
          )
        : "",
    [enabled, gaugesSettled, gauges],
  );
  const readVisibleGauges = useEffectEvent((map: MapLibreMap) => nearbyGauges(map, gauges));
  const [view, setView] = useState<{
    gaugeKey: string;
    zoomedOut: boolean;
    labels: ReadonlyMap<string, string>;
  }>();

  useEffect(() => {
    if (!map || !enabled) {
      waitingSince.current = undefined;
      return;
    }
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const cancel = () => {
      clearTimeout(timer);
      controller?.abort();
    };
    const moving = () => {
      cancel();
      waitingSince.current = undefined;
      setView(undefined);
    };
    const settled = () => {
      cancel();
      if (map.getZoom() < MIN_ZOOM) {
        setView({ gaugeKey, zoomedOut: true, labels: new Map() });
        return;
      }
      const request = new AbortController();
      controller = request;
      const read = async () => {
        const visible = readVisibleGauges(map);
        const labels = new Map<string, string>();
        const publish = () => setView({ gaugeKey, zoomedOut: false, labels: new Map(labels) });
        const load = async ({ measurement }: Gauge) => {
          const id = measurement.measurementId;
          let entry = cache.current.get(id);
          if (!entry || entry.expiresAt <= Date.now()) {
            let data: SummaryResponse | null = null;
            try {
              data = await withTimeout(request.signal, SUMMARY_TIMEOUT_MS, async (signal) => {
                const url = `/api/measurements/${encodeURIComponent(id)}/summary`;
                const response = await fetch(url, { signal });
                noteResponseTime(response);
                return response.ok ? ((await response.json()) as SummaryResponse) : null;
              });
            } catch {
              // The annotation reports unavailable and the next refresh can retry.
            }
            if (request.signal.aborted) return;
            const retry =
              !data?.latest ||
              data.latest.status === "unavailable" ||
              data.summary.status === "history_unavailable";
            entry = { data, expiresAt: Date.now() + (retry ? RETRY_MS : CACHE_MS) };
            cache.current.delete(id);
            cache.current.set(id, entry);
            if (cache.current.size > MAX_CACHE_ENTRIES) {
              const oldest = cache.current.keys().next().value;
              if (oldest !== undefined) cache.current.delete(oldest);
            }
          }
          labels.set(id, conditionsLabel(measurement, entry.data));
          publish();
        };
        for (let index = 0; index < visible.length && !request.signal.aborted; index += 2) {
          await Promise.all(visible.slice(index, index + 2).map(load));
        }
        if (!request.signal.aborted && visible.length) timer = setTimeout(read, CACHE_MS);
      };
      setView({ gaugeKey, zoomedOut: false, labels: new Map() });
      if (!gaugesSettled) {
        waitingSince.current = performance.now();
        return;
      }
      // Time spent waiting for the inventory already counts towards the pause after a move.
      const waited =
        waitingSince.current === undefined ? 0 : performance.now() - waitingSince.current;
      waitingSince.current = undefined;
      if (gaugeKey) timer = setTimeout(read, Math.max(0, SETTLE_MS - waited));
    };

    map.on("movestart", moving);
    map.on("moveend", settled);
    if (map.isMoving()) moving();
    else settled();
    return () => {
      cancel();
      map.off("movestart", moving);
      map.off("moveend", settled);
    };
  }, [map, enabled, gaugeKey, gaugesSettled]);

  return enabled && map && view?.gaugeKey === gaugeKey ? view : undefined;
}
