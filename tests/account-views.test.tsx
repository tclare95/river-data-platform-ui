import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { accountViews } from "@/app/account/view-actions";
import { Accounts, loadClerk } from "@/components/community";
import { MeasurementExplorer } from "@/components/measurement-explorer";
import { SavedPanel } from "@/components/saved-explorer";
import type { ViewRequest } from "@/lib/account-views";
import { deviceStore, SAVED_STORAGE_KEY, viewQuery } from "@/lib/saved";
// Recorded from the RDP Lambda handler. RDP keeps an identical copy (tests/RiverDataPlatform.Tests/fixtures).
import contract from "./fixtures/community-views.json";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), useAuth: vi.fn(), post: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth, clerkClient: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.useAuth,
  useClerk: () => ({}),
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// The Explorer keeps its panels when the map cannot start.
vi.mock("maplibre-gl", () => ({
  Map: class {
    constructor() {
      throw new Error("no WebGL");
    }
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rdp/community", () => ({
  communityConfig: () => ({}),
  communityTransport: () => mocks.post,
}));

type View = { name: string; query: string };
type Sent = {
  subject: string;
  action: string;
  key: string;
  name?: string;
  query?: string;
  version?: number;
};
/** Each account's stored views, with the service's version rule. */
let accounts: Record<string, { version: number; views: View[] }>;
let sent: Sent[];
const stored = (id: string) => (accounts[id] ??= { version: 0, views: [] });
async function service(body: string) {
  const request = JSON.parse(body) as Sent;
  sent.push(request);
  const account = stored(request.subject);
  if (request.action === "views") return Response.json(account);
  if (request.action === "list" || request.action === "follow")
    return Response.json({
      following: request.key ? [{ key: request.key }] : [],
      requests: [],
      review: null,
    });
  if (request.version !== account.version)
    return Response.json({ error: "conflict", ...account }, { status: 409 });
  const { key, name, query } = request;
  const others = account.views.filter((view) => view.name !== key);
  if (request.action === "save-view") {
    if (others.some((view) => view.name.toLowerCase() === name!.toLowerCase()))
      return Response.json({ error: "duplicate" }, { status: 400 });
    const old = account.views.find((view) => view.name === key);
    others.push({ name: name!, query: query ?? old!.query });
  }
  accounts[request.subject] = { version: account.version + 1, views: others };
  return Response.json(accounts[request.subject]);
}

function signIn(userId: string | null) {
  mocks.auth.mockResolvedValue({ userId });
  mocks.useAuth.mockReturnValue({ userId, isLoaded: true });
}
// A signed-in browser, with Clerk already loaded.
beforeAll(loadClerk, 60_000);
beforeEach(() => {
  document.cookie = "__client_uat=1";
});
beforeEach(() => {
  for (const [name, value] of Object.entries({
    VERCEL_ENV: "preview",
    RDP_DATA_MODE: "live",
    RDP_COMMUNITY_URL: "https://community.test/community",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "test",
    CLERK_SECRET_KEY: "test",
  }))
    vi.stubEnv(name, value);
  accounts = {};
  sent = [];
  localStorage.clear();
  window.history.replaceState(null, "", "/?range=30d&a=ea-one");
  mocks.post.mockImplementation(service);
  signIn("user_one");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

const panel = (open = true) => (
  <Accounts enabled>
    <SavedPanel
      open={open}
      viewNote={(query) =>
        query.includes("ea-gone") ? { text: "1 gauge unavailable" } : undefined
      }
      favouriteNote={() => undefined}
      followable={(query) =>
        query === "station=ea-two"
          ? [
              { measurementId: "ea-two-level", label: "Level" },
              { measurementId: "ea-two-flow", label: "Flow" },
            ]
          : []
      }
      onOpenView={vi.fn()}
      onOpenFavourite={vi.fn()}
    />
  </Accounts>
);
const accountList = () => screen.findByRole("region", { name: "Account views" });
async function save(name: string) {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "View name" }), name);
  await user.click(screen.getByRole("button", { name: "Save view" }));
}
const actions = () => sent.map(({ action }) => action);

