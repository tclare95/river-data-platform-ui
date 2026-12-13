import Link from "next/link";
import { useId, type ReactNode } from "react";
import { Button } from "@/components/button";
import { ObservationSummaryDisclosure } from "@/components/observation-summary-disclosure";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { formatPeriod } from "@/lib/format";
import { measurementPath, parameterLabel } from "@/lib/labels";
import type { PublicMeasurement } from "@/lib/rdp/public";
import type { PublicUpstreamMeasurements } from "@/lib/rdp/upstream-measurements";

export type CatchmentDiscovery =
  | { status: "loading" | "unavailable" | "release-changed" | "catchment-changed" }
  | { status: "result"; data: PublicUpstreamMeasurements };

export function CatchmentMeasurements({
  discovery,
  find,
  refreshTrace,
  comparisonAction,
}: {
  discovery: CatchmentDiscovery;
  find: () => void;
  refreshTrace: () => void;
  comparisonAction: (measurement: PublicMeasurement) => ReactNode;
}) {
  const titleId = useId();
  const result = discovery.status === "result" ? discovery.data : undefined;
  const available = result?.status === "available" ? result : undefined;
  const counts = available?.meta.counts;
  const stationCount = available?.data.length ?? 0;
  const loading = discovery.status === "loading";
  const refreshNeeded =
    discovery.status === "release-changed" || discovery.status === "catchment-changed";
  const omitted = available?.omittedMeasurements ?? 0;

  return (
    <section aria-labelledby={titleId} className="space-y-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="font-semibold">
          Measurements
        </h2>
        {refreshNeeded || discovery.status === "unavailable" ? (
          <Button onClick={refreshNeeded ? refreshTrace : find}>
            {refreshNeeded ? "Refresh catchment" : "Retry"}
          </Button>
        ) : null}
      </div>
      {loading ? (
        <LoadingState label="Finding measurements" lines={1} className="px-3 py-3" />
      ) : null}
      {refreshNeeded ? (
        <ErrorState
          title={
            discovery.status === "release-changed" ? "River network updated" : "Catchment changed"
          }
          className="px-3 py-2"
        />
      ) : null}
      {discovery.status === "unavailable" ? (
        <ErrorState title="Measurement search unavailable" className="px-3 py-2" />
      ) : null}
      {result && !available ? (
        <EmptyState
          title={
            result.status === "location_not_matched" ? "No river match" : "Catchment unavailable"
          }
          className="px-3 py-2"
        />
      ) : null}
      {available && counts ? (
        <>
          <div role="status" className="space-y-1 text-sm text-ink-muted">
            {stationCount > 0 ? (
              <p>
                {stationCount} {stationCount === 1 ? "station" : "stations"} in the modelled
                catchment
              </p>
            ) : (
              <EmptyState
                title={
                  omitted > 0
                    ? "Matching measurements unavailable"
                    : "No published measurements found"
                }
                className="px-3 py-2"
              />
            )}
            <Link className="link" href="/about#catchments">
              How stations are included
            </Link>
            {stationCount > 0 && omitted > 0 ? <p>Some measurements unavailable</p> : null}
            {counts.unknown + counts.ambiguous > 0 ? (
              <p>Excluded · missing or uncertain locations ({counts.unknown + counts.ambiguous})</p>
            ) : null}
            {counts.nearBoundary > 0 ? (
              <p>Excluded · uncertain boundary locations ({counts.nearBoundary})</p>
            ) : null}
            {available.networkCoverage.completeness === "incomplete" ? (
              <p>Partial upstream network coverage</p>
            ) : null}
          </div>
          {stationCount > 0 ? (
            <ul
              aria-label="Stations inside the modelled catchment"
              className="divide-y divide-line"
            >
              {available.data.map(({ measurements }) => {
                const [station] = measurements;
                return (
                  <li key={station.stationId} className="py-2">
                    <h3 className="text-sm font-semibold">{station.name}</h3>
                    <p className="text-sm text-ink-muted">
                      {station.source.label}
                      {station.position
                        ? ` · Position resolution ${station.position.precisionMetres} m`
                        : " · No verified map position"}
                    </p>
                    <ul>
                      {measurements.map((measurement) => (
                        <li
                          key={measurement.measurementId}
                          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1 text-sm"
                        >
                          <Link
                            className="link"
                            href={measurementPath(measurement.measurementId)}
                            prefetch={false}
                          >
                            {parameterLabel(measurement.parameter)} ({measurement.unit}
                            {measurement.periodSeconds
                              ? ` per ${formatPeriod(measurement.periodSeconds)}`
                              : ""}
                            )
                          </Link>
                          {measurement.networkRelationship === "not_assessed" ? (
                            <span className="text-ink-muted">Upstream connection unverified</span>
                          ) : null}
                          {comparisonAction(measurement)}
                          <ObservationSummaryDisclosure measurement={measurement} />
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
