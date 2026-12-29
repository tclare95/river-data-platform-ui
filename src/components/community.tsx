"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { reloadPage } from "@/lib/page-load";
import type { CommunityAction } from "@/lib/community";
import {
  changeFollow,
  getFollows,
  getRefused,
  giveFollows,
  keepFollows,
  loadFollows,
  needFollows,
  sendChange,
  subscribeFollows,
} from "@/lib/follows";
import { Button } from "./button";
import { NavLink } from "./nav-link";
import { PageHeader } from "./page-header";

export type Auth = { isLoaded: boolean; userId: string | null };
type Session = Auth & {
  /** Why private content must go: the account was deleted, or Clerk is changing the session, or the page was left. */
  ended?: "deleted" | "changing";
  signIn: () => void;
  signInState: "idle" | "opening" | "failed";
};
const Session = createContext<Session | null>(null);
type Slot = (element: HTMLElement | null) => void;
/** Places on the page that Clerk's own components fill once it has loaded. */
const Slots = createContext<{ userButton: Slot; deletion: Slot } | null>(null);
const useSession = (): Auth => useContext(Session) ?? { isLoaded: false, userId: null };

let clerk: typeof import("./clerk-session") | undefined;
/** The only import of Clerk's browser code. */
export const loadClerk = async () => (clerk = await import("./clerk-session"));

/**
 * Clerk's own marker, which it keeps readable by scripts: a time when signed in, otherwise 0 or absent. It only decides
 * whether to load Clerk. Clerk and the server decide who is signed in. A `__clerk_` URL is a return from Clerk.
 */
const needsClerk = () =>
  /(?:^|;\s*)__client_uat[^=;]*=[1-9]/.test(document.cookie) ||
  window.location.href.includes("__clerk_");
/** Set to the time of a deletion made in this browser, until it closes. Read by restored pages and `/account/deleted`. */
const DELETED_COOKIE = "account_deleted";
const wasDeleted = () => document.cookie.includes(`${DELETED_COOKIE}=`);
/** Changes when anyone signs in or out. The deletion counts too, because Clerk's cookies can outlive a failed sign-out. */
const sessionCookies = () =>
  (document.cookie.match(/(?:__client_uat|account_deleted)[^=;]*=[^;]*/g) ?? []).toSorted().join();
