import { expect, it } from "vitest";
import robots from "@/app/robots";
import { compareHref } from "@/lib/compare";
import { historyHref } from "@/lib/history/range";

const window = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z" };

it("keeps crawlers off dated pages only", () => {
  const { disallow } = robots().rules as { disallow: string };
  // RFC 9309: a rule matches from the start of the path, and `*` is any run of characters.
  const pattern = disallow
    .split("*")
    .map((part) => part.replace(/[.?+^$()[\]{}|\\]/g, "\\$&"))
    .join(".*");
  const blocked = (url: string) => new RegExp(`^${pattern}`).test(url);
  const id = "ea-shardlow-level";
  expect(blocked(historyHref(id, { range: "7d", window }))).toBe(true);
  expect(blocked(compareHref([id, "ea-shardlow-flow"], "7d", window))).toBe(true);
  expect(blocked(`/measurements/${id}?from=${window.from}`)).toBe(true);
  for (const url of [
    "/",
    "/about",
    `/measurements/${id}`,
    historyHref(id, { range: "30d" }),
    `/measurements/${id}?range=month`,
    compareHref([id, "ea-shardlow-flow"], "7d"),
  ])
    expect(blocked(url), url).toBe(false);
});
