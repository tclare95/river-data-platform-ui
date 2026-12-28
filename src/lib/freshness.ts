import { epochMs, type Freshness } from "@/lib/rdp/contract";

const MIN_STALE_AFTER_MS = 90 * 60_000;

type Reading = {
  /** RDP's verdict, which expects a reading within two intervals. */
  freshness: Freshness;
  /** When it was observed, or the end of a total's period (its label where the end isn't verified). */
  time: string | null;
  /** False for a failed read or a reading without a usable value. */
  usable: boolean;
};

/**
 * The freshness to show beside a reading. Healthy 15-minute gauges often reach us more than 30 minutes late, so a
 * reading is stale after two intervals or 90 minutes, whichever is longer. Unknown, unusable and future-dated readings
 * are never made fresh. For labels only: calculations keep RDP's verdict and their own age limits.
 *
 * `now` is the server's time, because a slow device clock would make an old reading look recent. Without it, RDP's
 * verdict stands unless even the device's clock says the reading is stale.
 */
export function shownFreshness(
  { freshness, time, usable }: Reading,
  intervalSeconds: number,
  now: number | null,
): Freshness {
  if (freshness === "unknown" || time === null) return freshness;
  const age = (now ?? Date.now()) - epochMs(time);
  if (!(age >= 0)) return freshness;
  if (age >= Math.max(2 * intervalSeconds * 1000, MIN_STALE_AFTER_MS)) return "stale";
  return usable && now !== null ? "fresh" : freshness;
}
