import "server-only";
import { createHash } from "node:crypto";
import {
  INVENTORY_BOUNDS,
  type InventoryBounds,
  type InventoryCoverage,
  type InventorySearch,
  type InventoryStation,
} from "../inventory";
import { stationName } from "../labels";
import { SEARCH_RESULTS } from "../station-search";
import { epochMs, isMeasurementId } from "./contract";
import { RdpError } from "./errors";
import { PUBLIC_SOURCES } from "./public";

export const DISCOVERY_AREA_PATH = "/v1/discovery/area";
export const INVENTORY_PAGE_SIZE = 200;

const validInventoryCursor = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(value);

function invalid(): never {
  throw new RdpError("RESPONSE_CONTRACT_ERROR");
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown, limit = 200) {
  return typeof value === "string" && value.trim() && value.length <= limit ? value : null;
}

function publicSource(provider: string) {
  return Object.hasOwn(PUBLIC_SOURCES, provider) ? PUBLIC_SOURCES[provider] : undefined;
}

function coverageRow(input: unknown): InventoryCoverage {
  const row = record(input);
  const providerId = text(row.providerId) ?? invalid();
  const source = publicSource(providerId);
  const knownLabels: Record<string, string> = {
    sepa: "Scottish Environment Protection Agency",
  };
  const status = row.status;
  return {
    providerId,
    label:
      source?.label ??
      (Object.hasOwn(knownLabels, providerId) ? knownLabels[providerId] : providerId),
    status:
      status === "not_integrated"
        ? status
        : source &&
            (status === "fresh" ||
              status === "stale" ||
              status === "expired" ||
              status === "unavailable" ||
              status === "failed")
          ? status
          : "unknown",
    lastVerifiedAt:
      typeof row.lastVerifiedAt === "string" && Number.isFinite(epochMs(row.lastVerifiedAt))
        ? row.lastVerifiedAt
        : null,
    unpositioned:
      typeof row.unpositioned === "number" &&
      Number.isSafeInteger(row.unpositioned) &&
      row.unpositioned >= 0
        ? row.unpositioned
        : null,
    measureDetailPartial: row.measureDetail === "partial",
    attribution: source?.attribution,
  };
}

export function parseInventoryPage(body: unknown, bounds: InventoryBounds) {
  const page = record(body);
  if (
    page.mode !== "area" ||
    page.view !== "consumer" ||
    page.complete !== false ||
    !Array.isArray(page.stations) ||
    page.stations.length > INVENTORY_PAGE_SIZE ||
    !Array.isArray(page.coverage) ||
    page.coverage.length === 0 ||
    (page.continuation !== null &&
      (!validInventoryCursor(page.continuation) || !page.stations.length))
  )
    invalid();

  const coverage = page.coverage.map(coverageRow);
  const stations = stationRows(page.stations, coverage, bounds, "within_bounding_box");
  return { stations, coverage, continuation: page.continuation };
}

const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

export function parseInventorySearch(body: unknown): InventorySearch {
  const page = record(body);
  if (
    page.mode !== "search" ||
    page.view !== "consumer" ||
    page.complete !== false ||
    page.continuation !== null ||
    !Array.isArray(page.stations) ||
    page.stations.length > SEARCH_RESULTS ||
    !count(page.matched) ||
    page.matched < page.stations.length ||
    !Array.isArray(page.coverage) ||
    page.coverage.length === 0
  )
    invalid();
  const { unpositioned } = record(page.counts);
  if (!count(unpositioned)) invalid();
  const coverage = page.coverage.map(coverageRow);
  return {
    stations: stationRows(page.stations, coverage, [...INVENTORY_BOUNDS], "text_match"),
    coverage,
    matched: page.matched,
    complete: page.matched === page.stations.length,
    unpositioned,
  };
}

function stationRows(
  rows: readonly unknown[],
  coverage: readonly InventoryCoverage[],
  [west, south, east, north]: InventoryBounds,
  relationship: "within_bounding_box" | "text_match",
) {
  const stations: InventoryStation[] = [];
  for (const input of rows) {
    const row = record(input);
    const provider = text(row.providerId) ?? invalid();
    if (!publicSource(provider)) continue;
    const key = text(row.key) ?? invalid();
    if (
      !coverage.some(
        (entry) =>
          entry.providerId === provider && (entry.status === "fresh" || entry.status === "stale"),
      )
    )
      continue;
    const { longitude, latitude, precisionMetres, status, crs } = record(row.location);
    if (
      !key.startsWith(provider + ":") ||
      row.relationship !== relationship ||
      status !== "verified" ||
      crs !== "EPSG:4326" ||
      typeof longitude !== "number" ||
      typeof latitude !== "number" ||
      !(longitude >= west && longitude <= east && latitude >= south && latitude <= north) ||
      typeof precisionMetres !== "number" ||
      ![1, 10, 100, 1000].includes(precisionMetres) ||
      !Array.isArray(row.measures)
    )
      invalid();

    const measures = new Map<string, InventoryStation["measures"][number]>();
    for (const input of row.measures) {
      const measure = record(input);
      const { status, measurementId } = record(measure.rdp);
      if (status === "published" && !isMeasurementId(measurementId)) invalid();
      const item: InventoryStation["measures"][number] = {
        status: status === "published" || status === "not_published" ? status : "unknown",
        parameter: text(measure.parameter, 80),
        qualifier: text(measure.qualifier, 80),
        measurementId:
          status === "published" && isMeasurementId(measurementId) ? measurementId : null,
      };
      if (
        status === "not_published" &&
        measure.support === "supported" &&
        !row.stationIssue &&
        row.referenceStatus === "unique" &&
        provider === "environment-agency" &&
        coverage.some((c) => c.providerId === provider && c.status === "fresh") &&
        typeof measure.providerMeasureId === "string" &&
        /^[A-Za-z0-9_-]{1,120}$/.test(measure.providerMeasureId)
      ) {
        item.requestKey = createHash("sha256")
          .update(provider + ":" + measure.providerMeasureId)
          .digest("hex");
      }
      measures.set(JSON.stringify(item), item);
    }
    const watercourse = record(row.watercourse);
    const stationReference = text(row.stationReference) ?? undefined;
    stations.push({
      key,
      stationReference,
      name: stationName(text(row.label) ?? stationReference ?? "Unnamed station", stationReference),
      watercourse:
        watercourse.status === "provider_stated"
          ? (text(watercourse.name) ?? undefined)
          : undefined,
      position: { longitude, latitude, precisionMetres },
      measures: [...measures.values()],
    });
  }
  return stations;
}
