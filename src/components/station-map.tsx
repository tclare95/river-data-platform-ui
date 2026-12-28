"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { Button } from "@/components/button";
import { CatchmentRain } from "./catchment-rain";
import { CatchmentMeasurements, type CatchmentDiscovery } from "./catchment-measurements";
import {
  fetchInventoryArea,
  InventoryPanel,
  useInventoryMarkers,
  useViewportInventory,
} from "./inventory-map";
import {
  setStationMarkerLabel,
  StationMarkerControls,
  stationMarkerButton,
} from "./station-markers";
import { conditionsMeasurement, useConditionsMap } from "./conditions-map";
import { RainfallMapDetails, rainfallMarkerLabel, useRainfallMap } from "./rainfall-map";
import {
  isRainfall,
  isRainfallTotal,
  RAINFALL_MAP_PERIODS,
  type RainfallMapPeriod,
} from "@/lib/rainfall-map";
import { inventoryViewport, type InventoryStation } from "@/lib/inventory";
import { classifyStation, matchesStation, type StationFilters } from "@/lib/station-markers";
import { cx } from "@/lib/cx";
import type { OverviewItem } from "@/lib/overview";
import { StationSelection } from "./station-selection";
import { MapStationSearch, type SearchTarget } from "./map-station-search";
import {
  drawRiverTrace,
  traceCatchment,
  traceGeometry,
  type TracePoint,
  type TraceResult,
} from "./river-trace-layer";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import type { StationGroup } from "@/lib/discovery";
import { parameterLabel } from "@/lib/labels";
import { withTimeout } from "@/lib/with-timeout";
import { writeExplorerParams } from "@/lib/explorer-state";
import {
  GB_BOUNDS,
  LOCATION_ZOOM,
  MAX_MAP_ZOOM,
  mapSelectionParams,
  mapViewParams,
  readMapContext,
  type MapContext,
  type MapOverlay,
} from "@/lib/map-context";
import type { PublicMeasurement } from "@/lib/rdp/public";
import type { RiverDirection } from "@/lib/rdp/river-tracer";
import type { PublicUpstreamMeasurements } from "@/lib/rdp/upstream-measurements";

const matchLabels = {
  Matched: "River matched",
  Ambiguous: "Several matches. Pick a point closer to the river.",
  NoMatch: "No river matched this point.",
  OutOfCoverage: "Outside river network coverage",
};

const traceErrors: Record<number, string> = {
  404: "River trace result unavailable",
  410: "River network updated. Select the point again.",
  413: "River trace is too large to display",
  504: "River trace timed out",
};

type Trace = {
  point: TracePoint;
  upstream?: TraceResult;
  downstream?: TraceResult;
  hiddenRoutes?: Partial<Record<RiverDirection, boolean>>;
  showCatchment?: boolean;
  discovery?: CatchmentDiscovery;
  error?: string;
};

const formatArea = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 6 });

/** Half a selected marker with its outline, and a little space. */
const MARKER_REACH = 24;
const SLOW_TRACE_MS = 4_000;
// Longer than the route's 30 s limit, so its own answer normally arrives first.
const TRACE_TIMEOUT_MS = 35_000;

/** Moves the map just far enough to show a marker that a panel covers. `top` is as high as the panel can reach. */
function uncover(map: MapLibreMap, marker: TracePoint, card: DOMRect, top: number) {
  const frame = map.getContainer().getBoundingClientRect();
  const point = map.project(marker);
  const x = frame.left + point.x;
  const y = frame.top + point.y;
  if (
    x + MARKER_REACH <= card.left ||
    x - MARKER_REACH >= card.right ||
    y + MARKER_REACH <= card.top ||
    y - MARKER_REACH >= card.bottom
  )
    return;
  // The panels sit below the map's middle on a phone and to the right elsewhere.
  const beside = card.left - frame.left > frame.width / 3;
  map.panBy(beside ? [x + MARKER_REACH - card.left, 0] : [0, y + MARKER_REACH - top]);
}

function TraceProgress() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_TRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  return slow ? "Still tracing. This can take up to 30 seconds." : "Tracing river…";
}

function pointQuery([lon, lat]: TracePoint) {
  return new URLSearchParams({ lon: lon.toFixed(8), lat: lat.toFixed(8) });
}

function cameraParams(map: MapLibreMap) {
  const { lng, lat } = map.getCenter().wrap();
  return mapViewParams({ center: [lng, Math.max(-85, Math.min(lat, 85))], zoom: map.getZoom() });
}

export type WorkspacePanel = "stations" | "layers" | "catchment" | "comparison" | "saved";

// A slightly translucent surface prevents Chromium from blanking the WebGL map above a scrolling panel.
const panelClass =
  "explorer-panel min-w-0 overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface/99 p-3 text-sm shadow-md";

type LocatedStation = StationGroup &
  Pick<PublicMeasurement, "locationEvidence" | "source"> & {
    position: NonNullable<PublicMeasurement["position"]>;
  };

type MapStation = Omit<LocatedStation, "items"> & {
  measurements: readonly PublicMeasurement[];
  match: boolean;
};

function inventoryRainfall(
  station: InventoryStation,
  published: ReadonlyMap<string, PublicMeasurement>,
) {
  const rainfallMeasures = station.measures.filter(
    ({ parameter, measurementId }) =>
      isRainfall(parameter) ||
      (measurementId && isRainfall(published.get(measurementId)?.parameter ?? null)),
  );
  const linked = rainfallMeasures.flatMap(({ measurementId }) => {
    const measurement = measurementId && published.get(measurementId);
    return measurement && isRainfallTotal(measurement) ? [measurement] : [];
  });
  return {
    rainfallIds: [...new Set(linked.map(({ measurementId }) => measurementId))],
    rainfallMarker: classifyStation(linked, rainfallMeasures),
  };
}

