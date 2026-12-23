import Link from "next/link";
import { periods, type Resolution } from "@/lib/rdp/aggregates";
import { SummaryHistory, readSummary } from "./summary-history";
import { rangeClass } from "./history-controls";
import { Suspense, use } from "react";
import { CoverageNote, knownGaps } from "@/components/history/history-controls";
import { Announce } from "@/components/history/announce";
import { MeasurementPeriodNav } from "@/components/history/measurement-period-nav";
import { HistoryChart } from "@/components/history/history-chart";
import { ObservationTable } from "@/components/history/observation-table";
import { RainfallHistory } from "@/components/history/rainfall-history";
import { Time } from "@/components/latest-reading";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { loadChartHistory, type HistoryResult } from "@/lib/history/load";
import {
  comparisonWindowLabel,
  HISTORY_RANGES,
  historyHref,
  periodRel,
  rangeWindow,
  type ComparisonPeriod,
  type HistoryWindow,
} from "@/lib/history/range";
import { hasRainfallReadings } from "@/lib/history/rainfall-totals";
import { buildSeries } from "@/lib/history/series";
import { measurementPath, parameterLabel } from "@/lib/labels";
import type { PublicMeasurement } from "@/lib/rdp/public";
import { getRdpClient } from "@/lib/rdp/server";

const STATUS_ID = "history-status";

function periodSpan({ range, window }: ComparisonPeriod) {
  return window ? comparisonWindowLabel(window) : HISTORY_RANGES[range].label;
}

function HistoryBody({
  measurement,
  period,
  result,
}: {
  measurement: PublicMeasurement;
  period: ComparisonPeriod;
  result: HistoryResult;
}) {
  const span = periodSpan(period);
  const none = period.window ? `No readings for ${span}` : `No readings in the last ${span}`;
  if (result.status === "unavailable") {
    return (
      <ErrorState
        title="History unavailable"
        action={
          <a
            href={historyHref(measurement.measurementId, period)}
            rel={periodRel(period.window)}
            className="link"
          >
            Retry
          </a>
        }
      />
    );
  }
  if (result.status === "too_large") {
    return (
      <EmptyState title={`Too many readings for ${span}`}>
        <Announce targetId={STATUS_ID} text={`Too many readings for ${span}`} />
        Choose a shorter range.
      </EmptyState>
    );
  }
  if (result.status === "deferred") return null;
  if ("intervals" in result) {
    return (
      <div className="space-y-4">
        <Announce
          targetId={STATUS_ID}
          text={
            hasRainfallReadings(result)
              ? period.window
                ? `Showing ${span}`
                : `Showing ${span} of rainfall history`
              : none
          }
        />
        <RainfallHistory
          key={historyHref(measurement.measurementId, period)}
          history={result}
          span={span}
          fixed={Boolean(period.window)}
        />
        <div className="space-y-1">
          <CoverageNote coverage={result.coverage} window={result} />
          <p className="text-sm text-ink-muted">
            Retrieved <Time value={result.retrievedAt} /> · UK time
          </p>
        </div>
      </div>
    );
  }

  const label = parameterLabel(measurement.parameter);
  if (result.observations.length === 0) {
    return (
      <div className="space-y-3">
        <Announce targetId={STATUS_ID} text={none} />
        <EmptyState title={none} />
        <CoverageNote coverage={result.coverage} window={result} />
      </div>
    );
  }

  const gaps = knownGaps(result.coverage);
  const { missing } = buildSeries(result.observations, measurement.expectedIntervalSeconds, gaps);
  return (
    <div className="space-y-4">
      <Announce
        targetId={STATUS_ID}
        text={period.window ? `Showing ${span}` : `Showing ${span} of history`}
      />
      <HistoryChart
        readings={result.observations}
        from={result.from}
        to={result.to}
        expectedIntervalSeconds={measurement.expectedIntervalSeconds}
        knownGaps={gaps}
        unit={measurement.unit}
        parameterLabel={label}
      />
      <div className="space-y-1">
        {missing.length > 0 ? (
          <p className="text-sm text-ink-muted">
            {missing.length} {missing.length === 1 ? "gap" : "gaps"} in readings
          </p>
        ) : null}
        <CoverageNote coverage={result.coverage} window={result} />
        <p className="text-sm text-ink-muted">
          Retrieved <Time value={result.retrievedAt} /> · UK time
        </p>
      </div>
      <details className="group">
        <summary className="cursor-pointer py-2 font-medium text-accent">
          Readings table ({result.observations.length.toLocaleString("en-GB")})
        </summary>
        <div className="mt-3">
          <ObservationTable
            readings={result.observations}
            unit={measurement.unit}
            parameterLabel={label}
            expectedIntervalSeconds={measurement.expectedIntervalSeconds}
            knownGaps={gaps}
          />
        </div>
      </details>
    </div>
  );
}

function LoadedHistory({
  measurement,
  period,
  result,
}: {
  measurement: PublicMeasurement;
  period: ComparisonPeriod;
  result: Promise<HistoryResult>;
}) {
  return <HistoryBody measurement={measurement} period={period} result={use(result)} />;
}

/** Never rejects: configuration and transport failures are the `unavailable` state. */
async function readHistory(measurement: PublicMeasurement, window: HistoryWindow) {
  try {
    return await loadChartHistory(
      getRdpClient(),
      measurement.measurementId,
      measurement.kind,
      window,
    );
  } catch {
    return { status: "unavailable" } as const;
  }
}

/**
 * Observed history for the selected range. Streams under its own boundary so the latest reading is never held
 * back by a multi-page history read.
 */
export function MeasurementHistory({
  resolution,
  measurement,
  period,
  now,
}: {
  measurement: PublicMeasurement;
  period: ComparisonPeriod;
  now: number;
  resolution?: Resolution;
}) {
  const { measurementId } = measurement;
  return (
    <section aria-labelledby="history">
      <h2 id="history" className="text-lg font-semibold tracking-tight">
        History
      </h2>
      <MeasurementPeriodNav
        measurementId={measurementId}
        period={period}
        now={now}
        summary={resolution !== undefined}
      />
      <nav aria-label="Summarised history" className="mt-3 flex flex-wrap gap-1">
        {Object.entries(periods).map(([key, period]) => (
          <Link
            key={key}
            prefetch={false}
            scroll={false}
            aria-current={key === resolution ? "page" : undefined}
            className={rangeClass(key === resolution)}
            href={`${measurementPath(measurement.measurementId)}?range=${key}`}
          >
            {period.label}
          </Link>
        ))}
      </nav>
      <p id={STATUS_ID} role="status" className="sr-only" />
      <div className="mt-4">
        {resolution ? (
          <Suspense
            key={resolution}
            fallback={<LoadingState label="Loading summaries" lines={6} />}
          >
            <SummaryHistory
              result={readSummary(measurement.measurementId, resolution)}
              measurement={measurement}
              resolution={resolution}
              statusId={STATUS_ID}
            />
          </Suspense>
        ) : period.window === null ? null : (
          <Suspense
            key={historyHref(measurementId, period)}
            fallback={
              <LoadingState label={`Loading history for ${periodSpan(period)}`} lines={6} />
            }
          >
            <LoadedHistory
              measurement={measurement}
              period={period}
              result={readHistory(measurement, period.window ?? rangeWindow(period.range, now))}
            />
          </Suspense>
        )}
      </div>
    </section>
  );
}
