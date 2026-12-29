# Architecture

## Decision (approved 19 November 2026)

A **separate Next.js App Router + TypeScript + Tailwind** application hosted on Vercel. This repository owns UI presentation, navigation, user interaction and an optional **Next.js application API**, but not canonical measurements, ingestion or river-network business rules.

RDP remains the backend of record. Reference its [read API](https://github.com/tclare95/river-data-platform/blob/main/docs/READ-API.md), [OpenAPI](https://github.com/tclare95/river-data-platform/blob/main/docs/openapi.json) and [River Explorer OpenSpec](https://github.com/tclare95/river-data-platform/tree/main/openspec/changes/river-explorer-and-analysis), rather than duplicating contracts.

## Request boundary

```text
Browser
  ├── Next.js pages and interactive components
  └── optional /api/* application endpoints (bounded, UI-specific)
        |
        v
Next.js server-side typed RDP adapter
        | Vercel OIDC -> AWS STS AssumeRoleWithWebIdentity
        | Signature V4 over exact GET requests
        v
Existing RDP AWS_IAM read service (published catalogue/latest/health/history)
```

Server Components can fetch RDP data directly for HTML rendering; add Route Handlers for justified client-side interactions. Do not build a generic forwarding proxy or require RDP's future external developer API to run this website.

**Server boundary:** no AWS access keys, role credentials, RDP private hostnames or unsanitised upstream failures in browser bundles, HTML, logs or public configuration. Read only permitted published/redistributable datasets. App routes must validate IDs/window/limits and return only minimal approved data.

## Layout as the implementation grows

- `src/app/`: pages, route handlers, loading/error boundaries
- `src/components/`: accessible shared presentation, later `charts/` and `maps/`
- `src/lib/rdp/`: server-only signed transport and typed contract adapter (see below)
- `tests/`: focused contract/state/UI tests
- `docs/`: concise product/architecture decisions

Use Server Components by default; isolate interactive components. No generic repository/service abstraction until actual duplication justifies it.

Recharts draws the history chart. MapLibre GL JS loads in the browser for the Explorer river map. Both are large, so they load apart from the page: Find gauge and the station panel work before the map arrives, and the latest reading never waits for the chart. If either fails to load, the rest keeps working and its place offers a retry (`lazy-part.tsx` for charts). The first page must not import `recharts`.

## RDP adapter

`src/lib/rdp/` is the only code that talks to RDP. `server.ts` (`import "server-only"`) exposes one process-wide `RdpClient` with `listMeasurements`, `getLatest`, `getHealth` and `getHistory`.

- **Contract** (`contract.ts`): typed parsers for the four observation routes. Each parser validates the fields the UI uses and copies only those, so unknown upstream fields never pass through. Instantaneous readings and rainfall period totals are separate `kind`s: a period total has `totalMm`, a label and its convention, never `value`/`observedAt`. Availability, freshness and coverage are RDP's verdicts, passed through unchanged (only the freshness label differs, see below); `unknown` coverage alongside rows is normal.
- **Validation** (`client.ts`): IDs must be in RDP's published catalogue before any per-measurement request; latest batches are 1–20 unique IDs; history windows need explicit offsets, are normalised to UTC, and are at most 366 days and 5,000 rows; `knownAt` is accepted only for period totals.
- **Caching**: in-process TTLs (catalogue 5 min in its own slot, latest/health/first history pages 60 s) with in-flight de-duplication. Failures are never cached, and an expired entry is never served when a refresh fails: the page shows _unavailable_ instead of an old reading. Signed fetches use `cache: "no-store"`.
- **Explorer page** (`overview.ts`): the first HTML always waits for the catalogue, so the station list never needs JavaScript. It waits up to 1.2 s for the latest readings, which are read in batches of 20, one after another. Later ones say _Loading reading_ and stream into the same response. After 15 s without them, for example when the connection drops, the page says _Latest reading unavailable_.
- **Transport** (`live.ts`, `transport.ts`): Vercel OIDC token → STS `AssumeRoleWithWebIdentity` (900 s, cached until 60 s before expiry, one shared exchange on its own 6 s budget) → SigV4 over exact GETs. One deadline per call (8 s, history 20 s), at most one retry on 503/504/network errors with jitter and `Retry-After` capped at 2 s (never on 429), and a 4 MiB body cap.
- **Upstream budget**: the RDP stage throttle (10 rps, burst 20) is shared with isHPPOpen and the predictor. Each instance allows at most 4 concurrent upstream reads and 3 requests/s (burst 6), waits at most 2 s for either, and otherwise fails fast as _unavailable_ without calling RDP. Across instances, the outer bound is the [Vercel Firewall rule](#vercel-firewall-rule), which only logs so far. Only fixed error codes leave the adapter; logs carry route templates and codes, never URLs, cursors, tokens or bodies.
- **Modes** (`config.ts`): `fixture` (synthetic, labelled on the page, refused on Vercel Production; also the default for a non-Vercel `next start`) or `live` (Vercel Preview → staging, Production → production, and only RDP-UI's own role and the matching stage URL). Every module holding config, credentials or transport imports `server-only`.
- **Public display** (`public.ts`): only providers whose licence allows public display with attribution (currently the Environment Agency and Natural Resources Wales, both OGL v3.0) are shown, and only minimal projections leave the server. The three provenance times stay distinct and may be shown: when a value was **observed** (source time), when RDP **stored** it (`ingestedAt`, health `lastPersistedAt`) and when RDP **answered** (`retrievedAt`, history `requestAsOf`), plus health `lastAttemptAt`/`sourceState`. Source references, provider measure IDs, error codes, lags, request IDs and upstream errors never leave the server.

`/api/measurements/{id}/history` returns one bounded page of a fixed 2,000 rows with the adapter's per-call deadline. Windows use whole UTC hours, span at most 31 days and end at or before now. The default is the 7 days ending at the latest whole UTC hour. Continue with `nextCursor` and the original explicit window. The route returns fixed error codes (`INVALID_REQUEST`, `INVALID_CURSOR`, `RESTART_REQUIRED`, `NOT_FOUND`, `UNAVAILABLE`) and caches successful responses with `s-maxage=60`. Server Components read through the adapter directly.

## River Tracer

`GET /api/river/trace?lon=&lat=&direction=upstream|downstream` accepts WGS84 decimal degrees. It performs one
locate and, when RDP returns a canonical sample, one release-scoped trace. The public response contains the match
status, release ID and digest, snap offset and approved snapped position, route completeness and direction, source
attribution, and a GeoJSON MultiLineString of reaches where publication is enabled. Attribution comes from the trace
response and is absent when locate yields no sample. Ambiguous, unmatched and out-of-coverage locations remain
successful locate outcomes. A retired release returns 410 and the caller can repeat the coordinate query to locate
against the active release. Missing routes or samples return 404, oversized results 413, deadlines 504, and upstream
denials and malformed responses 503.

RDP-UI publication approval covers the pinned `orn-v2-gb` release
(`838c7ed826b26ee16a11ba2b5be9dc4d286bca8cc0159c6f33d540bf04c0155c`). Other releases return trace metadata and
attribution with geometry withheld. The publisher FAQ says OGL v3.0 and the homepage also refers to ODbL and DbCL
below its reference to the points layer. RDP's release evidence still records the terms as unresolved. Maintainer
confirmation for the exact March 2025 v2 GeoPackage reach and sample layers would reconcile the notices and confirm
the required attribution and any database reuse obligations. See the [publisher FAQ](https://openrivers.net/faqs/),
[publisher homepage](https://openrivers.net/) and
[RDP release evidence](https://github.com/tclare95/river-data-platform/blob/main/docs/RIVER-TRACER.md).

Upstream traces preserve the catchment status (`published`, `unavailable` or `not-loaded`), source network
release when recognised, area in km² and `pourPointOffsetM`. The area is from the full-resolution source and
the offset is the distance downstream to the catchment's pour point. The catchment geometry is a GeoJSON
Polygon or MultiPolygon for the pinned release and the March 2025 ORN Catchments layer, which the publisher
licenses separately under OGL v3.0 with attribution. Missing or invalid catchment geometry leaves the reach
trace available. The polygon feature ID must match the trace metadata. The public response includes that ID
with the approved polygon and excludes other source feature properties, sample identifiers and upstream links. See the [publisher catchment report](https://openrivers.net/download/ORN%20Catchment%20Generation%20Document%20%28version%202%29.pdf).

Tracer shares the observation adapter's limiter, OIDC exchange and signed transport. Locate is capped at 128 KiB
and 18 seconds, because its first call on a new instance takes over 10 seconds. It retries only within the
first 8 seconds, and at most two run at once. Locates and history summaries share
a cap of three, so one of the four slots stays free for other reads. Release-scoped traces have a
15-second budget and the signed transport's body cap. One 25-second deadline covers both. The private
in-process cache holds up to eight validated release/sample/direction/geometry results for one hour, with failed
reads evicted. Coordinate queries and public responses are uncached. The public JSON cap is 4 MiB. Include the
tracer path in the Vercel Firewall rate-limit rule before enabling live traffic.

The map opens in Explore mode. Trace river enables a one-time map point or map centre selection for
an upstream trace. A selected station with verified coordinates offers a direct upstream catchment action.
The completed trace and its layer visibility persist while visitors pan, zoom or select a station.
Cancel trace keeps the current catchment and aborts the pending browser trace request. Clear catchment
removes the result and its overlays. Shared URLs restore the trace context in Explore mode.

One MapLibre source displays the selected point, any published snapped sample, independently toggled
upstream and downstream reaches, and a toggleable catchment. Direction changes apply to the selected
point. Directions are loaded on demand and only combined within the same release. A zero-offset pour point shares the snapped sample's coordinates.
For a downstream offset, the map describes where the published sample lies along the river because the public
response supplies the distance only. The catchment is modelled drainage and leaves the station comparison untouched.

Production RDP has River Tracer and the dedicated UI caller grant. Staging River Tracer is disabled. The
[production caller runbook](https://github.com/tclare95/river-data-platform/blob/main/docs/PRODUCTION-READ-API.md#rdp-ui-caller)
describes the role setup. See the signed deployment smoke below for end-to-end verification.

### Catchment measurement discovery

A published catchment boundary triggers release-pinned measurement discovery automatically. Its measurement
list and station highlights are independent of catalogue search filters. Measurement links open the existing
detail page. Comparison actions use the shared selection and compatibility rules.

`GET /api/river/upstream-measurements?lon=&lat=&release=` takes one WGS84 point and an optional
16-character lowercase hex token. Pass the first 16 characters of the displayed River Tracer release
digest to pin discovery to that release. Requests and responses use no-store. Cancel the fetch when the
point or release changes and ignore any result from the previous selection. Display results only when their
release and catchment ID match the displayed polygon. A mismatch offers a refresh of the selected point.

- `data.status` is `available`, `location_not_matched` or `catchment_unavailable`. Keep station browsing
  available in all three cases. An available result can have zero publicly displayable measurements.
- Available results carry the catchment ID (scoped to the release), area and the along-river pour-point
  offset including the canonical snap. A downstream pour point can include river below the selected point.
  Station groups contain `geographicRelationship: "within_catchment"` and approved measurements with
  canonical IDs suitable for detail and comparison. Level and flow have `networkRelationship: "not_assessed"`
  and rainfall has `"not_applicable"`. `networkCoverage.completeness` describes the tracer's upstream
  trace from its canonical sample.
- `meta.complete` and `meta.counts` describe RDP's stage-wide published rainfall, level and flow station
  scope. `unknown`, `ambiguous` and `nearBoundary` stations are excluded from candidates and make that
  scope incomplete. Counts are aggregate station counts. The displayed groups can be fewer because
  the UI requires each measurement to match an approved catalogue entry and its verified position. The
  public response counts non-displayable measurement matches separately from RDP's station counts so
  a partial or undisplayable result is distinguishable from a search with no matches.
- Fixed failures are `INVALID_REQUEST` (400), `DISABLED` (404 from the RDP ReadApi envelope),
  `RELEASE_NOT_AVAILABLE` (410, re-run River Tracer locate), `RESULT_TOO_LARGE` (413),
  `CANCELLED` (499), `UNAVAILABLE` (503) and `TIMEOUT` (504).

Discovery adds one exact signed GET using the shared limiter, retry policy and credential exchange. It reads
the cached published catalogue only for available results. Discovery is uncached and caps incoming and outgoing
JSON at 4 MiB. Both parsers accept the managed RDP publication limit of 500 measurements (#140).
Discovery allows 20 seconds for the signed read and 25 seconds for the application request, including any
catalogue wait. The browser aborts the unshared signed read through the request signal. Shared catalogue
loads retain their own budget.

RDP PR [#150](https://github.com/tclare95/river-data-platform/pull/150) enables
`catchment_measurements` in the committed production config. The staging flag remains off.
A live check needs the pinned River Tracer release, the Read Lambda boundary rendered with `--river-api`,
the UI caller policy rendered with `--ui --river`, and the stage released with discovery enabled. Include this
application route in the Vercel Firewall rate-limit rule. See the
[RDP activation contract](https://github.com/tclare95/river-data-platform/blob/2371698f6cb1ab8a3a9499c26b3efc9f635b667e/docs/READ-API.md#catchment-measurement-discovery).

Run the signed smoke from Vercel Production, or from Preview once the staging feature is enabled. Using that environment's existing OIDC → STS UI role, sign
`GET /v1/river/locate?lon=-1.07846&lat=52.95344` at Colwick. Take its returned token and sign
`GET /v1/river/upstream-measurements?lon=-1.07846&lat=52.95344&release=<token>`; expect 200
`available` and the same release. Repeat with a well-formed token different from the active one and expect
410 `RELEASE_NOT_AVAILABLE`. Verify the Next.js response shows only approved catalogue IDs and the coverage
counts. The fixture suite uses synthetic RDP responses and does not depend on these stage checks.

## Measurement history

`src/lib/history/` owns the detail page's history read; nothing in it derives freshness or coverage.

- **Ranges** (`range.ts`): detail and comparison take the same `range=24h|3d|7d|30d` and optional paired `from` and `to` (whole UTC hours, at most 30 days), so links between them keep the period. Rolling ranges end at the latest whole UTC hour, with inclusive `from` and exclusive `to`. Without dates, any other detail `range` is 7 days unless it names a summary. An invalid pair is reported and nothing is read. `robots.ts` disallows URLs with `from=`, dated links are `nofollow`, and "Previous period" stops at 1950, the earliest history RDP accepts, because every dated page makes signed reads. Detail, comparison and API requests for the same measurement and window share a cached first page.
- **Loader** (`load.ts`, server-only): follows RDP's continuation cursor with the identical window and the 2,000-row limit until `nextCursor` is null. The result is **all or nothing**: any failed page returns `unavailable` (never a shorter history presented as whole); more than four pages returns `too_large` rather than truncating; `CURSOR_EXPIRED`/`CURSOR_STALE` restarts once from a fresh first page (the client evicts the cached first page so the restart gets a new cursor). Pages must carry identical coverage and strictly later rows. The loader assembles rainfall by provider label and keeps RDP's interval boundaries, conventions and eligibility. Across continuation pages RDP's label-window summary is absent (`windowUnavailable: "paginated"`). The application charts use assembled interval rows and calculate each displayed window independently of that summary. Successful assembled windows are cached per client for 60 s (in-flight loads shared, failures never cached), so repeated 30-day views do not re-read continuation pages from the shared throttle.
- **History deadline**: detail and comparison use one 20-second budget per assembled window, including any cursor restart. Expiry shows the existing unavailable state and stops pagination. An in-flight page can finish under its existing adapter deadline, which preserves shared first-page reads.
- **Series** (`series.ts`, pure): readings are plotted at their own source times on a linear time axis. Consecutive readings are joined only when they are at most 1.5 expected intervals apart and no known coverage gap lies between them; otherwise a `null` point breaks the line. Nothing is interpolated, resampled, smoothed or clipped, the y axis never forces zero and negative values are kept. A reading with no joined neighbour is drawn as a dot. The table inserts a "No readings for …" row at each break.
- **Coverage**: RDP's verdict is shown in words. `unknown` (today's honest default) says the record is not verified complete; `partial` lists known gaps by reason, which are also shaded on the chart; only `complete` says complete. `coverageSpans` dates the verdict in UTC: RDP lists all unreviewed time as `unknown` gaps, so the time between listed gaps is verified. Reading counts never change it. The response has no evidence reference, review date or first and last stored time, so the UI cannot show them.
- **Page** (`src/components/history/`): `MeasurementHistory` streams under its own `Suspense` (keyed by range) via a never-rejecting promise and `use`, so the latest reading is never held back. `HistoryChart` and `ObservationTable` are the only client components; the table (newest first, 100 rows per page, values exactly as returned, observed/stored times and revision) sits in a `<details>` disclosure below the chart.
- **Upstream cost**: detail uses latest + health + one chart history page per 2,000 readings (two for 30 days at 15 minutes, including rainfall lookback). Supported measurements also use the bounded summary read below. First reads are cached for 60 s.

### Rainfall chart windows

For detail and shared comparison, the existing loader fetches 7 days before the requested rainfall history start and extends the exclusive query end by 1 ms to obtain a verified period-end label at the read boundary, if present. Native plots and reading counts use the selected source label range. Comparison adds the bounded padding described below. Detail reads and the public single-page history endpoint keep their original windows.

`rainfall-totals.ts` is a pure application transform over one gauge's assembled rows. Exact totals include only eligible, whole periods matching a UTC grid slot and the row's RDP-declared boundaries. A period-end label at the right boundary can count, and a period-start label there belongs to the next window. The UI honours conventions only on rows where RDP supplies evidence. Where labels have unverified timing, an indicative total instead sums eligible labels in the UTC window `[from, to)`. Duplicate labels cannot add depth twice, conflicting versions or overlapping verified periods leave uncovered slots, and no partial interval is prorated. RDP's archival coverage verdict remains distinct from the transform's expected-slot count.

Hourly and daily buckets are UTC calendar buckets. A clipped day uses the expected count for a full day and shows partial coverage. Rolling and cumulative values sample at whole UTC hours, with the first rolling sample at the visible start and the first cumulative sample one hour later. Partial results report the depth actually used and the eligible/expected count. Unavailable results leave gaps. The accessible tables show the UTC bounds and coverage for every derived point. See [RDP's rainfall read contract and evidence](https://github.com/tclare95/river-data-platform/blob/main/docs/RAINFALL.md#read-contract).

### Freshness labels

RDP calls a reading stale after two intervals, which is 30 minutes for most gauges. Healthy gauges often reach us later
than that. `shownFreshness` in `src/lib/freshness.ts` therefore works out the label from the reading's own time (period
end for totals): stale from two intervals or 90 minutes, whichever is longer. The measurement page, map, station panel,
My Rivers and upstream rainfall all use it. It never makes an unknown, unusable or future-dated reading fresh. It is for
labels only, and trends keep their own age limits.

RDP's modelled area rainfall needs a reading from every gauge it uses within the last 30 minutes. One later gauge
withholds the whole estimate, though that gauge isn't labelled stale until 90 minutes. The panel gives this reason, and
the row of a gauge older than 30 minutes gives its last reading time. The trace doesn't say whether a gauge's newest
interval passed its checks, so that comes from the latest reading the page already has for the same interval.

Ages use the server's time, because a slow device clock would make an old reading look recent. The Explorer and gauge pages carry
the time they were rendered, `ServerClock` adds the time elapsed since, and `src/lib/server-clock.ts` keeps the latest
estimate, so an old page or cached answer can't turn it back. Responses count from their `Date` header plus `Age`.
Without a server time, RDP's verdict stands and the map shows the reading's time in place of a trend. Labels on
an open page move on each minute, and at once when a sleeping tab is shown again, without another request. Recent changes
give way to the last reading's time at three hours.

A stale reading at least two days old also says how many days old it is.

### Recent level and flow summaries

The latest published observation anchors the summary. Changes run back
from its own time and are shown until it is three hours old, stale or not, always with the time they end. After that
only the last reading and its time are shown. The map's short trend labels carry no time, so they still need a reading
that RDP calls fresh and that is within two intervals. An older reading that isn't stale shows its time instead. The detail page reuses its latest reading. Map and catchment disclosures load
on demand via `/api/measurements/{id}/summary`, under the measurement API rate-limit path.
All three surfaces use the same cached RDP history adapter for one page of up to 1,500 readings spanning
just over 24 hours. The chart’s whole-hour window can exclude the latest observations. A continued page
or a conflict between the latest and historical value at the same instant leaves recent changes unavailable.

Comparisons use the closest actual reading to 1, 6 or 24 hours before the latest, within half the expected
interval and at most 15 minutes. A tie uses the earlier reading. Each comparison requires observations
without a known coverage gap or spacing above 1.5 expected intervals through the latest reading. The
24-hour extrema and sparkline use only observations within the window, with the first no more than one
expected interval from the start and the same gap checks. Unknown coverage can coexist with real readings,
and these checks do not establish complete source coverage.

Recent rate uses the 1-hour comparison divided by its actual elapsed time. For levels measured in metres,
rates from −0.01 to +0.01 m/h are broadly stable. For flow measured in cubic metres per second, the
deadband per hour is the larger of 0.01 in the published flow unit or 2% of the larger absolute endpoint.
These are display thresholds for small fluctuations. The remaining rates are rising or falling by sign.

## Comparison

`/compare?a=&b=&c=&d=&range=` compares two to four published measurements in selection order. Existing two-slot URLs still work. A single GET picker adds one measurement at a time and removal links preserve the range.

- **Time** — One Recharts canvas over the same visible time window for every series. Level and flow use their observed timestamps and the detail view’s line-break rules. Rainfall defaults to a 24-hour rolling total. In the native view, bars use verified start/end bounds, including a boundary that straddles the label query window. Unverified timing is marked at the provider label. Ineligible intervals get a cross, reported zero gets a baseline mark, and absent intervals leave gaps.
- **Manual shifts** — Each series can move up to 24 hours in either direction in whole minutes. The display window stays fixed. The chart and table align on displayed timestamps and preserve original times, values and missing data. Rainfall totals use the inverse-shifted source window and the original UTC grid, then move onto the display axis. Offsets belong to the current comparison view.
- **Scales** — The legend names each series, its unit or rainfall period, and its axis. Compatible magnitudes can share a scale. Different parameters, units, rainfall periods or incompatible level datums use independent axes. Station-local levels from different stations and levels on unknown datums each keep their own scale. The picker disables additions that would require a third raw-value axis, and incompatible URLs show an explanation before any history read.
- **River level view** — Absolute observations are the default. `level=baseline` shows change from the first displayed observation of each level series, in its distance unit. `level=normalised` scales each level series from its own observed minimum (0) to maximum (1). The window is applied after accounting for manual shifts, and the baseline shows its original time and its shifted time where applicable. A single observation gives zero baseline change. Normalisation requires two or more observations and a nonzero range. Values stay unplotted where normalisation is undefined, and the original observations remain inspectable. Rainfall and other parameters retain their own display rules. The unitless scale compares the shape of level changes and cannot establish equivalent flow, channel conditions or navigability.
- **Accessible data** — The disclosure table lists the union of exact observation times and rainfall labels or derived window ends, newest first. It shows original values and revision/eligibility in the native view, and depth, timing basis and coverage for derived rainfall. The shared cursor supports pointer, touch and keyboard inspection. It snaps to source times and verified rainfall bar midpoints, shows level values only at their recorded times and includes verified rainfall intervals that contain the inspected time.
- **Availability and upstream cost** — Each series uses the existing independent, all-or-nothing history loader. A failed or empty series has its own state and the available series stay visible. Each view starts at most four history loads using the same cache, limits on pagination and restarts, and deadlines as detail history. Comparison reads add up to 24 hours on each side of the visible window and stop at the latest whole UTC minute. Rainfall adds its 7-day lookback. Applying and resetting offsets use this bounded data in memory.

## Discovery and detail pages

- **Home** (`src/app/(home)/`): the public catalogue with RDP's latest state, grouped by RDP `stationId`. The home page waits for the catalogue so the station list is visible in the initial HTML without a streaming reveal script. Search and the type filter are pure functions over the already-loaded catalogue (`src/lib/discovery.ts`) in one client component; the view is mirrored in `?q=&type=` with `history.replaceState` and also works as a plain GET form without JavaScript. Search covers station name, verified watercourse, parameter, provider, unit and ID. The type filter appears only when more than one type is published.
- **River map** — The home page mounts the map even with an empty or unavailable catalogue. The default camera fits Great Britain. Valid `?lon=&lat=&zoom=` sets the camera, with zoom 12 when omitted. `?station=` opens a catalogue station with verified coordinates and centres it unless an explicit camera is supplied. When the station panel covers the chosen or linked gauge, or the Catchment panel covers the traced point, the map moves just far enough to show it, unless the link sets an explicit camera. The published station layer is visible by default. Visitors can hide it with the Published stations toggle, and Explorer links preserve that choice. Search updates that layer while preserving the camera, selected station and point trace. The station list includes unlocated stations and works independently of JavaScript, WebGL and tiles. The browser requests the attributed OpenFreeMap Positron basemap directly. [Basemap documentation](https://openfreemap.org/quick_start/)
- **Provider stations** — The river map browses RDP's retained provider inventory after the camera settles for 400 ms. It cancels superseded reads, clips viewport bounds to RDP's Great Britain search area, and asks visitors to zoom in above RDP's 2.5° span limit. Markers group by screen position, with a keyboard-accessible station picker. The existing published catalogue, search and point catchment discovery remain available independently.
- **Station markers** — The map combines published catalogue and provider inventory measurement metadata where their published IDs match. Individual markers use a measurement glyph and a filled, outlined or dotted treatment for published, discoverable-only or unknown publication. Publication is independent of the latest reading and its freshness. Map filters combine station type membership and station-level publication before inventory clustering. The station list, open station details and catchment results remain available when markers are filtered.
- **Rainfall accumulation** — The Layers panel offers observed 24-hour, 72-hour and 7-day totals ending at one whole UTC hour per view. Catalogue and provider inventory markers use the existing published-ID join. Provider-only rainfall gauges keep their outlined or dotted publication style. The client clears totals when the map moves, then debounces and requests at most four visible published measurements, prioritising the selected gauge and then those nearest the map centre. Selecting a gauge or zooming in reveals more totals. Requests also abort on period changes, and superseded results are ignored.
- **Rainfall read boundary** — `GET /api/measurements/rainfall-map?period=24h&id=…` accepts up to four distinct public period-total rainfall measurements. It loads each selected window through the existing signed history loader, including the right-boundary label, and reuses the rainfall transform. The response contains the shared window and per-measurement totals and completeness, with missing rows, ineligible totals and read failures distinguished. The route falls within the documented `/api/measurements/*` firewall rule scope.
- **River conditions** — The optional Layers control is off by default and switches with rainfall accumulation. At zoom 11 and above it annotates up to four separated, visible published station markers after the camera settles for 400 ms. It prefers a visible selected station, then markers near the map centre. A station shows one measurement, favouring level by default and following the level or flow filter when set. Publication and measurement glyphs stay independent of reading freshness. The existing summary endpoint supplies latest readings and recent observed trends, with two browser requests in flight at a time. The map cancels superseded reads, caches results per measurement for up to a minute (15 seconds for failures), and refreshes while the view stays open. Stale readings retain their value and omit the trend.
- **Map gauge search** — Find gauge is a combobox over located published stations, the loaded area response and RDP's national inventory search, independent of marker filters and the Stations list. Loaded stations match at once. From three letters, `/api/discovery/search?q=` adds up to 50 stations from anywhere after a 350 ms pause. It matches station names, river names and public provider references by RDP's rules (`src/lib/station-search.ts`); internal IDs are not matched. A newer query cancels the older one. An answer that holds every match is reused while the visitor types on, so most names need two or three requests at most. The route accepts only the canonical form of a query and answers are cached publicly for five minutes at the CDN and one minute in the browser; failures are not cached. Searches use at most half of each instance's upstream budget; beyond that the route answers `503` and Find gauge offers Retry. The browser never receives the inventory beyond those 50 matches. Selecting a result uses the same selection path as its marker, then centres the camera; it never starts a trace. The status line names the providers searched and the countries not searched, the date of an outdated listing and matches without a map position. When RDP has no search (`501`), Find gauge covers the loaded map area only, for the rest of that page visit. Published stations without a verified position stay in Stations. [RDP search contract](https://github.com/tclare95/river-data-platform/blob/main/docs/INVENTORY.md#search)
- **Inventory read boundary** — `GET /api/discovery/area?bbox=west,south,east,north` validates the clipped bounds and forwards only the exact `GET /v1/discovery/area` contract through the shared SigV4 transport and limiter. It reads up to three 200-station pages in a 20-second budget and restarts once if the snapshot changes. Page-limit truncation, stale inventory and provider coverage gaps are shown on the map. The route returns only approved station metadata and published measurement IDs. Request cancellation is enabled for this Vercel function. Browsing reads retained metadata and performs no ingestion or measurement lifecycle actions. [RDP inventory contract](https://github.com/tclare95/river-data-platform/blob/main/docs/INVENTORY.md)
- **Drainage overview** — The launch fallback uses the basemap. The map's sources and coverage disclosure explains that overview boundaries are unavailable. Selecting a point uses the existing signed River Tracer route and labels the result as a modelled catchment for that point. The overview layer depends on RDP's approved immutable manifest, geometry format and public delivery URL. [RDP overview specification](https://github.com/tclare95/river-data-platform/pull/151)
- **Map station selection** uses a dismissible overlay at the right of the map on wider screens and a collapsible sheet at its lower edge on narrow screens. It shows latest readings from the Explorer overview and loads the existing observation summary only when opened. Changing the selected station unmounts and cancels the previous summaries.
- **Explorer workspace** — A viewport-sized map keeps its dimensions when the toolbar opens the station list, map layers, catchment or comparison. One panel at a time scrolls over the map. The searchable station list is shown directly if scripting or WebGL is unavailable.
- **Explorer comparison** — Station markers, the station list and catchment results share the two-axis selection. The Compare panel shows the selected measurements. From two compatible measurements it also loads the existing chart, readings table and coverage and links to the chart-focused `/compare` page. Changing the selection or range preserves the map viewport and catchment state.
- **Inline history boundary** — `GET /api/measurements/comparison` accepts two to four distinct published IDs and either a rolling preset or paired `from` and `to` timestamps. Explicit windows use whole UTC hours, end at or before the latest UTC hour, and cover at most 30 days. If supplied with a fixed window, `range` selects the preset used when returning to latest. The route validates axis compatibility before loading and sends only public comparison data, capped at 4 MiB. If the aggregate would exceed the cap, the largest histories are marked too large until the remaining complete series fit. Both views use the same visible windows, bounded rainfall lookback, per-series pagination and deadlines, and assembled history cache. The route falls under the existing `/api/measurements/*` firewall rule.
- **Shareable explorer** — The URL stores ordered comparison IDs, range, filters, viewport, selected station and trace point, direction and catchment visibility. Opening a shared link reloads the trace against the active network release and discovers measurements when an approved catchment is available.
- **Detail** (`/measurements/{measurementId}`): RDP's measurement ID is the stable URL. `layout.tsx` resolves the ID against the cached catalogue _before_ any streaming, so unknown, malformed and non-displayable IDs return a real 404 (indistinguishable from each other); the page then reads latest under its own `loading.tsx`.
- Provider quality is shown only when it is a plain word (EA gauge quality arrives as raw JSON text); structured values are omitted, not printed.

## Shareable Explorer views

Explorer query parameters carry the public station or river point, map viewport, map filters, visible layers and the river conditions or rainfall overlay (`mapOverlay`), comparison IDs, a rolling 24-hour, 3-day, 7-day or 30-day preset or a fixed historical window, rainfall transformation, level view and per-series offsets. The copy action uses only those validated fields and the selected catalogue type. Free-text search, unrelated parameters and fragments stay out of copied links. Provider selections also carry their public reference position. If the viewport read cannot resolve a shared selection, the UI uses one bounded inventory lookup around that position and checks the station key.

Explorer checks comparison IDs against its public catalogue and the existing axis limit before requesting history. Restoring a view uses the existing read-only history, river trace and area inventory routes. Rolling presets end at the latest whole UTC hour. Date selection uses inclusive UTC calendar dates, with an exclusive end at midnight after the final day. Previous and next period move by the displayed duration, bounded by the latest UTC hour.

Native browser history records deliberate selections, map filters and applied chart changes. Search typing and completed map moves update the current entry. The current camera is recorded before the first map selection so history and sharing restore the same view. Back and Forward restore state from the URL without a server navigation. Returning to a trace entry reopens its catchment panel when the point changes.

## Saved views and favourites

`src/lib/saved.ts` keeps named views and favourite gauges in this browser's `localStorage`, under one versioned key. It needs no account. Only My Rivers sends anything to this site's server: the public station IDs of favourites, never names or views. Each item is a name and a query string. The query passes through the same parsers as a shared link when it is saved, displayed and opened. Names never enter a URL. A view stores settings and never readings. A rolling range is stored without dates.

Stored contents are untrusted, but a change only writes the entry it is about. Every other entry goes back exactly as stored, including unknown fields and parameters, entries that cannot be shown and fixed periods that this device's clock rejects. Entries that cannot be shown are counted in the panel, count towards the limit of 50 per list, and stay until the visitor removes them. Unreadable contents are left alone until the visitor clears them, and contents from a newer version are read-only. Each change starts from the current stored contents, so other tabs' items survive.

Opening an item adds one browser history entry and restores the Explorer through its existing read-only routes. Gauges missing from the catalogue are reported and stay saved. If the catalogue is unavailable, none are reported as missing. Favourites are separate from account follows below.

When signed in, the same panel also shows the account's views, stored by the [RDP community service](https://github.com/tclare95/river-data-platform/blob/main/docs/COMMUNITY.md#saved-views). `accountViews` sends every call through `community()`, which checks the session. The page also names the account it is showing, and a mismatch is refused. The panel is keyed by account and nothing from an account is written to browser storage, so switching or signing out clears it.

- Views load when the panel opens, because the service handles one call at a time.
- Each change carries the version it was made from. After a conflict, the panel shows the returned views and repeats the change only if nobody else touched that view. This also recognises a save whose answer was lost.
- A failed save says so and offers to save on the device. A failed load leaves the device's views usable, with Retry.
- Views and favourites on the device are never copied silently. One button adds the views. Each favourite lists its measurements to follow, because follows are the account's only list of favourites. Both stay on the device.
- An older service answers `invalid`. The panel then works as it does when signed out.

`tests/fixtures/community-views.json` is an identical copy of the RDP contract, so change both together. Release a new Explorer URL parameter in RDP's `SavedViewRules` before saving it here, or account saves are refused.

## My Rivers

`/my-rivers` lists the visitor's gauges with the latest reading, recent change and 48 hours of history. It keeps no list of its own. Signed in, the server reads the account's follows through the community service. Signed out, or without accounts, the browser reads the favourites from `src/lib/saved.ts`. The two are never merged or copied. Only the chosen order is stored, under `rdp-ui:my-rivers-order`. `SavedViews` lists the signed-in account's views and this device's separately, each read from its own store. Account views follow the Saved panel's loading, retry and account-switch rules through the shared `useAccountViews`.

- **Request**: the page shows names and links first, then makes one `GET /api/measurements/summaries`, with up to 100 `ids` or 50 `stations`. It is a private, uncached response and falls under the existing `/api/measurements/` firewall rule. Returning to the page after five minutes reads again.
- **Withdrawn gauges**: one unpublished ID makes RDP refuse a whole batch, so IDs are filtered against the published catalogue first and the rest are listed as no longer published. If a gauge is withdrawn in between, the batch is read once more without it.
- **Shared readings** (`src/lib/gauge-readings.ts`): each gauge has one entry for all visitors, for five minutes from RDP's answer. The order is this instance's memory, Vercel Runtime Cache, then RDP in batches of 20, two at a time within the adapter's limits. Failures aren't kept. A slow, failed or paused Runtime Cache counts as a miss. Reads from RDP are bounded by the catalogue and not by the number of visitors.
- **Honesty**: freshness is worked out again from the observation time whenever a reading is served, and each minute in an open page, using the server's clock. Changes follow the gauge page's rule, so they end at the reading's own time, say so once it is two intervals old, and are hidden once it is three hours old. A null change is unavailable, and sparklines break at null hours.
- **Older RDP release**: a 400 for `summary=true` falls back to plain `latest` for five minutes. Rows then show no change or sparkline.
- **Upstream rainfall** is a link to the station's trace, because a trace is one slow request per gauge.

Runtime Cache costs $0.48 per million reads and $4.80 per million writes in `dub1` (December 2026), in 8 KB units. A reading is about 1 KB, so each is one unit. At 20 gauges and three visits a day per person, 100 people make at most 180,000 reads and 180,000 writes a month, about $0.95. At 10,000 people reads reach 18 million, $8.64, and writes stop at one per gauge every five minutes: 1.4 million for 157 gauges, $6.51. Instance memory lowers both. Hobby includes 1 million reads and 200,000 writes, then pauses the cache, and the page keeps working from memory and RDP.

## Accounts and community requests

The pilot requires live mode and the Clerk key pair and community URL in `.env.example`. Without them the Explorer renders without account controls. Use distinct Clerk instances, and endpoints per stage. Configure Clerk email verification and the allowed application origins. Only the publishable key is browser-visible. Configure the keys at build and runtime.

Clerk proxy middleware leaves public paths open. Server actions authenticate the session, reject impersonation and obtain primary email verification from Clerk for requests and approvals. On Vercel, the server exchanges OIDC for a separate stage community caller role and signs the POST to the IAM Lambda URL with SigV4. Its body contains the Clerk subject, verification flag, action and key. Only standalone ASP.NET uses RDP_COMMUNITY_SECRET and identity headers. Never route these calls through the SigV4 read adapter or the measurement operator API. The community service determines operator permissions, quotas and eligibility. Responses are private and uncached.

The area adapter exposes a lowercase SHA-256 hex key over UTF-8 `providerId:providerMeasureId` for supported unpublished measurements in fresh EA inventory at unique stations without reported issues. The key identifies the target and grants no permissions. The service resolves it again before admission. The account page links published IDs through the existing measurement detail route. Refresh to see new decisions.

Clerk's browser code loads only when it is needed. `src/components/community.tsx` loads `clerk-session.tsx` when the browser holds a non-zero `__client_uat` cookie, when someone chooses to sign in, or when the URL has a `__clerk_` parameter. Clerk keeps that cookie readable by scripts, and it is 0 or absent when signed out. It decides only whether to load Clerk, never who is signed in. `ClerkProvider` sits beside the page, not around it, so loading it doesn't reset the map. Once loaded it stays until the next full page load, including after signing out. Never import `@clerk/nextjs` in other browser code.

**Throttled calls:** the community Lambda runs few calls at once and answers the rest with a 429 without running them. `communityTransport` repeats those up to 5 times, with random waits of up to 5 seconds in total inside its 25-second deadline. The service's own 429 names an `error` (`busy`) and isn't repeated. Neither is a 5xx or a timeout, because a change may have been saved. Clerk's sign-in check reads `/account` twice, once when it clears Next's cache and once when it refreshes, just as the deletion is sent. Link prefetches of `/account` and `/my-rivers` don't run those pages, so they make no calls.

**Delete account** on `/account` calls the community service's `delete` for the session's subject, then deletes the Clerk user. It first requires a Clerk sign-in check within the last 10 minutes, enforced on the server before anything is cleared. The check uses the second factor when the person has one. A person whose sign-in method Clerk can't check in place can sign out and in again, which also passes. The identity goes last, so a failure at either step can be retried. The message mentions removed data only when some could be: not when the call was refused, throttled or never sent. The page also sends the account it was showing. The server refuses if the session now belongs to a different one, for example after signing in elsewhere in another tab. The account page hides its lists when that happens. A second `delete` follows, because another tab's session token can outlive the user by about a minute. Data saved after that call would remain. A request stays in place for anyone else who joined it, without its link to the deleted person. See [RDP account deletion](https://github.com/tclare95/river-data-platform/blob/main/docs/COMMUNITY.md#account-deletion). After a deletion the page hides everything private, signs out for at most 3 seconds, then replaces itself with `/account/deleted` by a full page load. It doesn't use Clerk's sign-out redirect, which can stop part-way because the session has already ended. A session cookie, `account_deleted`, holds only the time of the deletion. `/account/deleted` confirms the deletion only when that cookie is set and Clerk's state shows nobody signed in. A page restored by Back reloads if the cookie or Clerk's cookies changed while it was stored. Private lists also go whenever Clerk drops the session, and before the browser stores a page for Back. Clerk's own profile deletion would skip the community service, so the profile hides it. **Straight after deploying this UI, turn off self-deletion in each Clerk instance's dashboard.** Hiding it isn't a control. Release the RDP `delete` action to a stage before this UI.

Follows are server-side bookmarks of published measurements, as defined in [RDP follow semantics](https://github.com/tclare95/river-data-platform/blob/main/docs/COMMUNITY.md#follow-semantics). `MeasurementAction` adds and removes them on station and measurement pages and in Saved, and `/account` lists and removes them. Every control shares one list, `src/lib/follows.ts`, held in memory for the visit. The first control to need it reads it once through `accountFollows`, unless `/account` or My Rivers has already given its own. Signed-out visitors never read it. Until it arrives, and if it can't be read, a control says neither "Follow" nor "Following". Each change answers with the whole list, so every control updates together, and a failed change reads the list again. Signing out or switching account clears it. Every change, collection requests included, names the account on screen, and the server refuses it if the session now belongs to another. Signed in, Follow is the only way to add a gauge: the station panel offers the device's favourites only when signed out or when Clerk is blocked, and Saved still lists any already on the device. Never merge device favourites or views into the account on sign-in. `tests/fixtures/community-journey.json` is an identical copy of the RDP wire fixture, so change both together.

Configure the backend first using [the RDP community guide](https://github.com/tclare95/river-data-platform/blob/main/docs/COMMUNITY.md). A full sign-in smoke test needs a Clerk development instance, the matching community stage and populated inventory. The local fixture data mode intentionally avoids those dependencies.

## Deployment configuration

Each step is a separately approved operator action ([RDP PRODUCTION-READ-API.md#rdp-ui-caller](https://github.com/tclare95/river-data-platform/blob/main/docs/PRODUCTION-READ-API.md#rdp-ui-caller)):

1. Release the RDP read handler that admits `river-data-platform-<stage>-ui-vercel-<environment>` on the four observation routes.
2. Using operator credentials, render (`read_api_iam.py --ui`) and create that stage's caller stack `river-data-platform-<stage>-read-ui-caller`. It must be in the same Vercel team as the existing OIDC provider.
3. In this Vercel project, enable OIDC (team issuer mode) and set server-only variables per environment: `RDP_DATA_MODE=live`, `RDP_AWS_REGION=eu-west-1`, `RDP_READ_API_URL=https://<api-id>.execute-api.eu-west-1.amazonaws.com/<stage>`, `RDP_ROLE_ARN=<UiRoleArn output>`. Preview binds to staging and Production to production.
4. Publish the [Vercel Firewall rule](#vercel-firewall-rule).

The [20 November MVP acceptance](MVP.md) verified signed observation reads on Preview and Production. Verify signed reads from the relevant deployment after changing caller, stage or route configuration.
Live mode reports an unavailable state when access fails.

### Vercel Firewall rule

Published on 23 December 2026. It counts requests per IP address over a fixed 60-second window, with a limit of 120.

- **Paths:** those starting with `/measurements/`, `/api/measurements/` or `/compare`, because each can make upstream reads.
- **Excluded:** requests with a `next-router-prefetch` header. Links prefetch as they scroll into view.
- **Action:** log only. Nothing is blocked until the action is changed to 429 after the logged traffic has been reviewed.
- **Not covered:** `/api/discovery/*` and `/api/river/*`.

A visitor panning quickly with river conditions on can make about 60 of these requests a minute, estimated from the code, so
keep the limit well above that. The rule is changed in the Vercel dashboard or with `vercel firewall`. `vercel.json` can't hold
a rate limit, so update this section with any change.

### RDP inventory status

Production RDP has EA inventory reads and the UI caller grant. Staging inventory has been enabled since
12 December 2026, without a refresh schedule, so Preview needs a manual refresh once the data is stale. Local fixtures
show inventory unavailable at eligible zooms. The RDP evidence records an operator inventory read and the
caller grant. A browser-to-RDP production smoke for inventory and request cancellation remains unrecorded.
See [RDP inventory status](https://github.com/tclare95/river-data-platform/blob/main/docs/INVENTORY.md).

## Backend dependency

Catalogue geography follows the [RDP consumer contract](https://github.com/tclare95/river-data-platform/blob/main/docs/CATALOGUE-GEOGRAPHY.md) and resolves from the managed catalogue. The adapter accepts older responses and omits malformed or unrecognised geography. The public projection includes verified river names, verified coordinates with their provider resolution, and allowlisted EA station evidence links. Retrieval time stays in the adapter.

## Catchment rainfall

Explorer opts into `rainfall=true` on the existing signed upstream-measurements call.
Deploy the compatible read service first. A 400 from an older service retries ordinary discovery.
The server projects observations and weights only for public, position-matched rainfall IDs and
filters inventory names through the same public provider list as area discovery. Unpublished
sites provide context only. The platform owns all spatial and temporal eligibility rules.
The panel opens on the platform's `gaugeSummary` for one period: the shared window, reporting count, gauge median, range
and wettest gauge, then each gauge. The browser never derives these figures. An older service without the field shows the
individual gauges only. A station whose completed trace is still loaded links to the panel without tracing again.
When tracing a selected level station, the catchment panel reads the existing seven-day history
endpoint at the same exclusive UTC hour and reuses the gap-aware chart. Changing the selection
cancels the chart read. Forecast services are independent.

Historical EA rainfall retains the provider quality and completeness flags. The readings table displays recognised complete intervals as Good or Unchecked. Accumulation uses the existing period bounds and eligibility from RDP.

## Calendar summaries

Measurement detail links use `?range=hour|day|week|month` for 168 hours, 365 days, 156 Monday weeks or 36 months.
They request whole elapsed UTC buckets in one signed observations call with `resolution`. The adapter validates the
series, bounds, counts, unit, datum and rainfall completeness and rejects truncated responses. Identical requests share one
read, cached for a minute. At most two summaries run per instance, within the three-read cap shared with river locates. No raw fallback. Fixture mode derives the same views from synthetic samples. Rainfall groups native
labels, so check the convention column before interpreting a physical period. Existing raw ranges, recent changes and
comparison retain their separate short windows.

RDP failures, timeouts and invalid responses show as unavailable. A 400 means the RDP read service predates
`resolution`, and a 422 means the gauge is too dense for the range. Neither shows as no readings.
Release the RDP read service to production before merging this UI, because a merge deploys production. Roll back
the UI first. See RDP's [rollout and measurements](https://github.com/tclare95/river-data-platform/blob/main/docs/HISTORY-AGGREGATION.md#rollout-and-rollback).
