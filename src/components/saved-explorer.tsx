"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@/components/button";
import {
  deviceStore,
  MAX_SAVED,
  MAX_VIEW_NAME,
  sameFavourite,
  serverSavedSnapshot,
  type SavedItem,
  type SaveResult,
} from "@/lib/saved";

const failures: Record<Exclude<SaveResult, "saved">, string> = {
  unavailable: "Nothing changed. Browser storage is unavailable.",
  full: "Couldn’t save. Browser storage is full or blocked.",
  limit: `Up to ${MAX_SAVED} can be saved. Remove one first.`,
  duplicate: "Another view has that name.",
  name: "Enter a name.",
  period: "This view’s period is unavailable. Choose another first.",
  gone: "That view has been removed.",
};

const useSaved = () =>
  useSyncExternalStore(deviceStore.subscribe, deviceStore.getSnapshot, serverSavedSnapshot);

const inputClass =
  "min-h-10 w-full min-w-0 flex-1 rounded-md border border-line-input bg-surface px-2 text-base sm:text-sm";

export function FavouriteButton({
  name,
  queries,
}: {
  name: string;
  /** Every identity of this gauge, with the one to save first. */
  queries: readonly [string, ...string[]];
}) {
  const saved = useSaved();
  const [message, setMessage] = useState("");
  const status = useRef<HTMLSpanElement>(null);
  // The station sheet scrolls on small screens and can hide the line below the button.
  useEffect(() => {
    if (message) status.current?.scrollIntoView?.({ block: "nearest" });
  }, [message]);
  if (saved.status !== "ready") return null;
  const favourite = saved.favourites.some((item) =>
    queries.some((query) => sameFavourite(item.query, query)),
  );
  return (
    <>
      <Button
        onClick={() => {
          const result = favourite
            ? deviceStore.removeFavourite(...queries)
            : deviceStore.addFavourite(name, queries[0]);
          if (result !== "saved") setMessage(failures[result]);
          else setMessage(favourite ? "Favourite removed" : "Saved on this device only");
        }}
      >
        {favourite ? "Remove favourite" : "Add favourite"}
      </Button>
      <span ref={status} role="status" className="block">
        {message}
      </span>
    </>
  );
}

