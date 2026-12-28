"use client";

import {
  ClerkProvider,
  SignInButton,
  UserButton,
  useAuth,
  useClerk,
  useReverification,
} from "@clerk/nextjs";
import { isReverificationCancelledError } from "@clerk/nextjs/errors";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { changeMeasurement, deleteMyAccount } from "@/app/account/actions";
import type { CommunityAction } from "@/lib/community";
import { Button } from "./button";
import { NavLink } from "./nav-link";

const Enabled = createContext(false);

export function Accounts({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? (
    <ClerkProvider>
      <Enabled.Provider value>{children}</Enabled.Provider>
    </ClerkProvider>
  ) : (
    children
  );
}

// Clerk's own deletion would leave follows and requests behind. DeleteAccount removes both.
const profile = { appearance: { elements: { profileSection__danger: { display: "none" } } } };

export function AccountNav() {
  return useContext(Enabled) ? (
    <ul className="flex items-center gap-1">
      <SessionNav />
    </ul>
  ) : null;
}
function SessionNav() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return null;
  return isSignedIn ? (
    <>
      <li>
        <NavLink href="/account">My measurements</NavLink>
      </li>
      <li>
        <UserButton userProfileProps={profile} />
      </li>
    </>
  ) : (
    <li>
      <SignInButton mode="modal">
        <Button>Sign in</Button>
      </SignInButton>
    </li>
  );
}

/** Hides one account's data when another tab signs out or switches account. Clerk refreshes only the tab that did it. */
export function AccountSession({ userId, children }: { userId: string; children: ReactNode }) {
  const { userId: current, isLoaded } = useAuth();
  const router = useRouter();
  const changed = isLoaded && current !== userId;
  useEffect(() => {
    if (changed) router.refresh();
  }, [changed, current, router]);
  return changed ? (
    <p role="status" className="mt-6">
      Your account changed. Refresh the page.
    </p>
  ) : (
    children
  );
}

const labels = {
  follow: "Follow",
  unfollow: "Unfollow",
  request: "Request collection",
  approve: "Approve",
  reject: "Reject",
};

/** Renders `children` for the signed-in account, and `fallback` when signed out or without accounts. */
export function ForAccount(props: {
  children: (userId: string) => ReactNode;
  fallback: ReactNode;
}) {
  return useContext(Enabled) ? <SessionAccount {...props} /> : props.fallback;
}
function SessionAccount({ children, fallback }: Parameters<typeof ForAccount>[0]) {
  const { userId, isLoaded } = useAuth();
  return isLoaded && userId ? children(userId) : fallback;
}

/** Calls `onChange` when the person signs out, in or switches account. */
export function AccountChange(props: { onChange: () => void }) {
  return useContext(Enabled) ? <SessionChange {...props} /> : null;
}
function SessionChange({ onChange }: { onChange: () => void }) {
  const { userId, isLoaded } = useAuth();
  const shown = useRef<string | null>(undefined);
  useEffect(() => {
    if (!isLoaded) return;
    const current = userId ?? null;
    if (shown.current !== undefined && shown.current !== current) onChange();
    shown.current = current;
  }, [isLoaded, userId, onChange]);
  return null;
}

type Props = { action: CommunityAction; target: string };
export function MeasurementAction(props: Props) {
  return useContext(Enabled) ? <SessionAction {...props} /> : null;
}
function SessionAction(props: Props) {
  const { userId, isLoaded } = useAuth();
  if (!isLoaded) return null;
  if (!userId)
    return (
      <SignInButton mode="modal">
        <Button>Sign in to {labels[props.action].toLowerCase()}</Button>
      </SignInButton>
    );
  return <Save key={userId + props.target} {...props} />;
}
function Save({ action, target }: Props) {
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
              const result = await changeMeasurement(action, target);
              if ("error" in result) setMessage(result.error);
              else setSaved(true);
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

// A fresh sign-in also passes the check, so it works for sign-in methods Clerk can't check in place, such as social only.
const unverified =
  "Your account wasn’t deleted. Confirm it’s you to continue. If you can’t, sign out, sign in again and retry within 10 minutes.";

export function DeleteAccount() {
  return useContext(Enabled) ? <SessionDelete /> : null;
}
function SessionDelete() {
  const { userId, isLoaded } = useAuth();
  // Keyed, so a confirmation opened for one account never carries over to the next.
  return isLoaded && userId ? <Delete key={userId} userId={userId} /> : null;
}
function Delete({ userId }: { userId: string }) {
  const { signOut } = useClerk();
  const deleteVerified = useReverification(deleteMyAccount);
  const [step, setStep] = useState<"idle" | "confirm" | "cancelled">("idle");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string>();
  const warning = useId();
  const remove = () =>
    start(async () => {
      setMessage(undefined);
      try {
        const result = await deleteVerified(userId);
        if (!("deleted" in result))
          return setMessage("error" in result ? result.error : unverified);
      } catch (error) {
        return setMessage(
          isReverificationCancelledError(error)
            ? unverified
            : "Couldn’t delete your account. Some of your data may already be removed. Try again.",
        );
      }
      // The session ended with the account, so Clerk may refuse to sign it out.
      await signOut({ redirectUrl: "/" }).catch(() => window.location.replace("/"));
    });
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold">Delete account</h2>
      {step === "confirm" ? (
        <>
          <p id={warning} className="mb-3 text-sm">
            This permanently deletes your account, follows and saved views. Your requests stay, with
            no link to you. Backups are erased within 35 days.
          </p>
          <div className="flex flex-wrap gap-2">
            {/* aria-disabled keeps keyboard focus here while the deletion runs. */}
            <Button
              aria-describedby={warning}
              aria-disabled={pending}
              onClick={() => !pending && remove()}
            >
              {pending ? "Deleting…" : "Delete permanently"}
            </Button>
            <Button
              autoFocus
              aria-describedby={warning}
              disabled={pending}
              onClick={() => {
                setMessage(undefined);
                setStep("cancelled");
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button autoFocus={step === "cancelled"} onClick={() => setStep("confirm")}>
          Delete account
        </Button>
      )}
      {message && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {message}
        </p>
      )}
    </section>
  );
}
