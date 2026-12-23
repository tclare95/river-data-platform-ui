"use client";

import { ClerkProvider, SignInButton, UserButton, useAuth, useClerk } from "@clerk/nextjs";
import Link from "next/link";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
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
  return useContext(Enabled) ? <SessionNav /> : null;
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

const labels = {
  follow: "Follow",
  unfollow: "Unfollow",
  request: "Request collection",
  approve: "Approve",
  reject: "Reject",
};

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

export function DeleteAccount() {
  return useContext(Enabled) ? <SessionDelete /> : null;
}
function SessionDelete() {
  const { userId, isLoaded } = useAuth();
  const { signOut } = useClerk();
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string>();
  if (!isLoaded || !userId) return null;
  const remove = () =>
    start(async () => {
      setMessage(undefined);
      try {
        const result = await deleteMyAccount();
        if ("error" in result) return setMessage(result.error);
      } catch {
        return setMessage("Couldn’t delete your account. Try again.");
      }
      // The session ended with the account, so Clerk may refuse to sign it out.
      await signOut({ redirectUrl: "/" }).catch(() => window.location.replace("/"));
    });
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold">Delete account</h2>
      {confirming ? (
        <>
          <p className="mb-3 text-sm">
            This permanently deletes your account and follows, and removes you from your requests.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} onClick={remove}>
              {pending ? "Deleting…" : "Delete permanently"}
            </Button>
            <Button disabled={pending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button onClick={() => setConfirming(true)}>Delete account</Button>
      )}
      {message && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {message}
        </p>
      )}
    </section>
  );
}
