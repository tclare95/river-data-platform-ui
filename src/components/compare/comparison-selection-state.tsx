"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";
import { compareParams, readCompareQuery, type ComparisonPresentation } from "@/lib/compare";
import { periodRel, type ComparisonPeriod } from "@/lib/history/range";

type Selection = {
  ids: string[];
  period: Partial<ComparisonPeriod>;
  presentation: ComparisonPresentation;
};

function useSelectionParams({ ids, period, presentation }: Selection) {
  const current = useSearchParams();
  return compareParams(
    ids,
    period.range,
    period.window,
    current ? readCompareQuery(current).presentation : presentation,
  );
}

export function ComparisonSelectionLink({
  ids,
  period,
  presentation,
  path = "/compare",
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & Selection & { path?: string }) {
  const params = useSelectionParams({ ids, period, presentation });
  const search = path === "/" && ids.length === 0 ? "" : params.toString();
  return (
    <Link href={search ? `${path}?${search}` : path} rel={periodRel(period.window)} {...props} />
  );
}

export function ComparisonSelectionFields(selection: Selection) {
  return [...useSelectionParams(selection)].map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}
