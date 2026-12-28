import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MeasurementList } from "@/components/measurement-list";
import { StationCard } from "@/components/my-rivers/gauge-row";
import type { Gauge } from "@/lib/my-rivers";
import { comparisonAxes } from "@/lib/compare";
import { groupByStation } from "@/lib/discovery";
import { createRdpClient, type RdpClient } from "@/lib/rdp/client";
import { createFixtureTransport } from "@/lib/rdp/fixture";
import { PUBLIC_SOURCES, toPublicMeasurement } from "@/lib/rdp/public";
import type { RdpTransport } from "@/lib/rdp/transport";

let client: RdpClient;
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/community", () => ({
  MeasurementAction: ({ action }: { action: string }) => <span>{action} action</span>,
}));
vi.mock("@/lib/rdp/server", () => ({ getRdpClient: () => client }));
const { default: MeasurementPage } = await import("@/app/measurements/[id]/page");
const { loadObservationSummary } = await import("@/lib/history/load-observation-summary");
const { loadMeasurementLatest } = await import("@/lib/measurement-detail");
const { loadOverview } = await import("@/lib/overview");

const NRW = PUBLIC_SOURCES["natural-resources-wales"];
const fixture = createFixtureTransport();
const connect = (transport: RdpTransport = fixture) => {
  client = createRdpClient({ mode: "fixture", transport, log: () => undefined });
};
const measurement = async (id: string) => {
  const { measurements } = await client.listMeasurements();
  return toPublicMeasurement(measurements.find(({ measurementId }) => measurementId === id)!);
};
const renderPage = async (id: string, range?: string) =>
  render(
    await MeasurementPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(range ? { range } : {}),
    } as PageProps<"/measurements/[id]">),
  );

describe("Natural Resources Wales levels", () => {
  beforeEach(() => connect());

  it("credits NRW in its own words and links its public station record", async () => {
    expect(NRW.attribution).toContain(
      "Contains Natural Resources Wales information © Natural Resources Wales and Database Right. All rights Reserved.",
    );
    await renderPage("nrw-glan-teifi-level");
    expect(screen.getByText(NRW.attribution)).toBeVisible();
    expect(screen.queryByText(/Environment Agency/)).not.toBeInTheDocument();
    expect(screen.getByText("Natural Resources Wales", { selector: "a" })).toHaveAttribute(
      "href",
      "https://rivers-and-seas.naturalresources.wales/station/4210",
    );
    expect(screen.getByText("m · Datum not known")).toBeVisible();
    const latest = screen.getByRole("region", { name: "Latest reading" });
    expect(latest).toHaveTextContent("Recent");
    expect(latest).not.toHaveTextContent("Quality");
  });

  it("links only NRW's public station pages", async () => {
    const [base] = (await client.listMeasurements()).measurements.filter(
      ({ measurementId }) => measurementId === "nrw-corwen-level",
    );
    for (const evidence of [
      "https://api.naturalresources.wales/rivers-and-seas/v1/api/StationData",
      "https://environment.data.gov.uk/flood-monitoring/id/stations/4163",
    ])
      expect(
        toPublicMeasurement({ ...base, location: { ...base.location!, evidence } })
          .locationEvidence,
      ).toBeUndefined();
  });

  it("states the age of a paused gauge's reading and shows no recent change", async () => {
    await renderPage("nrw-corwen-level");
    const latest = screen.getByRole("region", { name: "Last known reading" });
    expect(latest).toHaveTextContent(/Stale · 30 d \d+ h old/);
    const reading = await loadMeasurementLatest("nrw-corwen-level");
    expect(
      await loadObservationSummary(await measurement("nrw-corwen-level"), reading.latest),
    ).toEqual({ status: "not_recent", observedAt: expect.any(String) });
  });

  it("shows the age in station lists, only for old readings", async () => {
    const overview = await loadOverview();
    if (overview.status !== "ok") throw new Error("unavailable");
    render(
      <MeasurementList
        groups={groupByStation(overview.items)}
        latestById={
          new Map(overview.items.map((item) => [item.measurement.measurementId, item.latest]))
        }
      />,
    );
    const row = (name: RegExp) => screen.getByRole("link", { name }).closest("li")!;
    expect(row(/Corwen/)).toHaveTextContent("Stale · 30 days old");
    expect(row(/Glan Teifi/)).not.toHaveTextContent(/old|Stale/);
  });

  it("offers Follow for both providers", async () => {
    await renderPage("nrw-glan-teifi-level");
    expect(screen.getByText("follow action")).toBeVisible();
    cleanup();
    await renderPage("ea-colwick-level");
    expect(screen.getByText("follow action")).toBeVisible();
  });

  it("states the age of an old reading in My Rivers", async () => {
    const now = Date.parse("2026-12-28T12:00:00Z");
    const gauge: Gauge = {
      measurement: await measurement("nrw-corwen-level"),
      reading: {
        kind: "instantaneous",
        measurementId: "nrw-corwen-level",
        status: "available",
        freshness: "stale",
        quality: null,
        hourly: null,
        readAt: "2026-12-28T12:00:00Z",
        observedAt: "2026-11-27T16:45:00Z",
        value: 0.578,
        changes: null,
      },
    };
    render(<StationCard gauges={[gauge]} now={now} showRiver={false} />);
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "Last reading 27 Nov, 16:45 · Stale · 30 days old",
    );
  });

  it("keeps a gauge without a verified position listed and off the map", async () => {
    connect(async (request) => {
      const body = await fixture(request);
      if (request.path !== "/v1/measurements") return body;
      const { data, meta } = body as { data: Record<string, unknown>[]; meta: unknown };
      const location = {
        status: "unknown",
        latitude: null,
        longitude: null,
        crs: null,
        precisionMetres: null,
        evidence: null,
        retrievedAt: null,
      };
      return { data: data.map((row) => ({ ...row, location })), meta };
    });
    const corwen = await measurement("nrw-corwen-level");
    expect(corwen).toMatchObject({ name: "Corwen", source: NRW });
    expect(corwen.position).toBeUndefined();
    await renderPage("nrw-corwen-level");
    expect(screen.getByText(NRW.attribution)).toBeVisible();
    expect(screen.queryByText("Station record")).not.toBeInTheDocument();
  });

  it("never puts levels with an unknown datum on one recorded-level axis", async () => {
    const pair = [await measurement("nrw-corwen-level"), await measurement("nrw-glan-teifi-level")];
    expect(comparisonAxes(pair, (item) => item)).toHaveLength(2);
  });
});
