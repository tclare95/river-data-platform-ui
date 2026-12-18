import { use } from "react";
import { EmptyState, ErrorState } from "@/components/states";
import { getRdpClient } from "@/lib/rdp/server";
import { periods, type Resolution, type AggregateHistory } from "@/lib/rdp/aggregates";
import type { PublicMeasurement } from "@/lib/rdp/public";

export async function readSummary(id: string, resolution: Resolution) {
  try {
    return await getRdpClient().getAggregate(id, resolution);
  } catch {
    return null;
  }
}
const format = (n: number | null) => (n === null ? "—" : String(Number(n.toFixed(3))));

export function SummaryHistory({
  result,
  measurement,
  resolution,
}: {
  result: Promise<AggregateHistory | null>;
  measurement: PublicMeasurement;
  resolution: Resolution;
}) {
  const history = use(result);
  if (!history)
    return (
      <ErrorState title="Summaries unavailable">
        Try again later or choose a shorter range.
      </ErrorState>
    );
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
  const label = (s: string) =>
    resolution === "hour" ? s.slice(0, 16).replace("T", " ") : s.slice(0, 10);
  return (
    <div className="space-y-3 text-sm">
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
            viewBox="0 0 800 162"
            className="w-full text-accent"
          >
            {buckets.map((b, i) => {
              const x = (i + 0.5) * width;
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
                    <title>
                      {label(b.from)} · {format(b.total)} mm
                    </title>
                  </rect>
                );
              if (b.mean === null || b.minimum === null || b.maximum === null) return null;
              return (
                <g key={i}>
                  <title>
                    {label(b.from)} · {format(b.minimum)} – {format(b.maximum)}, mean{" "}
                    {format(b.mean)}
                  </title>
                  <path
                    stroke="currentColor"
                    strokeOpacity=".4"
                    strokeWidth={width * 0.68}
                    d={`M${x} ${y(b.minimum)}V${y(b.maximum)}`}
                  />
                  <path
                    stroke="currentColor"
                    strokeWidth="2"
                    d={`M${x - width * 0.4} ${y(b.mean)}h${width * 0.8}`}
                  />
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
        <EmptyState title={rain ? "No complete rainfall periods" : "No readings in this range"} />
      )}
      <p className="text-ink-muted">
        Coverage {coverage === "unknown" ? "unverified" : coverage} · Retrieved{" "}
        {retrievedAt.slice(0, 16).replace("T", " ")} UTC
      </p>
      <details>
        <summary className="cursor-pointer text-accent">Period details ({buckets.length})</summary>
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-right tabular-nums">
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
                  <th className="py-2 text-left font-normal">{label(b.from)}</th>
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
