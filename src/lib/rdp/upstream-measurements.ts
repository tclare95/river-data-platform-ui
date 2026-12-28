import "server-only";
import {
  array,
  fail,
  finite,
  integer,
  isMeasurementId,
  MAX_PUBLISHED_MEASUREMENTS,
  object,
  oneOf,
  parseLocation,
  string,
  timestamp,
  type Measurement,
} from "./contract";
import { PUBLIC_SOURCES, publicMeasurements, toPublicMeasurement } from "./public";
import {
  parseRiverMatchStatus,
  parseRiverPosition,
  parseRiverRelease,
  riverSamplePath,
} from "./river-tracer";

export const UPSTREAM_MEASUREMENTS_PATH = "/v1/river/upstream-measurements";
export const MAX_UPSTREAM_MEASUREMENTS_BYTES = 4 * 1024 * 1024;

export function isRiverReleaseToken(value: unknown): value is string {
  return typeof value === "string" && value.length === 16 && /^[a-f0-9]+$/.test(value);
}

export type UpstreamMeasurementQuery = {
  lon: string;
  lat: string;
  release?: string;
  rainfall?: boolean;
};

const outcome = oneOf(["available", "location_not_matched", "catchment_unavailable"]);
const parameter = oneOf(["level", "flow", "rainfall"]);
const completeness = oneOf(["complete", "incomplete"]);
const geographicRelationship = oneOf(["within_catchment"]);
const networkRelationship = oneOf(["not_assessed", "not_applicable"]);
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function id(value: unknown) {
  const text = string(value);
  return text.trim() === text && identifier.test(text) ? text : fail();
}

function nonNegative(value: unknown) {
  const number = finite(value);
  return number >= 0 ? number : fail();
}

function stationCount(value: unknown) {
  const count = integer(value);
  return count >= 0 && count <= MAX_PUBLISHED_MEASUREMENTS ? count : fail();
}

function validateSample(sample: unknown, upstream: unknown, token: string) {
  const { basinId, sampleId, reachId, position, snapOffsetM } = object(sample);
  const basin = id(basinId);
  const sampleKey = id(sampleId);
  if (!/^[0-9]{1,9}$/.test(basin) || !/^[0-9]{1,12}$/.test(sampleKey)) fail();
  const path = riverSamplePath(token, basin, sampleKey, "upstream");
  if (upstream !== path) fail();
  id(reachId);
  parseRiverPosition(position);
  nonNegative(snapOffsetM);
}

