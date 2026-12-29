import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AccountSession, Accounts, loadClerk, MeasurementAction } from "@/components/community";
import { FavouriteButton } from "@/components/saved-explorer";
import { keepFollows } from "@/lib/follows";
import { deviceStore, SAVED_STORAGE_KEY } from "@/lib/saved";

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  clerkStatus: "ready",
  change: vi.fn(),
  list: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.useAuth,
  useClerk: () => ({ status: mocks.clerkStatus }),
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
const router = { refresh: mocks.refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/account/actions", () => ({
  changeMeasurement: mocks.change,
  accountFollows: mocks.list,
}));

/** What the service holds for each account. */
let accounts: Record<string, string[]>;
let current: string;
function signIn(userId: string | null, isLoaded = true) {
  current = userId ?? "";
  mocks.useAuth.mockReturnValue({ userId, isLoaded });
}
beforeAll(loadClerk, 60_000);
beforeEach(() => {
  document.cookie = "__client_uat=1";
  accounts = { user_one: ["ea-one"], user_two: [] };
  mocks.list.mockImplementation(async (userId: string) => ({ following: accounts[userId] }));
  // As the server does: the session decides, and a page showing another account is refused.
  mocks.change.mockImplementation(async (action: string, key: string, shownTo: string) => {
    if (shownTo !== current) return { error: "Switched", switched: true };
    const rest = accounts[current].filter((item) => item !== key);
    accounts[current] = action === "follow" ? [...rest, key] : rest;
    return { following: accounts[current] };
  });
  mocks.clerkStatus = "ready";
  signIn("user_one");
});
afterEach(() => {
  cleanup();
  keepFollows(null);
  document.cookie = "__client_uat=; max-age=0";
  localStorage.clear();
  vi.resetAllMocks();
});

const page = () => (
  <Accounts enabled>
    {["Panel", "Saved"].map((place) => (
      <section key={place} aria-label={place}>
        <MeasurementAction action="follow" target="ea-one" />
      </section>
    ))}
    <section aria-label="Other">
      <MeasurementAction action="follow" target="ea-two" />
    </section>
    <FavouriteButton name="One" queries={["station=ea-one"]} />
  </Accounts>
);
const place = (name: string) => within(screen.getByRole("region", { name }));

it("shows what is already followed from one read, and changes every place together", async () => {
  render(page());
  expect(await place("Panel").findByRole("button", { name: "Unfollow" })).toBeVisible();
  expect(place("Panel").getByText("Following")).toBeVisible();
  expect(place("Other").getByRole("button", { name: "Follow" })).toBeVisible();
  await userEvent.click(place("Panel").getByRole("button", { name: "Unfollow" }));
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith("unfollow", "ea-one", "user_one");
  for (const name of ["Panel", "Saved"])
    expect(await place(name).findByRole("button", { name: "Follow" })).toBeVisible();
  expect(place("Panel").getByText("Unfollowed")).toBeVisible();
  expect(place("Panel").getByRole("button")).toHaveFocus();
  // A later page in the same visit.
  cleanup();
  render(page());
  expect(place("Panel").getByRole("button", { name: "Follow" })).toBeVisible();
  expect(mocks.list).toHaveBeenCalledTimes(1);
});

it("claims nothing while the list loads or when it can't be read", async () => {
  let answer: (value: object) => void = () => undefined;
  mocks.list.mockImplementationOnce(() => new Promise((done) => (answer = done)));
  render(page());
  const claims = () => screen.queryByText(/^(Follow|Following|Unfollow)$/);
  expect(place("Panel").getByRole("button", { name: "Checking…" })).toBeVisible();
  await userEvent.click(place("Panel").getByRole("button"));
  expect(claims()).toBeNull();
  await act(async () => answer({ error: "Your measurements are unavailable." }));
  expect(claims()).toBeNull();
  expect(mocks.change).not.toHaveBeenCalled();
  await userEvent.click(place("Panel").getByRole("button", { name: "Retry" }));
  expect(await place("Saved").findByText("Following")).toBeVisible();
});

it("says when a change fails and reads the list again", async () => {
  render(page());
  const button = await place("Other").findByRole("button", { name: "Follow" });
  mocks.change.mockResolvedValueOnce({ error: "Unfollow another measurement first." });
  await userEvent.click(button);
  expect(await place("Other").findByRole("alert")).toHaveTextContent("Unfollow another");
  expect(await place("Other").findByRole("button", { name: "Follow" })).toBeVisible();
  // The answer was lost, but the change was saved.
  mocks.change.mockImplementationOnce(async () => {
    accounts.user_one = ["ea-one", "ea-two"];
    throw new Error("lost");
  });
  await userEvent.click(place("Other").getByRole("button"));
  expect(await place("Other").findByRole("button", { name: "Unfollow" })).toBeVisible();
});

