/** The latest time a server is known to have told us, with this device's clocks when it did. */
let anchor: { server: number; wall: number; elapsed: number } | undefined;

/**
 * The server's time now, or null until a server has given one. The device clock can be wrong, so it only measures the
 * time since then. `performance.now()` can pause while a device sleeps and `Date.now()` can be set back, so the larger
 * is used: at worst a reading looks older than it is.
 */
export function serverNow(): number | null {
  if (!anchor) return null;
  return anchor.server + Math.max(Date.now() - anchor.wall, performance.now() - anchor.elapsed);
}

/** Keeps the latest estimate, so an old page or a cached answer can't turn the clock back. Browser only. */
export function noteServerTime(server: number) {
  if (Number.isFinite(server) && server > (serverNow() ?? -Infinity)) {
    anchor = { server, wall: Date.now(), elapsed: performance.now() };
  }
}

/** Takes the time from a response, allowing for how long a cache held it. */
export function noteResponseTime({ headers }: Response) {
  const age = Number(headers.get("age")) || 0;
  noteServerTime(Date.parse(headers.get("date") ?? "") + age * 1000);
}

/** For tests, where time can start again. */
export function forgetServerTime() {
  anchor = undefined;
}
