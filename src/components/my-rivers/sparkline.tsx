import { formatNumber } from "@/lib/format";
import type { Hourly } from "@/lib/rdp/gauge-reading";

const WIDTH = 120;
const HEIGHT = 32;

/** Consecutive hours with values. A line never crosses an hour without one. */
export function runs(values: readonly (number | null)[]) {
  const result: { start: number; values: number[] }[] = [];
  values.forEach((value, index) => {
    if (value === null) return;
    if (index > 0 && values[index - 1] !== null) result.at(-1)!.values.push(value);
    else result.push({ start: index, values: [value] });
  });
  return result;
}

/** The last 48 hours: a line for levels and flows, hourly bars for rainfall. */
export function Sparkline({
  hourly,
  unit,
  rainfall,
}: {
  hourly: Hourly;
  unit: string;
  rainfall: boolean;
}) {
  const known = hourly.values.filter((value) => value !== null);
  if (known.length === 0) return null;
  const low = rainfall ? 0 : Math.min(...known);
  const high = Math.max(...known);
  // Without a smallest span, millimetres of noise on a steady river would look like a flood.
  const least = rainfall ? 1 : Math.max(0.05, Math.abs(high) * 0.02);
  const span = Math.max(high - low, least);
  const base = rainfall ? 0 : (low + high - span) / 2;
  const step = (WIDTH - 4) / (hourly.values.length - 1);
  const x = (index: number) => 2 + index * step;
  const y = (value: number) => HEIGHT - 2 - ((value - base) / span) * (HEIGHT - 4);
  // The current hour of rainfall is still being filled, so it isn't counted as missing.
  const missing = hourly.values.slice(0, -1).filter((value) => value === null).length;
  const label = [
    rainfall
      ? `Hourly rainfall over 48 hours, up to ${formatNumber(high, unit)}`
      : `Last 48 hours, ${formatNumber(low, unit)} to ${formatNumber(high, unit)}`,
    missing > 0 ? `${missing} ${missing === 1 ? "hour" : "hours"} missing` : null,
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-8 w-30 shrink-0 text-accent"
    >
      <title>{label}</title>
      {rainfall
        ? hourly.values.map((value, index) =>
            value === null ? null : (
              // A dry hour keeps a hairline, so it differs from a missing one.
              <rect
                key={index}
                x={x(index) - step / 2 + 0.25}
                width={step - 0.5}
                y={Math.min(y(value), HEIGHT - 2.5)}
                height={Math.max(HEIGHT - 2 - y(value), 0.5)}
                fill="currentColor"
              />
            ),
          )
        : runs(hourly.values).map(({ start, values }) =>
            values.length === 1 ? (
              <circle key={start} cx={x(start)} cy={y(values[0])} r="1.25" fill="currentColor" />
            ) : (
              <polyline
                key={start}
                points={values.map((value, i) => `${x(start + i)},${y(value)}`).join(" ")}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ),
          )}
    </svg>
  );
}
