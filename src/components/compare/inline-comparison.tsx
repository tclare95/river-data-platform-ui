"use client";

import { lazy, Suspense, useEffect, useId, useState } from "react";
import { Button } from "@/components/button";
import { ComparisonPeriodNav } from "@/components/compare/comparison-period-nav";
import { lazyPart } from "@/components/lazy-part";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { compareParams, type ComparisonHistory, type ComparisonPresentation } from "@/lib/compare";
import {
  comparisonWindowLabel,
  HISTORY_RANGES,
  type ComparisonPeriod,
  type HistoryWindow,
} from "@/lib/history/range";

const ComparisonBody = lazyPart(
  () =>
    lazy(async () => ({
      default: (await import("./comparison-body")).ComparisonBody,
    })),
  "Comparison didn’t load",
);

type Result = ComparisonHistory | "unavailable" | "too_large";
type LoadedWindow = { query: string; now: number; window: HistoryWindow };

type PresentationProps = {
  presentation: ComparisonPresentation;
  onPresentationChange: (presentation: ComparisonPresentation) => void;
};

function InlineHistory({
  query,
  period,
  count,
  statusId,
  onWindowLoaded,
  ...presentationProps
}: PresentationProps & {
  query: string;
  period: ComparisonPeriod;
  count: number;
  statusId: string;
  onWindowLoaded: (window: LoadedWindow) => void;
}) {
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/measurements/comparison?${query}`, {
          signal: controller.signal,
        });
        const result = response.ok
          ? ((await response.json()) as ComparisonHistory)
          : response.status === 413
            ? "too_large"
            : "unavailable";
        if (!controller.signal.aborted) {
          if (result && typeof result === "object" && result.data && result.window) {
            onWindowLoaded({ query, window: result.window, now: Date.now() });
            setResult(result);
          } else {
            setResult(result === "too_large" ? result : "unavailable");
          }
        }
      } catch {
        if (!controller.signal.aborted) setResult("unavailable");
      }
    }
    void load();
    return () => controller.abort();
  }, [query, attempt, onWindowLoaded]);

  const loading = (
    <LoadingState
      label={`Loading ${period.window ? comparisonWindowLabel(period.window) : HISTORY_RANGES[period.range].label} for ${count} measurements`}
      lines={8}
    />
  );
  if (result === "too_large") {
    return (
      <EmptyState title="Too many readings for this comparison">
        Choose a shorter range or remove a measurement.
      </EmptyState>
    );
  }
  if (result === "unavailable") {
    return (
      <ErrorState
        title="Comparison unavailable"
        action={
          <Button
            onClick={() => {
              setResult(undefined);
              setAttempt((current) => current + 1);
            }}
          >
            Retry
          </Button>
        }
      />
    );
  }
  if (!result) return loading;
  return (
    <Suspense fallback={loading}>
      <ComparisonBody
        sides={result.data}
        window={result.window}
        period={period}
        statusId={statusId}
        {...presentationProps}
      />
    </Suspense>
  );
}

export function InlineComparison({
  ids,
  period,
  onPeriodChange,
  ...presentationProps
}: PresentationProps & {
  ids: readonly string[];
  period: ComparisonPeriod;
  onPeriodChange: (period: ComparisonPeriod) => void;
}) {
  const query = compareParams(ids, period.range, period.window).toString();
  const statusId = useId();
  const [loaded, setLoaded] = useState<LoadedWindow>();
  return (
    <section aria-labelledby="explorer-comparison" className="mt-5 min-w-0">
      <h2 id="explorer-comparison" tabIndex={-1} className="text-lg font-semibold tracking-tight">
        Comparison history
      </h2>
      <ComparisonPeriodNav
        period={period}
        now={loaded?.now}
        rollingWindow={loaded?.query === query ? loaded.window : undefined}
        onChange={onPeriodChange}
      />
      <p key={query} id={statusId} role="status" className="sr-only" />
      {period.window !== null ? (
        <div className="mt-4">
          <InlineHistory
            key={query}
            query={query}
            period={period}
            count={ids.length}
            statusId={statusId}
            onWindowLoaded={setLoaded}
            {...presentationProps}
          />
        </div>
      ) : null}
    </section>
  );
}
