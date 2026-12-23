import { epochMs, type Coverage, type CoverageGap } from "@/lib/rdp/contract";
import type { HistoryWindow } from "./range";

export type CoverageSpan = HistoryWindow & { state: "verified" | CoverageGap["reason"] };

/**
 * RDP's reviewed evidence for one window, in time order. RDP lists every unreviewed interval as an `unknown` gap, so
 * the time between listed gaps is verified. A verdict its own gaps do not explain verifies nothing.
 */
export function coverageSpans(coverage: Coverage, window: HistoryWindow): CoverageSpan[] {
  const explained =
    coverage.status === "complete" ||
    coverage.gaps.some(({ reason }) => coverage.status === "partial" || reason === "unknown");
  const end = epochMs(window.to);
  const spans: CoverageSpan[] = [];
  const add = (from: number, to: number, state: CoverageSpan["state"]) =>
    spans.push({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), state });
  let at = epochMs(window.from);
  const gaps = [...coverage.gaps].sort((a, b) => epochMs(a.from) - epochMs(b.from));
  for (const gap of gaps) {
    const from = Math.max(epochMs(gap.from), at);
    const to = Math.min(epochMs(gap.to), end);
    if (to <= from) continue;
    if (explained && from > at) add(at, from, "verified");
    add(from, to, gap.reason);
    at = to;
  }
  if (explained && at < end) add(at, end, "verified");
  return spans;
}
