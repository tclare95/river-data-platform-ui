"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { InlineComparison } from "@/components/compare/inline-comparison";
import { MeasurementList } from "@/components/measurement-list";
import { AccountChange } from "@/components/community";
import { FavouriteButton, SavedPanel } from "@/components/saved-explorer";
import { StationMap, type WorkspacePanel } from "@/components/station-map";
import { EmptyState, ErrorState } from "@/components/states";
import { Button } from "@/components/button";
import { COMPARE_SLOTS, compareHref, comparisonLabel, needsMoreCompareAxes } from "@/lib/compare";
import {
  filterItems,
  groupByStation,
  MAX_QUERY_LENGTH,
  typeOptions,
  type DiscoveryQuery,
} from "@/lib/discovery";
import { parameterLabel } from "@/lib/labels";
import { DEFAULT_RANGE } from "@/lib/history/range";
import {
  explorerComparisonParams,
  explorerMapParams,
  explorerSharePath,
  readExplorerState,
  writeExplorerParams,
  type ExplorerState,
} from "@/lib/explorer-state";
import { LOCATION_ZOOM, readMapContext, type MapContext } from "@/lib/map-context";
import type { LateReadings, OverviewItem } from "@/lib/overview";
import type { PublicMeasurement } from "@/lib/rdp/public";
import { favouriteQuery, hasValidPeriod, viewQuery, type SavedItem } from "@/lib/saved";

export const ANNOUNCE_DELAY_MS = 500;

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function comparisonBlock(selected: readonly PublicMeasurement[], candidate: PublicMeasurement) {
  if (selected.some(({ measurementId }) => measurementId === candidate.measurementId)) {
    return "Added to comparison";
  }
  if (selected.length >= COMPARE_SLOTS.length) return "Four measurements selected";
  if (needsMoreCompareAxes([...selected, candidate])) return "Needs a third axis";
}

/** How long the page says that readings are loading. */
export const LATE_READINGS_MS = 15_000;

