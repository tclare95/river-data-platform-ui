import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRdpClient, type RdpClient } from "@/lib/rdp/client";
import { RdpError } from "@/lib/rdp/errors";
import { createFixtureTransport } from "@/lib/rdp/fixture";
import type { RdpTransport } from "@/lib/rdp/transport";

let getClient: () => RdpClient;
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/rdp/server", () => ({ getRdpClient: () => getClient() }));
const { default: MeasurementPage } = await import("@/app/measurements/[id]/page");

// Loaded apart from the page. The first load can outlast a query.
await import("@/components/history/history-chart");

const NOW = Date.parse("2026-11-19T12:07:00Z");
type Body = { data: Array<Record<string, unknown>>; meta: Record<string, unknown> };

function useClient(transport: RdpTransport) {
  const client = createRdpClient({
    mode: "fixture",
    transport,
    now: () => NOW,
    // The frozen clock never refills a token bucket.
    ratePerSecond: Number.POSITIVE_INFINITY,
    log: () => undefined,
  });
  getClient = () => client;
}

/** The fixture with its history responses rewritten. */
function withHistory(edit: (body: Body, query: Record<string, string>) => Body | Promise<Body>) {
  const fixture = createFixtureTransport(() => NOW);
  return async (request: Parameters<RdpTransport>[0]) => {
    const body = await fixture(request);
    return request.path.endsWith("/observations")
      ? edit(body as Body, request.query as Record<string, string>)
      : body;
  };
}

async function renderDetail(id: string, query?: string | Record<string, string>) {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const page = await MeasurementPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(typeof query === "string" ? { range: query } : (query ?? {})),
  } as PageProps<"/measurements/[id]">);
  // The history section suspends on its read; an awaited act lets it resolve.
  await act(async () => {
    render(page);
  });
  vi.useRealTimers();
  return screen.getByRole("region", { name: "History" });
}

