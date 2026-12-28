import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { useServerNow } from "./server-clock";
import { EmptyState, ErrorState, LoadingState } from "./states";
import { knownGaps } from "./history/history-controls";
import { formatTime } from "@/lib/format";
import { shownFreshness } from "@/lib/freshness";
import { measurementPath } from "@/lib/labels";
import { epochMs } from "@/lib/rdp/contract";
import type { OverviewItem } from "@/lib/overview";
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
type Rainfall = NonNullable<Result["rainfall"]>;
const PERIOD_SECONDS = 900;
/** For the label only. RDP gives no modelled area rainfall while it calls any gauge used stale. */
function gaugeFreshness(
  { freshness, latestLabel, windows }: Rainfall["gauges"][number],
  latest: OverviewItem["latest"] | undefined,
  now: number | null,
) {
  const starts = windows.every(({ convention }) => convention === "period_start");
  const time =
    latestLabel && starts
      ? new Date(epochMs(latestLabel) + PERIOD_SECONDS * 1000).toISOString()
      : latestLabel;
  // The trace doesn't say whether the newest interval passed its checks. The gauge's own latest reading does.
  const failed =
    latest &&
    latest !== "loading" &&
    latest.kind === "period_total" &&
    latest.label !== null &&
    latestLabel !== null &&
    epochMs(latest.label) === epochMs(latestLabel) &&
    (latest.eligible === false || latest.totalMm === null);
  return shownFreshness({ freshness, time, usable: !failed }, PERIOD_SECONDS, now);
}
type SummaryWindow = NonNullable<Rainfall["gaugeSummary"]>["windows"][number];

const reason = {
  sparse: "Sparse or uneven spatial coverage",
  incomplete_trace: "Incomplete upstream trace",
  stale_or_missing: "Needs a reading from every gauge in the last 30 minutes",
  incomplete: "Missing or excluded intervals",
  timing_uncertain: "Gauge periods cannot be aligned",
  estimated: "Estimated",
};
const PERIODS = [6, 12, 24, 48, 72, 168];
const HOUR_MS = 3_600_000;
const duration = (hours: number) => (hours === 168 ? "7 days" : `${hours} hours`);
const depth = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const mm = (value: number) => `${depth.format(value)} mm`;
// Rounding down keeps an incomplete share below 100%.
const percent = (share: number) => `${Math.floor(share * 100 + 1e-9)}%`;

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="font-semibold wrap-anywhere tabular-nums">{children}</dd>
    </div>
  );
}

function GaugeSummary({
  summary,
  window,
  name,
}: {
  summary: NonNullable<Rainfall["gaugeSummary"]>;
  window: SummaryWindow;
  name: (id: string) => string;
}) {
  const { eligibleGauges, unavailableGauges } = summary;
  const { reportingGauges, medianMm, minMm, maxMm, wettestMeasurementIds: wettest } = window;
  const others = [
    [window.partialGauges, "partial"],
    [window.silentGauges, "with no usable readings"],
    [unavailableGauges, "unavailable"],
  ].flatMap(([count, label]) => (count ? [`${count} ${label}`] : []));
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        <Figure label="Gauges reported">
          {reportingGauges} of {eligibleGauges}
        </Figure>
        {medianMm !== null ? <Figure label="Gauge median">{mm(medianMm)}</Figure> : null}
        {minMm !== null && maxMm !== null ? (
          reportingGauges === 1 ? (
            <Figure label="Gauge total">{mm(maxMm)}</Figure>
          ) : (
            <Figure label="Range">
              {minMm === maxMm ? mm(maxMm) : `${depth.format(minMm)} to ${mm(maxMm)}`}
            </Figure>
          )
        ) : null}
        {wettest.length > 0 ? (
          <Figure label="Wettest gauge">
            {wettest.length > 2 ? `${wettest.length} gauges tied` : wettest.map(name).join(" and ")}
          </Figure>
        ) : null}
      </dl>
      {eligibleGauges > 0 ? (
        <p className="text-ink-muted">
          {others.length ? `${others.join(" · ")}. ` : ""}
          {window.completeness !== null
            ? `${percent(window.completeness)} of expected readings usable. `
            : ""}
          {reportingGauges > 0 && window.fractionWithin10Km !== null
            ? `${percent(window.fractionWithin10Km)} of the catchment is within 10 km of a reporting gauge.`
            : ""}
        </p>
      ) : null}
    </>
  );
}

