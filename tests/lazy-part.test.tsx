import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HistoryChartProps } from "@/components/history/history-chart";

const chart = vi.hoisted(() => ({ load: vi.fn<() => Promise<void>>() }));
// Next swaps this in for the App Router when it builds. The other version handles errors itself.
vi.mock("next/dynamic", async () => {
  const { default: dynamic } = await import("next/dist/shared/lib/app-dynamic");
  return { default: "default" in dynamic ? dynamic.default : dynamic };
});
vi.mock("@/components/history/history-chart", async () => {
  await chart.load();
  return { HistoryChart: () => <p>Chart</p> };
});

const props: HistoryChartProps = {
  readings: [{ observedAt: "2026-11-18T00:00:00Z", value: 1 }],
  from: "2026-11-13T00:00:00Z",
  to: "2026-11-20T00:00:00Z",
  expectedIntervalSeconds: 900,
  knownGaps: [],
  unit: "mASD",
  parameterLabel: "Water level",
};
beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

it("keeps the page when a chart's code fails to load, and loads it on retry", async () => {
  let fail: (error: Error) => void;
  chart.load.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  const { HistoryChart } = await import("@/components/history/lazy-charts");
  render(
    <>
      <p>1.25 mASD</p>
      <HistoryChart {...props} />
    </>,
  );
  const loading = screen.getByRole("status");
  expect(loading).toHaveTextContent("Loading chart");
  expect(loading).toHaveClass("min-h-70");

  await act(async () => fail(new Error("offline")));
  expect(await screen.findByRole("alert")).toHaveTextContent("Chart didn’t load");
  expect(screen.getByText("1.25 mASD")).toBeVisible();

  chart.load.mockResolvedValue();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Chart")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(document.body).not.toHaveFocus();
});
