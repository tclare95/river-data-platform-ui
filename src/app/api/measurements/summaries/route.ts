import { readGauges } from "@/lib/gauge-readings";
import { MAX_IDS, MAX_STATIONS, type GaugesResponse } from "@/lib/my-rivers";
import { isMeasurementId } from "@/lib/rdp/contract";
import { freshnessAt } from "@/lib/rdp/gauge-reading";
import { publicMeasurements, toPublicMeasurement } from "@/lib/rdp/public";
import { getRdpClient } from "@/lib/rdp/server";

export const maxDuration = 25;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const error = (code: string, status: number) =>
  Response.json({ error: { code } }, { status, headers });

const isStationId = (value: string) => /^[\w.:-]{1,128}$/.test(value);

/** Latest readings for followed measurements (`ids`) or for every measurement at favourite `stations`. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const byStation = params.has("stations");
  const keys = (params.get(byStation ? "stations" : "ids") ?? "").split(",");
  if (
    params.size !== 1 ||
    keys.length > (byStation ? MAX_STATIONS : MAX_IDS) ||
    new Set(keys).size !== keys.length ||
    !keys.every(byStation ? isStationId : isMeasurementId)
  )
    return error("INVALID_REQUEST", 400);
  try {
    const { measurements } = await getRdpClient().listMeasurements();
    const key = byStation ? "stationId" : "measurementId";
    const wanted = new Set(keys);
    const listed = publicMeasurements(measurements).filter((measure) => wanted.has(measure[key]));
    const readings = await readGauges(listed.map(({ measurementId }) => measurementId));
    const now = Date.now();
    const found = new Set(listed.map((measure) => measure[key]));
    return Response.json(
      {
        gauges: listed.map((measure) => {
          const reading = readings.get(measure.measurementId) ?? null;
          return {
            measurement: toPublicMeasurement(measure),
            reading: reading && {
              ...reading,
              freshness: freshnessAt(reading, measure.expectedIntervalSeconds, now),
            },
          };
        }),
        missing: keys.filter((item) => !found.has(item)),
        servedAt: new Date(now).toISOString(),
      } satisfies GaugesResponse,
      { headers },
    );
  } catch {
    return error("UNAVAILABLE", 503);
  }
}
