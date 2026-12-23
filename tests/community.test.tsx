import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { community } from "@/lib/community";
import { deleteMyAccount } from "@/app/account/actions";
import { Accounts, DeleteAccount, MeasurementAction } from "@/components/community";
import AccountPage from "@/app/account/page";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  signOut: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.session,
  clerkClient: async () => ({ users: { getUser: mocks.getUser, deleteUser: mocks.deleteUser } }),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.session,
  useClerk: () => ({ signOut: mocks.signOut }),
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
  SignInButton: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ connection: vi.fn() }));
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

describe("account deletion", () => {
  const empty = () => Response.json({ following: [], requests: [], review: null });
  async function confirmDeletion() {
    const user = userEvent.setup();
    render(
      <Accounts enabled>
        <DeleteAccount />
      </Accounts>,
    );
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    expect(mocks.fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    return user;
  }

  it("removes community data before the identity, then signs out", async () => {
    mocks.fetch.mockImplementation(async () => {
      expect(mocks.deleteUser).not.toHaveBeenCalled();
      return empty();
    });
    mocks.signOut.mockResolvedValue(undefined);
    await confirmDeletion();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledWith({ redirectUrl: "/" }));
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://community.test/community",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Clerk-Subject": "user_one" }),
        body: JSON.stringify({ action: "delete", key: "" }),
      }),
    );
    expect(mocks.deleteUser.mock.calls).toEqual([["user_one"]]);
  });

  it("keeps the identity when community data can't be removed, and allows a retry", async () => {
    // An older platform release answers "invalid".
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: "invalid" }, { status: 400 }));
    const user = await confirmDeletion();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t delete your account");
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    mocks.fetch.mockResolvedValueOnce(empty());
    mocks.signOut.mockResolvedValue(undefined);
    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
  });

  it("reports a failed identity deletion without details, and accepts one already gone", async () => {
    mocks.fetch.mockImplementation(async () => empty());
    mocks.deleteUser.mockRejectedValueOnce(new Error("private-detail"));
    const failed = await deleteMyAccount();
    expect(failed).toHaveProperty("error", expect.stringContaining("Try again"));
    expect(JSON.stringify(failed)).not.toContain("private-detail");
    mocks.deleteUser.mockRejectedValueOnce(Object.assign(new Error(), { status: 404 }));
    expect(await deleteMyAccount()).toEqual({ deleted: true });
  });

  it.each([{ userId: null }, { userId: "user_one", actor: { sub: "user_two" } }])(
    "refuses the session %j",
    async (session) => {
      mocks.session.mockReturnValue(session);
      expect(await deleteMyAccount()).toEqual({ error: "Sign in to continue." });
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(mocks.deleteUser).not.toHaveBeenCalled();
    },
  );
});
