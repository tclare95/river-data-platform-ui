import { MeasurementAction } from "@/components/community";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { PageMain } from "@/components/container";
import { MeasurementHistory } from "@/components/history/measurement-history";
import { Time } from "@/components/latest-reading";
import { LatestSection, RecentChanges } from "@/components/latest-section";
import { PageHeader } from "@/components/page-header";
import { Attribution, FixtureNote } from "@/components/provenance";
import { ServerClock } from "@/components/server-clock";
import { LoadingState } from "@/components/states";
import {
  cadenceLabel,
  datumLabel,
  datumSummary,
  measurementPath,
  parameterLabel,
} from "@/lib/labels";
import { compareHref } from "@/lib/compare";
import { loadObservationSummary } from "@/lib/history/load-observation-summary";
import { supportsObservationSummary } from "@/lib/history/observation-summary";
import { resolutionOf } from "@/lib/rdp/aggregates";
import { periodRel, readHistoryPeriod } from "@/lib/history/range";
import { loadMeasurementDetail } from "@/lib/measurement-detail";
import type { PublicHealth, PublicLatest, PublicMeasurement } from "@/lib/rdp/public";

type Props = PageProps<"/measurements/[id]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  const detail = await loadMeasurementDetail((await params).id);
  if (detail.status !== "ok") return { title: "Measurement" };
  const { name, parameter } = detail.measurement;
  return { title: `${name} ${parameterLabel(parameter).toLowerCase()}` };
}

const SOURCE_STATE: Record<PublicHealth["sourceState"], string> = {
  healthy: "Responding",
  failed: "Last request failed",
  unknown: "Not known",
};

function Provenance({
  measurement,
  latest,
  checkedAt,
  health,
}: {
  measurement: PublicMeasurement;
  latest: PublicLatest | null;
  checkedAt: string | null;
  health: PublicHealth | null;
}) {
  const observedAt =
    latest?.status === "available"
      ? latest.kind === "instantaneous"
        ? latest.observedAt
        : latest.label
      : null;
  const notAvailable = <span className="text-ink-muted">Not available</span>;
  return (
    <details className="mt-4">
      <summary className="cursor-pointer py-2 font-medium text-accent">Source and timing</summary>
      <dl className="mt-1 divide-y divide-line">
        <Fact term={latest?.kind === "period_total" ? "Latest period label" : "Last reading"}>
          {observedAt ? <Time value={observedAt} /> : notAvailable}
        </Fact>
        <Fact term="Last saved">
          {health?.lastPersistedAt ? <Time value={health.lastPersistedAt} /> : notAvailable}
        </Fact>
        <Fact term="Source last checked">
          {health?.lastAttemptAt ? (
            <>
              <Time value={health.lastAttemptAt} /> · {SOURCE_STATE[health.sourceState]}
            </>
          ) : (
            notAvailable
          )}
        </Fact>
        <Fact term="Checked">{checkedAt ? <Time value={checkedAt} /> : notAvailable}</Fact>
        {measurement.locationEvidence ? (
          <Fact term="Station record">
            <a className="link" href={measurement.locationEvidence}>
              {measurement.source.label}
            </a>
          </Fact>
        ) : null}
        <Fact term="Type">{parameterLabel(measurement.parameter)}</Fact>
        <Fact term="Unit">{measurement.unit}</Fact>
        {datumSummary(measurement) ? (
          <Fact term="Datum">{datumLabel(measurement.datum)}</Fact>
        ) : null}
        <Fact term="Measurement ID">
          <code className="text-sm break-all">{measurement.measurementId}</code>
        </Fact>
      </dl>
      <Link className="link text-sm" href="/about#readings">
        Reading times and quality
      </Link>
    </details>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4">
      <dt className="text-sm text-ink-muted">{term}</dt>
      <dd className="mt-0.5 sm:col-span-2 sm:mt-0">{children}</dd>
    </div>
  );
}

