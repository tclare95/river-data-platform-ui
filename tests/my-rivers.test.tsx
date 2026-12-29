import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Sparkline, runs } from "@/components/my-rivers/sparkline";
import type { Gauge, GaugesResponse } from "@/lib/my-rivers";
import type { GaugeReading, InstantReading } from "@/lib/rdp/gauge-reading";
import type { PublicMeasurement } from "@/lib/rdp/public";
import { SAVED_STORAGE_KEY } from "@/lib/saved";

const NOW = "2026-11-26T06:40:00Z";
const hourly = { from: "2026-11-24T06:00:00Z", values: Array<number | null>(49).fill(1) };

function gauge(
  id: string,
  river: string | undefined,
  change: number | null,
  extra: { measurement?: Partial<PublicMeasurement>; reading?: Partial<InstantReading> } = {},
): Gauge {
  return {
    measurement: {
      measurementId: `${id}-level`,
      stationId: id,
      name: id[0].toUpperCase() + id.slice(1),
      watercourseName: river,
      position: { latitude: 54.5, longitude: -2.1, precisionMetres: 10 },
      parameter: "level",
      kind: "instantaneous",
      unit: "mASD",
      datum: "ASD",
      expectedIntervalSeconds: 900,
      periodSeconds: null,
      source: { label: "Environment Agency", attribution: "Contains EA data." },
      ...extra.measurement,
    },
    reading: {
      kind: "instantaneous",
      measurementId: `${id}-level`,
      status: "available",
      observedAt: "2026-11-26T06:30:00Z",
      value: 1.234,
      quality: null,
      freshness: "fresh",
      changes: [
        { hours: 1, change: 0 },
        { hours: 6, change },
        { hours: 24, change: null },
      ],
      hourly,
      readAt: NOW,
      ...extra.reading,
    },
  };
}
const follow = (id: string) => ({
  key: `${id}-level`,
  label: `${id} · level (mASD)`,
  measurementId: `${id}-level`,
});

let gauges: Gauge[];
let missing: string[];
const fetched = vi.fn(async (url: string): Promise<Response> =>
  url.startsWith("/api/")
    ? Response.json({ gauges, missing, servedAt: NOW } satisfies GaugesResponse)
    : Response.error(),
);
// The order choice also lives for the session, so each test needs its own module.
async function show(
  follows: { key: string; label: string; measurementId: string | null }[] | null,
) {
  const { MyRivers } = await import("@/components/my-rivers/my-rivers");
  render(<MyRivers follows={follows} />);
}
const names = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
const row = (name: string) => screen.getByRole("link", { name }).closest("li")!;

// The first import can take seconds on a busy machine, which left the first test too little time.
beforeAll(async () => void (await import("@/components/my-rivers/my-rivers")), 60_000);
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  gauges = [
    gauge("greta", "River Greta", 0.05),
    gauge("middleton", "River Tees", null),
    gauge("barnard", "River Tees", 0.4),
    gauge("falls", undefined, -0.2),
  ];
  missing = [];
  fetched.mockClear();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const all = ["greta", "middleton", "barnard", "falls"].map(follow);