export function parseUpstreamMeasurements(body: unknown, query: UpstreamMeasurementQuery) {
  const root = object(body);
  const status = outcome(root.status);
  const { release, token } = parseRiverRelease(root.release);
  const { longitude, latitude } = object(root.point);
  const match = object(root.match);
  const matchStatus = parseRiverMatchStatus(match.status);
  string(match.reason);
  if (
    longitude !== Number(query.lon) ||
    latitude !== Number(query.lat) ||
    (query.release !== undefined && token !== query.release)
  )
    fail();

  const base = { release, matchStatus };
  if (status !== "available") {
    if (
      root.catchment !== undefined ||
      root.data !== undefined ||
      root.meta !== undefined ||
      root.networkCoverage !== undefined
    )
      fail();
    if (status === "location_not_matched") {
      if (
        matchStatus === "Matched" ||
        root.canonicalSample !== undefined ||
        root.upstream !== undefined
      )
        fail();
    } else {
      if (matchStatus !== "Matched") fail();
      string(root.reason);
      if (root.canonicalSample !== undefined || root.upstream !== undefined)
        validateSample(root.canonicalSample, root.upstream, token);
    }
    return { ...base, status };
  }

  if (matchStatus !== "Matched") fail();
  validateSample(root.canonicalSample, root.upstream, token);
  const catchment = object(root.catchment);
  const areaKm2 = finite(catchment.areaKm2);
  const pourPointOffsetM = nonNegative(catchment.pourPointOffsetM);
  nonNegative(catchment.offsetFromCanonicalSampleM);
  id(catchment.sampleId);
  id(catchment.reachId);
  string(catchment.selection);
  if (areaKm2 <= 0) fail();

  const network = object(root.networkCoverage);
  array(network.reasons, 40).forEach(string);
  const networkCoverage = { completeness: completeness(network.completeness) };

  const stationIds = new Set<string>();
  const measurementIds = new Set<string>();
  const stations = array(root.data, MAX_PUBLISHED_MEASUREMENTS).map((value) => {
    const row = object(value);
    const stationId = id(row.stationId);
    if (stationIds.has(stationId)) fail();
    stationIds.add(stationId);
    const location = parseLocation(object(row.location));
    if (location.status !== "verified") return fail();
    const measurements = array(row.measurements, MAX_PUBLISHED_MEASUREMENTS).map((value) => {
      const row = object(value);
      const { measurementId } = row;
      if (!isMeasurementId(measurementId) || measurementIds.has(measurementId)) return fail();
      measurementIds.add(measurementId);
      const kind = parameter(row.parameter);
      const relationship = networkRelationship(row.networkRelationship);
      if (relationship !== (kind === "rainfall" ? "not_applicable" : "not_assessed")) fail();
      return { measurementId, parameter: kind, networkRelationship: relationship };
    });
    if (measurements.length === 0 || measurementIds.size > MAX_PUBLISHED_MEASUREMENTS) fail();
    return {
      stationId,
      provider: string(row.provider),
      location,
      geographicRelationship: geographicRelationship(row.geographicRelationship),
      measurements,
    };
  });

  const meta = object(root.meta);
  const wireCounts = object(meta.counts);
  const counts = {
    withinCatchment: stationCount(wireCounts.withinCatchment),
    outside: stationCount(wireCounts.outside),
    unknown: stationCount(wireCounts.unknown),
    ambiguous: stationCount(wireCounts.ambiguous),
    nearBoundary: stationCount(wireCounts.nearBoundary),
  };
  const scope = oneOf(["published_rainfall_level_flow"])(meta.scope);
  const retrievedAt = timestamp(meta.retrievedAt);
  const complete = counts.unknown + counts.ambiguous + counts.nearBoundary === 0;
  if (
    meta.complete !== complete ||
    counts.withinCatchment !== stations.length ||
    measurementIds.size + counts.outside + counts.unknown + counts.ambiguous + counts.nearBoundary >
      MAX_PUBLISHED_MEASUREMENTS
  )
    fail();

  return {
    ...base,
    status,
    catchment: { id: id(catchment.id), areaKm2, pourPointOffsetM },
    networkCoverage,
    rainfall: root.rainfall == null ? undefined : parseRainfall(root.rainfall),
    stations,
    meta: { scope, retrievedAt, complete, counts },
  };
}

const durations = [6, 12, 24, 48, 72, 168];
function windows<T>(
  value: unknown,
  parse: (row: Record<string, unknown>, hours: number, index: number) => T,
) {
  const rows = array(value, 6);
  if (rows.length !== 6) fail();
  return rows.map((v, i) => {
    const row = object(v);
    if (row.hours !== durations[i]) fail();
    return parse(row, durations[i], i);
  });
}