it("sends and reads exactly what the service recorded", async () => {
  for (const { step, request, status, response } of contract) {
    if (!["views", "save-view", "delete-view"].includes(request.action)) continue;
    const { subject, verified, ...change } = request;
    signIn(subject);
    mocks.post.mockReset().mockResolvedValue(Response.json(response, { status }));
    const result = await accountViews(subject, change as ViewRequest);
    if (step === "no version") {
      expect(result).toEqual({ error: "Invalid view." });
      expect(mocks.post).not.toHaveBeenCalled();
      continue;
    }
    expect(JSON.parse(mocks.post.mock.calls[0][0])).toEqual({ subject, verified, ...change });
    if (status === 200) expect(result).toEqual({ saved: response });
    else expect(result).toMatchObject({ code: (response as { error: string }).error });
    if (status === 409) {
      const { version, views } = response as { version: number; views: View[] };
      expect(result).toMatchObject({ current: { version, views } });
    }
  }
});

it("refuses anonymous, impersonated and switched sessions before calling the service", async () => {
  const read: ViewRequest = { action: "views", key: "" };
  signIn(null);
  expect(await accountViews("user_one", read)).toEqual({ error: "Sign in to continue." });
  mocks.auth.mockResolvedValue({ userId: "user_one", actor: { sub: "user_two" } });
  expect(await accountViews("user_one", read)).toEqual({ error: "Sign in to continue." });
  signIn("user_two");
  expect(await accountViews("user_one", read)).toHaveProperty("error");
  expect(await accountViews("user_two", { action: "delete", key: "" } as never)).toEqual({
    error: "Invalid view.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("loads only when the panel opens, then saves, renames and removes", async () => {
  accounts.user_one = { version: 4, views: [{ name: "Old", query: "range=7d&a=ea-gone" }] };
  const { rerender } = render(panel(false));
  await act(async () => {});
  expect(sent).toEqual([]);
  rerender(panel());
  const list = within(await accountList());
  expect(list.getByText("1 gauge unavailable")).toBeVisible();
  await save("Trent");
  expect(await screen.findByText("View saved to your account")).toBeVisible();
  expect(stored("user_one").views[1]).toEqual({ name: "Trent", query: "range=30d&a=ea-one" });
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBeNull();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rename Trent" }));
  const input = screen.getByRole("textbox", { name: "New name for Trent" });
  await user.clear(input);
  await user.type(input, "Dove{Enter}");
  expect(await screen.findByRole("button", { name: "Dove" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Remove Old" }));
  expect(await screen.findByText("View removed")).toBeVisible();
  expect(stored("user_one").views.map(({ name }) => name)).toEqual(["Dove"]);
});

it("repeats a save after another device's change, but never overrides a changed view", async () => {
  accounts.user_one = { version: 1, views: [{ name: "Mine", query: "range=7d" }] };
  render(panel());
  await accountList();
  accounts.user_one = {
    version: 3,
    views: [
      { name: "Mine", query: "range=24h" },
      { name: "Phone", query: "range=7d" },
    ],
  };
  await userEvent.click(screen.getByRole("button", { name: "Remove Mine" }));
  expect(await screen.findByText(/changed on another device/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Phone" })).toBeVisible();
  expect(stored("user_one").views).toHaveLength(2);

  stored("user_one").version = 9;
  await save("Laptop");
  expect(await screen.findByText("View saved to your account")).toBeVisible();
  expect(stored("user_one").views.map(({ name }) => name)).toEqual(["Mine", "Phone", "Laptop"]);
});

it("recognises a save whose answer was lost", async () => {
  render(panel());
  await accountList();
  mocks.post.mockImplementationOnce(async (body) => {
    await service(body);
    throw new Error("arn:aws:private-detail");
  });
  await save("Trent");
  expect(await screen.findByText(/Couldn’t save to your account/)).toBeVisible();
  // The name stays, so saving again is one click.
  await userEvent.click(screen.getByRole("button", { name: "Save view" }));
  expect(await screen.findByText("View saved to your account")).toBeVisible();
  expect(stored("user_one").views).toHaveLength(1);
});

it("shows a failed save and can keep it on this device", async () => {
  render(panel());
  await accountList();
  mocks.post.mockRejectedValue(new Error("down"));
  await save("Trent");
  await userEvent.click(await screen.findByRole("button", { name: "Save on this device" }));
  expect(screen.getByText("View saved on this device only")).toBeVisible();
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toContain("Trent");
});

it("keeps this device's views usable when the account can't load, and retries", async () => {
  deviceStore.addView("Local", "range=7d");
  mocks.post.mockRejectedValueOnce(new Error("down"));
  render(panel());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your account’s views are unavailable",
  );
  expect(screen.getByRole("button", { name: "Local" })).toBeVisible();
  await save("Second");
  expect(screen.getByText("View saved on this device only")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await accountList();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("adds this browser's views only when asked and keeps them here", async () => {
  deviceStore.addView("Trent", "range=7d&a=ea-one");
  deviceStore.addView("Same", "range=7d");
  deviceStore.addView("Taken", "range=24h");
  accounts.user_one = {
    version: 2,
    views: [
      { name: "same", query: viewQuery("range=7d") },
      { name: "Taken", query: "range=30d" },
    ],
  };
  const before = localStorage.getItem(SAVED_STORAGE_KEY);
  render(panel());
  const add = await screen.findByRole("button", { name: "Add 2 views from this browser" });
  expect(actions()).toEqual(["views"]);
  await userEvent.click(add);
  expect(
    await screen.findByText(
      "1 added to your account. 1 still on this device only. Another view has that name.",
    ),
  ).toBeVisible();
  expect(stored("user_one").views.map(({ name }) => name)).toEqual(["same", "Taken", "Trent"]);
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBe(before);
});

it("offers each measurement of a favourite and says when none can be followed", async () => {
  deviceStore.addFavourite("Two", "station=ea-two");
  deviceStore.addFavourite("Rain", "station=nrw-rain");
  render(panel());
  await accountList();
  expect(screen.getByText("Can’t be followed. Stays on this device.")).toBeVisible();
  expect(actions().toSorted()).toEqual(["list", "views"]);
  const flow = within(screen.getByRole("group", { name: "Two Flow" }));
  await userEvent.click(await flow.findByRole("button", { name: "Follow" }));
  expect(await flow.findByRole("button", { name: "Unfollow" })).toBeVisible();
  expect(sent.at(-1)).toMatchObject({ action: "follow", key: "ea-two-flow" });
});

it("never shows one account's views to the next or after signing out", async () => {
  accounts.user_one = { version: 1, views: [{ name: "Private", query: "range=7d" }] };
  const { rerender } = render(panel());
  await screen.findByRole("button", { name: "Private" });
  // A second read for the first account is still running when the account changes.
  let finish: (response: Response) => void = () => undefined;
  mocks.post.mockImplementationOnce(() => new Promise<Response>((done) => (finish = done)));
  rerender(panel(false));
  rerender(panel());
  await act(async () => {});
  signIn("user_two");
  rerender(panel());
  expect(screen.queryByText("Private")).toBeNull();
  await act(async () => finish(Response.json(accounts.user_one)));
  await accountList();
  expect(screen.queryByText("Private")).toBeNull();
  signIn(null);
  rerender(panel());
  expect(screen.queryByRole("region", { name: "Account views" })).toBeNull();
  expect(screen.getByText("Saved in this browser on this device only")).toBeVisible();
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toBeNull();
});

it("works as before when signed out or with a service that has no account views", async () => {
  deviceStore.addView("Local", "range=7d");
  mocks.post.mockResolvedValue(Response.json({ error: "invalid" }, { status: 400 }));
  const { rerender } = render(panel());
  expect(await screen.findByRole("region", { name: "Views" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  await save("Second");
  expect(screen.getByRole("button", { name: "Second" })).toBeVisible();
  mocks.post.mockClear();
  signIn(null);
  rerender(panel());
  expect(screen.getByRole("button", { name: "Local" })).toBeVisible();
  expect(mocks.post).not.toHaveBeenCalled();
});

it("keeps the view that failed, even after the Explorer has moved on", async () => {
  render(panel());
  await accountList();
  mocks.post.mockRejectedValue(new Error("down"));
  await save("Trent");
  const keep = await screen.findByRole("button", { name: "Save on this device" });
  window.history.replaceState(null, "", "/?range=24h&a=ea-other");
  await userEvent.click(keep);
  expect(localStorage.getItem(SAVED_STORAGE_KEY)).toContain("a=ea-one");
  expect(document.body).not.toHaveFocus();
});

it("scrolls each message into view", async () => {
  const scroll = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", { value: scroll, configurable: true });
  try {
    accounts.user_one = { version: 1, views: [{ name: "Mine", query: "range=7d" }] };
    render(panel());
    await accountList();
    expect(scroll).not.toHaveBeenCalled();
    accounts.user_one = { version: 2, views: [{ name: "Mine", query: "range=24h" }] };
    await userEvent.click(screen.getByRole("button", { name: "Remove Mine" }));
    const message = await screen.findByText(/changed on another device/);
    expect(scroll.mock.contexts).toContain(message);
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("keeps focus in the panel after adding views and after Retry", async () => {
  deviceStore.addView("Local", "range=7d");
  mocks.post.mockRejectedValueOnce(new Error("down"));
  render(panel());
  await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await accountList();
  expect(document.body).not.toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "Add 1 view from this browser" }));
  await screen.findByText("1 added to your account.");
  expect(document.body).not.toHaveFocus();
});

it("keeps a name typed while a save runs", async () => {
  render(panel());
  await accountList();
  let go = () => {};
  mocks.post.mockImplementationOnce(async (body) => {
    await new Promise<void>((resolve) => (go = resolve));
    return service(body);
  });
  await save("One");
  const input = screen.getByRole("textbox", { name: "View name" });
  await userEvent.clear(input);
  await userEvent.type(input, "Second");
  await act(async () => go());
  await screen.findByText("View saved to your account");
  expect(input).toHaveValue("Second");
});

it("does not claim to remove a view that another device renamed", async () => {
  accounts.user_one = { version: 1, views: [{ name: "Mine", query: "range=7d" }] };
  render(panel());
  await accountList();
  accounts.user_one = { version: 2, views: [{ name: "Renamed", query: "range=7d" }] };
  await userEvent.click(screen.getByRole("button", { name: "Remove Mine" }));
  expect(await screen.findByText(/changed on another device/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Renamed" })).toBeVisible();
});

it("can save on this device while the account loads and keeps a half-typed name", async () => {
  let finish = () => {};
  mocks.post.mockImplementationOnce(async (body) => {
    await new Promise<void>((resolve) => (finish = resolve));
    return service(body);
  });
  render(panel());
  await save("Early");
  expect(screen.getByText("View saved on this device only")).toBeVisible();
  await userEvent.type(screen.getByRole("textbox", { name: "View name" }), "Half");
  await act(async () => finish());
  await accountList();
  expect(screen.getByRole("textbox", { name: "View name" })).toHaveValue("Half");
  expect(screen.getByRole("button", { name: "Add 1 view from this browser" })).toBeVisible();
});

it("clears an opened view's name on sign-out and makes no claim without a catalogue", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
  deviceStore.addFavourite("Two", "station=ea-two");
  accounts.user_one = { version: 1, views: [{ name: "Private", query: "range=7d" }] };
  const explorer = () => (
    <Accounts enabled>
      <MeasurementExplorer items={[]} catalogueUnavailable />
    </Accounts>
  );
  const { rerender } = render(explorer());
  await userEvent.click(await screen.findByRole("button", { name: "Saved" }));
  await userEvent.click(await screen.findByRole("button", { name: "Private" }));
  expect(await screen.findByText("Private opened")).toBeInTheDocument();
  expect(screen.queryByText(/Can’t be followed/)).toBeNull();
  signIn(null);
  rerender(explorer());
  expect(screen.queryByText(/Private/)).toBeNull();
  vi.unstubAllGlobals();
});
