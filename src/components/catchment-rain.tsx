import { lazy, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { EmptyState, ErrorState, LoadingState } from "./states";
import { knownGaps } from "./history/history-controls";
import { measurementPath } from "@/lib/labels";
import type { PublicMeasurement, toPublicHistory } from "@/lib/rdp/public";
import type { PublicUpstreamMeasurements } from "@/lib/rdp/upstream-measurements";

const Chart = lazy(async () => ({
  default: (await import("./history/history-chart")).HistoryChart,
}));
type History = Extract<ReturnType<typeof toPublicHistory>, { kind: "instantaneous" }>;
function RiverHistory({ level, end }: { level: PublicMeasurement; end: string }) {
  const [history, setHistory] = useState<History | null>();
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({
      from: new Date(Date.parse(end) - 7 * 86400000).toISOString(),
      to: new Date(end).toISOString(),
    });
    void fetch(`/api/measurements/${encodeURIComponent(level.measurementId)}/history?${query}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const { data } = await response.json();
        if (
          data.measurement.measurementId !== level.measurementId ||
          data.history.kind !== "instantaneous" ||
          data.history.nextCursor
        )
          throw new Error();
        if (!controller.signal.aborted) setHistory(data.history);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistory(null);
      });
    return () => controller.abort();
  }, [level.measurementId, end]);
  const loading = <LoadingState label="Loading observed levels" lines={2} />;
  return (
    <div className="min-w-0">
      <h3 className="font-semibold">Observed river level · 7 days</h3>
      <Link className="link" href={measurementPath(level.measurementId)}>
        {level.name} · {level.unit} {level.datum}
      </Link>
      {history === undefined ? (
        loading
      ) : !history ? (
        <ErrorState title="Level history unavailable" />
      ) : !history.observations.length ? (
        <EmptyState title="No level readings in this period" />
      ) : (
        <Suspense fallback={loading}>
          <Chart
            readings={history.observations}
            from={history.from}
            to={history.to}
            knownGaps={knownGaps(history.coverage)}
            expectedIntervalSeconds={level.expectedIntervalSeconds}
            parameterLabel="River level"
            unit={level.unit}
          />
        </Suspense>
      )}
    </div>
  );
}

type Result = Extract<PublicUpstreamMeasurements, { status: "available" }>;
const reason = {
  sparse: "Sparse or uneven spatial coverage",
  incomplete_trace: "Incomplete upstream trace",
  stale_or_missing: "Stale or missing readings",
  incomplete: "Missing or excluded intervals",
  timing_uncertain: "Gauge periods cannot be aligned",
  estimated: "Estimated",
};
const duration = (hours: number) => (hours === 168 ? "7 days" : hours + " h");

export function CatchmentRain({ result, level }: { result: Result; level?: PublicMeasurement }) {
  const rain = result.rainfall;
  if (!rain) return <EmptyState title="Rainfall analysis unavailable" />;
  const { area, inventory, end } = rain;
  const measurements = result.data.flatMap((s) => s.measurements);
  return (
    <section
      className="space-y-3 border-t border-line pt-3 text-sm"
      aria-label="Catchment rainfall"
    >
      <h2 className="font-semibold">Catchment rainfall</h2>
      {end ? (
        <p>15-minute readings by timestamp, up to but excluding {new Date(end).toUTCString()}.</p>
      ) : null}
      <h3 className="font-semibold">Gauge observations</h3>
      {rain.status === "too_many" ? (
        <EmptyState title="More than 50 gauges. Analysis unavailable." />
      ) : !rain.gauges.length && !rain.unavailable.length ? (
        <EmptyState title="No published gauge observations available inside this catchment" />
      ) : null}
      {rain.unavailable.map((key) => (
        <ErrorState
          key={key}
          title={`Rainfall readings unavailable for ${measurements.find((m) => m.measurementId === key)?.name}`}
        />
      ))}
      {rain.gauges.map((g) => {
        const m = measurements.find((m) => m.measurementId === g.measurementId)!;
        const weight = area?.weights.find((w) => w.key === g.measurementId);
        return (
          <div key={g.measurementId}>
            <Link className="link" href={measurementPath(g.measurementId)}>
              {m.name}
            </Link>{" "}
            · {g.freshness === "unknown" ? "No recent readings" : g.freshness}
            {g.latestLabel ? (
              <p>Latest timestamp · {new Date(g.latestLabel).toUTCString()}</p>
            ) : null}
            <table className="w-full text-left tabular-nums">
              <caption className="sr-only">{m.name} observed rainfall</caption>
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Depth</th>
                  <th>Usable intervals</th>
                </tr>
              </thead>
              <tbody>
                {g.windows.map((w) => (
                  <tr key={w.hours}>
                    <th scope="row">{duration(w.hours)}</th>
                    <td>{w.totalMm === null ? "Incomplete" : w.totalMm + " mm"}</td>
                    <td>
                      {w.eligible}/{w.expected}
                      {w.absent ? " · " + w.absent + " missing" : ""}
                      {w.ineligible ? " · " + w.ineligible + " excluded" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-ink-muted">
              {g.windows.every((w) => w.convention === "period_start")
                ? "Timestamps mark interval starts."
                : g.windows.every((w) => w.convention === "period_end")
                  ? "Timestamps mark interval ends."
                  : "Interval timing unverified or mixed. Totals follow provider timestamps."}{" "}
              {weight ? "Modelled area share " + (100 * weight.weight).toFixed(1) + "%." : ""}
            </p>
          </div>
        );
      })}
      <p>
        Excluded near the boundary &middot; {rain.uncertain}. Published rain series without verified
        positions across the catalogue &middot; {rain.unlocated}.
      </p>
      <h3 className="font-semibold">Catchment average · estimate</h3>
      {!area || result.networkCoverage.completeness !== "complete" ? (
        <EmptyState title="Insufficient coverage for an area estimate" />
      ) : (
        <>
          <p>
            {Math.round(area.within10 * 100)}% of the modelled area lies within 10 km of a gauge.
            Nearest-gauge weighting (Thiessen, {area.cellSizeM} m grid) can miss local storms and
            elevation effects.
          </p>
          {area.windows.every(
            (w) => w.status === area.windows[0].status && w.estimateMm === null,
          ) ? (
            <EmptyState title={reason[area.windows[0].status]} />
          ) : (
            area.windows.map((w) => (
              <p key={w.hours}>
                {duration(w.hours)} ·{" "}
                {w.estimateMm === null
                  ? reason[w.status]
                  : w.estimateMm < 1
                    ? "Less than 1 mm"
                    : "About " + Math.round(w.estimateMm) + " mm"}
              </p>
            ))
          )}
        </>
      )}
      <details>
        <summary className="cursor-pointer">
          Discoverable gauges ·{" "}
          {inventory ? inventory.sites.length + " listed" : "inventory unavailable"}
        </summary>
        {inventory ? (
          <>
            <p>
              These sites have no published rainfall here and carry no weight. {inventory.uncertain}{" "}
              inventory sites near the boundary excluded.
            </p>
            {!inventory.complete ? (
              <p>
                Inventory coverage is partial. Only sources approved for public display are listed.
              </p>
            ) : null}
            <ul>
              {inventory.sites.map((s, i) => (
                <li key={i}>
                  {s.name} · {s.provider}
                </li>
              ))}
            </ul>
            {inventory.sources.map((s) => (
              <p key={s.provider}>
                {s.provider} · {s.status}. {s.attribution}
              </p>
            ))}
          </>
        ) : null}
      </details>
      {rain.gauges.length > 0 ? (
        <p className="text-ink-muted">
          {[
            ...new Set(
              measurements
                .filter((m) => m.parameter === "rainfall")
                .map((m) => m.source.attribution),
            ),
          ].join(" ")}
        </p>
      ) : null}
      {level && end ? (
        <RiverHistory key={level.measurementId + end} level={level} end={end} />
      ) : null}
    </section>
  );
}