function parseGaugeSummary(
  value: unknown,
  gauges: readonly {
    measurementId: string;
    windows: readonly { eligible: number; totalMm: number | null }[];
  }[],
  unavailable: number,
) {
  const row = object(value);
  const eligibleGauges = integer(row.eligibleGauges);
  if (eligibleGauges !== gauges.length + unavailable || row.unavailableGauges !== unavailable)
    fail();
  const share = (value: unknown) => {
    if (value == null) return null;
    const number = nonNegative(value);
    return number <= 1 ? number : fail();
  };
  const depth = (value: unknown) => (value == null ? null : nonNegative(value));
  return {
    eligibleGauges,
    unavailableGauges: unavailable,
    windows: windows(row.windows, (w, hours, i) => {
      const from = timestamp(w.from);
      const to = timestamp(w.to);
      // The counts must describe the gauges listed beside them.
      const reporting = gauges.filter((g) => g.windows[i].totalMm !== null);
      const partialGauges = gauges.filter(
        ({ windows }) => windows[i].totalMm === null && windows[i].eligible > 0,
      ).length;
      const silentGauges = gauges.length - reporting.length - partialGauges;
      const medianMm = depth(w.medianMm);
      const minMm = depth(w.minMm);
      const maxMm = depth(w.maxMm);
      const wettestMeasurementIds = array(w.wettestMeasurementIds, 50).map(id);
      if (
        Date.parse(from) >= Date.parse(to) ||
        w.reportingGauges !== reporting.length ||
        w.partialGauges !== partialGauges ||
        w.silentGauges !== silentGauges ||
        (medianMm !== null) !== reporting.length > 1 ||
        (minMm !== null) !== reporting.length > 0 ||
        (maxMm !== null) !== reporting.length > 0 ||
        (minMm ?? 0) > (medianMm ?? minMm ?? 0) ||
        (medianMm ?? 0) > (maxMm ?? 0) ||
        wettestMeasurementIds.some(
          (key) =>
            !reporting.some((g) => g.measurementId === key && g.windows[i].totalMm === maxMm),
        )
      )
        fail();
      return {
        hours,
        from,
        to,
        reportingGauges: reporting.length,
        partialGauges,
        silentGauges,
        completeness: share(w.completeness),
        fractionWithin10Km: share(w.fractionWithin10Km),
        medianMm,
        minMm,
        maxMm,
        wettestMeasurementIds,
      };
    }),
  };
}

function parseRainfall(value: unknown) {
  const row = object(value);
  const status = oneOf(["available", "too_many"])(row.status);
  const inv = row.inventory == null ? null : object(row.inventory);
  const sources = inv
    ? array(inv.sources, 12).flatMap((v) => {
        const s = object(v),
          provider = string(s.providerId);
        return Object.hasOwn(PUBLIC_SOURCES, provider)
          ? [
              {
                provider,
                label: PUBLIC_SOURCES[provider].label,
                status: oneOf(["fresh", "stale", "expired", "unavailable", "failed", "unknown"])(
                  s.status,
                ),
                attribution: PUBLIC_SOURCES[provider].attribution,
              },
            ]
          : [];
      })
    : [];
  const inventory = inv && {
    complete: inv.complete === true && sources.length === array(inv.sources, 12).length,
    uncertain: integer(inv.uncertain),
    sites: array(inv.sites, 500)
      .map((v) => {
        const s = object(v);
        return { name: string(s.name), provider: string(s.provider) };
      })
      .filter((site) =>
        sources.some(
          (s) => s.provider === site.provider && (s.status === "fresh" || s.status === "stale"),
        ),
      ),
    sources,
  };
  const gauges = array(status === "too_many" ? [] : row.gauges, 50).map((v) => {
    const g = object(v);
    return {
      measurementId: id(g.measurementId),
      freshness: oneOf(["fresh", "stale", "unknown"])(g.freshness),
      latestLabel: g.latestLabel == null ? null : timestamp(g.latestLabel),
      windows: windows(g.windows, (w, hours) => {
        const expected = hours * 4,
          eligible = integer(w.eligible),
          absent = integer(w.absent),
          ineligible = integer(w.ineligible);
        if (
          w.expected !== expected ||
          Math.min(eligible, absent, ineligible) < 0 ||
          eligible + absent + ineligible !== expected
        )
          fail();
        const totalMm = w.totalMm == null ? null : nonNegative(w.totalMm);
        if ((eligible === expected) !== (totalMm !== null)) fail();
        return {
          hours,
          eligible,
          expected,
          absent,
          ineligible,
          totalMm,
          convention: oneOf(["period_start", "period_end", "unverified", "mixed"])(w.convention),
        };
      }),
    };
  });
  if (new Set(gauges.map((g) => g.measurementId)).size !== gauges.length) fail();
  const unavailable = array(row.unavailable ?? [], 50).map(id);
  let gaugeSummary: ReturnType<typeof parseGaugeSummary> | undefined;
  try {
    if (row.gaugeSummary != null)
      gaugeSummary = parseGaugeSummary(row.gaugeSummary, gauges, unavailable.length);
  } catch {
    // The summary only repeats the gauges, so a bad one is left out and the gauges still show.
  }
  const a = row.area == null ? null : object(row.area);
  const weights = a
    ? array(a.weights, 50).map((v) => {
        const w = object(v);
        return { key: id(w.key), weight: nonNegative(w.weight) };
      })
    : [];
  const area = a && {
    method: oneOf(["thiessen-grid-v1"])(a.method),
    cellSizeM: nonNegative(a.cellSizeM),
    weights,
    within10: nonNegative(object(a.coverage).fractionWithin10Km),
    windows: windows(a.windows, (w, hours, i) => {
      const status = oneOf([
        "estimated",
        "sparse",
        "incomplete_trace",
        "stale_or_missing",
        "incomplete",
        "timing_uncertain",
      ])(w.status);
      const estimateMm = status === "estimated" ? nonNegative(w.estimateMm) : null;
      if (estimateMm !== null) {
        const contributors = weights.map((w) => gauges.find((g) => g.measurementId === w.key));
        const convention = contributors[0]?.windows[i].convention;
        if (
          (convention !== "period_start" && convention !== "period_end") ||
          new Set(contributors).size !== weights.length ||
          weights.some((w) => w.weight <= 0 || w.weight > 0.6) ||
          nonNegative(object(a.coverage).fractionWithin10Km) < 0.9 ||
          nonNegative(object(a.coverage).meanDistanceKm) > 5 ||
          nonNegative(object(a.coverage).unrepresentedFraction) !== 0 ||
          weights.filter((w) => w.weight >= 0.05).length < 3 ||
          Math.abs(weights.reduce((sum, w) => sum + w.weight, 0) - 1) > 1e-6 ||
          contributors.some(
            (g) =>
              g?.freshness !== "fresh" ||
              g.windows[i].totalMm === null ||
              g.windows[i].convention !== convention,
          )
        )
          fail();
      }
      return { hours, status, estimateMm };
    }),
  };
  return {
    status,
    end: status === "available" ? timestamp(row.end) : null,
    uncertain: integer(row.uncertain),
    unlocated: integer(row.unlocated),
    unavailable,
    inventory,
    gauges,
    gaugeSummary,
    area,
  };
}

