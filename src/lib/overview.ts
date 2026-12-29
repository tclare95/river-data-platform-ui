import "server-only";
import { RDP_LIMITS, type RdpClient } from "@/lib/rdp/client";
import {
  publicMeasurements,
  toPublicLatest,
  toPublicMeasurement,
  type PublicLatest,
  type PublicMeasurement,
} from "@/lib/rdp/public";
import { getRdpClient } from "@/lib/rdp/server";

/** Still being read. Never shown as unavailable or as a missing reading. */
export const LOADING = "loading";

export type OverviewItem = {
  measurement: PublicMeasurement;
  /** `null` when RDP's latest read failed for this batch: shown as unavailable, never as a cached value. */
  latest: PublicLatest | null | typeof LOADING;
};

/** Every reading that was `LOADING` when the page was sent. */
export type LateReadings = (readonly [measurementId: string, latest: PublicLatest | null])[];

/** `servedAt` is this server's time, which the browser uses in place of its own clock. */
export type Overview = { servedAt: number } & (
  | {
      status: "ok";
      mode: "fixture" | "live";
      items: OverviewItem[];
      /** Never rejects. Absent when every reading is in `items`. */
      late?: Promise<LateReadings>;
    }
  | { status: "unavailable" }
);

/** Eight warm batches take about a second. A cold read service takes several, so the page is sent without them. */
export const READINGS_WAIT_MS = 1_200;

/** Published, publicly displayable measurements with RDP's latest state, in catalogue order. */
export async function loadOverview(): Promise<Overview> {
  let rdp: RdpClient;
  let catalogue;
  try {
    rdp = getRdpClient();
    catalogue = await rdp.listMeasurements();
  } catch {
    return { status: "unavailable", servedAt: Date.now() };
  }
  const measures = publicMeasurements(catalogue.measurements);
  const latest = new Map<string, PublicLatest | null>();
  // One batch at a time: together they would use up the shared request budget and start more cold instances of RDP.
  const readings = (async () => {
    for (let start = 0; start < measures.length; start += RDP_LIMITS.latestBatch) {
      const ids = measures.slice(start, start + RDP_LIMITS.latestBatch).map((m) => m.measurementId);
      // A failed batch stays unavailable. Other batches and the catalogue still render.
      const batch = await rdp.getLatest(ids).catch(() => undefined);
      for (const id of ids) latest.set(id, null);
      for (const item of batch?.items ?? []) latest.set(item.measurementId, toPublicLatest(item));
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    readings,
    new Promise((resolve) => {
      timer = setTimeout(resolve, READINGS_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  const waiting = measures.map((m) => m.measurementId).filter((id) => !latest.has(id));
  return {
    status: "ok",
    mode: rdp.mode,
    servedAt: Date.now(),
    items: measures.map((m) => ({
      measurement: toPublicMeasurement(m),
      latest: latest.has(m.measurementId) ? latest.get(m.measurementId)! : LOADING,
    })),
    ...(waiting.length > 0 && {
      late: readings.then(() => waiting.map((id) => [id, latest.get(id) ?? null] as const)),
    }),
  };
}
