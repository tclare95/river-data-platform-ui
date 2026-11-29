"use client";

import { Suspense, use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ComparisonBody } from "@/components/compare/comparison-body";
import { ComparisonPeriodNav } from "@/components/compare/comparison-period-nav";
import { LoadingState } from "@/components/states";
import {
  compareHref,
  comparisonPresentationParams,
  readCompareQuery,
  type ComparisonHistory,
  type ComparisonPresentation,
} from "@/lib/compare";
import { comparisonWindowLabel, HISTORY_RANGES, type ComparisonPeriod } from "@/lib/history/range";

const STATUS_ID = "compare-status";

function LoadedComparison({
  period,
  results,
  presentation,
  onPresentationChange,
}: {
  period: ComparisonPeriod;
  results: Promise<ComparisonHistory>;
  presentation: ComparisonPresentation;
  onPresentationChange: (presentation: ComparisonPresentation) => void;
}) {
  const { data, window } = use(results);
  return (
    <ComparisonBody
      period={period}
      sides={data}
      window={window}
      statusId={STATUS_ID}
      presentation={presentation}
      onPresentationChange={onPresentationChange}
    />
  );
}

export function Comparison({
  ids,
  period,
  now,
  initialPresentation,
  results,
}: {
  ids: string[];
  period: ComparisonPeriod;
  now: number;
  initialPresentation: ComparisonPresentation;
  results: Promise<ComparisonHistory> | null;
}) {
  const router = useRouter();
  const [presentation, setPresentation] = useState(initialPresentation);
  const periodPath = compareHref(ids, period.range, period.window);

  useEffect(() => {
    function restore() {
      if (location.pathname !== "/compare") return;
      const query = readCompareQuery(new URLSearchParams(location.search));
      if (compareHref(query.ids, query.range, query.window) === periodPath) {
        setPresentation(query.presentation);
      }
    }
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [periodPath]);

  function updatePresentation(next: ComparisonPresentation) {
    const url = new URL(location.href);
    for (const [name, value] of Object.entries(comparisonPresentationParams(ids, next))) {
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    if (url.href !== location.href) window.history.pushState(null, "", url);
    setPresentation(next);
  }

  function hrefFor({ range, window }: ComparisonPeriod) {
    return compareHref(ids, range, window, presentation);
  }

  const span = period.window
    ? comparisonWindowLabel(period.window)
    : HISTORY_RANGES[period.range].label;
  return (
    <section aria-labelledby="comparison" className="mt-10">
      <h2 id="comparison" className="text-lg font-semibold tracking-tight">
        History
      </h2>
      <ComparisonPeriodNav
        now={now}
        period={period}
        hrefFor={hrefFor}
        onChange={(next) => router.push(hrefFor(next), { scroll: false })}
      />
      <p id={STATUS_ID} role="status" className="sr-only" />
      {results ? (
        <div className="mt-4">
          <Suspense
            fallback={
              <LoadingState label={`Loading ${span} for ${ids.length} measurements`} lines={8} />
            }
          >
            <LoadedComparison
              period={period}
              results={results}
              presentation={presentation}
              onPresentationChange={updatePresentation}
            />
          </Suspense>
        </div>
      ) : null}
    </section>
  );
}
