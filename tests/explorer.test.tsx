import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INVENTORY_DEBOUNCE_MS } from "@/components/inventory-map";
import type { InventoryArea, InventorySearch, InventoryStation } from "@/lib/inventory";
import { ServerClock } from "@/components/server-clock";
import { forgetServerTime, noteServerTime } from "@/lib/server-clock";
import { LATE_READINGS_MS, MeasurementExplorer } from "@/components/measurement-explorer";
import { loadChartHistory, type HistoryResult } from "@/lib/history/load";
import { rangeWindow } from "@/lib/history/range";
import { createRdpClient } from "@/lib/rdp/client";
import { createFixtureTransport } from "@/lib/rdp/fixture";
import { GB_BOUNDS, MAX_MAP_ZOOM } from "@/lib/map-context";
import { readExplorerState } from "@/lib/explorer-state";
import { deviceStore, favouriteQuery, SAVED_STORAGE_KEY } from "@/lib/saved";
import type { LateReadings, OverviewItem } from "@/lib/overview";
import {
  publicMeasurements,
  toPublicLatest,
  toPublicMeasurement,
  type PublicLatest,
} from "@/lib/rdp/public";
import type { PublicUpstreamMeasurements } from "@/lib/rdp/upstream-measurements";

const mapMock = vi.hoisted(() => ({
  fail: false,
  events: new EventTarget(),
  bounds: [-8.7, 49.8, 2.1, 60.9],
  zoom: 8.5,
  project: vi.fn(([lng, lat]: [number, number]) => ({ x: lng * 1000, y: lat * 1000 })),
  easeTo: vi.fn(),
  jumpTo: vi.fn(),
  panBy: vi.fn(),
  create: vi.fn(),
  fitBounds: vi.fn(),
  setLngLat: vi.fn(),
  setData: vi.fn(),
  addSource: vi.fn(),
  addLayer: vi.fn(),
}));

// Loaded apart from the explorer. The first load can outlast a query.
await import("@/components/compare/comparison-body");
vi.mock("maplibre-gl", () => ({
  setWorkerUrl: vi.fn(),
  Map: class {
    constructor(readonly options: { container: HTMLElement }) {
      mapMock.create(options);
      if (mapMock.fail) throw new Error("WebGL unavailable");
      options.container.classList.add("maplibregl-map");
    }
    touchZoomRotate = { disableRotation: vi.fn() };
    addControl = vi.fn();
    fitBounds = mapMock.fitBounds;
    remove = vi.fn();
    on = mapMock.events.addEventListener.bind(mapMock.events);
    off = mapMock.events.removeEventListener.bind(mapMock.events);
    once = (name: string, handler: EventListener) =>
      mapMock.events.addEventListener(name, handler, { once: true });
    getContainer = () => this.options.container;
    getCenter = () => ({ wrap: () => ({ lng: -1.3, lat: 52.8 }) });
    getZoom = () => mapMock.zoom;
    isMoving = () => false;
    getBounds = () => ({
      getWest: () => mapMock.bounds[0],
      getSouth: () => mapMock.bounds[1],
      getEast: () => mapMock.bounds[2],
      getNorth: () => mapMock.bounds[3],
    });
    project = mapMock.project;
    easeTo = mapMock.easeTo;
    jumpTo = mapMock.jumpTo;
    panBy = mapMock.panBy;
    addLayer = mapMock.addLayer;
    addSource = mapMock.addSource;
    getSource = () =>
      mapMock.addSource.mock.calls.length ? { setData: mapMock.setData } : undefined;
  },
  NavigationControl: class {},
  LngLatBounds: class {
    extend = vi.fn();
  },
  Marker: class {
    constructor(readonly options: { element: HTMLElement }) {
      options.element.classList.add("maplibregl-marker");
    }
    setLngLat(point: [number, number]) {
      mapMock.setLngLat(point);
      return this;
    }
    addTo(map: { options: { container: HTMLElement } }) {
      map.options.container.append(this.options.element);
      return this;
    }
    remove() {
      this.options.element.remove();
    }
  },
}));

async function fixtureItems(): Promise<OverviewItem[]> {
  const rdp = createRdpClient({
    mode: "fixture",
    transport: createFixtureTransport(() => Date.parse("2026-11-19T12:07:00Z")),
    log: () => undefined,
  });
  const measures = publicMeasurements((await rdp.listMeasurements()).measurements);
  const latest = await rdp.getLatest(measures.map((m) => m.measurementId));
  return measures.map((m) => ({
    measurement: toPublicMeasurement(m),
    latest: toPublicLatest(latest.items.find((item) => item.measurementId === m.measurementId)!),
  }));
}

const stationList = () => within(screen.getByRole("region", { name: "Stations" }));
const links = () =>
  stationList()
    .queryAllByRole("link")
    .map((link) => link.textContent);

function openPanel(name: string | RegExp) {
  const button = within(screen.getByRole("group", { name: "Map tools" })).getByRole("button", {
    name,
  });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  return button;
}