/** Another tab can sign in while this one is in the background. */
function subscribeToReturn(onChange: () => void) {
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

export function Accounts({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? <Sessions>{children}</Sessions> : children;
}

/** Loads Clerk beside the page, never around it, so that loading it can't reset the page. */
function Sessions({ children }: { children: ReactNode }) {
  const needed = useSyncExternalStore(subscribeToReturn, needsClerk, () => undefined);
  const [wanted, setWanted] = useState(false);
  const [Clerk, setClerk] = useState(() => clerk?.ClerkSession);
  const [reported, setReported] = useState<Auth>();
  const [requests, setRequests] = useState(0);
  const [failed, setFailed] = useState(false);
  const [userButton, setUserButton] = useState<HTMLElement | null>(null);
  const [deletion, setDeletion] = useState<HTMLElement | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [left, setLeft] = useState(false);
  // Once loaded, Clerk stays until the document goes, including after signing out.
  if (needed && !wanted) setWanted(true);

  useEffect(() => {
    if (!wanted || Clerk) return;
    let active = true;
    loadClerk().then(
      ({ ClerkSession }) => active && setClerk(() => ClerkSession),
      () => active && setFailed(true),
    );
    return () => {
      active = false;
    };
  }, [wanted, Clerk]);

  const signIn = useCallback(() => {
    setWanted(true);
    setRequests((count) => count + 1);
  }, []);
  // The browser can keep a page it leaves and show it again on Back. Keep it without private content, and only bring
  // that back if nobody has signed in or out since.
  useEffect(() => {
    let cookies = "";
    const onHide = () => {
      cookies = sessionCookies();
      flushSync(() => setLeft(true));
    };
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (sessionCookies() === cookies) setLeft(false);
      else reloadPage();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  const onDeleted = useCallback(() => {
    document.cookie = `${DELETED_COOKIE}=${Date.now()}; path=/; SameSite=Lax`;
    setDeleted(true);
  }, []);
  const onFail = useCallback(() => setFailed(true), []);
  // Clerk answers once and then only stops when it is changing the session.
  const ended = deleted ? "deleted" : left || reported?.isLoaded === false ? "changing" : undefined;
  const isLoaded = !ended && (reported ? reported.isLoaded : needed === false);
  const userId = ended ? null : (reported?.userId ?? null);
  // Before paint, so one account's follows never show for the next.
  useLayoutEffect(() => {
    if (isLoaded || deleted) keepFollows(userId);
  }, [isLoaded, deleted, userId]);
  const signInState = failed ? "failed" : requests > 0 && !reported ? "opening" : "idle";
  const session = useMemo(
    () => ({ isLoaded, userId, ended, signIn, signInState }) as const,
    [isLoaded, userId, ended, signIn, signInState],
  );
  const slots = useMemo(() => ({ userButton: setUserButton, deletion: setDeletion }), []);
  return (
    <Session.Provider value={session}>
      <Slots.Provider value={slots}>{children}</Slots.Provider>
      {wanted && Clerk ? (
        <Clerk
          signInRequests={requests}
          onAuth={setReported}
          onFail={onFail}
          onDeleted={onDeleted}
          userButton={userButton}
          deletion={deletion}
        />
      ) : null}
    </Session.Provider>
  );
}

function SignIn({ children }: { children: ReactNode }) {
  const session = useContext(Session);
  const [pressed, setPressed] = useState(false);
  if (pressed && session?.signInState === "failed")
    return (
      <span role="alert" className="text-sm text-danger">
        Sign-in didn’t load. Refresh the page.
      </span>
    );
  return (
    <Button
      onClick={() => {
        setPressed(true);
        session?.signIn();
      }}
    >
      {pressed && session?.signInState === "opening" ? "Opening…" : children}
    </Button>
  );
}

export function AccountNav() {
  return useContext(Session) ? (
    <ul className="flex items-center gap-1">
      <SessionNav />
    </ul>
  ) : null;
}
function SessionNav() {
  const { isLoaded, userId } = useSession();
  const userButton = useContext(Slots)?.userButton;
  if (!isLoaded) return null;
  return userId ? (
    <>
      <li>
        <NavLink href="/account">My measurements</NavLink>
      </li>
      <li ref={userButton} />
    </>
  ) : (
    <li>
      <SignIn>Sign in</SignIn>
    </li>
  );
}

/** Hides one account's data once its session ends or changes, for any reason. Clerk refreshes only the tab that did it. */
export function AccountSession({
  userId,
  following,
  children,
}: {
  userId: string;
  /** The follows this page shows, so that nothing reads them again. */
  following: readonly string[];
  children: ReactNode;
}) {
  const { userId: current, isLoaded } = useSession();
  const ended = useContext(Session)?.ended;
  const router = useRouter();
  const changed = isLoaded && current !== userId;
  const refused = useSyncExternalStore(subscribeFollows, getRefused, () => null);
  useEffect(() => {
    if (changed || refused) router.refresh();
  }, [changed, refused, current, router]);
  const mine = isLoaded && current === userId;
  useEffect(() => {
    if (mine) giveFollows(userId, following);
  }, [mine, userId, following]);
  return changed || ended ? (
    <p role="status" className="mt-6">
      {ended === "deleted"
        ? "Your account was deleted."
        : "Your account changed. Refresh the page."}
    </p>
  ) : (
    children
  );
}

const never = () => () => {};
/** Says the account was deleted only after a deletion in this browser, and only once it's known that nobody is signed in. */
export function AccountDeleted() {
  const session = useContext(Session);
  const pending = useAccountPending();
  const deleted = useSyncExternalStore(never, wasDeleted, () => false);
  if (deleted && session?.isLoaded && !session.userId)
    return (
      <>
        <PageHeader title="Your account was deleted" />
        <p className="mt-4">
          Your follows and saved views are gone too. Backups are erased within 35 days.
        </p>
      </>
    );
  return (
    <>
      <PageHeader title="Account" />
      {deleted && pending ? (
        <p role="status" className="mt-4">
          Checking your account…
        </p>
      ) : (
        <Link href="/account" className="link mt-4 inline-block">
          My measurements
        </Link>
      )}
    </>
  );
}

const labels = {
  follow: "Follow",
  unfollow: "Unfollow",
  request: "Request collection",
  approve: "Approve",
  reject: "Reject",
};

/** Whether this person is probably signed in, but Clerk hasn't yet said. */
export function useAccountPending() {
  const session = useContext(Session);
  return session !== null && !session.isLoaded && session.signInState !== "failed";
}

/** Renders `children` for the signed-in account, and `fallback` when signed out or without accounts. */
export function ForAccount(props: {
  children: (userId: string) => ReactNode;
  fallback: ReactNode;
}) {
  return useContext(Session) ? <SessionAccount {...props} /> : props.fallback;
}
function SessionAccount({ children, fallback }: Parameters<typeof ForAccount>[0]) {
  const { userId, isLoaded } = useSession();
  return isLoaded && userId ? children(userId) : fallback;
}

/** Calls `onChange` when the person signs out, in or switches account. */
export function AccountChange(props: { onChange: () => void }) {
  return useContext(Session) ? <SessionChange {...props} /> : null;
}
function SessionChange({ onChange }: { onChange: () => void }) {
  const { userId, isLoaded } = useSession();
  const shown = useRef<string | null>(undefined);
  useEffect(() => {
    if (!isLoaded) return;
    if (shown.current !== undefined && shown.current !== userId) onChange();
    shown.current = userId;
  }, [isLoaded, userId, onChange]);
  return null;
}

type Props = { action: CommunityAction; target: string };
export function MeasurementAction(props: Props) {
  return useContext(Session) ? <SessionAction {...props} /> : null;
}
function SessionAction(props: Props) {
  const { userId, isLoaded } = useSession();
  const refused = useSyncExternalStore(subscribeFollows, getRefused, () => null);
  if (!isLoaded) return null;
  if (!userId) return <SignIn>Sign in to {labels[props.action].toLowerCase()}</SignIn>;
  const key = userId + props.target;
  return (
    <>
      {props.action === "follow" ? (
        <FollowButton key={key} userId={userId} target={props.target} />
      ) : (
        <Save key={key} userId={userId} {...props} />
      )}
      {/* Outside the keyed control, so it is still there once Clerk reports the new account. */}
      {refused === props.target && (
        <span role="alert" className="text-sm text-danger">
          Your account changed in another tab. Nothing was saved.
        </span>
      )}
    </>
  );
}

/** Follows or unfollows. Every one on the page shares the same list. */
function FollowButton({ userId, target }: { userId: string; target: string }) {
  const shared = useSyncExternalStore(subscribeFollows, getFollows, () => null);
  const follows = shared?.userId === userId ? shared : null;
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string>();
  const [changed, setChanged] = useState(false);
  useEffect(() => needFollows(userId), [userId]);

  const following = follows?.status === "ready" && follows.keys.has(target);
  const change = () =>
    start(async () => {
      setMessage(undefined);
      const result = await changeFollow(userId, following ? "unfollow" : "follow", target);
      if ("error" in result) setMessage(result.error);
      setChanged("following" in result);
    });
  const failed = follows?.status === "failed";
  const ready = follows?.status === "ready";
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span role="status" className="text-sm empty:hidden">
        {failed
          ? "Couldn’t check whether you follow this"
          : following
            ? "Following"
            : ready && changed
              ? "Unfollowed"
              : null}
      </span>
      {/* One button throughout, and aria-disabled, so that it keeps keyboard focus. */}
      <Button
        aria-disabled={pending || (!ready && !failed)}
        onClick={() => {
          if (pending) return;
          if (failed) void loadFollows(userId);
          else if (ready) change();
        }}
      >
        {pending
          ? "Saving…"
          : failed
            ? "Retry"
            : !ready
              ? "Checking…"
              : following
                ? "Unfollow"
                : "Follow"}
      </Button>
      {message && (
        <span role="alert" className="text-sm text-danger">
          {message}
        </span>
      )}
    </span>
  );
}
function Save({ action, target, userId }: Props & { userId: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string>();
  const [saved, setSaved] = useState(false);
  if (saved)
    return (
      <span role="status" className="text-sm">
        {action === "request" ? "Request tracked" : "Saved"} ·{" "}
        <Link className="link" href="/account">
          My measurements
        </Link>
      </span>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const result = await (action === "unfollow"
                ? changeFollow(userId, action, target)
                : sendChange(userId, action, target));
              if ("switched" in result) return;
              if ("error" in result) return setMessage(result.error);
              setSaved(true);
            } catch {
              setMessage("Couldn’t save. Try again.");
            }
          })
        }
      >
        {pending ? "Saving…" : labels[action]}
      </Button>
      {message && (
        <span role="alert" className="text-sm text-danger">
          {message}
        </span>
      )}
    </span>
  );
}

/** Clerk's sign-in check needs its provider, so the content is rendered there. */
export function DeleteAccount() {
  const deletion = useContext(Slots)?.deletion;
  return deletion ? <div ref={deletion} /> : null;
}
