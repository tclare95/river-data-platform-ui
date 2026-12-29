import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createCheckAuthorization } from "@clerk/shared/authorization";
import { isReverificationHint, reverificationError } from "@clerk/shared/authorization-errors";
import { ClerkRuntimeError } from "@clerk/shared/error";
import { community } from "@/lib/community";
import { deleteMyAccount } from "@/app/account/actions";
import {
  AccountNav,
  Accounts,
  DeleteAccount,
  loadClerk,
  MeasurementAction,
} from "@/components/community";
import AccountPage from "@/app/account/page";
import AccountDeletedPage from "@/app/account/deleted/page";
// Clerk's own router navigation, which its sign-out waits for.
// @ts-expect-error Clerk ships no types for this file.
import { useAwaitablePush } from "../node_modules/@clerk/nextjs/dist/esm/app-router/client/useAwaitablePush.js";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  signOut: vi.fn(),
  openSignIn: vi.fn(),
  verify: vi.fn(),
  revalidate: vi.fn(),
  refresh: vi.fn(),
  userButton: vi.fn(),
  fetch: vi.fn(),
  replacePage: vi.fn(),
  reloadPage: vi.fn(),
}));
vi.mock("@/lib/page-load", () => ({
  replacePage: mocks.replacePage,
  reloadPage: mocks.reloadPage,
}));
const router = { refresh: mocks.refresh, push: vi.fn() };
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.session,
  clerkClient: async () => ({ users: { getUser: mocks.getUser, deleteUser: mocks.deleteUser } }),
  reverificationError,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.session,
  useClerk: () => ({ signOut: mocks.signOut, openSignIn: mocks.openSignIn }),
  // Clerk's hook: on the server's hint, check the person, then call once more.
  useReverification: (call: (id: string) => Promise<object>) => async (id: string) => {
    const result = await call(id);
    if (!isReverificationHint(result)) return result;
    await mocks.verify(result.clerk_error.metadata?.reverification);
    return call(id);
  },
  UserButton: mocks.userButton,
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => router,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/server", () => ({ connection: vi.fn() }));
// A signed-in browser, with Clerk already loaded.
beforeAll(loadClerk, 60_000);
beforeEach(() => {
  document.cookie = "__client_uat=1";
});
beforeEach(() => {
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubEnv("RDP_DATA_MODE", "live");
  vi.stubEnv("RDP_COMMUNITY_URL", "https://community.test/community");
  for (const name of [
    "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
    "CLERK_SECRET_KEY",
    "RDP_COMMUNITY_SECRET",
  ])
    vi.stubEnv(name, "test");
  mocks.session.mockReturnValue({ userId: "user_one", isLoaded: true });
});
afterEach(() => {
  document.cookie = "account_deleted=; path=/; max-age=0";
  document.cookie = "account_deleted=; max-age=0";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
it("offers sign-in and blocks direct anonymous actions", async () => {
  mocks.session.mockReturnValue({ userId: null, isLoaded: true });
  render(
    <Accounts enabled>
      <MeasurementAction action="request" target="key" />
    </Accounts>,
  );
  expect(screen.getByRole("button", { name: "Sign in to request collection" })).toBeVisible();
  expect(await community("follow", "ea-one")).toHaveProperty("error");
  expect(mocks.fetch).not.toHaveBeenCalled();
});
it("requires a verified primary address before submitting", async () => {
  mocks.getUser.mockResolvedValue({
    id: "user_one",
    primaryEmailAddress: { verification: { status: "unverified" } },
  });
  expect(await community("request", "key")).toHaveProperty(
    "error",
    expect.stringContaining("Verify"),
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});
it("uses only the session subject, then links to status and published data", async () => {
  mocks.getUser.mockResolvedValue({
    id: "user_one",
    primaryEmailAddress: { verification: { status: "verified" } },
  });
  mocks.fetch.mockImplementation(async () =>
    Response.json({
      following: [],
      requests: [{ key: "key", status: "published", label: "Gauge", measurementId: "ea-one" }],
      review: null,
    }),
  );
  const user = userEvent.setup();
  render(
    <Accounts enabled>
      <MeasurementAction action="request" target="key" />
    </Accounts>,
  );
  await user.click(screen.getByRole("button", { name: "Request collection" }));
  expect(await screen.findByRole("link", { name: "My measurements" })).toHaveAttribute(
    "href",
    "/account",
  );
  expect(mocks.fetch).toHaveBeenCalledWith(
    "https://community.test/community",
    expect.objectContaining({
      cache: "no-store",
      headers: expect.objectContaining({ "X-Clerk-Subject": "user_one", "X-Verified": "true" }),
      body: JSON.stringify({ action: "request", key: "key" }),
    }),
  );
  render(await AccountPage());
  expect(screen.getByRole("link", { name: "Gauge" })).toHaveAttribute(
    "href",
    "/measurements/ea-one",
  );
  expect(screen.queryByText("Review requests")).toBeNull();
});
it("exposes review controls only with a review queue", async () => {
  mocks.fetch.mockResolvedValue(
    Response.json({
      following: [],
      requests: [],
      review: [
        {
          key: "key",
          label: "Gauge",
          status: "pending",
          reviewIdentity: "environment-agency / measure",
        },
      ],
    }),
  );
  render(<Accounts enabled>{await AccountPage()}</Accounts>);
  expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Reject" })).toBeVisible();
});

it("hides one account's data once another tab changes the session", async () => {
  mocks.fetch.mockResolvedValue(
    Response.json({
      following: [{ key: "ea-one", status: "published", label: "Gauge", measurementId: "ea-one" }],
      requests: [],
      review: null,
    }),
  );
  // Rendered by the server for user_one, then kept by an open tab.
  const page = await AccountPage();
  const tab = () => <Accounts enabled>{cloneElement(page)}</Accounts>;
  render(tab());
  expect(screen.getByText("Gauge")).toBeVisible();
  expect(mocks.refresh).not.toHaveBeenCalled();
  for (const userId of [null, "user_two"]) {
    cleanup();
    mocks.session.mockReturnValue({ userId, isLoaded: true });
    render(tab());
    expect(screen.queryByText("Gauge")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Your account changed");
  }
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
});

describe("a session that ends on /account", () => {
  async function open() {
    mocks.fetch.mockResolvedValue(
      Response.json({
        following: [
          { key: "ea-one", status: "published", label: "Gauge", measurementId: "ea-one" },
        ],
        requests: [],
        review: null,
      }),
    );
    const page = await AccountPage();
    const tab = () => (
      <Accounts enabled>
        <AccountNav />
        {cloneElement(page)}
      </Accounts>
    );
    const { rerender } = render(tab());
    expect(screen.getByText("Gauge")).toBeVisible();
    return (userId: string | null | undefined, isLoaded: boolean) => {
      mocks.session.mockReturnValue({ userId, isLoaded });
      rerender(tab());
    };
  }
  const leave = () => act(() => void window.dispatchEvent(new Event("pagehide")));
  const back = () =>
    act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));

  it("hides private rows as soon as Clerk drops the session, then offers sign-in", async () => {
    const answer = await open();
    answer(undefined, false);
    expect(screen.queryByText("Gauge")).toBeNull();
    answer(null, true);
    expect(screen.queryByText("Gauge")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("keeps no private rows in a page the browser stores", async () => {
    await open();
    leave();
    expect(screen.queryByText("Gauge")).toBeNull();
    back();
    expect(screen.getByText("Gauge")).toBeVisible();
    expect(mocks.reloadPage).not.toHaveBeenCalled();
    leave();
    document.cookie = "__client_uat=0";
    back();
    expect(screen.queryByText("Gauge")).toBeNull();
    expect(mocks.reloadPage).toHaveBeenCalledTimes(1);
  });

  it("restores no private rows after a deletion that left Clerk's cookies behind", async () => {
    await open();
    leave();
    // Another document deletes the account, and its sign-out fails.
    document.cookie = "account_deleted=1";
    back();
    expect(screen.queryByText("Gauge")).toBeNull();
    expect(mocks.reloadPage).toHaveBeenCalledTimes(1);
  });
});

describe("account deletion", () => {
  const empty = () => Response.json({ following: [], requests: [], review: null });
  /** A real Clerk check over the session's factor ages in minutes. -1 means that factor was never verified. */
  function session(ages: [number, number] | null, more = {}) {
    mocks.session.mockReturnValue({
      userId: "user_one",
      isLoaded: true,
      has: createCheckAuthorization({ userId: "user_one", factorVerificationAge: ages } as never),
      ...more,
    });
  }
  beforeEach(() => {
    session([0, -1]);
    mocks.fetch.mockImplementation(async () => empty());
    mocks.signOut.mockResolvedValue(undefined);
  });
  async function confirmDeletion() {
    const user = userEvent.setup();
    render(
      <Accounts enabled>
        <DeleteAccount />
      </Accounts>,
    );
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    expect(mocks.fetch).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Delete permanently" }));
    return user;
  }

  it("removes community data before the identity, sweeps again, then signs out", async () => {
    const order: string[] = [];
    mocks.fetch.mockImplementation(async () => {
      order.push("data");
      return empty();
    });
    mocks.deleteUser.mockImplementation(async () => order.push("identity"));
    await confirmDeletion();
    await waitFor(() => expect(mocks.replacePage).toHaveBeenCalledWith("/account/deleted"));
    expect(document.cookie).toMatch(/account_deleted=\d+/);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["data", "identity", "data"]);
    for (const [url, init] of mocks.fetch.mock.calls) {
      expect(url).toBe("https://community.test/community");
      expect(init.headers).toMatchObject({ "X-Clerk-Subject": "user_one" });
      expect(init.body).toBe(JSON.stringify({ action: "delete", key: "" }));
    }
    expect(mocks.deleteUser.mock.calls).toEqual([["user_one"]]);
  });

  // Clerk drops the session before its sign-out settles, which unmounts the button that is waiting for it.
  it.each([
    ["resolves without navigating", "resolves"],
    ["never answers", "hangs"],
    ["refuses", "rejects"],
  ])("always leaves by a full page load when sign-out %s", async (_, outcome) => {
    mocks.fetch.mockImplementation(async () =>
      Response.json({
        following: [
          { key: "ea-one", status: "published", label: "Gauge", measurementId: "ea-one" },
        ],
        requests: [],
        review: null,
      }),
    );
    const page = await AccountPage();
    const tab = () => <Accounts enabled>{cloneElement(page)}</Accounts>;
    const { rerender } = render(tab());
    mocks.signOut.mockImplementation(async () => {
      mocks.session.mockReturnValue({ userId: undefined, isLoaded: false });
      rerender(tab());
      if (outcome === "rejects") throw new Error("no session");
      if (outcome === "hangs") return new Promise(() => {});
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("was deleted"));
    expect(screen.queryByText("Gauge")).toBeNull();
    await waitFor(() => expect(mocks.replacePage).toHaveBeenCalledWith("/account/deleted"), {
      timeout: 5000,
    });
  });

  // Fails if the deletion runs in a React transition: Clerk's navigation then settles only after the page is left.
  it("never holds back a router navigation that Clerk's sign-out waits for", async () => {
    let push: (to: string) => Promise<void>;
    function ClerkRouter() {
      push = useAwaitablePush() as typeof push;
      return null;
    }
    render(
      <Accounts enabled>
        <ClerkRouter />
        <DeleteAccount />
      </Accounts>,
    );
    const order: string[] = [];
    mocks.replacePage.mockImplementation(() => order.push("page left"));
    mocks.signOut.mockImplementation(async () => {
      await push("/");
      order.push("navigation settled");
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(order).toContain("page left"), { timeout: 4500 });
    expect(order).toEqual(["navigation settled", "page left"]);
  });

  it.each([
    ["nobody deleted an account", null, true, false],
    ["someone is signed in after a deletion", "user_two", true, true],
    ["Clerk hasn't answered", undefined, false, true],
  ])("doesn't say the account was deleted when %s", async (_, userId, isLoaded, deleted) => {
    if (deleted) document.cookie = "account_deleted=1";
    mocks.session.mockReturnValue({ userId, isLoaded });
    render(
      <Accounts enabled>
        <AccountDeletedPage />
      </Accounts>,
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Account$/);
    expect(screen.queryByText(/deleted/)).toBeNull();
  });

  it("lands on a page that says so, with sign-in in the header", () => {
    document.cookie = "account_deleted=1";
    document.cookie = "__client_uat=0";
    mocks.session.mockReturnValue({ userId: null, isLoaded: true });
    render(
      <Accounts enabled>
        <AccountNav />
        <AccountDeletedPage />
      </Accounts>,
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your account was deleted");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("clears nothing until a recent sign-in check passes", async () => {
    session([11, -1]);
    mocks.verify.mockRejectedValueOnce(
      new ClerkRuntimeError("Cancelled", { code: "reverification_cancelled" }),
    );
    const user = await confirmDeletion();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your account wasn’t deleted. Confirm it’s you to continue. If you can’t, sign out, sign in again",
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    mocks.verify.mockImplementationOnce(async () => session([0, -1]));
    await user.click(await screen.findByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(mocks.verify).toHaveBeenLastCalledWith("strict");
  });

  it.each([
    ["a stale second factor", [0, 30]],
    ["a session without verification times", null],
  ] as const)("enforces the check on the server for %s", async (_, ages) => {
    session(ages as [number, number] | null);
    expect(await deleteMyAccount("user_one")).toHaveProperty(
      "clerk_error.reason",
      "reverification-error",
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it("keeps the identity when community data can't be removed, and allows a retry", async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: "conflict" }, { status: 409 }));
    const user = await confirmDeletion();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Some of your data may already be removed",
    );
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledWith("/account");
    await user.click(await screen.findByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
  });

  it.each([
    ["throttled", { Reason: "ReservedFunctionConcurrentInvocationLimitExceeded" }, 429],
    // An older platform release.
    ["refused", { error: "invalid" }, 400],
  ])("doesn't suggest data was removed when the call was %s", async (_, body, status) => {
    mocks.fetch.mockImplementation(async () => Response.json(body, { status }));
    await confirmDeletion();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Couldn’t delete your account. Try again.$/,
    );
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    // The list on screen is still right, so it isn't read again.
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("doesn't suggest data was removed when the sign-in check itself fails", async () => {
    session([11, -1]);
    mocks.verify.mockRejectedValueOnce(new Error("offline"));
    await confirmDeletion();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Couldn’t delete your account. Try again.$/,
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("says data may be removed when the answer was lost", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("timeout"));
    expect(await deleteMyAccount("user_one")).toEqual({
      error: "Couldn’t delete your account. Some of your data may already be removed. Try again.",
    });
  });

  it("refreshes the page after a failed identity deletion, without details", async () => {
    mocks.deleteUser.mockRejectedValueOnce(new Error("private-detail"));
    const failed = await deleteMyAccount("user_one");
    expect(failed).toHaveProperty("error", expect.stringContaining("your account remains"));
    expect(JSON.stringify(failed)).not.toContain("private-detail");
    expect(mocks.revalidate).toHaveBeenCalledWith("/account");
  });

  it("succeeds when the identity is already gone or the last sweep fails", async () => {
    mocks.deleteUser.mockRejectedValueOnce(Object.assign(new Error(), { status: 404 }));
    mocks.fetch.mockResolvedValueOnce(empty()).mockRejectedValueOnce(new Error("private-detail"));
    expect(await deleteMyAccount("user_one")).toEqual({ deleted: true });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("says what remains, and keeps keyboard focus in the section", async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    const user = await confirmDeletion();
    // The label returns once the attempt has finished.
    const remove = await screen.findByRole("button", { name: "Delete permanently" });
    expect(remove).toHaveAccessibleDescription(
      "This permanently deletes your account, follows and saved views. Your requests stay, with no link to you. Backups are erased within 35 days.",
    );
    await screen.findByRole("alert");
    expect(remove).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Delete account" });
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("never deletes an account other than the one shown", async () => {
    // Another tab signed in as user_two moments ago, so the recent sign-in check would pass.
    session([0, -1], { userId: "user_two" });
    expect(await deleteMyAccount("user_one")).toEqual({
      error: "You’re now signed in to a different account. Refresh the page.",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it("drops an open confirmation when the account changes", async () => {
    const view = () => (
      <Accounts enabled>
        <DeleteAccount />
      </Accounts>
    );
    const { rerender } = render(view());
    await userEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByRole("button", { name: "Delete permanently" })).toBeVisible();
    session([0, -1], { userId: "user_two" });
    rerender(view());
    expect(screen.queryByRole("button", { name: "Delete permanently" })).toBeNull();
  });

  it("keeps Clerk's own delete option hidden", () => {
    session([0, -1], { isSignedIn: true });
    render(
      <Accounts enabled>
        <AccountNav />
      </Accounts>,
    );
    expect(mocks.userButton.mock.calls[0][0]).toMatchObject({
      userProfileProps: {
        appearance: { elements: { profileSection__danger: { display: "none" } } },
      },
    });
  });

  it.each([{ userId: null }, { actor: { sub: "user_two" } }])(
    "refuses the session %j",
    async (more) => {
      session([0, -1], more);
      expect(await deleteMyAccount("user_one")).toEqual({ error: "Sign in to continue." });
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(mocks.deleteUser).not.toHaveBeenCalled();
    },
  );
});
