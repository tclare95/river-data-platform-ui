import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRdpClient, type RdpClient } from "@/lib/rdp/client";
import { RdpError } from "@/lib/rdp/errors";
import { createFixtureTransport, FIXTURE_MEASURES } from "@/lib/rdp/fixture";
import type { RdpRequest, RdpTransport } from "@/lib/rdp/transport";

let client: RdpClient;
vi.mock("@/lib/rdp/server", async () => ({
  getRdpClient: () => client,
  RdpError: (await import("@/lib/rdp/errors")).RdpError,
}));
const { createGaugeReadings, READING_TTL_MS } = await import("@/lib/gauge-readings");

const START = Date.parse("2026-11-26T12:20:00Z");
let now = START;
const LATEST = "/v1/measurements/latest";

/** The fixture registry, widened with copies of one level gauge. */
function wide(count: number): RdpTransport {
  const fixture = createFixtureTransport(() => now);
  const source = FIXTURE_MEASURES[0].wire;
  const extra = Array.from({ length: count }, (_, i) => ({
    ...source,
    measurementId: `copy-${i}`,
  }));
  return async (request) => {
    if (request.path === "/v1/measurements") {
      const body = (await fixture(request)) as { data: unknown[] };
      return { ...body, data: [...body.data, ...extra] };
    }
    const ids = (request.query.ids ?? "").split(",");
    const body = (await fixture({
      ...request,
      query: { ...request.query, ids: "ea-colwick-level" },
    })) as { data: object[] };
    return { ...body, data: ids.map((measurementId) => ({ ...body.data[0], measurementId })) };
  };
}
function use(transport: RdpTransport) {
  const request = vi.fn(transport);
  client = createRdpClient({
    mode: "fixture",
    transport: request,
    now: () => now,
    ratePerSecond: Number.POSITIVE_INFINITY,
    log: () => undefined,
  });
  return () =>
    request.mock.calls
      .map(([call]: [RdpRequest]) => call)
      .filter(({ path }) => path === LATEST)
      .map(({ query }) => query);
}
const copies = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `copy-${from + i}`);
const instance = (shared?: Parameters<typeof createGaugeReadings>[0]) =>
  createGaugeReadings({ shared: () => undefined, now: () => now, ...shared });

beforeEach(() => {
  now = START;
});

describe("shared gauge readings", () => {
  it("reads 100 gauges in five batches, then serves everyone from memory for five minutes", async () => {
    const calls = use(wide(100));
    const read = instance();
    expect([...(await read(copies(0, 100))).values()].every(Boolean)).toBe(true);
    expect(calls().map(({ ids }) => ids.split(",").length)).toEqual([20, 20, 20, 20, 20]);
    expect(calls().every(({ summary }) => summary === "true")).toBe(true);

    // Another visitor's list overlaps. Only the gauges nobody has asked for are read.
    now += READING_TTL_MS - 1;
    await read(["ea-colwick-level", ...copies(50, 100)]);
    expect(calls()).toHaveLength(6);
    expect(calls()[5].ids).toBe("ea-colwick-level");

    now += 1;
    await read(copies(0, 1));
    expect(calls()).toHaveLength(7);
  });

  it("shares one read between requests that arrive together", async () => {
    const calls = use(wide(2));
    const read = instance();
    await Promise.all([read(copies(0, 2)), read(copies(1, 2)), read(copies(0, 1))]);
    expect(calls()).toHaveLength(1);
  });

  it("shares one entry per gauge between instances without extending its age", async () => {
    const calls = use(wide(3));
    const store = new Map<string, unknown>();
    const shared = () => ({
      get: async (key: string) => store.get(key),
      set: (key: string, value: unknown) => void store.set(key, value),
    });
    await instance({ shared })(copies(0, 2));
    expect([...store.keys()]).toEqual(copies(0, 2));
    now += 4 * 60_000;
    const second = instance({ shared });
    await second(copies(0, 3));
    expect(calls().map(({ ids }) => ids)).toEqual(["copy-0,copy-1", "copy-2"]);
    now += 61_000;
    await second(copies(0, 1));
    expect(calls()).toHaveLength(3);
  });

  it("reads RDP when the shared cache fails or hangs", async () => {
    const calls = use(wide(2));
    const broken = () => ({ get: () => Promise.reject(new Error("paused")), set: () => undefined });
    expect((await instance({ shared: broken })(copies(0, 1))).get("copy-0")).toBeTruthy();
    const slow = () => ({ get: () => new Promise(() => undefined), set: () => undefined });
    expect((await instance({ shared: slow })(copies(0, 1))).get("copy-0")).toBeTruthy();
    expect(calls()).toHaveLength(2);
  });

  it("keeps the other gauges when one was withdrawn after the catalogue was read", async () => {
    const source = wide(2);
    let withdrawn = false;
    const calls = use(async (request) => {
      if (withdrawn && request.query.ids?.includes("copy-1"))
        throw new RdpError("MEASUREMENT_NOT_FOUND", 404);
      const body = (await source(request)) as { data: { measurementId: string }[] };
      return withdrawn && request.path !== LATEST
        ? { ...body, data: body.data.filter(({ measurementId }) => measurementId !== "copy-1") }
        : body;
    });
    await client.listMeasurements();
    withdrawn = true;
    const readings = await instance()(copies(0, 2));
    expect(readings.get("copy-0")).toBeTruthy();
    expect(readings.get("copy-1")).toBeNull();
    expect(calls().map(({ ids }) => ids)).toEqual(["copy-0,copy-1", "copy-0"]);
  });

  it("keeps the batches that worked, and tries a failed one again next time", async () => {
    const source = wide(25);
    let failing = true;
    const calls = use(async (request) => {
      if (failing && request.query.ids?.includes("copy-24")) throw new RdpError("TIMEOUT");
      return source(request);
    });
    const read = instance();
    const first = await read(copies(0, 25));
    expect([...first.values()].filter(Boolean)).toHaveLength(20);
    failing = false;
    expect([...(await read(copies(0, 25))).values()].filter(Boolean)).toHaveLength(25);
    expect(calls().at(-1)!.ids).toBe(copies(20, 25).join());
  });

  it("falls back to plain latest on a release that refuses summaries, and stops asking for a while", async () => {
    const source = wide(40);
    const calls = use(async (request) => {
      if (request.query.summary) throw new RdpError("INVALID_QUERY", 400);
      return source(request);
    });
    const read = instance();
    const reading = (await read(copies(0, 1))).get("copy-0");
    expect(reading).toMatchObject({ value: expect.any(Number), changes: null, hourly: null });
    await read(copies(1, 21));
    expect(calls().map(({ summary }) => summary)).toEqual(["true", undefined, undefined]);
  });
});
