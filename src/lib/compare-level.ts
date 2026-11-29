import type { SeriesReading } from "@/lib/history/series";
import type { PublicMeasurement } from "@/lib/rdp/public";

export const LEVEL_VIEWS = {
  absolute: "Absolute observed levels",
  baseline: "Change from first observation",
  normalised: "Min-max normalised",
} as const;

export type LevelView = keyof typeof LEVEL_VIEWS;

export function isRiverLevel(measurement: PublicMeasurement) {
  return measurement.kind === "instantaneous" && measurement.parameter === "level";
}

export function levelChangeUnit(unit: string) {
  return /^(mASD|mAOD|mODN)$/.test(unit) ? "m" : unit;
}

type LevelTransform =
  | { status: "insufficient" | "constant" }
  | { status: "ok"; baseline?: SeriesReading; value: (observed: number) => number };

/** Readings are in source-time order and already clipped to the displayed window, including any shift. */
export function levelTransform(
  view: Exclude<LevelView, "absolute">,
  readings: readonly SeriesReading[],
): LevelTransform {
  const first = readings[0];
  if (!first || (view === "normalised" && readings.length < 2)) {
    return { status: "insufficient" };
  }
  if (view === "baseline") {
    return { status: "ok", baseline: first, value: (observed) => observed - first.value };
  }

  let min = first.value;
  let max = first.value;
  for (const { value } of readings) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (min === max) return { status: "constant" };
  return { status: "ok", value: (observed) => (observed - min) / (max - min) };
}
