"use client";

import { ClerkProvider, SignInButton, UserButton, useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { changeMeasurement } from "@/app/account/actions";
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
        <UserButton />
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
