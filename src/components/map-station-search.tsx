"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "./button";
import { MAX_QUERY_LENGTH } from "@/lib/discovery";
import { searchedProviders, type InventoryStation } from "@/lib/inventory";
import { SEARCH_MAX_WORDS, searchRank, searchText, searchWords } from "@/lib/station-search";
import { classifyStation, stationAvailability } from "@/lib/station-markers";
import { useNationalSearch, type NationalSearch } from "./national-search";
import type { InventoryView } from "./inventory-map";
import { PUBLIC_SOURCES, type PublicMeasurement } from "@/lib/rdp/public";

type PublishedStation = Pick<
  PublicMeasurement,
  "stationId" | "name" | "watercourseName" | "source"
> & {
  position: NonNullable<PublicMeasurement["position"]>;
  measurements: readonly PublicMeasurement[];
};

export type SearchTarget =
  | { published: PublishedStation; inventory?: never }
  | { published?: never; inventory: InventoryStation };

type SearchStation = {
  key: string;
  target: SearchTarget;
  name: string;
  river?: string;
  provider?: string;
  availability: keyof typeof stationAvailability;
  references: string[];
  fields: string[];
};

const RESULT_LIMIT = 20;
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const EMPTY_INVENTORY: readonly InventoryStation[] = [];

function recordReference({ locationEvidence }: PublicMeasurement) {
  return locationEvidence?.split("/").at(-1);
}

function searchStations(
  published: readonly PublishedStation[],
  inventory: readonly InventoryStation[],
): SearchStation[] {
  const byMeasurement = new Map<string, SearchStation>();
  const stations: SearchStation[] = published.map((station) => {
    const result: SearchStation = {
      key: station.stationId,
      target: { published: station },
      name: station.name,
      river: station.watercourseName,
      provider: station.source.label,
      availability: "published",
      references: [
        ...new Set(station.measurements.flatMap((measure) => recordReference(measure) ?? [])),
      ],
      fields: [],
    };
    for (const { measurementId } of station.measurements) byMeasurement.set(measurementId, result);
    return result;
  });
  for (const station of inventory) {
    const separator = station.key.indexOf(":");
    const provider = station.key.slice(0, separator);
    const notation = station.key.slice(separator + 1);
    const references = [...new Set([station.stationReference ?? notation, notation])];
    const linked = new Set(
      station.measures.flatMap(({ measurementId }) => {
        const match = measurementId && byMeasurement.get(measurementId);
        return match ? [match] : [];
      }),
    );
    for (const match of linked) {
      match.references = [...new Set([...match.references, ...references])];
      match.river ??= station.watercourse;
      match.fields.push(station.name, station.watercourse ?? "");
    }
    if (!linked.size) {
      stations.push({
        key: station.key,
        target: { inventory: station },
        name: station.name,
        river: station.watercourse,
        provider: PUBLIC_SOURCES[provider]?.label,
        availability: classifyStation([], station.measures).availability,
        references,
        fields: [],
      });
    }
  }
  return stations;
}

function providerScope(inventory: InventoryView) {
  switch (inventory.status) {
    case "ready": {
      const { coverage, truncated } = inventory.data;
      // Attribution marks the providers whose stations the area response can include.
      const searched = searchedProviders(coverage)
        .map(({ label }) => label)
        .join(" and ");
      if (!searched) return "Provider stations unavailable";
      return truncated
        ? `Some ${searched} stations here are missing. Zoom in.`
        : `${searched} stations in this map area only`;
    }
    case "zoom":
      return "Zoom in to search provider stations";
    case "moving":
    case "loading":
      return "Loading provider stations…";
    case "unavailable":
      return "Provider stations unavailable";
    case "outside":
      return "No provider stations in this map area";
  }
}

/** Where a provider's stations are, so that no match is never read as no station there. */
const PROVIDER_PLACES: Readonly<Record<string, string>> = {
  "environment-agency": "England",
  "natural-resources-wales": "Wales",
  sepa: "Scotland",
};

