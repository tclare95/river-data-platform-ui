"use client";

import { use } from "react";
import { describeLatest, FRESHNESS_LABEL, NO_DEPTH, Time } from "@/components/latest-reading";
import { ObservationSummaryStats } from "@/components/observation-summary";
import { useServerNow } from "@/components/server-clock";
import { EmptyState, ErrorState } from "@/components/states";
import { sentenceCase } from "@/lib/format";
import {
  supportsObservationSummary,
  type ObservationSummary,
} from "@/lib/history/observation-summary";
import { qualityLabel } from "@/lib/labels";
import { epochMs } from "@/lib/rdp/contract";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";

/** Whole hours and minutes, or days and hours past two days: "3 h 10 min", "4 d 2 h". */
function ageText(ms: number): string | null {
  if (!(ms > 0)) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes >= 2 * 1440)
    return `${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes} min`;
}

/** The gauge page's reading, labelled by its age now, so a page left open doesn't go on calling it recent. */
export function LatestSection({
  measurement,
  latest,
  checkedAt,
}: {
  measurement: PublicMeasurement;
  latest: PublicLatest | null;
  checkedAt: string | null;
}) {
  const now = useServerNow();
  const view = describeLatest(measurement, latest, now);
  const heading = (text: string) => (
    <h2 id="latest" className="text-lg font-semibold tracking-tight">
      {text}
    </h2>
  );

  if (view.state === "unavailable") {
    return (
      <section aria-labelledby="latest">
        {heading("Latest reading")}
        <ErrorState title="Reading unavailable" className="mt-3" />
      </section>
    );
  }
  if (view.state === "no_observations") {
    return (
      <section aria-labelledby="latest">
        {heading("Latest reading")}
        <EmptyState title="No latest reading" className="mt-3" />
      </section>
    );
  }

  const stale = view.freshness === "stale";
  const quality = qualityLabel(view.quality);
  const age =
    stale && latest?.kind === "instantaneous" && latest.observedAt && now !== null
      ? ageText(now - epochMs(latest.observedAt))
      : null;
  return (
    <section aria-labelledby="latest">
      {heading(stale ? "Last known reading" : "Latest reading")}
      <div className="mt-3 rounded-lg border border-line bg-surface px-5 py-5 sm:px-6">
        <p className="text-4xl font-semibold tracking-tight tabular-nums">
          {view.value ?? <span className="text-xl font-medium text-ink-muted">{NO_DEPTH}</span>}
        </p>
        <p className="mt-2 text-ink-muted">
          {view.lead}
          {view.when}
          {view.freshness === "fresh" && supportsObservationSummary(measurement)
            ? ` · ${FRESHNESS_LABEL.fresh}`
            : null}
        </p>
        {view.freshness !== "fresh" ? (
          <p className="mt-3 font-medium">
            {FRESHNESS_LABEL[view.freshness]}
            {age ? <span className="font-normal text-ink-muted"> · {age} old</span> : null}
          </p>
        ) : null}
        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-3 text-sm text-ink-muted">
          {quality ? (
            <div className="flex gap-1.5">
              <dt>Quality</dt>
              <dd className="text-ink">{sentenceCase(quality)}</dd>
            </div>
          ) : null}
          {checkedAt ? (
            <div className="flex gap-1.5">
              <dt>Checked</dt>
              <dd className="text-ink">
                <Time value={checkedAt} />
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    </section>
  );
}

/** Streams the summary the server is still loading. */
export function RecentChanges({
  measurement,
  summary,
}: {
  measurement: PublicMeasurement;
  summary: Promise<ObservationSummary>;
}) {
  return <ObservationSummaryStats measurement={measurement} summary={use(summary)} />;
}
