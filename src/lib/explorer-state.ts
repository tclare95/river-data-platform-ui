import {
  COMPARE_SLOTS,
  comparisonPresentationParams,
  readComparisonPresentation,
  type ComparisonPresentation,
} from "@/lib/compare";
import { readQuery, type DiscoveryQuery } from "@/lib/discovery";
import { DEFAULT_RANGE, readComparisonPeriod, type ComparisonPeriod } from "@/lib/history/range";
import {
  mapSelectionParams,
  mapViewParams,
  readMapContext,
  singleParam,
  type MapContext,
  type SearchParams,
} from "@/lib/map-context";
import { isMeasurementId } from "@/lib/rdp/contract";

export type ExplorerState = ComparisonPeriod & {
  query: DiscoveryQuery;
  map: MapContext;
  ids: string[];
  presentation: ComparisonPresentation;
  invalidSelection: boolean;
};

export function readExplorerState(params: SearchParams): ExplorerState {
  const get = (name: string) => singleParam(params, name);
  const ids: string[] = [];
  let invalidSelection = false;
  for (const slot of COMPARE_SLOTS) {
    const id = get(slot);
    if (id === undefined) continue;
    if (!isMeasurementId(id) || ids.includes(id)) {
      invalidSelection = true;
      continue;
    }
    ids.push(id);
  }

  const type = get("type");
  return {
    query: readQuery({
      q: get("q"),
      type: typeof type === "string" && /^[\w-]{1,80}$/.test(type) ? type : undefined,
    }),
    map: readMapContext(params),
    ids,
    ...readComparisonPeriod(get("range"), get("from"), get("to")),
    presentation: readComparisonPresentation(get),
    invalidSelection,
  };
}

export function explorerComparisonParams({
  ids,
  range,
  window,
  presentation,
}: Pick<ExplorerState, "ids" | "range" | "window" | "presentation">) {
  const presentationParams = comparisonPresentationParams(ids, presentation);
  const params: Record<string, string | undefined> = {
    ...(window === null
      ? {}
      : { range: range === DEFAULT_RANGE ? undefined : range, from: window?.from, to: window?.to }),
    rain: presentationParams.rain,
    level: presentationParams.level,
  };
  COMPARE_SLOTS.forEach((slot, index) => {
    params[slot] = ids[index];
    params[`o${slot}`] = presentationParams[`o${slot}`];
  });
  return params;
}

export function explorerMapParams(map: MapContext) {
  return { ...mapViewParams(map.view), ...mapSelectionParams(map) };
}

export function explorerSharePath(state: ExplorerState) {
  const params = new URLSearchParams();
  const values = {
    type: state.query.type ?? undefined,
    ...explorerMapParams(state.map),
    ...explorerComparisonParams(state),
  };
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) params.set(name, value);
  }
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export function writeExplorerParams(values: Record<string, string | undefined>, push = false) {
  const url = new URL(window.location.href);
  if (url.pathname !== "/") return;
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  // Next integrates native history without requesting a server render.
  if (url.href !== window.location.href) {
    window.history[push ? "pushState" : "replaceState"](null, "", url);
  }
}
