import type { GaugeReading } from "@/lib/rdp/gauge-reading";
import type { PublicMeasurement } from "@/lib/rdp/public";

/** The follow limit, and twice the favourites limit. */
export const MAX_IDS = 100;
export const MAX_STATIONS = 50;

export type Gauge = { measurement: PublicMeasurement; reading: GaugeReading | null };
export type GaugesResponse = {
  gauges: Gauge[];
  /** Requested IDs that aren't published. */
  missing: string[];
  servedAt: string;
};

export const ORDERS = { river: "River", rise: "Biggest rise", name: "Name" } as const;
export type Order = keyof typeof ORDERS;
export const isOrder = (value: unknown): value is Order =>
  typeof value === "string" && Object.hasOwn(ORDERS, value);

/** An overnight rise shows over six hours, and fewer gaps break it than 24 hours. */
export const RISE_HOURS = 6;

export type GaugeGroup = { title: string | null; gauges: Gauge[] };

const collator = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });
const PARAMETER_ORDER = ["level", "flow", "rainfall"];
const parameterRank = ({ measurement }: Gauge) => {
  const rank = PARAMETER_ORDER.indexOf(measurement.parameter);
  return rank < 0 ? PARAMETER_ORDER.length : rank;
};
const byName = (a: Gauge, b: Gauge) =>
  collator.compare(a.measurement.name, b.measurement.name) ||
  collator.compare(a.measurement.stationId, b.measurement.stationId) ||
  parameterRank(a) - parameterRank(b);

function groupBy(gauges: readonly Gauge[], title: (gauge: Gauge) => string) {
  const groups = new Map<string, Gauge[]>();
  for (const gauge of gauges) {
    const key = title(gauge);
    groups.set(key, [...(groups.get(key) ?? []), gauge]);
  }
  return [...groups].map(([title, gauges]) => ({ title, gauges }));
}

/** Neighbours at one station share a card. Lists ranked by measurement type never have any. */
export function stationCards(gauges: readonly Gauge[]): Gauge[][] {
  const cards: Gauge[][] = [];
  for (const gauge of gauges) {
    const card = cards.at(-1);
    if (card?.[0].measurement.stationId === gauge.measurement.stationId) card.push(gauge);
    else cards.push([gauge]);
  }
  return cards;
}

const NO_RIVER = "River not listed";
const RISE_TITLES: Readonly<Record<string, string>> = {
  level: `Water level, change over ${RISE_HOURS} hours`,
  flow: `Flow, change over ${RISE_HOURS} hours`,
  rainfall: "Rainfall, 24-hour total",
};

/** Metres, cubic metres per second and millimetres of rain can't be ranked together, so each has its own list. */
export function arrangeGauges(
  gauges: readonly Gauge[],
  order: Order,
  change: (gauge: Gauge) => number | null,
): GaugeGroup[] {
  const sorted = [...gauges].sort(byName);
  // A heading only helps when at least one river is known.
  if (order === "name" || (order === "river" && !gauges.some((g) => g.measurement.watercourseName)))
    return [{ title: null, gauges: sorted }];
  if (order === "river")
    return groupBy(sorted, ({ measurement }) => measurement.watercourseName ?? NO_RIVER).sort(
      (a, b) =>
        Number(a.title === NO_RIVER) - Number(b.title === NO_RIVER) ||
        collator.compare(a.title, b.title),
    );
  sorted.sort((a, b) => {
    const [x, y] = [change(a), change(b)];
    // A change that can't be calculated goes last. It isn't zero.
    return x === null || y === null ? Number(x === null) - Number(y === null) : y - x;
  });
  return groupBy(
    sorted.sort((a, b) => parameterRank(a) - parameterRank(b)),
    ({ measurement: { parameter } }) => RISE_TITLES[parameter] ?? "Other",
  );
}
