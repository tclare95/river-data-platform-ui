const time = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  day: "numeric",
  month: "short",
});

/** Formats an RDP UTC timestamp for UK readers, keeping the original string for `<time dateTime>`. */
export function formatTime(timestamp: string): string {
  return time.format(new Date(Date.parse(timestamp.replace(/(\.\d{3})\d+Z$/, "$1Z"))));
}

/** "30 days old" from two days on, when a date and time alone can pass for a current reading. */
export function ageInDays(timestamp: string, now = Date.now()): string | null {
  const days = Math.floor((now - Date.parse(timestamp.slice(0, 19) + "Z")) / 86_400_000);
  return days >= 2 ? `${days.toLocaleString("en-GB")} days old` : null;
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
});

/** The UK time of day, for a recent moment whose date is already clear. */
export function formatClock(timestamp: string): string {
  return clock.format(new Date(Date.parse(timestamp.replace(/(\.\d{3})\d+Z$/, "$1Z"))));
}

export function formatNumber(
  value: number,
  unit: string,
  options?: Pick<Intl.NumberFormatOptions, "signDisplay">,
): string {
  return `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3, ...options }).format(value)} ${unit}`;
}

export function formatPeriod(seconds: number): string {
  return seconds % 3600 === 0
    ? `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`
    : `${seconds / 60} minutes`;
}

export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const list = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** "a", "a and b", "a, b and c". */
export function listJoin(items: readonly string[]): string {
  return list.format(items);
}