export function CatchmentRain({
  result,
  level,
  latestById,
}: {
  result: Result;
  level?: PublicMeasurement;
  latestById: ReadonlyMap<string, OverviewItem["latest"]>;
}) {
  const now = useServerNow();
  const periodId = useId();
  const [hours, setHours] = useState(24);
  const rain = result.rainfall;
  if (!rain) return <EmptyState title="Rainfall analysis unavailable" />;
  const { area, inventory, end, gaugeSummary: summary } = rain;
  const measurements = result.data.flatMap((s) => s.measurements);
  const name = (id: string) => measurements.find((m) => m.measurementId === id)?.name ?? id;
  const summaryWindow = summary?.windows.find((w) => w.hours === hours);
  // Earlier read services state only the shared end.
  const from =
    summaryWindow?.from ?? (end && new Date(Date.parse(end) - hours * HOUR_MS).toISOString());
  const to = summaryWindow?.to ?? end;
  const gauges = rain.gauges
    .flatMap((gauge) => {
      const window = gauge.windows.find((w) => w.hours === hours);
      return window ? [{ ...gauge, window }] : [];
    })
    .sort(
      (a, b) =>
        (b.window.totalMm ?? -1) - (a.window.totalMm ?? -1) ||
        b.window.eligible - a.window.eligible ||
        name(a.measurementId).localeCompare(name(b.measurementId)),
    );
  const estimate =
    result.networkCoverage.completeness === "complete"
      ? area?.windows.find((w) => w.hours === hours)
      : undefined;
  const verified = gauges.every(
    ({ window }) => window.convention === "period_start" || window.convention === "period_end",
  );
  return (
    <section className="space-y-2 border-t border-line pt-2 text-sm" aria-label="Upstream rainfall">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="font-semibold">Upstream rainfall</h2>
        {end ? (
          <>
            <label htmlFor={periodId} className="sr-only">
              Rainfall period
            </label>
            <select
              id={periodId}
              className="min-h-10 rounded-md border border-line-input bg-surface px-2"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              {PERIODS.map((value) => (
                <option key={value} value={value}>
                  {duration(value)}
                </option>
              ))}
            </select>
          </>
        ) : null}
      </div>
      <div className="space-y-2" aria-live="polite">
        {from && to ? (
          <p>
            {formatTime(from)} to {formatTime(to)}
          </p>
        ) : null}
        {rain.status === "too_many" ? (
          <EmptyState title="More than 50 gauges. Analysis unavailable." />
        ) : !rain.gauges.length && !rain.unavailable.length ? (
          <EmptyState title="No published rain gauges in this catchment" />
        ) : summary && summaryWindow ? (
          <GaugeSummary summary={summary} window={summaryWindow} name={name} />
        ) : null}
      </div>
      {gauges.length > 0 || rain.unavailable.length > 0 ? (
        <table className="w-full text-left tabular-nums">
          <caption className="sr-only">Gauge totals, {duration(hours)}</caption>
          <thead>
            <tr>
              <th>Gauge</th>
              <th>Total</th>
              <th>Readings</th>
            </tr>
          </thead>
          <tbody>
            {gauges.map((gauge) => {
              const { measurementId, latestLabel, window } = gauge;
              const freshness = gaugeFreshness(gauge, latestById.get(measurementId), now);
              const weight = area?.weights.find((w) => w.key === measurementId);
              return (
                <tr key={measurementId} className="border-t border-line align-top">
                  <th scope="row" className="py-1 pr-2 font-normal">
                    <Link className="link" href={measurementPath(measurementId)} prefetch={false}>
                      {name(measurementId)}
                    </Link>
                    {freshness !== "fresh" || gauge.freshness !== "fresh" ? (
                      <p className="text-ink-muted">
                        {latestLabel
                          ? `${freshness === "stale" ? "Stale · last" : "Last"} ${formatTime(latestLabel)}`
                          : "No recent readings"}
                      </p>
                    ) : null}
                    {weight ? (
                      <p className="text-ink-muted">
                        Modelled area share {(100 * weight.weight).toFixed(1)}%
                      </p>
                    ) : null}
                  </th>
                  <td className="py-1 pr-2">
                    {window.totalMm !== null ? (
                      <span className="whitespace-nowrap">{mm(window.totalMm)}</span>
                    ) : window.eligible > 0 ? (
                      "Partial"
                    ) : (
                      "No usable readings"
                    )}
                  </td>
                  <td className="py-1">
                    {window.eligible}/{window.expected}
                    {window.absent ? ` · ${window.absent} missing` : ""}
                    {window.ineligible ? ` · ${window.ineligible} excluded` : ""}
                  </td>
                </tr>
              );
            })}
            {rain.unavailable.map((id) => (
              <tr key={id} className="border-t border-line align-top">
                <th scope="row" className="py-1 pr-2 font-normal">
                  <Link className="link" href={measurementPath(id)} prefetch={false}>
                    {name(id)}
                  </Link>
                </th>
                <td colSpan={2} className="py-1 text-danger">
                  Readings unavailable
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {gauges.length > 0 && !verified ? (
        <p className="text-ink-muted">
          Interval timing unverified. Totals follow provider timestamps.
        </p>
      ) : null}
      {level && end ? (
        <RiverHistory key={level.measurementId + end} level={level} end={end} />
      ) : null}
      {rain.status === "available" ? (
        <div>
          <h3 className="font-semibold">Catchment average · estimate</h3>
          <p>
            {!estimate
              ? "Insufficient coverage for an area estimate"
              : estimate.estimateMm !== null
                ? estimate.estimateMm < 1
                  ? "Less than 1 mm"
                  : `About ${Math.round(estimate.estimateMm)} mm`
                : `Unavailable · ${reason[estimate.status]}`}
          </p>
          <Link className="link" href="/about#rainfall">
            How rainfall is calculated
          </Link>
        </div>
      ) : null}
      {rain.uncertain > 0 ? (
        <p className="text-ink-muted">Excluded near the boundary · {rain.uncertain}</p>
      ) : null}
      {rain.unlocated > 0 ? (
        <p className="text-ink-muted">
          Gauges without a verified position, all areas · {rain.unlocated}
        </p>
      ) : null}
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
                  {s.name} ·{" "}
                  {inventory.sources.find(({ provider }) => provider === s.provider)?.label}
                </li>
              ))}
            </ul>
            {inventory.sources.map((s) => (
              <p key={s.provider}>
                {s.label} · {s.status}
                {s.status === "fresh" || s.status === "stale" ? `. ${s.attribution}` : null}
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
    </section>
  );
}
