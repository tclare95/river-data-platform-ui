import { describe, expect, it } from "vitest";
import { boundaries, periods, type Resolution } from "@/lib/rdp/aggregates";
import { errorFromResponse, isRetryable } from "@/lib/rdp/errors";

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 13);

describe("summary windows", () => {
  it.each<[Resolution, string, string, string]>([
    ["hour", "2026-03-29T01:30:00Z", "2026-03-22T01", "2026-03-29T01"],
    ["day", "2025-03-01T00:00:00Z", "2024-03-01T00", "2025-03-01T00"],
    // A Sunday belongs to the week that started on the previous Monday.
    ["week", "2026-10-25T23:59:00Z", "2023-10-23T00", "2026-10-19T00"],
    ["month", "2026-03-31T12:00:00Z", "2023-03-01T00", "2026-03-01T00"],
    ["month", "2024-02-29T12:00:00Z", "2021-02-01T00", "2024-02-01T00"],
  ])("ends %s periods at the last whole UTC boundary before %s", (resolution, now, from, to) => {
    const bounds = boundaries(resolution, Date.parse(now));
    expect([iso(bounds[0]), iso(bounds.at(-1)!)]).toEqual([from, to]);
    expect(bounds).toHaveLength(periods[resolution].count + 1);
    // RDP accepts at most 1,096 days and 1,100 buckets.
    expect(bounds.at(-1)! - bounds[0]).toBeLessThanOrEqual(1096 * 86_400_000);
    expect(bounds.every((bound, i) => i === 0 || bound > bounds[i - 1])).toBe(true);
  });

  it("maps RDP's dense-range refusal to a code that is never retried", () => {
    const refusal = errorFromResponse(422, { error: { code: "SUMMARY_LIMIT_EXCEEDED" } });
    expect(refusal.code).toBe("SUMMARY_LIMIT_EXCEEDED");
    expect(isRetryable(refusal)).toBe(false);
  });
});
