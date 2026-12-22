import { cx } from "@/lib/cx";
import { coverageSpans, type CoverageSpan } from "@/lib/history/coverage";
import { comparisonWindowLabel, type HistoryWindow } from "@/lib/history/range";
import type { Coverage, CoverageGap } from "@/lib/rdp/contract";

export function rangeClass(active: boolean) {
  return cx(
    "inline-flex min-h-10 items-center rounded px-3 text-sm font-medium",
    active ? "bg-accent text-surface" : "text-accent hover:bg-canvas",
  );
}

export type KnownGap = CoverageGap & { reason: Exclude<CoverageGap["reason"], "unknown"> };

const SPAN_LABEL: Record<CoverageSpan["state"], string> = {
  verified: "Verified",
  unknown: "Unverified",
  not_collected: "Not collected",
  source_outage: "Source outage",
  legacy_unrecoverable: "Not recoverable from earlier records",
};

export function knownGaps(coverage: Coverage): KnownGap[] {
  return coverage.gaps.filter((gap): gap is KnownGap => gap.reason !== "unknown");
}

/** Longer lists are folded away. */
const MAX_OPEN_SPANS = 6;

/** RDP's coverage verdict in plain words, with its dates. Unknown is never presented as complete. */
export function CoverageNote({ coverage, window }: { coverage: Coverage; window: HistoryWindow }) {
  const spans = coverageSpans(coverage, window);
  const verified = spans.some(({ state }) => state === "verified");
  const dated = spans.some(({ state }) => state !== "verified" && state !== "unknown") || verified;
  const list = (
    <ul className="mt-1 list-disc pl-5">
      {spans.map((span) => (
        <li key={span.from}>
          {SPAN_LABEL[span.state]}: {comparisonWindowLabel(span)}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="text-sm text-ink-muted">
      <a className="link" href="/about#coverage">
        {coverage.status === "complete"
          ? "Complete coverage"
          : coverage.status === "partial"
            ? "Partial coverage"
            : verified
              ? "Coverage partly verified"
              : "Coverage unverified"}
      </a>
      {coverage.status === "complete" || !dated ? null : spans.length > MAX_OPEN_SPANS ? (
        <details>
          <summary className="cursor-pointer py-1 text-accent">
            Coverage dates ({spans.length})
          </summary>
          {list}
        </details>
      ) : (
        list
      )}
    </div>
  );
}
