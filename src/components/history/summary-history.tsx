import { use } from "react";
import Link from "next/link";
import { Announce } from "@/components/history/announce";
import { CoverageNote } from "@/components/history/history-controls";
import { EmptyState, ErrorState } from "@/components/states";
import { DEFAULT_RANGE, historyHref } from "@/lib/history/range";
import { measurementPath } from "@/lib/labels";
import { epochMs } from "@/lib/rdp/contract";
import { RdpError } from "@/lib/rdp/errors";
import { getRdpClient } from "@/lib/rdp/server";
import { periods, type Resolution, type AggregateHistory } from "@/lib/rdp/aggregates";
import type { PublicMeasurement } from "@/lib/rdp/public";

export type SummaryResult =
  | ({ status: "available" } & AggregateHistory)
  | { status: "unsupported" | "too_large" | "unavailable" };

/** Never rejects and never falls back to raw history. */
export async function readSummary(id: string, resolution: Resolution): Promise<SummaryResult> {
  try {
    return { status: "available", ...(await getRdpClient().getAggregate(id, resolution)) };
  } catch (error) {
    const code = error instanceof RdpError ? error.code : null;
    // The presets are always valid queries, so RDP rejects one only when it predates `resolution`.
    if (code === "INVALID_QUERY") return { status: "unsupported" };
    if (code === "SUMMARY_LIMIT_EXCEEDED") return { status: "too_large" };
    return { status: "unavailable" };
  }
}
const format = (n: number | null) => (n === null ? "—" : String(Number(n.toFixed(3))));

