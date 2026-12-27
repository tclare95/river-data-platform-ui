"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { accountViews } from "@/app/account/view-actions";
import { Button } from "@/components/button";
import { ForAccount, MeasurementAction } from "@/components/community";
import {
  changeAccountViews,
  sameViewName,
  type AccountViews,
  type ViewChange,
  type ViewRequest,
  type ViewsResult,
} from "@/lib/account-views";
import {
  cleanName,
  deviceStore,
  hasValidPeriod,
  MAX_SAVED,
  MAX_VIEW_NAME,
  sameFavourite,
  serverSavedSnapshot,
  type SavedItem,
  type SaveResult,
  viewQuery,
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

const accountFailures: Record<string, string> = {
  name: failures.name,
  duplicate: failures.duplicate,
  limit: failures.limit,
  full: "Your account’s views are full. Remove one first.",
  view: "This view can’t be saved to your account.",
  gone: "That view changed on another device. Check it and try again.",
  changed: "That view changed on another device. Check it and try again.",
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

type SavedProps = {
  /** Account views load when the panel opens. */
  open: boolean;
  viewNote: (query: string) => { text: string; blocked?: boolean } | undefined;
  /** A reason the favourite cannot be opened. */
  favouriteNote: (query: string) => string | undefined;
  /** The favourite's measurements that an account can follow, or nothing when the catalogue is unavailable. */
  followable: (query: string) => readonly { measurementId: string; label: string }[] | undefined;
  onOpenView: (view: SavedItem) => void;
  onOpenFavourite: (query: string) => void;
};

export function SavedPanel(props: SavedProps) {
  return (
    <ForAccount fallback={<DeviceSaved {...props} />}>
      {/* Keyed, so nothing from one account is left on screen for the next. */}
      {(userId) => <AccountSaved key={userId} userId={userId} {...props} />}
    </ForAccount>
  );
}

function SaveViewForm({
  disabled,
  onSave,
}: {
  disabled?: boolean;
  onSave: (name: string) => boolean | Promise<boolean>;
}) {
  const [name, setName] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    if (disabled || !(await onSave(name))) return;
    // Keep a name typed while the save was running.
    setName((current) => (current === name ? "" : current));
  }
  return (
    <form onSubmit={save} className="flex items-end gap-2">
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
      <Button type="submit" aria-disabled={disabled} className="shrink-0">
        Save view
      </Button>
    </form>
  );
}

function ViewList({
  title,
  views,
  disabled,
  viewNote,
  onOpen,
  onRename,
  onRemove,
  onCancel,
}: {
  title: string;
  views: readonly SavedItem[];
  disabled?: boolean;
  viewNote: SavedProps["viewNote"];
  onOpen: SavedProps["onOpenView"];
  onRename: (from: string, to: string) => boolean | Promise<boolean>;
  onRemove: (name: string) => void;
  onCancel: () => void;
}) {
  const [renaming, setRenaming] = useState<{ from: string; to: string }>();
  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (renaming && !disabled && (await onRename(renaming.from, renaming.to)))
      setRenaming(undefined);
  }
  function cancelRename() {
    setRenaming(undefined);
    onCancel();
  }
  return (
    <section aria-label={title}>
      <h2 className="font-semibold">{title}</h2>
      {views.length ? (
        <ul className="divide-y divide-line">
          {views.map((view) => {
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
                      onChange={(event) => setRenaming({ from: view.name, to: event.target.value })}
                      className={inputClass}
                    />
                    <Button type="submit" aria-disabled={disabled}>
                      Save
                    </Button>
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
                        onClick={() => onOpen(view)}
                      >
                        {view.name}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Rename ${view.name}`}
                      className="link min-h-10"
                      onClick={() => setRenaming({ from: view.name, to: view.name })}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${view.name}`}
                      aria-disabled={disabled}
                      className="link min-h-10"
                      onClick={() => !disabled && onRemove(view.name)}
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
  );
}

function AccountSaved({ userId, ...props }: SavedProps & { userId: string }) {
  const { open } = props;
  const device = useSaved();
  const [saved, setSaved] = useState<AccountViews>();
  // An older service has no account views, so the panel stays as it is when signed out.
  const [unsupported, setUnsupported] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, showMessage] = useState({ text: "" });
  const setMessage = (text: string) => showMessage({ text });
  const [pending, setPending] = useState(false);
  /** A view that didn't reach the account, offered for this device. */
  const [unsaved, setUnsaved] = useState<SavedItem>();
  const panel = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // The panel scrolls on small screens and can hide the line above the list.
  useEffect(() => {
    if (message.text) status.current?.scrollIntoView?.({ block: "nearest" });
  }, [message]);
  // The control that had focus can go away with the change it made.
  const focusPanel = () => panel.current?.focus({ preventScroll: true });

  const send = useCallback(
    async (request: ViewRequest): Promise<ViewsResult> => {
      try {
        return await accountViews(userId, request);
      } catch {
        return { error: "Your account’s views are unavailable." };
      }
    },
    [userId],
  );
  // A slow load must not undo a change that finished after it started.
  const show = (next: AccountViews) =>
    setSaved((current) => (current && current.version > next.version ? current : next));
  const load = useCallback(async () => {
    const result = await send({ action: "views", key: "" });
    if ("saved" in result) show(result.saved);
    const older = "code" in result && result.code === "invalid";
    setUnsupported(older);
    setLoadError("saved" in result || older ? "" : result.error);
    return "saved" in result || older;
  }, [send]);
  useEffect(() => {
    // State changes only after the answer arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) void load();
  }, [open, load]);

  function saveOnDevice(name: string, query: string) {
    const result = deviceStore.addView(name, query);
    setMessage(result === "saved" ? "View saved on this device only" : failures[result]);
    return result === "saved";
  }

  async function change(request: ViewChange, done: string) {
    if (!saved || pending) return false;
    setPending(true);
    setUnsaved(undefined);
    const result = await changeAccountViews(send, saved, request);
    show(result.saved);
    setPending(false);
    const ok = result.code === "saved";
    setMessage(
      ok
        ? done
        : (accountFailures[result.code] ??
            `Couldn’t save to your account. ${result.error ?? "Try again."}`),
    );
    if (!ok && !accountFailures[result.code] && request.action === "save-view" && !request.key)
      setUnsaved({ name: request.name!, query: request.query! });
    return ok;
  }

  function add(name: string) {
    const search = window.location.search;
    const problem = !cleanName(name, MAX_VIEW_NAME)
      ? "name"
      : !hasValidPeriod(search)
        ? "period"
        : undefined;
    if (problem) {
      setUnsaved(undefined);
      setMessage(failures[problem]);
      return false;
    }
    return change(
      { action: "save-view", key: "", name, query: viewQuery(search) },
      "View saved to your account",
    );
  }

  const inAccount = (view: SavedItem) =>
    saved?.views.some(
      ({ name, query }) => sameViewName(name, view.name) && query === viewQuery(view.query),
    );
  const offered = device.status === "ready" ? device.views.filter((view) => !inAccount(view)) : [];

  async function addDeviceViews(button: HTMLButtonElement) {
    if (!saved || pending) return;
    setPending(true);
    setUnsaved(undefined);
    let current = saved;
    let added = 0;
    const problems = new Set<string>();
    for (const { name, query } of offered) {
      if (!hasValidPeriod(query)) {
        problems.add("Some periods are unavailable.");
        continue;
      }
      setMessage(`Adding ${added + 1} of ${offered.length}…`);
      const result = await changeAccountViews(send, current, {
        action: "save-view",
        key: "",
        name,
        query: viewQuery(query),
      });
      current = result.saved;
      show(current);
      if (result.code === "saved") added++;
      else problems.add(accountFailures[result.code] ?? result.error ?? "Try again.");
      // The rest would fail the same way.
      if (!["saved", "duplicate", "name", "view"].includes(result.code)) break;
    }
    setPending(false);
    const left = offered.length - added;
    // The button goes away once everything is added. Focus stays where the person has moved it since.
    if (!left && [button, document.body].includes(document.activeElement as HTMLElement))
      focusPanel();
    setMessage(
      [
        `${added} added to your account.`,
        ...(left ? [`${left} still on this device only.`, ...problems] : []),
      ].join(" "),
    );
  }

  return (
    <div className="space-y-6">
      <div ref={panel} tabIndex={-1} className="space-y-3">
        <p ref={status} role="status">
          {message.text}
        </p>
        {unsaved ? (
          <Button
            onClick={() => {
              if (saveOnDevice(unsaved.name, unsaved.query)) {
                setUnsaved(undefined);
                focusPanel();
              }
            }}
          >
            Save on this device
          </Button>
        ) : null}
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p>{loadError}</p>
            <Button
              onClick={async () => {
                if (await load()) focusPanel();
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {/* One form throughout, so a name typed while the account loads is kept. */}
        {saved || device.status === "ready" ? (
          <SaveViewForm
            disabled={pending}
            onSave={(name) => (saved ? add(name) : saveOnDevice(name, window.location.search))}
          />
        ) : null}
        {saved ? (
          <>
            <ViewList
              title="Account views"
              views={saved.views}
              disabled={pending}
              viewNote={props.viewNote}
              onOpen={props.onOpenView}
              onRename={async (key, name) => {
                const ok = await change({ action: "save-view", key, name }, "View renamed");
                if (ok) focusPanel();
                return ok;
              }}
              onRemove={async (key) => {
                if (await change({ action: "delete-view", key }, "View removed")) focusPanel();
              }}
              onCancel={() => {
                setMessage("");
                focusPanel();
              }}
            />
            {offered.length ? (
              <Button
                aria-disabled={pending}
                onClick={(event) => void addDeviceViews(event.currentTarget)}
              >
                {`Add ${offered.length} ${offered.length === 1 ? "view" : "views"} from this browser`}
              </Button>
            ) : null}
          </>
        ) : loadError || unsupported ? null : (
          <p>Loading account views…</p>
        )}
      </div>
      <DeviceSaved {...props} signedIn hideForm title={saved ? "Views on this device" : "Views"} />
    </div>
  );
}

/** Follows are the account's favourites, so each one is chosen here. The favourite stays on the device. */
function FollowFavourite({
  name,
  measurements,
}: {
  name: string;
  measurements: ReturnType<SavedProps["followable"]>;
}): ReactNode {
  if (!measurements) return null;
  if (!measurements.length)
    return <p className="text-ink-muted">Can’t be followed. Stays on this device.</p>;
  return measurements.map(({ measurementId, label }) => (
    <div
      key={measurementId}
      role="group"
      aria-label={`${name} ${label}`}
      className="flex flex-wrap items-center gap-2"
    >
      <span>{label}</span>
      <MeasurementAction action="follow" target={measurementId} />
    </div>
  ));
}

function DeviceSaved({
  viewNote,
  favouriteNote,
  followable,
  onOpenView,
  onOpenFavourite,
  signedIn,
  hideForm,
  title = "Views",
}: SavedProps & { signedIn?: boolean; hideForm?: boolean; title?: string }) {
  const saved = useSaved();
  const [message, setMessage] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  const report = (result: SaveResult, done: string) => {
    setMessage(result === "saved" ? done : failures[result]);
    return result === "saved";
  };
  // The control that had focus is replaced when an item is renamed or removed.
  const focusPanel = () => panel.current?.focus({ preventScroll: true });

  return (
    <div ref={panel} tabIndex={-1} className="space-y-3">
      <p className="text-ink-muted">Saved in this browser on this device only</p>
      <p role="status">{message}</p>
      {saved.status === "ready" ? (
        <>
          {hideForm ? null : (
            <SaveViewForm
              onSave={(name) =>
                report(
                  deviceStore.addView(name, window.location.search),
                  "View saved on this device",
                )
              }
            />
          )}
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
          <ViewList
            title={title}
            views={saved.views}
            viewNote={viewNote}
            onOpen={onOpenView}
            onRename={(from, to) => {
              const ok = report(deviceStore.renameView(from, to), "View renamed");
              if (ok) focusPanel();
              return ok;
            }}
            onRemove={(name) => {
              if (report(deviceStore.removeView(name), "View removed")) focusPanel();
            }}
            onCancel={() => {
              setMessage("");
              focusPanel();
            }}
          />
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
                      {signedIn ? (
                        <FollowFavourite name={name} measurements={followable(query)} />
                      ) : null}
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