describe("measurement history on the detail page", () => {
  beforeEach(() => useClient(createFixtureTransport(() => NOW)));

  it.each([
    ["ea-colwick-level", "Observed range and mean"],
    ["ea-stone-rainfall", "Rainfall totals"],
  ])("loads one monthly summary for %s", async (id, name) => {
    const calls: string[] = [];
    useClient(
      withHistory((body, q) => {
        if (q.resolution) calls.push(q.resolution);
        return body;
      }),
    );
    const region = within(await renderDetail(id, "month"));
    expect(await region.findByRole("img", { name })).toBeInTheDocument();
    expect(region.getByText("Period details (36)")).toBeInTheDocument();
    expect(calls).toEqual(["month"]);
  });

  const rejects = (code: ConstructorParameters<typeof RdpError>[0], status: number) => () => {
    throw new RdpError(code, status);
  };
  const edited = (edit: (body: Body) => void) => (body: Body) => {
    edit(body);
    return body;
  };
  it.each<[string, Parameters<typeof withHistory>[0], string]>([
    ["storage failure", rejects("STORAGE_UNAVAILABLE", 503), "Summaries unavailable"],
    ["deadline", rejects("QUERY_TIMEOUT", 504), "Summaries unavailable"],
    ["RDP before resolution existed", rejects("INVALID_QUERY", 400), "Summaries not available yet"],
    ["dense gauge", rejects("SUMMARY_LIMIT_EXCEEDED", 422), "Too many readings for 3 years"],
    [
      "raw page instead of buckets",
      edited((body) => {
        body.data = [{ observedAt: "2026-11-01T00:00:00.0000000Z", value: 1 }];
        delete body.meta.resolution;
      }),
      "Summaries unavailable",
    ],
    ["truncated buckets", edited((body) => void body.data.shift()), "Summaries unavailable"],
    ["other datum", edited((body) => void (body.meta.datum = "AOD")), "Summaries unavailable"],
    [
      "mean outside the observed range",
      edited((body) => void (body.data[3].mean = 99)),
      "Summaries unavailable",
    ],
    [
      "statistics without readings",
      edited((body) => void (body.data[3].reported = body.data[3].eligible = 0)),
      "Summaries unavailable",
    ],
  ])("shows one clear state and no raw fallback after a %s", async (_case, edit, message) => {
    const summaries: string[] = [];
    let longRaw = 0;
    useClient(
      withHistory((body, q) => {
        if (q.resolution) {
          summaries.push(q.resolution);
          return edit(body, q);
        }
        // Recent changes has its own short raw window.
        if (Date.parse(q.to) - Date.parse(q.from) > 8 * 86_400_000) longRaw++;
        return body;
      }),
    );
    const region = within(await renderDetail("ea-colwick-level", "month"));
    // Shown, and announced through the status region where it is not an alert.
    expect((await region.findAllByText(new RegExp(`^${message}`)))[0]).toBeInTheDocument();
    expect(region.queryByRole("img")).not.toBeInTheDocument();
    expect(region.queryByText("No readings in this range")).not.toBeInTheDocument();
    expect(region.getByRole("link", { name: "30 days" })).toBeInTheDocument();
    expect([summaries, longRaw]).toEqual([["month"], 0]);
  });

  it("rejects a rainfall total for an incomplete period", async () => {
    useClient(
      withHistory(
        edited((body) => {
          const { expected } = body.data[5];
          body.data[5].reported = body.data[5].eligible = (expected as number) - 1;
        }),
      ),
    );
    const region = within(await renderDetail("ea-stone-rainfall", "week"));
    expect(await region.findByRole("alert")).toHaveTextContent("Summaries unavailable");
  });

  it("keeps an incomplete rainfall month and reviewed gaps distinct from zero", async () => {
    useClient(
      withHistory(
        edited((body) => {
          Object.assign(body.data[5], { reported: 0, eligible: 0, totalMm: null });
          body.data[6].totalMm = 0;
          body.meta.coverage = {
            status: "partial",
            gaps: [{ from: body.data[5].from, to: body.data[5].to, reason: "not_collected" }],
          };
        }),
      ),
    );
    const region = within(await renderDetail("ea-stone-rainfall", "month"));
    expect(await region.findByText("Partial coverage")).toBeInTheDocument();
    expect(region.getByText(/^Not collected/)).toBeInTheDocument();
    const rows = region.getAllByRole("row", { hidden: true });
    expect(rows[6]).toHaveTextContent(/—.*0 \/ \d+$/);
    expect(rows[7].querySelector("td")).toHaveTextContent(/^0$/);
  });

  it.each(["ea-colwick-level", "ea-stone-rainfall"])(
    "renders %s chart tooltips on the server",
    async (id) => {
      const region = await renderDetail(id, "month");
      const chart = await within(region).findByRole("img");
      // React's server renderer drops a title that has more than one child, which then fails hydration.
      for (const title of chart.querySelectorAll("title")) expect(title.childNodes).toHaveLength(1);
      expect(chart.querySelector("title")).toHaveTextContent(/^\d{4}-\d{2}-01 · /);
    },
  );

  it("marks a sparse period, counts it and gives reviewed gaps in UTC", async () => {
    useClient(
      withHistory(
        edited((body) => {
          Object.assign(body.data[7], { reported: 3, eligible: 3 });
          body.meta.coverage = {
            status: "partial",
            // Midnight UTC is 01:00 in UK summer time.
            gaps: [
              {
                from: "2026-06-01T00:00:00.0000000Z",
                to: "2026-06-02T00:00:00.0000000Z",
                reason: "source_outage",
              },
            ],
          };
        }),
      ),
    );
    const region = await renderDetail("ea-shardlow-level", "month");
    const chart = await within(region).findByRole("img");
    expect(within(region).getByText("1 of 36 periods incomplete")).toBeInTheDocument();
    expect(chart.querySelectorAll("[data-incomplete]")).toHaveLength(1);
    expect(chart.querySelectorAll("title")[7]).toHaveTextContent(/ · 3 of 2,\d{3} readings$/);
    expect(within(region).getByText(/^Source outage/)).toHaveTextContent(
      "1 Jun 2026, 00:00 – 2 Jun 2026, 00:00 UTC",
    );
  });

  it("shows no readings only when RDP answered and stored nothing", async () => {
    const region = within(await renderDetail("ea-kegworth-level", "month"));
    expect(await region.findByText("No readings in this range")).toBeInTheDocument();
    expect(region.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows recent changes alongside the latest reading and the longer history", async () => {
    await renderDetail("ea-shardlow-level");
    const latest = screen.getByRole("region", { name: "Latest reading" });
    expect(latest).toHaveTextContent("Recent");
    const summary = screen.getByRole("region", { name: "Recent changes" });
    expect(await within(summary).findByText(/^1 h to \d\d:\d\d$/)).toBeInTheDocument();
    expect(
      within(summary).getByText(/^Minimum, 24 h to \d\d:\d\d$/).nextElementSibling,
    ).toHaveTextContent("mASD");
    expect(within(summary).getByText("Recent rate").nextElementSibling).toHaveTextContent("m/h");
    expect(within(summary).getByRole("img", { name: /24 hours to \d\d:\d\d/ })).toBeInTheDocument();
  });

  it("charts every reading across pages for 30 days, with a table and honest coverage", async () => {
    const history = await renderDetail("ea-colwick-level", "30d");
    expect(await within(history).findByRole("img", { name: /^Water level/ })).toBeInTheDocument();
    const nav = within(history).getByRole("navigation", { name: "History range" });
    expect(within(nav).getByRole("link", { name: "30 days" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(within(nav).getByRole("link", { name: "7 days" })).not.toHaveAttribute("aria-current");
    // 30 days of 15-minute readings minus the fixture's weekly three-hour gaps: more than one 2,000-row page.
    const summary = within(history).getByText(/^Readings table \(/);
    const count = Number(summary.textContent!.replace(/\D/g, ""));
    expect(count).toBeGreaterThan(2000);
    expect(count).toBeLessThan(30 * 96);
    expect(history).toHaveTextContent(/\d+ gaps in readings/);
    expect(history).toHaveTextContent("Coverage unverified");
    expect(history).not.toHaveTextContent(/verified complete for this period/);
    expect(history).toHaveTextContent(/Retrieved/);
    expect(document.getElementById("history-status")).toHaveTextContent(
      "Showing 30 days of history",
    );
  });

  it("links to a comparison with another measurement at the station", async () => {
    await renderDetail("ea-shardlow-level", "30d");
    expect(screen.getByRole("link", { name: "Compare" })).toHaveAttribute(
      "href",
      "/compare?a=ea-shardlow-level&b=ea-shardlow-flow&range=30d",
    );
  });

  it("defaults to 7 days for a missing or unsupported range", async () => {
    const history = await renderDetail("ea-shardlow-level", "365d");
    await within(history).findByRole("img");
    expect(within(history).getByRole("link", { name: "7 days" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("shows nothing rather than a partial history when a later page fails", async () => {
    useClient(
      withHistory((body, query) => {
        if (query.cursor) throw new RdpError("ARCHIVE_INTEGRITY", 503);
        return body;
      }),
    );
    const history = await renderDetail("ea-shardlow-level", "30d");
    const alert = await within(history).findByRole("alert");
    expect(alert).toHaveTextContent("History unavailable");
    expect(within(history).queryByRole("img")).toBeNull();
    expect(within(history).queryByRole("table")).toBeNull();
    expect(within(history).getByRole("link", { name: "Retry" })).toHaveAttribute(
      "href",
      "/measurements/ea-shardlow-level?range=30d",
    );
  });

  it("refuses to truncate a window that needs too many pages", async () => {
    useClient(
      withHistory((body, query) => {
        // Every page holds one new row and always continues.
        const offset = query.cursor
          ? (JSON.parse(Buffer.from(query.cursor, "base64url").toString()) as { fixture: number })
              .fixture
          : 0;
        const next = Buffer.from(JSON.stringify({ fixture: offset + 1 })).toString("base64url");
        return { ...body, meta: { ...body.meta, nextCursor: next }, data: body.data.slice(0, 1) };
      }),
    );
    const history = await renderDetail("ea-shardlow-level");
    expect(
      await within(history).findByText("Too many readings for 7 days", { ignore: "[role=status]" }),
    ).toBeVisible();
    expect(within(history).queryByRole("img")).toBeNull();
  });

  it("says when a window has no readings, keeping coverage unknown", async () => {
    useClient(withHistory((body) => ({ ...body, data: [] })));
    const history = await renderDetail("ea-shardlow-level");
    await within(history).findAllByText("No readings in the last 7 days");
    // The persistent live region announces the loaded state; the empty state shows it.
    expect(document.getElementById("history-status")).toHaveTextContent(
      "No readings in the last 7 days",
    );
    expect(
      within(history).getByText("No readings in the last 7 days", { selector: "p.font-medium" }),
    ).toBeVisible();
    expect(history).toHaveTextContent("Coverage unverified");
  });

  it("lists known gaps by reason for partial coverage", async () => {
    useClient(
      withHistory((body) => ({
        ...body,
        meta: {
          ...body.meta,
          coverage: {
            status: "partial",
            gaps: [
              {
                from: "2026-11-15T00:00:00Z",
                to: "2026-11-15T06:00:00Z",
                reason: "source_outage",
              },
            ],
          },
        },
      })),
    );
    const history = await renderDetail("ea-shardlow-level");
    await within(history).findByRole("img");
    expect(history).toHaveTextContent("Partial coverage");
    expect(within(history).getByText(/^Source outage:/)).toBeVisible();
  });

  it("only says complete when RDP verifies coverage", async () => {
    useClient(
      withHistory((body) => ({
        ...body,
        meta: { ...body.meta, coverage: { status: "complete", gaps: [] } },
      })),
    );
    const history = await renderDetail("ea-shardlow-level");
    expect(await within(history).findByText("Complete coverage")).toBeVisible();
  });

  it("shows original readings in the table: negative values, corrections and storage time", async () => {
    useClient(
      withHistory((body) => ({
        ...body,
        data: body.data.map((row, index, rows) =>
          index === rows.length - 1 ? { ...row, value: -0.125, revision: 3 } : row,
        ),
      })),
    );
    const history = await renderDetail("ea-shardlow-level");
    await within(history).findByRole("img");
    await userEvent.click(within(history).getByText(/^Readings table/));
    const table = within(history).getByRole("table");
    const newest = within(table).getAllByRole("row")[1];
    expect(within(newest).getByRole("rowheader").querySelector("time")).toHaveAttribute("datetime");
    expect(newest).toHaveTextContent("-0.125");
    expect(newest).toHaveTextContent("3 (corrected)");
    expect(within(table).getByRole("columnheader", { name: "Water level (mASD)" })).toBeVisible();
    expect(within(table).getByRole("columnheader", { name: "Saved" })).toBeVisible();
    expect(within(history).getByText(/^Readings 1–100 of /)).toHaveAttribute("role", "status");
    await userEvent.click(within(history).getByRole("button", { name: "Older" }));
    expect(within(history).getByText(/^Readings 101–200 of /)).toBeVisible();
  });

  it("marks missing readings in the table instead of reading as continuous", async () => {
    const history = await renderDetail("ea-colwick-level", "30d");
    await within(history).findByRole("img");
    // Page through until a gap row appears (the fixture misses three hours every week).
    await userEvent.click(within(history).getByText(/^Readings table/));
    const older = within(history).getByRole("button", { name: "Older" });
    while (
      !within(history).queryByText(/^No readings for 3 h 15 min between/) &&
      older.getAttribute("aria-disabled") !== "true"
    ) {
      await userEvent.click(older);
    }
    expect(within(history).getByText(/^No readings for 3 h 15 min between/)).toBeVisible();
  });

  it("shows fixture rainfall for seven days with a keyboard-accessible readings table", async () => {
    const history = await renderDetail("ea-stone-rainfall");
    expect(
      await within(history).findByRole("img", { name: /^Rainfall daily totals in mm/ }),
    ).toBeVisible();
    expect(within(history).getByRole("link", { name: "7 days" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    const user = userEvent.setup();
    const summary = within(history).getByText(/^Readings table/);
    await user.click(summary);
    await user.tab();
    const readings = within(history).getByRole("region", { name: "Rainfall readings" });
    expect(readings).toHaveFocus();
    expect(within(readings).getByRole("columnheader", { name: "Rainfall (mm)" })).toBeVisible();
    expect(within(readings).getByText(/^No reading for/)).toBeVisible();
    expect(within(readings).getAllByRole("rowheader")[0].querySelectorAll("time")).toHaveLength(2);
    const table = within(summary.parentElement!);
    await user.tab();
    expect(table.getByRole("button", { name: "Newer" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(table.getByText(/^Rows 101–200 of/)).toBeVisible();
    expect(table.getByRole("button", { name: "Older" })).toHaveFocus();
  });

  it("derives rainfall totals across continuation pages with coverage", async () => {
    const history = await renderDetail("ea-stone-rainfall", "30d");
    expect(await within(history).findByRole("img", { name: /last 30 days/ })).toBeVisible();
    expect(within(history).getByRole("link", { name: "30 days" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    const summary = within(history).getByText(/^Readings table/);
    expect(Number(summary.textContent!.replace(/\D/g, ""))).toBeGreaterThan(2000);
    for (const label of [
      "Previous 24 hours",
      "Previous 48 hours",
      "Previous 72 hours",
      "Previous 7 days",
    ]) {
      expect(within(history).getByText(label).parentElement).toHaveTextContent(
        /\d+\/\d+ usable intervals/,
      );
    }
    await userEvent.click(within(history).getByText("Totals table"));
    expect(within(history).getByRole("table", { name: /^Rainfall totals/ })).toHaveTextContent(
      "Partial",
    );
  });

  const FEBRUARY = { from: "2026-02-09T00:00:00.000Z", to: "2026-02-12T00:00:00.000Z" };
  const params = (link: HTMLElement) =>
    Object.fromEntries(new URL((link as HTMLAnchorElement).href).searchParams);

  it("shows a fixed UTC period, its verified dates and the same period in links", async () => {
    const windows: unknown[] = [];
    useClient(
      withHistory((body, { from, to }) => {
        windows.push({ from, to });
        return body;
      }),
    );
    const history = await renderDetail("ea-shardlow-flow", { range: "30d", ...FEBRUARY });
    await within(history).findByRole("img");
    expect(windows).toContainEqual(FEBRUARY);
    expect(history).toHaveTextContent("Partial coverage");
    const spans = within(history).getAllByText(/^(Verified|Source outage):/);
    expect(spans.map((span) => span.textContent)).toEqual([
      expect.stringMatching(/^Verified: 9.*10 Feb 2026.* UTC$/),
      expect.stringMatching(/^Source outage: 10.*12 Feb 2026.* UTC$/),
    ]);
    const nav = within(within(history).getByRole("navigation", { name: "History range" }));
    expect(nav.queryByRole("link", { current: true })).toBeNull();
    expect(params(nav.getByRole("link", { name: "Previous period" }))).toEqual({
      range: "30d",
      from: "2026-02-06T00:00:00.000Z",
      to: FEBRUARY.from,
    });
    expect(nav.getByRole("link", { name: "Previous period" })).toHaveAttribute("rel", "nofollow");
    expect(nav.getByRole("link", { name: "Return to latest" })).not.toHaveAttribute("rel");
    expect(params(nav.getByRole("link", { name: "Return to latest" }))).toEqual({ range: "30d" });
    expect(params(screen.getByRole("link", { name: "Compare" }))).toEqual({
      a: "ea-shardlow-flow",
      b: "ea-shardlow-level",
      range: "30d",
      ...FEBRUARY,
    });
  });

  it("keeps an unreviewed empty period navigable and distinct from a failed read", async () => {
    const empty = { from: "2025-09-08T00:00:00.000Z", to: "2025-09-15T00:00:00.000Z" };
    const history = await renderDetail("ea-shardlow-flow", empty);
    expect(await within(history).findAllByText(/^No readings for 8.*2025.* UTC$/)).toHaveLength(2);
    expect(history).toHaveTextContent("Coverage unverified");
    expect(within(history).queryByText(/^Verified/)).toBeNull();
    expect(within(history).queryByRole("alert")).toBeNull();
    for (const name of ["Previous period", "Next period"])
      expect(within(history).getByRole("link", { name })).toBeVisible();
  });

  it("retries the same fixed period after a failed read", async () => {
    useClient(
      withHistory(() => {
        throw new RdpError("STORAGE_UNAVAILABLE", 503);
      }),
    );
    const history = await renderDetail("ea-shardlow-flow", { range: "7d", ...FEBRUARY });
    expect(await within(history).findByRole("alert")).toHaveTextContent("History unavailable");
    expect(within(history).queryByText(/^No readings|overage/)).toBeNull();
    expect(params(within(history).getByRole("link", { name: "Retry" }))).toEqual({
      range: "7d",
      ...FEBRUARY,
    });
  });

  it.each<Record<string, string>>([
    { from: FEBRUARY.from },
    { from: "2026-02-09T00:15:00.000Z", to: FEBRUARY.to },
    { from: "2026-01-01T00:00:00.000Z", to: FEBRUARY.to },
    { range: "month", ...FEBRUARY },
  ])("explains an unsupported period without reading history: %o", async (query) => {
    let reads = 0;
    useClient(
      withHistory((body) => {
        reads++;
        return body;
      }),
    );
    // Rainfall has no recent-changes read of its own.
    const history = await renderDetail("ea-stone-rainfall", query);
    expect(within(history).getByRole("alert")).toHaveTextContent("Choose a period");
    expect(reads).toBe(0);
  });

  it("dates verified and unreviewed history beside incomplete months", async () => {
    const history = await renderDetail("ea-shardlow-flow", "month");
    // 19 months before collection, an unexplained September and February's outage.
    expect(await within(history).findByText("21 of 36 periods incomplete")).toBeVisible();
    expect(history).toHaveTextContent("Coverage partly verified");
    const states = within(history)
      .getAllByRole("listitem")
      .flatMap(({ textContent }) => textContent!.match(/^(.+): .+ UTC$/)?.[1] ?? []);
    expect(states).toEqual([
      "Not collected",
      "Unverified",
      "Verified",
      "Source outage",
      "Verified",
      "Unverified",
    ]);
  });

  it("opens an empty week as a fixed period", async () => {
    const history = await renderDetail("ea-shardlow-flow", "week");
    const link = await within(history).findByRole("link", {
      name: "2025-09-08, show readings",
      hidden: true,
    });
    expect(params(link)).toEqual({
      range: "7d",
      from: "2025-09-08T00:00:00.000Z",
      to: "2025-09-15T00:00:00.000Z",
    });
  });

  it("says a rain gauge has no readings when nothing is stored", async () => {
    useClient(
      withHistory(
        edited((body) => {
          for (const row of body.data)
            Object.assign(row, { reported: 0, eligible: 0, totalMm: null });
        }),
      ),
    );
    const history = await renderDetail("ea-stone-rainfall", "month");
    expect(await within(history).findByText("No readings in this range")).toBeVisible();
  });

  it("says an empty rain gauge has no readings, without totals", async () => {
    useClient(
      withHistory((body, { from }) => ({
        ...body,
        // A reading from the week before the period is only lookback.
        data: body.data.filter(
          ({ label }) => label === new Date(from).toISOString().replace("Z", "0000Z"),
        ),
      })),
    );
    const history = await renderDetail("ea-stone-rainfall", FEBRUARY);
    expect(
      await within(history).findByText(/^No readings for 9 Feb 2026/, { ignore: "[role=status]" }),
    ).toBeVisible();
    expect(history).toHaveTextContent("Coverage unverified");
    expect(history).not.toHaveTextContent(/navailable|Previous 24 hours|Rainfall view/);
    expect(within(history).queryByRole("alert")).toBeNull();
  });

  it("never calls a failed rainfall read empty", async () => {
    useClient(
      withHistory(() => {
        throw new RdpError("STORAGE_UNAVAILABLE", 503);
      }),
    );
    const history = await renderDetail("ea-stone-rainfall", FEBRUARY);
    expect(await within(history).findByRole("alert")).toHaveTextContent("History unavailable");
    expect(within(history).queryByText(/^No readings/)).toBeNull();
  });
});