/** What the national answer covers, or why there is none. */
function nationalScope(
  search: NationalSearch,
  inventory: InventoryView,
  term: string,
  published: readonly PublishedStation[],
) {
  switch (search.status) {
    case "idle":
      if (!term) return undefined;
      return searchWords(term).length > SEARCH_MAX_WORDS
        ? "Use fewer words to search all stations"
        : "Keep typing to search all stations";
    case "loading":
      return undefined;
    case "unavailable":
      return "Could not search all stations";
    case "unsupported":
      return providerScope(inventory);
    case "ready": {
      const { coverage, unpositioned } = search.data;
      const searched = searchedProviders(coverage);
      const providers = searched.map(({ label, status, lastVerifiedAt }) =>
        status === "stale" && lastVerifiedAt
          ? `${label} stations as of ${dateFormat.format(new Date(lastVerifiedAt))}`
          : `${label} stations`,
      );
      const places = (entries: typeof coverage) =>
        entries.map(({ providerId, label }) => PROVIDER_PLACES[providerId] ?? label).join(", ");
      const missing = coverage.filter((entry) => !searched.includes(entry));
      // Mapped gauges are always matched, even where the provider's own station list is not.
      const partly = missing.filter(({ label }) =>
        published.some(({ source }) => source.label === label),
      );
      const unsearched = missing.filter((entry) => !partly.includes(entry));
      return [
        `Searched ${providers.join(" and ")}`,
        partly.length > 0 && `Mapped gauges only: ${places(partly)}`,
        unsearched.length > 0 && `Not searched: ${places(unsearched)}`,
        // A reused answer counted the matches of a broader query.
        search.exact && unpositioned && `${unpositioned} more without a map position`,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }
}

export function MapStationSearch({
  published,
  inventory,
  onSelect,
}: {
  published: readonly PublishedStation[];
  inventory: InventoryView;
  onSelect: (target: SearchTarget) => void;
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Enter pressed before the search settled. Typing, moving the highlight or closing cancels it.
  const submitted = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Held by key so that an inventory refresh cannot move the highlight to another gauge.
  const [activeKey, setActiveKey] = useState<string>();
  const area = inventory.status === "ready" ? inventory.data.stations : EMPTY_INVENTORY;
  const {
    search: national,
    stations: remembered,
    first,
    retry,
  } = useNationalSearch(open ? query : "");
  const found = national.status === "ready" ? national.data : undefined;
  const stations = useMemo(() => {
    const loaded = new Set(area.map(({ key }) => key));
    const others = remembered.filter(({ key }) => !loaded.has(key));
    return searchStations(published, others.length ? [...area, ...others] : area);
  }, [published, area, remembered]);
  const term = searchText(query);
  const matches = useMemo(() => {
    if (!term) return [];
    const words = searchWords(term);
    return stations
      .flatMap((station) => {
        const { name, river, references, fields } = station;
        const rank = searchRank(words, [name, river ?? "", ...references, ...fields]);
        return rank === undefined ? [] : [{ station, rank }];
      })
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          Number(b.station.availability === "published") -
            Number(a.station.availability === "published") ||
          a.station.name.localeCompare(b.station.name),
      );
  }, [stations, term]);
  const shown = matches.slice(0, RESULT_LIMIT);
  // National results arriving must not push the highlighted gauge out of the list.
  const highlighted = matches.find(({ station }) => station.key === activeKey);
  if (highlighted && !shown.includes(highlighted)) shown[shown.length - 1] = highlighted;
  const results = shown.map(({ station }) => station);
  const total = Math.max(matches.length, found && !found.complete ? found.matched : 0);
  const active = results.findIndex(({ key }) => key === activeKey);
  const optionId = (key: string) => `${id}-option-${key}`;
  const activeId = active < 0 ? undefined : optionId(results[active].key);

  // On a slow connection, someone can tap Find gauge before this code arrives. A tap focuses it without a focus ring.
  useEffect(() => {
    const toggle = document.getElementById(id + "-toggle");
    if (toggle?.matches(":focus:not(:focus-visible)")) toggle.click();
  }, [id]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    // Not every browser focuses what is tapped, so blur alone can leave the search open.
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!container.current?.contains(target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function close() {
    submitted.current = false;
    setOpen(false);
    setQuery("");
    setActiveKey(undefined);
  }

  function choose({ target }: SearchStation) {
    close();
    onSelect(target);
  }

  // Until the search settles, a lone match may not stay the only one.
  const settled = national.status !== "loading";
  const only = settled && activeKey === undefined && matches.length === 1 ? results[0] : undefined;
  useEffect(() => {
    if (!submitted.current || !settled) return;
    submitted.current = false;
    // After a failed search, keep the error and Retry in view.
    if (only && national.status !== "unavailable") choose(only);
  });

  return (
    <div
      ref={container}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
          document.getElementById(id + "-toggle")?.focus();
        }
      }}
    >
      <Button
        id={id + "-toggle"}
        aria-expanded={open}
        aria-controls={id}
        className="px-2! aria-expanded:border-accent aria-expanded:bg-accent-soft sm:px-3.5!"
        onClick={() => (open ? close() : setOpen(true))}
      >
        Find gauge
      </Button>
      <form
        id={id}
        hidden={!open}
        role="search"
        aria-label="Map gauge search"
        className="absolute inset-x-1.5 top-full z-30 mt-1 rounded-lg border border-line bg-surface p-2 text-sm shadow-md sm:right-auto sm:w-88"
        // Keep focus in the input, so that Escape and the arrows still work after a tap or click.
        onMouseDown={(event) => {
          if (event.target !== input.current) event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          // A highlighted gauge that a refresh removed must not be replaced by another one.
          const choice = results[active] ?? only;
          submitted.current = !settled && activeKey === undefined;
          if (choice) choose(choice);
        }}
      >
        <label htmlFor={id + "-query"} className="sr-only">
          Station, river or provider reference
        </label>
        <input
          id={id + "-query"}
          ref={input}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={results.length > 0}
          aria-controls={id + "-results"}
          aria-activedescendant={activeId}
          autoComplete="off"
          enterKeyHint="search"
          value={query}
          maxLength={MAX_QUERY_LENGTH}
          onChange={(event) => {
            submitted.current = false;
            setQuery(event.target.value);
            setActiveKey(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            if (!results.length) return;
            submitted.current = false;
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = active < 0 && step < 0 ? results.length - 1 : active + step;
            setActiveKey(results[(next + results.length) % results.length].key);
          }}
          placeholder="Station, river or provider reference"
          className="min-h-11 w-full rounded-md border border-line-input bg-surface px-2 text-base"
        />
        <p role="status" className="px-1 py-1.5 text-ink-muted">
          {[
            term &&
              (!matches.length
                ? (national.status === "ready" || national.status === "unsupported") &&
                  "No matching gauges"
                : total > results.length
                  ? `Showing ${results.length} of ${total} gauges. Refine your search.`
                  : `${matches.length} matching ${matches.length === 1 ? "gauge" : "gauges"}`),
            nationalScope(national, inventory, term, published),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {national.status === "loading" && (
          <p aria-hidden className="px-1 pb-1.5 text-ink-muted">
            Searching all stations…
          </p>
        )}
        <span aria-live="polite" className="sr-only">
          {national.status === "loading" && first && "Searching all stations"}
        </span>
        {national.status === "unavailable" && (
          <Button
            onClick={() => {
              retry();
              input.current?.focus();
            }}
          >
            Retry
          </Button>
        )}
        <ul
          id={id + "-results"}
          role="listbox"
          aria-label="Matching gauges"
          hidden={!results.length}
          tabIndex={-1}
          className="max-h-[min(43dvh,20rem)] overflow-y-auto overscroll-contain"
        >
          {results.map((station) => {
            const { key, target, name, river, provider, availability, references } = station;
            const { position } = target.published ?? target.inventory;
            const duplicate = matches.some(
              ({ station: other }) =>
                other !== station && searchText(other.name) === searchText(name),
            );
            const coordinates = duplicate
              ? `${position.latitude.toFixed(3)}, ${position.longitude.toFixed(3)}`
              : undefined;
            const detail = [
              stationAvailability[availability],
              river,
              provider,
              references.length && `Ref ${references.join(" / ")}`,
              coordinates,
            ].filter(Boolean);
            return (
              <li
                key={key}
                id={optionId(key)}
                role="option"
                aria-selected={key === activeKey}
                className="min-h-11 cursor-pointer rounded-md px-2 py-1 wrap-break-word hover:bg-canvas aria-selected:bg-accent-soft"
                onClick={() => choose(station)}
              >
                <span className="block font-medium">{name}</span>
                {detail.length > 0 && (
                  <span className="block text-ink-muted">{detail.join(" · ")}</span>
                )}
              </li>
            );
          })}
        </ul>
      </form>
    </div>
  );
}
