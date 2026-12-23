import { measurementPath } from "@/lib/labels";

/**
 * History ranges offered on the detail page. Windows end at the latest whole UTC hour so every load within an hour
 * asks RDP the same question (one cached first page, few distinct upstream queries). `from` is inclusive and `to`
 * exclusive, exactly as RDP reads them.
 */
export const HISTORY_RANGES = Object.freeze({
  "24h": { days: 1, label: "24 hours" },
  "3d": { days: 3, label: "3 days" },
  "7d": { days: 7, label: "7 days" },
  "30d": { days: 30, label: "30 days" },
});

export type HistoryRange = keyof typeof HISTORY_RANGES;
export const DEFAULT_RANGE: HistoryRange = "7d";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const MAX_COMPARISON_DAYS = HISTORY_RANGES["30d"].days;

export type HistoryWindow = { from: string; to: string };
export type ComparisonPeriod = { range: HistoryRange; window?: HistoryWindow | null };

export const INVALID_COMPARISON_PERIOD =
  "Choose a period ending at or before the latest UTC hour, up to 30 days long.";

function utcHour(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

export function readComparisonPeriod(
  range: unknown,
  from: unknown,
  to: unknown,
  now = Date.now(),
): ComparisonPeriod {
  const preset = parseRange(range);
  if (range !== undefined && range !== preset) return { range: preset, window: null };
  if (from === undefined && to === undefined) return { range: preset };
  const start = utcHour(from);
  const end = utcHour(to);
  const valid = end > start && end <= now && end - start <= MAX_COMPARISON_DAYS * DAY;
  return { range: preset, window: valid ? { from: from as string, to: to as string } : null };
}

/**
 * A detail page's period. Without dates, an unsupported range keeps falling back to the default; with dates, an
 * invalid or incomplete pair is reported rather than replaced.
 */
export function readHistoryPeriod(range: unknown, from: unknown, to: unknown): ComparisonPeriod {
  return from === undefined && to === undefined
    ? { range: parseRange(range) }
    : readComparisonPeriod(range, from, to);
}

/** Dated pages never run out, so crawlers are asked not to follow links to them. */
export function periodRel(window: ComparisonPeriod["window"]) {
  return window ? "nofollow" : undefined;
}

/** The same `range`, `from` and `to` parameters as `/compare`. */
export function historyHref(measurementId: string, { range, window }: ComparisonPeriod) {
  const params = new URLSearchParams({ range });
  if (window) {
    params.set("from", window.from);
    params.set("to", window.to);
  }
  return `${measurementPath(measurementId)}?${params}`;
}

/** Date inputs select inclusive UTC calendar dates. An empty end date selects one day. */
export function comparisonDateWindow(first: string, last: string, now: number) {
  const from = `${first}T00:00:00.000Z`;
  const end = utcHour(`${last || first}T00:00:00.000Z`);
  if (!Number.isFinite(end)) return null;
  return readComparisonPeriod(undefined, from, new Date(end + DAY).toISOString(), now).window;
}

/** RDP accepts no history before 1950 (`HistoricalBackfillLimits.Earliest`). This does not mean readings start here. */
const EARLIEST = Date.UTC(1950, 0);

export function adjacentComparisonWindow(window: HistoryWindow, direction: -1 | 1, now: number) {
  const start = Date.parse(window.from);
  const end = Date.parse(window.to);
  const duration = end - start;
  const latest = Math.floor(now / HOUR) * HOUR;
  if (direction === 1 && end >= latest) return null;
  if (direction === -1 && start - duration < EARLIEST) return null;
  const to = Math.min(end + duration * direction, latest);
  return (
    readComparisonPeriod(
      undefined,
      new Date(to - duration).toISOString(),
      new Date(to).toISOString(),
      now,
    ).window ?? null
  );
}

const utcDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function comparisonWindowLabel(window: HistoryWindow) {
  // Not formatRange: Node and browsers space its dash differently, which fails hydration.
  const [from, to] = [window.from, window.to].map((time) => utcDateTime.format(new Date(time)));
  const sameDay = window.from.slice(0, 10) === window.to.slice(0, 10);
  return `${from} – ${sameDay ? to.slice(-5) : to} UTC`;
}

/** A supported range from a search parameter; anything else (missing, repeated, unknown) is the default. */
export function parseRange(value: unknown): HistoryRange {
  return typeof value === "string" && Object.hasOwn(HISTORY_RANGES, value)
    ? (value as HistoryRange)
    : DEFAULT_RANGE;
}

export function rangeWindow(range: HistoryRange, now: number): HistoryWindow {
  const end = Math.floor(now / HOUR) * HOUR;
  return {
    from: new Date(end - HISTORY_RANGES[range].days * DAY).toISOString(),
    to: new Date(end).toISOString(),
  };
}
