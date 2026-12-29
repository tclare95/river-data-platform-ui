import type { ReactNode } from "react";
import { ageInDays, formatNumber, formatPeriod, formatTime } from "@/lib/format";
import { shownFreshness } from "@/lib/freshness";
import type { OverviewItem } from "@/lib/overview";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";

export function Time({ value }: { value: string }) {
  return <time dateTime={value}>{formatTime(value)}</time>;
}

export type LatestView =
  | { state: "unavailable" }
  | { state: "no_observations" }
  | {
      state: "available";
      /** `null` when the interval has no reportable depth (ineligible quality). */
      value: string | null;
      /** When the value applies, phrased for its kind: an instant ("at …") or a period ("in the … to …"). */
      when: ReactNode;
      /** Sentence lead for `when` on its own line: "Observed " or "Total ". */
      lead: string;
      freshness: PublicLatest["freshness"];
      /** The time stated in `when`, or `null` when RDP gives none. */
      time: string | null;
      quality: string | null;
    };

/**
 * One reading of RDP's latest state. Availability is RDP's verdict and freshness is the shown label; a missing or
 * failed latest read is unavailable, never zero.
 */
export function describeLatest(
  measurement: PublicMeasurement,
  latest: PublicLatest | null,
  /** The server's time, or null if unknown. */
  now: number | null,
): LatestView {
  if (!latest || latest.status === "unavailable") return { state: "unavailable" };
  if (latest.status === "no_observations") return { state: "no_observations" };

  if (latest.kind === "period_total") {
    // A period total, never an instantaneous reading: always say what period it covers.
    const period = formatPeriod(measurement.periodSeconds ?? 0);
    const periodEnd = latest.labelConvention !== "unverified" ? latest.periodEnd : null;
    const when =
      periodEnd !== null ? (
        <>
          in the {period} to <Time value={periodEnd} />
        </>
      ) : latest.label ? (
        <>
          in the {period} labelled <Time value={latest.label} />
        </>
      ) : (
        <>in a {period} period</>
      );
    const reportable = latest.eligible !== false && latest.totalMm !== null;
    return {
      state: "available",
      value: reportable ? formatNumber(latest.totalMm!, measurement.unit) : null,
      when,
      lead: "Total ",
      freshness: shownFreshness(
        {
          freshness: latest.freshness,
          time: periodEnd ?? latest.label,
          usable: reportable,
        },
        measurement.expectedIntervalSeconds,
        now,
      ),
      time: periodEnd ?? latest.label,
      quality: latest.quality,
    };
  }

  if (latest.value === null || latest.observedAt === null) return { state: "unavailable" };
  return {
    state: "available",
    value: formatNumber(latest.value, measurement.unit),
    when: (
      <>
        at <Time value={latest.observedAt} />
      </>
    ),
    lead: "Observed ",
    freshness: shownFreshness(
      { freshness: latest.freshness, time: latest.observedAt, usable: true },
      measurement.expectedIntervalSeconds,
      now,
    ),
    time: latest.observedAt,
    quality: latest.quality,
  };
}

export const FRESHNESS_LABEL = {
  fresh: "Recent",
  stale: "Stale",
  unknown: "Freshness unknown",
} as const;

export const NO_DEPTH = "Depth failed quality checks";

/** One-line summary for listings. Freshness is mentioned only when it qualifies the reading. */
export function LatestLine({
  measurement,
  latest,
  now,
  showFreshness = false,
}: {
  measurement: PublicMeasurement;
  latest: OverviewItem["latest"];
  now: number | null;
  showFreshness?: boolean;
}) {
  if (latest === "loading") return <span className="text-ink-muted">Loading reading</span>;
  const view = describeLatest(measurement, latest, now);
  if (view.state === "unavailable")
    return <span className="text-ink-muted">Latest reading unavailable</span>;
  if (view.state === "no_observations")
    return <span className="text-ink-muted">No latest reading</span>;
  const age =
    view.freshness !== "fresh" && view.time ? ageInDays(view.time, now ?? undefined) : null;
  return (
    <span>
      {view.value ? (
        <span className="font-medium text-ink tabular-nums">{view.value}</span>
      ) : (
        <span className="text-ink-muted">{NO_DEPTH}</span>
      )}{" "}
      <span className="text-ink-muted">{view.when}</span>
      {showFreshness || view.freshness !== "fresh" ? (
        <span className="whitespace-nowrap">
          <span className="text-ink-muted"> · </span>
          <span className="font-medium text-ink">{FRESHNESS_LABEL[view.freshness]}</span>
          {age ? ` · ${age}` : null}
        </span>
      ) : null}
    </span>
  );
}
