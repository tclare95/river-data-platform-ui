"use client";

import { useRouter } from "next/navigation";
import { ComparisonPeriodNav } from "@/components/compare/comparison-period-nav";
import { historyHref, type ComparisonPeriod } from "@/lib/history/range";

/** The comparison period controls for one station, so both views take the same presets and UTC dates. */
export function MeasurementPeriodNav({
  measurementId,
  period,
  now,
  summary,
}: {
  measurementId: string;
  period: ComparisonPeriod;
  now: number;
  summary: boolean;
}) {
  const router = useRouter();
  const hrefFor = (next: ComparisonPeriod) => historyHref(measurementId, next);
  return (
    <ComparisonPeriodNav
      period={period}
      now={now}
      summary={summary}
      hrefFor={hrefFor}
      onChange={(next) => router.push(hrefFor(next), { scroll: false })}
    />
  );
}
