import { Time } from "@/components/latest-reading";
import { useServerNow } from "@/components/server-clock";
import { EmptyState, ErrorState } from "@/components/states";
import { formatClock, formatNumber, formatTime } from "@/lib/format";
import { MAX_CHANGE_AGE_MS, type ObservationSummary } from "@/lib/history/observation-summary";
import { epochMs } from "@/lib/rdp/contract";
import type { PublicMeasurement } from "@/lib/rdp/public";

export function ObservationSummaryStats({
  measurement,
  summary: loaded,
}: {
  measurement: PublicMeasurement;
  summary: ObservationSummary;
}) {
  const now = useServerNow();
  // Loaded while the reading was recent enough. An open page outlives that.
  const summary: ObservationSummary =
    loaded.status === "available" && now !== null && now - epochMs(loaded.to) > MAX_CHANGE_AGE_MS
      ? { status: "not_recent", observedAt: loaded.to }
      : loaded;
  if (summary.status === "history_unavailable") {
    return <ErrorState title="Recent changes unavailable" className="px-3 py-2 sm:px-3" />;
  }
  if (summary.status !== "available") {
    const reason =
      summary.status === "not_recent"
        ? `Last reading ${formatTime(summary.observedAt)}`
        : summary.status === "insufficient"
          ? "Too few consecutive readings"
          : "Latest reading unavailable";
    return <EmptyState title={reason} className="px-3 py-2 sm:px-3" />;
  }

  const unit = measurement.unit;
  const differenceUnit = measurement.parameter === "level" ? "m" : unit;
  const signed = (value: number, unit: string) =>
    formatNumber(value, unit, { signDisplay: "exceptZero" });
  const { recent, day } = summary;
  // The reading can be up to three hours old, so everything measured back from it says when it ends.
  const to = formatClock(summary.to);
  const stats = [
    ...summary.changes.map(({ hours, change }) => [
      `${hours} h to ${to}`,
      change === null ? null : signed(change, differenceUnit),
    ]),
    [`Minimum, 24 h to ${to}`, day && formatNumber(day.min, unit)],
    [`Maximum, 24 h to ${to}`, day && formatNumber(day.max, unit)],
    [
      "Recent rate",
      recent && signed(recent.rate, measurement.parameter === "level" ? "m/h" : `${unit} per hour`),
    ],
  ];
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">{recent ? `${recent.trend} at ${to}` : "Trend unavailable"}</p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 min-[380px]:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-ink-muted">{label}</dt>
            <dd className="font-medium tabular-nums">{value ?? "Unavailable"}</dd>
          </div>
        ))}
      </dl>
      {recent ? (
        <p className="text-ink-muted">
          Rate over {formatNumber(recent.elapsedMinutes, "min")} from <Time value={recent.from} />{" "}
          to the latest reading.
        </p>
      ) : null}
      {day ? (
        <svg
          role="img"
          aria-label={`Observed readings over the 24 hours to ${to}`}
          viewBox="0 0 160 36"
          className="h-9 w-full max-w-40 text-accent"
        >
          <polyline
            points={day.sparkline.map(([x, y]) => `${1 + x * 158},${2 + y * 32}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </div>
  );
}