describe("My Rivers", () => {
  it("lists follows straight away, then makes one request for all of them", async () => {
    await show(all);
    expect(screen.getByRole("link", { name: "greta · level (mASD)" })).toHaveAttribute(
      "href",
      "/measurements/greta-level",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading readings");
    await screen.findByRole("heading", { name: "River Tees" });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0][0]).toBe(
      "/api/measurements/summaries?ids=barnard-level%2Cfalls-level%2Cgreta-level%2Cmiddleton-level",
    );
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["River Greta", "River Tees", "River not listed"]);
  });

  it("shows value, time, freshness and signed changes, and links onward", async () => {
    await show(all);
    await screen.findByRole("heading", { name: "River Tees" });
    const greta = row("Greta");
    expect(greta).toHaveTextContent("1.234 mASD");
    expect(greta).toHaveTextContent("Recent");
    expect(greta).toHaveTextContent("1 h0 m6 h+0.05 m24 hUnavailable");
    const link = (name: RegExp) => within(greta).getByRole("link", { name }).getAttribute("href");
    expect(link(/^Map/)).toBe("/?station=greta");
    expect(link(/^Compare/)).toBe("/compare?a=greta-level");
    expect(link(/^Upstream rainfall/)).toContain("direction=upstream");
  });

  it("labels a stale change with the time it ends", async () => {
    // Three hours old at NOW, the last moment changes are shown.
    const reading = { freshness: "stale", observedAt: "2026-11-26T03:40:00Z" } as const;
    gauges = [gauge("greta", "River Greta", 0.05, { reading })];
    await show([follow("greta")]);
    await screen.findByRole("heading", { name: "River Greta" });
    expect(row("Greta")).toHaveTextContent("26 Nov, 03:40 · Stale");
    expect(row("Greta")).toHaveTextContent("Change to 03:40");
    expect(row("Greta")).toHaveTextContent("6 h+0.05 m");
  });

  it("says when a change ends before the reading is stale", async () => {
    const reading = { freshness: "stale", observedAt: "2026-11-26T05:40:00Z" } as const;
    gauges = [gauge("greta", "River Greta", 0.05, { reading })];
    await show([follow("greta")]);
    await screen.findByRole("heading", { name: "River Greta" });
    expect(row("Greta")).toHaveTextContent("26 Nov, 05:40 · Recent");
    expect(row("Greta")).toHaveTextContent("Change to 05:40");
  });

  it("says when the oldest shared reading was checked, not when it was served", async () => {
    gauges[1] = gauge("middleton", "River Tees", null, {
      reading: { readAt: "2026-11-26T06:36:00.0000000Z" },
    });
    await show(all);
    await screen.findByRole("heading", { name: "River Tees" });
    expect(screen.getByRole("status")).toHaveTextContent("Checked 26 Nov, 06:36");
  });

  it("keeps a heading level above the gauges in every order", async () => {
    await show(all);
    await screen.findByRole("heading", { name: "River Tees" });
    await userEvent.selectOptions(screen.getByLabelText("Order by"), "Name");
    expect(screen.getByRole("heading", { level: 2, name: "Gauges" })).toBeInTheDocument();
  });

  it("credits each provider shown once, from the gauges' own source", async () => {
    const attribution = "Contains Natural Resources Wales information.";
    const source = { label: "Natural Resources Wales", attribution };
    gauges = [...gauges, gauge("teifi", "Afon Teifi", 0.1, { measurement: { source } })];
    await show([...all, follow("teifi")]);
    expect(await screen.findByText(`Contains EA data. ${attribution}`)).toBeVisible();
    cleanup();
    gauges = gauges.slice(-1);
    await show([follow("teifi")]);
    expect(await screen.findByText(attribution)).toBeVisible();
    expect(screen.queryByText(/EA data/)).toBeNull();
  });

  it("shares one card between measurements at a station", async () => {
    gauges = [
      gauge("greta", "River Greta", 0.05),
      gauge("greta", "River Greta", 3, {
        measurement: { measurementId: "greta-flow", parameter: "flow", unit: "m3/s" },
      }),
    ];
    await show([follow("greta"), { ...follow("greta"), measurementId: "greta-flow" }]);
    const card = (await screen.findByRole("heading", { level: 3, name: "Greta" })).closest("li")!;
    expect(within(card).getByRole("link", { name: "Flow" })).toHaveAttribute(
      "href",
      "/measurements/greta-flow",
    );
    expect(within(card).getByRole("link", { name: "Compare, Greta" })).toHaveAttribute(
      "href",
      "/compare?a=greta-level&b=greta-flow",
    );
    expect(within(card).getAllByRole("link", { name: /^Map/ })).toHaveLength(1);
  });

  it("hides changes once the reading is over three hours old", async () => {
    const reading = { freshness: "stale", observedAt: "2026-11-26T03:39:00Z" } as const;
    gauges = [gauge("greta", "River Greta", 0.05, { reading })];
    await show([follow("greta")]);
    await screen.findByRole("heading", { name: "River Greta" });
    expect(row("Greta")).toHaveTextContent("Stale");
    expect(row("Greta")).toHaveTextContent("Last reading 26 Nov, 03:39 · Stale");
    expect(row("Greta")).not.toHaveTextContent("+0.05");
  });

  it("orders by rise with unknown changes last, keeps units apart and remembers the choice", async () => {
    gauges.push(
      gauge("barnard", "River Tees", 30, {
        measurement: { measurementId: "barnard-flow", parameter: "flow", unit: "m3/s" },
      }),
    );
    const flow = { ...follow("barnard"), key: "barnard-flow", measurementId: "barnard-flow" };
    await show([...all, flow]);
    await screen.findByRole("heading", { name: "River Tees" });
    await userEvent.selectOptions(screen.getByLabelText("Order by"), "Biggest rise");
    expect(names().map((name) => name?.split(" ")[0])).toEqual([
      "Barnard",
      "Greta",
      "Falls",
      "Middleton",
      "Barnard",
    ]);
    expect(screen.getByRole("heading", { name: "Flow, change over 6 hours" })).toBeVisible();
    expect(fetched).toHaveBeenCalledTimes(1);
    cleanup();
    vi.resetModules();
    await show(all);
    expect(screen.getByLabelText("Order by")).toHaveValue("rise");
  });

  it("keeps withdrawn follows out of the request and lists them as no longer published", async () => {
    missing = ["falls-level"];
    gauges = gauges.slice(0, 3);
    await show([...all, { key: "old-level", label: "old-level", measurementId: null }]);
    const section = await screen.findByRole("region", { name: "Unavailable" });
    expect(within(section).getAllByText("No longer published")).toHaveLength(2);
    expect(section).toHaveTextContent("old-level");
    expect(fetched.mock.calls[0][0]).not.toContain("old-level");
  });

  it("keeps the readings that arrived when others failed, and retries on request", async () => {
    gauges[0] = { ...gauges[0], reading: null };
    await show(all);
    expect(await screen.findByRole("alert")).toHaveTextContent("1 of 4 readings unavailable");
    expect(row("Greta")).toHaveTextContent("Latest reading unavailable");
    expect(row("Barnard")).toHaveTextContent("1.234 mASD");
    gauges[0] = gauge("greta", "River Greta", 0.05);
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("keeps names and links when nothing could be read, and earlier readings when a refresh fails", async () => {
    fetched.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await show(all);
    expect(await screen.findByRole("alert")).toHaveTextContent("Readings unavailable");
    expect(screen.getByRole("link", { name: "greta · level (mASD)" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("heading", { name: "River Tees" });
    fetched.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("These are earlier readings");
    expect(row("Greta")).toHaveTextContent("1.234 mASD");
  });

  it("reads again on return after five minutes, not sooner", async () => {
    const listening = vi.spyOn(document, "addEventListener");
    await show(all);
    await screen.findByRole("heading", { name: "River Tees" });
    // The page starts listening just after it shows the readings, which can take longer on a busy machine.
    await waitFor(() =>
      expect(listening).toHaveBeenCalledWith("visibilitychange", expect.any(Function)),
    );
    listening.mockRestore();
    const later = vi.spyOn(Date, "now");
    const start = new Date().getTime();
    later.mockReturnValue(start + 60_000);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(fetched).toHaveBeenCalledTimes(1);
    later.mockReturnValue(start + 6 * 60_000);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    later.mockRestore();
  });

  it("reads this device's favourites when signed out, and stores nothing but the order", async () => {
    window.localStorage.setItem(
      SAVED_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        views: [
          { name: "Wales", query: "lon=-3.5&lat=52&zoom=8" },
          { name: "Tees morning", query: "a=barnard-level&b=middleton-level" },
        ],
        favourites: [
          { name: "Barnard", query: "station=barnard" },
          {
            name: "Elsewhere",
            query: "inventory=environment-agency%3A123&inventoryLon=-2&inventoryLat=54",
          },
        ],
      }),
    );
    const before = JSON.stringify(window.localStorage);
    gauges = [gauges[2]];
    await show(null);
    await screen.findByRole("heading", { name: "River Tees" });
    expect(fetched.mock.calls[0][0]).toBe("/api/measurements/summaries?stations=barnard");
    expect(screen.getByRole("region", { name: "Unavailable" })).toHaveTextContent("Elsewhere");
    const views = screen.getByRole("heading", { name: "Saved views on this device" });
    const items = within(views.closest("section")!).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Tees morningBarnard");
    expect(within(items[1]).getByRole("link")).toHaveAttribute(
      "href",
      expect.stringContaining("/?lon=-3.5"),
    );
    expect(JSON.stringify(window.localStorage)).toBe(before);
  });

  it("explains an empty list without a request", async () => {
    await show([]);
    expect(screen.getByText("No followed gauges yet")).toBeVisible();
    cleanup();
    await show(null);
    expect(screen.getByText("No favourites on this device yet")).toBeVisible();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("shows rainfall as totals over a period, never as a change", async () => {
    const rain: GaugeReading = {
      kind: "period_total",
      measurementId: "stone-rainfall",
      status: "available",
      label: "2026-11-26T06:15:00Z",
      labelConvention: "period_end",
      endsAt: "2026-11-26T06:15:00Z",
      totalMm: 0,
      day: { to: "2026-11-26T05:00:00Z", totalMm: null },
      quality: null,
      freshness: "fresh",
      hourly: { ...hourly, values: [...Array(48).fill(0), null] },
      readAt: NOW,
    };
    gauges = [
      {
        ...gauge("stone", undefined, null, {
          measurement: {
            measurementId: "stone-rainfall",
            parameter: "rainfall",
            kind: "period_total",
            unit: "mm",
            periodSeconds: 900,
          },
        }),
        reading: rain,
      },
    ];
    await show([{ key: "stone-rainfall", label: "Stone", measurementId: "stone-rainfall" }]);
    await screen.findByRole("heading", { level: 3 });
    expect(row("Stone")).toHaveTextContent("0 mm");
    expect(row("Stone")).toHaveTextContent("in the 15 minutes to");
    expect(row("Stone")).toHaveTextContent("24-hour total unavailable");
    expect(row("Stone")).not.toHaveTextContent(/[16] h|24 h[^o]/);
  });
});

describe("sparkline", () => {
  it("never joins across a missing hour", () => {
    expect(runs([1, 2, null, 3, null, null, 4, 5])).toEqual([
      { start: 0, values: [1, 2] },
      { start: 3, values: [3] },
      { start: 6, values: [4, 5] },
    ]);
    const values = [...Array(20).fill(1), null, ...Array(28).fill(2)];
    const { container } = render(
      <Sparkline hourly={{ from: hourly.from, values }} unit="m" rainfall={false} />,
    );
    expect(container.querySelectorAll("polyline")).toHaveLength(2);
    expect(screen.getByRole("img")).toHaveAccessibleName(/1 m to 2 m. 1 hour missing/);
  });

  it("draws a dry hour but not a missing one", () => {
    const values = [null, ...Array(47).fill(0), null];
    const { container } = render(
      <Sparkline hourly={{ from: hourly.from, values }} unit="mm" rainfall />,
    );
    expect(container.querySelectorAll("rect")).toHaveLength(47);
  });
});
