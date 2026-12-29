import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LatestLine } from "@/components/latest-reading";
import { MeasurementList } from "@/components/measurement-list";
import { ServerClock } from "@/components/server-clock";
import { groupByStation } from "@/lib/discovery";
import { shownFreshness } from "@/lib/freshness";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";
import { forgetServerTime, noteResponseTime, noteServerTime, serverNow } from "@/lib/server-clock";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const reading = { freshness: "stale", time: ago(31), usable: true } as const;

afterEach(() => {
  cleanup();
  forgetServerTime();
  vi.useRealTimers();
});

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
      return <LatestLine measurement={measurement} latest={latest} now={NOW} showFreshness />;
    };
    const { rerender } = render(line(89));
    expect(screen.getByText("Recent")).toBeVisible();
    expect(screen.getByText("26 Nov, 10:31")).toBeVisible();
    rerender(line(91));
    expect(screen.getByText("Stale")).toBeVisible();
    expect(screen.getByText("26 Nov, 10:29")).toBeVisible();
  });
});

describe("server time", () => {
  const measurement = {
    measurementId: "greta-level",
    stationId: "greta",
    name: "Greta",
    parameter: "level",
    unit: "mASD",
    expectedIntervalSeconds: 900,
  } as PublicMeasurement;
  const list = (minutes: number, freshness: "fresh" | "stale" = "stale") => {
    const latest = {
      kind: "instantaneous",
      status: "available",
      freshness,
      observedAt: ago(minutes),
      value: 1.2,
      quality: null,
    } as PublicLatest;
    return (
      <MeasurementList
        groups={groupByStation([{ measurement, latest }])}
        latestById={new Map([[measurement.measurementId, latest]])}
      />
    );
  };
  const slowDevice = () =>
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval", "performance"],
      now: NOW - 2 * 3_600_000,
    });

  it("keeps an old reading stale when this device's clock is slow", () => {
    slowDevice();
    render(<ServerClock servedAt={NOW}>{list(180)}</ServerClock>);
    expect(screen.getByText("Stale")).toBeVisible();
  });

  it("goes on counting while the page stays open", () => {
    slowDevice();
    render(<ServerClock servedAt={NOW}>{list(88)}</ServerClock>);
    expect(screen.queryByText("Stale")).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.queryByText("Stale")).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Stale")).toBeVisible();
  });

  it("doesn't go back when an earlier page is restored", () => {
    slowDevice();
    const { unmount } = render(<ServerClock servedAt={NOW}>{list(80)}</ServerClock>);
    unmount();
    vi.advanceTimersByTime(20 * 60_000);
    render(<ServerClock servedAt={NOW}>{list(80)}</ServerClock>);
    expect(screen.getByText("Stale")).toBeVisible();
  });

  it("allows for the age of a cached response, and never turns back", () => {
    slowDevice();
    const headers = { date: new Date(NOW).toUTCString(), age: "600" };
    noteResponseTime(new Response(null, { headers }));
    expect(serverNow()).toBe(NOW + 600_000);
    noteServerTime(NOW);
    noteResponseTime(new Response(null));
    expect(serverNow()).toBe(NOW + 600_000);
  });

  it("keeps RDP's verdict without a server time, unless the device's clock is already past the limit", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    expect(shownFreshness(reading, 900, null)).toBe("stale");
    expect(shownFreshness({ ...reading, freshness: "fresh" }, 900, null)).toBe("fresh");
    expect(shownFreshness({ ...reading, freshness: "fresh", time: ago(91) }, 900, null)).toBe(
      "stale",
    );
  });
});
