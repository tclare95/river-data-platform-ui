"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/button";
import { rangeClass } from "@/components/history/history-controls";
import {
  adjacentComparisonWindow,
  comparisonDateWindow,
  comparisonWindowLabel,
  HISTORY_RANGES,
  INVALID_COMPARISON_PERIOD,
  periodRel,
  rangeWindow,
  type ComparisonPeriod,
  type HistoryRange,
  type HistoryWindow,
} from "@/lib/history/range";

function DateForm({
  onApply,
  window,
}: {
  onApply: (window: HistoryWindow) => void;
  window?: HistoryWindow | null;
}) {
  const [error, setError] = useState(false);
  const start = window?.from.endsWith("T00:00:00.000Z") ? window.from.slice(0, 10) : "";
  const end =
    start && window?.to.endsWith("T00:00:00.000Z")
      ? new Date(Date.parse(window.to) - 86_400_000).toISOString().slice(0, 10)
      : "";
  const dateClass = "min-h-10 rounded border border-line-strong bg-surface px-2";
  return (
    <form
      className="mt-2"
      onChange={() => setError(false)}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const chosen = comparisonDateWindow(
          String(data.get("first")),
          String(data.get("last")),
          Date.now(),
        );
        if (chosen) {
          setError(false);
          onApply(chosen);
        } else {
          setError(true);
        }
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          Start date (UTC)
          <input className={dateClass} type="date" name="first" defaultValue={start} required />
        </label>
        <label className="grid gap-1 text-sm">
          End date (optional, inclusive)
          <input
            className={dateClass}
            type="date"
            name="last"
            defaultValue={end === start ? "" : end}
          />
        </label>
        <Button type="submit">Show dates</Button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          Enter dates in order, covering up to 30 days and ending before today (UTC).
        </p>
      ) : null}
    </form>
  );
}

export function ComparisonPeriodNav({
  period: { range, window },
  onChange,
  hrefFor,
  now: requestTime,
  rollingWindow,
  summary = false,
}: {
  period: ComparisonPeriod;
  onChange: (period: ComparisonPeriod) => void;
  hrefFor?: (period: ComparisonPeriod) => string;
  now?: number;
  rollingWindow?: HistoryWindow;
  /** A summary is shown instead of this period: no preset is current and there is nothing to step from. */
  summary?: boolean;
}) {
  const [openedAt] = useState(Date.now);
  const now = requestTime ?? openedAt;
  const visible = window === null ? null : (window ?? rollingWindow ?? rangeWindow(range, now));
  const previous = visible && adjacentComparisonWindow(visible, -1, now);
  const next = window && adjacentComparisonWindow(window, 1, now);

  function action(label: string, period: ComparisonPeriod | null, active = false, preset = false) {
    const className = preset ? rangeClass(active) : "link inline-flex min-h-10 items-center px-2";
    return hrefFor && period ? (
      <Link
        href={hrefFor(period)}
        rel={periodRel(period.window)}
        prefetch={false}
        scroll={false}
        className={className}
        aria-current={active ? "true" : undefined}
      >
        {label}
      </Link>
    ) : (
      <button
        type="button"
        className={preset ? className : `${className} disabled:opacity-50`}
        disabled={!period}
        aria-pressed={preset ? active : undefined}
        onClick={() => period && onChange(period)}
      >
        {label}
      </button>
    );
  }

  return (
    <nav aria-label="History range" className="mt-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ul className="flex flex-wrap gap-1 rounded-md border border-line-strong bg-surface p-1">
          {(Object.keys(HISTORY_RANGES) as HistoryRange[]).map((preset) => (
            <li key={preset}>
              {action(
                HISTORY_RANGES[preset].label,
                { range: preset },
                !summary && window === undefined && preset === range,
                true,
              )}
            </li>
          ))}
        </ul>
        {summary ? null : (
          <div className="flex flex-wrap">
            {action("Previous period", previous ? { range, window: previous } : null)}
            {action("Next period", next ? { range, window: next } : null)}
            {action("Return to latest", window === undefined ? null : { range })}
          </div>
        )}
      </div>
      {window ? <p className="mt-1 text-ink-muted">{comparisonWindowLabel(window)}</p> : null}
      {window === null ? (
        <p role="alert" className="mt-1 text-danger">
          {INVALID_COMPARISON_PERIOD}
        </p>
      ) : null}
      <details className="mt-1">
        <summary className="w-fit cursor-pointer py-2 font-medium text-accent">
          Choose dates
        </summary>
        <DateForm
          key={window?.from + ":" + window?.to}
          window={window}
          onApply={(window) => onChange({ range, window })}
        />
      </details>
    </nav>
  );
}
