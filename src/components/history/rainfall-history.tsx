"use client";

import { useId, useMemo, useState } from "react";
import { ComparisonTable } from "@/components/compare/comparison-table";
import { alignReadings } from "@/lib/compare";
import { Button } from "@/components/button";
import { RainfallChart } from "@/components/history/lazy-charts";
import { RainfallModeControl, RainfallTotalValue } from "@/components/history/rainfall-totals";
import { ROWS_PER_PAGE } from "@/components/history/observation-table";
import { Time } from "@/components/latest-reading";
import { EmptyState } from "@/components/states";
import {
  INELIGIBLE_REASON,
  missingLabels,
  rainfallBounds,
  visibleRainfallIntervals,
  type RainfallResult as History,
} from "@/lib/history/rainfall";
import {
  hasRainfallReadings,
  RAINFALL_MODES,
  rainfallSummaries,
  rainfallTotals,
  type RainfallMode,
} from "@/lib/history/rainfall-totals";
import { qualityLabel } from "@/lib/labels";
import { tickKey } from "@/lib/rdp/contract";

function RainfallTable({
  intervals,
  gaps,
}: {
  intervals: History["intervals"];
  gaps: ReturnType<typeof missingLabels>;
}) {
  const [page, setPage] = useState(0);
  const statusId = useId();
  const rows = [...intervals, ...gaps].sort((a, b) =>
    tickKey("label" in b ? b.label : b.toLabel).localeCompare(
      tickKey("label" in a ? a.label : a.toLabel),
    ),
  );
  const first = page * ROWS_PER_PAGE;
  const visible = rows.slice(first, first + ROWS_PER_PAGE);
  const hasOlder = first + visible.length < rows.length;

  return (
    <div className="mt-3">
      <div
        role="region"
        aria-label="Rainfall readings"
        tabIndex={0}
        className="overflow-x-auto rounded-lg border border-line bg-surface"
      >
        <table className="w-full text-left text-sm tabular-nums">
          <caption className="sr-only">
            Rainfall readings in mm, newest first. Times are UK time.
          </caption>
          <thead className="border-b border-line text-ink-muted">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Interval or source label
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Rainfall (mm)
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Quality
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Revision
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((row) => {
              if (!("label" in row)) {
                return (
                  <tr key={row.fromLabel} className="bg-canvas">
                    <td colSpan={4} className="px-4 py-2 text-ink-muted">
                      No reading for {row.count === 1 ? "label" : `${row.count} labels from`}{" "}
                      <Time value={row.fromLabel} />
                      {row.count > 1 ? (
                        <>
                          {" "}
                          to <Time value={row.toLabel} />
                        </>
                      ) : null}
                    </td>
                  </tr>
                );
              }
              const period = rainfallBounds(row);
              return (
                <tr key={row.label}>
                  <th scope="row" className="px-4 py-2 font-normal whitespace-nowrap">
                    {period ? (
                      <>
                        <Time value={period[0]} /> to <Time value={period[1]} />
                      </>
                    ) : (
                      <>
                        <Time value={row.label} />{" "}
                        <span className="block text-ink-muted">Timing unverified</span>
                      </>
                    )}
                  </th>
                  <td className="px-4 py-2 text-right">
                    {row.totalMm === null ? "Excluded" : String(row.totalMm)}
                  </td>
                  <td className="px-4 py-2">
                    {(row.ineligibleReason && INELIGIBLE_REASON[row.ineligibleReason]) ||
                      qualityLabel(row.quality) ||
                      "Not stated"}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {row.revision > 1 ? `${row.revision} (corrected)` : row.revision}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p id={statusId} role="status" className="text-sm text-ink-muted">
          Rows {(first + 1).toLocaleString("en-GB")}–
          {(first + visible.length).toLocaleString("en-GB")} of{" "}
          {rows.length.toLocaleString("en-GB")}, newest first
        </p>
        {page > 0 || hasOlder ? (
          <div className="flex gap-2">
            <Button
              onClick={() => page > 0 && setPage(page - 1)}
              aria-disabled={page === 0}
              aria-describedby={statusId}
            >
              Newer
            </Button>
            <Button
              onClick={() => hasOlder && setPage(page + 1)}
              aria-disabled={!hasOlder}
              aria-describedby={statusId}
            >
              Older
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function RainfallHistory({
  history,
  span,
  fixed = false,
}: {
  history: History;
  span: string;
  /** `span` names fixed dates rather than a duration ending now. */
  fixed?: boolean;
}) {
  const period = fixed ? span : `last ${span}`;
  const none = fixed ? `No readings for ${span}` : `No readings in the last ${span}`;
  const [mode, setMode] = useState<RainfallMode>("daily");
  const summaries = useMemo(() => rainfallSummaries(history), [history]);
  const totals = useMemo(
    () => (mode === "native" ? [] : rainfallTotals(history, mode)),
    [history, mode],
  );
  const rows = useMemo(() => alignReadings([totals]), [totals]);
  const intervals = useMemo(() => visibleRainfallIntervals(history), [history]);
  const gaps = useMemo(() => missingLabels(history), [history]);
  const absent = gaps.reduce((count, gap) => count + gap.count, 0);
  const ineligible = intervals.filter((row) => row.totalMm === null).length;
  const counts = `${absent.toLocaleString("en-GB")} missing · ${ineligible.toLocaleString("en-GB")} excluded`;

  if (!hasRainfallReadings(history)) return <EmptyState title={none} />;
  return (
    <>
      <div>
        <h3 className="font-semibold">{fixed ? "Rainfall totals" : "Recent rainfall"}</h3>
        <p className="mt-1 text-sm text-ink-muted">
          Ending <Time value={history.to} />
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {summaries.map((total) => (
            <div key={total.label} className="rounded-lg border border-line bg-surface p-3">
              <dt className="text-sm font-medium">{total.label}</dt>
              <dd className="mt-1 text-sm tabular-nums [&>span:first-child]:text-lg [&>span:first-child]:font-semibold">
                <RainfallTotalValue total={total} />
              </dd>
            </div>
          ))}
        </dl>
        <a className="link text-sm" href="/about#rainfall">
          How totals are calculated
        </a>
      </div>

      <RainfallModeControl mode={mode} onChange={setMode} />
      {(mode === "native" ? intervals.length : totals.some((total) => total.used)) ? (
        <RainfallChart
          history={history}
          intervals={mode === "native" ? intervals : []}
          totals={totals}
          mode={mode}
          summary={
            mode === "native"
              ? `Rainfall interval totals in mm, ${period}. ${counts}. Every reading is in the Readings table below.`
              : `Rainfall ${RAINFALL_MODES[mode].toLowerCase()} in mm, ${period}. Coverage is in the Totals table below.`
          }
        />
      ) : (
        <EmptyState title={mode === "native" ? none : "Rainfall totals unavailable"} />
      )}
      {mode !== "native" ? (
        <details>
          <summary className="cursor-pointer py-2 font-medium text-accent">Totals table</summary>
          <ComparisonTable
            key={mode}
            name="Rainfall totals"
            rows={rows}
            columns={[{ id: "rainfall", label: "Rainfall", unit: "mm", rainfall: true }]}
          />
        </details>
      ) : null}
      {intervals.length ? (
        <details>
          <summary className="cursor-pointer py-2 font-medium text-accent">
            Readings table ({intervals.length.toLocaleString("en-GB")})
          </summary>
          <RainfallTable intervals={intervals} gaps={gaps} />
        </details>
      ) : null}
    </>
  );
}
