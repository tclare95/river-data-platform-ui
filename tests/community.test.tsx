import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { community } from "@/lib/community";
import { Accounts, MeasurementAction } from "@/components/community";
import AccountPage from "@/app/account/page";

const mocks = vi.hoisted(() => ({ session: vi.fn(), getUser: vi.fn(), fetch: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.session,
  clerkClient: async () => ({ users: { getUser: mocks.getUser } }),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.session,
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