export function SavedPanel({
  viewNote,
  favouriteNote,
  onOpenView,
  onOpenFavourite,
}: {
  viewNote: (query: string) => { text: string; blocked?: boolean } | undefined;
  /** A reason the favourite cannot be opened. */
  favouriteNote: (query: string) => string | undefined;
  onOpenView: (view: SavedItem) => void;
  onOpenFavourite: (query: string) => void;
}) {
  const saved = useSaved();
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ from: string; to: string }>();
  const [message, setMessage] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  const report = (result: SaveResult, done: string) => {
    setMessage(result === "saved" ? done : failures[result]);
    return result === "saved";
  };
  // The control that had focus is replaced when an item is renamed or removed.
  const focusPanel = () => panel.current?.focus({ preventScroll: true });

  function saveView(event: FormEvent) {
    event.preventDefault();
    if (report(deviceStore.addView(name, window.location.search), "View saved on this device"))
      setName("");
  }

  function saveName(event: FormEvent) {
    event.preventDefault();
    if (!renaming) return;
    if (report(deviceStore.renameView(renaming.from, renaming.to), "View renamed")) {
      setRenaming(undefined);
      focusPanel();
    }
  }

  function cancelRename() {
    setRenaming(undefined);
    setMessage("");
    focusPanel();
  }

  return (
    <div ref={panel} tabIndex={-1} className="space-y-3">
      <p className="text-ink-muted">Saved in this browser on this device only</p>
      <p role="status">{message}</p>
      {saved.status === "ready" ? (
        <>
          <form onSubmit={saveView} className="flex items-end gap-2">
            <label className="min-w-0 flex-1 font-medium">
              View name
              {/* No name attribute, so the text cannot be submitted into a URL. */}
              <input
                value={name}
                maxLength={MAX_VIEW_NAME}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                className={inputClass}
              />
            </label>
            <Button type="submit" className="shrink-0">
              Save view
            </Button>
          </form>
          {saved.skipped > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <p>
                {saved.skipped} saved {saved.skipped === 1 ? "item" : "items"} can’t be shown
              </p>
              <Button
                aria-label="Remove items that can’t be shown"
                onClick={() => {
                  if (report(deviceStore.removeSkipped(), "Items removed")) focusPanel();
                }}
              >
                Remove
              </Button>
            </div>
          ) : null}
          <section aria-label="Views">
            <h2 className="font-semibold">Views</h2>
            {saved.views.length ? (
              <ul className="divide-y divide-line">
                {saved.views.map((view) => {
                  const note = viewNote(view.query);
                  return (
                    <li key={view.name} className="py-1">
                      {renaming?.from === view.name ? (
                        <form
                          onSubmit={saveName}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            event.preventDefault();
                            cancelRename();
                          }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <input
                            autoFocus
                            aria-label={`New name for ${view.name}`}
                            value={renaming.to}
                            maxLength={MAX_VIEW_NAME}
                            autoComplete="off"
                            onChange={(event) =>
                              setRenaming({ from: view.name, to: event.target.value })
                            }
                            className={inputClass}
                          />
                          <Button type="submit">Save</Button>
                          <Button onClick={cancelRename}>Cancel</Button>
                        </form>
                      ) : (
                        <div className="flex items-center gap-3">
                          {note?.blocked ? (
                            <p className="min-w-0 flex-1 wrap-anywhere">{view.name}</p>
                          ) : (
                            <button
                              type="button"
                              className="link min-h-10 min-w-0 flex-1 text-left font-medium wrap-anywhere"
                              onClick={() => onOpenView(view)}
                            >
                              {view.name}
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={`Rename ${view.name}`}
                            className="link min-h-10"
                            onClick={() => {
                              setMessage("");
                              setRenaming({ from: view.name, to: view.name });
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${view.name}`}
                            className="link min-h-10"
                            onClick={() => {
                              if (report(deviceStore.removeView(view.name), "View removed"))
                                focusPanel();
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                      {note ? <p className="text-ink-muted">{note.text}</p> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-ink-muted">No saved views</p>
            )}
          </section>
          <section aria-label="Favourites">
            <h2 className="font-semibold">Favourites</h2>
            {saved.favourites.length ? (
              <ul className="divide-y divide-line">
                {saved.favourites.map(({ name, query }) => {
                  const note = favouriteNote(query);
                  return (
                    <li key={query} className="py-1">
                      <div className="flex items-center gap-3">
                        {note ? (
                          <p className="min-w-0 flex-1 wrap-anywhere">{name}</p>
                        ) : (
                          <button
                            type="button"
                            className="link min-h-10 min-w-0 flex-1 text-left font-medium wrap-anywhere"
                            onClick={() => onOpenFavourite(query)}
                          >
                            {name}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove favourite ${name}`}
                          className="link min-h-10"
                          onClick={() => {
                            if (report(deviceStore.removeFavourite(query), "Favourite removed"))
                              focusPanel();
                          }}
                        >
                          Remove
                        </button>
                      </div>
                      {note ? <p className="text-ink-muted">{note}</p> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-ink-muted">Add favourites from station details</p>
            )}
          </section>
        </>
      ) : saved.status === "corrupt" ? (
        <>
          <p>Saved items couldn’t be read.</p>
          <Button
            onClick={() => {
              if (report(deviceStore.reset(), "Saved items cleared")) focusPanel();
            }}
          >
            Clear saved items
          </Button>
        </>
      ) : saved.status === "newer" ? (
        <p>Saved by a newer version of this site. Reload the page to use them.</p>
      ) : saved.status === "unavailable" ? (
        <p>Browser storage is unavailable.</p>
      ) : null}
    </div>
  );
}