async function readyTrace() {
  const button = screen.getByRole("button", { name: "Trace river" });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

async function armTrace() {
  fireEvent.click(await readyTrace());
}

function mapClick(target: HTMLElement, lng = -1.25, lat = 52.5) {
  act(() => {
    mapMock.events.dispatchEvent(
      Object.assign(new Event("click"), {
        lngLat: { wrap: () => ({ lng, lat }) },
        originalEvent: { target },
      }),
    );
  });
}

const traceRelease = { releaseId: "test-network", version: "0123456789abcdef".repeat(4) };
const currentTraceData = () =>
  mapMock.setData.mock.lastCall?.[0] ?? mapMock.addSource.mock.lastCall?.[1].data;
const traceKinds = () =>
  currentTraceData()?.features.map(
    (feature: { properties: { kind: string } }) => feature.properties.kind,
  );
const traceLine = {
  type: "LineString",
  coordinates: [
    [-1.32, 52.86],
    [-1.3, 52.88],
  ],
};
const polygon = [
  [
    [-1.32, 52.86],
    [-1.2, 52.8],
    [-1.3, 52.7],
    [-1.32, 52.86],
  ],
];
const publishedCatchment = {
  id: "test-catchment",
  status: "published",
  geometry: { type: "Polygon", coordinates: polygon },
  areaKm2: 12.5,
  pourPointOffsetM: 25.5,
  sourceNetworkRelease: "ORN v2.0 GeoPackage (2025-03)",
};
const matchedTrace = (direction: string) => ({
  matchStatus: "Matched",
  release: traceRelease,
  snappedSample: { position: [-1.32, 52.86], snapOffsetM: 18 },
  route: { direction, completeness: "incomplete" },
  geometry: traceLine,
  attribution: "Synthetic network attribution",
});

const catchmentTrace = () =>
  Response.json({ data: { ...matchedTrace("upstream"), catchment: publishedCatchment } });

function catchmentResults(
  stations: OverviewItem["measurement"][][] = [],
  uncertain = false,
  { id = publishedCatchment.id, omittedMeasurements = 0 } = {},
) {
  return Response.json({
    data: {
      status: "available",
      release: traceRelease,
      matchStatus: "Matched",
      catchment: { id, areaKm2: 12.5, pourPointOffsetM: 43.5 },
      omittedMeasurements,
      rainfall: undefined,
      networkCoverage: { completeness: uncertain ? "incomplete" : "complete" },
      meta: {
        scope: "published_rainfall_level_flow",
        retrievedAt: "2026-11-19T12:07:00Z",
        complete: !uncertain,
        counts: {
          withinCatchment: stations.length,
          outside: 0,
          unknown: uncertain ? 1 : 0,
          ambiguous: 0,
          nearBoundary: uncertain ? 1 : 0,
        },
      },
      data: stations.map((measurements) => ({
        geographicRelationship: "within_catchment",
        measurements: measurements.map((measurement) => ({
          ...measurement,
          networkRelationship:
            measurement.parameter === "rainfall" ? "not_applicable" : "not_assessed",
        })),
      })),
    } satisfies PublicUpstreamMeasurements,
  });
}

describe("measurement explorer", () => {
  let items: OverviewItem[];
  beforeEach(async () => {
    window.history.replaceState(null, "", "/");
    // The Welsh fixtures have map positions of their own; these tests place the English ones.
    items = (await fixtureItems()).filter(
      ({ measurement }) => measurement.source.label === "Environment Agency",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (url) => historyResponse(url)),
    );
    mapMock.fail = false;
    mapMock.bounds = [-8.7, 49.8, 2.1, 60.9];
    mapMock.zoom = 8.5;
    mapMock.easeTo.mockClear();
    mapMock.jumpTo.mockClear();
    mapMock.panBy.mockClear();
    mapMock.events = new EventTarget();
    mapMock.create.mockClear();
    mapMock.fitBounds.mockClear();
    mapMock.setLngLat.mockClear();
    mapMock.setData.mockClear();
    mapMock.addSource.mockClear();
    mapMock.addLayer.mockClear();
  });
  afterEach(() => {
    forgetServerTime();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function historyResponse(
    url: Parameters<typeof fetch>[0],
    rainfall: HistoryResult = { status: "deferred" },
    level: HistoryResult = { status: "deferred" },
  ) {
    const { pathname, searchParams } = new URL(String(url), window.location.origin);
    // By default the platform has no national search, so Find gauge covers what the map has loaded.
    if (pathname === "/api/discovery/search") return new Response(null, { status: 501 });
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    return Response.json({
      window:
        from && to
          ? { from, to }
          : rainfall.status === "ok"
            ? { from: rainfall.from, to: rainfall.to }
            : { from: "2026-11-12T12:00:00Z", to: "2026-11-19T12:00:00Z" },
      data: ["a", "b", "c", "d"].flatMap((slot) => {
        const measurement = items.find(
          ({ measurement }) => measurement.measurementId === searchParams.get(slot),
        )?.measurement;
        return measurement
          ? [
              {
                measurement,
                result:
                  measurement.kind === "period_total"
                    ? rainfall
                    : measurement.parameter === "level"
                      ? level
                      : { status: "deferred" },
              },
            ]
          : [];
      }),
    });
  }

  function addPublishedPositions() {
    // Shardlow and Kegworth from the RDP #129 catalogue example.
    for (const { measurement } of items) {
      if (measurement.measurementId === "ea-shardlow-level") {
        measurement.position = {
          longitude: -1.335368,
          latitude: 52.865431,
          precisionMetres: 10,
        } as const;
        measurement.watercourseName = "River Trent";
        measurement.locationEvidence =
          "https://environment.data.gov.uk/flood-monitoring/id/stations/4007";
      }
      if (measurement.name === "Kegworth") {
        measurement.position = {
          longitude: -1.273539,
          latitude: 52.831898,
          precisionMetres: 10,
        } as const;
        measurement.watercourseName = "River Soar";
      }
    }
  }

  function providerStation(name: string, longitude: number, published = false): InventoryStation {
    return {
      key: name,
      name,
      position: { longitude, latitude: 52.81, precisionMetres: 10 },
      measures: [
        {
          parameter: published ? "level" : "rainfall",
          qualifier: null,
          measurementId: published ? "ea-shardlow-level" : null,
          status: published ? "published" : "not_published",
        },
      ],
    };
  }

  function inventoryResponse(stations: InventoryStation[], truncated = false) {
    return Response.json({
      data: {
        stations,
        truncated,
        coverage: [
          {
            providerId: "environment-agency",
            label: "Environment Agency",
            status: "stale",
            lastVerifiedAt: "2026-11-26T00:00:00Z",
            unpositioned: 4,
            measureDetailPartial: false,
            attribution:
              "Contains Environment Agency data licensed under the Open Government Licence v3.0.",
          },
          {
            providerId: "sepa",
            label: "Scottish Environment Protection Agency",
            status: "not_integrated",
            lastVerifiedAt: null,
            unpositioned: null,
            measureDetailPartial: false,
          },
        ],
      } satisfies InventoryArea,
    });
  }

  function moveArea(bounds: number[]) {
    act(() => {
      mapMock.events.dispatchEvent(new Event("movestart"));
      mapMock.bounds = bounds;
      mapMock.events.dispatchEvent(new Event("moveend"));
    });
  }

  function rainfallResponse(id: string, totalMm: number) {
    const window = { from: "2026-11-27T12:00:00.000Z", to: "2026-11-28T12:00:00.000Z" };
    return Response.json({
      window,
      readings: {
        [id]: {
          status: "total",
          total: {
            ...window,
            totalMm,
            status: "partial",
            basis: "verified",
            used: 4,
            expected: 96,
          },
        },
      },
    });
  }

  function conditionsResponse(
    value: number,
    freshness: "fresh" | "stale" = "fresh",
    trend: "Rising" | "Falling" | "Broadly stable" = "Rising",
    minutesOld = 0,
  ) {
    noteServerTime(Date.now());
    return Response.json({
      latest: {
        kind: "instantaneous",
        status: "available",
        value,
        freshness,
        observedAt: new Date(Date.now() - minutesOld * 60_000).toISOString(),
      },
      summary: { status: "available", recent: { trend } },
    });
  }

  it("adds conditions without replacing the focused marker and uses flow when filtered", async () => {
    const shardlow = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!;
    const measurements = [
      shardlow,
      {
        ...shardlow,
        measurement: {
          ...shardlow.measurement,
          measurementId: "test-flow",
          parameter: "flow",
          unit: "m³/s",
        },
      },
    ];
    const read = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).includes("test-flow")) return conditionsResponse(7, "fresh", "Falling");
      return conditionsResponse(1.3);
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockImplementation(async (url, init) =>
          String(url).startsWith("/api/discovery/area")
            ? inventoryResponse([
                providerStation("Test inventory", -1.3, true),
                providerStation("Rain Lane", -1.05),
              ])
            : read(url, init),
        ),
    );
    render(<MeasurementExplorer items={measurements} />);
    await readyTrace();
    openPanel("Layers");
    const toggle = screen.getByRole("button", { name: "River conditions" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(screen.getByText("Zoom in for river conditions")).toBeVisible();
    expect(read).not.toHaveBeenCalled();

    mapMock.zoom = 12;
    moveArea([-1.5, 52.5, -1, 53]);
    const map = within(screen.getByRole("region", { name: "River map" }));
    const marker = await map.findByRole("button", { name: /^Test inventory · Multiple types/ });
    marker.focus();
    expect(
      await map.findByRole(
        "button",
        { name: /Test inventory.*1.3 .*↑ Rising/ },
        { timeout: 5_000 },
      ),
    ).toBe(marker);
    expect(marker).toHaveFocus();
    expect(
      map.getByRole("button", { name: "Rain Lane · Rainfall · No published data" }),
    ).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByRole("combobox", { name: "Map measurement type" }), {
      target: { value: "flow" },
    });
    expect(
      await map.findByRole("button", { name: /Test inventory.*7 m³\/s · ↓ Falling/ }),
    ).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "Map measurement type" }), {
      target: { value: "" },
    });
    expect(await map.findByRole("button", { name: /Test inventory.*↑ Rising/ })).toBeVisible();
    expect(read).toHaveBeenCalledTimes(2);

    fireEvent.change(screen.getByRole("combobox", { name: "Rainfall accumulation" }), {
      target: { value: "24h" },
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(map.queryByRole("button", { name: /↑ Rising|↓ Falling/ })).not.toBeInTheDocument();
  });

  it.each([
    [29, "fresh", /↑ Rising/],
    [60, "stale", / · \d\d:\d\d/],
    [91, "stale", / · Stale/],
    [30 * 24 * 60, "stale", / · 30 days old/],
  ] as const)("labels conditions %i minutes old", async (minutes, freshness, label) => {
    const shardlow = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!;
    const position = { latitude: 52.8, longitude: -1.3, precisionMetres: 10 } as const;
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockImplementation(async (url) =>
          String(url).startsWith("/api/discovery/area")
            ? inventoryResponse([])
            : conditionsResponse(1.2, freshness, "Rising", minutes),
        ),
    );
    render(
      <MeasurementExplorer
        items={[{ ...shardlow, measurement: { ...shardlow.measurement, position } }]}
      />,
    );
    await readyTrace();
    mapMock.zoom = 12;
    moveArea([-1.5, 52.5, -0.4, 53]);
    openPanel("Layers");
    fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
    const map = within(screen.getByRole("region", { name: "River map" }));
    expect(await map.findByRole("button", { name: label })).toBeVisible();
    if (freshness === "stale") {
      expect(map.queryByRole("button", { name: /Rising/ })).not.toBeInTheDocument();
    }
  });

  it("uses the server's time for conditions when this device's clock is slow", async () => {
    const shardlow = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!;
    const position = { latitude: 52.8, longitude: -1.3, precisionMetres: 10 } as const;
    const real = Date.now();
    const observedAt = new Date(real - 3 * 3_600_000).toISOString();
    vi.useFakeTimers({ toFake: ["Date"], now: real - 2 * 3_600_000 });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (url) =>
        String(url).startsWith("/api/discovery/area")
          ? inventoryResponse([])
          : Response.json(
              {
                latest: {
                  kind: "instantaneous",
                  status: "available",
                  value: 1.2,
                  freshness: "stale",
                  observedAt,
                },
                summary: { status: "available", recent: { trend: "Rising" } },
              },
              { headers: { date: new Date(real).toUTCString() } },
            ),
      ),
    );
    render(
      <MeasurementExplorer
        items={[{ ...shardlow, measurement: { ...shardlow.measurement, position } }]}
      />,
    );
    await readyTrace();
    mapMock.zoom = 12;
    moveArea([-1.5, 52.5, -0.4, 53]);
    openPanel("Layers");
    fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
    const map = within(screen.getByRole("region", { name: "River map" }));
    expect(await map.findByRole("button", { name: / · Stale/ })).toBeVisible();
  });

  it("limits nearby summary reads, distinguishes unavailable and stale, and cancels on pan", async () => {
    const level = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!;
    const gauges = [-1.3, -1.1, -0.9, -0.7, -0.5, -2.25].map((longitude, index): OverviewItem => ({
      ...level,
      measurement: {
        ...level.measurement,
        name: `Gauge ${index}`,
        measurementId: `gauge-${index}`,
        stationId: `gauge-${index}`,
        position: { latitude: 52.8, longitude, precisionMetres: 10 },
      },
    }));
    const pending: {
      id: string;
      signal?: AbortSignal | null;
      finish: (response: Response) => void;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        if (String(url).startsWith("/api/discovery/area")) return inventoryResponse([]);
        return new Promise<Response>((finish) =>
          pending.push({ id: String(url).split("/").at(-2)!, signal: init?.signal, finish }),
        );
      }),
    );
    render(<MeasurementExplorer items={gauges} />);
    await readyTrace();
    mapMock.zoom = 12;
    moveArea([-1.5, 52.5, -0.4, 53]);
    openPanel("Layers");
    fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
    await waitFor(() => expect(pending.map(({ id }) => id)).toEqual(["gauge-0", "gauge-1"]));
    await act(async () => {
      pending[0].finish(conditionsResponse(0, "stale", "Rising", 91));
      pending[1].finish(new Response(null, { status: 503 }));
    });
    expect(pending.map(({ id }) => id)).toEqual(["gauge-0", "gauge-1", "gauge-2", "gauge-3"]);
    const map = within(screen.getByRole("region", { name: "River map" }));
    expect(map.getByRole("button", { name: /Gauge 0.*0 .*Stale/ })).toBeVisible();
    expect(map.getByRole("button", { name: /Gauge 1.*Reading unavailable/ })).toBeVisible();

    moveArea([-2.5, 52.5, -2, 53]);
    expect(pending[2].signal?.aborted).toBe(true);
    expect(pending[3].signal?.aborted).toBe(true);
    expect(
      map.queryByRole("button", { name: /Stale|Reading unavailable/ }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(pending[4]?.id).toBe("gauge-5"), { timeout: 5_000 });
    await act(async () => {
      pending[2].finish(conditionsResponse(99));
      pending[3].finish(conditionsResponse(88));
      pending[4].finish(conditionsResponse(1.1, "fresh", "Broadly stable"));
    });
    expect(map.getByRole("button", { name: /Gauge 5.*→ Stable/ })).toBeVisible();
    expect(map.queryByRole("button", { name: /↑ Rising/ })).not.toBeInTheDocument();
  });

  it("labels a published gauge joined through inventory and keeps discoverable gauges distinct", async () => {
    const stone = providerStation("Stone inventory", -1.3);
    stone.measures = [
      {
        parameter: "rainfall",
        qualifier: null,
        status: "published",
        measurementId: "ea-stone-rainfall",
      },
    ];
    const rainfall = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => rainfallResponse("ea-stone-rainfall", 2.5));
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockImplementation(async (url, init) =>
          String(url).startsWith("/api/discovery/area")
            ? inventoryResponse([stone, providerStation("Rain Lane", -1.05)])
            : rainfall(url, init),
        ),
    );

    render(<MeasurementExplorer items={items} />);
    await readyTrace();
    moveArea([-1.5, 52.5, -1, 53]);
    openPanel("Layers");
    const period = screen.getByRole("combobox", { name: "Rainfall accumulation" });
    expect(
      within(period)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["Off", "24 hours", "72 hours", "7 days"]);
    expect(rainfall).not.toHaveBeenCalled();
    fireEvent.change(period, { target: { value: "24h" } });

    const map = within(screen.getByRole("region", { name: "River map" }));
    const marker = await map.findByRole("button", {
      name: "Stone inventory · Rainfall · Published · Partial 2.5 mm",
    });
    expect(marker).toHaveTextContent("Partial 2.5 mm");
    const discoverable = { name: "Rain Lane · Rainfall · No published data" };
    expect(map.getByRole("button", discoverable)).toBeVisible();
    expect(rainfall).toHaveBeenCalledExactlyOnceWith(
      "/api/measurements/rainfall-map?period=24h&id=ea-stone-rainfall",
      { signal: expect.any(AbortSignal) },
    );

    fireEvent.click(marker);
    const selection = within(screen.getByRole("region", { name: "Stone inventory" }));
    expect(selection.getByText("Rainfall · 24 hours")).toBeVisible();
    expect(selection.getByText("2.5 mm")).toBeVisible();
    expect(selection.getByText("Partial · 4/96 usable intervals")).toBeVisible();
    expect(selection.getByText("2026-11-27 12:00")).toHaveAttribute(
      "datetime",
      "2026-11-27T12:00:00.000Z",
    );
    expect(selection.getByText("2026-11-28 12:00")).toHaveAttribute(
      "datetime",
      "2026-11-28T12:00:00.000Z",
    );
    fireEvent.click(map.getByRole("button", discoverable));
    expect(screen.getByText("No published rainfall data")).toBeVisible();
  });

  it("bounds rainfall reads to the closest visible measurements and ignores late period and region results", async () => {
    const stone = items.find(
      ({ measurement }) => measurement.measurementId === "ea-stone-rainfall",
    )!;
    const rainAt = (id: string, longitude: number): OverviewItem => ({
      ...stone,
      measurement: {
        ...stone.measurement,
        name: id,
        measurementId: id,
        stationId: id,
        position: { latitude: 52.75, longitude, precisionMetres: 10 },
      },
    });
    const gauges = [
      rainAt("rain-a", -1.25),
      rainAt("rain-b", -1.24),
      rainAt("rain-c", -1.23),
      rainAt("rain-d", -1.22),
      rainAt("rain-e", -1.01),
      rainAt("rain-f", -2.25),
    ];
    const pending: {
      params: URLSearchParams;
      signal?: AbortSignal | null;
      finish: (response: Response) => void;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const path = new URL(String(url), location.origin);
        if (path.pathname === "/api/discovery/area") return inventoryResponse([]);
        return new Promise<Response>((finish) =>
          pending.push({ params: path.searchParams, signal: init?.signal, finish }),
        );
      }),
    );

    render(<MeasurementExplorer items={gauges} />);
    await readyTrace();
    moveArea([-1.5, 52.5, -1, 53]);
    openPanel("Layers");
    const period = screen.getByRole("combobox", { name: "Rainfall accumulation" });
    fireEvent.change(period, { target: { value: "24h" } });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].params.getAll("id")).toEqual(["rain-a", "rain-b", "rain-c", "rain-d"]);
    expect(screen.getByText(/Up to four totals/)).toBeVisible();

    const map = within(screen.getByRole("region", { name: "River map" }));
    fireEvent.click(map.getByRole("button", { name: /^rain-e ·/ }));
    expect(pending[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].params.getAll("id")).toEqual(["rain-a", "rain-b", "rain-c", "rain-e"]);
    await act(async () => pending[1].finish(rainfallResponse("rain-e", 3)));
    expect(within(screen.getByRole("region", { name: "rain-e" })).getByText("3 mm")).toBeVisible();

    openPanel("Layers");
    fireEvent.change(period, { target: { value: "72h" } });
    expect(map.queryByRole("button", { name: /rain-e.*3 mm/ })).not.toBeInTheDocument();
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].params.get("period")).toBe("72h");
    moveArea([-2.5, 52.5, -2, 53]);
    expect(pending[2].signal?.aborted).toBe(true);
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(pending[3].params.getAll("id")).toEqual(["rain-f"]);
    expect(pending[3].params.get("period")).toBe("72h");

    await act(async () => {
      pending[3].finish(rainfallResponse("rain-f", 1));
      pending[2].finish(rainfallResponse("rain-e", 88));
      pending[0].finish(rainfallResponse("rain-a", 99));
    });
    expect(map.getByRole("button", { name: /rain-f.*Partial 1 mm/ })).toBeVisible();
    expect(map.queryByRole("button", { name: /88 mm|99 mm/ })).not.toBeInTheDocument();

    fireEvent.change(period, { target: { value: "7d" } });
    expect(map.queryByRole("button", { name: /rain-f.*1 mm/ })).not.toBeInTheDocument();
  });

  it("debounces bounded map reads, aborts a superseded read and ignores its late result", async () => {
    let finishOld!: (response: Response) => void;
    const readArea = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce(inventoryResponse([providerStation("New gauge", -1.2)]));
    vi.stubGlobal("fetch", readArea);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    openPanel("Layers");
    await screen.findByText("Zoom in for more stations");
    vi.useFakeTimers();
    moveArea([-1.6, 52.5, -1.1, 53]);
    await act(() => vi.advanceTimersByTimeAsync(INVENTORY_DEBOUNCE_MS - 1));
    expect(readArea).not.toHaveBeenCalled();
    moveArea([-1.5, 52.5, -1, 53]);
    await act(() => vi.advanceTimersByTimeAsync(INVENTORY_DEBOUNCE_MS));
    expect(readArea).toHaveBeenCalledOnce();
    const [url, init] = readArea.mock.calls[0];
    expect(new URL(String(url), location.origin).searchParams.get("bbox")).toBe(
      "-1.500000,52.500000,-1.000000,53.000000",
    );

    moveArea([-1.4, 52.5, -0.9, 53]);
    expect(init?.signal?.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(INVENTORY_DEBOUNCE_MS));
    await act(async () => finishOld(inventoryResponse([providerStation("Old gauge", -1.4)])));
    expect(
      screen.getByRole("button", { name: "New gauge · Rainfall · No published data" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /Old gauge/ })).not.toBeInTheDocument();

    moveArea([-1.4, 52.5, -0.9, 53]);
    await act(() => vi.advanceTimersByTimeAsync(INVENTORY_DEBOUNCE_MS));
    expect(screen.getByRole("button", { name: /New gauge/ })).toBeVisible();
    expect(readArea).toHaveBeenCalledTimes(2);

    moveArea([2.1, 52.5, 2.4, 53]);
    await act(() => vi.advanceTimersByTimeAsync(INVENTORY_DEBOUNCE_MS));
    expect(screen.getByText(/Outside Great Britain’s station coverage/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /New gauge/ })).not.toBeInTheDocument();
    expect(readArea).toHaveBeenCalledTimes(2);
  });

  it("clusters nearby inventory stations and shows known types, publication and incomplete coverage", async () => {
    addPublishedPositions();
    const fetchInventory = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        inventoryResponse(
          [
            providerStation("First rain gauge", -1.3),
            providerStation("Second rain gauge", -1.299),
            providerStation("Shardlow inventory", -1.1, true),
          ],
          true,
        ),
      );
    vi.stubGlobal("fetch", fetchInventory);
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Layers");
    await screen.findByText("Zoom in for more stations");
    moveArea([-1.5, 52.5, -1, 53]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "2 stations" }));
    expect(mapMock.easeTo).toHaveBeenCalledWith({ center: [-1.3, 52.81], zoom: 10.5 });
    expect(screen.getByText(/Partial results/)).toBeVisible();
    await user.click(screen.getByText("Data coverage"));
    expect(screen.getByText(/Environment Agency · Out of date · Verified/)).toBeVisible();
    expect(
      screen.getByText(/Scottish Environment Protection Agency · Not supported/),
    ).toBeVisible();

    await user.click(screen.getByText("Browse stations"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Station in view" }),
      "Second rain gauge",
    );
    expect(screen.getByRole("heading", { name: "Second rain gauge" })).toHaveFocus();
    expect(
      within(screen.getByRole("region", { name: "Second rain gauge" })).getByText("Rainfall"),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Second rain gauge" })).getByText(
        "No published data",
      ),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: /^Shardlow inventory · Multiple types \(River level, Flow\) · Published$/,
      }),
    );
    expect(screen.getByRole("heading", { name: "Shardlow inventory" })).toHaveFocus();
    expect(
      screen
        .getAllByRole("link", { name: "Water level" })
        .some((link) => link.getAttribute("href") === "/measurements/ea-shardlow-level"),
    ).toBe(true);
    expect(fetchInventory).toHaveBeenCalledOnce();
  });

  it("filters both station sources before clustering and preserves station selection", async () => {
    addPublishedPositions();
    const flow = providerStation("Rain Lane", -1.299);
    flow.measures = [
      { parameter: "flow", qualifier: null, measurementId: null, status: "not_published" },
    ];
    const fetchInventory = vi
      .fn()
      .mockResolvedValue(
        inventoryResponse([
          providerStation("River Bank", -1.3),
          flow,
          providerStation("Shardlow inventory", -1.1, true),
        ]),
      );
    vi.stubGlobal("fetch", fetchInventory);
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const map = within(screen.getByRole("region", { name: "River map" }));
    await map.findByRole("button", { name: /^Shardlow ·/ });
    mapMock.zoom = MAX_MAP_ZOOM;
    moveArea([-1.5, 52.5, -1, 53]);
    await user.click(await map.findByRole("button", { name: "2 stations" }));
    const picker = screen.getByRole("combobox", { name: "Station in view" });
    expect(picker).toHaveFocus();
    expect(mapMock.easeTo).not.toHaveBeenCalled();

    const type = screen.getByRole("combobox", { name: "Map measurement type" });
    const availability = screen.getByRole("combobox", { name: "Map station availability" });
    await user.selectOptions(type, "flow");
    expect(map.queryByRole("button", { name: "2 stations" })).not.toBeInTheDocument();
    const flowMarker = map.getByRole("button", { name: "Rain Lane · Flow · No published data" });
    expect(map.getByRole("button", { name: /^Shardlow inventory · Multiple types/ })).toBeVisible();
    expect(map.queryByRole("button", { name: /^Shardlow ·/ })).not.toBeInTheDocument();
    expect(within(picker).queryByRole("option", { name: /River Bank/ })).not.toBeInTheDocument();
    flowMarker.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Rain Lane" })).toHaveFocus();

    openPanel("Layers");
    await user.selectOptions(availability, "published");
    expect(map.queryByRole("button", { name: /Rain Lane/ })).not.toBeInTheDocument();
    expect(new URLSearchParams(location.search).has("inventory")).toBe(true);
    await user.selectOptions(type, "rainfall");
    expect(screen.getByText("No stations match these filters")).toBeVisible();
    await user.selectOptions(availability, "discoverable");
    expect(
      map.getByRole("button", { name: "River Bank · Rainfall · No published data" }),
    ).toBeVisible();
    openPanel("Stations");
    expect(stationList().getByRole("link", { name: "Kegworth Water level" })).toBeVisible();
    expect(fetchInventory).toHaveBeenCalledOnce();
  });

  it("offers a retry when the provider inventory is unavailable", async () => {
    const fetchInventory = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(inventoryResponse([]));
    vi.stubGlobal("fetch", fetchInventory);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    openPanel("Layers");
    await screen.findByText("Zoom in for more stations");
    moveArea([-1.5, 52.5, -1, 53]);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No stations found in this area")).toBeVisible();
    expect(fetchInventory).toHaveBeenCalledTimes(2);
  });

  it("restores a discoverable station outside the shared viewport without moving the camera", async () => {
    const station = { ...providerStation("Rain Lane", -1.3), key: "environment-agency:rain-lane" };
    window.history.replaceState(
      null,
      "",
      "/?lon=-3.8&lat=50.5&zoom=12&inventory=environment-agency:rain-lane&inventoryLon=-1.3&inventoryLat=52.81&mapType=rainfall",
    );
    mapMock.bounds = [-4, 50.3, -3.6, 50.7];
    let finishSelected!: (response: Response) => void;
    const fetchInventory = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const bbox = new URL(String(input), location.origin).searchParams.get("bbox");
      if (bbox === "-1.305000,52.805000,-1.295000,52.815000") {
        return new Promise((resolve) => {
          finishSelected = resolve;
        });
      }
      return inventoryResponse([]);
    });
    vi.stubGlobal("fetch", fetchInventory);
    render(<MeasurementExplorer items={items} />);
    expect(screen.getByText("Finding selected station")).toBeInTheDocument();
    await waitFor(() => expect(fetchInventory).toHaveBeenCalledTimes(2));
    await act(async () => finishSelected(inventoryResponse([station])));
    expect(screen.getByRole("heading", { name: "Rain Lane" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Rain Lane/, pressed: true })).toBeVisible();
    expect(mapMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-3.8, 50.5], zoom: 12 }),
    );
    expect(mapMock.easeTo).not.toHaveBeenCalled();

    const layers = openPanel("Layers");
    expect(screen.getByRole("combobox", { name: "Map measurement type" })).toHaveValue("rainfall");
    fireEvent.click(layers);
    moveArea([-3.9, 50.3, -3.5, 50.7]);
    await waitFor(() => expect(fetchInventory).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("heading", { name: "Rain Lane" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Rain Lane/, pressed: true })).toBeVisible();
  });

  it("keeps a published selection represented by one marker when the provider inventory arrives", async () => {
    addPublishedPositions();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(inventoryResponse([providerStation("Shardlow inventory", -1.1, true)])),
    );
    render(<MeasurementExplorer items={items} />);
    const map = within(screen.getByRole("region", { name: "River map" }));
    fireEvent.click(await map.findByRole("button", { name: /^Shardlow ·/ }));
    const layers = openPanel("Layers");
    moveArea([-1.5, 52.5, -1, 53]);
    await screen.findByText("1 station in view");
    expect(map.getByRole("button", { name: /^Shardlow ·/, pressed: true })).toBeVisible();
    expect(map.queryByRole("button", { name: /^Shardlow inventory ·/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Published stations", pressed: true }));
    expect(map.queryByRole("button", { name: /^Shardlow/ })).not.toBeInTheDocument();
    fireEvent.click(layers);
    expect(screen.getByRole("region", { name: "Shardlow" })).toBeVisible();
  });

  it("ignores a late response after clearing a shared provider selection", async () => {
    window.history.replaceState(
      null,
      "",
      "/?inventory=environment-agency:rain-lane&inventoryLon=-1.3&inventoryLat=52.81",
    );
    let finishLookup!: (response: Response) => void;
    const fetchInventory = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise((resolve) => {
          finishLookup = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchInventory);
    render(<MeasurementExplorer items={items} />);
    await waitFor(() => expect(fetchInventory).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(fetchInventory.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () =>
      finishLookup(
        inventoryResponse([
          { ...providerStation("Rain Lane", -1.3), key: "environment-agency:rain-lane" },
        ]),
      ),
    );
    expect(screen.queryByRole("heading", { name: "Rain Lane" })).not.toBeInTheDocument();
    expect(new URLSearchParams(location.search).has("inventory")).toBe(false);
  });

  it("starts with just the GB basemap and traces an explicit point when no stations are published", async () => {
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults());
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    const map = screen.getByRole("region", { name: "River map" });
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));
    expect(mapMock.create).toHaveBeenCalledWith(expect.objectContaining({ bounds: GB_BOUNDS }));
    expect(mapMock.addSource).not.toHaveBeenCalled();
    expect(fetchRiver).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Published stations" })).not.toBeInTheDocument();
    openPanel("Stations");
    expect(stationList().getByText("No measurements yet")).toBeInTheDocument();
    openPanel("Layers");
    expect(screen.getByRole("link", { name: "Map sources" })).toHaveAttribute(
      "href",
      "/about#sources",
    );
    expect(screen.getByRole("link", { name: "OpenFreeMap" })).toBeVisible();

    await armTrace();
    mapClick(map);
    expect(await screen.findByText(/Modelled catchment/)).toBeInTheDocument();
    expect(await screen.findByText("No published measurements found")).toBeInTheDocument();
    expect(fetchRiver).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(traceKinds()).toContain("catchment"));
  });

  it("returns to Explore after each trace point and preserves a catchment when a new trace is cancelled", async () => {
    const user = userEvent.setup();
    let finishReplacement!: (response: Response) => void;
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishReplacement = resolve;
          }),
      );
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    const map = screen.getByRole("region", { name: "River map" });
    const traceButton = await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));

    mapClick(map);
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));
    await user.click(traceButton);
    expect(screen.getByText("Select a river point to trace upstream")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel trace" }));
    mapClick(map);
    expect(fetchRiver).not.toHaveBeenCalled();

    await user.click(traceButton);
    mapClick(map);
    expect(traceButton).toHaveAttribute("aria-pressed", "false");
    mapClick(map, -1.2, 52.6);
    await screen.findByText("No published measurements found");
    mapClick(map, -1.2, 52.6);
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));
    expect(fetchRiver).toHaveBeenCalledTimes(2);
    const existingOverlay = currentTraceData();
    expect(traceKinds()).toContain("catchment");

    await user.click(traceButton);
    await user.click(screen.getByRole("button", { name: "Select map centre" }));
    expect(fetchRiver.mock.calls[2][0]).toBe(
      "/api/river/trace?lon=-1.30000000&lat=52.80000000&direction=upstream",
    );
    expect(screen.getByText("Tracing river…")).toBeVisible();
    expect(currentTraceData()).toEqual(existingOverlay);
    await user.click(screen.getByRole("button", { name: "Cancel trace" }));
    expect(fetchRiver.mock.calls[2][1]?.signal?.aborted).toBe(true);
    await act(async () => finishReplacement(catchmentTrace()));
    expect(fetchRiver).toHaveBeenCalledTimes(3);
    expect(currentTraceData()).toEqual(existingOverlay);
    expect(new URLSearchParams(location.search).get("traceLon")).toBe("-1.25000000");
    openPanel("Catchment");
    expect(screen.getByText("No published measurements found")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Clear catchment" }));
    expect(traceKinds()).toEqual([]);
    expect(new URLSearchParams(location.search).has("traceLon")).toBe(false);
    mapClick(map);
    expect(fetchRiver).toHaveBeenCalledTimes(3);
  });

  it.each([
    { lon: "-1.3", lat: "52.8", zoom: "8.5", camera: { center: [-1.3, 52.8], zoom: 8.5 } },
    { lon: "-1.3", lat: "52.8", camera: { center: [-1.3, 52.8], zoom: 12 } },
    { lon: ["-1.3", "0"], lat: "52.8", camera: { bounds: GB_BOUNDS } },
    { lon: "-1.3", lat: "91", zoom: "8.5", camera: { bounds: GB_BOUNDS } },
    { lon: "-1.3", lat: "52.8", zoom: "99", camera: { bounds: GB_BOUNDS } },
  ])("validates initial camera parameters $lon / $lat / $zoom", async ({ camera, ...params }) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      for (const entry of Array.isArray(value) ? value : value ? [value] : [])
        search.append(key, entry);
    }
    window.history.replaceState(null, "", `/?${search}`);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    expect(mapMock.create).toHaveBeenCalledWith(expect.objectContaining(camera));
  });

  it("finds a published gauge by name, river or provider reference without changing layers or comparison", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?q=stone&stations=hide&a=ea-shardlow-level");
    render(<MeasurementExplorer items={items} initialQuery={{ q: "stone", type: null }} />);
    await readyTrace();

    const find = screen.getByRole("button", { name: "Find gauge" });
    find.focus();
    await user.keyboard("{Enter}");
    const search = within(screen.getByRole("search", { name: "Map gauge search" }));
    const query = search.getByRole("combobox");
    expect(query).toHaveFocus();
    for (const term of ["Shardlow", "river trent", "4007"]) {
      await user.clear(query);
      await user.type(query, term);
      expect(search.getByRole("option", { name: /Shardlow.*River Trent.*4007/ })).toBeVisible();
    }
    await user.keyboard("{ArrowDown}");
    const option = search.getByRole("option", { name: /Shardlow/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    expect(query).toHaveAttribute("aria-activedescendant", option.id);
    expect(query).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(screen.getByRole("heading", { name: "Shardlow" })).toHaveFocus();
    expect(mapMock.jumpTo).toHaveBeenCalledExactlyOnceWith({
      center: [-1.335368, 52.865431],
      zoom: 12,
    });
    expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({
      station: "ea-shardlow",
      stations: "hide",
      a: "ea-shardlow-level",
      q: "stone",
    });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(([url]) => String(url))
        .join(" "),
    ).not.toContain("/api/river/trace");
    openPanel("Stations");
    expect(stationList().getByRole("searchbox", { name: "Search" })).toHaveValue("stone");
    expect(stationList().getByRole("link", { name: "Stone Rainfall" })).toBeVisible();
  });

  it.each([
    { size: "phone", y: 290, card: [8, 300, 382, 520], moves: [[0, 22]] },
    { size: "phone", y: 150, card: [8, 300, 382, 520], moves: [] },
    { size: "desktop", x: 850, y: 290, card: [820, 8, 1200, 400], width: 1250, moves: [[54, 0]] },
    { size: "phone", y: 290, card: [8, 300, 382, 520], link: "", moves: [[0, 22]] },
    {
      size: "phone",
      y: 290,
      card: [8, 300, 382, 520],
      link: "&lon=-1.3&lat=52.9&zoom=12",
      moves: [],
    },
  ])(
    "moves the map on a $size only when the panel covers the chosen gauge ($y, link $link)",
    async ({ x = 195, y, card: [left, top, right, bottom], width = 390, link, moves }) => {
      addPublishedPositions();
      const rect = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          if (this.classList.contains("maplibregl-map")) return new DOMRect(0, 0, width, 560);
          if (this.closest(".explorer-station-panel"))
            return this.classList.contains("explorer-station-panel")
              ? new DOMRect(left, 292, right - left, 228)
              : new DOMRect(left, top, right - left, bottom - top);
          return new DOMRect();
        });
      mapMock.project.mockReturnValue({ x, y });
      try {
        if (link !== undefined) {
          const query = `station=ea-shardlow${link}`;
          const state = readExplorerState(Object.fromEntries(new URLSearchParams(query)));
          window.history.replaceState(null, "", `/?${query}`);
          render(<MeasurementExplorer items={items} initialState={state} />);
          await readyTrace();
          expect(await screen.findByRole("heading", { name: "Shardlow" })).toBeVisible();
        } else {
          render(<MeasurementExplorer items={items} />);
          await readyTrace();
          expect(mapMock.panBy).not.toHaveBeenCalled();
          fireEvent.click(await screen.findByRole("button", { name: /^Shardlow ·/ }));
          expect(await screen.findByRole("heading", { name: "Shardlow" })).toHaveFocus();
        }
        expect(mapMock.panBy.mock.calls.map(([offset]) => offset)).toEqual(moves);
        expect(
          vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/api/river/trace")),
        ).toBe(false);
      } finally {
        rect.mockRestore();
        mapMock.project.mockImplementation(([lng, lat]) => ({ x: lng * 1000, y: lat * 1000 }));
      }
    },
  );

  it("finds and opens a gauge before the map code has loaded", async () => {
    addPublishedPositions();
    render(<MeasurementExplorer items={items} />);
    fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "shardlow" } });
    fireEvent.click(screen.getByRole("option", { name: /Shardlow/ }));
    const panel = within(screen.getByRole("region", { name: "Shardlow" }));
    expect(panel.getByRole("link", { name: "Water level" })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-level",
    );
    expect(mapMock.create).not.toHaveBeenCalled();
    await readyTrace();
    expect(mapMock.jumpTo).toHaveBeenCalledExactlyOnceWith({
      center: [-1.335368, 52.865431],
      zoom: 12,
    });
  });

  describe("when the map code fails to load", () => {
    const find = () => screen.getByRole("combobox");
    beforeEach(() => {
      addPublishedPositions();
      mapMock.fail = true;
    });

    it("keeps what was typed, with focus, then opens a gauge and gets the map back on retry", async () => {
      const user = userEvent.setup();
      render(<MeasurementExplorer items={items} />);
      fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
      fireEvent.change(find(), { target: { value: "shardlow" } });
      expect(await screen.findByRole("alert")).toHaveTextContent("River map unavailable");
      expect(find()).toHaveValue("shardlow");
      expect(find()).toHaveFocus();

      await user.click(screen.getByRole("option", { name: /Shardlow/ }));
      const title = screen.getByRole("heading", { name: "Shardlow" });
      expect(title).toBeVisible();
      expect(title).toHaveFocus();

      mapMock.fail = false;
      await user.click(screen.getByRole("button", { name: "Retry map" }));
      await readyTrace();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Shardlow" })).toBeVisible();
      expect(mapMock.jumpTo).toHaveBeenCalledExactlyOnceWith({
        center: [-1.335368, 52.865431],
        zoom: 12,
      });
    });

    it("keeps the panel of a gauge chosen earlier, and its focus", async () => {
      render(<MeasurementExplorer items={items} />);
      fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
      fireEvent.change(find(), { target: { value: "shardlow" } });
      fireEvent.click(screen.getByRole("option", { name: /Shardlow/ }));
      await screen.findByText("River map unavailable");
      expect(screen.getByRole("heading", { name: "Shardlow" })).toHaveFocus();
      // Closing it leaves the station list, with focus.
      fireEvent.click(screen.getByRole("button", { name: "Close station details" }));
      expect(document.activeElement).toContainElement(
        screen.getByRole("region", { name: "Stations" }),
      );
      expect(document.body).not.toHaveFocus();
    });
  });

  describe("with a shared trace link and a slow map", () => {
    const traces = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([url]) => String(url))
        .filter((url) => url.includes("/api/river/trace"));
    beforeEach(() => {
      addPublishedPositions();
      window.history.replaceState(null, "", "/?traceLon=-1.25&traceLat=52.5&direction=upstream");
      vi.mocked(fetch).mockImplementation(async (url, init) =>
        String(url).includes("/api/river/trace")
          ? new Promise<Response>((_, reject) =>
              init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
            )
          : historyResponse(url),
      );
    });
    function chooseShardlow() {
      fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
      fireEvent.change(screen.getByRole("combobox", { name: /reference/ }), {
        target: { value: "shardlow" },
      });
      fireEvent.click(screen.getByRole("option", { name: /Shardlow/ }));
    }

    it("drops the link's trace once another gauge is chosen", async () => {
      render(<MeasurementExplorer items={items} />);
      chooseShardlow();
      expect(mapMock.create).not.toHaveBeenCalled();
      const before = traces().length;
      await readyTrace();
      await act(async () => undefined);
      expect(traces()).toHaveLength(before);
      expect(screen.queryByRole("button", { name: "Cancel trace" })).not.toBeInTheDocument();
      expect(window.location.search).not.toContain("traceLon");
    });

    it("keeps a trace asked for before the map arrives", async () => {
      render(<MeasurementExplorer items={items} />);
      chooseShardlow();
      fireEvent.click(screen.getByRole("button", { name: "Trace upstream" }));
      expect(mapMock.create).not.toHaveBeenCalled();
      await waitFor(() => expect(mapMock.create).toHaveBeenCalled());
      await act(async () => undefined);
      expect(traces().at(-1)).toContain("52.865");
    });
  });

  it("opens the search when Find gauge was tapped before the page was ready", async () => {
    const page = document.createElement("div");
    document.body.append(page);
    page.innerHTML = renderToString(<MeasurementExplorer items={items} />);
    const early = within(page).getByRole("button", { name: "Find gauge" });
    early.focus();
    // jsdom has no focus ring rules: a tapped button is focused without one.
    const matches = vi.spyOn(early, "matches").mockReturnValue(true);
    render(<MeasurementExplorer items={items} />, { container: page, hydrate: true });
    expect(await screen.findByRole("combobox")).toHaveFocus();
    matches.mockRestore();
  });

  it("leaves the map where the person moves it while the catchment loads", async () => {
    addPublishedPositions();
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("maplibregl-map")) return new DOMRect(0, 0, 390, 560);
      if (this.id.endsWith("-catchment-panel")) return new DOMRect(8, 300, 374, 220);
      return new DOMRect();
    });
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
    let finish: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/api/river/trace")
        ? catchmentTrace()
        : String(url).includes("/api/river/upstream-measurements")
          ? new Promise<Response>((resolve) => (finish = resolve))
          : historyResponse(url),
    );
    mapMock.project.mockReturnValue({ x: 195, y: 290 });
    try {
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      fireEvent.click(await screen.findByRole("button", { name: /^Shardlow ·/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Trace upstream" }));
      await screen.findByText("Finding upstream rainfall…");
      expect(mapMock.panBy).toHaveBeenCalled();
      const moves = mapMock.panBy.mock.calls.length;
      act(() => {
        mapMock.events.dispatchEvent(
          Object.assign(new Event("movestart"), { originalEvent: new Event("mousemove") }),
        );
        mapMock.events.dispatchEvent(new Event("moveend"));
      });
      await act(async () => finish(catchmentResults()));
      await screen.findByText(/in the modelled|No published measurements found/);
      expect(mapMock.panBy).toHaveBeenCalledTimes(moves);
    } finally {
      rect.mockRestore();
      height.mockRestore();
      mapMock.project.mockImplementation(([lng, lat]) => ({ x: lng * 1000, y: lat * 1000 }));
    }
  });

  it("moves the map when the Catchment panel covers the traced gauge", async () => {
    addPublishedPositions();
    let bottom = 0;
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("maplibregl-map")) return new DOMRect(0, 0, 390, 560);
      if (this.id.endsWith("-catchment-panel")) return new DOMRect(8, 300, 374, bottom - 300);
      return new DOMRect();
    });
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/api/river/trace")
        ? catchmentTrace()
        : String(url).includes("/api/river/upstream-measurements")
          ? catchmentResults()
          : historyResponse(url),
    );
    mapMock.project.mockReturnValue({ x: 195, y: 290 });
    try {
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      fireEvent.click(await screen.findByRole("button", { name: /^Shardlow ·/ }));
      bottom = 520;
      fireEvent.click(await screen.findByRole("button", { name: "Trace upstream" }));
      await screen.findByText(/in the modelled|No published measurements found/);
      // 520 less 48% of the map's height is as high as the panel can reach.
      expect(mapMock.panBy).toHaveBeenLastCalledWith([0, 34]);
      const moves = mapMock.panBy.mock.calls.length;
      // Once the rainfall has arrived, the map stays where the person puts it.
      openPanel("Layers");
      expect(mapMock.panBy).toHaveBeenCalledTimes(moves);
    } finally {
      rect.mockRestore();
      height.mockRestore();
      mapMock.project.mockImplementation(([lng, lat]) => ({ x: lng * 1000, y: lat * 1000 }));
    }
  });

  it("opens the linked gauge when a link from another page renders before the address changes", async () => {
    addPublishedPositions();
    window.history.replaceState(null, "", "/my-rivers");
    render(
      <MeasurementExplorer
        items={items}
        initialState={readExplorerState({ station: "ea-shardlow" })}
      />,
    );
    await readyTrace();
    expect(screen.getByRole("heading", { name: "Shardlow" })).toBeVisible();
    expect(mapMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-1.335368, 52.865431], zoom: 12 }),
    );
  });

  it("distinguishes duplicate names and finds a provider reference only in the current area", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    mapMock.bounds = [-1.6, 52.6, -1.0, 53.0];
    const discoverable = {
      ...providerStation("Shardlow", -1.55),
      key: "environment-agency:E2900-southern",
      stationReference: "E2900",
      watercourse: "River Derwent",
    };
    const linked = {
      ...providerStation("Shardlow inventory", -1.335368, true),
      key: "environment-agency:4007",
      stationReference: "4007",
      watercourse: "River Trent",
    };
    vi.mocked(fetch).mockImplementation(async (url) => {
      const path = new URL(String(url), location.origin);
      if (path.pathname === "/api/discovery/area") {
        return inventoryResponse(
          path.searchParams.get("bbox")?.startsWith("-1.6") ? [discoverable, linked] : [],
        );
      }
      return historyResponse(url);
    });
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await user.click(await screen.findByRole("button", { name: "Find gauge" }));
    const search = within(screen.getByRole("search", { name: "Map gauge search" }));
    const input = search.getByRole("combobox");
    await user.type(input, "shardlow");
    expect(
      await search.findByRole("option", { name: /Shardlow.*River Derwent.*E2900/ }),
    ).toBeVisible();
    expect(search.getAllByRole("option", { name: /Shardlow/ })).toHaveLength(2);
    expect(search.getByRole("option", { name: /Shardlow.*River Trent.*4007/ })).toBeVisible();
    await user.clear(input);
    await user.type(input, "E2900");
    await user.keyboard("{Enter}");

    const details = within(await screen.findByRole("region", { name: "Shardlow" }));
    expect(details.getByText("River Derwent")).toBeVisible();
    expect(details.getByText("No published data")).toBeVisible();
    expect(mapMock.jumpTo).toHaveBeenCalledWith({ center: [-1.55, 52.81], zoom: 12 });
    expect(new URLSearchParams(location.search).get("inventory")).toBe(discoverable.key);

    moveArea([-2.1, 52.6, -1.7, 53.0]);
    const find = screen.getByRole("button", { name: "Find gauge" });
    await user.click(find);
    await user.type(search.getByRole("combobox"), "E2900");
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent(/no matching gauges/i),
    );
    await user.keyboard("{Escape}");
    expect(find).toHaveFocus();
    expect(screen.queryByRole("search", { name: "Map gauge search" })).not.toBeInTheDocument();
  });

  async function openSearch() {
    await readyTrace();
    fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
    const search = within(screen.getByRole("search", { name: "Map gauge search" }));
    return { search, input: search.getByRole("combobox") };
  }

  function areaStations(stations: () => InventoryStation[]) {
    vi.mocked(fetch).mockImplementation(async (url) =>
      new URL(String(url), location.origin).pathname === "/api/discovery/area"
        ? inventoryResponse(stations())
        : historyResponse(url),
    );
  }

  const searchRequests = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(([url]) => new URL(String(url), location.origin))
      .filter(({ pathname }) => pathname === "/api/discovery/search")
      .map(({ searchParams }) => searchParams.get("q"));

  function nationalResponse(stations: InventoryStation[], matched = stations.length, more = {}) {
    return Response.json({
      data: {
        stations,
        matched,
        complete: matched === stations.length,
        unpositioned: 0,
        coverage: [
          {
            providerId: "environment-agency",
            label: "Environment Agency",
            status: "fresh",
            lastVerifiedAt: "2026-11-26T00:00:00Z",
            unpositioned: 4,
            measureDetailPartial: false,
            attribution: "Contains Environment Agency data.",
          },
          ...["natural-resources-wales", "sepa"].map((providerId) => ({
            providerId,
            label: providerId,
            status: "not_integrated" as const,
            lastVerifiedAt: null,
            unpositioned: null,
            measureDetailPartial: true,
          })),
        ],
        ...more,
      } satisfies InventorySearch,
    });
  }

  function nationalStations(reply: (query: string) => Response | Promise<Response>) {
    vi.mocked(fetch).mockImplementation(async (url) => {
      const { pathname, searchParams } = new URL(String(url), location.origin);
      if (pathname === "/api/discovery/search") return reply(searchParams.get("q")!);
      return pathname === "/api/discovery/area" ? inventoryResponse([]) : historyResponse(url);
    });
  }

  const faraway = (name: string, reference: string, watercourse: string, longitude = -3.8) => ({
    ...providerStation(name, longitude),
    key: `environment-agency:${reference}`,
    stationReference: reference,
    watercourse,
  });

  it("says when only a provider's mapped gauges were searched", async () => {
    addPublishedPositions();
    const label = "natural-resources-wales";
    const welsh = items.map((item) => ({
      ...item,
      measurement: { ...item.measurement, source: { label, attribution: label } },
    }));
    nationalStations(() => nationalResponse([]));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={welsh} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "zzzz");
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent(
        "Mapped gauges only: Wales · Not searched: Scotland",
      ),
    );
  });

  it("finds a gauge anywhere, selects it like a marker and never traces", async () => {
    addPublishedPositions();
    nationalStations(() => nationalResponse([faraway("Austins Bridge", "46122", "River Dart")]));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "da");
    expect(search.getByRole("status")).toHaveTextContent("Keep typing to search all stations");
    await user.type(input, "rt at austin");
    expect(search.getByText("Searching all stations…")).toBeVisible();
    expect(search.getByText("Searching all stations")).toHaveAttribute("aria-live", "polite");
    expect(search.getByRole("status")).toHaveTextContent(/^$/);
    const option = await search.findByRole("option", {
      name: /Austins Bridge.*No published data.*River Dart.*46122/,
    });
    expect(search.getByRole("status")).toHaveTextContent(
      "1 matching gauge · Searched Environment Agency stations · Not searched: Wales, Scotland",
    );
    // One request once typing pauses, in the form every equivalent query shares.
    expect(searchRequests()).toEqual(["dart austin"]);
    expect(input).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-activedescendant", option.id);
    await user.keyboard("{Enter}");

    expect(screen.getByRole("heading", { name: "Austins Bridge" })).toHaveFocus();
    expect(mapMock.jumpTo).toHaveBeenCalledWith({ center: [-3.8, 52.81], zoom: 12 });
    expect(new URLSearchParams(location.search).get("inventory")).toBe("environment-agency:46122");
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(([url]) => String(url))
        .join(" "),
    ).not.toContain("/api/river/trace");
  });

  it.each([
    ["opens the only match", [["Austins Bridge", "46122"]], "", 1],
    [
      "leaves several matches to choose from",
      [
        ["Austins Bridge", "46122"],
        ["Buckfast", "46124"],
      ],
      "",
      0,
    ],
    ["is cancelled by typing on", [["Austins Bridge", "46122"]], " austin", 0],
  ] as const)("an early Enter %s once the search settles", async (_, found, more, jumps) => {
    addPublishedPositions();
    const answers: ((response: Response) => void)[] = [];
    nationalStations(() => new Promise((resolve) => answers.push(resolve)));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "dart{Enter}" + more);
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    expect(mapMock.jumpTo).not.toHaveBeenCalled();
    const stations = found.map(([name, reference]) => faraway(name, reference, "River Dart"));
    await act(async () => answers.forEach((answer) => answer(nationalResponse(stations))));
    if (!jumps) expect(await search.findAllByRole("option")).toHaveLength(found.length);
    await waitFor(() => expect(mapMock.jumpTo).toHaveBeenCalledTimes(jumps));
  });

  it("keeps the error in view when the search fails after an early Enter", async () => {
    addPublishedPositions();
    nationalStations(() => Response.json({}, { status: 503 }));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "river trent{Enter}");
    expect(await search.findByRole("button", { name: "Retry" })).toBeVisible();
    expect(search.getByRole("option", { name: /Shardlow/ })).toBeVisible();
    expect(mapMock.jumpTo).not.toHaveBeenCalled();
  });

  it("shows local matches at once, joins them to national ones and lists published first", async () => {
    addPublishedPositions();
    let answer!: (response: Response) => void;
    nationalStations(() => new Promise((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "river trent");
    expect(search.getByRole("option", { name: /Shardlow.*Published/ })).toBeVisible();
    expect(search.getByRole("status")).toHaveTextContent(/^1 matching gauge$/);
    // The lone local match is not chosen until the search settles, unless it is highlighted.
    await user.keyboard("{Enter}");
    expect(mapMock.jumpTo).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(searchRequests()).toEqual(["trent"]));
    const linked = { ...providerStation("Shardlow", -1.33, true), key: "environment-agency:4007" };
    await act(async () =>
      answer(
        nationalResponse(
          [
            faraway("Bucknall", "4040", "River Trent"),
            { ...linked, watercourse: "River Trent" },
            ...Array.from({ length: 30 }, (_, i) => faraway(`Aston ${i}`, `T${i}`, "River Trent")),
          ],
          75,
        ),
      ),
    );
    const options = search.getAllByRole("option");
    expect(options).toHaveLength(20);
    expect(options[0]).toHaveTextContent(/Shardlow.*Published/);
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    expect(search.getAllByRole("option", { name: /Shardlow/ })).toHaveLength(1);
    expect(search.getByRole("status")).toHaveTextContent("Showing 20 of 75 gauges");
  });

  it("reuses a complete answer while typing on and cancels a superseded search", async () => {
    addPublishedPositions();
    const signals: (AbortSignal | null | undefined)[] = [];
    nationalStations((query) =>
      query === "dar"
        ? nationalResponse(
            [faraway("Darwen", "1", "River Darwen"), faraway("Dartford", "2", "River Cray")],
            2,
            { unpositioned: 3 },
          )
        : new Promise(() => undefined),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "dar");
    await waitFor(() => expect(search.getAllByRole("option")).toHaveLength(2));
    expect(search.getByRole("status")).toHaveTextContent("3 more without a map position");
    await user.type(input, "tf");
    expect(search.getByRole("status")).toHaveTextContent("1 matching gauge · Searched");
    // Those three matched "dar", not necessarily "dartf".
    expect(search.getByRole("status")).not.toHaveTextContent("without a map position");
    expect(searchRequests()).toEqual(["dar"]);

    await user.clear(input);
    await user.type(input, "wye");
    await waitFor(() => expect(searchRequests()).toEqual(["dar", "wye"]));
    signals.push(vi.mocked(fetch).mock.lastCall?.[1]?.signal);
    await user.type(input, "x");
    expect(signals[0]?.aborted).toBe(true);
  });

  it("keeps earlier matches while a new search runs and announces only the first", async () => {
    addPublishedPositions();
    nationalStations((query) =>
      query === "dart"
        ? nationalResponse([faraway("Dartford", "2", "River Cray")], 70)
        : new Promise(() => undefined),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "dart");
    await search.findByRole("option", { name: /Dartford/ });
    await user.type(input, "f");
    expect(search.getByRole("option", { name: /Dartford/ })).toBeVisible();
    expect(search.getByText("Searching all stations…")).toBeVisible();
    expect(search.queryByText("Searching all stations")).not.toBeInTheDocument();
  });

  it("asks for fewer words rather than more typing when a query has too many", async () => {
    addPublishedPositions();
    nationalStations(() => nationalResponse([]));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "a b c d e f g h i");
    expect(search.getByRole("status")).toHaveTextContent(/^Use fewer words to search all/);
  });

  it("does not reuse an answer a provider failed in, and offers Retry when none was searched", async () => {
    addPublishedPositions();
    const provider = (providerId: string, status: "fresh" | "failed") => ({
      providerId,
      label: providerId,
      status,
      lastVerifiedAt: null,
      unpositioned: null,
      measureDetailPartial: false,
      attribution: "Contains public data.",
    });
    nationalStations((query) =>
      nationalResponse([], 0, {
        coverage: [
          provider("environment-agency", query === "zzzz" ? "failed" : "fresh"),
          provider("natural-resources-wales", "failed"),
        ],
      }),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "zzz");
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent("Not searched: Wales"),
    );
    await user.type(input, "z");
    expect(await search.findByRole("button", { name: "Retry" })).toBeVisible();
    expect(searchRequests()).toEqual(["zzz", "zzzz"]);
    expect(search.getByRole("status")).toHaveTextContent(/^Could not search all stations$/);
  });

  it("reports failure, retries and says how old or incomplete the search is", async () => {
    addPublishedPositions();
    let failing = true;
    nationalStations(() =>
      failing
        ? new Response(null, { status: 503 })
        : nationalResponse([], 0, {
            unpositioned: 2,
            coverage: [
              {
                providerId: "environment-agency",
                label: "Environment Agency",
                status: "stale" as const,
                lastVerifiedAt: "2026-11-26T00:00:00Z",
                unpositioned: 4,
                measureDetailPartial: false,
                attribution: "Contains Environment Agency data.",
              },
            ],
          }),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "zzz");
    const retry = await search.findByRole("button", { name: "Retry" });
    expect(search.getByRole("status")).toHaveTextContent(/^Could not search all stations$/);
    failing = false;
    await user.click(retry);
    expect(input).toHaveFocus();
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent(
        "No matching gauges · Searched Environment Agency stations as of 26 Nov 2026 · 2 more without a map position",
      ),
    );
  });

  it("moves through combobox options with arrows while focus stays in the input", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    expect(input).toHaveAttribute("aria-expanded", "false");

    await user.type(input, "river");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", search.getByRole("listbox").id);
    const [first, last] = search.getAllByRole("option");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    expect(mapMock.jumpTo).not.toHaveBeenCalled();

    for (const [key, option] of [
      ["{ArrowDown}", first],
      ["{ArrowDown}", last],
      ["{ArrowDown}", first],
      ["{ArrowUp}", last],
    ] as const) {
      await user.keyboard(key);
      expect(input).toHaveAttribute("aria-activedescendant", option.id);
      expect(option).toHaveAttribute("aria-selected", "true");
      expect(input).toHaveFocus();
    }
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Shardlow" })).toHaveFocus();
  });

  it("selects by pointer and closes when the pointer goes elsewhere", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    let opened = await openSearch();
    await user.type(opened.input, "kegworth");
    await user.click(opened.search.getByRole("option", { name: /Kegworth/ }));
    expect(screen.getByRole("heading", { name: "Kegworth" })).toHaveFocus();

    opened = await openSearch();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("search", { name: "Map gauge search" })).not.toBeInTheDocument();
  });

  it("does not match internal identifiers or provider key prefixes", async () => {
    addPublishedPositions();
    areaStations(() => [{ ...providerStation("Weir", -1.2), key: "environment-agency:E100" }]);
    const user = userEvent.setup();
    mapMock.bounds = [-1.6, 52.6, -1.0, 53.0];
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "E100");
    expect(await search.findByRole("option", { name: /Weir/ })).toBeVisible();
    for (const term of ["ea-shardlow", "agency:"]) {
      await user.clear(input);
      await user.type(input, term);
      await waitFor(() =>
        expect(search.getByRole("status")).toHaveTextContent("No matching gauges"),
      );
    }
  });

  it("falls back to the loaded map area when the platform has no national search", async () => {
    addPublishedPositions();
    vi.mocked(fetch).mockImplementation(async (url) => historyResponse(url));
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "nothing here");
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent(
        "No matching gauges · Zoom in to search provider stations",
      ),
    );
    await user.type(input, " either");
    expect(searchRequests()).toEqual(["nothing here"]);
    areaStations(() => []);
    moveArea([-1.6, 52.6, -1.0, 53.0]);
    expect(search.getByRole("status")).toHaveTextContent("Loading provider stations");
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent(
        "Environment Agency stations in this map area",
      ),
    );
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 503 }));
    moveArea([-1.5, 52.6, -0.9, 53.0]);
    await waitFor(() =>
      expect(search.getByRole("status")).toHaveTextContent("Provider stations unavailable"),
    );
  });

  it("keeps the highlighted gauge when the area inventory changes while open", async () => {
    addPublishedPositions();
    const station = (name: string) => ({
      ...providerStation(name, -1.2),
      key: `environment-agency:${name}`,
    });
    let loaded = [station("Weir B")];
    areaStations(() => loaded);
    const user = userEvent.setup();
    mapMock.bounds = [-1.6, 52.6, -1.0, 53.0];
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "weir");
    await search.findByRole("option", { name: /Weir B/ });
    await user.keyboard("{ArrowDown}");

    loaded = [station("Weir A"), station("Weir B")];
    moveArea([-1.5, 52.6, -0.9, 53.0]);
    await search.findByRole("option", { name: /Weir A/ });
    const highlighted = search.getByRole("option", { name: /Weir B/ });
    expect(input).toHaveAttribute("aria-activedescendant", highlighted.id);

    loaded = [station("Weir A")];
    moveArea([-1.4, 52.6, -0.8, 53.0]);
    await waitFor(() =>
      expect(search.queryByRole("option", { name: /Weir B/ })).not.toBeInTheDocument(),
    );
    await search.findByRole("option", { name: /Weir A/ });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(input).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(mapMock.jumpTo).not.toHaveBeenCalled();
    expect(screen.getByRole("search", { name: "Map gauge search" })).toBeVisible();
  });

  it("closes with Escape after a click on a part of the search that takes no focus", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.click(search.getByRole("status"));
    expect(input).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("search", { name: "Map gauge search" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find gauge" })).toHaveFocus();
  });

  it("does not list a provider station linked to two published stations a third time", async () => {
    addPublishedPositions();
    const linked = providerStation("Weir", -1.3, true);
    linked.key = "environment-agency:E300";
    linked.measures.push({ ...linked.measures[0], measurementId: "ea-kegworth-level" });
    areaStations(() => [linked]);
    const user = userEvent.setup();
    mapMock.bounds = [-1.6, 52.6, -1.0, 53.0];
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await user.type(input, "E300");
    await waitFor(() => expect(search.getAllByRole("option")).toHaveLength(2));
    expect(search.getByRole("option", { name: /Shardlow/ })).toBeVisible();
    expect(search.getByRole("option", { name: /Kegworth/ })).toBeVisible();
  });

  it("names only the providers whose stations can be searched", async () => {
    addPublishedPositions();
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (new URL(String(url), location.origin).pathname !== "/api/discovery/area")
        return historyResponse(url);
      const { data } = (await inventoryResponse([]).json()) as { data: InventoryArea };
      data.coverage[0].status = "fresh";
      data.coverage.push({
        providerId: "natural-resources-wales",
        label: "Natural Resources Wales",
        status: "unknown",
        lastVerifiedAt: null,
        unpositioned: null,
        measureDetailPartial: false,
      });
      return Response.json({ data });
    });
    mapMock.bounds = [-3.4, 51.4, -3.0, 51.6];
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const { search, input } = await openSearch();
    await userEvent.type(input, "zzz");
    await waitFor(() =>
      expect(search.getByRole("status").textContent).toBe(
        "No matching gauges · Environment Agency stations in this map area only",
      ),
    );
  });

  it("keeps river conditions on and a completed trace drawn when selecting a result", async () => {
    addPublishedPositions();
    vi.mocked(fetch).mockImplementation(async (url) =>
      new URL(String(url), location.origin).pathname === "/api/river/trace"
        ? catchmentTrace()
        : historyResponse(url),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await armTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    mapClick(screen.getByRole("region", { name: "River map" }));
    await waitFor(() => expect(traceKinds()).toContain("catchment"));
    openPanel("Layers");
    fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
    const drawn = traceKinds();

    const { search, input } = await openSearch();
    await user.type(input, "kegworth");
    await user.click(search.getByRole("option", { name: /Kegworth/ }));

    expect(screen.getByRole("heading", { name: "Kegworth" })).toHaveFocus();
    expect(traceKinds()).toEqual(drawn);
    openPanel("Layers");
    expect(screen.getByRole("button", { name: "River conditions" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens a verified station even when the initial list filter excludes it", async () => {
    addPublishedPositions();
    const station = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!.measurement.stationId;
    window.history.replaceState(null, "", `/?q=stone&station=${station}`);
    render(
      <MeasurementExplorer
        items={items}
        initialQuery={{ q: "stone", type: null }}
        initialState={readExplorerState({ station })}
      />,
    );
    await readyTrace();
    expect(mapMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-1.335368, 52.865431], zoom: 12 }),
    );
    expect(screen.getByRole("heading", { name: "Shardlow" })).toBeInTheDocument();
    openPanel("Stations");
    expect(stationList().getByRole("link", { name: "Stone Rainfall" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Shardlow" })).not.toBeInTheDocument();
  });

  it("starts with the GB map and keeps selected station details and viewport through filters", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const mapRegion = screen.getByRole("region", { name: "River map" });
    const map = within(mapRegion);
    openPanel("Layers");
    const layer = await screen.findByRole("button", { name: "Published stations", pressed: true });
    const shardlow = map.getByRole("button", { name: /^Shardlow ·/ });
    expect(new URLSearchParams(location.search).has("stations")).toBe(false);
    expect(map.getAllByRole("button")).toHaveLength(2);
    expect(mapMock.create).toHaveBeenCalledWith(expect.objectContaining({ bounds: GB_BOUNDS }));
    expect(mapMock.setLngLat).toHaveBeenCalledWith([-1.335368, 52.865431]);
    openPanel("Stations");
    expect(screen.getByRole("link", { name: "Stone Rainfall" })).toBeInTheDocument();

    shardlow.focus();
    await user.keyboard("{Enter}");
    const details = within(document.getElementById(shardlow.getAttribute("aria-controls")!)!);
    expect(details.getByRole("heading", { name: "Shardlow" })).toHaveFocus();
    expect(details.getByText("River Trent")).toBeInTheDocument();
    expect(details.getByText(/10 m resolution/)).toBeInTheDocument();
    expect(details.getByRole("link", { name: "Water level" })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-level",
    );
    expect(details.getByRole("link", { name: "Flow" })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-flow",
    );
    expect(
      details.getByRole("link", { name: "Environment Agency station record" }),
    ).toHaveAttribute("href", "https://environment.data.gov.uk/flood-monitoring/id/stations/4007");
    await user.tab();
    expect(details.getByRole("button", { name: "Collapse" })).toHaveFocus();

    openPanel("Stations");
    await user.click(screen.getByRole("radio", { name: "Flow" }));
    expect(map.getByRole("button", { name: /^Shardlow ·/ })).toBeInTheDocument();
    expect(map.queryByRole("button", { name: /^Kegworth ·/ })).not.toBeInTheDocument();
    expect(details.getByText("Water level")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Shardlow Flow" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Shardlow Water level" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "All" }));
    await user.type(screen.getByRole("searchbox"), "stone");
    expect(screen.getByText("No matching stations have verified locations")).toBeInTheDocument();
    expect(map.getAllByRole("button")).toHaveLength(1);
    const list = screen.getByRole("region", { name: "Stations" });
    expect(within(list).getByRole("link", { name: "Stone Rainfall" })).toBeInTheDocument();

    await user.clear(screen.getByRole("searchbox"));
    expect(screen.getByRole("region", { name: "River map" })).toBe(mapRegion);
    expect(map.getAllByRole("button")).toHaveLength(2);
    expect(details.getByText("Shardlow")).toBeInTheDocument();
    const layers = openPanel("Layers");
    await user.click(layer);
    await user.click(layers);
    expect(new URLSearchParams(location.search).get("stations")).toBe("hide");
    expect(map.queryByRole("button", { name: /^Shardlow ·/ })).not.toBeInTheDocument();
    expect(details.getByRole("heading", { name: "Shardlow" })).toBeInTheDocument();
    expect(mapMock.create).toHaveBeenCalledTimes(1);
    expect(mapMock.fitBounds).not.toHaveBeenCalled();
  });

  it("honours an explicit hidden station layer from a shared Explorer link", async () => {
    addPublishedPositions();
    window.history.replaceState(null, "", "/?stations=hide");
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} />);
    const map = within(screen.getByRole("region", { name: "River map" }));
    openPanel("Layers");
    const layer = await screen.findByRole("button", { name: "Published stations", pressed: false });
    expect(map.queryByRole("button", { name: /^Shardlow ·/ })).not.toBeInTheDocument();

    await user.click(layer);
    expect(map.getByRole("button", { name: /^Shardlow ·/ })).toBeVisible();
    expect(new URLSearchParams(location.search).has("stations")).toBe(false);
  });

  it("opens a desktop station panel at the map and ignores the previous station's pending summary", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-19T12:07:00Z") });
    addPublishedPositions();
    vi.stubGlobal("innerWidth", 1280);
    const user = userEvent.setup();
    let completeSummary!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          completeSummary = resolve;
        }),
    );
    vi.stubGlobal("fetch", request);
    render(<MeasurementExplorer items={items} />);
    const mapRegion = screen.getByRole("region", { name: "River map" });
    const map = within(mapRegion);

    const stationsButton = openPanel("Stations");
    const catalogue = screen.getByRole("region", { name: "Stations" });
    expect(
      mapRegion.compareDocumentPosition(catalogue) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(catalogue).getByRole("searchbox", { name: "Search" })).toBeVisible();
    expect(document.getElementById(stationsButton.getAttribute("aria-controls")!)).toContainElement(
      catalogue,
    );

    await user.click(await map.findByRole("button", { name: /^Shardlow ·/ }));
    expect(map.getByRole("button", { name: /^Shardlow ·/, pressed: true })).toBeVisible();
    const panel = screen.getByRole("region", { name: "Shardlow" });
    expect(panel.parentElement?.parentElement).toBe(mapRegion.parentElement);
    expect(within(panel).getByText("River Trent")).toBeVisible();
    expect(within(panel).getAllByText("Recent").length).toBeGreaterThan(0);
    expect(panel.querySelector("time")).toBeVisible();
    expect(request).not.toHaveBeenCalled();

    await user.click(within(panel).getByLabelText("Recent changes for Shardlow flow"));
    expect(request).toHaveBeenCalledTimes(1);
    const signal = request.mock.calls[0][1]?.signal;

    await user.click(map.getByRole("button", { name: /^Kegworth ·/ }));
    expect(signal?.aborted).toBe(true);
    expect(map.getByRole("button", { name: /^Kegworth ·/, pressed: true })).toBeVisible();
    expect(map.getByRole("button", { name: /^Shardlow ·/, pressed: false })).toBeVisible();
    await act(async () =>
      completeSummary(Response.json({ latest: null, summary: { status: "not_recent" } })),
    );
    expect(screen.getByRole("region", { name: "Kegworth" })).toBe(panel);
    const nextPanel = within(panel);
    expect(nextPanel.getByText("River Soar")).toBeVisible();
    expect(nextPanel.getByRole("link", { name: "Water level" })).toHaveAttribute(
      "href",
      "/measurements/ea-kegworth-level",
    );
    expect(screen.queryByRole("region", { name: "Shardlow" })).not.toBeInTheDocument();
    expect(screen.queryByText("Recent changes unavailable")).not.toBeInTheDocument();

    await user.click(
      nextPanel.getByRole("button", { name: /^Add to comparison: Kegworth · Water level/ }),
    );
    expect(screen.getByRole("button", { name: "Compare (1)" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Kegworth" })).not.toBeInTheDocument();
    expect(mapRegion).toHaveFocus();
    expect(map.getByRole("button", { name: /^Kegworth ·/, pressed: false })).toBeVisible();
    expect(mapMock.create).toHaveBeenCalledTimes(1);
    expect(mapMock.easeTo).not.toHaveBeenCalled();
  });

  it("lets mobile users collapse, expand and dismiss a discoverable station at the map", async () => {
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(inventoryResponse([providerStation("Rain Lane", -1.3)])),
    );
    render(<MeasurementExplorer items={items} />);
    await readyTrace();
    moveArea([-1.5, 52.5, -1, 53]);
    const mapRegion = screen.getByRole("region", { name: "River map" });
    const map = within(mapRegion);
    const marker = { name: "Rain Lane · Rainfall · No published data" };
    await user.pointer({ keys: "[TouchA]", target: await map.findByRole("button", marker) });
    const panel = within(screen.getByRole("region", { name: "Rain Lane" }));
    expect(panel.getByRole("heading")).toHaveFocus();
    expect(panel.getByText("No published data")).toBeVisible();
    expect(panel.getByText("Rainfall")).toBeVisible();
    expect(panel.queryByRole("link")).not.toBeInTheDocument();
    expect(map.getByRole("button", { ...marker, pressed: true })).toBeVisible();

    await user.click(panel.getByRole("button", { name: "Collapse", expanded: true }));
    expect(panel.getByRole("heading")).toBeVisible();
    expect(panel.getByText("Rainfall")).not.toBeVisible();
    await user.click(panel.getByRole("button", { name: "Expand", expanded: false }));
    expect(panel.getByText("Rainfall")).toBeVisible();

    await user.click(panel.getByRole("button", { name: "Close station details" }));
    expect(screen.queryByRole("region", { name: "Rain Lane" })).not.toBeInTheDocument();
    expect(map.getByRole("button", { ...marker, pressed: false })).toBeVisible();
    expect(mapMock.create).toHaveBeenCalledTimes(1);
  });

  it("loads a map measurement summary only when opened and labels a stale flow reading", async () => {
    addPublishedPositions();
    const fetchSummary = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        latest: {
          kind: "instantaneous",
          status: "available",
          freshness: "stale",
          observedAt: "2026-11-19T09:00:00Z",
          value: 21.4,
        },
        summary: { status: "not_recent", observedAt: "2026-11-19T09:00:00Z" },
      }),
    );
    vi.stubGlobal("fetch", fetchSummary);
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const map = within(screen.getByRole("region", { name: "River map" }));
    const marker = await map.findByRole("button", { name: /^Shardlow ·/ });
    await user.click(marker);
    const details = within(document.getElementById(marker.getAttribute("aria-controls")!)!);
    expect(fetchSummary).not.toHaveBeenCalled();
    const summary = details.getByLabelText("Recent changes for Shardlow flow");
    await user.click(summary);
    const disclosure = within(summary.closest("details")!);
    expect(await disclosure.findByText("21.4 m3/s")).toBeVisible();
    expect(disclosure.getByText("Stale")).toBeVisible();
    expect(disclosure.getByText("Last reading 19 Nov, 09:00")).toBeVisible();
    expect(fetchSummary).toHaveBeenCalledExactlyOnceWith(
      "/api/measurements/ea-shardlow-flow/summary",
      { signal: expect.any(AbortSignal) },
    );
  });

  it("shares a comparison between a marker and the accessible list and restores it from the URL", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    const explorer = <MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />;
    render(explorer);
    const map = within(screen.getByRole("region", { name: "River map" }));
    const marker = await map.findByRole("button", { name: /^Shardlow ·/ });
    fireEvent.click(marker);
    const details = within(document.getElementById(marker.getAttribute("aria-controls")!)!);
    fireEvent.click(
      details.getByRole("button", { name: /^Add to comparison: Shardlow · Water level/ }),
    );
    openPanel("Stations");
    const list = stationList();
    const duplicate = list.getByRole("button", {
      name: /^Added to comparison: Shardlow · Water level/,
    });
    expect(duplicate).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(duplicate);
    const selection = () => within(screen.getByRole("region", { name: "Comparison selection" }));
    openPanel("Compare (1)");
    expect(selection().queryByRole("link")).not.toBeInTheDocument();
    expect(selection().getAllByRole("listitem")).toHaveLength(1);

    fireEvent.click(map.getByRole("button", { name: /^Shardlow ·/ }));
    fireEvent.click(details.getByRole("button", { name: /^Add to comparison: Shardlow · Flow/ }));
    openPanel("Stations");
    const rainfall = list.getByRole("button", { name: /^Needs a third axis: Stone · Rainfall/ });
    expect(rainfall).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(rainfall);
    openPanel("Compare (2)");
    expect(selection().getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(selection().getByRole("button", { name: /^Remove Shardlow · Flow/ }));
    openPanel("Stations");
    fireEvent.click(list.getByRole("button", { name: /^Add to comparison: Stone · Rainfall/ }));
    await user.type(screen.getByRole("searchbox"), "stone");
    const query = "?a=ea-shardlow-level&b=ea-stone-rainfall";
    openPanel("Compare (2)");
    expect(
      selection().getByRole("link", { name: "Compare selected measurements" }),
    ).toHaveAttribute("href", `/compare${query}`);
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toMatchObject({
      a: "ea-shardlow-level",
      b: "ea-stone-rainfall",
      station: "ea-shardlow",
    });

    cleanup();
    render(explorer);
    openPanel("Stations");
    expect(screen.getByRole("searchbox")).toHaveValue("stone");
    openPanel("Compare (2)");
    expect(screen.getByRole("link", { name: "Compare selected measurements" })).toHaveAttribute(
      "href",
      `/compare${query}`,
    );
  });

  it("accepts four compatible IDs and blocks a fifth until one is removed", async () => {
    const levels = items.filter(({ measurement }) => measurement.parameter === "level");
    for (const { measurement } of levels) {
      measurement.datum = "AOD";
      measurement.unit = "mAOD";
    }
    const user = userEvent.setup();
    render(<MeasurementExplorer items={levels} initialQuery={{ q: "", type: null }} />);
    const list = within(
      document.getElementById(openPanel("Stations").getAttribute("aria-controls")!)!,
    );
    for (const button of list.getAllByRole("button", { name: /^Add to comparison/ }).slice(0, 4)) {
      await user.click(button);
    }
    const fifth = list.getByRole("button", { name: /^Four measurements selected/ });
    expect(fifth).toHaveAttribute("aria-disabled", "true");
    await user.click(fifth);
    openPanel("Compare (4)");
    const selection = within(screen.getByRole("region", { name: "Comparison selection" }));
    expect(selection.getAllByRole("listitem")).toHaveLength(4);
    const href = selection.getByRole("link").getAttribute("href");
    expect(href).toBe(
      "/compare?" +
        new URLSearchParams(
          Object.fromEntries(
            levels
              .slice(0, 4)
              .map(({ measurement }, index) => ["abcd"[index], measurement.measurementId]),
          ),
        ),
    );
    await user.click(selection.getAllByRole("button", { name: /^Remove/ })[0]);
    openPanel("Stations");
    expect(fifth).toHaveAttribute("aria-disabled", "false");
    await user.click(fifth);
    openPanel("Compare (4)");
    expect(selection.getAllByRole("listitem")).toHaveLength(4);
  });

  it("opens the GB map even when the URL filters out all verified locations", async () => {
    addPublishedPositions();
    window.history.replaceState(null, "", "/?q=stone");
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "stone", type: null }} />);
    openPanel("Stations");
    expect(screen.getByRole("link", { name: "Stone Rainfall" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "River map" })).toBeInTheDocument();
    await screen.findByText("No matching stations have verified locations");
    expect(mapMock.create).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /^Shardlow ·/ })).not.toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    expect(await screen.findByRole("button", { name: /^Shardlow ·/ })).toBeInTheDocument();
  });

  it("shows readings that arrive after the page, and never a missing one as a value", async () => {
    let arrive: (readings: LateReadings) => void;
    const late = new Promise<LateReadings>((resolve) => (arrive = resolve));
    const [first, second] = items;
    const waiting = items.map((item, index) =>
      index < 2 ? { ...item, latest: "loading" as const } : item,
    );
    render(<MeasurementExplorer items={waiting} late={late} />);
    openPanel("Stations");
    expect(stationList().getAllByText("Loading reading")).toHaveLength(2);
    expect(stationList().queryByText("Latest reading unavailable")).not.toBeInTheDocument();
    await act(async () =>
      arrive([
        [first.measurement.measurementId, first.latest as PublicLatest],
        [second.measurement.measurementId, null],
      ]),
    );
    expect(stationList().queryByText("Loading reading")).not.toBeInTheDocument();
    expect(stationList().getAllByText("Latest reading unavailable")).toHaveLength(1);
  });

  it("updates an open gauge without disturbing the map, the search or focus", async () => {
    addPublishedPositions();
    let arrive: (readings: LateReadings) => void;
    const late = new Promise<LateReadings>((resolve) => (arrive = resolve));
    // React's own promise for streamed props returns nothing from then().
    const then = late.then.bind(late);
    late.then = ((...handlers: Parameters<typeof then>) =>
      void then(...handlers)) as unknown as typeof then;
    const waiting = items.map((item) => ({ ...item, latest: "loading" as const }));
    render(<MeasurementExplorer items={waiting} late={late} />);
    const marker = await screen.findByRole("button", { name: /^Shardlow ·/ });
    fireEvent.click(marker);
    const panel = within(screen.getByRole("region", { name: "Shardlow" }));
    expect(panel.getAllByText("Loading reading").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Find gauge" }));
    const search = screen.getByRole("combobox", { name: /reference/ });
    fireEvent.change(search, { target: { value: "kegw" } });
    const current = screen.getByRole("button", { name: /^Shardlow ·/ });
    const url = window.location.href;
    const camera = () =>
      [mapMock.create, mapMock.jumpTo, mapMock.panBy, mapMock.easeTo, mapMock.setLngLat].map(
        (call) => call.mock.calls.length,
      );
    const before = camera();

    await act(async () =>
      arrive(
        items.map(({ measurement, latest }) => [
          measurement.measurementId,
          latest as PublicLatest | null,
        ]),
      ),
    );
    expect(panel.queryByText("Loading reading")).not.toBeInTheDocument();
    expect(panel.getByText(/^[\d.]+ mASD$/)).toBeInTheDocument();
    expect(search).toHaveFocus();
    expect(search).toHaveValue("kegw");
    expect(screen.getByRole("option", { name: /Kegworth/ })).toBeVisible();
    // The same marker, not a new one.
    expect(screen.getByRole("button", { name: /^Shardlow ·/ })).toBe(current);
    expect(camera()).toEqual(before);
    expect(window.location.href).toBe(url);
  });

  it("stops waiting for readings after a silent drop, but still shows them if they arrive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let arrive: (readings: LateReadings) => void;
    const late = new Promise<LateReadings>((resolve) => (arrive = resolve));
    const waiting = items.map((item) => ({ ...item, latest: "loading" as const }));
    render(<MeasurementExplorer items={waiting} late={late} />);
    openPanel("Stations");
    act(() => void vi.advanceTimersByTime(LATE_READINGS_MS - 1));
    expect(stationList().getAllByText("Loading reading")).toHaveLength(items.length);
    act(() => void vi.advanceTimersByTime(1));
    expect(stationList().getAllByText("Latest reading unavailable")).toHaveLength(items.length);
    const [{ measurement, latest }] = items;
    await act(async () => arrive([[measurement.measurementId, latest as PublicLatest]]));
    expect(stationList().getAllByText("Latest reading unavailable")).toHaveLength(items.length - 1);
  });

  it("marks readings unavailable when the connection drops first", async () => {
    const waiting = items.map((item) => ({ ...item, latest: "loading" as const }));
    render(<MeasurementExplorer items={waiting} late={Promise.reject(new Error("closed"))} />);
    openPanel("Stations");
    expect(await stationList().findAllByText("Latest reading unavailable")).toHaveLength(
      items.length,
    );
  });

  it.each(["WebGL", "tiles"])("keeps discovery usable when %s is unavailable", async (failure) => {
    addPublishedPositions();
    mapMock.fail = failure === "WebGL";
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    if (failure === "tiles") {
      const marker = await screen.findByRole("button", { name: /^Shardlow ·/ });
      act(() => mapMock.events.dispatchEvent(new Event("error")));
      expect(screen.getByText("Map partly loaded")).toBeInTheDocument();
      expect(marker).toBeInTheDocument();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent("River map unavailable");
    }

    openPanel("Stations");
    await user.type(screen.getByRole("searchbox"), "kegw");
    expect(screen.getByRole("link", { name: "Kegworth Water level" })).toHaveAttribute(
      "href",
      "/measurements/ea-kegworth-level",
    );
    expect(screen.queryByRole("link", { name: "Shardlow Flow" })).not.toBeInTheDocument();
  });

  it("traces only in trace mode and keeps station markers available for browsing", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    const fetchTrace = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchTrace);
    const route = { direction: "downstream", completeness: "incomplete" };
    const geometry = {
      type: "MultiLineString",
      coordinates: [
        [
          [-1.32, 52.86],
          [-1.3, 52.88],
        ],
        [
          [-1.2, 52.9],
          [-1.1, 52.92],
        ],
      ],
    };
    const matched = {
      matchStatus: "Matched",
      release: traceRelease,
      snappedSample: { position: [-1.32, 52.86], snapOffsetM: 17.6 },
      route,
      attribution: "Synthetic network attribution",
      geometry,
    };
    fetchTrace.mockResolvedValueOnce(
      Response.json({
        data: {
          ...matched,
          route: { ...route, direction: "upstream" },
          geometry: { type: "LineString", coordinates: geometry.coordinates[0] },
        },
      }),
    );
    fetchTrace.mockResolvedValueOnce(Response.json({ data: matched }));
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const map = screen.getByRole("region", { name: "River map" });
    const marker = await within(map).findByRole("button", { name: /^Shardlow ·/ });
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    const mode = screen.getByRole("button", { name: "Trace river", pressed: false });
    mapClick(map);
    expect(fetchTrace).not.toHaveBeenCalled();
    await user.click(mode);
    expect(mode).toHaveAttribute("aria-pressed", "true");
    mapClick(marker);
    expect(fetchTrace).not.toHaveBeenCalled();
    marker.focus();
    await user.keyboard("{Enter}");
    mapClick(marker);
    expect(fetchTrace).not.toHaveBeenCalled();
    const details = within(document.getElementById(marker.getAttribute("aria-controls")!)!);
    expect(details.getAllByRole("button", { name: /^Add to comparison/ })).toHaveLength(2);
    await user.click(mode);
    await user.click(within(map).getByRole("button", { name: /^Shardlow ·/, pressed: true }));
    expect(mode).toHaveAttribute("aria-pressed", "false");
    mapClick(map);
    expect(fetchTrace).not.toHaveBeenCalled();
    const station = screen.getByRole("button", { name: "Trace upstream" });
    station.focus();
    await user.keyboard("{Enter}");
    expect(fetchTrace.mock.calls[0][0]).toBe(
      "/api/river/trace?lon=-1.33536800&lat=52.86543100&direction=upstream",
    );
    expect(await screen.findByText(/upstream route incomplete/)).toBeInTheDocument();
    await waitFor(() => expect(traceKinds()).toContain("upstream"));
    expect(screen.getByText(/Matched river point · 18 m away/)).toBeInTheDocument();
    expect(
      screen.getByText(/test-network · 0123456789ab · Synthetic network attribution/),
    ).toBeInTheDocument();
    expect(currentTraceData()).toEqual({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { kind: "selected" },
          geometry: { type: "Point", coordinates: [-1.335368, 52.865431] },
        },
        {
          type: "Feature",
          properties: { kind: "snapped" },
          geometry: { type: "Point", coordinates: [-1.32, 52.86] },
        },
        {
          type: "Feature",
          properties: { kind: "upstream" },
          geometry: { type: "LineString", coordinates: geometry.coordinates[0] },
        },
      ],
    });

    await user.selectOptions(screen.getByRole("combobox", { name: "Direction" }), "downstream");
    expect(fetchTrace.mock.calls[1][0]).toBe(
      "/api/river/trace?lon=-1.33536800&lat=52.86543100&direction=downstream",
    );
    expect(await screen.findByText(/downstream route incomplete/)).toBeInTheDocument();
    await waitFor(() => expect(traceKinds()).toContain("downstream"));
    expect(mapMock.addSource).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Clear catchment" }));
    expect(mapMock.setData).toHaveBeenLastCalledWith({ type: "FeatureCollection", features: [] });
    expect(screen.queryByText(/upstream route incomplete/)).not.toBeInTheDocument();

    expect(mode).toHaveAttribute("aria-pressed", "false");
    expect(details.getAllByRole("button", { name: /^Add to comparison/ })).toHaveLength(2);
    expect(map).toHaveClass("maplibregl-map");
    mapClick(map);
    expect(fetchTrace).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["Polygon", polygon, 0],
    ["MultiPolygon", [polygon], 25.5],
  ])(
    "toggles a %s separately from both traced directions and preserves the comparison",
    async (type, coordinates, pourPointOffsetM) => {
      addPublishedPositions();
      const user = userEvent.setup();
      const geometry = { type, coordinates };
      const fetchTrace = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            data: {
              ...matchedTrace("upstream"),
              catchment: { ...publishedCatchment, geometry, pourPointOffsetM },
            },
          }),
        )
        .mockResolvedValueOnce(catchmentResults())
        .mockResolvedValueOnce(Response.json({ data: matchedTrace("downstream") }))
        .mockResolvedValueOnce(
          Response.json({
            data: { ...matchedTrace("upstream"), catchment: publishedCatchment },
          }),
        )
        .mockResolvedValueOnce(catchmentResults());
      vi.stubGlobal("fetch", (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        String(url).startsWith("/api/measurements/comparison")
          ? Promise.resolve(historyResponse(url))
          : fetchTrace(url, init),
      );
      render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
      await user.click(await screen.findByRole("button", { name: /^Shardlow ·/ }));
      act(() => mapMock.events.dispatchEvent(new Event("load")));
      const details = within(
        document.getElementById(
          screen.getByRole("button", { name: /^Shardlow ·/ }).getAttribute("aria-controls")!,
        )!,
      );
      for (const button of details.getAllByRole("button", { name: /^Add to comparison/ })) {
        await user.click(button);
      }
      openPanel("Compare (2)");
      const compare = screen.getByRole("link", { name: "Compare selected measurements" });
      const comparisonUrl = compare.getAttribute("href");
      const map = screen.getByRole("region", { name: "River map" });
      await armTrace();
      mapClick(map);
      await screen.findByRole("button", { name: "Hide catchment" });
      const direction = screen.getByRole("combobox", { name: "Direction" });
      await waitFor(() =>
        expect(currentTraceData().features).toContainEqual({
          type: "Feature",
          properties: { kind: "catchment" },
          geometry,
        }),
      );
      expect(mapMock.addLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "fill",
          source: "river-trace",
          filter: ["==", ["get", "kind"], "catchment"],
          paint: expect.objectContaining({ "fill-opacity": 0.15 }),
        }),
      );
      expect(mapMock.addLayer).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "line",
          source: "river-trace",
          filter: ["==", ["get", "kind"], "catchment"],
          paint: expect.objectContaining({ "line-dasharray": [3, 2] }),
        }),
      );
      expect(screen.getByText("Modelled catchment · 12.5 km²")).toBeInTheDocument();
      expect(screen.getByText(/ORN v2.0 GeoPackage/)).toBeInTheDocument();
      if (pourPointOffsetM) {
        expect(screen.getByText(/25.5 m downstream of the matched point/)).toBeInTheDocument();
        expect(traceKinds()).not.toContain("pour-point");
      } else {
        expect(screen.getByText(/Catchment outlet · at the matched point/)).toBeInTheDocument();
        expect(currentTraceData().features).toContainEqual({
          type: "Feature",
          properties: { kind: "pour-point" },
          geometry: { type: "Point", coordinates: [-1.32, 52.86] },
        });
      }
      await screen.findByText("No published measurements found");
      await user.selectOptions(direction, "downstream");
      expect(await screen.findByRole("checkbox", { name: "Downstream route" })).toBeChecked();
      const upstream = screen.getByRole("checkbox", { name: "Upstream reaches" });
      const downstream = screen.getByRole("checkbox", { name: "Downstream route" });
      await user.click(upstream);
      expect(traceKinds()).not.toContain("upstream");
      expect(traceKinds()).toContain("downstream");
      await user.click(downstream);
      expect(traceKinds()).not.toContain("downstream");
      expect(traceKinds()).toContain("catchment");
      await user.click(upstream);
      await user.click(screen.getByRole("button", { name: "Hide catchment" }));
      expect(traceKinds()).toEqual(["selected", "snapped", "upstream"]);
      await user.click(screen.getByRole("button", { name: "Show catchment" }));
      await user.selectOptions(direction, "downstream");
      expect(traceKinds()).toContain("catchment");
      expect(downstream).not.toBeChecked();
      expect(fetchTrace).toHaveBeenCalledTimes(3);
      await user.click(screen.getByRole("button", { name: "Clear catchment" }));
      expect(traceKinds()).toEqual([]);
      expect(details.queryByRole("heading", { name: "Shardlow" })).not.toBeInTheDocument();
      expect(compare).toHaveAttribute("href", comparisonUrl);

      await armTrace();
      mapClick(map, -1.2, 52.6);
      expect(await screen.findByRole("button", { name: "Hide catchment" })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Direction" })).toHaveValue("upstream");
      await waitFor(() => expect(traceKinds()).toContain("catchment"));
    },
  );

  it.each([
    [
      "unmatched",
      { matchStatus: "NoMatch", route: null, snappedSample: null, geometry: null, catchment: null },
      /No river matched/,
    ],
    [
      "unavailable",
      { catchment: { ...publishedCatchment, status: "unavailable", geometry: null } },
      /Catchment boundary unavailable/,
    ],
    [
      "not loaded",
      { catchment: { ...publishedCatchment, status: "not-loaded", geometry: null } },
      /Catchment boundary unavailable/,
    ],
    [
      "invalid geometry withheld",
      { catchment: { ...publishedCatchment, geometry: null } },
      /Catchment boundary unavailable/,
    ],
    [
      "unapproved source withheld",
      { catchment: { ...publishedCatchment, geometry: null, sourceNetworkRelease: null } },
      /Catchment boundary unavailable/,
    ],
    ["oversized", null, /River trace is too large to display/],
  ])("offers no catchment when the result is %s", async (_scenario, data, message) => {
    addPublishedPositions();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          data
            ? Response.json({ data: { ...matchedTrace("upstream"), ...data } })
            : new Response(null, { status: 413 }),
        ),
    );
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    await armTrace();
    mapClick(screen.getByRole("region", { name: "River map" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Measurements" })).not.toBeInTheDocument();
    expect(traceKinds()).toContain("selected");
    expect(traceKinds()).not.toContain("catchment");
  });

  it("automatically finds published catchment stations and uses the shared comparison", async () => {
    window.history.replaceState(null, "", "/?q=shardlow");
    addPublishedPositions();
    const user = userEvent.setup();
    const shardlow = items
      .map(({ measurement }) => measurement)
      .filter(({ name }) => name === "Shardlow");
    shardlow[1].position = shardlow[0].position;
    const stone = items.find(
      ({ measurement }) => measurement.parameter === "rainfall",
    )!.measurement;
    stone.position = { longitude: -1.28, latitude: 52.81, precisionMetres: 10 } as const;
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults([shardlow, [stone]]));
    let finishOldHistory!: (response: Response) => void;
    const fetchHistory = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOldHistory = resolve;
          }),
      )
      .mockImplementation(async (url) => {
        const now = Date.parse("2026-11-19T12:07:00Z");
        const client = createRdpClient({
          mode: "fixture",
          transport: createFixtureTransport(() => now),
        });
        const rainfall = await loadChartHistory(
          client,
          stone.measurementId,
          stone.kind,
          rangeWindow("30d", now),
        );
        const window = rangeWindow("30d", now);
        return historyResponse(url, rainfall, {
          ...window,
          status: "ok",
          pages: 1,
          retrievedAt: new Date(now).toISOString(),
          coverage: { status: "unknown", gaps: [] },
          observations: ["2026-11-19T11:30:00Z", "2026-11-19T11:45:00Z"].map(
            (observedAt, index) => ({
              observedAt,
              ingestedAt: observedAt,
              value: 2 + index,
              quality: null,
              revision: 1,
            }),
          ),
        });
      });
    vi.stubGlobal("fetch", (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(url).startsWith("/api/measurements/comparison")
        ? fetchHistory(url, init)
        : fetchRiver(url, init),
    );
    render(<MeasurementExplorer items={items} initialQuery={{ q: "shardlow", type: null }} />);
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    const map = screen.getByRole("region", { name: "River map" });
    await armTrace();
    mapClick(map);

    const panel = within(await screen.findByRole("region", { name: "Measurements" }));
    await waitFor(() =>
      expect(traceKinds()).toEqual(expect.arrayContaining(["selected", "catchment"])),
    );
    expect(fetchRiver.mock.calls[1][0]).toBe(
      "/api/river/upstream-measurements?lon=-1.25000000&lat=52.50000000&release=0123456789abcdef",
    );
    const list = within(
      await panel.findByRole("list", { name: "Stations inside the modelled catchment" }),
    );
    expect(panel.getByRole("link", { name: "How stations are included" })).toHaveAttribute(
      "href",
      "/about#catchments",
    );
    expect(list.getAllByText("Upstream connection unverified")).toHaveLength(2);
    expect(list.getByLabelText("Recent changes for Shardlow flow")).toBeInTheDocument();
    expect(list.queryByLabelText("Recent changes for Stone rainfall")).not.toBeInTheDocument();
    expect(
      within(list.getByRole("link", { name: /^Rainfall/ }).closest("li")!).queryByText(
        "Upstream connection unverified",
      ),
    ).not.toBeInTheDocument();
    expect(
      list.getAllByRole("heading", { level: 3 }).map(({ textContent }) => textContent),
    ).toEqual(["Shardlow", "Stone"]);
    expect(list.getByRole("link", { name: /^Flow/ })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-flow",
    );
    expect(
      within(list.getByRole("link", { name: /^Flow/ }).closest("li")!).getByText(
        "Upstream connection unverified",
      ),
    ).toBeInTheDocument();
    expect(within(map).getAllByRole("button")).toHaveLength(2);
    expect(mapMock.setLngLat).toHaveBeenCalledWith([-1.28, 52.81]);
    const marker = within(map).getByRole("button", {
      name: "Stone · Rainfall · Published · Inside the modelled catchment",
    });
    await user.click(marker);
    const details = document.getElementById(marker.getAttribute("aria-controls")!)!;
    openPanel("Layers");
    const mapType = screen.getByRole("combobox", { name: "Map measurement type" });
    await user.selectOptions(mapType, "flow");
    expect(within(map).queryByRole("button", { name: /^Stone ·/ })).not.toBeInTheDocument();
    expect(within(details).getByText("Stone")).toBeInTheDocument();
    expect(traceKinds()).toContain("catchment");
    await user.selectOptions(mapType, "");
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));

    openPanel("Catchment");
    expect(list.getByRole("link", { name: /^Rainfall/ })).toBeVisible();
    await user.click(
      list.getByRole("button", { name: /^Add to comparison: Shardlow · Water level/ }),
    );
    await user.click(list.getByRole("button", { name: /^Add to comparison: Stone · Rainfall/ }));
    const flow = list.getByRole("button", { name: /^Needs a third axis: Shardlow · Flow/ });
    expect(flow).toHaveAttribute("aria-disabled", "true");
    await user.click(flow);
    expect(fetchHistory).not.toHaveBeenCalled();
    openPanel("Compare (2)");
    const comparison = within(screen.getByRole("region", { name: "Comparison selection" }));
    const compare = comparison.getByRole("link", { name: "Compare selected measurements" });
    expect(compare).toHaveAttribute("href", "/compare?a=ea-shardlow-level&b=ea-stone-rainfall");
    const chart = within(screen.getByRole("region", { name: "Comparison history" }));
    expect(chart.getByText("Loading 7 days for 2 measurements")).toBeInTheDocument();
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    await user.click(chart.getByRole("button", { name: "30 days" }));
    expect(fetchHistory.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetchHistory.mock.calls[1][0]).toBe(
      "/api/measurements/comparison?a=ea-shardlow-level&b=ea-stone-rainfall&range=30d",
    );
    expect(await chart.findByText("Showing 30 days for 2 measurements")).toBeInTheDocument();
    const view = chart.getByRole("combobox", { name: "Rainfall view" });
    expect(view).toHaveDisplayValue("Rolling 24-hour total");
    await user.selectOptions(view, "hourly");
    expect(chart.getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /mm · Hourly totals/,
    );
    await user.click(chart.getByText("Time offsets"));
    const shifts = chart.getByRole("group", { name: "Stone rainfall" });
    const offset = within(shifts).getByRole("spinbutton", { name: "Offset (minutes)" });
    await user.clear(offset);
    await user.type(offset, "30");
    await user.click(within(shifts).getByRole("button", { name: "Apply" }));
    expect(chart.getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /Stone rainfall \(\+30 min\).*Hourly totals/,
    );
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(new URLSearchParams(location.search).get("rain")).toBe("hourly");
    await user.selectOptions(
      chart.getByRole("combobox", { name: "River level view" }),
      "normalised",
    );
    expect(chart.getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /Relative level \(0–1, unitless\).*Stone rainfall \(\+30 min\).*Hourly totals/,
    );
    expect(fetchHistory).toHaveBeenCalledTimes(2);
    expect(new URLSearchParams(location.search).get("level")).toBe("normalised");
    expect(new URLSearchParams(location.search).get("ob")).toBe("30");
    await act(async () => finishOldHistory(new Response(null, { status: 503 })));
    expect(chart.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "River map" })).toBe(map);
    expect(within(details).getByText("Stone")).toBeInTheDocument();
    expect(list.getByText("Stone")).toBeInTheDocument();
    expect(mapMock.create).toHaveBeenCalledTimes(1);
    expect(mapMock.fitBounds).not.toHaveBeenCalled();
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toMatchObject({
      a: "ea-shardlow-level",
      b: "ea-stone-rainfall",
      range: "30d",
      lon: "-1.300000",
      lat: "52.800000",
      zoom: "8.500",
      station: stone.stationId,
      traceLon: "-1.25000000",
      traceLat: "52.50000000",
      direction: "upstream",
      catchment: "show",
    });
    openPanel("Catchment");
    await user.click(screen.getByRole("checkbox", { name: "Upstream reaches" }));
    expect(traceKinds()).toEqual(expect.arrayContaining(["selected", "catchment"]));
    await user.click(screen.getByRole("button", { name: "Hide catchment" }));
    expect(compare).toHaveAttribute(
      "href",
      "/compare?a=ea-shardlow-level&b=ea-stone-rainfall&range=30d&rain=hourly&level=normalised&ob=30",
    );
    openPanel("Compare (2)");
    await user.click(comparison.getByRole("button", { name: /^Remove Stone · Rainfall/ }));
    expect(screen.queryByRole("region", { name: "Comparison history" })).not.toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).has("b")).toBe(false);
    expect(fetchHistory).toHaveBeenCalledTimes(3);
    openPanel("Catchment");
    expect(list.getByRole("button", { name: /^Add to comparison: Shardlow · Flow/ })).toBeEnabled();
    expect(fetchRiver).toHaveBeenCalledTimes(2);
  });

  it("restores comparison range, viewport, station and catchment from a shared explorer URL", async () => {
    addPublishedPositions();
    const station = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!.measurement.stationId;
    const params = new URLSearchParams({
      a: "ea-shardlow-level",
      b: "ea-stone-rainfall",
      c: "ea-shardlow-flow",
      range: "30d",
      lon: "-1.3",
      lat: "52.8",
      zoom: "8.5",
      station,
      traceLon: "-1.25",
      traceLat: "52.5",
      direction: "downstream",
      catchment: "show",
    });
    window.history.replaceState(null, "", `/?${params}`);
    const fetchHistory = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(async (url) => historyResponse(url));
    const fetchTrace = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: matchedTrace("downstream") }))
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults());
    vi.stubGlobal("fetch", (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(url).startsWith("/api/measurements/comparison")
        ? fetchHistory(url, init)
        : fetchTrace(url, init),
    );
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    expect(mapMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ center: [-1.3, 52.8], zoom: 8.5 }),
    );
    openPanel("Catchment");
    expect(await screen.findByText(/Modelled catchment/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Direction" })).toHaveValue("downstream");
    await screen.findByText("No published measurements found");
    expect(fetchTrace.mock.calls.map(([url]) => url)).toEqual([
      "/api/river/trace?lon=-1.25000000&lat=52.50000000&direction=downstream",
      "/api/river/trace?lon=-1.25000000&lat=52.50000000&direction=upstream",
      "/api/river/upstream-measurements?lon=-1.25000000&lat=52.50000000&release=0123456789abcdef",
    ]);
    const map = screen.getByRole("region", { name: "River map" });
    expect(screen.getByRole("button", { name: "Trace river", pressed: false })).toBeEnabled();
    mapClick(map);
    expect(fetchTrace).toHaveBeenCalledTimes(3);
    const marker = within(map).getByRole("button", { name: /^Shardlow ·/ });
    const details = document.getElementById(marker.getAttribute("aria-controls")!)!;
    expect(within(details).getByText("Shardlow")).toBeInTheDocument();
    openPanel("Compare (2)");
    const chart = within(screen.getByRole("region", { name: "Comparison history" }));
    expect(chart.getByRole("button", { name: "30 days", pressed: true })).toBeInTheDocument();
    expect(await chart.findByRole("alert")).toHaveTextContent("Comparison unavailable");
    await user.click(chart.getByRole("button", { name: "Retry" }));
    expect(await chart.findByText("Showing 30 days for 2 measurements")).toBeInTheDocument();
    expect(fetchHistory.mock.calls.map(([url]) => url)).toEqual(
      Array(2).fill(
        "/api/measurements/comparison?a=ea-shardlow-level&b=ea-stone-rainfall&range=30d",
      ),
    );
    expect(new URLSearchParams(window.location.search).has("c")).toBe(false);
    expect(mapMock.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "River map" })).toBe(map);
  });

  it("copies a clean link and restores its applied transforms using direct navigation and Back/Forward", async () => {
    addPublishedPositions();
    const now = Date.parse("2026-11-19T12:07:00Z");
    const client = createRdpClient({
      mode: "fixture",
      transport: createFixtureTransport(() => now),
    });
    const rainfall = await loadChartHistory(
      client,
      "ea-stone-rainfall",
      "period_total",
      rangeWindow("30d", now),
    );
    const fetchHistory = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) => historyResponse(url, rainfall));
    vi.stubGlobal("fetch", fetchHistory);
    window.history.replaceState(
      null,
      "",
      "/?a=ea-shardlow-level&b=ea-stone-rainfall&c=ea-unpublished&range=30d&rain=hourly&ob=30&q=private&token=secret#main",
    );
    const user = userEvent.setup();
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new Error("Blocked"));
    const { unmount } = render(<MeasurementExplorer items={items} />);
    openPanel("Compare (2)");
    const chart = () => within(screen.getByRole("region", { name: "Comparison history" }));
    expect(await chart().findByRole("combobox", { name: "Rainfall view" })).toHaveValue("hourly");
    expect(chart().getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /Stone rainfall \(\+30 min\)/,
    );
    expect(screen.getByText(/Some linked measurements/)).toBeInTheDocument();
    expect(
      fetchHistory.mock.calls.map(([url, options]) => [url, options?.method ?? "GET"]),
    ).toEqual([
      ["/api/measurements/comparison?a=ea-shardlow-level&b=ea-stone-rainfall&range=30d", "GET"],
    ]);

    openPanel("Layers");
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    const url = new URL(
      (screen.getByRole("textbox", { name: "Copy this link" }) as HTMLInputElement).value,
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      a: "ea-shardlow-level",
      b: "ea-stone-rainfall",
      range: "30d",
      rain: "hourly",
      ob: "30",
    });
    expect(url.hash).toBe("");
    openPanel("Layers");
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(write).toHaveBeenLastCalledWith(url.href);
    expect(screen.getByText("Link copied")).toBeInTheDocument();

    unmount();
    window.history.replaceState(null, "", url);
    render(<MeasurementExplorer items={items} />);
    openPanel("Compare (2)");
    const view = await chart().findByRole("combobox", { name: "Rainfall view" });
    expect(view).toHaveValue("hourly");
    await user.selectOptions(view, "native");
    const historyLength = history.length;
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));
    act(() => mapMock.events.dispatchEvent(new Event("moveend")));
    expect(history.length).toBe(historyLength);
    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.back();
      await popped;
    });
    expect(await chart().findByRole("combobox", { name: "Rainfall view" })).toHaveValue("hourly");
    expect(chart().getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /Stone rainfall \(\+30 min\)/,
    );
    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.forward();
      await popped;
    });
    expect(await chart().findByRole("combobox", { name: "Rainfall view" })).toHaveValue("native");
    expect(fetchHistory.mock.calls.every(([url]) => String(url).includes("range=30d"))).toBe(true);
  });

  it("steps through historical periods and restores a copied window with the comparison settings", async () => {
    const now = Date.parse("2026-11-19T12:07:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now });
    const rainfall = await loadChartHistory(
      createRdpClient({ mode: "fixture", transport: createFixtureTransport(() => now) }),
      "ea-stone-rainfall",
      "period_total",
      rangeWindow("30d", now),
    );
    const fetchHistory = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) => historyResponse(url, rainfall));
    vi.stubGlobal("fetch", fetchHistory);
    window.history.replaceState(
      null,
      "",
      "/?a=ea-shardlow-level&b=ea-stone-rainfall&rain=hourly&ob=30",
    );
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const first = render(<MeasurementExplorer items={items} />);
    openPanel("Compare (2)");
    const chart = () => within(screen.getByRole("region", { name: "Comparison history" }));
    const button = (name: string) => chart().getByRole("button", { name });
    const url = () => new URL(location.href).searchParams;
    const bounds = () => [url().get("from"), url().get("to")];

    expect(button("Next period")).toBeDisabled();
    await user.click(button("24 hours"));
    expect(url().get("range")).toBe("24h");
    await user.click(button("3 days"));
    expect(url().get("range")).toBe("3d");

    await user.click(chart().getByText("Choose dates"));
    fireEvent.change(chart().getByLabelText("Start date (UTC)"), {
      target: { value: "2026-10-01" },
    });
    fireEvent.change(chart().getByLabelText(/End date/), { target: { value: "2026-11-16" } });
    const callsBefore = fetchHistory.mock.calls.length;
    await user.click(button("Show dates"));
    expect(chart().getByRole("alert")).toHaveTextContent("up to 30 days");
    expect(fetchHistory).toHaveBeenCalledTimes(callsBefore);

    fireEvent.change(chart().getByLabelText("Start date (UTC)"), {
      target: { value: "2026-11-15" },
    });
    await user.click(button("Show dates"));
    const selected = ["2026-11-15T00:00:00.000Z", "2026-11-17T00:00:00.000Z"];
    expect(bounds()).toEqual(selected);
    await user.click(button("Previous period"));
    expect(bounds()).toEqual(["2026-11-13T00:00:00.000Z", selected[0]]);
    await user.click(button("Next period"));
    expect(bounds()).toEqual(selected);
    expect(await chart().findByRole("combobox", { name: "Rainfall view" })).toHaveValue("hourly");
    expect(chart().getByRole("group", { name: /^Shared timeline/ })).toHaveAccessibleName(
      /Stone rainfall \(\+30 min\)/,
    );
    const full = screen.getByRole<HTMLAnchorElement>("link", {
      name: "Compare selected measurements",
    });
    expect(new URL(full.href).searchParams.get("from")).toBe(selected[0]);
    expect(new URL(full.href).searchParams.get("ob")).toBe("30");

    await user.click(button("Return to latest"));
    expect(bounds()).toEqual([null, null]);
    expect(button("3 days")).toHaveAttribute("aria-pressed", "true");
    async function traverse(step: "back" | "forward") {
      await act(async () => {
        const popped = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        history[step]();
        await popped;
      });
    }
    await traverse("back");
    expect(bounds()).toEqual(selected);
    await traverse("forward");
    expect(bounds()).toEqual([null, null]);
    await traverse("back");

    openPanel("Layers");
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    const shared = new URL(copy.mock.calls.at(-1)![0]);
    expect(Object.fromEntries(shared.searchParams)).toMatchObject({
      a: "ea-shardlow-level",
      b: "ea-stone-rainfall",
      from: selected[0],
      to: selected[1],
      rain: "hourly",
      ob: "30",
    });
    first.unmount();
    window.history.replaceState(null, "", shared);
    render(<MeasurementExplorer items={items} />);
    openPanel("Compare (2)");
    expect(await chart().findByRole("combobox", { name: "Rainfall view" })).toHaveValue("hourly");
    const [requestUrl] = fetchHistory.mock.calls.at(-1)!;
    expect(new URL(String(requestUrl), location.origin).searchParams.get("to")).toBe(selected[1]);
  });

  it("explains an unsupported linked period without loading chart history", async () => {
    window.history.replaceState(
      null,
      "",
      "/?a=ea-shardlow-level&b=ea-stone-rainfall&from=2026-11-01",
    );
    render(<MeasurementExplorer items={items} />);
    openPanel("Compare (2)");
    const chart = within(screen.getByRole("region", { name: "Comparison history" }));
    expect(chart.getByRole("alert")).toHaveTextContent("up to 30 days");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/comparison?"))).toBe(
      false,
    );
    await userEvent.click(chart.getByRole("button", { name: "Return to latest" }));
    expect(new URLSearchParams(location.search).has("from")).toBe(false);
    expect(chart.queryByRole("alert")).toBeNull();
  });

  it("restores a station and map controls when traversing Explorer history", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} />);
    const map = () => within(screen.getByRole("region", { name: "River map" }));
    await user.click(await map().findByRole("button", { name: /^Shardlow ·/ }));
    const station = new URLSearchParams(location.search).get("station");
    expect(new URLSearchParams(location.search).get("zoom")).toBe("8.500");
    const details = () =>
      document.getElementById(
        map()
          .getByRole("button", { name: /^Shardlow ·/ })
          .getAttribute("aria-controls")!,
      )!;
    expect(within(details()).getByRole("heading", { name: "Shardlow" })).toBeInTheDocument();

    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.back();
      await popped;
    });
    await map().findByRole("button", { name: /^Shardlow ·/ });
    expect(within(details()).queryByRole("heading", { name: "Shardlow" })).not.toBeInTheDocument();
    expect(new URLSearchParams(location.search).has("station")).toBe(false);

    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.forward();
      await popped;
    });
    await map().findByRole("button", { name: /^Shardlow ·/ });
    expect(within(details()).getByRole("heading", { name: "Shardlow" })).toBeInTheDocument();
    expect(new URLSearchParams(location.search).get("station")).toBe(station);
    expect(mapMock.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [-1.3, 52.8], zoom: 8.5 }),
    );
  });

  describe("upstream rainfall", () => {
    let end = "";
    beforeEach(() => {
      end = "2026-11-19T12:00:00.0000000Z";
    });
    const hours = [6, 12, 24, 48, 72, 168];
    /** One depth per gauge for every period. Null leaves a gap; undefined has only excluded readings. */
    type Totals = (number | null | undefined)[];
    function rainfall(ids: string[], totals: Totals, summary = true) {
      const silent = totals.filter((total) => total === undefined).length;
      const complete = totals.filter((total) => total != null).sort((a, b) => a - b);
      const middle = Math.floor(complete.length / 2);
      const highest = complete.at(-1) ?? null;
      return {
        status: "available",
        end,
        uncertain: 1,
        unlocated: 2,
        unavailable: [],
        inventory: {
          complete: false,
          uncertain: 1,
          sites: [{ name: "Unmonitored site", provider: "environment-agency" }],
          sources: [],
        },
        area: null,
        gauges: ids.map((measurementId, index) => ({
          measurementId,
          freshness: totals[index] === null ? "stale" : "fresh",
          latestLabel: "2026-11-19T11:00:00.0000000Z",
          windows: hours.map((h) => ({
            hours: h,
            expected: h * 4,
            eligible: totals[index] === undefined ? 0 : totals[index] === null ? h * 4 - 1 : h * 4,
            absent: totals[index] === null ? 1 : 0,
            ineligible: totals[index] === undefined ? h * 4 : 0,
            totalMm: totals[index] ?? null,
            convention: "unverified",
          })),
        })),
        gaugeSummary: summary
          ? {
              eligibleGauges: ids.length,
              unavailableGauges: 0,
              windows: hours.map((h) => ({
                hours: h,
                from: new Date(Date.parse(end) - h * 3_600_000).toISOString(),
                to: end,
                reportingGauges: complete.length,
                partialGauges: ids.length - complete.length - silent,
                silentGauges: silent,
                completeness: 0.999,
                fractionWithin10Km: 0.31,
                medianMm:
                  complete.length < 2
                    ? null
                    : complete.length % 2
                      ? complete[middle]
                      : (complete[middle - 1] + complete[middle]) / 2,
                minMm: complete[0] ?? null,
                maxMm: highest,
                wettestMeasurementIds:
                  complete.length > 1 && highest
                    ? ids.filter((_, index) => totals[index] === highest)
                    : [],
              })),
            }
          : undefined,
      };
    }

    async function trace(
      totals: Totals,
      summary = true,
      now = "2026-11-19T12:00:00Z",
      area?: object,
    ) {
      const servedAt = Date.parse(now);
      // This device's clock is two hours slow, which must not matter.
      vi.useFakeTimers({ toFake: ["Date"], now: servedAt - 2 * 3_600_000 });
      addPublishedPositions();
      const stone = items.find((item) => item.measurement.parameter === "rainfall")!.measurement;
      const rain = totals.map((_, index) => ({
        ...stone,
        measurementId: index ? `ea-rain-${index}` : stone.measurementId,
        stationId: index ? `ea-rain-${index}` : stone.stationId,
        name: index ? `Rain ${index}` : stone.name,
      }));
      const response = await catchmentResults(rain.map((m) => [m])).json();
      response.data.rainfall = rainfall(
        rain.map((m) => m.measurementId),
        totals,
        summary,
      );
      if (area) {
        response.data.rainfall.area = area;
        response.data.networkCoverage.completeness = "complete";
      }
      const fetchView = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(catchmentTrace())
        .mockResolvedValueOnce(Response.json(response))
        .mockResolvedValue(new Response(null, { status: 503 }));
      vi.stubGlobal("fetch", fetchView);
      render(
        <ServerClock servedAt={servedAt}>
          <MeasurementExplorer items={items} />
        </ServerClock>,
      );
      fireEvent.click(await screen.findByRole("button", { name: /^Kegworth / }));
      expect(fetchView).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Trace upstream" }));
      const region = await screen.findByRole("region", { name: "Upstream rainfall" });
      return { fetchView, region, panel: within(region) };
    }
    const figure = (region: HTMLElement, label: string) =>
      [...region.querySelectorAll("dt")].find((dt) => dt.textContent === label)?.nextSibling
        ?.textContent;

    it.each([
      ["summer time", "2026-07-01T23:00:00.0000000Z", "1 Jul, 00:00 to 2 Jul, 00:00"],
      ["the clocks going back", "2026-10-25T12:00:00.0000000Z", "24 Oct, 13:00 to 25 Oct, 12:00"],
    ])("shows the window in UK time across %s", async (_, to, text) => {
      end = to;
      const { panel } = await trace([1, 2]);
      expect(panel.getByText(text)).toBeVisible();
    });

    it("puts the window and gauge figures first, with each gauge and the level history below", async () => {
      const { fetchView, region, panel } = await trace([0, 4.2, 7.8, 2, null]);
      expect(panel.getByText("18 Nov, 12:00 to 19 Nov, 12:00")).toBeVisible();
      expect(figure(region, "Gauges reported")).toBe("4 of 5");
      expect(figure(region, "Gauge median")).toBe("3.1 mm");
      expect(figure(region, "Range")).toBe("0 to 7.8 mm");
      expect(figure(region, "Wettest gauge")).toBe("Rain 2");
      expect(panel.getByText(/1 partial\. 99% of expected readings usable/)).toBeVisible();
      const rows = within(panel.getByRole("table")).getAllByRole("row").slice(1);
      expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual([
        "7.8 mm",
        "4.2 mm",
        "2 mm",
        "0 mm",
        "Partial",
      ]);
      expect(rows[4]).toHaveTextContent("95/96 · 1 missing");
      // RDP calls it stale at an hour old. The label doesn't, and still gives its time.
      expect(rows[4]).toHaveTextContent("Last 19 Nov, 11:00");
      expect(rows[4]).not.toHaveTextContent("Stale");
      expect(panel.getByText(/Insufficient coverage/)).toBeVisible();
      fireEvent.click(panel.getByText(/Discoverable gauges/));
      expect(panel.getByText(/Unmonitored site/)).toBeVisible();
      expect(await panel.findByText("Level history unavailable")).toBeVisible();
      expect(fetchView.mock.calls[2][0]).toContain("/history?from=2026-11-12");

      await userEvent.selectOptions(
        panel.getByRole("combobox", { name: "Rainfall period" }),
        "7 days",
      );
      expect(panel.getByText("12 Nov, 12:00 to 19 Nov, 12:00")).toBeVisible();
      expect(fetchView).toHaveBeenCalledTimes(3);
    });

    it("labels a gauge stale from 90 minutes", async () => {
      const { panel } = await trace([null], true, "2026-11-19T12:30:00Z");
      expect(panel.getByText("Stale · last 19 Nov, 11:00")).toBeVisible();
    });

    it("says why one late gauge leaves the area estimate unavailable", async () => {
      const { panel } = await trace([4.2, 2, null], true, undefined, {
        weights: [{ key: "ea-rain-2", weight: 0.3 }],
        windows: hours.map((h) => ({ hours: h, status: "stale_or_missing", estimateMm: null })),
      });
      expect(
        panel.getByText("Unavailable · Needs a reading from every gauge in the last 30 minutes"),
      ).toBeVisible();
      // An hour old: not stale, but the reason above points to its time.
      const late = within(panel.getByRole("table")).getAllByRole("row")[3];
      expect(late).toHaveTextContent("Last 19 Nov, 11:00");
      expect(late).toHaveTextContent("Modelled area share 30.0%");
    });

    it("keeps the platform's verdict when the newest interval failed its checks", async () => {
      items = items.map((item) =>
        item.latest && item.latest !== "loading" && item.latest.kind === "period_total"
          ? { ...item, latest: { ...item.latest, eligible: false, totalMm: null } }
          : item,
      );
      const { panel } = await trace([null]);
      expect(panel.getByText("Stale · last 19 Nov, 11:00")).toBeVisible();
    });

    it("gives one gauge's total without a median", async () => {
      const { region } = await trace([4.2, null]);
      expect(figure(region, "Gauges reported")).toBe("1 of 2");
      expect(figure(region, "Gauge total")).toBe("4.2 mm");
      expect(figure(region, "Gauge median")).toBeUndefined();
      expect(figure(region, "Wettest gauge")).toBeUndefined();
    });

    it("shows counts and no figures when no gauge has a complete total", async () => {
      const none = await trace([null]);
      expect(figure(none.region, "Gauges reported")).toBe("0 of 1");
      expect(figure(none.region, "Range")).toBeUndefined();
      expect(none.region).not.toHaveTextContent(/\b0 mm/);
    });

    it("does not describe a silent gauge as stopped", async () => {
      const { region, panel } = await trace([4.2, 1, undefined]);
      expect(figure(region, "Gauges reported")).toBe("2 of 3");
      expect(panel.getByText(/^1 with no usable readings\./)).toBeVisible();
      const row = within(panel.getByRole("table")).getAllByRole("row")[3];
      expect(row).toHaveTextContent("No usable readings");
      expect(row).toHaveTextContent("0/96 · 96 excluded");
      expect(row).not.toHaveTextContent(/Stale|No recent/);
    });

    it("names no wettest gauge when every gauge is dry", async () => {
      const { region } = await trace([0, 0]);
      expect(figure(region, "Range")).toBe("0 mm");
      expect(figure(region, "Wettest gauge")).toBeUndefined();
    });

    it("keeps individual gauges with a read service that has no summary", async () => {
      const { region, panel } = await trace([4.2, 1], false);
      expect(panel.getByText("18 Nov, 12:00 to 19 Nov, 12:00")).toBeVisible();
      expect(region.querySelector("dl")).toBeNull();
      expect(panel.getByRole("cell", { name: "4.2 mm" })).toBeVisible();
    });

    it("returns to the rainfall from the traced station without another trace", async () => {
      const { fetchView } = await trace([4.2, 1]);
      await waitFor(() => expect(fetchView).toHaveBeenCalledTimes(3));
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Catchment" }));
      const open = screen.getByRole("button", { name: "Upstream rainfall" });
      open.focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("region", { name: "Upstream rainfall" })).toBeVisible();
      expect(screen.getByRole("region", { name: "Catchment" })).toHaveFocus();
      expect(fetchView.mock.calls.filter(([url]) => String(url).includes("/river/"))).toHaveLength(
        2,
      );

      fireEvent.click(screen.getByRole("button", { name: /^Shardlow / }));
      expect(screen.queryByRole("button", { name: "Upstream rainfall" })).toBeNull();
      expect(fetchView.mock.calls.filter(([url]) => String(url).includes("/river/"))).toHaveLength(
        2,
      );
    });
  });

  it("reopens the trace panel on Back after clearing a station's catchment", async () => {
    addPublishedPositions();
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ data: matchedTrace("upstream") }));
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={items} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Shardlow ·/ }));
    fireEvent.click(screen.getByRole("button", { name: "Trace upstream" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear catchment" }));
    expect(screen.getByRole("region", { name: "Shardlow" })).toBeVisible();

    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.back();
      await popped;
    });
    const panel = screen.getByRole("region", { name: "Catchment" });
    expect(await within(panel).findByText(/upstream route incomplete/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Trace river" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.forward();
      await popped;
    });
    expect(screen.queryByRole("region", { name: "Catchment" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Shardlow" })).toBeVisible();
  });

  it("ignores a discovery response for an old point and qualifies empty results", async () => {
    addPublishedPositions();
    let finishFirst!: (response: Response) => void;
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults([], true));
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    const map = screen.getByRole("region", { name: "River map" });
    await armTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    mapClick(map);
    await screen.findByRole("region", { name: "Measurements" });
    expect(screen.getByText("Finding measurements")).toBeInTheDocument();
    await armTrace();
    mapClick(map, -1.2, 52.6);
    expect(traceKinds()).toContain("catchment");
    expect(await screen.findByText("No published measurements found")).toBeInTheDocument();
    expect(fetchRiver.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(fetchRiver.mock.calls[3][0]).toBe(
      "/api/river/upstream-measurements?lon=-1.20000000&lat=52.60000000&release=0123456789abcdef",
    );
    const shardlow = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!.measurement;
    await act(async () => finishFirst(catchmentResults([[shardlow]])));
    expect(screen.getByText("No published measurements found")).toBeInTheDocument();
    expect(screen.getByText(/missing or uncertain locations/)).toBeInTheDocument();
    expect(screen.getByText(/uncertain boundary locations/)).toBeInTheDocument();
    expect(screen.getByText(/Partial upstream network coverage/)).toBeInTheDocument();
    expect(within(map).getByRole("button", { name: /^Shardlow ·/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("list", { name: "Stations inside the modelled catchment" }),
    ).not.toBeInTheDocument();
  });

  it.each([200, 410])(
    "clears old catchment evidence when the trace release changes (%s)",
    async (status) => {
      const user = userEvent.setup();
      const nextRelease = { releaseId: "test-network-next", version: "f".repeat(64) };
      const fetchRiver = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(catchmentTrace())
        .mockResolvedValueOnce(catchmentResults())
        .mockResolvedValueOnce(
          status === 200
            ? Response.json({ data: { ...matchedTrace("downstream"), release: nextRelease } })
            : new Response(null, { status }),
        );
      vi.stubGlobal("fetch", fetchRiver);
      render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
      await readyTrace();
      act(() => mapMock.events.dispatchEvent(new Event("load")));
      await armTrace();
      mapClick(screen.getByRole("region", { name: "River map" }));
      await screen.findByText("No published measurements found");
      await waitFor(() => expect(traceKinds()).toContain("catchment"));

      await user.selectOptions(screen.getByRole("combobox", { name: "Direction" }), "downstream");
      expect(
        await screen.findByText(status === 200 ? /test-network-next/ : /River network updated/),
      ).toBeInTheDocument();
      await waitFor(() => expect(traceKinds()).not.toContain("catchment"));
      expect(screen.queryByRole("region", { name: "Measurements" })).not.toBeInTheDocument();
      expect(mapMock.fitBounds).not.toHaveBeenCalled();
    },
  );

  it("keeps the boundary visible when measurement discovery fails and retries the same point", async () => {
    const user = userEvent.setup();
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(catchmentResults());
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    await armTrace();
    mapClick(screen.getByRole("region", { name: "River map" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Measurement search unavailable");
    await waitFor(() => expect(traceKinds()).toContain("catchment"));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No published measurements found")).toBeInTheDocument();
    expect(fetchRiver.mock.calls[2][0]).toBe(fetchRiver.mock.calls[1][0]);
    expect(fetchRiver).toHaveBeenCalledTimes(3);
  });

  it("requires discovery to match the displayed polygon within the same release", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    const shardlow = items.find(
      ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
    )!.measurement;
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults([[shardlow]], false, { id: "different-catchment" }))
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults([[shardlow]], false, { omittedMeasurements: 1 }));
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    act(() => mapMock.events.dispatchEvent(new Event("load")));
    const map = screen.getByRole("region", { name: "River map" });
    await armTrace();
    mapClick(map);

    const panel = await screen.findByRole("region", { name: "Measurements" });
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Catchment changed");
    await waitFor(() => expect(traceKinds()).toContain("catchment"));
    expect(within(panel).queryByRole("link")).not.toBeInTheDocument();
    expect(
      within(map).queryByRole("button", { name: /inside the modelled catchment/i }),
    ).not.toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Refresh catchment" }));
    const refreshed = await screen.findByRole("region", { name: "Measurements" });
    expect(await within(refreshed).findByRole("link", { name: /Water level/ })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-level",
    );
    expect(within(refreshed).getByText("Some measurements unavailable")).toBeInTheDocument();
    expect(fetchRiver.mock.calls[2][0]).toBe(fetchRiver.mock.calls[0][0]);
  });

  it("distinguishes undisplayable measurements from an empty catchment", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(catchmentTrace())
        .mockResolvedValueOnce(catchmentResults([], false, { omittedMeasurements: 2 })),
    );
    render(<MeasurementExplorer items={[]} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    await armTrace();
    mapClick(screen.getByRole("region", { name: "River map" }));

    expect(await screen.findByText("Matching measurements unavailable")).toBeInTheDocument();
    expect(screen.queryByText("No published measurements found")).not.toBeInTheDocument();
  });

  it("refreshes the same river point after discovery reports a retired release", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    const fetchRiver = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(catchmentTrace())
      .mockResolvedValueOnce(catchmentResults());
    vi.stubGlobal("fetch", fetchRiver);
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    await armTrace();
    mapClick(screen.getByRole("region", { name: "River map" }));
    await screen.findByRole("region", { name: "Measurements" });
    expect(await screen.findByRole("alert")).toHaveTextContent("River network updated");
    await user.click(screen.getByRole("button", { name: "Refresh catchment" }));
    expect(await screen.findByText("No published measurements found")).toBeInTheDocument();
    expect(fetchRiver.mock.calls[2][0]).toBe(fetchRiver.mock.calls[0][0]);
    expect(fetchRiver).toHaveBeenCalledTimes(4);
  });

  it("ignores superseded responses and shows a failing trace without blocking discovery", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    const fetchTrace = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchTrace);
    let finishFirst!: (response: Response) => void;
    fetchTrace.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    );
    fetchTrace.mockResolvedValueOnce(new Response(null, { status: 504 }));
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    await readyTrace();
    await armTrace();
    mapClick(screen.getByRole("region", { name: "River map" }));
    expect(fetchTrace.mock.calls[0][0]).toBe(
      "/api/river/trace?lon=-1.25000000&lat=52.50000000&direction=upstream",
    );
    expect(screen.getByText("Tracing river…")).toBeInTheDocument();
    openPanel("Stations");
    expect(screen.getByRole("link", { name: "Shardlow Flow" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^Kegworth ·/ }));
    expect(fetchTrace.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await user.click(screen.getByRole("button", { name: "Trace upstream" }));
    expect(await screen.findByText("River trace timed out")).toBeInTheDocument();
    await act(async () =>
      finishFirst(
        Response.json({
          data: { matchStatus: "NoMatch", release: traceRelease, route: null, geometry: null },
        }),
      ),
    );
    expect(screen.getByText("River trace timed out")).toBeInTheDocument();
    expect(screen.queryByText("No river matched this point.")).not.toBeInTheDocument();
    fetchTrace.mockResolvedValueOnce(Response.json({ data: matchedTrace("upstream") }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/upstream route incomplete/)).toBeVisible();
    expect(fetchTrace.mock.calls[2][0]).toBe(fetchTrace.mock.calls[1][0]);
    openPanel("Stations");
    expect(screen.getByRole("link", { name: "Kegworth Water level" })).toBeInTheDocument();
  });

  it.each([
    ["Ambiguous", null, /Several matches/],
    ["NoMatch", null, /No river matched/],
    ["OutOfCoverage", null, /Outside river network coverage/],
    ["Matched", { type: "MultiLineString", coordinates: [] }, /Route map unavailable/],
    ["Matched", null, /Route map unavailable/],
  ])(
    "leaves the map without a route for %s when geometry is %j",
    async (matchStatus, geometry, label) => {
      addPublishedPositions();
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            data: {
              matchStatus,
              release: traceRelease,
              geometry,
              snappedSample: null,
              route: null,
              attribution: null,
            },
          }),
        ),
      );
      render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
      await readyTrace();
      act(() => mapMock.events.dispatchEvent(new Event("load")));
      await armTrace();
      mapClick(screen.getByRole("region", { name: "River map" }));
      expect(await screen.findByText(label)).toBeInTheDocument();
      await waitFor(() =>
        expect(currentTraceData()?.features).toEqual([
          {
            type: "Feature",
            properties: { kind: "selected" },
            geometry: { type: "Point", coordinates: [-1.25, 52.5] },
          },
        ]),
      );
    },
  );

  it("opens one workspace panel by keyboard and returns focus to its control on Escape", async () => {
    addPublishedPositions();
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} />);
    const riverMap = screen.getByRole("region", { name: "River map" });
    const tools = within(screen.getByRole("group", { name: "Map tools" }));
    const stations = tools.getByRole("button", { name: "Stations", expanded: false });
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();

    stations.focus();
    await user.keyboard("{Enter}");
    expect(stations).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(screen.getByRole("searchbox")).toHaveFocus();

    const layers = openPanel("Layers");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Map layers" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(layers).toHaveFocus();
    expect(layers).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("region", { name: "River map" })).toBe(riverMap);
    expect(mapMock.create).toHaveBeenCalledTimes(1);
  });

  it("narrows results as the visitor types and announces the count", async () => {
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    await user.type(screen.getByRole("searchbox", { name: "Search" }), "kegw");
    expect(links()).toEqual(["Kegworth Water level"]);
    // The visible count updates instantly; screen readers hear it once typing pauses.
    expect(
      screen.getByText("1 measurement found", { selector: ":not([role=status])" }),
    ).not.toHaveAttribute("aria-live");
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("status")
          .some((status) => status.textContent === "1 measurement found"),
      ).toBe(true),
    );
    expect(window.location.search).toBe("?q=kegw");
  });

  it("filters by type with the keyboard alone", async () => {
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    const group = screen.getByRole("group", { name: "Type" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((radio) => radio.closest("label")!.textContent),
    ).toEqual(["All", "Water level", "Flow", "Rainfall"]);
    screen.getByRole("searchbox").focus();
    await user.tab(); // type: All
    expect(within(group).getByRole("radio", { name: "All" })).toHaveFocus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(within(group).getByRole("radio", { name: "Flow" })).toBeChecked();
    expect(links()).toEqual(["Shardlow Flow"]);
    expect(window.location.search).toBe("?type=flow");
    // Tabbing on from the filter reaches the first result.
    await user.tab();
    expect(screen.getByRole("link", { name: "Shardlow Flow" })).toHaveFocus();
  });

  it("combines search and type", async () => {
    window.history.replaceState(null, "", "/?type=level");
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: "level" }} />);
    openPanel("Stations");
    await user.type(screen.getByRole("searchbox"), "shardlow");
    expect(links()).toEqual(["Shardlow Water level"]);
  });

  it("finds and displays a verified river once per station", async () => {
    for (const { measurement } of items) {
      if (measurement.name === "Shardlow") measurement.watercourseName = "River Trent";
    }
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    expect(screen.getByRole("heading", { name: "Stone" }).closest("li")).not.toHaveTextContent(
      "River Trent",
    );
    await user.type(screen.getByRole("searchbox"), "river trent");
    expect(screen.getAllByText("River Trent")).toHaveLength(1);
    expect(links()).toEqual(["Shardlow Water level", "Shardlow Flow"]);
  });

  it("shows an empty state with a way back when nothing matches", async () => {
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("No matching measurements")).toBeInTheDocument();
    expect(await screen.findByText("No measurements found")).toHaveAttribute("role", "status");
    const clear = screen.getByRole("link", { name: "Clear search" });
    expect(clear).toHaveAttribute("href", "/");
    await user.click(clear);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(links()).toHaveLength(7);
    expect(window.location.search).toBe("");
  });

  it("hides the type filter when only one type is published", () => {
    const levels = items.filter((item) => item.measurement.parameter === "level");
    render(<MeasurementExplorer items={levels} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    expect(screen.queryByRole("group", { name: "Type" })).toBeNull();
  });

  it("submits as a plain GET form when scripts are unavailable", () => {
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    const form = screen.getByRole("search");
    expect(form).toHaveAttribute("action", "/");
    expect(form).toHaveAttribute("method", "get");
    expect(screen.getByRole("searchbox")).toHaveAttribute("name", "q");
  });

  it("keeps unrelated query parameters and the fragment when syncing the URL", async () => {
    window.history.replaceState(null, "", "/?utm_source=x#main");
    const user = userEvent.setup();
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    await user.type(screen.getByRole("searchbox"), "colwick");
    expect(window.location.search).toBe("?utm_source=x&q=colwick");
    expect(window.location.hash).toBe("#main");
  });

  it("keeps an applied type visible and removable even with one published type", () => {
    const levels = items.filter((item) => item.measurement.parameter === "level");
    window.history.replaceState(null, "", "/?type=level");
    render(<MeasurementExplorer items={levels} initialQuery={{ q: "", type: "level" }} />);
    openPanel("Stations");
    expect(screen.getByRole("radio", { name: "Water level" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "All" })).toBeInTheDocument();
  });

  it("restores the search from the URL when the page is restored with the original payload", () => {
    window.history.replaceState(null, "", "/?q=shardlow&type=flow");
    render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
    openPanel("Stations");
    expect(screen.getByRole("searchbox")).toHaveValue("shardlow");
    expect(links()).toEqual(["Shardlow Flow"]);
  });

  describe("saved on this device", () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => localStorage.clear());

    const savedPanel = () => within(screen.getByRole("region", { name: "Saved" }));
    const params = () => Object.fromEntries(new URLSearchParams(location.search));
    async function traverse(direction: "back" | "forward") {
      await act(async () => {
        const popped = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        history[direction]();
        await popped;
      });
    }
    const requests = () =>
      vi.mocked(fetch).mock.calls.map(([url, options]) => ({
        path: String(url).split("?")[0],
        method: options?.method ?? "GET",
      }));

    const fullView =
      "/?lon=-1.250000&lat=52.700000&zoom=10.500&stations=hide&mapType=level&mapOverlay=72h" +
      "&traceLon=-1.25000000&traceLat=52.50000000&direction=upstream&hide=upstream" +
      "&rain=hourly&a=ea-shardlow-level&b=ea-stone-rainfall&ob=30&range=30d";

    it("restores viewport, layers, comparison and trace after a reload, and supports Back and Forward", async () => {
      addPublishedPositions();
      vi.mocked(fetch).mockImplementation(async (url) =>
        String(url).startsWith("/api/river/trace") ? catchmentTrace() : historyResponse(url),
      );
      window.history.replaceState(null, "", fullView);
      const user = userEvent.setup();
      const { unmount } = render(<MeasurementExplorer items={items} />);
      await screen.findByText(/River matched/);
      const saving = params();
      openPanel("Saved");
      vi.mocked(fetch).mockClear();
      await user.type(savedPanel().getByRole("textbox", { name: "View name" }), "My secret{Enter}");
      expect(savedPanel().getByText("View saved on this device")).toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
      expect(location.href).not.toContain("secret");

      unmount();
      window.history.replaceState(null, "", "/?lon=-3.000000&lat=55.000000&zoom=7.000");
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Saved");
      vi.mocked(fetch).mockClear();
      await user.click(savedPanel().getByRole("button", { name: "My secret" }));
      expect(await screen.findByText(/River matched/)).toBeVisible();
      await waitFor(() => expect(params()).toEqual(saving));
      expect(location.href).not.toContain("secret");
      expect(mapMock.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ center: [-1.25, 52.7], zoom: 10.5 }),
      );
      expect(screen.getByRole("region", { name: "Catchment" })).toHaveFocus();
      openPanel("Layers");
      expect(screen.getByRole("combobox", { name: "Rainfall accumulation" })).toHaveValue("72h");
      expect(screen.getByRole("button", { name: "River conditions" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      openPanel("Compare (2)");
      await waitFor(() =>
        expect(fetch).toHaveBeenCalledWith(
          "/api/measurements/comparison?a=ea-shardlow-level&b=ea-stone-rainfall&range=30d",
          expect.anything(),
        ),
      );
      for (const { path, method } of requests()) {
        expect(method).toBe("GET");
        expect(path).toMatch(
          /^\/api\/(river\/(trace|upstream-measurements)|discovery\/area|measurements\/(comparison|rainfall-map))$/,
        );
      }

      await traverse("back");
      await readyTrace();
      expect(params()).toEqual({ lon: "-3.000000", lat: "55.000000", zoom: "7.000" });
      openPanel("Layers");
      expect(screen.getByRole("combobox", { name: "Rainfall accumulation" })).toHaveValue("");
      await traverse("forward");
      await waitFor(() => expect(params()).toEqual(saving));
      expect(await screen.findByText(/River matched/)).toBeInTheDocument();
      openPanel("Layers");
      expect(screen.getByRole("combobox", { name: "Rainfall accumulation" })).toHaveValue("72h");
    });

    it("keeps river conditions in the URL and turns them off with rainfall", async () => {
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Layers");
      fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
      expect(params().mapOverlay).toBe("conditions");
      fireEvent.change(screen.getByRole("combobox", { name: "Rainfall accumulation" }), {
        target: { value: "24h" },
      });
      expect(params().mapOverlay).toBe("24h");
      fireEvent.change(screen.getByRole("combobox", { name: "Rainfall accumulation" }), {
        target: { value: "" },
      });
      expect(params()).not.toHaveProperty("mapOverlay");
    });

    it("saves, renames and removes a view with the keyboard", async () => {
      const user = userEvent.setup();
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      screen.getByRole("button", { name: "Saved" }).focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("region", { name: "Saved" })).toHaveFocus();
      expect(savedPanel().getByText("Saved in this browser on this device only")).toBeVisible();
      await user.tab();
      await user.keyboard("Trent{Enter}");
      await user.click(savedPanel().getByRole("button", { name: "Save view" }));
      expect(savedPanel().getByText("Enter a name.")).toBeInTheDocument();

      savedPanel().getByRole("button", { name: "Rename Trent" }).focus();
      await user.keyboard("{Enter}");
      const input = savedPanel().getByRole("textbox", { name: "New name for Trent" });
      expect(input).toHaveFocus();
      await user.keyboard("{Escape}");
      expect(screen.getByRole("region", { name: "Saved" })).toBeVisible();
      savedPanel().getByRole("button", { name: "Rename Trent" }).focus();
      await user.keyboard("{Enter} at home{Enter}");
      expect(savedPanel().getByRole("button", { name: "Trent at home" })).toBeInTheDocument();

      savedPanel().getByRole("button", { name: "Remove Trent at home" }).focus();
      await user.keyboard("{Enter}");
      expect(savedPanel().getByText("No saved views")).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(screen.getByRole("button", { name: "Saved" })).toHaveFocus();
    });

    it("adds a favourite from station details and reopens it with the current layers and comparison", async () => {
      addPublishedPositions();
      const user = userEvent.setup();
      window.history.replaceState(null, "", "/?a=ea-stone-rainfall&mapOverlay=conditions");
      const { unmount } = render(<MeasurementExplorer items={items} />);
      const map = within(screen.getByRole("region", { name: "River map" }));
      await user.click(await map.findByRole("button", { name: /^Shardlow ·/ }));
      vi.mocked(fetch).mockClear();
      await user.click(screen.getByRole("button", { name: "Add to My Rivers" }));
      expect(screen.getByRole("button", { name: "Remove from My Rivers" })).toBeInTheDocument();
      expect(screen.getByText("Saved on this device only")).toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();

      unmount();
      window.history.replaceState(null, "", "/?a=ea-stone-rainfall&mapOverlay=conditions");
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Saved");
      await user.click(savedPanel().getByRole("button", { name: "Shardlow" }));
      await waitFor(() => expect(screen.getByRole("heading", { name: "Shardlow" })).toHaveFocus());
      expect(params()).toMatchObject({ a: "ea-stone-rainfall", mapOverlay: "conditions" });
      expect(params()).not.toHaveProperty("traceLon");
      expect(mapMock.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ center: [-1.335368, 52.865431], zoom: 12 }),
      );
      await user.click(screen.getByRole("button", { name: "Remove from My Rivers" }));
      openPanel("Saved");
      expect(savedPanel().getByText("Add favourites from station details")).toBeInTheDocument();
    });

    it("reopens a provider station that has no published data", async () => {
      const station = providerStation("Local rain gauge", -1.3);
      vi.mocked(fetch).mockImplementation(async (url) =>
        String(url).startsWith("/api/discovery/area")
          ? inventoryResponse([station])
          : historyResponse(url),
      );
      deviceStore.addFavourite(
        station.name,
        favouriteQuery({ inventory: "ea:rain", inventoryPosition: [-1.3, 52.81] }),
      );
      station.key = "ea:rain";
      mapMock.bounds = [-1.5, 52.5, -1, 53];
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Saved");
      fireEvent.click(savedPanel().getByRole("button", { name: station.name }));
      expect(await screen.findByRole("heading", { name: station.name })).toBeInTheDocument();
      expect(params()).toMatchObject({ inventory: "ea:rain", zoom: "12.000" });
      expect(screen.getByRole("button", { name: "Remove from My Rivers" })).toBeInTheDocument();
    });

    it("says when saved gauges are withdrawn, keeps the rest and never removes them itself", async () => {
      addPublishedPositions();
      deviceStore.addView(
        "Old view",
        "station=ea-withdrawn&a=ea-shardlow-level&b=ea-gone&lon=-1.3&lat=52.8&zoom=11",
      );
      deviceStore.addFavourite("Old gauge", "station=ea-withdrawn");
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Saved");
      expect(savedPanel().getByText("2 gauges unavailable")).toBeInTheDocument();
      expect(savedPanel().getByText("No longer on the map")).toBeInTheDocument();
      expect(savedPanel().queryByRole("button", { name: "Old gauge" })).not.toBeInTheDocument();

      fireEvent.click(savedPanel().getByRole("button", { name: "Old view" }));
      expect(screen.getByText("1 compared measurement is unavailable")).toBeInTheDocument();
      expect(screen.getByText("Station unavailable")).toBeInTheDocument();
      expect(params()).toMatchObject({ a: "ea-shardlow-level", zoom: "11.000" });
      expect(params()).not.toHaveProperty("b");
      fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
      expect(screen.queryByText("Station unavailable")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByText(/compared measurement/)).not.toBeInTheDocument();
      expect(document.body).not.toHaveFocus();
      openPanel("Saved");
      expect(savedPanel().getByRole("button", { name: "Old view" })).toBeInTheDocument();
      expect(
        savedPanel().getByRole("button", { name: "Remove favourite Old gauge" }),
      ).toBeVisible();
    });

    it("does not call gauges withdrawn when the catalogue is unavailable", async () => {
      deviceStore.addView("Trent", "station=ea-shardlow&a=ea-shardlow-level&b=ea-stone-rainfall");
      deviceStore.addFavourite("Shardlow", "station=ea-shardlow");
      render(<MeasurementExplorer items={[]} catalogueUnavailable />);
      await readyTrace();
      openPanel("Saved");
      expect(savedPanel().queryByText(/gauges? unavailable|No longer/)).not.toBeInTheDocument();
      expect(savedPanel().getByText("Measurements unavailable")).toBeInTheDocument();
      fireEvent.click(savedPanel().getByRole("button", { name: "Trent" }));
      const opened = { station: "ea-shardlow", a: "ea-shardlow-level", b: "ea-stone-rainfall" };
      await readyTrace();
      expect(params()).toMatchObject(opened);
      expect(screen.queryByText("Station unavailable")).not.toBeInTheDocument();
      openPanel("Saved");
      fireEvent.change(savedPanel().getByRole("textbox", { name: "View name" }), {
        target: { value: "Again" },
      });
      fireEvent.click(savedPanel().getByRole("button", { name: "Save view" }));
      const { views } = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY)!);
      expect(Object.fromEntries(new URLSearchParams(views[1].query))).toMatchObject(opened);
    });

    it("does not open a saved period this device rejects, and removes hidden items on request", async () => {
      const query = "from=2999-10-01T02:00:00.000Z&to=2999-10-03T02:00:00.000Z";
      localStorage.setItem(
        SAVED_STORAGE_KEY,
        JSON.stringify({ version: 1, views: [{ name: "Later", query }, null], favourites: [] }),
      );
      render(<MeasurementExplorer items={items} />);
      await readyTrace();
      openPanel("Saved");
      expect(savedPanel().getByText("Saved period unavailable on this device")).toBeVisible();
      expect(savedPanel().queryByRole("button", { name: "Later" })).not.toBeInTheDocument();
      expect(savedPanel().getByText("1 saved item can’t be shown")).toBeVisible();
      fireEvent.click(
        savedPanel().getByRole("button", { name: "Remove items that can’t be shown" }),
      );
      expect(savedPanel().queryByText(/can’t be shown/)).not.toBeInTheDocument();
      expect(document.body).not.toHaveFocus();
      expect(savedPanel().getByText("Later")).toBeVisible();
    });

    it("recognises a provider station favourite after its gauge is published", async () => {
      addPublishedPositions();
      const station = { ...providerStation("Shardlow inventory", -1.3, true), key: "ea:4007" };
      vi.mocked(fetch).mockImplementation(async (url) =>
        String(url).startsWith("/api/discovery/area")
          ? inventoryResponse([station])
          : historyResponse(url),
      );
      deviceStore.addFavourite(
        station.name,
        favouriteQuery({ inventory: station.key, inventoryPosition: [-1.3, 52.81] }),
      );
      mapMock.bounds = [-1.5, 52.5, -1, 53];
      const stationId = items.find(
        ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
      )!.measurement.stationId;
      window.history.replaceState(null, "", `/?station=${stationId}`);
      const { unmount } = render(<MeasurementExplorer items={items} />);
      expect(
        await screen.findByRole("button", { name: "Remove from My Rivers" }),
      ).toBeInTheDocument();
      unmount();
      window.history.replaceState(null, "", "/?inventory=ea:4007");
      render(<MeasurementExplorer items={items} />);
      fireEvent.click(await screen.findByRole("button", { name: "Remove from My Rivers" }));
      expect(JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY)!).favourites).toEqual([]);
    });

    it("stays available without WebGL and offers to clear unreadable contents", async () => {
      mapMock.fail = true;
      localStorage.setItem(SAVED_STORAGE_KEY, "{");
      render(<MeasurementExplorer items={items} />);
      await screen.findByText("River map unavailable");
      openPanel("Saved");
      expect(savedPanel().getByText("Saved items couldn’t be read.")).toBeVisible();
      const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
        throw new DOMException("Denied", "SecurityError");
      });
      fireEvent.click(savedPanel().getByRole("button", { name: "Clear saved items" }));
      expect(savedPanel().getByRole("status")).toHaveTextContent("Nothing changed");
      blocked.mockRestore();
      fireEvent.click(savedPanel().getByRole("button", { name: "Clear saved items" }));
      expect(document.body).not.toHaveFocus();
      expect(savedPanel().getByText("No saved views")).toBeInTheDocument();
    });
  });

  describe("river conditions on a dense map", () => {
    // The inventory and condition debounces take most of the default one-second wait.
    const settle = { timeout: 5_000 };

    function publishedGauge(id: string, longitude: number): OverviewItem {
      const level = items.find(
        ({ measurement }) => measurement.measurementId === "ea-shardlow-level",
      )!;
      return {
        ...level,
        measurement: {
          ...level.measurement,
          name: id,
          measurementId: id,
          stationId: id,
          position: { latitude: 52.8, longitude, precisionMetres: 10 },
        },
      };
    }

    async function showConditions(gauges: OverviewItem[]) {
      mapMock.zoom = 12;
      mapMock.bounds = [-1.5, 52.5, -1, 53];
      render(<MeasurementExplorer items={gauges} />);
      await readyTrace();
      openPanel("Layers");
      fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
      return within(screen.getByRole("region", { name: "River map" }));
    }

    it("reads each gauge once when the area inventory arrives after the map settles", async () => {
      let finishArea: (response: Response) => void = () => undefined;
      const signals: (AbortSignal | null | undefined)[] = [];
      const read = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
        signals.push(init?.signal);
        return conditionsResponse(1.3);
      });
      const area = vi.fn<typeof fetch>().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            finishArea = resolve;
          }),
      );
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockImplementation((url, init) =>
            String(url).startsWith("/api/discovery/area") ? area(url, init) : read(url, init),
          ),
      );
      const map = await showConditions([publishedGauge("gauge-a", -1.3)]);
      await waitFor(() => expect(area).toHaveBeenCalledTimes(1));
      await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
      expect(read).not.toHaveBeenCalled();

      const joined = providerStation("Joined gauge", -1.3001, true);
      joined.measures[0].measurementId = "gauge-a";
      await act(async () => finishArea(inventoryResponse([joined])));
      expect(
        await map.findByRole("button", { name: /^Joined gauge.*↑ Rising/ }, settle),
      ).toBeVisible();
      expect(read).toHaveBeenCalledTimes(1);
      expect(signals[0]?.aborted).toBe(false);
    });

    it("still reads conditions when the area inventory is unavailable", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockImplementation(async (url) =>
            String(url).startsWith("/api/discovery/area")
              ? new Response(null, { status: 503 })
              : conditionsResponse(1.3),
          ),
      );
      const map = await showConditions([publishedGauge("gauge-a", -1.3)]);
      expect(await map.findByRole("button", { name: /^gauge-a.*↑ Rising/ }, settle)).toBeVisible();
    });

    // Older supported browsers have neither AbortSignal.any nor AbortSignal.timeout.
    function stallWithoutSignalHelpers(stalled: "area" | "summary") {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      vi.stubGlobal("AbortSignal", {});
      let stall = true;
      const read = vi.fn<typeof fetch>().mockImplementation((url, init) => {
        const kind = String(url).startsWith("/api/discovery/area") ? "area" : "summary";
        if (stall && kind === stalled)
          return new Promise((_, reject) =>
            init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
          );
        return Promise.resolve(kind === "area" ? inventoryResponse([]) : conditionsResponse(1.3));
      });
      vi.stubGlobal("fetch", read);
      return {
        read,
        resume: () => {
          stall = false;
        },
      };
    }

    it("reports a stalled area inventory, reads conditions and can retry", async () => {
      const { read, resume } = stallWithoutSignalHelpers("area");
      const map = await showConditions([publishedGauge("gauge-a", -1.3)]);
      expect(screen.getByText("Finding stations…")).toBeVisible();
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      expect(screen.queryByText("Station search unavailable")).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(await screen.findByText("Station search unavailable")).toBeVisible();
      expect(screen.queryByText("Finding stations…")).not.toBeInTheDocument();
      expect(await map.findByRole("button", { name: /^gauge-a.*↑ Rising/ }, settle)).toBeVisible();

      resume();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("No stations found in this area", {}, settle)).toBeVisible();
    });

    it("keeps loading when a move supersedes a stalled area read", async () => {
      const { read, resume } = stallWithoutSignalHelpers("area");
      await showConditions([publishedGauge("gauge-a", -1.3)]);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      resume();
      moveArea([-1.51, 52.5, -1, 53]);
      expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(await screen.findByText("No stations found in this area", {}, settle)).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.queryByText("Station search unavailable")).not.toBeInTheDocument();
    });

    it("reports a stalled reading as unavailable", async () => {
      const { read } = stallWithoutSignalHelpers("summary");
      const map = await showConditions([publishedGauge("gauge-a", -1.3)]);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2), settle);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(
        await map.findByRole("button", { name: /^gauge-a.*Reading unavailable/ }, settle),
      ).toBeVisible();
    });

    it("stacks readings above plain markers and the selected gauge above both", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockImplementation(async (url) =>
            String(url).startsWith("/api/discovery/area")
              ? inventoryResponse([providerStation("Plain gauge", -1.05)])
              : conditionsResponse(1.3),
          ),
      );
      const map = await showConditions([
        publishedGauge("gauge-a", -1.4),
        publishedGauge("gauge-b", -1.2),
      ]);
      const level = (element: HTMLElement) => Number(element.style.zIndex);
      const plain = await map.findByRole("button", { name: /^Plain gauge/ }, settle);
      const reading = await map.findByRole("button", { name: /^gauge-b.*Rising/ }, settle);
      expect(level(reading)).toBeGreaterThan(level(plain));

      fireEvent.click(map.getByRole("button", { name: /^gauge-a/ }));
      const other = await map.findByRole("button", { name: /^gauge-b.*Rising/ }, settle);
      const selected = map.getByRole("button", { name: /^gauge-a/, pressed: true });
      expect(level(selected)).toBeGreaterThan(level(other));

      openPanel("Layers");
      fireEvent.click(screen.getByRole("button", { name: "River conditions" }));
      expect(level(map.getByRole("button", { name: /^gauge-b/ }))).toBe(0);
    });

    it("reuses recent reads after a pan, refreshes expired ones and never starts a trace", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      noteServerTime(Date.now());
      const latest = {
        kind: "instantaneous",
        status: "available",
        value: 1.3,
        freshness: "unknown",
        observedAt: new Date().toISOString(),
      };
      const responses: Record<string, unknown> = {
        "gauge-a": { latest, summary: { status: "insufficient" } },
        "gauge-b": {
          latest: { ...latest, freshness: "fresh" },
          summary: { status: "insufficient" },
        },
        "gauge-c": {
          latest: { ...latest, status: "no_observations", value: null, observedAt: null },
          summary: { status: "latest_unavailable" },
        },
      };
      const reads: string[] = [];
      const other: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>().mockImplementation(async (url) => {
          if (String(url).startsWith("/api/discovery/area")) return inventoryResponse([]);
          if (!String(url).endsWith("/summary")) {
            other.push(String(url));
            return historyResponse(url);
          }
          const id = String(url).split("/").at(-2)!;
          reads.push(id);
          return Response.json(responses[id]);
        }),
      );
      const map = await showConditions([
        publishedGauge("gauge-a", -1.4),
        publishedGauge("gauge-b", -1.2),
        publishedGauge("gauge-c", -1.02),
      ]);
      const labelled = async () => {
        expect(
          await map.findByRole("button", { name: /^gauge-a.*Freshness unknown/ }, settle),
        ).toBeVisible();
        expect(
          await map.findByRole("button", { name: /^gauge-b.*Trend unavailable/ }, settle),
        ).toBeVisible();
        expect(
          await map.findByRole("button", { name: /^gauge-c.*No latest reading/ }, settle),
        ).toBeVisible();
      };
      await labelled();
      expect(reads).toHaveLength(3);

      moveArea([-1.51, 52.5, -1, 53]);
      expect(map.queryByRole("button", { name: /^gauge-a.*Freshness/ })).not.toBeInTheDocument();
      await labelled();
      expect(reads).toHaveLength(3);

      vi.setSystemTime(Date.now() + 61_000);
      moveArea([-1.52, 52.5, -1, 53]);
      await waitFor(() => expect(reads).toHaveLength(6), settle);
      await labelled();
      expect(other).toEqual([]);
    });
  });

  describe("slow river traces", () => {
    async function startTrace(fetchTrace: typeof fetch) {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      vi.stubGlobal("fetch", fetchTrace);
      render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
      await armTrace();
      mapClick(screen.getByRole("region", { name: "River map" }));
      expect(screen.getByText("Tracing river…")).toBeVisible();
    }
    const slowMessage = /^Still tracing/;

    it("explains a long wait and then shows the trace", async () => {
      let finish!: (response: Response) => void;
      const fetchTrace = vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
        .mockResolvedValue(catchmentResults());
      await startTrace(fetchTrace);
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(screen.getByText(slowMessage)).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      expect(fetchTrace).toHaveBeenCalledTimes(1);
      await act(async () => finish(catchmentTrace()));
      expect(await screen.findByText(/upstream route incomplete/)).toBeVisible();
      expect(screen.queryByText(slowMessage)).not.toBeInTheDocument();
    });

    it("offers Retry after a request that never answers and does not repeat it", async () => {
      const fetchTrace = vi
        .fn<typeof fetch>()
        .mockImplementation(
          (_, init) =>
            new Promise((_, reject) =>
              init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
            ),
        );
      await startTrace(fetchTrace);
      await act(() => vi.advanceTimersByTimeAsync(35_000));
      expect(await screen.findByText("River trace unavailable")).toBeVisible();
      expect(fetchTrace).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(fetchTrace).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Tracing river…")).toBeVisible();
    });

    it("restarts the wait message when a new trace replaces a slow one", async () => {
      addPublishedPositions();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      const fetchTrace = vi.fn<typeof fetch>().mockReturnValue(new Promise(() => undefined));
      vi.stubGlobal("fetch", fetchTrace);
      render(<MeasurementExplorer items={items} initialQuery={{ q: "", type: null }} />);
      fireEvent.click(await screen.findByRole("button", { name: /^Kegworth ·/ }));
      const trace = screen.getByRole("button", { name: "Trace upstream" });
      fireEvent.click(trace);
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(screen.getByText(slowMessage)).toBeVisible();
      fireEvent.click(trace);
      expect(fetchTrace).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Tracing river…")).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(screen.getByText(slowMessage)).toBeVisible();
    });

    it("cancels during a long wait", async () => {
      const fetchTrace = vi.fn<typeof fetch>().mockReturnValue(new Promise(() => undefined));
      await startTrace(fetchTrace);
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      fireEvent.click(screen.getByRole("button", { name: "Cancel trace" }));
      expect(fetchTrace.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(screen.queryByText(slowMessage)).not.toBeInTheDocument();
    });
  });

  it("stops waiting for a shared provider station whose lookup stalls", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const link =
      "/?inventory=environment-agency:E1&inventoryLon=-1.2&inventoryLat=52.8&lon=-1.2&lat=52.8";
    window.history.replaceState(null, "", link);
    mapMock.bounds = [-1.5, 52.5, -1, 53];
    const read = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(inventoryResponse([]))
      .mockImplementation(
        (_, init) =>
          new Promise((_, reject) =>
            init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
          ),
      );
    vi.stubGlobal("fetch", read);
    render(<MeasurementExplorer items={items} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    expect(screen.getByText("Finding selected station…")).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(await screen.findByText("Station unavailable")).toBeVisible();
  });
});
