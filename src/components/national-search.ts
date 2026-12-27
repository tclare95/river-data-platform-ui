"use client";

import { useEffect, useState } from "react";
import { searchedProviders, type InventorySearch, type InventoryStation } from "@/lib/inventory";
import { narrows, nationalQuery } from "@/lib/station-search";
import { withTimeout } from "@/lib/with-timeout";

export const SEARCH_DEBOUNCE_MS = 350;
const SEARCH_TIMEOUT_MS = 20_000;
const REMEMBERED_ANSWERS = 30;

export type NationalSearch =
  | { status: "idle" | "loading" | "unavailable" | "unsupported" }
  /** `exact` is false when a broader answer that holds every match is reused. */
  | { status: "ready"; data: InventorySearch; exact: boolean };

type Outcome = { query: string; result: NationalSearch };

const NO_STATIONS: readonly InventoryStation[] = [];

/**
 * Searches every inventoried station once typing pauses. A newer query cancels the older one, and an answer that already
 * holds every match is reused while the visitor types on. `stations` keeps the last answer until the next one arrives.
 */
export function useNationalSearch(text: string) {
  const query = nationalQuery(text);
  const [answers, setAnswers] = useState<ReadonlyMap<string, InventorySearch>>(new Map());
  const [last, setLast] = useState<readonly InventoryStation[]>(NO_STATIONS);
  const [outcome, setOutcome] = useState<Outcome>();
  const [unsupported, setUnsupported] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const same = query ? answers.get(query) : undefined;
  const known =
    same ??
    (query
      ? [...answers].find(([earlier, { complete }]) => complete && narrows(query, earlier))?.[1]
      : undefined);
  const wanted = known || unsupported ? undefined : query;

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    const settle = (result: NationalSearch) => {
      if (!controller.signal.aborted) setOutcome({ query: wanted, result });
    };
    const timer = setTimeout(async () => {
      try {
        const { status, data } = await withTimeout(
          controller.signal,
          SEARCH_TIMEOUT_MS,
          async (signal) => {
            const query = new URLSearchParams({ q: wanted });
            const reply = await fetch(`/api/discovery/search?${query}`, { signal });
            return {
              status: reply.status,
              data: reply.ok ? ((await reply.json()) as { data: InventorySearch }).data : undefined,
            };
          },
        );
        if (controller.signal.aborted) return;
        if (status === 501) return setUnsupported(true);
        if (!Array.isArray(data?.stations) || !searchedProviders(data.coverage).length)
          return settle({ status: "unavailable" });
        setLast(data.stations);
        settle({ status: "ready", data, exact: true });
        // An answer that lacks a failed provider is shown, but must not stand in for a later one.
        if (data.coverage.some(({ status }) => status === "failed")) return;
        setAnswers((earlier) =>
          new Map([...earlier].slice(1 - REMEMBERED_ANSWERS)).set(wanted, data),
        );
      } catch {
        settle({ status: "unavailable" });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [wanted, attempt]);

  function retry() {
    setOutcome(undefined);
    setAttempt((value) => value + 1);
  }

  const search: NationalSearch = unsupported
    ? { status: "unsupported" }
    : !query
      ? { status: "idle" }
      : known
        ? { status: "ready", data: known, exact: known === same }
        : outcome?.query === query
          ? outcome.result
          : { status: "loading" };
  return {
    search,
    stations: known?.stations ?? last,
    /** Nothing has settled yet, so this is the one search worth announcing. */
    first: !answers.size && !outcome,
    retry,
  };
}
