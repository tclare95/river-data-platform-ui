import { shownFreshness } from "@/lib/freshness";
import {
  array,
  availability,
  boolean,
  convention,
  epochMs,
  fail,
  finite,
  freshness,
  integer,
  nullable,
  object,
  parseInstantLatest,
  string,
  timestamp,
  type Freshness,
  type LabelConvention,
  type Latest,
  type Measurement,
} from "./contract";

const HOUR_MS = 3_600_000;
const HOURS = 49;
const CHANGE_HOURS = [1, 6, 24] as const;

/** One value per whole UTC hour, starting at `from`. An hour without a usable value is null. */
export type Hourly = { from: string; values: (number | null)[] };

type ReadingBase = {
  measurementId: string;
  status: "available" | "no_observations" | "unavailable";
  freshness: Freshness;
  quality: string | null;
  /** Null when the backend sends no history. */
  hourly: Hourly | null;
  /** When RDP answered. */
  readAt: string;
};
export type InstantReading = ReadingBase & {
  kind: "instantaneous";
  observedAt: string | null;
  value: number | null;
  /** Null when the backend sends no changes. A null `change` can't be calculated. It isn't zero. */
  changes: { hours: (typeof CHANGE_HOURS)[number]; change: number | null }[] | null;
};
export type RainReading = ReadingBase & {
  kind: "period_total";
  label: string | null;
  labelConvention: LabelConvention | null;
  /** End of the newest interval where its convention is verified, otherwise its label. */
  endsAt: string | null;
  /** Null when ineligible. */
  totalMm: number | null;
  day: { to: string; totalMm: number | null } | null;
};
/** A gauge's latest state and recent history: the same for every visitor, and safe to send to the browser. */
export type GaugeReading = InstantReading | RainReading;

function parseHourly(value: unknown): Hourly {
  const rows = array(value, HOURS).map((row) => array(row, 2));
  if (rows.length !== HOURS || rows.some((row) => row.length !== 2)) fail();
  const from = timestamp(rows[0][0]);
  const start = epochMs(from);
  if (start % HOUR_MS !== 0) fail();
  return {
    from,
    values: rows.map(([time, reading], index) =>
      epochMs(timestamp(time)) === start + index * HOUR_MS ? nullable(finite)(reading) : fail(),
    ),
  };
}

/** The 1 to 20 items of `latest?summary=true`, in request order. */
export function parseSummaries(body: unknown, requested: readonly Measurement[]): GaugeReading[] {
  const root = object(body);
  const readAt = timestamp(object(root.meta).requestAsOf);
  const rows = array(root.data, 20);
  if (rows.length !== requested.length) fail();
  return rows.map((item, index): GaugeReading => {
    const row = object(item);
    const measure = requested[index];
    if (row.measurementId !== measure.measurementId) fail();
    if (measure.kind === "instantaneous") {
      const latest = parseInstantLatest(row, measure);
      const changes = array(row.changes, CHANGE_HOURS.length).map(object);
      return {
        kind: latest.kind,
        measurementId: latest.measurementId,
        status: latest.status,
        observedAt: latest.observedAt,
        value: latest.value,
        quality: latest.quality,
        freshness: latest.freshness,
        changes: CHANGE_HOURS.map((hours, slot) =>
          changes[slot]?.hours === hours
            ? { hours, change: nullable(finite)(changes[slot].change) }
            : fail(),
        ),
        hourly: parseHourly(row.sparkline),
        readAt,
      };
    }
    if (row.valueType !== "total" || row.unit !== "mm" || "value" in row || "observedAt" in row)
      fail();
    const status = availability(row.status);
    const label = nullable(timestamp)(row.label);
    const labelConvention = nullable(convention)(row.labelConvention);
    const total = nullable(finite)(row.totalMm);
    if (integer(row.periodSeconds) !== measure.periodSeconds) fail();
    if ((status === "available") !== (label !== null && labelConvention !== null && total !== null))
      fail();
    const day = object(row.last24Hours);
    return {
      kind: "period_total",
      measurementId: measure.measurementId,
      status,
      label,
      labelConvention,
      endsAt:
        label !== null && labelConvention === "period_start"
          ? new Date(epochMs(label) + measure.periodSeconds * 1000).toISOString()
          : label,
      totalMm: nullable(boolean)(row.eligible) === false ? null : total,
      day: { to: timestamp(day.to), totalMm: nullable(finite)(day.totalMm) },
      quality: nullable(string)(row.quality),
      freshness: freshness(row.freshness),
      hourly: parseHourly(row.hourly),
      readAt,
    };
  });
}

/** For a backend without summaries: the latest value only, with no changes or history claimed. */
export function readingFromLatest(latest: Latest, readAt: string): GaugeReading {
  const { measurementId, status, quality, freshness: verdict } = latest;
  const base = { measurementId, status, quality, freshness: verdict, hourly: null, readAt };
  if (latest.kind === "instantaneous") {
    const { observedAt, value } = latest;
    return { ...base, kind: latest.kind, observedAt, value, changes: null };
  }
  const { label, labelConvention, periodEnd, totalMm, eligible } = latest;
  return {
    ...base,
    kind: latest.kind,
    label,
    labelConvention,
    endsAt: periodEnd ?? label,
    totalMm: eligible === false ? null : totalMm,
    day: null,
  };
}

/** The freshness to show now: a shared reading ages after RDP answered. */
export function freshnessAt(
  reading: GaugeReading,
  intervalSeconds: number,
  now: number,
): Freshness {
  const [time, value] =
    reading.kind === "instantaneous"
      ? [reading.observedAt, reading.value]
      : [reading.endsAt, reading.totalMm];
  const usable = reading.status === "available" && value !== null;
  return shownFreshness({ freshness: reading.freshness, time, usable }, intervalSeconds, now);
}
