import Link from "next/link";
import { Time } from "@/components/latest-reading";
import { cx } from "@/lib/cx";
import { HISTORY_RANGES, type HistoryRange } from "@/lib/history/range";
import type { Coverage, CoverageGap } from "@/lib/rdp/contract";

export function rangeClass(active: boolean) {
  return cx(
    "inline-flex min-h-10 items-center rounded px-3 text-sm font-medium",
    active ? "bg-accent text-surface" : "text-accent hover:bg-canvas",
  );
}

export type KnownGap = CoverageGap & { reason: Exclude<CoverageGap["reason"], "unknown"> };

const GAP_REASON: Record<KnownGap["reason"], string> = {
  not_collected: "Not collected",
  source_outage: "Source outage",
  legacy_unrecoverable: "Not recoverable from earlier records",
};

export function knownGaps(coverage: Coverage): KnownGap[] {
  return coverage.gaps.filter((gap): gap is KnownGap => gap.reason !== "unknown");
}

/** Range links for pages and buttons for history loaded in place. */
export function RangeNav({
  range,
  hrefFor,
  prefetch,
  onRangeChange,
}: {
  range: HistoryRange | undefined;
} & (
  | { hrefFor: (range: HistoryRange) => string; prefetch?: false; onRangeChange?: never }
  | { onRangeChange: (range: HistoryRange) => void; hrefFor?: never; prefetch?: never }
)) {
  return (
    <nav aria-label="History range">
      <ul className="flex flex-wrap gap-1 rounded-md border border-line-strong bg-surface p-1">
        {(["7d", "30d"] as const).map((key) => (
          <li key={key}>
            {hrefFor ? (
              <Link
                href={hrefFor(key)}
                prefetch={prefetch}
                scroll={false}
                aria-current={key === range ? "page" : undefined}
                className={rangeClass(key === range)}
              >
                {HISTORY_RANGES[key].label}
              </Link>
            ) : (
              <button
                type="button"
                aria-pressed={key === range}
                onClick={() => onRangeChange(key)}
                className={rangeClass(key === range)}
              >
                {HISTORY_RANGES[key].label}
              </button>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** RDP's coverage verdict in plain words. Unknown is never presented as complete. */
export function CoverageNote({ coverage, utc = false }: { coverage: Coverage; utc?: boolean }) {
  const gaps = knownGaps(coverage);
  const time = (value: string) =>
    utc ? (
      <time dateTime={value}>{`${value.slice(0, 16).replace("T", " ")} UTC`}</time>
    ) : (
      <Time value={value} />
    );
  return (
    <div className="text-sm text-ink-muted">
      <a className="link" href="/about#coverage">
        {coverage.status === "complete"
          ? "Complete coverage"
          : coverage.status === "unknown"
            ? "Coverage unverified"
            : "Partial coverage"}
      </a>
      {gaps.length > 0 ? (
        <ul className="mt-1 list-disc pl-5">
          {gaps.map((gap) => (
            <li key={gap.from}>
              {GAP_REASON[gap.reason]}: {time(gap.from)} to {time(gap.to)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
