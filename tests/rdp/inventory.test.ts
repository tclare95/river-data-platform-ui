import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/discovery/area/route";
import { GET as SEARCH } from "@/app/api/discovery/search/route";
import { DISCOVERY_AREA_PATH } from "@/lib/rdp/inventory";
import { createRdpClient } from "@/lib/rdp/client";
import { RdpError } from "@/lib/rdp/errors";
import type { RdpTransport } from "@/lib/rdp/transport";
import { getRdpClient } from "@/lib/rdp/server";

vi.mock("@/lib/rdp/server", async () => ({
  RdpError: (await import("@/lib/rdp/errors")).RdpError,
  getRdpClient: vi.fn(),
}));

const bbox = "-1.5,52.6,-1,53";
const url = (query: string) => new Request(`https://explorer.test/api/discovery/area?${query}`);
const time = "2026-11-26T11:00:00Z";
const station = (key: string) => ({
  key: `environment-agency:${key}`,
  providerId: "environment-agency",
  label: key,
  stationReference: `ref-${key}`,
  relationship: "within_bounding_box",
  location: {
    status: "verified",
    crs: "EPSG:4326",
    latitude: 52.8,
    longitude: -1.4,
    precisionMetres: 10,
  },
  watercourse: { status: "provider_stated", name: "Trent" },
  registeredStationId: "private-station",
  measures: [
    {
      providerMeasureId: "internal-1",
      parameter: "level",
      rdp: { status: "published", measurementId: "ea-colwick-level" },
    },
    {
      providerMeasureId: "internal-2",
      parameter: "flow",
      qualifier: "Flow",
      rdp: { status: "not_published", measurementId: "private-measurement", selected: true },
    },
  ],
});
const page = (key: string, continuation: string | null = null) => ({
  mode: "area",
  view: "consumer",
  complete: false,
  continuation,
  stations: [station(key)],
  coverage: [
    { providerId: "environment-agency", status: "stale", lastVerifiedAt: time, unpositioned: 18 },
    { providerId: "natural-resources-wales", status: "not_integrated" },
  ],
});
const client = (transport: RdpTransport) =>
  createRdpClient({ mode: "live", transport, log: () => undefined });

