import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LatestLine } from "@/components/latest-reading";
import { shownFreshness } from "@/lib/freshness";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const reading = { freshness: "stale", time: ago(31), usable: true } as const;

afterEach(() => vi.useRealTimers());

describe("shown freshness", () => {
  it.each([
    [31, "fresh"],
    [89, "fresh"],
    [90, "stale"],
    [91, "stale"],
  ])("labels a 15-minute gauge %i minutes old %s, whatever RDP says", (minutes, expected) => {
    for (const freshness of ["fresh", "stale"] as const)
      expect(shownFreshness({ ...reading, freshness, time: ago(minutes) }, 900, NOW)).toBe(
        expected,
      );
  });

  it("allows two intervals where that is longer", () => {
    expect(shownFreshness({ ...reading, time: ago(119) }, 3600, NOW)).toBe("fresh");
    expect(shownFreshness({ ...reading, time: ago(120) }, 3600, NOW)).toBe("stale");
  });

  it("never makes an unknown, unusable, undated or future reading fresh", () => {
    expect(shownFreshness({ ...reading, freshness: "unknown" }, 900, NOW)).toBe("unknown");
    expect(shownFreshness({ ...reading, usable: false }, 900, NOW)).toBe("stale");
    expect(shownFreshness({ ...reading, time: null }, 900, NOW)).toBe("stale");
    expect(shownFreshness({ ...reading, time: ago(-1) }, 900, NOW)).toBe("stale");
  });

  it("judges a total from the end of its period, and shows that time", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const measurement = {
      unit: "mm",
      periodSeconds: 900,
      expectedIntervalSeconds: 900,
    } as PublicMeasurement;
    const line = (end: number) => {
      const latest = {
        kind: "period_total",
        status: "available",
        freshness: "stale",
        label: ago(end + 15),
        labelConvention: "period_start",
        periodStart: ago(end + 15),
        periodEnd: ago(end),
        totalMm: 0.4,
        eligible: true,
        quality: null,
      } as PublicLatest;
      return <LatestLine measurement={measurement} latest={latest} showFreshness />;
    };
    const { rerender } = render(line(89));
    expect(screen.getByText("Recent")).toBeVisible();
    expect(screen.getByText("26 Nov, 10:31")).toBeVisible();
    rerender(line(91));
    expect(screen.getByText("Stale")).toBeVisible();
    expect(screen.getByText("26 Nov, 10:29")).toBeVisible();
  });
});
