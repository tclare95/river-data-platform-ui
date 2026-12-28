import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MyRiversPage from "@/app/my-rivers/page";

const mocks = vi.hoisted(() => ({ session: vi.fn(), refresh: vi.fn(), followed: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({ useAuth: mocks.session }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("@/app/account/actions", () => ({}));
vi.mock("@/lib/rdp/server", () => ({ getRdpMode: () => "live" }));
vi.mock("@/lib/followed", () => ({ loadFollowed: mocks.followed }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("hides one account's gauges once another tab signs out or switches account", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => undefined)),
  );
  mocks.followed.mockResolvedValue({
    source: "account",
    userId: "user_one",
    follows: [{ key: "ea-a", label: "Private gauge", measurementId: "ea-a", status: "published" }],
  });
  // Rendered by the server for user_one, then kept by an open tab.
  const page = await MyRiversPage();
  mocks.session.mockReturnValue({ userId: "user_one", isLoaded: true });
  render(page);
  expect(screen.getByText("Private gauge")).toBeVisible();
  expect(mocks.refresh).not.toHaveBeenCalled();
  for (const [index, userId] of [null, "user_two"].entries()) {
    mocks.session.mockReturnValue({ userId, isLoaded: true });
    // The mocked session can't notify the page, so the same server result is rendered again.
    cleanup();
    render(page);
    expect(screen.queryByText("Private gauge")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Your account changed");
    expect(mocks.refresh).toHaveBeenCalledTimes(index + 1);
  }
});
