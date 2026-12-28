import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LatestSection, RecentChanges } from "@/components/latest-section";
import { ServerClock } from "@/components/server-clock";
import type { ObservationSummary } from "@/lib/history/observation-summary";
import type { PublicLatest, PublicMeasurement } from "@/lib/rdp/public";
import { forgetServerTime } from "@/lib/server-clock";

const MINUTE = 60_000;
const NOW = Date.parse("2026-11-26T12:00:00Z");
const OBSERVED = "2026-11-26T11:45:00Z";
const measurement = {
  measurementId: "greta-level",
  parameter: "level",
  kind: "instantaneous",
  unit: "mASD",
  expectedIntervalSeconds: 900,
} as PublicMeasurement;
const latest = {
  kind: "instantaneous",
  status: "available",
  freshness: "fresh",
  observedAt: OBSERVED,
  value: 1.2,
  quality: null,
} as PublicLatest;
const summary = Promise.resolve<ObservationSummary>({
  status: "available",
  to: OBSERVED,
  changes: [{ hours: 1, change: 0.1 }],
  recent: { rate: 0.1, trend: "Rising", from: "2026-11-26T10:45:00Z", elapsedMinutes: 60 },
  day: null,
});
const page = (
  <ServerClock servedAt={NOW}>
    <LatestSection measurement={measurement} latest={latest} checkedAt="2026-11-26T12:00:00Z" />
    <Suspense>
      <RecentChanges measurement={measurement} summary={summary} />
    </Suspense>
  </ServerClock>
);

describe("a gauge page left open", () => {
  beforeEach(() => {
    // This device's clock is two hours slow.
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval", "performance"],
      now: NOW - 120 * MINUTE,
    });
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    cleanup();
    forgetServerTime();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const open = () => act(async () => void render(page));

  it("becomes stale at 90 minutes and drops the changes after three hours, without a request", async () => {
    await open();
    expect(screen.getByRole("region", { name: "Latest reading" })).toHaveTextContent("Recent");
    act(() => void vi.advanceTimersByTime(74 * MINUTE));
    expect(screen.getByRole("region", { name: "Latest reading" })).toHaveTextContent("Recent");
    act(() => void vi.advanceTimersByTime(MINUTE));
    const region = screen.getByRole("region", { name: "Last known reading" });
    expect(region).toHaveTextContent("Stale · 1 h 30 min old");
    expect(region).not.toHaveTextContent("Recent");
    expect(screen.getByText("Rising at 11:45")).toBeVisible();

    act(() => void vi.advanceTimersByTime(90 * MINUTE));
    expect(screen.getByText("Rising at 11:45")).toBeVisible();
    act(() => void vi.advanceTimersByTime(MINUTE));
    expect(screen.queryByText(/Rising/)).toBeNull();
    expect(screen.getByText("Last reading 26 Nov, 11:45")).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("catches up as soon as a sleeping tab is shown again", async () => {
    await open();
    // No timer ran while it slept.
    vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getByRole("region", { name: "Last known reading" })).toHaveTextContent("Stale");
    expect(screen.queryByText(/Rising/)).toBeNull();
  });

  it("first renders the same on the server and in the browser", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const html = renderToString(page);
    container.innerHTML = html;
    expect(container).toHaveTextContent("Recent");
    const onRecoverableError = vi.fn();
    const root = await act(async () => hydrateRoot(container, page, { onRecoverableError }));
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container).toHaveTextContent("Recent");
    act(() => root.unmount());
    container.remove();
  });
});
