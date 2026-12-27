import Link from "next/link";
import { FRESHNESS_LABEL, NO_DEPTH, Time } from "@/components/latest-reading";
import { Sparkline } from "@/components/my-rivers/sparkline";
import { compareHref } from "@/lib/compare";
import { formatNumber, formatPeriod } from "@/lib/format";
import { isRecentReading } from "@/lib/history/observation-summary";
import { measurementPath, parameterLabel, qualityLabel } from "@/lib/labels";
import { mapSelectionParams, type MapContext } from "@/lib/map-context";
import type { Gauge } from "@/lib/my-rivers";
import { freshnessAt, type InstantReading, type RainReading } from "@/lib/rdp/gauge-reading";
import type { PublicMeasurement } from "@/lib/rdp/public";

/** The gauge page's rule: changes are measured from the newest reading, so an old one has no recent change. */
export function recentChanges({ measurement, reading }: Gauge, now: number) {
  if (reading?.kind !== "instantaneous") return null;
  const interval = measurement.expectedIntervalSeconds * 1000;
  // A reading newer than this clock is only possible through rounding between servers.
  return isRecentReading(reading, interval, now) ? reading.changes : null;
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
  const changes = recentChanges(gauge, now);
  const recent =
    freshnessAt(reading, measurement.expectedIntervalSeconds, now) === "fresh" &&
    reading.status === "available";
  // As on the gauge page: a change in level is metres, whatever the datum.
  const unit = measurement.parameter === "level" ? "m" : measurement.unit;
  return (
    <>
      {reading.value !== null && reading.observedAt !== null ? (
        <Headline
          value={formatNumber(reading.value, measurement.unit)}
          when={<Time value={reading.observedAt} />}
          gauge={gauge}
          now={now}
        />
      ) : null}
      {changes ? (
        <dl className="mt-1 flex flex-wrap gap-x-4 text-sm tabular-nums">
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
      ) : (
        <p className="mt-1 text-sm text-ink-muted">
          {recent ? "Recent change unavailable" : "No recent reading"}
        </p>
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
  return (
    <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
      <span className={value ? "text-lg font-semibold tabular-nums" : "text-ink-muted"}>
        {value ?? NO_DEPTH}
      </span>
      <span className="text-sm text-ink-muted">
        {when} ·{" "}
        <span className="font-medium text-ink">
          {FRESHNESS_LABEL[freshnessAt(reading, measurement.expectedIntervalSeconds, now)]}
          {quality && quality !== "Good" ? ` · ${quality}` : null}
        </span>
      </span>
    </p>
  );
}

const linkClass = "link inline-flex min-h-10 items-center";

function Links({ measurement }: { measurement: PublicMeasurement }) {
  const { measurementId, stationId, name, parameter, position } = measurement;
  const of = `${name} ${parameterLabel(parameter).toLowerCase()}`;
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
        href={compareHref([measurementId])}
        prefetch={false}
        aria-label={`Compare, ${of}`}
      >
        Compare
      </Link>
      {position && parameter !== "rainfall" ? (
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

export function GaugeRow({
  gauge,
  now,
  showRiver,
}: {
  gauge: Gauge;
  now: number;
  showRiver: boolean;
}) {
  const { measurement, reading } = gauge;
  const rainfall = measurement.kind === "period_total";
  return (
    <li className="px-4 pt-3 pb-1">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="leading-snug wrap-anywhere">
            <Link
              className="link font-semibold"
              href={measurementPath(measurement.measurementId)}
              prefetch={false}
            >
              {measurement.name}
            </Link>{" "}
            <span className="text-sm text-ink-muted">
              {parameterLabel(measurement.parameter)}
              {showRiver && measurement.watercourseName
                ? ` · ${measurement.watercourseName}`
                : null}
            </span>
          </h3>
        </div>
        {reading?.hourly ? (
          <Sparkline hourly={reading.hourly} unit={measurement.unit} rainfall={rainfall} />
        ) : null}
      </div>
      {!reading || reading.status === "unavailable" ? (
        <p className="mt-1 text-sm text-ink-muted">Latest reading unavailable</p>
      ) : reading.status === "no_observations" ? (
        <p className="mt-1 text-sm text-ink-muted">No latest reading</p>
      ) : reading.kind === "instantaneous" ? (
        <InstantValues gauge={gauge} reading={reading} now={now} />
      ) : (
        <RainValues gauge={gauge} reading={reading} now={now} />
      )}
      <Links measurement={measurement} />
    </li>
  );
}
