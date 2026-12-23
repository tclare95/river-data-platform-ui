import { describe, expect, it } from "vitest";
import { coverageSpans } from "@/lib/history/coverage";

const day = (date: number) => `2026-11-${String(date).padStart(2, "0")}T00:00:00.000Z`;
const window = { from: day(1), to: day(11) };

describe("coverageSpans", () => {
  it("verifies only the time between listed gaps, clipped to the window", () => {
    expect(
      coverageSpans(
        {
          status: "unknown",
          gaps: [
            { from: "2026-11-05T00:00:00.0000000Z", to: day(6), reason: "source_outage" },
            { from: "2026-10-01T00:00:00Z", to: day(3), reason: "unknown" },
            { from: day(6), to: day(7), reason: "unknown" },
            { from: day(20), to: day(21), reason: "not_collected" },
          ],
        },
        window,
      ),
    ).toEqual([
      { from: day(1), to: day(3), state: "unknown" },
      { from: day(3), to: day(5), state: "verified" },
      { from: day(5), to: day(6), state: "source_outage" },
      { from: day(6), to: day(7), state: "unknown" },
      { from: day(7), to: day(11), state: "verified" },
    ]);
  });

  it.each(["unknown", "partial"] as const)("verifies nothing for %s without dates", (status) => {
    expect(coverageSpans({ status, gaps: [] }, window)).toEqual([]);
  });

  it("verifies nothing for unknown coverage whose gaps do not say what is unknown", () => {
    const gap = { from: day(5), to: day(6), reason: "source_outage" } as const;
    expect(coverageSpans({ status: "unknown", gaps: [gap] }, window)).toEqual([
      { from: gap.from, to: gap.to, state: "source_outage" },
    ]);
  });

  it("verifies the whole window only when RDP says complete", () => {
    expect(coverageSpans({ status: "complete", gaps: [] }, window)).toEqual([
      { ...window, state: "verified" },
    ]);
  });
});