export default async function MeasurementPage({ params, searchParams }: Props) {
  await connection();
  const detail = await loadMeasurementDetail((await params).id);
  if (detail.status === "not_found") notFound();

  const back = (
    <Link href="/" className="link text-sm">
      Back to map
    </Link>
  );

  if (detail.status === "unavailable") {
    return (
      <PageMain>
        {back}
        <div role="alert" className="mt-4">
          <PageHeader title="Measurement unavailable" />
        </div>
      </PageMain>
    );
  }

  const { measurement, latest, checkedAt, health, related, mode } = detail;
  const type = parameterLabel(measurement.parameter);
  const { range: selected, from, to } = await searchParams;
  const period = readHistoryPeriod(selected, from, to);
  const resolution = from === undefined && to === undefined ? resolutionOf(selected) : undefined;
  const now = new Date().getTime();
  const datum = datumSummary(measurement);
  const summary = [measurement.watercourseName, measurement.unit, datum]
    .filter(Boolean)
    .join(" · ");
  const rainfall = measurement.kind === "period_total";
  const latestSection = (
    <ServerClock servedAt={now}>
      <div className="mt-8 max-w-copy">
        <LatestSection measurement={measurement} latest={latest} checkedAt={checkedAt} />
        {supportsObservationSummary(measurement) ? (
          <section aria-labelledby="recent-changes" className="mt-4 space-y-2">
            <h2 id="recent-changes" className="text-lg font-semibold tracking-tight">
              Recent changes
            </h2>

            <Suspense fallback={<LoadingState label="Loading recent changes" lines={2} />}>
              <RecentChanges
                measurement={measurement}
                summary={loadObservationSummary(measurement, latest)}
              />
            </Suspense>
          </section>
        ) : null}
      </div>
    </ServerClock>
  );
  return (
    <PageMain>
      {back}
      <div className="mt-4">
        <PageHeader title={`${measurement.name} ${type.toLowerCase()}`} description={summary} />
        {measurement.source.followable ? (
          <MeasurementAction action="follow" target={measurement.measurementId} />
        ) : null}
      </div>
      {mode === "fixture" ? <FixtureNote className="mt-4" /> : null}

      {rainfall ? null : latestSection}

      <div className="mt-10">
        <MeasurementHistory
          measurement={measurement}
          period={period}
          now={now}
          resolution={resolution}
        />
        <p className="mt-4">
          <Link
            href={compareHref(
              [measurement, ...related.slice(0, 1)].map(({ measurementId }) => measurementId),
              period.range,
              period.window,
            )}
            rel={periodRel(period.window)}
            prefetch={false}
            className="link text-sm"
          >
            Compare
          </Link>
        </p>
      </div>

      {rainfall ? latestSection : null}

      <section aria-labelledby="details" className="mt-10 max-w-copy">
        <h2 id="details" className="text-lg font-semibold tracking-tight">
          Details
        </h2>
        <dl className="mt-1 divide-y divide-line">
          <Fact term="Reporting">
            {cadenceLabel(
              measurement.kind,
              measurement.periodSeconds ?? measurement.expectedIntervalSeconds,
            )}
          </Fact>
          <Fact term="Source">{measurement.source.label}</Fact>
        </dl>
        <Provenance
          measurement={measurement}
          latest={latest}
          checkedAt={checkedAt}
          health={health}
        />
      </section>

      {related.length > 0 ? (
        <section aria-labelledby="related" className="mt-10">
          <h2 id="related" className="text-lg font-semibold tracking-tight">
            Also at {measurement.name}
          </h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {related.map((other) => (
              <li key={other.measurementId}>
                <Link
                  href={measurementPath(other.measurementId)}
                  className="inline-flex min-h-10 items-center rounded-md border border-line-strong bg-surface px-3.5 text-sm font-medium text-accent hover:bg-canvas"
                >
                  {parameterLabel(other.parameter)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Attribution measurements={[measurement]} />
    </PageMain>
  );
}
