import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GaugesResponse } from "@/lib/my-rivers";
import { createRdpClient, type RdpClient } from "@/lib/rdp/client";
import { RdpError } from "@/lib/rdp/errors";
import { createFixtureTransport } from "@/lib/rdp/fixture";
import type { RdpTransport } from "@/lib/rdp/transport";

let client: RdpClient;
vi.mock("@/lib/rdp/server", async () => ({
  getRdpClient: () => client,
  RdpError: (await import("@/lib/rdp/errors")).RdpError,
}));
const NOW = Date.parse("2026-11-26T12:07:00Z");
const fixture = createFixtureTransport(() => Date.now());

async function get(query: string) {
  const { GET } = await import("@/app/api/measurements/summaries/route");
  const response = await GET(
    new Request(`https://example.test/api/measurements/summaries${query}`),
  );
  return { status: response.status, headers: response.headers, body: await response.json() };
}
function use(transport: RdpTransport = fixture) {
  const request = vi.fn(transport);
  client = createRdpClient({ mode: "fixture", transport: request, log: () => undefined });
  return request;
}

// The first load can outlast a test. Later ones are quick.
beforeAll(async () => void (await import("@/app/api/measurements/summaries/route")), 60_000);

describe("gauge summaries route", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterEach(() => vi.useRealTimers());

  it("answers followed IDs with one read, leaving out what isn't published", async () => {
    const request = use();
    const { status, headers, body } = await get(
      "?ids=ea-clifton-bridge-level,ea-gone-level,ea-kegworth-level,ea-stone-rainfall",
    );
    const { gauges, missing } = body as GaugesResponse;
    expect(status).toBe(200);
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(missing).toEqual(["ea-gone-level"]);
    expect(gauges.map(({ reading }) => reading?.status)).toEqual([
      "available",
      "no_observations",
      "available",
    ]);
    const rain = gauges[2].reading;
    expect(rain).toMatchObject({ kind: "period_total", day: { totalMm: expect.any(Number) } });
    expect(rain).not.toHaveProperty("value");
    // The current hour is incomplete.
    expect(rain?.hourly?.values.at(-1)).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/errorCode|sourceId|providerMeasureId/);
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/v1/measurements",
      "/v1/measurements/latest",
    ]);
  });

  it("answers favourite stations with every measurement there", async () => {
    use();
    const { body } = await get("?stations=ea-shardlow,ea-nowhere");
    expect(
      (body as GaugesResponse).gauges.map(({ measurement }) => measurement.measurementId),
    ).toEqual(["ea-shardlow-level", "ea-shardlow-flow"]);
    expect(body.missing).toEqual(["ea-nowhere"]);
  });

  it("works out freshness again when it serves a shared reading", async () => {
    const late = createFixtureTransport(() => Date.now() - 60 * 60_000);
    const request = use(async (read) => {
      const answer = (await late(read)) as object;
      return "meta" in answer
        ? { ...answer, meta: { ...(answer.meta as object), requestAsOf: new Date().toISOString() } }
        : answer;
    });
    const freshness = async () =>
      ((await get("?ids=ea-colwick-level")).body as GaugesResponse).gauges[0].reading?.freshness;
    // Observed 10:45, so it is stale from 12:15.
    vi.setSystemTime(Date.parse("2026-11-26T12:14:00Z"));
    expect(await freshness()).toBe("fresh");
    vi.setSystemTime(Date.parse("2026-11-26T12:15:00Z"));
    expect(await freshness()).toBe("stale");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("refuses unbounded and malformed lists before reading", async () => {
    const request = use();
    const many = (count: number) => Array.from({ length: count }, (_, i) => `ea-${i}`).join();
    for (const query of [
      "",
      "?ids=",
      "?ids=a,a",
      "?ids=A",
      "?ids=a&ids=b",
      "?ids=a&stations=b",
      `?ids=${many(101)}`,
      `?stations=${many(51)}`,
    ])
      expect((await get(query)).status, query).toBe(400);
    expect(request).not.toHaveBeenCalled();
  });

  it("is unavailable without a catalogue", async () => {
    use(async () => {
      throw new RdpError("TIMEOUT");
    });
    expect((await get("?ids=ea-colwick-level")).status).toBe(503);
  });
});
