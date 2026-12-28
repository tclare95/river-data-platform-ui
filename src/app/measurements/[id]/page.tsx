import { MeasurementAction } from "@/components/community";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, use, type ReactNode } from "react";
import { PageMain } from "@/components/container";
import { MeasurementHistory } from "@/components/history/measurement-history";
import { describeLatest, FRESHNESS_LABEL, NO_DEPTH, Time } from "@/components/latest-reading";
import { ObservationSummaryStats } from "@/components/observation-summary";
import { PageHeader } from "@/components/page-header";
import { Attribution, FixtureNote } from "@/components/provenance";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { sentenceCase } from "@/lib/format";
import {
  cadenceLabel,
  datumLabel,
  datumSummary,
  measurementPath,
  parameterLabel,
  qualityLabel,
} from "@/lib/labels";
import { compareHref } from "@/lib/compare";
import { loadObservationSummary } from "@/lib/history/load-observation-summary";
import {
  supportsObservationSummary,
  type ObservationSummary,
} from "@/lib/history/observation-summary";
import { resolutionOf } from "@/lib/rdp/aggregates";
import { periodRel, readHistoryPeriod } from "@/lib/history/range";
import { loadMeasurementDetail } from "@/lib/measurement-detail";
import { epochMs } from "@/lib/rdp/contract";
import type { PublicHealth, PublicLatest, PublicMeasurement } from "@/lib/rdp/public";

type Props = PageProps<"/measurements/[id]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  const detail = await loadMeasurementDetail((await params).id);
  if (detail.status !== "ok") return { title: "Measurement" };
  const { name, parameter } = detail.measurement;
  return { title: `${name} ${parameterLabel(parameter).toLowerCase()}` };
}

/** Whole hours and minutes, or days and hours past two days: "3 h 10 min", "4 d 2 h". */
function ageText(ms: number): string | null {
  if (!(ms > 0)) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes >= 2 * 1440)
    return `${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes} min`;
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

function LatestSection({
  measurement,
  latest,
  checkedAt,
  now,
}: {
  measurement: PublicMeasurement;
  latest: PublicLatest | null;
  checkedAt: string | null;
  now: number;
}) {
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
    stale && latest?.kind === "instantaneous" && latest.observedAt && checkedAt
      ? ageText(epochMs(checkedAt) - epochMs(latest.observedAt))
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
            {age ? (
              <span className="font-normal text-ink-muted"> · {age} old when checked</span>
            ) : null}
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

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="py-3 sm:grid sm:grid-cols-3 sm:gap-4">
      <dt className="text-sm text-ink-muted">{term}</dt>
      <dd className="mt-0.5 sm:col-span-2 sm:mt-0">{children}</dd>
    </div>
  );
}

function RecentChanges({
  measurement,
  summary,
}: {
  measurement: PublicMeasurement;
  summary: Promise<ObservationSummary>;
}) {
  return <ObservationSummaryStats measurement={measurement} summary={use(summary)} />;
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
    <div className="mt-8 max-w-copy">
      <LatestSection measurement={measurement} latest={latest} checkedAt={checkedAt} now={now} />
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
