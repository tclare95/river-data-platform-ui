"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InventorySearch } from "@/lib/inventory";
import { narrows, nationalQuery } from "@/lib/station-search";
import { withTimeout } from "@/lib/with-timeout";

export const SEARCH_DEBOUNCE_MS = 350;
const SEARCH_TIMEOUT_MS = 20_000;
const REMEMBERED_ANSWERS = 30;

export type NationalSearch =
  | { status: "idle" | "loading" | "unavailable" | "unsupported" }
  | { status: "ready"; data: InventorySearch };

type Outcome = { query: string; result: NationalSearch };

/**
 * Searches every inventoried station once typing pauses. A newer query cancels the older one, and an answer that already
 * holds every match is reused while the visitor types on.
 */
export function useNationalSearch(text: string) {
  const query = nationalQuery(text);
  const answers = useRef(new Map<string, InventorySearch>());
  const [outcome, setOutcome] = useState<Outcome>();
  const [unsupported, setUnsupported] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!query || unsupported) return;
    const known =
      answers.current.get(query) ??
      [...answers.current].find(
        ([earlier, { complete }]) => complete && narrows(query, earlier),
      )?.[1];
    const controller = new AbortController();
    const settle = (result: NationalSearch) => {
      if (!controller.signal.aborted) setOutcome({ query, result });
    };
    const timer = setTimeout(
      async () => {
        if (known) return settle({ status: "ready", data: known });
        try {
          const response = await withTimeout(
            controller.signal,
            SEARCH_TIMEOUT_MS,
            async (signal) => {
              const reply = await fetch(
                `/api/discovery/search?${new URLSearchParams({ q: query })}`,
                {
                  signal,
                },
              );
              return {
                status: reply.status,
                data: reply.ok
                  ? ((await reply.json()) as { data: InventorySearch }).data
                  : undefined,
              };
            },
          );
          if (controller.signal.aborted) return;
          if (response.status === 501) return setUnsupported(true);
          if (!Array.isArray(response.data?.stations)) return settle({ status: "unavailable" });
          if (answers.current.size >= REMEMBERED_ANSWERS)
            answers.current.delete(answers.current.keys().next().value!);
          answers.current.set(query, response.data);
          settle({ status: "ready", data: response.data });
        } catch {
          settle({ status: "unavailable" });
        }
      },
      known ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, unsupported, attempt]);

  const retry = useCallback(() => {
    setOutcome(undefined);
    setAttempt((value) => value + 1);
  }, []);
  const search: NationalSearch = unsupported
    ? { status: "unsupported" }
    : !query
      ? { status: "idle" }
      : outcome?.query === query
        ? outcome.result
        : { status: "loading" };
  return { search, retry };
}
