import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { RainfallHistory } from "@/components/history/rainfall-history";
import type { HistoryResult } from "@/lib/history/load";

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number }> }) =>
      cloneElement(children, { width: 360, height: 256 } as { width: number }),
  };
});

// Loaded apart from the page. The first load can outlast a query.
await import("@/components/history/rainfall-chart");

type History = Extract<HistoryResult, { intervals: unknown }>;
const interval: History["intervals"][number] = {
  label: "2026-11-20T00:00:00Z",
  labelConvention: "period_end",
  periodStart: "2026-11-19T23:45:00Z",
  periodEnd: "2026-11-20T00:00:00Z",
  totalMm: 0.0125,
  eligible: true,
  quality: null,
  ineligibleReason: null,
  revision: 2,
};
const history: History = {
  status: "ok",
  from: "2026-11-20T00:00:00Z",
  to: "2026-11-20T01:15:00Z",
  retrievedAt: "2026-11-20T02:00:00Z",
  periodSeconds: 900,
  pages: 1,
  coverage: { status: "unknown", gaps: [] },
  window: null,
  windowUnavailable: null,
  intervals: [
    interval,
    {
      ...interval,
      label: "2026-11-20T00:15:00Z",
      periodStart: "2026-11-20T00:00:00Z",
      periodEnd: "2026-11-20T00:15:00Z",
      totalMm: 0,
    },
    {
      ...interval,
      label: "2026-11-20T00:45:00Z",
      labelConvention: "unverified",
      periodStart: null,
      periodEnd: null,
      totalMm: 0.25,
    },
    {
      ...interval,
      label: "2026-11-20T01:00:00Z",
      labelConvention: "period_start",
      periodStart: "2026-11-20T01:00:00Z",
      periodEnd: "2026-11-20T01:15:00Z",
      totalMm: null,
      eligible: false,
      ineligibleReason: "QualitySuspect",
    },
  ],
};

it("uses physical bounds for bars and only the label for unverified timing", async () => {
  render(<RainfallHistory history={history} span="7 days" />);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Rainfall view" }), "native");
  const chart = await screen.findByRole("img", { name: /1 missing · 1 excluded/ });
  const bar = within(chart).getByText(/19 Nov, 23:45 to 20 Nov, 00:00 · 0\.0125 mm/).parentElement!;
  expect(bar.tagName).toBe("rect");
  expect(Number(bar.getAttribute("width"))).toBeGreaterThan(0);
  const unverified = within(chart).getByText(
    /00:45 \(source label, timing unverified\) · 0\.25 mm/,
  ).parentElement!;
  expect(unverified.tagName).toBe("line");
  expect(unverified.getAttribute("x1")).toBe(unverified.getAttribute("x2"));
  expect(within(chart).getByText(/ · 0 mm/).parentElement?.tagName).toBe("line");
  expect(within(chart).getByText(/ · Excluded/).parentElement?.tagName).toBe("path");
  expect(chart).not.toHaveTextContent("00:30");

  await userEvent.click(screen.getByText("Readings table (4)"));
  const table = screen.getByRole("table", { name: /^Rainfall readings in mm/ });
  expect(within(table).getByText("Excluded")).toBeVisible();
  expect(within(table).getByText("Suspect quality")).toBeVisible();
  expect(
    within(table).getByText("Timing unverified").closest("tr")?.querySelectorAll("time"),
  ).toHaveLength(1);
  expect(within(table).getByText("0", { selector: "td" })).toBeVisible();
  expect(within(table).getByText("0.0125")).toBeVisible();
  expect(
    within(table)
      .getByText(/No reading for label/)
      .closest("tr"),
  ).toHaveTextContent("00:30");
});

it("plots the complete Stone backfill across the midnight period-end boundary", async () => {
  // Environment Agency OGL v3.0. Projection of RDP HistoricalRainfallTests, 4 September 2026 UTC.
  const depths = [
    1.8, 1.2, 1.2, 1.0, 0.8, 0.4, 1.0, 0.2, 1.0, 2.8, 0.8, 2.0, 0.2, 0.0, 0.4, 0.2, 0.4, 0.4, 0.6,
    0.6, 0.2, 0.6, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0,
  ];
  const start = Date.parse("2026-09-04T00:00:00Z");
  const at = (slot: number) => new Date(start + slot * 900000).toISOString();
  const day: History = {
    ...history,
    from: at(0),
    to: at(96),
    intervals: depths.map((totalMm, i) => ({
      ...interval,
      revision: 1,
      label: at(i + 1),
      periodStart: at(i),
      periodEnd: at(i + 1),
      totalMm,
      quality: '{"quality":"Unchecked","completeness":"Complete"}',
    })),
  };
  render(<RainfallHistory history={day} span="24 hours" />);
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Rainfall view" }),
    "cumulative",
  );
  const chart = await screen.findByRole("img", { name: /total since chart start/i });
  expect(within(chart).getByText(/17\.8 mm · 96\/96 usable intervals/)).toBeInTheDocument();
  expect(chart).not.toHaveTextContent("17.8000000");
});