it("forgets one account's follows for the next, and on signing out", async () => {
  const { rerender } = render(page());
  await place("Panel").findByText("Following");
  let late: (value: object) => void = () => undefined;
  mocks.change.mockImplementationOnce(() => new Promise((done) => (late = done)));
  await userEvent.click(place("Other").getByRole("button", { name: "Follow" }));
  signIn("user_two");
  rerender(page());
  expect(screen.queryByText("Following")).toBeNull();
  expect(await place("Panel").findByRole("button", { name: "Follow" })).toBeVisible();
  await act(async () => late({ following: ["ea-one", "ea-two"] }));
  expect(screen.queryByText("Following")).toBeNull();
  signIn(null);
  rerender(page());
  expect(screen.queryByText("Following")).toBeNull();
  expect(place("Panel").getByRole("button", { name: "Sign in to follow" })).toBeVisible();
  expect(mocks.list.mock.calls).toEqual([["user_one"], ["user_two"]]);
});

it("uses the list a page already shows", async () => {
  render(
    <Accounts enabled>
      <AccountSession userId="user_one" following={["ea-one"]}>
        Page
      </AccountSession>
    </Accounts>,
  );
  cleanup();
  render(page());
  expect(place("Panel").getByRole("button", { name: "Unfollow" })).toBeVisible();
  expect(mocks.list).not.toHaveBeenCalled();
});

it("offers the device's list only when signed out, and leaves it untouched", async () => {
  deviceStore.addFavourite("One", "station=ea-one");
  const before = localStorage.getItem(SAVED_STORAGE_KEY);
  const { rerender } = render(page());
  await place("Panel").findByText("Following");
  expect(screen.queryByRole("button", { name: /My Rivers|favourite/ })).toBeNull();
  signIn(null, false);
  rerender(page());
  expect(screen.queryByRole("button", { name: /My Rivers/ })).toBeNull();
  signIn(null);
  rerender(page());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Remove from My Rivers" })).toBeVisible(),
  );
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(before);
});

it.each(["follow", "unfollow", "request"] as const)(
  "refuses to %s once another tab has switched account, then shows the right one",
  async (action) => {
    accounts = { user_one: ["ea-one"], user_two: ["ea-one"] };
    const target = action === "follow" ? "ea-two" : "ea-one";
    const both = () => (
      <Accounts enabled>
        <section aria-label="Panel">
          <MeasurementAction action={action === "request" ? action : "follow"} target={target} />
        </section>
        <section aria-label="Other">
          <MeasurementAction action="follow" target="ea-one" />
        </section>
      </Accounts>
    );
    const { rerender } = render(both());
    await place("Other").findByText("Following");
    // Clerk in this tab hasn't noticed yet.
    current = "user_two";
    await userEvent.click(place("Panel").getByRole("button"));
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith(action, target, "user_one");
    expect(await place("Panel").findByText(/Your account changed in another tab/)).toBeVisible();
    expect(screen.queryByText("Following")).toBeNull();
    expect(accounts).toEqual({ user_one: ["ea-one"], user_two: ["ea-one"] });

    signIn("user_two");
    rerender(both());
    expect(await place("Other").findByText("Following")).toBeVisible();
    expect(mocks.list).toHaveBeenLastCalledWith("user_two");
    expect(place("Panel").getByText(/Nothing was saved/)).toBeVisible();
  },
);

it("reads the account page again when Unfollow there is refused", async () => {
  render(
    <Accounts enabled>
      <AccountSession userId="user_one" following={["ea-one"]}>
        <MeasurementAction action="unfollow" target="ea-one" />
      </AccountSession>
    </Accounts>,
  );
  current = "user_two";
  await userEvent.click(screen.getByRole("button", { name: "Unfollow" }));
  expect(await screen.findByText(/Nothing was saved/)).toBeVisible();
  expect(screen.queryByText(/^Saved/)).toBeNull();
  expect(mocks.refresh).toHaveBeenCalled();
});

it("offers the device's list when Clerk is blocked", async () => {
  mocks.clerkStatus = "error";
  signIn(null, false);
  render(page());
  expect(await screen.findByRole("button", { name: "Add to My Rivers" })).toBeVisible();
  expect(mocks.list).not.toHaveBeenCalled();
});
