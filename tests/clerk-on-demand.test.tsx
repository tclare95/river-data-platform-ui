import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { useEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  openSignIn: vi.fn(),
  status: "ready",
  follows: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.auth,
  useClerk: () => ({ openSignIn: mocks.openSignIn, status: mocks.status }),
  UserButton: () => <button>Account menu</button>,
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/app/account/actions", () => ({ accountFollows: mocks.follows }));

const clearCookies = () => {
  for (const name of ["__client_uat", "__client_uat_abc"]) document.cookie = `${name}=; max-age=0`;
};
const mounted = vi.fn();
function Page() {
  useEffect(() => mounted(), []);
  return <p>Map</p>;
}
/** A fresh module each time, so nothing is loaded yet. */
async function open() {
  const { AccountNav, Accounts, MeasurementAction } = await import("@/components/community");
  return render(
    <Accounts enabled>
      <AccountNav />
      <MeasurementAction action="follow" target="ea-one" />
      <Page />
    </Accounts>,
  );
}
// The first load can outlast a test, so load everything once first. Each test then gets fresh copies quickly.
beforeAll(async () => {
  await import("@/components/saved-explorer");
  await (await import("@/components/community")).loadClerk();
}, 60_000);
beforeEach(() => {
  vi.resetModules();
  mocks.status = "ready";
  mocks.auth.mockReturnValue({ isLoaded: true, userId: null });
  mocks.follows.mockResolvedValue({ following: [] });
});
afterEach(() => {
  clearCookies();
  window.history.replaceState(null, "", "/");
  vi.resetAllMocks();
});

it("doesn't offer My Rivers to a signed-in person while Clerk loads", async () => {
  document.cookie = "__client_uat=1700000000";
  mocks.auth.mockReturnValue({ isLoaded: true, userId: "user_1" });
  const { Accounts } = await import("@/components/community");
  const { FavouriteButton } = await import("@/components/saved-explorer");
  render(
    <Accounts enabled>
      <FavouriteButton name="One" queries={["station=one"]} />
    </Accounts>,
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  await waitFor(() => expect(mocks.auth).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it.each(["", "__client_uat=0", "__client_uat_abc=0"])(
  "never loads Clerk for signed-out browsing (%j)",
  async (cookie) => {
    if (cookie) document.cookie = cookie;
    await open();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sign in to follow" })).toBeVisible();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.follows).not.toHaveBeenCalled();
  },
);

it("opens sign-in on request without resetting the page, then again after it is closed", async () => {
  await open();
  const button = screen.getByRole("button", { name: "Sign in to follow" });
  await userEvent.click(button);
  await waitFor(() => expect(mocks.openSignIn).toHaveBeenCalledTimes(1));
  await userEvent.click(await screen.findByRole("button", { name: "Sign in to follow" }));
  expect(mocks.openSignIn).toHaveBeenCalledTimes(2);
  expect(mounted).toHaveBeenCalledTimes(1);
});

it.each(["__client_uat=1790000000", "__client_uat_abc=1790000000"])(
  "loads Clerk for a signed-in browser (%s)",
  async (cookie) => {
    document.cookie = cookie;
    mocks.auth.mockReturnValue({ isLoaded: true, userId: "user_one" });
    await open();
    expect(await screen.findByRole("button", { name: "Account menu" })).toBeVisible();
    expect(screen.getByRole("link", { name: "My measurements" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Follow" })).toBeVisible();
    expect(mocks.openSignIn).not.toHaveBeenCalled();
    expect(mounted).toHaveBeenCalledTimes(1);
  },
);

it("notices a sign-in from another tab", async () => {
  await open();
  mocks.auth.mockReturnValue({ isLoaded: true, userId: "user_one" });
  document.cookie = "__client_uat=1790000000";
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(await screen.findByRole("button", { name: "Account menu" })).toBeVisible();
});

it("loads Clerk on the way back from an unfinished sign-in", async () => {
  window.history.replaceState(null, "", "/?__clerk_modal_state=e30");
  await open();
  await waitFor(() => expect(mocks.auth).toHaveBeenCalled());
});

it("says when sign-in can't load", async () => {
  mocks.status = "error";
  mocks.auth.mockReturnValue({ isLoaded: false });
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in didn’t load.");
  expect(screen.getByRole("button", { name: "Sign in to follow" })).toBeVisible();
});

it("keeps Clerk's browser code behind one on-demand import", () => {
  const src = join(__dirname, "../src");
  const importers = (pattern: RegExp) =>
    readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && pattern.test(readFileSync(join(src, file), "utf8")))
      .map((file) => file.replaceAll("\\", "/"));
  expect(importers(/from "@clerk\/(?!nextjs\/server")/)).toEqual(["components/clerk-session.tsx"]);
  expect(importers(/from "[^"]*clerk-session"/)).toEqual([]);
});
