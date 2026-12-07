"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "./button";
import { fold, MAX_QUERY_LENGTH } from "@/lib/discovery";
import type { InventoryStation } from "@/lib/inventory";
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
  target: SearchTarget;
  name: string;
  river?: string;
  provider?: string;
  references: string[];
  fields: string[];
};

const RESULT_LIMIT = 8;

function recordReference({ locationEvidence }: PublicMeasurement) {
  return locationEvidence?.split("/").at(-1);
}

function searchStations(
  published: readonly PublishedStation[],
  inventory: readonly InventoryStation[],
): SearchStation[] {
  const byMeasurement = new Map<string, SearchStation>();
  const stations: SearchStation[] = published.map((station) => {
    const result = {
      target: { published: station },
      name: station.name,
      river: station.watercourseName,
      provider: station.source.label,
      references: [
        ...new Set(station.measurements.flatMap((measure) => recordReference(measure) ?? [])),
      ],
      fields: [
        station.stationId,
        ...station.measurements.map(({ measurementId }) => measurementId),
      ],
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
    if (linked.size === 1) {
      for (const match of linked) {
        match.references = [...new Set([...match.references, ...references])];
        match.river ??= station.watercourse;
        match.fields.push(station.name, station.watercourse ?? "", station.key);
      }
    } else {
      stations.push({
        target: { inventory: station },
        name: station.name,
        river: station.watercourse,
        provider: PUBLIC_SOURCES[provider]?.label,
        references,
        fields: [station.key],
      });
    }
  }
  return stations;
}

export function MapStationSearch({
  published,
  inventory = EMPTY_INVENTORY,
  truncated,
  onSelect,
}: {
  published: readonly PublishedStation[];
  inventory?: readonly InventoryStation[];
  truncated: boolean;
  onSelect: (target: SearchTarget) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const stations = useMemo(() => searchStations(published, inventory), [published, inventory]);
  const term = fold(query).trim().replace(/\s+/g, " ");
  const matches = useMemo(() => {
    if (!term) return [];
    const words = term.split(" ");
    return stations
      .flatMap((station) => {
        const { name, river, references, fields } = station;
        const labels = [name, river ?? "", ...references].map(fold);
        const text = [...labels, ...fields.map(fold)].join(" ");
        if (!words.every((word) => text.includes(word))) return [];
        const rank = labels.includes(term)
          ? 0
          : labels.some((label) => label.startsWith(term))
            ? 1
            : 2;
        return [{ station, rank }];
      })
      .sort((a, b) => a.rank - b.rank || a.station.name.localeCompare(b.station.name));
  }, [stations, term]);
  const results = matches.slice(0, RESULT_LIMIT);

  useEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);

  function close() {
    setOpen(false);
    setQuery("");
  }

  function choose({ target }: SearchStation) {
    close();
    onSelect(target);
  }

  return (
    <div
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          document.getElementById(id + "-toggle")?.focus();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const buttons = Array.from(list.current?.querySelectorAll("button") ?? []);
          if (!buttons.length) return;
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (document.activeElement !== input.current && index === -1) return;
          event.preventDefault();
          if (event.key === "ArrowDown") buttons[index + 1]?.focus();
          else if (index === 0) input.current?.focus();
          else buttons.at(index === -1 ? -1 : index - 1)?.focus();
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
        onSubmit={(event) => {
          event.preventDefault();
          if (matches.length === 1) choose(matches[0].station);
        }}
      >
        <label htmlFor={id + "-query"} className="sr-only">
          Station, river or provider reference
        </label>
        <input
          id={id + "-query"}
          ref={input}
          type="search"
          value={query}
          maxLength={MAX_QUERY_LENGTH}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Station, river or provider reference"
          className="min-h-11 w-full rounded-md border border-line-input bg-surface px-2 text-base"
        />
        <p role="status" className="px-1 py-1.5 text-ink-muted">
          {!term
            ? "Published gauges and provider stations in this map area."
            : !matches.length
              ? "No matching gauges. For more provider stations, zoom in or move the map."
              : matches.length > RESULT_LIMIT
                ? `Showing ${RESULT_LIMIT} of ${matches.length} gauges. Refine your search for more.`
                : `${matches.length} matching ${matches.length === 1 ? "gauge" : "gauges"}`}
          {truncated && " Some provider stations in this area are missing from search."}
        </p>
        {results.length > 0 && (
          <ul ref={list} className="max-h-[min(43dvh,20rem)] overflow-y-auto overscroll-contain">
            {results.map(({ station }) => {
              const { target, name, river, provider, references } = station;
              const { position } = target.published ?? target.inventory;
              const duplicate = matches.some(
                ({ station: other }) => other !== station && fold(other.name) === fold(name),
              );
              const coordinates = duplicate
                ? `${position.latitude.toFixed(3)}, ${position.longitude.toFixed(3)}`
                : undefined;
              const detail = [
                river,
                provider,
                references.length && `Ref ${references.join(" / ")}`,
                coordinates,
              ].filter(Boolean);
              return (
                <li key={target.published ? target.published.stationId : target.inventory.key}>
                  <button
                    type="button"
                    className="min-h-11 w-full rounded-md px-2 py-1 text-left wrap-break-word hover:bg-canvas focus-visible:bg-canvas"
                    onClick={() => choose(station)}
                  >
                    <span className="block font-medium">{name}</span>
                    {detail.length > 0 && (
                      <span className="block text-ink-muted">{detail.join(" · ")}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </form>
    </div>
  );
}

const EMPTY_INVENTORY: readonly InventoryStation[] = [];
