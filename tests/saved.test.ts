import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDeviceStore,
  favouriteQuery,
  hasValidPeriod,
  MAX_SAVED,
  SAVED_STORAGE_KEY,
  type SavedSnapshot,
  viewQuery,
} from "@/lib/saved";

const store = () => createDeviceStore(() => window.localStorage);
const write = (value: unknown) =>
  localStorage.setItem(
    SAVED_STORAGE_KEY,
    typeof value === "string" ? value : JSON.stringify(value),
  );
function ready(snapshot: SavedSnapshot) {
  if (snapshot.status !== "ready") throw new Error(snapshot.status);
  return snapshot;
}

describe("device-local saved items", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("saves, renames and removes views across reloads, keeping only validated Explorer fields", () => {
    const saved = store();
    expect(
      saved.addView(
        "  Trent \n at Shardlow ",
        "?lon=-1.3&lat=52.8&zoom=11&mapOverlay=conditions&stations=hide&a=ea-a&b=ea-b&ob=30&rain=hourly&q=private&token=secret",
      ),
    ).toBe("saved");
    const [view] = ready(store().getSnapshot()).views;
    expect(view.name).toBe("Trent at Shardlow");
    expect(Object.fromEntries(new URLSearchParams(view.query))).toEqual({
      lon: "-1.300000",
      lat: "52.800000",
      zoom: "11.000",
      mapOverlay: "conditions",
      stations: "hide",
      a: "ea-a",
      b: "ea-b",
      ob: "30",
      rain: "hourly",
      range: "7d",
    });
    expect(localStorage.getItem(SAVED_STORAGE_KEY)).not.toMatch(/private|secret/);

    expect(saved.addView("TRENT at shardlow", "")).toBe("duplicate");
    expect(saved.addView(" \u202e ", "")).toBe("name");
    expect(saved.addView("Other", "")).toBe("saved");
    expect(saved.renameView("Other", "trent at Shardlow")).toBe("duplicate");
    expect(saved.renameView("Other", "other")).toBe("saved");
    expect(saved.renameView("Missing", "New")).toBe("gone");
    expect(saved.removeView("Trent at Shardlow")).toBe("saved");
    expect(ready(store().getSnapshot()).views.map(({ name }) => name)).toEqual(["other"]);
  });

  it("keeps a rolling range without dates, and the range alongside fixed dates", () => {
    const saved = store();
    saved.addView("Rolling", "?range=30d");
    saved.addView("Fixed", "?from=2026-10-01T02:00:00.000Z&to=2026-10-03T02:00:00.000Z");
    const [rolling, fixed] = ready(saved.getSnapshot()).views;
    expect(rolling.query).toBe("range=30d");
    expect(Object.fromEntries(new URLSearchParams(fixed.query))).toEqual({
      range: "7d",
      from: "2026-10-01T02:00:00.000Z",
      to: "2026-10-03T02:00:00.000Z",
    });
  });

  it("identifies a favourite by its gauge, not its position", () => {
    const saved = store();
    const gauge = (lon: number) =>
      favouriteQuery({ inventory: "ea:1", inventoryPosition: [lon, 52.8] });
    saved.addFavourite("Derwent", gauge(-1.3));
    expect(saved.addFavourite("Derwent", gauge(-1.4))).toBe("saved");
    expect(ready(saved.getSnapshot()).favourites).toHaveLength(1);
    saved.removeFavourite(gauge(-1.5));
    expect(ready(saved.getSnapshot()).favourites).toHaveLength(0);
    expect(favouriteQuery({ inventory: "ea:1" })).toBe("");
  });

  const stored = () => JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY)!);
  // Each of these is unusable here, or carries something this version does not know.
  const untouched = {
    views: [
      { name: "Later", query: "lon=1&lat=52&futureLayer=on&mapOverlay=future", colour: "red" },
      {
        name: "Clock behind",
        query: "range=7d&from=2999-10-01T02:00:00.000Z&to=2999-10-03T02:00:00.000Z",
      },
      null,
      { name: "No query" },
      { name: "", query: "lon=1" },
      { name: "later", query: "" },
      { name: "Long", query: "x".repeat(3_000) },
    ],
    favourites: [
      { name: "No gauge", query: "lon=1&lat=52" },
      { name: "Future gauge", query: "station=ea-1&futureId=5", note: "x" },
    ],
  };
  const edited = () => write({ version: 1, theme: "x", ...untouched });

  it("shows only usable entries and counts the rest", () => {
    edited();
    const snapshot = ready(store().getSnapshot());
    expect(snapshot.views.map(({ name }) => name)).toEqual(["Later", "Clock behind"]);
    expect(snapshot.views.map(({ query }) => hasValidPeriod(query))).toEqual([true, false]);
    expect(viewQuery(snapshot.views[0].query)).toBe(
      "lon=1.000000&lat=52.000000&zoom=12.000&range=7d",
    );
    expect(snapshot.favourites).toEqual([{ name: "Future gauge", query: "station=ea-1" }]);
    expect(snapshot.skipped).toBe(6);
  });

  it("writes every other entry back unchanged when one is added, renamed or removed", () => {
    edited();
    const saved = store();
    expect(saved.addView("New", "")).toBe("saved");
    expect(saved.addFavourite("Gauge", "station=ea-2")).toBe("saved");
    const views = [...untouched.views, { name: "New", query: "range=7d" }];
    const favourites = [...untouched.favourites, { name: "Gauge", query: "station=ea-2" }];
    expect(stored()).toEqual({ version: 1, theme: "x", views, favourites });

    expect(saved.renameView("New", "Newer")).toBe("saved");
    views[views.length - 1] = { name: "Newer", query: "range=7d" };
    expect(stored()).toEqual({ version: 1, theme: "x", views, favourites });

    // The renamed entry keeps what this version does not know too.
    expect(saved.renameView("Later", "Renamed")).toBe("saved");
    expect(stored().views[0]).toEqual({ ...untouched.views[0], name: "Renamed" });
    expect(stored().views.slice(1)).toEqual(views.slice(1));

    expect(saved.removeView("Newer")).toBe("saved");
    expect(saved.removeFavourite("station=ea-2")).toBe("saved");
    expect(stored().views.slice(1)).toEqual(untouched.views.slice(1));
    expect(stored().favourites).toEqual(untouched.favourites);
  });

  it("removes entries that cannot be shown only when asked", () => {
    edited();
    expect(store().removeSkipped()).toBe("saved");
    // "later" was hidden by the first view of that name, and goes with the other hidden entries.
    expect(stored().views).toEqual(untouched.views.slice(0, 2));
    expect(stored().favourites).toEqual(untouched.favourites.slice(1));
    expect(ready(store().getSnapshot()).skipped).toBe(0);
  });

  it("keeps and shows entries past the limit, and counts hidden entries towards it", () => {
    const views = Array.from({ length: MAX_SAVED + 5 }, (_, index) => ({
      name: `View ${index}`,
      query: "",
    }));
    write({ version: 1, views });
    const saved = store();
    expect(ready(saved.getSnapshot()).views).toHaveLength(MAX_SAVED + 5);
    expect(saved.addView("New", "")).toBe("limit");
    saved.renameView("View 0", "First");
    saved.removeView("View 1");
    expect(stored().views).toEqual([{ name: "First", query: "" }, ...views.slice(2)]);

    write({ version: 1, views: Array(MAX_SAVED).fill(null) });
    expect(saved.addView("New", "")).toBe("limit");
    saved.removeSkipped();
    expect(saved.addView("New", "")).toBe("saved");
  });

  it("does not save an unavailable period as a rolling one, or write more than it can read", () => {
    const saved = store();
    expect(saved.addView("New", untouched.views[1]!.query!)).toBe("period");
    write({ version: 1, views: [], future: "x".repeat(399_950) });
    const before = localStorage.getItem(SAVED_STORAGE_KEY);
    expect(saved.addView("New", "")).toBe("full");
    expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(before);
  });

  it("never overwrites unreadable or newer contents, and resets only unreadable ones", () => {
    const newer = JSON.stringify({ version: 2, views: {} });
    write(newer);
    expect(store().getSnapshot()).toEqual({ status: "newer" });
    expect(store().addView("New", "")).toBe("unavailable");
    store().reset();
    expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(newer);

    for (const contents of [
      "{",
      "null",
      "[]",
      '{"version":"1"}',
      '{"version":1,"views":{}}',
      `"${"x".repeat(400_001)}"`,
    ]) {
      write(contents);
      expect(store().getSnapshot()).toEqual({ status: "corrupt" });
      expect(store().addView("New", "")).toBe("unavailable");
      expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(contents);
    }
    expect(store().reset()).toBe("saved");
    expect(ready(store().getSnapshot()).views).toEqual([]);
  });

  it("reports blocked and full storage without losing what was saved", () => {
    const blocked = createDeviceStore(() => {
      throw new DOMException("Denied", "SecurityError");
    });
    expect(blocked.getSnapshot()).toEqual({ status: "unavailable" });
    expect(blocked.addView("New", "")).toBe("unavailable");

    const saved = store();
    saved.addView("Kept", "");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    expect(saved.addView("New", "")).toBe("full");
    expect(ready(saved.getSnapshot()).views.map(({ name }) => name)).toEqual(["Kept"]);
  });

  it("limits each list and reads back a full store of the longest entries", () => {
    const saved = store();
    const id = (slot: string) => slot.repeat(80);
    const query = `station=${"s".repeat(128)}&a=${id("a")}&b=${id("b")}&c=${id("c")}&d=${id("d")}`;
    for (let index = 0; index < MAX_SAVED; index++) {
      expect(saved.addView(`${index} ${"\\".repeat(56)}`, query)).toBe("saved");
      expect(saved.addFavourite("\\".repeat(160), favouriteQuery({ station: `ea-${index}` }))).toBe(
        "saved",
      );
    }
    expect(saved.addView("One more", "")).toBe("limit");
    expect(saved.addFavourite("One more", "station=ea-new")).toBe("limit");
    const snapshot = ready(store().getSnapshot());
    expect([snapshot.views.length, snapshot.favourites.length, snapshot.skipped]).toEqual([
      MAX_SAVED,
      MAX_SAVED,
      0,
    ]);
  });

  it("combines changes from several tabs and announces another tab's change", () => {
    const first = store();
    const second = store();
    first.addView("First", "");
    second.getSnapshot();
    first.addView("Second", "");
    second.addView("Third", "");
    expect(ready(first.getSnapshot()).views.map(({ name }) => name)).toEqual([
      "First",
      "Second",
      "Third",
    ]);
    const changed = vi.fn();
    const stop = first.subscribe(changed);
    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    expect(changed).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: SAVED_STORAGE_KEY }));
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
