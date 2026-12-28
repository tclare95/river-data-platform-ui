import Link from "next/link";
import { FRESHNESS_LABEL, NO_DEPTH, Time } from "@/components/latest-reading";
import { Sparkline } from "@/components/my-rivers/sparkline";
import { compareHref, COMPARE_SLOTS, needsMoreCompareAxes } from "@/lib/compare";
import { ageInDays, formatClock, formatNumber, formatPeriod } from "@/lib/format";
import { hasCurrentChanges } from "@/lib/history/observation-summary";
import { measurementPath, parameterLabel, qualityLabel } from "@/lib/labels";
import { mapSelectionParams, type MapContext } from "@/lib/map-context";
import type { Gauge } from "@/lib/my-rivers";
import { epochMs } from "@/lib/rdp/contract";
import { freshnessAt, type InstantReading, type RainReading } from "@/lib/rdp/gauge-reading";
import type { PublicMeasurement } from "@/lib/rdp/public";

/** The gauge page's rule: changes end at the newest reading, and are hidden once it is three hours old. */
export function shownChanges({ reading }: Gauge, now: number) {
  return reading?.kind === "instantaneous" && hasCurrentChanges(reading, now)
    ? reading.changes
    : null;
}

function mapHref(context: MapContext) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(mapSelectionParams(context)))
    if (value !== undefined) params.set(name, value);
  return `/?${params}`;
}

