import { explorerSharePath, readExplorerState } from "@/lib/explorer-state";
import { mapSelectionParams, readMapContext, type MapContext } from "@/lib/map-context";

export const SAVED_STORAGE_KEY = "rdp-ui:saved";
export const SAVED_VERSION = 1;
export const MAX_SAVED = 50;
export const MAX_VIEW_NAME = 60;
const MAX_GAUGE_NAME = 160;
const MAX_QUERY = 2_000;
// Comfortably above a full store: 50 views and 50 favourites within the limits above.
const MAX_STORED = 400_000;

/** `query` holds validated Explorer parameters. The name is private and never enters a URL. */
export type SavedItem = { name: string; query: string };
export type SavedItems = { views: readonly SavedItem[]; favourites: readonly SavedItem[] };
export type SavedSnapshot =
  | { status: "loading" | "unavailable" | "corrupt" | "newer" }
  | (SavedItems & { status: "ready"; skipped: number });
export type SaveResult = "saved" | "unavailable" | "full" | "limit" | "duplicate" | "name" | "gone";

/** Implemented by this browser's storage. An account store could provide the same operations. */
export interface SavedStore {
  getSnapshot(): SavedSnapshot;
  subscribe(onChange: () => void): () => void;
  addView(name: string, query: string): SaveResult;
  renameView(name: string, next: string): SaveResult;
  removeView(name: string): SaveResult;
  addFavourite(name: string, query: string): SaveResult;
  removeFavourite(query: string): SaveResult;
  /** Discards contents that cannot be read. Does nothing to readable or newer contents. */
  reset(): SaveResult;
}

function cleanName(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  return Array.from(
    value
      .slice(0, limit * 2)
      .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, limit)
    .join("")
    .trim();
}

/** Accepts only what a shared Explorer link accepts. */
export function viewQuery(search: string) {
  const state = readExplorerState(new URLSearchParams(search));
  const params = new URL(explorerSharePath(state), "https://explorer.invalid").searchParams;
  // Links omit the default range. Saved views keep it, so a later default cannot change them.
  params.set("range", state.range);
  return params.toString();
}

/** One gauge: a catalogue station, or a provider station with its reference position. */
export function favouriteQuery({ station, inventory, inventoryPosition }: MapContext) {
  const context = station ? { station } : { inventory, inventoryPosition };
  if (!station && !(inventory && inventoryPosition)) return "";
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(mapSelectionParams(context))) {
    if (value !== undefined) params.set(name, value);
  }
  return params.toString();
}

const viewKey = ({ name }: SavedItem) => name.toLowerCase();
/** A provider can refine a position, so it is not part of a favourite's identity. */
function favouriteKey({ query }: Pick<SavedItem, "query">) {
  const { station, inventory } = readMapContext(new URLSearchParams(query));
  return station ? `station ${station}` : `inventory ${inventory}`;
}
export const sameFavourite = (a: string, b: string) =>
  favouriteKey({ query: a }) === favouriteKey({ query: b });

function readItems(
  value: unknown,
  nameLimit: number,
  readQuery: (query: string) => string,
  key: (item: SavedItem) => string,
) {
  const items = new Map<string, SavedItem>();
  const entries = Array.isArray(value) ? value : [];
  for (const entry of entries.slice(0, MAX_SAVED) as unknown[]) {
    const { name, query } = (entry ?? {}) as Partial<Record<keyof SavedItem, unknown>>;
    if (typeof query !== "string" || query.length > MAX_QUERY) continue;
    const item = { name: cleanName(name, nameLimit), query: readQuery(query) };
    if (item.name && item.query && !items.has(key(item))) items.set(key(item), item);
  }
  return {
    items: [...items.values()],
    skipped: Array.isArray(value) ? value.length - items.size : 1,
  };
}

