import {
  array,
  object,
  timestamp,
  finite,
  integer,
  fail,
  oneOf,
  parseCoverage,
  type Measurement,
} from "./contract";

export const periods = {
  hour: { label: "7 days · hourly", count: 168 },
  day: { label: "1 year · daily", count: 365 },
  week: { label: "3 years · weekly", count: 156 },
  month: { label: "3 years · monthly", count: 36 },
} as const;
export type Resolution = keyof typeof periods;
export function resolutionOf(value: unknown): Resolution | undefined {
  return typeof value === "string" && Object.hasOwn(periods, value)
    ? (value as Resolution)
    : undefined;
}

// Show whole UTC periods, ending at the last calendar boundary.
export function boundaries(resolution: Resolution, now: number) {
  const date = new Date(now);
  date.setUTCMinutes(0, 0, 0);
  if (resolution !== "hour") date.setUTCHours(0);
  if (resolution === "week") date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  if (resolution === "month") date.setUTCDate(1);
  const result = [date.getTime()];
  for (let i = 0; i < periods[resolution].count; i++) {
    if (resolution === "month") date.setUTCMonth(date.getUTCMonth() - 1);
    else
      date.setUTCHours(
        date.getUTCHours() - (resolution === "hour" ? 1 : resolution === "day" ? 24 : 168),
      );
    result.push(date.getTime());
  }
  return result.reverse();
}

export function parseAggregate(
  body: unknown,
  measure: Measurement,
  resolution: Resolution,
  bounds: number[],
) {
  const { meta, data } = object(body);
  const m = object(meta);
  const rain = measure.kind === "period_total";
  const interval = rain ? measure.periodSeconds : measure.expectedIntervalSeconds;
  if (
    m.measurementId !== measure.measurementId ||
    m.parameter !== measure.parameter ||
    m.datum !== measure.datum ||
    m.unit !== measure.unit ||
    m.intervalSeconds !== interval ||
    m.basis !== (rain ? "period_labels" : "samples") ||
    m.resolution !== resolution ||
    Date.parse(timestamp(m.from)) !== bounds[0] ||
    Date.parse(timestamp(m.to)) !== bounds[bounds.length - 1]
  )
    fail();
  const rows = array(data, bounds.length - 1);
  if (rows.length !== bounds.length - 1) fail();
  const buckets = rows.map((value, i) => {
    const row = object(value);
    const from = timestamp(row.from),
      to = timestamp(row.to);
    const expected = integer(row.expected),
      reported = integer(row.reported),
      eligible = integer(row.eligible);
    if (
      Date.parse(from) !== bounds[i] ||
      Date.parse(to) !== bounds[i + 1] ||
      expected !==
        Math.ceil(bounds[i + 1] / (interval * 1000)) - Math.ceil(bounds[i] / (interval * 1000)) ||
      eligible < 0 ||
      eligible > reported ||
      (rain ? reported > expected : eligible !== reported)
    )
      fail();
    const samples = !rain && reported > 0;
    const read = (v: unknown, present: boolean) =>
      present ? finite(v) : v === null ? null : fail();
    const minimum = read(row.minimum, samples),
      maximum = read(row.maximum, samples),
      mean = read(row.mean, samples);
    const total = read(row.totalMm, rain && eligible === expected && expected > 0);
    if (
      (total !== null && total < 0) ||
      (minimum !== null && mean !== null && maximum !== null && (minimum > mean || mean > maximum))
    )
      fail();
    const convention = rain
      ? oneOf(["period_start", "period_end", "mixed", "unverified"] as const)(row.labelConvention)
      : null;
    return { from, to, expected, reported, eligible, minimum, maximum, mean, total, convention };
  });
  return {
    buckets,
    coverage: parseCoverage(m.coverage).status,
    retrievedAt: timestamp(m.requestAsOf),
  };
}
export type AggregateHistory = ReturnType<typeof parseAggregate>;
