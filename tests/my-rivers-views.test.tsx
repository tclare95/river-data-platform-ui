import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Accounts, loadClerk } from "@/components/community";
import { SavedViews } from "@/components/my-rivers/saved-views";
import type { ViewsResult } from "@/lib/account-views";
import { SAVED_STORAGE_KEY } from "@/lib/saved";

const mocks = vi.hoisted(() => ({ session: vi.fn(), views: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.session,
  useClerk: () => ({}),
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/account/actions", () => ({}));
vi.mock("@/app/account/view-actions", () => ({ accountViews: mocks.views }));

const answer = (...names: string[]): ViewsResult => ({
  saved: { version: 1, views: names.map((name) => ({ name, query: "range=7d&a=ea-one" })) },
});
const tab = () => (
  <Accounts enabled>
    <SavedViews gauges={[]} />
  </Accounts>
);
const signIn = (userId: string | null) => mocks.session.mockReturnValue({ userId, isLoaded: true });
const device = JSON.stringify({
  version: 1,
  views: [{ name: "Device view", query: "range=7d&b=ea-two" }],
  favourites: [],
});

// A signed-in browser, with Clerk already loaded.
beforeAll(loadClerk, 60_000);
beforeEach(() => {
  document.cookie = "__client_uat=1";
});
beforeEach(() => {
  localStorage.setItem(SAVED_STORAGE_KEY, device);
  signIn("user_one");
});
afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

it("lists account views apart from this device's, and copies neither", async () => {
  mocks.views.mockResolvedValue(answer("Account view"));
  render(tab());
  expect(screen.getByText("Loading account views…")).toBeVisible();
  const link = await screen.findByRole("link", { name: "Account view" });
  expect(link).toHaveAttribute("href", expect.stringContaining("a=ea-one"));
  const account = within(screen.getByRole("region", { name: "Account views" }));
  expect(account.queryByText("Device view")).toBeNull();
  const local = within(screen.getByRole("region", { name: "Saved views on this device" }));
  expect(local.getAllByRole("link")).toHaveLength(1);
  expect(mocks.views).toHaveBeenCalledExactlyOnceWith("user_one", { action: "views", key: "" });
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(device);
});

it("keeps this device's views when the account's fail, and tries again", async () => {
  mocks.views.mockResolvedValueOnce({ error: "Your account’s views are unavailable." });
  render(tab());
  expect(await screen.findByRole("alert")).toHaveTextContent("views are unavailable");
  expect(screen.getByRole("link", { name: "Device view" })).toBeVisible();
  mocks.views.mockResolvedValueOnce(answer("Account view"));
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("link", { name: "Account view" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("heading", { name: "Account views" })).toHaveFocus();
});

it("never shows one account's views to the next, even when they arrive late", async () => {
  mocks.views.mockResolvedValueOnce(answer("First account"));
  const { rerender } = render(tab());
  await screen.findByRole("link", { name: "First account" });
  let finish!: (result: ViewsResult) => void;
  mocks.views.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  signIn("user_two");
  rerender(tab());
  expect(screen.queryByText("First account")).toBeNull();
  signIn(null);
  rerender(tab());
  await act(async () => finish(answer("Second account")));
  expect(screen.queryByText("Second account")).toBeNull();
  expect(screen.queryByRole("region", { name: "Account views" })).toBeNull();
  expect(screen.getByRole("link", { name: "Device view" })).toBeVisible();
});

it("adds nothing for an empty account, an older service or a signed-out visitor", async () => {
  for (const result of [answer(), { error: "Unavailable", code: "invalid" }]) {
    mocks.views.mockResolvedValueOnce(result);
    const { unmount } = render(tab());
    await waitFor(() => expect(screen.queryByText("Loading account views…")).toBeNull());
    expect(screen.queryByRole("region", { name: "Account views" })).toBeNull();
    unmount();
  }
  signIn(null);
  render(tab());
  expect(mocks.views).toHaveBeenCalledTimes(2);
});
