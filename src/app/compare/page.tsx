import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Comparison } from "@/components/compare/comparison";
import {
  ComparisonSelectionFields,
  ComparisonSelectionLink,
} from "@/components/compare/comparison-selection-state";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";
import { Attribution, FixtureNote } from "@/components/provenance";
import { EmptyState, ErrorState } from "@/components/states";
import {
  COMPARE_SLOTS,
  compareHref,
  compareParams,
  comparisonLabel,
  needsMoreCompareAxes,
  readCompareQuery,
} from "@/lib/compare";
import { loadComparable, loadComparison } from "@/lib/compare-load";
import { DEFAULT_RANGE } from "@/lib/history/range";
import { parameterLabel } from "@/lib/labels";
import type { PublicMeasurement } from "@/lib/rdp/public";

export const metadata: Metadata = { title: "Compare" };

const ERROR_ID = "compare-error";

/** A first pair to try: two measurements at one station, else the first two listed. */
function suggestion(options: readonly PublicMeasurement[]) {
  for (const first of options) {
    const second = options.find(
      (other) => other.stationId === first.stationId && other.measurementId !== first.measurementId,
    );
    if (second) return [first, second] as const;
  }
  return options.length >= 2 ? ([options[0], options[1]] as const) : null;
}

export default async function ComparePage({ searchParams }: PageProps<"/compare">) {
  // Rendered per request: never prerender observations into static HTML at build time.
  await connection();
  const [catalogue, params] = await Promise.all([loadComparable(), searchParams]);
  const query = readCompareQuery(params);

  if (catalogue.status === "unavailable") {
    return (
      <PageMain>
        <PageHeader title="Compare measurements" />
        <ErrorState title="Measurements are unavailable right now" className="mt-8">
          Please try again in a few minutes.
        </ErrorState>
      </PageMain>
    );
  }

  const options = catalogue.measurements;
  const uniqueIds = new Set(query.ids);
  const selected = [...uniqueIds].flatMap((id) => {
    const measurement = options.find((item) => item.measurementId === id);
    return measurement ? [measurement] : [];
  });
  const ids = selected.map(({ measurementId }) => measurementId);
  const { range, window, presentation } = query;
  const viewParams = compareParams(ids, range, window, presentation);
  const now = new Date().getTime();
  const error =
    query.repeated || selected.length < uniqueIds.size
      ? "One of those measurements isn’t available to compare. Choose another."
      : selected.length < query.ids.length
        ? "Choose different measurements."
        : needsMoreCompareAxes(selected)
          ? "These measurements need more than two separate axes because of their types, units, level datums or rainfall periods. Remove a measurement to compare them."
          : null;
  const ready = selected.length >= 2 && !error;
  const candidates = options
    .filter(({ measurementId }) => !ids.includes(measurementId))
    .map((measurement) => ({
      measurement,
      incompatible: needsMoreCompareAxes([...selected, measurement]),
    }));
  const hasIncompatible = candidates.some(({ incompatible }) => incompatible);
  const canAdd = candidates.some(({ incompatible }) => !incompatible);

  const example = suggestion(options);

  return (
    <PageMain>
      <PageHeader title="Compare measurements" />
      <ComparisonSelectionLink
        ids={ids}
        period={ids.length ? { range: range === DEFAULT_RANGE ? undefined : range, window } : {}}
        presentation={presentation}
        path="/"
        prefetch={false}
        className="link mt-2 inline-flex min-h-10 items-center"
      >
        Back to explorer
      </ComparisonSelectionLink>
      {catalogue.mode === "fixture" ? <FixtureNote className="mt-4" /> : null}

      {options.length < 2 ? (
        <EmptyState title="Not enough measurements to compare yet" className="mt-8" />
      ) : (
        <>
          {selected.length ? (
            <ul aria-label="Selected measurements" className="mt-6 flex flex-wrap gap-2">
              {selected.map((measurement, index) => (
                <li
                  key={measurement.measurementId}
                  className="flex items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm"
                >
                  {comparisonLabel(measurement)}
                  <ComparisonSelectionLink
                    ids={ids.filter((_, i) => i !== index)}
                    period={{ range, window }}
                    presentation={presentation}
                    prefetch={false}
                    aria-label={`Remove ${comparisonLabel(measurement)}`}
                    className="link inline-flex min-h-11 items-center"
                  >
                    Remove
                  </ComparisonSelectionLink>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? (
            <p id={ERROR_ID} role="alert" className="mt-4 text-sm font-medium text-danger">
              {error}
            </p>
          ) : null}

          {selected.length < COMPARE_SLOTS.length && candidates.length ? (
            <form action="/compare" method="get" aria-label="Choose measurements" className="mt-4">
              <ComparisonSelectionFields
                ids={ids}
                period={{ range, window }}
                presentation={presentation}
              />
              <label htmlFor="compare-add" className="block text-sm font-medium">
                {selected.length ? "Add a measurement" : "Choose a measurement"}
              </label>
              <div className="mt-1.5 flex max-w-copy gap-2">
                <select
                  id="compare-add"
                  name={COMPARE_SLOTS[selected.length]}
                  defaultValue=""
                  required
                  aria-describedby={
                    [error && ERROR_ID, hasIncompatible && "compare-scales"]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  className="h-11 min-w-0 flex-1 rounded-md border border-line-input bg-surface px-2 text-base"
                >
                  <option value="" disabled>
                    Choose a measurement
                  </option>
                  {candidates.map(({ measurement, incompatible }) => (
                    <option
                      key={measurement.measurementId}
                      value={measurement.measurementId}
                      disabled={incompatible}
                    >
                      {comparisonLabel(measurement)}
                      {incompatible ? " · Needs a third axis" : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={!canAdd}
                  className="h-11 rounded-md bg-accent px-4 text-sm font-semibold text-surface hover:bg-accent-strong disabled:opacity-50"
                >
                  Add
                </button>
              </div>
              {hasIncompatible ? (
                <p id="compare-scales" className="mt-2 text-sm text-ink-muted">
                  The chart supports two axes. Measurements that need a third have a different type,
                  unit, level datum or rainfall period.
                </p>
              ) : null}
            </form>
          ) : selected.length === COMPARE_SLOTS.length ? (
            <p className="mt-3 text-sm text-ink-muted">Four measurements selected.</p>
          ) : null}

          {ready ? (
            <Comparison
              key={viewParams.toString() + (window === null ? ":invalid" : "")}
              ids={ids}
              period={{ range, window }}
              now={now}
              initialPresentation={presentation}
              results={window === null ? null : loadComparison(selected, range, window, now)}
            />
          ) : example && !error && selected.length === 0 ? (
            <p className="mt-6 text-sm text-ink-muted">
              For example,{" "}
              <Link
                className="link"
                href={compareHref(example.map(({ measurementId }) => measurementId))}
                prefetch={false}
              >
                {example[0].stationId === example[1].stationId
                  ? `${example[0].name} ${parameterLabel(example[0].parameter).toLowerCase()} and ${parameterLabel(example[1].parameter).toLowerCase()}`
                  : `${example[0].name} and ${example[1].name}`}
              </Link>
              .
            </p>
          ) : null}
        </>
      )}

      <Attribution measurements={ready ? selected : options} />
    </PageMain>
  );
}
