"use client";

import { ClerkProvider, UserButton, useAuth, useClerk, useReverification } from "@clerk/nextjs";
import { isReverificationCancelledError } from "@clerk/nextjs/errors";
import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { deleteMyAccount } from "@/app/account/actions";
import { Button } from "./button";
import type { Auth } from "./community";

// Clerk's own deletion would leave follows and requests behind. DeleteAccount removes both.
const profile = { appearance: { elements: { profileSection__danger: { display: "none" } } } };

type Props = {
  /** Sign-in opens each time this goes up. */
  signInRequests: number;
  onAuth: (auth: Auth) => void;
  onFail: () => void;
  userButton: HTMLElement | null;
  deletion: HTMLElement | null;
};

/** Everything that needs Clerk in the browser. Import it only through `loadClerk`, so that browsing signed out never does. */
export function ClerkSession({ userButton, deletion, ...bridge }: Props) {
  return (
    <ClerkProvider>
      <Bridge {...bridge} />
      {userButton && createPortal(<UserButton userProfileProps={profile} />, userButton)}
      {deletion && createPortal(<SessionDelete />, deletion)}
    </ClerkProvider>
  );
}

function Bridge({
  signInRequests,
  onAuth,
  onFail,
}: Pick<Props, "signInRequests" | "onAuth" | "onFail">) {
  const { isLoaded, userId } = useAuth();
  const clerk = useClerk();
  const reported = useRef(false);
  const opened = useRef(0);
  // Before paint, so one account's data is never drawn for the next.
  useLayoutEffect(() => {
    // Until Clerk first answers, the page keeps what it shows. Later gaps are Clerk changing the session.
    if (!isLoaded && !reported.current) return;
    reported.current = true;
    onAuth({ isLoaded, userId: userId ?? null });
  }, [isLoaded, userId, onAuth]);
  useEffect(() => {
    if (!isLoaded || opened.current === signInRequests) return;
    opened.current = signInRequests;
    if (!userId) clerk.openSignIn();
  }, [clerk, isLoaded, userId, signInRequests]);
  useEffect(() => {
    if (clerk.status === "error") onFail();
  }, [clerk.status, onFail]);
  return null;
}

// A fresh sign-in also passes the check, so it works for sign-in methods Clerk can't check in place, such as social only.
const unverified =
  "Your account wasn’t deleted. Confirm it’s you to continue. If you can’t, sign out, sign in again and retry within 10 minutes.";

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