/** Late readings are kept out of `items`, so that their arrival doesn't rebuild the map's markers. */
function useLatest(items: readonly OverviewItem[], late: Promise<LateReadings> | undefined) {
  const [arrived, setArrived] = useState<{ late: typeof late; readings: LateReadings }>();
  useEffect(() => {
    if (!late) return;
    let current = true;
    const show = (readings: LateReadings) => {
      if (current) setArrived({ late, readings });
    };
    const giveUp = () => show([]);
    // Browsers don't always report that the page's connection dropped. Readings that still arrive replace this.
    const timer = setTimeout(giveUp, LATE_READINGS_MS);
    late.then((readings) => {
      clearTimeout(timer);
      show(readings);
    }, giveUp);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [late]);
  return useMemo(() => {
    const settled = arrived && arrived.late === late ? new Map(arrived.readings) : undefined;
    return new Map(
      items.map(({ measurement: { measurementId }, latest }) => [
        measurementId,
        settled && latest === "loading" ? (settled.get(measurementId) ?? null) : latest,
      ]),
    );
  }, [items, late, arrived]);
}

function openingPanel(map: MapContext): WorkspacePanel | null {
  return map.trace && !map.station && !map.inventory ? "catchment" : null;
}

function restoreSelection(state: ExplorerState, items: readonly OverviewItem[]): ExplorerState {
  const selected: PublicMeasurement[] = [];
  for (const id of state.ids) {
    const measurement = items.find(
      ({ measurement }) => measurement.measurementId === id,
    )?.measurement;
    if (measurement && !comparisonBlock(selected, measurement)) selected.push(measurement);
  }
  return {
    ...state,
    ids: selected.map(({ measurementId }) => measurementId),
    invalidSelection: state.invalidSelection || selected.length !== state.ids.length,
    query: {
      ...state.query,
      type: typeOptions(items).includes(state.query.type ?? "") ? state.query.type : null,
    },
  };
}

export function MeasurementExplorer({
  items,
  initialQuery = { q: "", type: null },
  initialState,
  catalogueUnavailable,
  late,
}: {
  items: readonly OverviewItem[];
  /** The readings that `items` marks as loading. */
  late?: Promise<LateReadings>;
  initialQuery?: DiscoveryQuery;
  initialState?: ExplorerState;
  catalogueUnavailable?: boolean;
}) {
  const latestById = useLatest(items, late);
  // The router can restore a cached server payload whose query predates native history updates. A link from another page
  // renders this one before the address changes, so only then is the server's query the right one.
  const [state, setState] = useState(() =>
    restoreSelection(
      typeof window === "undefined" || (initialState && window.location.pathname !== "/")
        ? (initialState ?? { ...readExplorerState({}), query: initialQuery })
        : readExplorerState(new URLSearchParams(window.location.search)),
      items,
    ),
  );
  const {
    query: { q, type },
    ids,
    range,
    window: historicalWindow,
    presentation,
    invalidSelection,
  } = state;
  const [panel, setPanel] = useState<WorkspacePanel | null>(() => openingPanel(state.map));
  const [mapRestore, setMapRestore] = useState({ context: state.map, revision: 0, focus: false });
  const notice = useRef<HTMLDivElement>(null);
  const [openedNotice, setOpenedNotice] = useState({ text: "", limited: false });
  const currentMap = useRef(state.map);
  const shareInput = useRef<HTMLInputElement>(null);
  const [shareResult, setShareResult] = useState({ copied: false, url: "" });
  const sharedRange = range === DEFAULT_RANGE ? undefined : range;
  const selected = useMemo(
    () =>
      ids.flatMap((id) => {
        const item = items.find(({ measurement }) => measurement.measurementId === id);
        return item ? [item.measurement] : [];
      }),
    [ids, items],
  );

  const rememberMap = useCallback((context: MapContext) => {
    currentMap.current = context;
  }, []);

  useEffect(() => {
    const restore = () => {
      if (location.pathname !== "/") return;
      const next = restoreSelection(readExplorerState(new URLSearchParams(location.search)), items);
      const mapKey = JSON.stringify(explorerMapParams(next.map));
      const previous = currentMap.current;
      if (mapKey !== JSON.stringify(explorerMapParams(previous))) {
        currentMap.current = next.map;
        setMapRestore(({ revision }) => ({
          context: next.map,
          revision: revision + 1,
          focus: false,
        }));
        const pointChanged =
          next.map.trace?.point[0] !== previous.trace?.point[0] ||
          next.map.trace?.point[1] !== previous.trace?.point[1];
        const stationChanged =
          next.map.station !== previous.station || next.map.inventory !== previous.inventory;
        if (next.map.trace && (pointChanged || (!next.map.station && !next.map.inventory))) {
          setPanel("catchment");
        } else if (stationChanged) {
          setPanel(null);
        } else if (!next.map.trace) {
          setPanel((current) => (current === "catchment" ? null : current));
        }
      }
      setState(next);
      setShareResult({ copied: false, url: "" });
      setOpenedNotice({ text: "", limited: false });
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [items]);

  useEffect(() => {
    if (!catalogueUnavailable && state.window !== null)
      writeExplorerParams(explorerComparisonParams(state));
  }, [catalogueUnavailable, state]);

  function updateComparison(
    change: Partial<Pick<ExplorerState, "ids" | "range" | "window" | "presentation">>,
  ) {
    const next = { ...state, ...change };
    setShareResult({ copied: false, url: "" });
    writeExplorerParams(explorerComparisonParams(next), true);
    setState(next);
  }

  function updateSearch(query: DiscoveryQuery) {
    writeExplorerParams(
      { q: query.q.trim() || undefined, type: query.type ?? undefined },
      query.type !== type,
    );
    setState({ ...state, query });
  }

  async function copyExplorerLink() {
    const map = readMapContext(new URLSearchParams(location.search));
    const url = new URL(explorerSharePath({ ...state, map }), location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setShareResult({ copied: true, url: "" });
    } catch {
      setShareResult({ copied: false, url });
    }
  }

  useEffect(() => {
    if (shareResult.url) shareInput.current?.select();
  }, [shareResult.url]);
  const addToComparison = (measurement: PublicMeasurement) => {
    const blocked = items.some(
      ({ measurement: item }) => item.measurementId === measurement.measurementId,
    )
      ? comparisonBlock(selected, measurement)
      : "Measurement unavailable";
    return (
      <Button
        aria-label={`${blocked ?? "Add to comparison"}: ${comparisonLabel(measurement)}`}
        aria-disabled={!!blocked}
        onClick={() => {
          if (!blocked) updateComparison({ ids: [...ids, measurement.measurementId] });
        }}
        className="relative z-10 w-fit [@media(scripting:none)]:hidden"
      >
        {blocked ?? "Add to comparison"}
      </Button>
    );
  };
  const types = useMemo(() => typeOptions(items), [items]);
  const searchId = useId();
  const listId = useId();

  const results = useMemo(() => filterItems(items, { q, type }), [items, q, type]);
  const groups = useMemo(() => groupByStation(results), [results]);
  const catalogueGroups = useMemo(() => groupByStation(items), [items]);
  const locations = useMemo(
    () =>
      new Map(
        items.flatMap(({ measurement: { stationId, position, locationEvidence, source } }) =>
          position ? [[stationId, { position, locationEvidence, source }] as const] : [],
        ),
      ),
    [items],
  );
  const stations = useMemo(
    () =>
      catalogueGroups.flatMap((group) => {
        const location = locations.get(group.stationId);
        return location ? [{ ...group, ...location }] : [];
      }),
    [catalogueGroups, locations],
  );
  const filteredStationIds = useMemo(
    () => new Set(groups.map(({ stationId }) => stationId)),
    [groups],
  );
  const filtered = q.trim() !== "" || type !== null;

  /** Apply the current URL as a new view and move focus out of the replaced workspace. */
  function openFromUrl(panel: (map: MapContext) => WorkspacePanel | null) {
    const next = restoreSelection(readExplorerState(new URLSearchParams(location.search)), items);
    currentMap.current = next.map;
    setMapRestore(({ revision }) => ({ context: next.map, revision: revision + 1, focus: true }));
    setPanel(panel(next.map));
    setState(next);
    setShareResult({ copied: false, url: "" });
  }

  // Without a catalogue, a missing gauge cannot be told apart from a failed read.
  function missingFromCatalogue(query: string) {
    if (catalogueUnavailable) return { compared: 0, station: false };
    const { ids, map } = readExplorerState(new URLSearchParams(query));
    return {
      compared: ids.filter(
        (id) => !items.some(({ measurement }) => measurement.measurementId === id),
      ).length,
      // A restored catchment can supply a station that the catalogue omits.
      station: !!map.station && !map.trace && !locations.has(map.station),
    };
  }

  function openView({ name, query }: SavedItem) {
    if (!hasValidPeriod(query)) return;
    const path = explorerSharePath(readExplorerState(new URLSearchParams(viewQuery(query))));
    if (path !== location.pathname + location.search) window.history.pushState(null, "", path);
    openFromUrl(openingPanel);
    const { compared } = missingFromCatalogue(query);
    setOpenedNotice(
      compared
        ? {
            text: `${plural(compared, "compared measurement is", "compared measurements are")} unavailable`,
            limited: true,
          }
        : { text: `${name} opened`, limited: false },
    );
  }

  function openFavourite(query: string) {
    const gauge = readMapContext(new URLSearchParams(query));
    const position = gauge.station ? locations.get(gauge.station)?.position : undefined;
    const center = position
      ? ([position.longitude, position.latitude] as [number, number])
      : gauge.inventoryPosition;
    if (!center) return;
    const current = readMapContext(new URLSearchParams(location.search));
    const { station, inventory, inventoryPosition } = gauge;
    const zoom = Math.max(current.view?.zoom ?? 0, LOCATION_ZOOM);
    writeExplorerParams(
      explorerMapParams({
        ...current,
        station,
        inventory,
        inventoryPosition,
        view: { center, zoom },
      }),
      true,
    );
    openFromUrl(() => null);
    setOpenedNotice({ text: "", limited: false });
  }

  const count = filtered
    ? results.length === 0
      ? "No measurements found"
      : `${plural(results.length, "measurement", "measurements")} found`
    : `${plural(items.length, "measurement", "measurements")} at ${plural(catalogueGroups.length, "station", "stations")}`;
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(filtered ? count : ""), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [count, filtered]);

  return (
    <>
      <div
        ref={notice}
        tabIndex={-1}
        className={
          openedNotice.limited ? "mb-1 flex shrink-0 items-center gap-2 text-sm" : "sr-only"
        }
      >
        {/* The notice can hold the name of one account's view. */}
        <AccountChange
          onChange={() =>
            setOpenedNotice((notice) => (notice.limited ? notice : { text: "", limited: false }))
          }
        />
        <p role="status">{openedNotice.text}</p>
        {openedNotice.limited ? (
          <button
            type="button"
            className="link min-h-10"
            onClick={() => {
              setOpenedNotice({ text: "", limited: false });
              // The button goes away, so keep the keyboard position just before the map tools.
              notice.current?.focus({ preventScroll: true });
            }}
          >
            Dismiss
          </button>
        ) : null}
      </div>
      <StationMap
        catalogueUnavailable={catalogueUnavailable}
        key={mapRestore.revision}
        panel={panel}
        setPanel={setPanel}
        stations={stations}
        items={items}
        latestById={latestById}
        filteredStationIds={filteredStationIds}
        initialContext={mapRestore.context}
        focusOnMount={mapRestore.focus}
        saved={
          <SavedPanel
            open={panel === "saved"}
            viewNote={(query) => {
              const { compared, station } = missingFromCatalogue(query);
              const missing = compared + Number(station);
              const text = missing ? `${plural(missing, "gauge", "gauges")} unavailable` : "";
              // Opening would quietly swap the saved dates for a rolling range.
              if (!hasValidPeriod(query))
                return { text: "Saved period unavailable on this device", blocked: true };
              return text ? { text } : undefined;
            }}
            favouriteNote={(query) => {
              const { station } = readMapContext(new URLSearchParams(query));
              if (!station || locations.has(station)) return undefined;
              return catalogueUnavailable ? "Measurements unavailable" : "No longer on the map";
            }}
            followable={(query) => {
              if (catalogueUnavailable) return undefined;
              const { station } = readMapContext(new URLSearchParams(query));
              return items.flatMap(
                ({ measurement: { stationId, measurementId, parameter, source } }) =>
                  stationId === station && source.followable
                    ? [{ measurementId, label: parameterLabel(parameter) }]
                    : [],
              );
            }}
            onOpenView={openView}
            onOpenFavourite={openFavourite}
          />
        }
        favouriteAction={(name, [gauge, ...others]) => {
          const queries = [favouriteQuery(gauge), ...others.map(favouriteQuery)] as const;
          return <FavouriteButton key={queries[0]} name={name} queries={queries} />;
        }}
        onMapUrlChange={rememberMap}
        comparisonAction={addToComparison}
        comparisonCount={selected.length}
        shareControls={
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void copyExplorerLink()}>Copy link</Button>
            <span aria-live="polite" className="text-sm">
              {shareResult.copied ? "Link copied" : ""}
            </span>
            {shareResult.url ? (
              <label className="min-w-0 flex-1 text-sm">
                Copy this link
                <input
                  ref={shareInput}
                  readOnly
                  value={shareResult.url}
                  className="w-full rounded border border-line-input px-2 py-1"
                />
              </label>
            ) : null}
          </div>
        }
        comparison={
          <>
            {invalidSelection && !catalogueUnavailable ? (
              <p className="mb-2 text-sm text-ink-muted">
                Some linked measurements are unavailable.
              </p>
            ) : null}
            {items.length > 0 ? (
              <section aria-label="Comparison selection">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p aria-live="polite" className="text-sm font-medium">
                    {selected.length === 0
                      ? "Choose measurements"
                      : `${selected.length} of ${COMPARE_SLOTS.length} selected`}
                    {selected.length === 1 ? " · Add another to compare" : ""}
                  </p>
                  {selected.length >= 2 && historicalWindow !== null ? (
                    <Link
                      aria-label="Compare selected measurements"
                      href={compareHref(ids, sharedRange, historicalWindow, presentation)}
                      prefetch={false}
                      className="inline-flex min-h-10 items-center rounded-md bg-accent px-4 text-sm font-semibold text-surface hover:bg-accent-strong"
                    >
                      Compare
                    </Link>
                  ) : null}
                </div>
                {selected.length > 0 ? (
                  <ul aria-label="Selected measurements" className="mt-1 flex flex-wrap gap-1.5">
                    {selected.map((measurement) => (
                      <li
                        key={measurement.measurementId}
                        className="flex items-center gap-2 rounded-md border border-line px-2 text-sm"
                      >
                        {comparisonLabel(measurement)}
                        <button
                          type="button"
                          aria-label={`Remove ${comparisonLabel(measurement)}`}
                          className="link min-h-10"
                          onClick={() => {
                            const offsets = { ...presentation.offsets };
                            delete offsets[measurement.measurementId];
                            updateComparison({
                              ids: ids.filter((id) => id !== measurement.measurementId),
                              presentation: { ...presentation, offsets },
                            });
                          }}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}
          </>
        }
        comparisonHistory={
          ids.length >= 2 ? (
            <InlineComparison
              ids={ids}
              period={{ range, window: historicalWindow }}
              onPeriodChange={({ range, window }) => updateComparison({ range, window })}
              presentation={presentation}
              onPresentationChange={(presentation) => updateComparison({ presentation })}
            />
          ) : null
        }
        stationList={
          <section aria-labelledby={listId} className="@container min-w-0">
            <h2 id={listId} tabIndex={-1} className="mb-3 text-lg font-semibold">
              Stations
            </h2>
            {items.length > 0 ? (
              <>
                <form
                  role="search"
                  action="/"
                  method="get"
                  onSubmit={(event) => event.preventDefault()}
                  className="space-y-4 sm:flex sm:flex-wrap sm:items-end sm:gap-x-6 sm:gap-y-4 sm:space-y-0"
                >
                  {Object.entries({
                    ...explorerComparisonParams(state),
                    ...explorerMapParams(mapRestore.context),
                  }).map(([name, value]) =>
                    value === undefined ? null : (
                      <input key={name} type="hidden" name={name} value={value} />
                    ),
                  )}
                  <label htmlFor={searchId} className="sr-only">
                    Search
                  </label>
                  <input
                    id={searchId}
                    type="search"
                    name="q"
                    value={q}
                    maxLength={MAX_QUERY_LENGTH}
                    onChange={(event) => updateSearch({ q: event.target.value, type })}
                    placeholder="Station, river or measurement type"
                    autoComplete="off"
                    spellCheck={false}
                    className="block h-11 w-full max-w-copy rounded-md border border-line-input bg-surface px-3 text-base placeholder:text-ink-muted focus-visible:border-accent"
                  />
                  {/* Shown whenever it can narrow results, or when the URL already applied a type. */}
                  {types.length > 1 || type !== null ? (
                    <fieldset>
                      <legend className="sr-only">Type</legend>
                      <div className="flex flex-wrap gap-2">
                        {[null, ...types].map((value) => (
                          <label
                            key={value ?? "all"}
                            className="inline-flex h-10 cursor-pointer items-center rounded-full border border-line-strong bg-surface px-3.5 text-sm has-checked:border-accent has-checked:bg-accent-soft has-checked:font-semibold has-checked:text-accent-strong has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
                          >
                            <input
                              type="radio"
                              name="type"
                              value={value ?? ""}
                              checked={type === value}
                              onChange={() => updateSearch({ q, type: value })}
                              className="sr-only"
                            />
                            {value === null ? "All" : parameterLabel(value)}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ) : null}
                  <noscript>
                    <Button type="submit">Search</Button>
                  </noscript>
                </form>

                {results.length > 0 ? <p className="mt-4 text-sm text-ink-muted">{count}</p> : null}
                {/* Announced once typing pauses, not on every keystroke. */}
                <p role="status" className="sr-only">
                  {announcement}
                </p>
              </>
            ) : null}
            <div className="mt-3">
              {catalogueUnavailable ? (
                <ErrorState title="Measurements unavailable" />
              ) : items.length === 0 ? (
                <EmptyState title="No measurements yet" />
              ) : groups.length > 0 ? (
                <MeasurementList
                  groups={groups}
                  latestById={latestById}
                  comparisonAction={addToComparison}
                />
              ) : (
                <EmptyState
                  title="No matching measurements"
                  // A real link, so it also clears a script-free GET search.
                  action={
                    <Link
                      href="/"
                      onClick={(event) => {
                        event.preventDefault();
                        updateSearch({ q: "", type: null });
                      }}
                      className="inline-flex min-h-10 items-center rounded-md border border-line-strong bg-surface px-3.5 text-sm font-medium transition-colors hover:bg-canvas"
                    >
                      Clear search
                    </Link>
                  }
                />
              )}
            </div>
          </section>
        }
      />
    </>
  );
}