function InstantValues({
  gauge,
  reading,
  now,
}: {
  gauge: Gauge;
  reading: InstantReading;
  now: number;
}) {
  const { measurement } = gauge;
  const changes = shownChanges(gauge, now);
  const old = !hasCurrentChanges(reading, now);
  // As on the gauge page: a change in level is metres, whatever the datum.
  const unit = measurement.parameter === "level" ? "m" : measurement.unit;
  if (reading.value === null || reading.observedAt === null) return null;
  return (
    <>
      <Headline
        value={formatNumber(reading.value, measurement.unit)}
        when={
          <>
            {old ? "Last reading " : null}
            <Time value={reading.observedAt} />
          </>
        }
        gauge={gauge}
        now={now}
      />
      {changes ? (
        <div className="mt-1 flex flex-wrap gap-x-4 text-sm tabular-nums">
          {now - epochMs(reading.observedAt) > 2 * measurement.expectedIntervalSeconds * 1000 ? (
            <p className="text-ink-muted">Change to {formatClock(reading.observedAt)}</p>
          ) : null}
          <dl className="flex flex-wrap gap-x-4">
            {changes.map(({ hours, change }) => (
              <div key={hours} className="flex gap-1.5">
                <dt className="text-ink-muted">{hours} h</dt>
                <dd className={change === null ? "text-ink-muted" : "font-medium"}>
                  {change === null
                    ? "Unavailable"
                    : formatNumber(change, unit, { signDisplay: "exceptZero" })}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : old ? null : (
        <p className="mt-1 text-sm text-ink-muted">Recent change unavailable</p>
      )}
    </>
  );
}

function RainValues({ gauge, reading, now }: { gauge: Gauge; reading: RainReading; now: number }) {
  const { measurement } = gauge;
  const { day, endsAt, totalMm, labelConvention } = reading;
  const period = formatPeriod(measurement.periodSeconds ?? 0);
  return (
    <>
      <Headline
        value={totalMm === null ? null : formatNumber(totalMm, measurement.unit)}
        when={
          endsAt ? (
            <>
              in the {period} {labelConvention === "unverified" ? "labelled" : "to"}{" "}
              <Time value={endsAt} />
            </>
          ) : null
        }
        gauge={gauge}
        now={now}
      />
      <p className="mt-1 text-sm text-ink-muted">
        {day && day.totalMm !== null ? (
          <>
            <span className="font-medium text-ink tabular-nums">
              {formatNumber(day.totalMm, measurement.unit)}
            </span>{" "}
            in the 24 hours to <Time value={day.to} />
          </>
        ) : (
          "24-hour total unavailable"
        )}
      </p>
    </>
  );
}

function Headline({
  value,
  when,
  gauge: { measurement, reading },
  now,
}: {
  value: string | null;
  when: React.ReactNode;
  gauge: Gauge;
  now: number;
}) {
  if (!reading) return null;
  const quality = qualityLabel(reading.quality);
  const freshness = freshnessAt(reading, measurement.expectedIntervalSeconds, now);
  const time = reading.kind === "instantaneous" ? reading.observedAt : reading.endsAt;
  const age = freshness !== "fresh" && time ? ageInDays(time, now) : null;
  return (
    <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
      <span className={value ? "text-lg font-semibold tabular-nums" : "text-ink-muted"}>
        {value ?? NO_DEPTH}
      </span>
      <span className="text-sm text-ink-muted">
        {when} ·{" "}
        <span className="font-medium text-ink">
          {FRESHNESS_LABEL[freshness]}
          {quality && quality !== "Good" ? ` · ${quality}` : null}
        </span>
        {age ? ` · ${age}` : null}
      </span>
    </p>
  );
}

const linkClass = "link inline-flex min-h-10 items-center";

function Links({ measurements }: { measurements: readonly PublicMeasurement[] }) {
  const { stationId, name, position } = measurements[0];
  const of =
    measurements.length > 1
      ? name
      : `${name} ${parameterLabel(measurements[0].parameter).toLowerCase()}`;
  const compared =
    measurements.length > COMPARE_SLOTS.length || needsMoreCompareAxes(measurements)
      ? measurements.slice(0, 1)
      : measurements;
  return (
    <p className="flex flex-wrap gap-x-4 text-sm">
      <Link
        className={linkClass}
        href={mapHref({ station: stationId })}
        prefetch={false}
        aria-label={`Map, ${of}`}
      >
        Map
      </Link>
      <Link
        className={linkClass}
        href={compareHref(compared.map(({ measurementId }) => measurementId))}
        prefetch={false}
        aria-label={`Compare, ${of}`}
      >
        Compare
      </Link>
      {position && measurements.some(({ parameter }) => parameter !== "rainfall") ? (
        // The trace takes seconds and one request per gauge, so it only runs when opened.
        <Link
          className={linkClass}
          href={mapHref({
            station: stationId,
            trace: {
              point: [position.longitude, position.latitude],
              direction: "upstream",
              showCatchment: true,
            },
          })}
          prefetch={false}
          aria-label={`Upstream rainfall, ${of}`}
        >
          Upstream rainfall
        </Link>
      ) : null}
    </p>
  );
}

function Values({ gauge, now }: { gauge: Gauge; now: number }) {
  const { reading } = gauge;
  if (!reading || reading.status === "unavailable")
    return <p className="mt-1 text-sm text-ink-muted">Latest reading unavailable</p>;
  if (reading.status === "no_observations")
    return <p className="mt-1 text-sm text-ink-muted">No latest reading</p>;
  return reading.kind === "instantaneous" ? (
    <InstantValues gauge={gauge} reading={reading} now={now} />
  ) : (
    <RainValues gauge={gauge} reading={reading} now={now} />
  );
}

/** One station with the measurements listed for it. */
export function StationCard({
  gauges,
  now,
  showRiver,
}: {
  gauges: readonly Gauge[];
  now: number;
  showRiver: boolean;
}) {
  const measurements = gauges.map(({ measurement }) => measurement);
  const [{ name, watercourseName }] = measurements;
  const river = showRiver ? watercourseName : undefined;
  const shared = gauges.length > 1;
  return (
    <li className="px-4 pt-3 pb-1">
      {shared ? (
        <h3 className="leading-snug font-semibold wrap-anywhere">
          {name}
          {river ? <span className="text-sm font-normal text-ink-muted"> {river}</span> : null}
        </h3>
      ) : null}
      {gauges.map((gauge, index) => {
        const { measurement, reading } = gauge;
        const link = (text: string) => (
          <Link
            className="link font-semibold"
            href={measurementPath(measurement.measurementId)}
            prefetch={false}
          >
            {text}
          </Link>
        );
        return (
          <div key={measurement.measurementId} className={index > 0 ? "mt-2" : undefined}>
            <div className="flex items-start justify-between gap-3">
              {shared ? (
                <h4 className="text-sm leading-snug">
                  {link(parameterLabel(measurement.parameter))}
                </h4>
              ) : (
                <h3 className="min-w-0 leading-snug wrap-anywhere">
                  {link(name)}{" "}
                  <span className="text-sm text-ink-muted">
                    {parameterLabel(measurement.parameter)}
                    {river ? ` · ${river}` : null}
                  </span>
                </h3>
              )}
              {reading?.hourly ? (
                <Sparkline
                  hourly={reading.hourly}
                  unit={measurement.unit}
                  rainfall={measurement.kind === "period_total"}
                />
              ) : null}
            </div>
            <Values gauge={gauge} now={now} />
          </div>
        );
      })}
      <Links measurements={measurements} />
    </li>
  );
}
