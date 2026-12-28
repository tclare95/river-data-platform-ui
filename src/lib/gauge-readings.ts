import "server-only";
import { getCache, waitUntil } from "@vercel/functions";
import { RDP_LIMITS } from "@/lib/rdp/client";
import { epochMs } from "@/lib/rdp/contract";
import type { GaugeReading } from "@/lib/rdp/gauge-reading";
import { publicMeasurements } from "@/lib/rdp/public";
import { getRdpClient, RdpError } from "@/lib/rdp/server";

export const READING_TTL_MS = 5 * 60_000;
/** A slow shared cache is treated as a miss. */
const CACHE_WAIT_MS = 500;
// Change this with the shape of GaugeReading: entries outlive a deployment.
const NAMESPACE = "gauge-reading-v1";

export type SharedCache = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlSeconds: number): void;
};

/** Vercel Runtime Cache, shared by every instance in the region. It is billed per read and write. */
function runtimeCache(): SharedCache | undefined {
  if (!process.env.VERCEL) return undefined;
  const cache = getCache({ namespace: NAMESPACE });
  return {
    get: (key) => cache.get(key),
    set: (key, value, ttl) => waitUntil(cache.set(key, value, { ttl }).catch(() => undefined)),
  };
}

type Entry = { expires: number; reading: Promise<GaugeReading | null> };
type Dependencies = { shared?: () => SharedCache | undefined; now?: () => number };

/**
 * Each gauge's reading is kept once for everyone for five minutes: in this instance, which is free, then in the shared
 * cache, then from RDP in batches of 20. Nothing is keyed by visitor or by list. Failures are never kept.
 */
export function createGaugeReadings({ shared = runtimeCache, now = Date.now }: Dependencies = {}) {
  const entries = new Map<string, Entry>();
  const live = (reading: unknown): reading is GaugeReading =>
    typeof reading === "object" &&
    reading !== null &&
    now() - epochMs((reading as GaugeReading).readAt) < READING_TTL_MS;

  async function fetchBatch(ids: readonly string[]): Promise<GaugeReading[]> {
    try {
      return await getRdpClient().getSummaries(ids);
    } catch (error) {
      if (!(error instanceof RdpError) || error.code !== "MEASUREMENT_NOT_FOUND") throw error;
      // One gauge withdrawn since the catalogue was read fails the whole batch. Ask again without it, once.
      const { measurements } = await getRdpClient().listMeasurements();
      const listed = new Set(
        publicMeasurements(measurements).map(({ measurementId }) => measurementId),
      );
      const remaining = ids.filter((id) => listed.has(id));
      return remaining.length > 0 && remaining.length < ids.length
        ? getRdpClient().getSummaries(remaining)
        : [];
    }
  }

  async function loadMissing(ids: readonly string[]) {
    const found = new Map<string, GaugeReading>();
    const cache = shared();
    if (cache) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CACHE_WAIT_MS);
      });
      await Promise.all(
        ids.map(async (id) => {
          const hit = await Promise.race([late, cache.get(id).catch(() => null)]);
          if (live(hit)) found.set(id, hit);
        }),
      );
      clearTimeout(timer);
    }
    const misses = ids.filter((id) => !found.has(id));
    const batches: string[][] = [];
    for (let at = 0; at < misses.length; at += RDP_LIMITS.latestBatch)
      batches.push(misses.slice(at, at + RDP_LIMITS.latestBatch));
    await Promise.all(
      batches.map(async (batch) => {
        const readings = await fetchBatch(batch).catch(() => []);
        for (const reading of readings) {
          if (reading.status === "unavailable") continue;
          found.set(reading.measurementId, reading);
          cache?.set(reading.measurementId, reading, READING_TTL_MS / 1000);
        }
      }),
    );
    return found;
  }

  /** Published, publicly displayable IDs only. A gauge that couldn't be read is null. */
  return async function readGauges(ids: readonly string[]) {
    const wanted = ids.filter((id) => !((entries.get(id)?.expires ?? 0) > now()));
    if (wanted.length > 0) {
      const loading = loadMissing(wanted);
      for (const id of wanted) {
        const entry: Entry = {
          expires: now() + READING_TTL_MS,
          reading: loading.then((found) => found.get(id) ?? null),
        };
        entries.set(id, entry);
        void entry.reading.then((reading) => {
          // The age counts from RDP's answer, however many caches it has passed through.
          if (reading) entry.expires = epochMs(reading.readAt) + READING_TTL_MS;
          else if (entries.get(id) === entry) entries.delete(id);
        });
      }
    }
    return new Map(
      await Promise.all(
        ids.map(async (id) => [id, (await entries.get(id)?.reading) ?? null] as const),
      ),
    );
  };
}

export const readGauges = createGaugeReadings();