function parse(raw: string | null): SavedSnapshot {
  if (raw === null) return { status: "ready", views: [], favourites: [], skipped: 0 };
  if (raw.length > MAX_STORED) return { status: "corrupt" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "corrupt" };
  }
  if (typeof value !== "object" || value === null) return { status: "corrupt" };
  const stored = value as Record<string, unknown>;
  if (typeof stored.version === "number" && stored.version > SAVED_VERSION)
    return { status: "newer" };
  if (stored.version !== SAVED_VERSION) return { status: "corrupt" };
  const views = readItems(stored.views, MAX_VIEW_NAME, viewQuery, viewKey);
  const favourites = readItems(
    stored.favourites,
    MAX_GAUGE_NAME,
    (query) => favouriteQuery(readMapContext(new URLSearchParams(query))),
    favouriteKey,
  );
  return {
    status: "ready",
    views: views.items,
    favourites: favourites.items,
    skipped: views.skipped + favourites.skipped,
  };
}

const LOADING: SavedSnapshot = { status: "loading" };
const UNAVAILABLE: SavedSnapshot = { status: "unavailable" };
export const serverSavedSnapshot = () => LOADING;

export function createDeviceStore(storage: () => Storage): SavedStore {
  const listeners = new Set<() => void>();
  let cache: { raw: string | null; snapshot: SavedSnapshot } | undefined;

  function getSnapshot() {
    try {
      const raw = storage().getItem(SAVED_STORAGE_KEY);
      if (!cache || cache.raw !== raw) cache = { raw, snapshot: parse(raw) };
      return cache.snapshot;
    } catch {
      return UNAVAILABLE;
    }
  }

  const notify = () => listeners.forEach((listener) => listener());
  const onStorage = ({ key }: StorageEvent) => {
    if (key === null || key === SAVED_STORAGE_KEY) notify();
  };

  // Each change starts from the stored contents, so it keeps what another tab has saved.
  function update(change: (items: SavedItems) => Partial<SavedItems> | SaveResult): SaveResult {
    const current = getSnapshot();
    if (current.status !== "ready") {
      notify();
      return "unavailable";
    }
    const { views, favourites } = current;
    const next = change({ views, favourites });
    if (typeof next === "string") return next;
    try {
      storage().setItem(
        SAVED_STORAGE_KEY,
        JSON.stringify({ version: SAVED_VERSION, views, favourites, ...next }),
      );
    } catch {
      return "full";
    }
    notify();
    return "saved";
  }

  return {
    getSnapshot,
    subscribe(onChange) {
      if (!listeners.size) window.addEventListener("storage", onStorage);
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
        if (!listeners.size) window.removeEventListener("storage", onStorage);
      };
    },
    addView: (value, search) =>
      update(({ views }) => {
        const item = { name: cleanName(value, MAX_VIEW_NAME), query: viewQuery(search) };
        if (!item.name) return "name";
        if (views.some((view) => viewKey(view) === viewKey(item))) return "duplicate";
        if (views.length >= MAX_SAVED) return "limit";
        return { views: [...views, item] };
      }),
    renameView: (name, value) =>
      update(({ views }) => {
        const next = cleanName(value, MAX_VIEW_NAME);
        if (!next) return "name";
        if (!views.some((view) => view.name === name)) return "gone";
        if (views.some((view) => view.name !== name && viewKey(view) === next.toLowerCase()))
          return "duplicate";
        return {
          views: views.map((view) => (view.name === name ? { ...view, name: next } : view)),
        };
      }),
    removeView: (name) =>
      update(({ views }) => ({ views: views.filter((view) => view.name !== name) })),
    addFavourite: (value, query) =>
      update(({ favourites }) => {
        const item = { name: cleanName(value, MAX_GAUGE_NAME), query };
        if (!item.name) return "name";
        if (favourites.some((favourite) => sameFavourite(favourite.query, query))) return "saved";
        if (favourites.length >= MAX_SAVED) return "limit";
        return { favourites: [...favourites, item] };
      }),
    removeFavourite: (query) =>
      update(({ favourites }) => ({
        favourites: favourites.filter((favourite) => !sameFavourite(favourite.query, query)),
      })),
    reset() {
      if (getSnapshot().status !== "corrupt") return "saved";
      try {
        storage().removeItem(SAVED_STORAGE_KEY);
      } catch {
        return "unavailable";
      }
      notify();
      return "saved";
    },
  };
}

export const deviceStore = createDeviceStore(() => window.localStorage);