export type UpstreamMeasurements = ReturnType<typeof parseUpstreamMeasurements>;

export function toPublicUpstreamMeasurements(
  result: UpstreamMeasurements,
  catalogue: readonly Measurement[],
) {
  if (result.status !== "available") return result;
  const approved = new Map(publicMeasurements(catalogue).map((row) => [row.measurementId, row]));
  const { stations, ...metadata } = result;
  const data = stations.flatMap((station) => {
    const measurements = station.measurements.flatMap((entry) => {
      const measurement = approved.get(entry.measurementId);
      const position = measurement?.location;
      if (
        !measurement ||
        measurement.stationId !== station.stationId ||
        measurement.provider !== station.provider ||
        measurement.parameter !== entry.parameter ||
        position?.status !== "verified" ||
        position.longitude !== station.location.longitude ||
        position.latitude !== station.location.latitude ||
        position.precisionMetres !== station.location.precisionMetres
      )
        return [];
      return [
        { ...toPublicMeasurement(measurement), networkRelationship: entry.networkRelationship },
      ];
    });
    return measurements.length > 0
      ? [{ geographicRelationship: station.geographicRelationship, measurements }]
      : [];
  });
  const omittedMeasurements =
    stations.reduce((total, station) => total + station.measurements.length, 0) -
    data.reduce((total, station) => total + station.measurements.length, 0);
  const rainIds = new Set(
    data.flatMap((s) =>
      s.measurements
        .filter((m) => m.parameter === "rainfall" && m.periodSeconds === 900 && m.unit === "mm")
        .map((m) => m.measurementId),
    ),
  );
  const rain = metadata.rainfall;
  const rainfall =
    rain &&
    rain.unavailable.every((key) => rainIds.has(key)) &&
    rain.gauges.every((g) => rainIds.has(g.measurementId)) &&
    (!rain.area || rain.area.weights.every((w) => rainIds.has(w.key)))
      ? rain
      : undefined;
  return { ...metadata, rainfall, data, omittedMeasurements };
}

export type PublicUpstreamMeasurements = ReturnType<typeof toPublicUpstreamMeasurements>;
