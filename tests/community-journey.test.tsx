import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { accountFollows, changeMeasurement, deleteMyAccount } from "@/app/account/actions";
import AccountPage from "@/app/account/page";
import { Accounts, loadClerk } from "@/components/community";
import { community, type CommunityAction } from "@/lib/community";
import { parseInventoryPage } from "@/lib/rdp/inventory";
// Recorded from the RDP Lambda handler. RDP keeps an identical copy (tests/RiverDataPlatform.Tests/fixtures).
import journey from "./fixtures/community-journey.json";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  useAuth: vi.fn(),
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: mocks.getUser, deleteUser: mocks.deleteUser } }),
  reverificationError: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: mocks.useAuth,
  useClerk: () => ({ signOut: vi.fn() }),
  useReverification: (call: unknown) => call,
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("@/lib/rdp/community", () => ({
  communityConfig: () => ({}),
  communityTransport: () => mocks.post,
}));

const settings = {
  VERCEL_ENV: "preview",
  RDP_DATA_MODE: "live",
  RDP_COMMUNITY_URL: "https://community.test/community",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "test",
  CLERK_SECRET_KEY: "test",
};
function signIn(userId: string, verified = true) {
  mocks.auth.mockResolvedValue({ userId, has: () => true });
  mocks.useAuth.mockReturnValue({ userId, isLoaded: true, isSignedIn: true });
  mocks.getUser.mockResolvedValue({
    id: userId,
    primaryEmailAddress: { verification: { status: verified ? "verified" : "unverified" } },
  });
}
// A signed-in browser, with Clerk already loaded.
beforeAll(loadClerk, 60_000);
beforeEach(() => {
  document.cookie = "__client_uat=1";
});
beforeEach(() => {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  signIn("user_one");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

const step = (name: string) => journey.find((entry) => entry.step === name)!;
async function play(name: string) {
  const { request, response, status } = step(name);
  signIn(request.subject, request.verified);
  mocks.post.mockReset().mockImplementation(async () => Response.json(response, { status }));
  cleanup();
  if (request.action === "list") {
    render(<Accounts enabled>{await AccountPage()}</Accounts>);
    return;
  }
  if (request.action === "delete") return deleteMyAccount(request.subject);
  return changeMeasurement(request.action as CommunityAction, request.key, request.subject);
}

describe("recorded community journey", () => {
  it("sends exactly the requests the service was tested with", async () => {
    for (const { step: name, request } of journey) {
      await play(name);
      if (name === "unverified request") expect(mocks.post).not.toHaveBeenCalled();
      else {
        // Deletion repeats its call once the identity is gone.
        expect(mocks.post).toHaveBeenCalledTimes(request.action === "delete" ? 2 : 1);
        for (const [body] of mocks.post.mock.calls) expect(JSON.parse(body)).toEqual(request);
      }
    }
  });

  it("derives the request key the service resolves", () => {
    const measure = {
      providerMeasureId: "4131-level-stage-i-15_min-mASD",
      parameter: "level",
      qualifier: "Stage",
      support: "supported",
      rdp: { status: "not_published" },
    };
    const { stations } = parseInventoryPage(
      {
        mode: "area",
        view: "consumer",
        complete: false,
        continuation: null,
        coverage: [{ providerId: "environment-agency", status: "fresh" }],
        stations: [
          {
            key: "environment-agency:4131",
            providerId: "environment-agency",
            referenceStatus: "unique",
            relationship: "within_bounding_box",
            location: {
              status: "verified",
              crs: "EPSG:4326",
              longitude: -1.56,
              latitude: 52.85,
              precisionMetres: 10,
            },
            watercourse: {},
            measures: [measure],
          },
        ],
      },
      [-2, 52, -1, 53],
    );
    expect(stations[0].measures[0].requestKey).toBe(step("request").request.key);
  });

  it("shows the requester each decision and links only published data", async () => {
    for (const [name, text] of [
      ["approved", "Approved · awaiting collection"],
      ["registered", "Approved · awaiting collection"],
      ["selected", "Awaiting publication"],
      ["withdrawn request", "Awaiting publication"],
    ]) {
      await play(name);
      expect(screen.getByText(text)).toBeVisible();
      expect(screen.queryByRole("link", { name: /Willington/ })).toBeNull();
      expect(screen.queryByText("Review requests")).toBeNull();
    }
    await play("published");
    expect(screen.getByRole("link", { name: "Willington · level (mASD)" })).toHaveAttribute(
      "href",
      "/measurements/ea-willington-level",
    );
  });

  it("keeps a withdrawn follow removable without a link", async () => {
    await play("withdrawn follow");
    expect(screen.getByText("No longer published")).toBeVisible();
    expect(screen.queryByRole("link", { name: /willington/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Unfollow" })).toBeVisible();
    expect(await play("follow before publication")).toEqual({
      error: "This measurement is no longer published.",
    });
  });

  it("deletes one account and keeps a request other people joined", async () => {
    expect(await play("delete account")).toEqual({ deleted: true });
    expect(mocks.deleteUser).toHaveBeenCalledWith(step("delete account").request.subject);
    await play("deleted account");
    expect(screen.getByText("No requests yet.")).toBeVisible();
    await play("joined request after deletion");
    expect(screen.getByText("Awaiting publication")).toBeVisible();
  });

  it("shows review controls to the reviewer only", async () => {
    await play("review queue");
    expect(screen.getByText(/environment-agency \/ 4131-level-stage-i-15_min-mASD/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
    expect(await play("unauthorised review")).toEqual({
      error: "You don’t have permission to review requests.",
    });
    await play("other account");
    expect(screen.queryByText(/Willington/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("session boundary", () => {
  it.each(["list", "delete", "backfill", "__proto__"])("refuses the action %s", async (action) => {
    expect(await changeMeasurement(action as CommunityAction, "ea-one", "user_one")).toHaveProperty(
      "error",
    );
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each(["follow", "unfollow", "request", "approve", "reject"] as const)(
    "refuses to %s for an account other than the one shown",
    async (action) => {
      signIn("user_two");
      expect(await changeMeasurement(action, "ea-one", "user_one")).toMatchObject({
        switched: true,
      });
      expect(await changeMeasurement(action, "ea-one", undefined as never)).toHaveProperty("error");
      expect(await accountFollows("user_one")).toHaveProperty("error");
      expect(mocks.post).not.toHaveBeenCalled();
    },
  );

  it.each(["", "../ea-one", "a".repeat(129), { key: "ea-one" }])(
    "refuses the target %j",
    async (key) => {
      expect(await changeMeasurement("follow", key as string, "user_one")).toHaveProperty("error");
      expect(mocks.post).not.toHaveBeenCalled();
    },
  );

  it("refuses impersonated sessions and a mismatched Clerk user", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_one", actor: { sub: "user_two" } });
    expect(await community("list")).toEqual({ error: "Sign in to continue." });
    signIn("user_two");
    mocks.auth.mockResolvedValue({ userId: "user_one" });
    expect(await community("request", "key")).toHaveProperty("error");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each(Object.keys(settings).filter((name) => name !== "VERCEL_ENV"))(
    "stays off without %s",
    async (name) => {
      vi.stubEnv(name, "");
      expect(await community("list")).toEqual({ error: "Your measurements are unavailable." });
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.post).not.toHaveBeenCalled();
    },
  );

  it("needs the shared secret outside Vercel", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("RDP_COMMUNITY_SECRET", "");
    expect(await community("list")).toEqual({ error: "Your measurements are unavailable." });
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it("redacts Clerk, transport and service failures", async () => {
    const generic = { error: "Your measurements are unavailable." };
    mocks.auth.mockRejectedValue(new Error("private-detail"));
    expect(await community("list")).toEqual(generic);
    signIn("user_one");
    mocks.post.mockRejectedValue(new Error("arn:aws:private-detail"));
    expect(await community("list")).toEqual(generic);
    for (const [body, status] of [
      [{ error: "private-detail" }, 503],
      [{ error: "constructor" }, 500],
      [{ Reason: "ConcurrentInvocationLimitExceeded" }, 429],
      [{ following: [], requests: [] }, 200],
    ] as const) {
      mocks.post.mockResolvedValue(Response.json(body, { status }));
      expect(await community("list")).toEqual(generic);
    }
  });
});