export function SummaryHistory({
  result,
  measurement,
  resolution,
  statusId,
}: {
  statusId: string;
  result: Promise<SummaryResult>;
  measurement: PublicMeasurement;
  resolution: Resolution;
}) {
  const history = use(result);
  if (history.status === "unavailable")
    return (
      <ErrorState
        title="Summaries unavailable"
        action={
          <a
            href={`${measurementPath(measurement.measurementId)}?range=${resolution}`}
            className="link"
          >
            Retry
          </a>
        }
      />
    );
  if (history.status !== "available") {
    const title =
      history.status === "too_large"
        ? `Too many readings for ${periods[resolution].label}`
        : "Summaries not available yet";
    return (
      <EmptyState title={title}>
        <Announce targetId={statusId} text={title} />
        Choose a shorter range.
      </EmptyState>
    );
  }
  const { buckets, coverage, retrievedAt } = history;
  const rain = measurement.kind === "period_total";
  const values = buckets
    .flatMap((b) => [b.minimum, b.maximum, b.total])
    .filter((v): v is number => v !== null);
  const low = rain ? 0 : Math.min(...values),
    high = Math.max(...values);
  const y = (v: number) =>
    high === low ? (rain ? 156 : 80) : 156 - (150 * (v - low)) / (high - low);
  const width = 800 / buckets.length;
  // Hourly periods are already in the 7 day view, and a month can exceed the longest raw window.
  const opens = resolution === "day" || resolution === "week";
  // Eligible equals reported except for rainfall amounts excluded by quality.
  const incomplete = (b: AggregateHistory["buckets"][number]) => b.eligible < b.expected;
  const missing = buckets.filter(incomplete).length;
  const count = (b: AggregateHistory["buckets"][number]) =>
    `${b.eligible.toLocaleString("en-GB")} of ${b.expected.toLocaleString("en-GB")} ${rain ? "usable readings" : "readings"}`;
  const label = (s: string) =>
    resolution === "hour" ? s.slice(0, 16).replace("T", " ") : s.slice(0, 10);
  return (
    <div className="space-y-3 text-sm">
      <Announce
        targetId={statusId}
        text={
          values.length
            ? `Showing ${periods[resolution].label}`
            : `No summaries for ${periods[resolution].label}`
        }
      />
      <p>
        {rain
          ? "Rainfall totals by UTC label date. Only complete periods have totals."
          : "Minimum to maximum with sample mean marked in each period."}{" "}
        Unit {measurement.unit}.
      </p>
      {values.length ? (
        <figure>
          <figcaption className="flex justify-between text-ink-muted">
            <span>{periods[resolution].label}</span>
            <span>
              {format(low)} – {format(high)} {measurement.unit}
            </span>
          </figcaption>
          <svg
            role="img"
            aria-label={rain ? "Rainfall totals" : "Observed range and mean"}
            viewBox="0 0 800 174"
            className="w-full text-accent"
          >
            {buckets.map((b, i) => {
              const x = (i + 0.5) * width;
              const mark = incomplete(b) ? (
                <path
                  data-incomplete
                  className="text-ink"
                  fill="currentColor"
                  d={`M${x - Math.min(5, width * 0.4)} 172h${Math.min(10, width * 0.8)}L${x} 163Z`}
                />
              ) : null;
              if (b.total !== null)
                return (
                  <rect
                    key={i}
                    fill="currentColor"
                    x={x - width * 0.4}
                    y={y(b.total)}
                    width={width * 0.8}
                    height={Math.max(1, 156 - y(b.total))}
                  >
                    {/* One string: React renders an empty title for several children. */}
                    <title>{`${label(b.from)} · ${format(b.total)} mm · ${count(b)}`}</title>
                  </rect>
                );
              if (b.mean === null || b.minimum === null || b.maximum === null)
                return mark ? (
                  <g key={i}>
                    <title>{`${label(b.from)} · ${rain ? "no total" : "no readings"} · ${count(b)}`}</title>
                    {mark}
                  </g>
                ) : null;
              return (
                <g key={i}>
                  <title>{`${label(b.from)} · ${format(b.minimum)} – ${format(b.maximum)}, mean ${format(b.mean)} · ${count(b)}`}</title>
                  <path
                    stroke="currentColor"
                    strokeOpacity=".4"
                    strokeDasharray={mark ? "5 4" : undefined}
                    strokeWidth={width * 0.68}
                    d={`M${x} ${y(b.minimum)}V${y(b.maximum)}`}
                  />
                  <path
                    stroke="currentColor"
                    strokeWidth="2"
                    d={`M${x - width * 0.4} ${y(b.mean)}h${width * 0.8}`}
                  />
                  {mark}
                </g>
              );
            })}
          </svg>
          <div className="flex justify-between text-ink-muted">
            <span>{label(buckets[0].from)}</span>
            <span>{label(buckets[buckets.length - 1].to)} UTC</span>
          </div>
        </figure>
      ) : (
        <EmptyState
          title={
            rain && buckets.some(({ reported }) => reported > 0)
              ? "No complete rainfall periods"
              : "No readings in this range"
          }
        />
      )}
      {missing > 0 ? (
        <p>
          <span aria-hidden="true">▲ </span>
          <span>{`${missing} of ${buckets.length} periods incomplete`}</span>
        </p>
      ) : null}
      <CoverageNote
        coverage={coverage}
        window={{ from: buckets[0].from, to: buckets[buckets.length - 1].to }}
      />
      <p className="text-ink-muted">Retrieved {retrievedAt.slice(0, 16).replace("T", " ")} UTC</p>
      <details>
        <summary className="cursor-pointer text-accent">Period details ({buckets.length})</summary>
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-right tabular-nums [&_td]:pl-3 [&_th+th]:pl-3">
            <thead className="sticky top-0 bg-surface">
              <tr>
                <th className="text-left">Start (UTC)</th>
                {rain ? (
                  <>
                    <th>Total (mm)</th>
                    <th>Label</th>
                    <th>Eligible</th>
                  </>
                ) : (
                  <>
                    <th>Min</th>
                    <th>Mean</th>
                    <th>Max</th>
                  </>
                )}
                <th>Reported / expected</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.from} className="border-t border-line">
                  <th className="py-2 text-left font-normal whitespace-nowrap">
                    {opens ? (
                      <Link
                        className="link"
                        prefetch={false}
                        scroll={false}
                        rel="nofollow"
                        aria-label={`${label(b.from)}, show readings`}
                        href={historyHref(measurement.measurementId, {
                          range: DEFAULT_RANGE,
                          window: {
                            from: new Date(epochMs(b.from)).toISOString(),
                            to: new Date(epochMs(b.to)).toISOString(),
                          },
                        })}
                      >
                        {label(b.from)}
                      </Link>
                    ) : (
                      label(b.from)
                    )}
                  </th>
                  {rain ? (
                    <>
                      <td>{format(b.total)}</td>
                      <td>{b.convention?.replace("_", " ")}</td>
                      <td>{b.eligible}</td>
                    </>
                  ) : (
                    <>
                      <td>{format(b.minimum)}</td>
                      <td>{format(b.mean)}</td>
                      <td>{format(b.maximum)}</td>
                    </>
                  )}
                  <td>
                    {b.reported} / {b.expected}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