describe("provider inventory area", () => {
  beforeEach(() => vi.mocked(getRdpClient).mockReset());

  it("pages through the signed adapter contract and returns only public station data", async () => {
    const transport = vi
      .fn<RdpTransport>()
      .mockResolvedValueOnce(page("first", "next"))
      .mockResolvedValueOnce(page("second"));
    vi.mocked(getRdpClient).mockReturnValue(client(transport));
    const response = await GET(url(`bbox=${bbox}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { data } = await response.json();
    expect(data).toMatchObject({
      stations: [
        {
          name: "first",
          stationReference: "ref-first",
          watercourse: "Trent",
          measures: [
            { measurementId: "ea-colwick-level", status: "published" },
            { measurementId: null, status: "not_published" },
          ],
        },
        { name: "second" },
      ],
      truncated: false,
      coverage: [
        {
          status: "stale",
          lastVerifiedAt: time,
          unpositioned: 18,
          attribution: expect.stringContaining("Open Government Licence"),
        },
        { status: "not_integrated" },
      ],
    });
    expect(JSON.stringify(data)).not.toMatch(/private-|internal-|selected|continuation/);
    expect(transport.mock.calls.map(([request]) => [request.path, request.query])).toEqual([
      [DISCOVERY_AREA_PATH, { bbox, limit: "200" }],
      [DISCOVERY_AREA_PATH, { bbox, limit: "200", cursor: "next" }],
    ]);
  });

  it("keeps distinct supported identities opaque and omits actions on unsupported measures", async () => {
    const input = page("one");
    input.coverage[0].status = "fresh";
    const row = input.stations[0];
    Object.assign(row, { referenceStatus: "unique" });
    const measure = row.measures[1];
    row.measures = ["a", "b", "c"].map((id) => ({
      ...measure,
      providerMeasureId: "internal-" + id,
      support: id === "c" ? "unsupported" : "supported",
    }));
    vi.mocked(getRdpClient).mockReturnValue(client(async () => input));
    const { data } = await (await GET(url(`bbox=${bbox}`))).json();
    const [first, second, third] = data.stations[0].measures;
    expect(first.requestKey).toMatch(/^[0-9a-f]{64}$/);
    expect(second.requestKey).not.toEqual(first.requestKey);
    expect(third.requestKey).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain("internal-");
  });

  it.each([
    "bbox=-8,50,2,61",
    "bbox=-2,51,-3,52",
    "bbox=3,51,4,52",
    "bbox=-1,52,0,NaN",
    `bbox=${bbox}&bbox=${bbox}`,
    `bbox=${bbox}&cursor=custom`,
    `bbox=${bbox}&limit=500`,
  ])("rejects invalid bounds or extra inputs (%s) before accessing RDP", async (query) => {
    expect((await GET(url(query))).status).toBe(400);
    expect(getRdpClient).not.toHaveBeenCalled();
  });

  it("restarts from page one on a snapshot change and reports a capped result", async () => {
    const transport = vi
      .fn<RdpTransport>()
      .mockResolvedValueOnce(page("discard", "old"))
      .mockRejectedValueOnce(new RdpError("INVENTORY_CHANGED", 409))
      .mockResolvedValueOnce(page("first", "new"))
      .mockResolvedValueOnce(page("second", "more"))
      .mockResolvedValueOnce(page("third", "remainder"));
    const result = await client(transport).discoverArea(bbox);
    expect(result.stations.map(({ name }) => name)).toEqual(["first", "second", "third"]);
    expect(result.truncated).toBe(true);
    expect(transport.mock.calls.map(([request]) => request.query.cursor)).toEqual([
      undefined,
      "old",
      undefined,
      "new",
      "more",
    ]);
  });

  it("stops fetching pages when the browser cancels", async () => {
    const controller = new AbortController();
    const transport = vi.fn<RdpTransport>().mockImplementationOnce(async ({ signal }) => {
      controller.abort();
      expect(signal?.aborted).toBe(true);
      return page("discard", "next");
    });
    vi.mocked(getRdpClient).mockReturnValue(client(transport));
    const response = await GET(new Request(url(`bbox=${bbox}`), { signal: controller.signal }));
    expect(response.status).toBe(499);
    expect(transport).toHaveBeenCalledOnce();
  });

  it("reports a failed later page as unavailable without returning misleading emptiness", async () => {
    const transport = vi
      .fn<RdpTransport>()
      .mockResolvedValueOnce(page("discard", "next"))
      .mockRejectedValueOnce(new RdpError("STORAGE_UNAVAILABLE", 503));
    vi.mocked(getRdpClient).mockReturnValue(client(transport));
    const response = await GET(url(`bbox=${bbox}`));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "UNAVAILABLE" } });
  });

  it("rejects unverified or out-of-area locations and operator responses", async () => {
    const transport = vi
      .fn<RdpTransport>()
      .mockResolvedValueOnce({ ...page("operator"), view: "operator" })
      .mockResolvedValueOnce({
        ...page("outside"),
        stations: [
          { ...station("outside"), location: { ...station("outside").location, latitude: 54 } },
        ],
      });
    const rdp = client(transport);
    for (let i = 0; i < 2; i++) {
      await expect(rdp.discoverArea(bbox)).rejects.toMatchObject({
        code: "RESPONSE_CONTRACT_ERROR",
      });
    }
  });
});

describe("national station search", () => {
  beforeEach(() => vi.mocked(getRdpClient).mockReset());
  const request = (query: string, init?: RequestInit) =>
    SEARCH(new Request(`https://explorer.test/api/discovery/search?${query}`, init));
  const answer = (more = {}) => ({
    ...page("first"),
    mode: "search",
    matched: 60,
    counts: { unpositioned: 3 },
    stations: [{ ...station("first"), relationship: "text_match" }],
    ...more,
  });

  it("tells apart rain gauges that the provider does not name", async () => {
    const unnamed = { ...station("3066"), label: "Rainfall station", relationship: "text_match" };
    const transport = vi.fn<RdpTransport>().mockResolvedValue(answer({ stations: [unnamed] }));
    vi.mocked(getRdpClient).mockReturnValue(client(transport));
    const { data } = await (await request("q=rainfall")).json();
    expect(data.stations[0].name).toBe("Rainfall station ref-3066");
  });

  it("makes one bounded read and returns a shared, public answer", async () => {
    const transport = vi.fn<RdpTransport>().mockResolvedValue(answer());
    vi.mocked(getRdpClient).mockReturnValue(client(transport));
    const response = await request("q=trent+colwick");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=300");
    const { data } = await response.json();
    expect(data).toMatchObject({
      matched: 60,
      complete: false,
      unpositioned: 3,
      stations: [{ name: "first", watercourse: "Trent" }],
      coverage: [{ status: "stale", lastVerifiedAt: time }, { status: "not_integrated" }],
    });
    expect(JSON.stringify(data)).not.toMatch(/private-|internal-|selected/);
    expect(transport.mock.calls.map(([{ path, query }]) => [path, query])).toEqual([
      [DISCOVERY_AREA_PATH, { q: "trent colwick", limit: "50" }],
    ]);
  });

  it.each([
    "",
    "q=",
    "q=ab",
    "q=Trent",
    "q=river+trent",
    "q=trent&limit=500",
    "q=trent&q=wye",
    `q=${"a".repeat(101)}`,
    "q=a+b+c+d+e+f+g+h+i",
  ])("refuses unusable or non-canonical input (%s) before accessing RDP", async (query) => {
    expect((await request(query)).status).toBe(400);
    expect(getRdpClient).not.toHaveBeenCalled();
  });

  it.each([
    [new RdpError("INVALID_QUERY", 400), 501, "UNSUPPORTED"],
    [new RdpError("QUERY_TIMEOUT", 504), 504, "TIMEOUT"],
    [new RdpError("STORAGE_UNAVAILABLE", 503), 503, "UNAVAILABLE"],
    [answer({ mode: "area" }), 503, "UNAVAILABLE"],
    [answer({ matched: 0 }), 503, "UNAVAILABLE"],
    [answer({ stations: [station("wrong")] }), 503, "UNAVAILABLE"],
  ])("never caches a failure", async (outcome, status, code) => {
    vi.mocked(getRdpClient).mockReturnValue(
      client(async () => {
        if (outcome instanceof RdpError) throw outcome;
        return outcome;
      }),
    );
    const response = await request("q=trent");
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([status, "no-store"]);
    expect(await response.json()).toEqual({ error: { code } });
  });

  it("sheds excess searches without spending the budget other reads share", async () => {
    const transport = vi.fn<RdpTransport>(({ query }) =>
      "q" in query ? new Promise(() => undefined) : Promise.resolve(page("area")),
    );
    const rdp = client(transport);
    const searches = Array.from({ length: 12 }, (_, i) => rdp.searchInventory(`trent${i}`));
    const shed = Promise.any(
      searches.slice(6).map((search) => search.catch((error: RdpError) => error.code)),
    );
    await expect(shed).resolves.toBe("THROTTLED");
    await expect(rdp.discoverArea(bbox)).resolves.toMatchObject({ truncated: false });
    expect(transport.mock.calls.filter(([{ query }]) => "q" in query)).toHaveLength(2);
    searches.forEach((search) => search.catch(() => undefined));
  });

  it("does not cache an answer that is missing a provider that failed", async () => {
    const [ea, nrw] = page("first").coverage;
    vi.mocked(getRdpClient).mockReturnValue(
      client(async () =>
        answer({ coverage: [{ ...ea, status: "failed" }, nrw], stations: [], matched: 0 }),
      ),
    );
    expect((await request("q=trent")).headers.get("Cache-Control")).toBe("no-store");
  });
});
