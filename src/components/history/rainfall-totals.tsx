"use client";

// The Explorer loads this file with its first page, so chart code belongs in rainfall-totals-plot.tsx.
import {
  RAINFALL_MODES,
  rainfallDepth,
  rainfallTotalCoverage,
  type RainfallMode,
  type RainfallTotal,
} from "@/lib/history/rainfall-totals";
import type { HistoryWindow } from "@/lib/history/range";

export function RainfallModeControl({
  mode,
  onChange,
}: {
  mode: RainfallMode;
  onChange: (mode: RainfallMode) => void;
}) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
      Rainfall view
      <select
        value={mode}
        onChange={(event) => onChange(event.target.value as RainfallMode)}
        className="min-h-10 rounded border border-line-strong bg-surface px-2 text-ink"
      >
        {Object.entries(RAINFALL_MODES).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function utc(timestamp: string) {
  return timestamp.slice(0, 16).replace("T", " ");
}

export function RainfallWindowLabel({ window }: { window: HistoryWindow }) {
  return (
    <span className="block text-ink-muted">
      <time dateTime={window.from}>{utc(window.from)}</time> to{" "}
      <time dateTime={window.to}>{utc(window.to)}</time> UTC
    </span>
  );
}

export function RainfallTotalValue({
  total,
  showWindow = false,
}: {
  total: RainfallTotal;
  showWindow?: boolean;
}) {
  return (
    <>
      <span>{rainfallDepth(total.totalMm)}</span>
      <span className="block text-ink-muted">{rainfallTotalCoverage(total)}</span>
      {showWindow ? <RainfallWindowLabel window={total} /> : null}
    </>
  );
}

export function RainfallTotalsNote({
  mode,
  totals,
}: {
  mode: RainfallMode;
  totals: readonly RainfallTotal[];
}) {
  const indicative = totals.some(({ basis }) => basis === "indicative");
  const partial = totals.some(({ status }) => status === "partial");
  const unavailable = totals.some(({ status }) => status === "unavailable");
  if (mode === "native" || !totals.length) return null;
  if (mode !== "daily" && !indicative && !partial && !unavailable) return null;
  return (
    <p className="text-sm text-ink-muted">
      {[
        mode === "daily" && "Days start at midnight UTC",
        indicative && "Indicative · timing unverified",
        partial && "Outline · partial total",
        unavailable && "Gap · unavailable",
      ]
        .filter(Boolean)
        .join(". ")}
    </p>
  );
}
