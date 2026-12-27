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

/** Validate `query` with `viewQuery` before use. The name is private and never enters a URL. */
export type SavedItem = { name: string; query: string };
export type SavedItems = { views: readonly SavedItem[]; favourites: readonly SavedItem[] };
export type SavedSnapshot =
  | { status: "loading" | "unavailable" | "corrupt" | "newer" }
  | (SavedItems & { status: "ready"; skipped: number });
export type SaveResult =
  "saved" | "unavailable" | "full" | "limit" | "duplicate" | "name" | "period" | "gone";

/** Implemented by this browser's storage. An account store could provide the same operations. */
export interface SavedStore {
  getSnapshot(): SavedSnapshot;
  subscribe(onChange: () => void): () => void;
  addView(name: string, query: string): SaveResult;
  renameView(name: string, next: string): SaveResult;
  removeView(name: string): SaveResult;
  addFavourite(name: string, query: string): SaveResult;
  removeFavourite(...queries: string[]): SaveResult;
  /** Removes entries that cannot be shown. Until then they are kept and count towards the limit. */
  removeSkipped(): SaveResult;
  /** Discards contents that cannot be read. Does nothing to readable or newer contents. */
  reset(): SaveResult;
}

export function cleanName(value: unknown, limit: number) {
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

/** A fixed period can be unusable for now, for example when this device's clock is behind it. */
export const hasValidPeriod = (search: string) =>
  readExplorerState(new URLSearchParams(search)).window !== null;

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

/** Stored data stays beside its parsed form, so a change never rewrites the other entries. */
type Entry = { raw: unknown; item?: SavedItem };
type Contents = { root: Record<string, unknown>; views: Entry[]; favourites: Entry[] };

function readEntries(
  value: readonly unknown[],
  nameLimit: number,
  readQuery: (query: string) => string | undefined,
  key: (item: SavedItem) => string,
): Entry[] {
  const seen = new Set<string>();
  return value.map((raw) => {
    const { name, query } = (raw ?? {}) as Partial<Record<keyof SavedItem, unknown>>;
    if (typeof query !== "string" || query.length > MAX_QUERY) return { raw };
    const item = { name: cleanName(name, nameLimit), query: readQuery(query) };
    if (!item.name || item.query === undefined) return { raw };
    const readable = { name: item.name, query: item.query };
    if (seen.has(key(readable))) return { raw };
    seen.add(key(readable));
    return { raw, item: readable };
  });
}

const readable = (entries: readonly Entry[]) => entries.flatMap(({ item }) => (item ? [item] : []));

function parse(raw: string | null): { snapshot: SavedSnapshot; contents?: Contents } {
  const corrupt = { snapshot: { status: "corrupt" } } as const;
  if (raw !== null && raw.length > MAX_STORED) return corrupt;
  let value: unknown;
  try {
    value = raw === null ? { version: SAVED_VERSION } : JSON.parse(raw);
  } catch {
    return corrupt;
  }
  if (typeof value !== "object" || value === null) return corrupt;
  const root = value as Record<string, unknown>;
  if (typeof root.version === "number" && root.version > SAVED_VERSION)
    return { snapshot: { status: "newer" } };
  const { views: storedViews = [], favourites: storedFavourites = [] } = root;
  if (
    root.version !== SAVED_VERSION ||
    !Array.isArray(storedViews) ||
    !Array.isArray(storedFavourites)
  )
    return corrupt;
  // A view keeps its stored query. The Explorer validates it for display and when it opens.
  const views = readEntries(storedViews, MAX_VIEW_NAME, (query) => query, viewKey);
  const favourites = readEntries(
    storedFavourites,
    MAX_GAUGE_NAME,
    (query) => favouriteQuery(readMapContext(new URLSearchParams(query))) || undefined,
    favouriteKey,
  );
  return {
    snapshot: {
      status: "ready",
      views: readable(views),
      favourites: readable(favourites),
      skipped: [...views, ...favourites].filter(({ item }) => !item).length,
    },
    contents: { root, views, favourites },
  };
}

const LOADING: SavedSnapshot = { status: "loading" };
const UNAVAILABLE: SavedSnapshot = { status: "unavailable" };
export const serverSavedSnapshot = () => LOADING;

export function createDeviceStore(storage: () => Storage): SavedStore {
  const listeners = new Set<() => void>();
  let cache: ({ raw: string | null } & ReturnType<typeof parse>) | undefined;

  function load(): ReturnType<typeof parse> {
    try {
      const raw = storage().getItem(SAVED_STORAGE_KEY);
      if (!cache || cache.raw !== raw) cache = { raw, ...parse(raw) };
      return cache;
    } catch {
      return { snapshot: UNAVAILABLE };
    }
  }
  const getSnapshot = () => load().snapshot;

  const notify = () => listeners.forEach((listener) => listener());
  const onStorage = ({ key }: StorageEvent) => {
    if (key === null || key === SAVED_STORAGE_KEY) notify();
  };

  // Each change starts from the stored contents, so it keeps what another tab has saved.
  function update(
    change: (contents: Contents) => Partial<Pick<Contents, "views" | "favourites">> | SaveResult,
  ): SaveResult {
    const { contents } = load();
    if (!contents) {
      notify();
      return "unavailable";
    }
    const next = change(contents);
    if (typeof next === "string") return next;
    const { root, views, favourites } = { ...contents, ...next };
    const raw = JSON.stringify({
      ...root,
      views: views.map((entry) => entry.raw),
      favourites: favourites.map((entry) => entry.raw),
    });
    if (raw.length > MAX_STORED) return "full";
    try {
      storage().setItem(SAVED_STORAGE_KEY, raw);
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
        const name = cleanName(value, MAX_VIEW_NAME);
        if (!name) return "name";
        if (!hasValidPeriod(search)) return "period";
        const raw = { name, query: viewQuery(search) };
        if (views.some(({ item }) => item && viewKey(item) === viewKey(raw))) return "duplicate";
        if (views.length >= MAX_SAVED) return "limit";
        return { views: [...views, { raw }] };
      }),
    renameView: (name, value) =>
      update(({ views }) => {
        const next = cleanName(value, MAX_VIEW_NAME);
        if (!next) return "name";
        if (!views.some(({ item }) => item?.name === name)) return "gone";
        if (
          views.some(
            ({ item }) => item && item.name !== name && viewKey(item) === next.toLowerCase(),
          )
        )
          return "duplicate";
        return {
          views: views.map((entry) =>
            entry.item?.name === name ? { raw: { ...(entry.raw as object), name: next } } : entry,
          ),
        };
      }),
    removeView: (name) =>
      update(({ views }) => ({ views: views.filter(({ item }) => item?.name !== name) })),
    addFavourite: (value, query) =>
      update(({ favourites }) => {
        const raw = { name: cleanName(value, MAX_GAUGE_NAME), query };
        if (!raw.name) return "name";
        if (favourites.some(({ item }) => item && sameFavourite(item.query, query))) return "saved";
        if (favourites.length >= MAX_SAVED) return "limit";
        return { favourites: [...favourites, { raw }] };
      }),
    removeFavourite: (...queries) =>
      update(({ favourites }) => ({
        favourites: favourites.filter(
          ({ item }) => !item || !queries.some((query) => sameFavourite(item.query, query)),
        ),
      })),
    removeSkipped: () =>
      update(({ views, favourites }) => ({
        views: views.filter(({ item }) => item),
        favourites: favourites.filter(({ item }) => item),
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