export function StationMap({
  stations,
  items,
  catalogueUnavailable = false,
  filteredStationIds,
  initialContext,
  focusOnMount = false,
  onMapUrlChange,
  comparisonAction,
  comparisonCount,
  shareControls,
  comparison,
  comparisonHistory,
  stationList,
  saved,
  favouriteAction,
  panel,
  setPanel,
}: {
  stations: readonly LocatedStation[];
  items: readonly OverviewItem[];
  catalogueUnavailable?: boolean;
  filteredStationIds: ReadonlySet<string>;
  initialContext: MapContext;
  focusOnMount?: boolean;
  onMapUrlChange: (context: MapContext) => void;
  comparisonAction: (measurement: PublicMeasurement) => ReactNode;
  comparisonCount: number;
  shareControls: ReactNode;
  comparison: ReactNode;
  comparisonHistory: ReactNode;
  stationList: ReactNode;
  saved: ReactNode;
  favouriteAction: (name: string, gauges: [MapContext, ...MapContext[]]) => ReactNode;
  panel: WorkspacePanel | null;
  setPanel: Dispatch<SetStateAction<WorkspacePanel | null>>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusSelection = useRef(focusOnMount);
  const detailsId = useId();
  const { view: initialView, station: initialStationId, trace: initialTrace } = initialContext;
  const panelId = useId();
  const traceButtonId = useId();
  const panelFocus = useRef(focusOnMount);
  const pushMapChange = useRef(false);
  const writeMap = useCallback(
    (params: Record<string, string | undefined>, push = false) => {
      writeExplorerParams(params, push);
      onMapUrlChange(readMapContext(new URLSearchParams(location.search)));
    },
    [onMapUrlChange],
  );
  const [initialStation] = useState(() =>
    stations.find(({ stationId }) => stationId === initialStationId),
  );
  const [initialCamera] = useState(() => {
    if (initialView) return initialView;
    if (initialStation) {
      const { longitude, latitude } = initialStation.position;
      return { center: [longitude, latitude] as TracePoint, zoom: LOCATION_ZOOM };
    }
    if (initialContext.inventoryPosition)
      return { center: initialContext.inventoryPosition, zoom: LOCATION_ZOOM };
    if (initialTrace) return { center: initialTrace.point, zoom: LOCATION_ZOOM };
    return { bounds: GB_BOUNDS, fitBoundsOptions: { padding: 20, duration: 0 } };
  });
  // A shared link's gauge counts as just chosen, unless the link also sets the map position.
  const revealGauge = useRef(!initialView);
  const revealTrace = useRef(!initialView);
  // Whether the person has moved the map since they last asked for a trace.
  const movedMap = useRef(false);
  const [styleReady, setStyleReady] = useState(false);
  const [renderer, setRenderer] = useState<{
    map: MapLibreMap;
    library: typeof import("maplibre-gl");
  }>();
  const [status, setStatus] = useState<"loading" | "ready" | "tiles" | "unavailable">("loading");
  const [mapAttempt, setMapAttempt] = useState(0);
  const [searchCenter, setSearchCenter] = useState<TracePoint>();
  const retryId = useId();
  const lostFocus = useRef(false);
  const [selectedId, select] = useState(initialStationId);
  const [filters, setFilters] = useState<StationFilters>(
    initialContext.filters ?? { type: "", availability: "" },
  );
  const [inventorySelection, setInventorySelection] = useState<
    | {
        key: string;
        station?: InventoryStation;
      }
    | undefined
  >(() => (initialContext.inventory ? { key: initialContext.inventory } : undefined));
  const inventoryKey = inventorySelection?.key;
  const [inventoryLookup, setInventoryLookup] = useState<
    { key: string; station?: InventoryStation; unavailable?: boolean } | undefined
  >();
  const [collapsed, setCollapsed] = useState(false);
  const [browseInventory, setBrowseInventory] = useState(0);
  const [choosingTracePoint, setChoosingTracePoint] = useState(false);
  const showInventoryPicker = useCallback(() => {
    setChoosingTracePoint(false);
    setPanel("layers");
    setBrowseInventory((value) => value + 1);
  }, [setPanel]);
  const [showStations, setShowStations] = useState(initialContext.showStations ?? true);
  const [overlay, setOverlay] = useState<MapOverlay | undefined>(initialContext.overlay);
  const showConditions = overlay === "conditions";
  const rainfallPeriod = overlay && overlay !== "conditions" ? overlay : "";
  const rainfallEnabled = rainfallPeriod !== "";
  const [tracePending, setTracePending] = useState(false);
  const [traceCount, setTraceCount] = useState(0);
  const [direction, setDirection] = useState<RiverDirection>(initialTrace?.direction ?? "upstream");
  const [trace, setTrace] = useState<Trace | undefined>(() =>
    initialTrace
      ? {
          point: initialTrace.point,
          showCatchment: initialTrace.showCatchment,
          hiddenRoutes: initialTrace.hiddenRoutes,
        }
      : undefined,
  );
  const request = useRef<AbortController>(null);
  // A shared link's trace, until it starts or the person chooses something else.
  const linkedTrace = useRef(initialTrace);
  const discoveryRequest = useRef<AbortController>(null);

  const cancelTrace = useCallback(() => {
    setChoosingTracePoint(false);
    linkedTrace.current = undefined;
    request.current?.abort();
    setTracePending(false);
    // A shared link can have a point before either route has loaded.
    setTrace((current) =>
      current?.upstream || current?.downstream || current?.error ? current : undefined,
    );
  }, []);

  const showStationPanel = useCallback(
    (sameStation: boolean) => {
      const title = heading.current;
      if (sameStation && title && !title.closest("[hidden]")) {
        title.focus({ preventScroll: true });
      } else {
        focusSelection.current = true;
      }
      setPanel(null);
    },
    [setPanel],
  );

  const selectInventory = useCallback(
    (station: InventoryStation) => {
      if (selectedId || inventoryKey !== station.key) {
        pushMapChange.current = true;
      }
      cancelTrace();
      select(undefined);
      showStationPanel(inventoryKey === station.key);
      setCollapsed(false);
      revealGauge.current = true;
      setInventorySelection({ key: station.key, station });
    },
    [cancelTrace, inventoryKey, selectedId, showStationPanel],
  );

  const selectPublished = useCallback(
    (stationId: string) => {
      showStationPanel(selectedId === stationId);
      if (inventoryKey || selectedId !== stationId) {
        pushMapChange.current = true;
      }
      cancelTrace();
      setInventorySelection(undefined);
      setCollapsed(false);
      revealGauge.current = true;
      select(stationId);
    },
    [cancelTrace, inventoryKey, selectedId, showStationPanel],
  );

  const clearTrace = () => {
    pushMapChange.current = true;
    cancelTrace();
    discoveryRequest.current?.abort();
    setTrace(undefined);
    setPanel(null);
    if (unavailable) focusMap();
    else document.getElementById(traceButtonId)?.focus({ preventScroll: true });
  };

  const findMeasurements = useCallback(async (point: TracePoint, upstreamResult: TraceResult) => {
    discoveryRequest.current?.abort();
    const controller = new AbortController();
    discoveryRequest.current = controller;
    setTrace((current) =>
      current?.upstream === upstreamResult
        ? { ...current, discovery: { status: "loading" } }
        : current,
    );
    const query = pointQuery(point);
    query.set("release", upstreamResult.release.version.slice(0, 16));
    const update = (discovery: CatchmentDiscovery) => {
      if (controller.signal.aborted) return;
      setTrace((current) =>
        current?.upstream === upstreamResult ? { ...current, discovery } : current,
      );
    };
    try {
      const response = await fetch(`/api/river/upstream-measurements?${query}`, {
        signal: controller.signal,
      });
      if (response.status === 410) return update({ status: "release-changed" });
      if (!response.ok) return update({ status: "unavailable" });
      const { data } = (await response.json()) as { data: PublicUpstreamMeasurements };
      if (
        data.release.version !== upstreamResult.release.version ||
        data.release.releaseId !== upstreamResult.release.releaseId
      )
        return update({ status: "release-changed" });
      if (data.status === "available" && data.catchment.id !== upstreamResult.catchment?.id)
        return update({ status: "catchment-changed" });
      update({ status: "result", data });
    } catch {
      update({ status: "unavailable" });
    }
  }, []);

  const traceFrom = useCallback(
    async (
      point: TracePoint,
      direction: RiverDirection,
      {
        previous,
        displayDirection = direction,
        onCommit,
      }: { previous?: Trace; displayDirection?: RiverDirection; onCommit?: () => void } = {},
    ) => {
      linkedTrace.current = undefined;
      request.current?.abort();
      if (previous?.[direction]) {
        onCommit?.();
        setDirection(displayDirection);
        setTracePending(false);
        return;
      }

      const controller = new AbortController();
      request.current = controller;
      setTracePending(true);
      setTraceCount((count) => count + 1);
      const query = pointQuery(point);
      query.set("direction", direction);
      const commit = (result: TraceResult | null, error?: string, retired = false) => {
        if (controller.signal.aborted) return;
        const other = previous?.upstream ?? previous?.downstream;
        // Keep the two directions together only when they describe the same match.
        const changed =
          result &&
          other &&
          (other.release.version !== result.release.version ||
            other.release.releaseId !== result.release.releaseId ||
            other.matchStatus !== result.matchStatus);
        if (!previous || changed || retired) discoveryRequest.current?.abort();
        onCommit?.();
        setDirection(displayDirection);
        setTrace((current) => {
          const base = previous && !changed && !retired ? (current ?? previous) : { point };
          return result ? { ...base, [direction]: result, error: undefined } : { ...base, error };
        });
        if (direction === "upstream" && result && traceCatchment(result)) {
          void findMeasurements(point, result);
        }
      };
      try {
        const { status, result } = await withTimeout(
          controller.signal,
          TRACE_TIMEOUT_MS,
          async (signal) => {
            const response = await fetch(`/api/river/trace?${query}`, { signal });
            return {
              status: response.status,
              result: response.ok ? ((await response.json()) as { data: TraceResult }).data : null,
            };
          },
        );
        commit(result, traceErrors[status] ?? "River trace unavailable", status === 410);
        return { result, signal: controller.signal };
      } catch {
        commit(null, "River trace unavailable");
      } finally {
        if (!controller.signal.aborted) setTracePending(false);
      }
    },
    [findMeasurements],
  );

  const point = trace?.point;
  const upstreamResult = trace?.upstream;
  const catchment = useMemo(() => traceCatchment(upstreamResult), [upstreamResult]);
  const selectPoint = useCallback(
    (point: TracePoint, fromMap = false) => {
      setChoosingTracePoint(false);
      movedMap.current = false;
      void traceFrom(point, "upstream", {
        onCommit: () => {
          pushMapChange.current = true;
          if (document.getElementById(detailsId)?.contains(document.activeElement)) {
            panelFocus.current = true;
          }
          revealTrace.current = !movedMap.current;
          setPanel("catchment");
          if (fromMap) {
            select(undefined);
            setInventorySelection(undefined);
          }
        },
      });
    },
    [detailsId, setPanel, traceFrom],
  );

  const discovery = trace?.discovery;
  const matchedStations =
    discovery?.status === "result" && discovery.data.status === "available"
      ? discovery.data.data
      : undefined;
  const mappedStations = useMemo(() => {
    const markers = new Map<string, MapStation>(
      stations.map(({ items, ...station }) => [
        station.stationId,
        { ...station, measurements: items.map(({ measurement }) => measurement), match: false },
      ]),
    );
    for (const { measurements } of matchedStations ?? []) {
      const station = measurements.find(({ position }) => position);
      if (station?.position) {
        const { stationId, name, watercourseName, source, locationEvidence, position } = station;
        const publishedStation = markers.get(stationId);
        markers.set(
          stationId,
          publishedStation
            ? { ...publishedStation, match: true }
            : {
                stationId,
                name,
                watercourseName,
                source,
                locationEvidence,
                position,
                measurements,
                match: true,
              },
        );
      }
    }
    return [...markers.values()];
  }, [stations, matchedStations]);
  const selected = mappedStations.find((station) => station.stationId === selectedId);

  const awaitingCatchment =
    initialTrace &&
    point === initialTrace.point &&
    (!upstreamResult || (!!catchment && (!discovery || discovery.status === "loading"))) &&
    !trace?.error;
  // A failed catalogue read cannot show that a station is missing, so keep its ID.
  const sharedStationId =
    selected || awaitingCatchment || catalogueUnavailable ? selectedId : undefined;

  useEffect(() => {
    let active = true;
    let map: MapLibreMap | undefined;
    const element = container.current!;
    // A failed attempt can leave parts of a map behind.
    element.replaceChildren();
    const fail = () => {
      if (!active) return;
      lostFocus.current = element.contains(document.activeElement);
      setChoosingTracePoint(false);
      // A map that worked has already moved to the last search result.
      if (map) setSearchCenter(undefined);
      setStatus("unavailable");
    };

    Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl.css")])
      .then(([library]) => {
        if (!active) return;
        library.setWorkerUrl(
          new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString(),
        );
        map = new library.Map({
          container: element,
          style: "https://tiles.openfreemap.org/styles/positron",
          // After a retry, return to where the person had moved the map.
          ...((mapAttempt && readMapContext(new URLSearchParams(location.search)).view) ||
            initialCamera),
          cooperativeGestures: true,
          dragRotate: false,
          pitchWithRotate: false,
          renderWorldCopies: false,
          scrollZoom: false,
          maxZoom: MAX_MAP_ZOOM,
        });
        map.touchZoomRotate.disableRotation();
        map.addControl(new library.NavigationControl({ showCompass: false }));
        map.once("load", () => {
          if (active) {
            setStyleReady(true);
            setStatus((current) => (current === "loading" ? "ready" : current));
          }
        });
        map.on("error", () => {
          if (active) setStatus((current) => (current === "unavailable" ? current : "tiles"));
        });
        map.on("webglcontextlost", fail);
        map.on("movestart", ({ originalEvent }) => {
          // Only the person's own movements have one.
          if (!originalEvent) return;
          movedMap.current = true;
          revealGauge.current = false;
          revealTrace.current = false;
        });
        setRenderer({ map, library });
      })
      .catch(fail);

    return () => {
      active = false;
      map?.remove();
    };
  }, [initialCamera, mapAttempt]);

  // A shared link's trace starts once, apart from the map, so that the map arriving late can't replace a later choice.
  useEffect(() => {
    let active = true;
    async function start() {
      await null;
      const link = linkedTrace.current;
      if (!link || !active) return;
      const { point, direction, showCatchment, hiddenRoutes, bothDirections } = link;
      const previous = { point, showCatchment, hiddenRoutes };
      const completed = await traceFrom(point, direction, { previous });
      if (
        completed &&
        !completed.signal.aborted &&
        completed.result?.matchStatus === "Matched" &&
        (direction === "downstream" || bothDirections)
      ) {
        const other = direction === "downstream" ? "upstream" : "downstream";
        await traceFrom(point, other, {
          previous: { ...previous, [direction]: completed.result },
          displayDirection: direction,
        });
      }
    }
    void start();
    return () => {
      active = false;
      request.current?.abort();
      discoveryRequest.current?.abort();
    };
  }, [traceFrom]);

  const unavailable = status === "unavailable";
  // Without a map, the station list fills its place until a gauge is chosen.
  const listInPlace = unavailable && !selectedId && !inventoryKey;
  const activePanel = panel ?? (listInPlace ? "stations" : null);

  function retryMap() {
    flushSync(() => {
      setRenderer(undefined);
      setStyleReady(false);
      setStatus("loading");
      setMapAttempt((attempt) => attempt + 1);
    });
    container.current?.focus({ preventScroll: true });
  }

  /** Where focus goes when the control that had it has gone. */
  function focusMap() {
    if (unavailable) {
      panelFocus.current = true;
      focusSelection.current = true;
    } else container.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (unavailable && lostFocus.current)
      document.getElementById(retryId)?.focus({ preventScroll: true });
    lostFocus.current = false;
  }, [unavailable, retryId]);

  // Opening a saved item replaces the map. The panel and selection effects below can move focus on.
  useEffect(() => {
    if (focusOnMount) container.current?.focus({ preventScroll: true });
  }, [focusOnMount]);

  useEffect(() => {
    if (activePanel && panelFocus.current) {
      document.getElementById(`${panelId}-${activePanel}-panel`)?.focus({ preventScroll: true });
    }
    panelFocus.current = false;
  }, [activePanel, panelId]);

  function togglePanel(next: WorkspacePanel) {
    setChoosingTracePoint(false);
    if (activePanel === next) {
      setPanel(null);
    } else {
      if (next === "catchment") revealTrace.current = true;
      panelFocus.current = true;
      setPanel(next);
    }
  }

  function closePanel() {
    if (!activePanel || (listInPlace && activePanel === "stations")) return;
    setPanel(null);
    document.getElementById(`${panelId}-${activePanel}`)?.focus({ preventScroll: true });
  }
  const map = renderer?.map;

  function selectSearchResult(target: SearchTarget) {
    if (target.published) selectPublished(target.published.stationId);
    else selectInventory(target.inventory);
    const { longitude, latitude } = (target.published ?? target.inventory).position;
    setSearchCenter([longitude, latitude]);
  }
  const refreshSelectedInventory = useCallback((stations: InventoryStation[]) => {
    setInventorySelection((current) => {
      const station = current && stations.find(({ key }) => key === current.key);
      return station && station !== current?.station ? { key: station.key, station } : current;
    });
  }, []);
  const inventory = useViewportInventory(unavailable ? undefined : map, refreshSelectedInventory);
  const inventoryStations =
    inventory.view.status === "ready" ? inventory.view.data.stations : undefined;
  const inventorySelected =
    inventorySelection?.station ??
    (inventoryLookup?.key === inventoryKey ? inventoryLookup?.station : undefined);
  const inventorySettled = unavailable || !["moving", "loading"].includes(inventory.view.status);

  const sharedInventoryPosition =
    inventoryKey === initialContext.inventory ? initialContext.inventoryPosition : undefined;
  const lookupArea = sharedInventoryPosition
    ? inventoryViewport([
        sharedInventoryPosition[0] - 0.005,
        sharedInventoryPosition[1] - 0.005,
        sharedInventoryPosition[0] + 0.005,
        sharedInventoryPosition[1] + 0.005,
      ])
    : undefined;
  const lookupBbox = lookupArea?.status === "area" ? lookupArea.bbox : undefined;
  useEffect(() => {
    if (
      !inventoryKey ||
      !lookupBbox ||
      !inventorySettled ||
      inventorySelected ||
      inventoryLookup?.key === inventoryKey
    )
      return;
    const controller = new AbortController();
    void fetchInventoryArea(lookupBbox, controller.signal).then(
      ({ stations }) => {
        if (!controller.signal.aborted)
          setInventoryLookup({
            key: inventoryKey,
            station: stations.find(({ key }) => key === inventoryKey),
          });
      },
      () => {
        if (!controller.signal.aborted)
          setInventoryLookup({ key: inventoryKey, unavailable: true });
      },
    );
    return () => controller.abort();
  }, [inventoryKey, lookupBbox, inventoryLookup, inventorySelected, inventorySettled]);

  const publishedMeasurements = useMemo(
    () =>
      new Map([
        ...items.map(({ measurement }) => [measurement.measurementId, measurement] as const),
        ...(matchedStations ?? []).flatMap(({ measurements }) =>
          measurements.map((measurement) => [measurement.measurementId, measurement] as const),
        ),
      ]),
    [items, matchedStations],
  );
  const { inventoryWithMarkers, markersByStation } = useMemo(() => {
    const publishedByStation = new Map<string, PublicMeasurement[]>();
    for (const measurement of publishedMeasurements.values()) {
      const group = publishedByStation.get(measurement.stationId) ?? [];
      group.push(measurement);
      publishedByStation.set(measurement.stationId, group);
    }
    const inventoryByStation = new Map<string, InventoryStation["measures"]>();
    // Join the feeds by published IDs, which can link to a group containing additional types.
    const inventoryWithMarkers = (inventoryStations ?? []).map((station) => {
      const linkedStationIds = new Set(
        station.measures.flatMap(({ measurementId }) => {
          const measurement = measurementId && publishedMeasurements.get(measurementId);
          return measurement ? [measurement.stationId] : [];
        }),
      );
      for (const id of linkedStationIds) {
        inventoryByStation.set(id, [...(inventoryByStation.get(id) ?? []), ...station.measures]);
      }
      const published = [...linkedStationIds].flatMap((id) => publishedByStation.get(id) ?? []);
      const rain = inventoryRainfall(station, publishedMeasurements);
      return {
        ...station,
        rainfallIds: rain.rainfallIds,
        condition: conditionsMeasurement(published, filters.type),
        marker: rainfallEnabled
          ? rain.rainfallMarker
          : classifyStation(published, station.measures),
      };
    });
    const markersByStation = new Map(
      [...publishedByStation].map(([id, measurements]) => [
        id,
        classifyStation(measurements, inventoryByStation.get(id)),
      ]),
    );
    return { inventoryWithMarkers, markersByStation };
  }, [inventoryStations, publishedMeasurements, rainfallEnabled, filters.type]);
  const inventorySelectionRain = useMemo(
    () => inventorySelected && inventoryRainfall(inventorySelected, publishedMeasurements),
    [inventorySelected, publishedMeasurements],
  );
  const visibleInventory = useMemo(
    () =>
      inventoryWithMarkers.filter(({ marker }) =>
        rainfallEnabled
          ? marker.type === "rainfall"
          : (showStations || marker.availability !== "published") &&
            matchesStation(marker, filters),
      ),
    [inventoryWithMarkers, filters, showStations, rainfallEnabled],
  );
  const inventoryMarkers = useMemo(() => {
    const preferredIds = new Set(
      mappedStations.flatMap(({ match, stationId, measurements }) =>
        rainfallEnabled
          ? measurements.filter(isRainfallTotal).map(({ measurementId }) => measurementId)
          : match || stationId === selectedId
            ? measurements.map(({ measurementId }) => measurementId)
            : [],
      ),
    );
    const markers = visibleInventory.filter(
      ({ key, measures, rainfallIds }) =>
        key === inventoryKey ||
        (rainfallEnabled
          ? !rainfallIds.some((id) => preferredIds.has(id))
          : !measures.some(
              ({ measurementId }) => measurementId && preferredIds.has(measurementId),
            )),
    );
    if (inventorySelected && !markers.some(({ key }) => key === inventoryKey)) {
      const marker =
        rainfallEnabled && inventorySelectionRain
          ? inventorySelectionRain.rainfallMarker
          : classifyStation([], inventorySelected.measures);
      if (
        rainfallEnabled
          ? marker.type === "rainfall"
          : (showStations || marker.availability !== "published") && matchesStation(marker, filters)
      )
        markers.push({
          ...inventorySelected,
          marker,
          rainfallIds: inventorySelectionRain?.rainfallIds ?? [],
          condition: conditionsMeasurement(
            inventorySelected.measures.flatMap(({ measurementId }) => {
              const measurement = measurementId && publishedMeasurements.get(measurementId);
              return measurement ? [measurement] : [];
            }),
            filters.type,
          ),
        });
    }
    return markers;
  }, [
    visibleInventory,
    mappedStations,
    selectedId,
    inventoryKey,
    inventorySelected,
    inventorySelectionRain,
    publishedMeasurements,
    filters,
    showStations,
    rainfallEnabled,
  ]);
  const inventoryMeasurementIds = useMemo(
    () =>
      new Set(
        inventoryMarkers.flatMap(({ measures, rainfallIds }) =>
          rainfallEnabled
            ? rainfallIds
            : measures.flatMap(({ measurementId }) => (measurementId ? [measurementId] : [])),
        ),
      ),
    [inventoryMarkers, rainfallEnabled],
  );
  const visibleMappedStations = useMemo(
    () =>
      mappedStations.flatMap((station) => {
        const { stationId, match, measurements } = station;
        const rain = measurements.filter(isRainfallTotal);
        const rainfallIds = rain.map(({ measurementId }) => measurementId);
        const marker = rainfallEnabled
          ? classifyStation(rain)
          : (markersByStation.get(stationId) ?? classifyStation(measurements));
        const representedByInventory = (rainfallEnabled ? rain : measurements).some(
          ({ measurementId }) => inventoryMeasurementIds.has(measurementId),
        );
        const shown =
          !representedByInventory &&
          (rainfallEnabled
            ? rainfallIds.length > 0
            : (match ||
                (showStations &&
                  (stationId === selectedId || filteredStationIds.has(stationId)))) &&
              matchesStation(marker, filters));
        return shown
          ? [
              {
                ...station,
                marker,
                rainfallIds,
                condition: conditionsMeasurement(measurements, filters.type),
              },
            ]
          : [];
      }),
    [
      mappedStations,
      rainfallEnabled,
      markersByStation,
      inventoryMeasurementIds,
      showStations,
      selectedId,
      filteredStationIds,
      filters,
    ],
  );
  const rainfallGauges = useMemo(
    () => [...visibleMappedStations, ...inventoryMarkers],
    [visibleMappedStations, inventoryMarkers],
  );
  const selectedRainfallIds = useMemo(
    () =>
      inventorySelected
        ? (inventorySelectionRain?.rainfallIds ?? [])
        : (selected?.measurements
            .filter(isRainfallTotal)
            .map(({ measurementId }) => measurementId) ?? []),
    [inventorySelected, inventorySelectionRain, selected],
  );
  const rainfall = useRainfallMap(
    unavailable ? undefined : map,
    rainfallPeriod,
    rainfallGauges,
    selectedRainfallIds,
  );
  const inventoryRainfallLabel = useCallback(
    ({ rainfallIds }: { rainfallIds: readonly string[] }) =>
      rainfallMarkerLabel(rainfallIds, rainfall),
    [rainfall],
  );
  useInventoryMarkers(
    unavailable ? undefined : renderer,
    inventoryMarkers,
    selectInventory,
    showInventoryPicker,
    detailsId,
    inventoryKey,
    rainfallEnabled ? inventoryRainfallLabel : undefined,
  );
  const conditionsGauges = useMemo(
    () => [
      ...visibleMappedStations.flatMap(({ condition, position, stationId }) =>
        condition ? [{ measurement: condition, position, selected: stationId === selectedId }] : [],
      ),
      ...inventoryMarkers.flatMap(({ condition, position, key }) =>
        condition ? [{ measurement: condition, position, selected: key === inventoryKey }] : [],
      ),
    ],
    [visibleMappedStations, inventoryMarkers, selectedId, inventoryKey],
  );
  const conditions = useConditionsMap(
    unavailable ? undefined : map,
    showConditions,
    conditionsGauges,
    inventorySettled,
  );
  useEffect(() => {
    if (!map || unavailable) return;
    const onMoveEnd = () => writeMap(cameraParams(map));
    map.on("moveend", onMoveEnd);
    return () => {
      map.off("moveend", onMoveEnd);
    };
  }, [map, unavailable, writeMap]);

  useEffect(() => {
    if (!map || !choosingTracePoint || unavailable) return;
    const onClick = ({ originalEvent, lngLat }: MapMouseEvent) => {
      if (
        originalEvent.defaultPrevented ||
        (originalEvent.target as Element | null)?.closest(".maplibregl-marker, .maplibregl-ctrl")
      )
        return;
      map.off("click", onClick);
      const { lng, lat } = lngLat.wrap();
      selectPoint([lng, lat], true);
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, choosingTracePoint, unavailable, selectPoint]);

  const result = trace?.[direction];
  const provenance = result ?? trace?.upstream ?? trace?.downstream;
  const snapped = trace?.upstream?.snappedSample ?? trace?.downstream?.snappedSample;
  const upstream = traceGeometry(upstreamResult);
  const downstream = traceGeometry(trace?.downstream);
  const showCatchment = trace?.showCatchment !== false;
  const sharedCatchment = catchment ? showCatchment : trace?.showCatchment;
  const hiddenRoutes = trace?.hiddenRoutes;
  const bothDirections =
    (!!trace?.upstream && !!trace?.downstream) ||
    (point === initialTrace?.point && initialTrace?.bothDirections);
  const inventoryPosition = inventorySelected?.position;
  const inventoryLongitude = inventoryPosition?.longitude ?? sharedInventoryPosition?.[0];
  const inventoryLatitude = inventoryPosition?.latitude ?? sharedInventoryPosition?.[1];
  useEffect(() => {
    const params = mapSelectionParams({
      station: sharedStationId,
      inventory: inventoryKey,
      inventoryPosition:
        inventoryKey && inventoryLongitude !== undefined && inventoryLatitude !== undefined
          ? [inventoryLongitude, inventoryLatitude]
          : undefined,
      showStations: showStations ? undefined : false,
      filters,
      overlay,
      trace: point
        ? { point, direction, showCatchment: sharedCatchment, bothDirections, hiddenRoutes }
        : undefined,
    });
    const push = pushMapChange.current;
    pushMapChange.current = false;
    if (push && map && !readMapContext(new URLSearchParams(location.search)).view) {
      writeMap(cameraParams(map));
    }
    writeMap(params, push);
  }, [
    sharedStationId,
    inventoryKey,
    inventoryLongitude,
    inventoryLatitude,
    map,
    filters,
    overlay,
    showStations,
    point,
    direction,
    sharedCatchment,
    bothDirections,
    hiddenRoutes,
    writeMap,
  ]);
  // Move after recording the selection so moveend updates the new history entry.
  useEffect(() => {
    if (map && searchCenter) {
      map.jumpTo({ center: searchCenter, zoom: Math.max(map.getZoom(), LOCATION_ZOOM) });
    }
  }, [map, searchCenter]);

  const visibleUpstream = trace?.hiddenRoutes?.upstream ? null : upstream;
  const visibleDownstream = trace?.hiddenRoutes?.downstream ? null : downstream;
  useEffect(() => {
    if (!map || !styleReady || unavailable) return;
    drawRiverTrace(map, {
      point,
      snapped: snapped?.position,
      upstream: visibleUpstream,
      downstream: visibleDownstream,
      catchment: showCatchment ? catchment : null,
    });
  }, [
    map,
    styleReady,
    unavailable,
    point,
    snapped,
    visibleUpstream,
    visibleDownstream,
    showCatchment,
    catchment,
  ]);

  useEffect(() => {
    if (!renderer || unavailable) return;
    const { map, library } = renderer;
    const markers = visibleMappedStations.map(
      ({ stationId, name, position, match, marker, rainfallIds, condition }) => {
        const point: [number, number] = [position.longitude, position.latitude];
        const button = stationMarkerButton(
          name,
          marker,
          match,
          stationId === selectedId,
          rainfallEnabled ? rainfallMarkerLabel(rainfallIds, rainfall) : undefined,
        );
        if (condition && !rainfallEnabled) button.dataset.conditionId = condition.measurementId;
        button.setAttribute("aria-controls", detailsId);
        button.onclick = (event) => {
          event.stopPropagation();
          selectPublished(stationId);
        };
        return new library.Marker({ element: button }).setLngLat(point).addTo(map);
      },
    );
    return () => markers.forEach((marker) => marker.remove());
  }, [
    detailsId,
    renderer,
    visibleMappedStations,
    unavailable,
    selectedId,
    selectPublished,
    rainfallEnabled,
    rainfall,
  ]);

  // Update annotations in place so an arriving read cannot replace a focused station button.
  useEffect(() => {
    for (const button of container.current?.querySelectorAll<HTMLButtonElement>(
      showConditions ? "[data-condition-id]" : "[data-condition-visible]",
    ) ?? []) {
      const label = conditions?.labels.get(button.dataset.conditionId!);
      if (label || button.hasAttribute("data-condition-visible")) {
        setStationMarkerLabel(button, label);
        button.toggleAttribute("data-condition-visible", Boolean(label));
      }
    }
  });

  const activeStation = inventorySelected ?? selected;
  // A gauge just chosen or traced can sit under its own panel. Move the map only then, and only as far as needed.
  useEffect(() => {
    if (!map || unavailable) return;
    const station = document.getElementById(detailsId);
    const card = station?.firstElementChild?.getBoundingClientRect();
    if (revealGauge.current && activeStation && station && card) {
      revealGauge.current = false;
      const { longitude, latitude } = activeStation.position;
      uncover(map, [longitude, latitude], card, station.getBoundingClientRect().top);
    }
    const catchmentPanel = document.getElementById(`${panelId}-catchment-panel`);
    if (revealTrace.current && point && catchmentPanel && activePanel === "catchment") {
      // The panel grows as the rainfall arrives, up to 48% of the map (globals.css).
      revealTrace.current = discovery?.status === "loading";
      const card = catchmentPanel.getBoundingClientRect();
      uncover(map, point, card, card.bottom - map.getContainer().clientHeight * 0.48);
    }
  });
  const awaitingInventory =
    !inventorySettled || (!!lookupBbox && inventoryLookup?.key !== inventoryKey);
  const inventoryUnavailable =
    inventoryLookup?.unavailable ||
    (unavailable ? !lookupBbox : inventory.view.status === "unavailable");
  const selectionKey = inventorySelected
    ? `inventory:${inventorySelected.key}`
    : selected
      ? `station:${selected.stationId}`
      : undefined;
  useEffect(() => {
    if (activePanel || choosingTracePoint) return;
    if (selectionKey && focusSelection.current) heading.current?.focus({ preventScroll: true });
    focusSelection.current = false;
  }, [activePanel, choosingTracePoint, selectionKey]);

  const latestById = useMemo(
    () => new Map(items.map(({ measurement, latest }) => [measurement.measurementId, latest])),
    [items],
  );
  const measures = inventorySelected
    ? inventorySelected.measures.map(
        ({ measurementId, parameter, qualifier, status, requestKey }) => ({
          requestKey,
          key: requestKey ?? JSON.stringify([measurementId, parameter, qualifier, status]),
          label: [parameter ? parameterLabel(parameter) : "Measurement type unknown", qualifier]
            .filter(Boolean)
            .join(" · "),
          measurementId: measurementId ?? undefined,
          measurement: measurementId ? publishedMeasurements.get(measurementId) : undefined,
          latest: measurementId ? latestById.get(measurementId) : undefined,
          availability: {
            published: "Published measurement unavailable",
            not_published: "No published data",
            unknown: "Availability unknown",
          }[status],
        }),
      )
    : (selected?.measurements ?? []).map((measurement) => ({
        key: measurement.measurementId,
        measurementId: measurement.measurementId,
        label: parameterLabel(measurement.parameter),
        measurement,
        latest: latestById.get(measurement.measurementId),
      }));
  // A gauge can be selected through either feed, so prefer its catalogue station when there is one.
  const linkedStationIds = new Set(
    measures.flatMap(({ measurement }) => (measurement ? [measurement.stationId] : [])),
  );
  const catalogueStation =
    linkedStationIds.size === 1
      ? stations.find(({ stationId }) => linkedStationIds.has(stationId))
      : undefined;
  // A provider station keeps its own identity after its gauge is published, so match either one.
  const linkedInventory =
    inventorySelected ??
    inventoryStations?.find(({ measures }) => {
      const linked = measures.flatMap(({ measurementId }) => {
        const measurement = measurementId && publishedMeasurements.get(measurementId);
        return measurement ? [measurement.stationId] : [];
      });
      return linked.length > 0 && linked.every((id) => id === catalogueStation?.stationId);
    });
  const [gauge, ...otherGauges]: MapContext[] = [
    ...(catalogueStation ? [{ station: catalogueStation.stationId }] : []),
    ...(linkedInventory
      ? [
          {
            inventory: linkedInventory.key,
            inventoryPosition: [
              linkedInventory.position.longitude,
              linkedInventory.position.latitude,
            ] as [number, number],
          },
        ]
      : []),
  ];
  const gauges: [MapContext, ...MapContext[]] | undefined = gauge && [gauge, ...otherGauges];
  const stationMissing =
    !!selectedId && !activeStation && !inventoryKey && !awaitingCatchment && !catalogueUnavailable;

  function dismissStation() {
    cancelTrace();
    pushMapChange.current = true;
    select(undefined);
    setInventorySelection(undefined);
    focusMap();
  }

  const upstreamRainfall =
    discovery?.status === "result" && discovery.data.status === "available"
      ? discovery.data
      : undefined;
  const tracedFromStation =
    !!activeStation &&
    trace?.point[0] === activeStation.position.longitude &&
    trace.point[1] === activeStation.position.latitude;

  const panelButtons: { name: WorkspacePanel; label: string }[] = [
    { name: "stations", label: "Stations" },
    { name: "layers", label: "Layers" },
  ];
  panelButtons.push({ name: "catchment", label: "Catchment" });
  if (items.length) {
    panelButtons.push({ name: "comparison", label: `Compare (${comparisonCount})` });
  }
  panelButtons.push({ name: "saved", label: "Saved" });

  function panelProps(name: WorkspacePanel) {
    return {
      id: `${panelId}-${name}-panel`,
      tabIndex: -1,
      hidden: activePanel !== name,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape" && !event.defaultPrevented) closePanel();
      },
    };
  }

  return (
    <div
      className="explorer-workspace flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-surface [@media(scripting:none)]:border-0"
      data-map-unavailable={unavailable || undefined}
    >
      <div
        role="group"
        aria-label="Map tools"
        className="relative flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line p-1.5 [@media(scripting:none)]:hidden"
      >
        <MapStationSearch
          published={mappedStations}
          inventory={
            unavailable && inventory.view.status !== "ready"
              ? { status: "unavailable" }
              : inventory.view
          }
          onSelect={selectSearchResult}
        />
        {!unavailable && (
          <Button
            id={traceButtonId}
            aria-pressed={choosingTracePoint}
            className="px-2! aria-pressed:border-accent aria-pressed:bg-accent-soft sm:px-3.5!"
            disabled={!map || tracePending}
            onClick={() => {
              setChoosingTracePoint(!choosingTracePoint);
              if (!choosingTracePoint) setPanel(null);
            }}
          >
            Trace river
          </Button>
        )}
        {panelButtons.map(({ name, label }) => (
          <Button
            key={name}
            id={`${panelId}-${name}`}
            disabled={
              (name === "catchment" && !trace) ||
              (listInPlace && name === "stations" && activePanel === name)
            }
            aria-expanded={activePanel === name}
            aria-controls={`${panelId}-${name}-panel`}
            className="px-2! aria-expanded:border-accent aria-expanded:bg-accent-soft sm:px-3.5!"
            onClick={() => togglePanel(name)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className={unavailable ? "relative min-h-72" : "relative min-h-0 flex-1"}>
        {/* MapLibre adds its own classes to the container, so keep className stable. */}
        <div
          ref={container}
          role="region"
          aria-label="River map"
          tabIndex={-1}
          hidden={unavailable}
          data-tracing={choosingTracePoint}
          className="h-full rounded-b-lg bg-canvas data-[tracing=true]:[&_.maplibregl-canvas]:cursor-crosshair [@media(scripting:none)]:hidden"
        />
        {unavailable ? (
          <ErrorState
            title="River map unavailable"
            className="m-2"
            action={
              <Button id={retryId} onClick={retryMap}>
                Retry map
              </Button>
            }
          >
            You can still find gauges.
          </ErrorState>
        ) : null}
        {(!unavailable && status !== "ready") || choosingTracePoint || tracePending ? (
          <div
            className={cx(
              "space-y-2 text-sm [@media(scripting:none)]:hidden",
              unavailable
                ? "px-3 pt-1"
                : "absolute top-2 left-2 z-20 max-w-[min(26rem,calc(100%-4rem))] rounded-md bg-surface p-2 shadow",
            )}
          >
            <p role="status" className="text-ink-muted">
              {choosingTracePoint ? (
                "Select a river point to trace upstream"
              ) : tracePending ? (
                <TraceProgress key={traceCount} />
              ) : status === "loading" ? (
                "Loading map…"
              ) : (
                "Map partly loaded"
              )}
            </p>
            {choosingTracePoint || tracePending ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    cancelTrace();
                    const next = unavailable
                      ? heading.current
                      : document.getElementById(traceButtonId);
                    next?.focus({ preventScroll: true });
                  }}
                >
                  Cancel trace
                </Button>
                {choosingTracePoint && map ? (
                  <Button
                    onClick={() => {
                      const { lng, lat } = map.getCenter().wrap();
                      selectPoint([lng, lat], true);
                      container.current?.focus({ preventScroll: true });
                    }}
                  >
                    Select map centre
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        <div
          id={detailsId}
          hidden={
            activePanel !== null ||
            choosingTracePoint ||
            (!activeStation && !inventoryKey && !stationMissing)
          }
          className={cx(
            "[@media(scripting:none)]:hidden",
            unavailable ? "p-2" : "explorer-station-panel pointer-events-none",
          )}
        >
          {activeStation && selectionKey ? (
            <StationSelection
              selectionKey={selectionKey}
              name={activeStation.name}
              river={inventorySelected ? inventorySelected.watercourse : selected?.watercourseName}
              measures={measures}
              headingRef={heading}
              collapsed={collapsed}
              onToggle={() => setCollapsed(!collapsed)}
              onClose={dismissStation}
              comparisonAction={comparisonAction}
              summary={
                <>
                  {rainfallPeriod ? (
                    <RainfallMapDetails
                      period={rainfallPeriod}
                      view={rainfall}
                      ids={selectedRainfallIds}
                      emptyLabel={
                        inventorySelectionRain?.rainfallMarker.availability === "discoverable"
                          ? "No published rainfall data"
                          : "Rainfall total unavailable"
                      }
                    />
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {tracedFromStation && catchment && upstreamRainfall ? (
                      <Button
                        onClick={() => {
                          revealTrace.current = true;
                          panelFocus.current = true;
                          setPanel("catchment");
                        }}
                      >
                        Upstream rainfall
                      </Button>
                    ) : null}
                    <Button
                      onClick={() =>
                        selectPoint([
                          activeStation.position.longitude,
                          activeStation.position.latitude,
                        ])
                      }
                    >
                      Trace upstream
                    </Button>
                  </div>
                </>
              }
            >
              <p className="text-ink-muted">
                Location · {activeStation.position.precisionMetres} m resolution
                {selected?.locationEvidence ? (
                  <>
                    {" · "}
                    <a className="link" href={selected.locationEvidence}>
                      {selected.source.label} station record
                    </a>
                  </>
                ) : null}
              </p>
              {gauges ? favouriteAction(activeStation.name, gauges) : null}
            </StationSelection>
          ) : stationMissing ? (
            <div className="pointer-events-auto rounded-lg bg-surface shadow-md">
              <EmptyState
                title="Station unavailable"
                action={
                  <Button
                    onClick={() => {
                      select(undefined);
                      focusMap();
                    }}
                  >
                    Clear selection
                  </Button>
                }
              />
            </div>
          ) : inventoryKey ? (
            <div className="pointer-events-auto rounded-lg bg-surface shadow-md">
              {awaitingInventory ? (
                <div className="space-y-2 p-3">
                  <p aria-hidden="true" className="text-sm">
                    Finding selected station…
                  </p>
                  <LoadingState
                    label="Finding selected station"
                    lines={1}
                    className="border-0 p-0"
                  />
                  <Button onClick={dismissStation}>Clear selection</Button>
                </div>
              ) : (
                <EmptyState
                  title={inventoryUnavailable ? "Station unavailable" : "Station not found"}
                  action={<Button onClick={dismissStation}>Clear selection</Button>}
                />
              )}
            </div>
          ) : null}
        </div>
        <div
          {...panelProps("stations")}
          className={unavailable ? "p-3" : `${panelClass} explorer-stations`}
        >
          {stationList}
        </div>
        <div
          {...panelProps("layers")}
          aria-label="Map layers"
          role="region"
          className={unavailable ? "space-y-2 p-3" : `${panelClass} space-y-2`}
        >
          {map && !unavailable ? (
            <>
              <label className="flex flex-wrap items-center gap-2 font-medium">
                Rainfall accumulation
                <select
                  className="min-h-11 rounded-md border border-line-input bg-surface px-2"
                  value={rainfallPeriod}
                  onChange={(event) => {
                    const period = event.target.value as RainfallMapPeriod | "";
                    setOverlay(period || undefined);
                  }}
                >
                  <option value="">Off</option>
                  {Object.entries(RAINFALL_MAP_PERIODS).map(([value, { label }]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                aria-pressed={showConditions}
                className="aria-pressed:border-accent aria-pressed:bg-accent-soft"
                onClick={() => setOverlay(showConditions ? undefined : "conditions")}
              >
                River conditions
              </Button>
              {showConditions ? (
                <p className="text-ink-muted">
                  {conditions?.zoomedOut
                    ? "Zoom in for river conditions"
                    : inventorySettled
                      ? "Trends at up to four nearby gauges"
                      : "Finding stations…"}
                </p>
              ) : null}
              {rainfallEnabled && rainfall.limited ? (
                <p role="status">Up to four totals · Select a gauge or zoom in for more</p>
              ) : null}
              {!rainfallEnabled && stations.length > 0 ? (
                <Button
                  aria-pressed={showStations}
                  className="aria-pressed:border-accent aria-pressed:bg-accent-soft"
                  onClick={() => {
                    pushMapChange.current = true;
                    setShowStations(!showStations);
                  }}
                >
                  Published stations
                </Button>
              ) : null}
              {!rainfallEnabled &&
              showStations &&
              stations.length > 0 &&
              !stations.some(({ stationId }) => filteredStationIds.has(stationId)) ? (
                <p className="text-sm text-ink-muted">
                  No matching stations have verified locations
                </p>
              ) : null}
              {rainfallEnabled ? (
                <p className="text-ink-muted">
                  Outline · No published data. Dots · Availability unknown.
                </p>
              ) : (
                <StationMarkerControls filters={filters} onChange={setFilters} />
              )}
              <InventoryPanel
                view={inventory.view}
                visibleStations={visibleInventory}
                retry={inventory.retry}
                selected={inventorySelected}
                onSelect={selectInventory}
                browse={browseInventory}
              />
              <p className="text-sm text-ink-muted">
                <a className="link" href="https://openfreemap.org/">
                  OpenFreeMap
                </a>{" "}
                · ©{" "}
                <a className="link" href="https://www.openstreetmap.org/copyright">
                  OpenStreetMap contributors
                </a>{" "}
                ·{" "}
                <a className="link" href="/about#sources">
                  Map sources
                </a>
              </p>
            </>
          ) : null}
          {shareControls}
        </div>
        <div
          {...panelProps("catchment")}
          role="region"
          aria-label="Catchment"
          className={unavailable ? "space-y-2 p-3" : `${panelClass} space-y-2`}
        >
          {trace ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {trace ? (
                  <>
                    <label className="flex items-center gap-2 text-sm">
                      <span className="sr-only">Direction</span>
                      <select
                        className="min-h-10 rounded-md border border-line-input bg-surface px-2"
                        value={direction}
                        disabled={tracePending || choosingTracePoint}
                        onChange={(event) => {
                          const next = event.target.value as RiverDirection;
                          if (next === direction) return;
                          void traceFrom(trace.point, next, {
                            previous: trace,
                            onCommit: () => {
                              pushMapChange.current = true;
                            },
                          });
                        }}
                      >
                        <option value="downstream">Downstream</option>
                        <option value="upstream">Upstream</option>
                      </select>
                    </label>
                    <Button onClick={clearTrace}>Clear catchment</Button>
                  </>
                ) : null}
              </div>
              {catchment && discovery?.status === "loading" ? (
                <p className="text-ink-muted">Finding upstream rainfall…</p>
              ) : null}
              {catchment && upstreamRainfall ? (
                <CatchmentRain
                  key={upstreamRainfall.catchment.id}
                  result={upstreamRainfall}
                  latestById={latestById}
                  level={
                    tracedFromStation
                      ? measures.find((m) => m.measurement?.parameter === "level")?.measurement
                      : undefined
                  }
                />
              ) : null}
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-3 rounded-full border-2 border-ink" />
                  Selected point
                </span>
                {snapped?.position ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-compare-secondary" />
                    Matched river point · {Math.round(snapped.snapOffsetM)} m away
                  </span>
                ) : null}
                {showCatchment && catchment?.pourPointOffsetM === 0 && snapped?.position ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-3 rounded-full border-2 border-accent"
                    />
                    Catchment outlet · at the matched point
                  </span>
                ) : null}
              </p>
              <div role="status" className="space-y-1">
                {result ? (
                  <>
                    <p>
                      {matchLabels[result.matchStatus]}
                      {result.route
                        ? ` · ${result.route.direction} route ${result.route.completeness}`
                        : null}
                      {result.matchStatus === "Matched" && !traceGeometry(result)
                        ? " · Route map unavailable"
                        : null}
                    </p>
                    {direction === "upstream" && result.matchStatus === "Matched" && !catchment ? (
                      <p>Catchment boundary unavailable</p>
                    ) : null}
                  </>
                ) : (
                  <p>{trace.error}</p>
                )}
              </div>
              {!result && trace.error ? (
                <Button
                  disabled={tracePending}
                  onClick={() => void traceFrom(trace.point, direction, { previous: trace })}
                >
                  Retry
                </Button>
              ) : null}
              {provenance ? (
                <p className="break-words text-ink-muted">
                  Network · {provenance.release.releaseId} ·{" "}
                  {provenance.release.version.slice(0, 12)}
                  {provenance.attribution ? ` · ${provenance.attribution}` : null}
                </p>
              ) : null}
              {upstream || downstream || catchment ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {(["upstream", "downstream"] as const).map((layer) => {
                    if (!(layer === "upstream" ? upstream : downstream)) return null;
                    return (
                      <label key={layer} className="inline-flex min-h-11 items-center gap-2">
                        <input
                          type="checkbox"
                          className="size-4 accent-accent"
                          checked={!trace.hiddenRoutes?.[layer]}
                          onChange={(event) => {
                            const hidden = !event.target.checked;
                            pushMapChange.current = true;
                            setTrace(
                              (current) =>
                                current && {
                                  ...current,
                                  hiddenRoutes: { ...current.hiddenRoutes, [layer]: hidden },
                                },
                            );
                          }}
                        />
                        <span
                          aria-hidden="true"
                          className={
                            layer === "upstream"
                              ? "h-0.5 w-3 bg-compare-tertiary"
                              : "h-0.5 w-3 bg-compare-secondary"
                          }
                        />
                        {layer === "upstream" ? "Upstream reaches" : "Downstream route"}
                      </label>
                    );
                  })}
                  {catchment ? (
                    <Button
                      className="min-h-11"
                      onClick={() => {
                        pushMapChange.current = true;
                        setTrace(
                          (current) =>
                            current && {
                              ...current,
                              showCatchment: current.showCatchment === false,
                            },
                        );
                      }}
                    >
                      {showCatchment ? "Hide catchment" : "Show catchment"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {showCatchment && catchment ? (
                <div className="space-y-1 text-ink-muted">
                  <p>
                    <strong className="text-ink">
                      Modelled catchment · {formatArea.format(catchment.areaKm2)} km²
                    </strong>
                  </p>
                  <p className="break-words">{catchment.sourceNetworkRelease}</p>
                  {catchment.pourPointOffsetM > 0 ? (
                    <p>
                      Catchment outlet · {formatArea.format(catchment.pourPointOffsetM)} m
                      downstream of the matched point
                    </p>
                  ) : null}
                </div>
              ) : null}
              {trace && catchment ? (
                <CatchmentMeasurements
                  discovery={discovery ?? { status: "loading" }}
                  find={() => {
                    if (upstreamResult) void findMeasurements(trace.point, upstreamResult);
                  }}
                  refreshTrace={() => selectPoint(trace.point)}
                  comparisonAction={comparisonAction}
                />
              ) : null}
            </>
          ) : null}
        </div>
        <div {...panelProps("comparison")} className={unavailable ? "p-3" : panelClass}>
          {comparison}
          {activePanel === "comparison" ? comparisonHistory : null}
        </div>
        <div
          {...panelProps("saved")}
          role="region"
          aria-label="Saved"
          className={unavailable ? "p-3" : panelClass}
        >
          {saved}
        </div>
      </div>
    </div>
  );
}
