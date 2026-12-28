# Product baseline

RDP UI is a **standalone river explorer**, distinct from isHPPOpen. It helps visitors understand what has actually been measured and how it changes over time.

The authoritative requirements live in RDP's [River Explorer OpenSpec](https://github.com/tclare95/river-data-platform/tree/main/openspec/changes/river-explorer-and-analysis) and [product vision](https://github.com/tclare95/river-data-platform/blob/main/docs/PRODUCT_VISION.md). This document guides UI decisions; it is not a second specification.

## Current Explorer

**Explore Great Britain’s rivers → select a station → inspect its measurements, compare them or trace upstream.**

- The map opens in Explore mode with published stations. Pan and zoom to browse regions. Zoom in for provider inventory where coverage is available. Layers filters the map by measurement type and publication status. Stations offers a searchable published list, including stations without verified positions, and works without a map.
- **Find gauge** searches station names, river names and public provider references across every listed station, without moving the map first. Each result says whether the station is published. Choose one to centre the map and open the station details. Layers and comparison selections stay in place. Use the Stations panel for published gauges without a verified map position.
- Selecting a marker opens station details at the current zoom and centre. Panning, zooming and inventory refresh keep the selection until the visitor switches or closes it. Map filters can hide markers while the selection remains available. Discoverable-only stations show known measurement types and explain observation availability.
- Add published measurements from station details, the station list or catchment results. Compare opens the shared chart and readings table for two to four compatible series. On narrow screens, one workspace panel opens at a time and station details can collapse to reveal the map.
- Trace river arms one map point or map centre selection. Selecting a station exits point-picking. Station details offer a direct upstream trace. A completed trace returns the map to Explore mode and keeps the catchment available until it is cleared or replaced.
- Copy Explorer link in Layers shares the viewport, filters, visible layers, selected station or trace and comparison presentation. Back and Forward restore deliberate choices. Map moves update the current history entry.
- Saved stores named views and favourite gauges in the current browser, without an account. A signed-in person can also keep views in their account, and choose to add the ones in this browser. Opening a view restores the map, layers, selection, comparison and trace. Follows in My measurements are separate.
- My Rivers shows the latest level or flow, its time and freshness, change over 1, 6 and 24 hours and a 48-hour sparkline for each followed gauge, or each favourite on this device when signed out. Order by river, biggest rise over six hours or name. It makes no judgement about paddling or safety.
- Detail: human-readable station name, original unit/datum, last observed time and freshness. A reading is stale after two intervals or 90 minutes, whichever is longer. Show no-observation, stale, unavailable and error states honestly.
- History: inspect bounded readings with gaps, source times and coverage uncertainty visible. Missing readings leave gaps.
- Attribution: source and original measurement provenance remain visible without distracting from the data.

## Compare and inspect changes

- Explorer and the dedicated comparison page use one timeline, labelled axes and an accessible readings table.
  Choose a rolling preset or fixed UTC dates, then move to the previous or next period.
- Shift each series by up to 24 hours in either direction. The chart retains source times and values for inspection.
  Level can be shown as absolute readings, change from the first displayed reading or a unitless 0–1 range for each
  series. Normalisation compares shape and requires a nonzero observed range.
- Station detail, map station panels and catchment results show recent observed level and flow summaries where
  sufficiently continuous readings support them and the latest is at most three hours old. Each change says when it ends. These can include 1-, 6- and 24-hour changes, a recent rate
  and trend, 24-hour extrema and a sparkline. Unsupported windows are shown as unavailable.

## Rainfall

Rainfall station pages open with accumulated depths for the previous 24, 48 and 72 hours and 7 days, ending at the latest whole UTC hour. The history chart opens on daily totals. Both the explorer comparison and the full comparison open on a rolling 24-hour total for each selected rainfall gauge.

The rainfall view selector offers native interval, hourly and daily totals, rolling 6-, 12-, 24-, 48- and 72-hour and 7-day totals, and cumulative depth since the selected chart start. Every view uses millimetres of rainfall. Daily buckets start at midnight UTC, including when UK clocks change.

The map offers observed 24-hour, 72-hour and 7-day accumulations for up to four visible published gauges per request, prioritising the selected gauge. Provider inventory markers can also show where rainfall is discoverable.

Totals show how many expected intervals or provider labels contributed. Partial totals show the sum of the eligible readings available, and windows with no usable readings are unavailable. Reported zero remains an observation. Indicative sums group UTC provider labels when the exact interval timing is unverified. Each gauge retains its own series and totals.

## Design direction

- **Simple, clean and calm.** Clear typography and generous but purposeful spacing; restrained river-green/slate palette.
- **No eyebrow or shoulder headings.** No empty marketing copy, redundant justifications, speculative badges, ornamental charts or dense dashboard chrome.
- Real data first. Explain uncertainty in plain language only where necessary for interpreting an observation.
- Mobile-first, keyboard-friendly, and no dependence on maps for core navigation.
- Progressive disclosure for advanced comparisons, derivations and history controls.

## Community pilot

When configured, sign in from a published measurement to follow it. Select a fresh, supported Environment Agency measurement with no published data to request collection. Verify the primary email first. **My measurements** shows follows, review decisions and publication links. A second account can track the same proposal without creating another collection. Operators review pending requests there and complete activation separately. Public browsing and reading remain anonymous. Published requests don’t count towards the limit of five. **Delete account** on the same page asks for a recent sign-in check, then removes the person’s follows, their link to any requests and the account. The requests stay.

## Release and verification

The Explorer capabilities above are merged through [UI #42](https://github.com/tclare95/river-data-platform-ui/pull/42).
[Main CI](https://github.com/tclare95/river-data-platform-ui/actions/runs/46291536603) passed, and
[Vercel reported a completed deployment](https://vercel.com/tclare95s-projects/river-data-platform-ui/9jo7brkNAPf1Q4ur8CiKTXiE2pUN)
on 29 November 2026. The [20 November MVP acceptance](MVP.md) verifies the earlier observation journey.
See [stage access and outstanding checks](ARCHITECTURE.md#deployment-configuration) for the later slices.

## Roadmap

C6–C10 remain open. The [RDP product plan](https://github.com/tclare95/river-data-platform/blob/main/docs/STANDALONE_PRODUCT_PLAN.md)
tracks proposed work. C9 owns account and community-collection requirements. Explorer URLs represent public view
settings. Named, persisted playgrounds with accounts and sharing are a separate product capability.
