import type { Metadata } from "next";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "About" };

export default function AboutPage() {
  return (
    <PageMain>
      <PageHeader title="About" />
      <div className="mt-6 max-w-copy space-y-7 leading-relaxed [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_p+p]:mt-2 [&_h2]:scroll-mt-6">
        <section>
          <h2 id="sources">Data and map sources</h2>
          <p>
            Contains Environment Agency data licensed under the{" "}
            <a
              className="link"
              href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
            >
              Open Government Licence v3.0
            </a>
            . Each measurement lists its source, units and reporting interval.
          </p>
          <p>
            Contains Natural Resources Wales information © Natural Resources Wales and Database
            Right. All rights Reserved. Licensed under the same licence. These readings are
            unvalidated and have no quality flag.
          </p>
          <p>
            Base map by{" "}
            <a className="link" href="https://openfreemap.org/">
              OpenFreeMap
            </a>{" "}
            · ©{" "}
            <a className="link" href="https://www.openstreetmap.org/copyright">
              OpenStreetMap contributors
            </a>
            . River traces show the network version and source where available.
          </p>
        </section>
        <section>
          <h2 id="coverage">Data coverage</h2>
          <p>
            Station coverage varies across Great Britain. Zoom in for additional stations. A
            published station has at least one published measurement. Other stations may have no
            published data or unknown availability. Some published stations are not being collected
            and show their last known reading. The station list includes published measurements
            without a verified map position.
          </p>
          <p>
            Partial coverage means known gaps. Unverified coverage means there may be gaps even when
            the chart looks continuous. Verified dates come from a review of the record, not from
            the number of readings. Missing readings leave gaps and never count as zero.
          </p>
        </section>
        <section>
          <h2 id="readings">Reading times and quality</h2>
          <p>
            Reading time comes from the station. Saved time marks when we stored the reading. Source
            checks show when we last asked for data. Times are UK local time unless marked UTC.
          </p>
          <p>
            A reading is stale after 90 minutes, or after two reporting intervals if that is longer.
            Stale readings show the last known value. Unknown freshness means we can’t tell how
            current it is. A new measurement can have no readings yet. Unavailable means we couldn’t
            retrieve the data.
          </p>
          <p>
            Recent changes compare the latest reading with nearby readings 1, 6 and 24 hours
            earlier. Trends use the rate over roughly the last hour. Gaps or outdated readings can
            prevent a calculation.
          </p>
        </section>
        <section>
          <h2 id="catchments">Catchments and upstream stations</h2>
          <p>
            The shaded area models where water drains to a river outlet. The outlet can be
            downstream of the matched river point, so the area may include extra drainage. Trace a
            point to see its boundary where available. Overview boundaries are unavailable.
          </p>
          <p>
            Results include published rainfall, level and flow measurements inside the modelled
            boundary. We exclude missing or uncertain locations, including those too close to the
            boundary to place confidently. A location inside the area alone cannot confirm an
            upstream river connection.
          </p>
        </section>
        <section>
          <h2 id="rainfall">Rainfall totals</h2>
          <p>
            The catchment panel shows a gauge total only when every expected reading is usable. Each
            reading covers 15 minutes. Where timing is uncertain, totals follow the source
            timestamps.
          </p>
          <p>
            The gauge median is the middle of the complete gauge totals. It describes those gauges,
            not rainfall across the catchment. Gauges with missing readings have no total. The
            number of gauges reporting can differ between periods.
          </p>
          <p>
            The catchment estimate assigns each grid cell to its nearest gauge inside the boundary
            (the Thiessen method). At least three gauges must each represent 5% or more of the area.
            Every gauge used must have a reading from the last 30 minutes, so one late gauge leaves
            the estimate unavailable, even before that gauge is labelled stale. Sparse coverage,
            gaps or uncertain timing can also prevent an estimate. Local storms and elevation
            differences can still affect accuracy.
          </p>
          <p>
            Gauge charts add valid rainfall depths in millimetres. Counts show how many expected
            intervals contributed. A partial total includes only the readings available. If none
            qualify, the total is unavailable. A recorded zero means no rain.
          </p>
          <p>
            Verified intervals count only when the whole interval fits. Indicative totals use the
            source’s time labels when exact timing is unverified. Missing, suspect and negative
            depths are excluded.
          </p>
          <p>
            Days start at midnight UTC. The first and last days can be partial. Rolling totals look
            back from each point. Cumulative totals start at the beginning of the chart.
          </p>
        </section>
        <section>
          <h2 id="comparison">Comparing measurements</h2>
          <p>
            Compare two to four measurements on up to two axes. Different measurement types, units,
            level reference points (datums) or rainfall periods can require separate axes. Levels
            with different or unknown datums can’t be compared as heights.
          </p>
          <p>
            Change starts from each gauge’s first displayed reading. Relative levels scale each
            gauge from its own minimum (0) to maximum (1) in the selected period. Similar shapes
            don’t imply equal flow, river conditions or navigability.
          </p>
        </section>
        <section>
          <h2 id="offsets">Time offsets</h2>
          <p>
            Shift a series by up to 24 hours to compare patterns. For example, +60 minutes displays
            a 09:00 reading at 10:00. The table keeps the original time and value. An offset doesn’t
            measure how long water takes to travel.
          </p>
        </section>
        <section>
          <h2 id="safety">Safety</h2>
          <p>
            Readings and river traces can be delayed or incomplete. They cannot tell you whether
            water is safe to enter or navigate. Check official warnings and local advice.
          </p>
        </section>
      </div>
    </PageMain>
  );
}
