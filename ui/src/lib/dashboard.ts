import { normalizeProvider } from "$lib/provider";

const MIN_PROJECTION_TIME_PCT = 5;

/** An explicit per-channel color that overrides the zone's auto-derived
 *  shade — a literal hex, not a hue, so it does not adapt across light/dark/
 *  super-dark the way the derived shades do. Absent channels keep deriving
 *  from `hue`/`saturation` as before. */
export type PaceZoneOverrides = {
  bg?: string;
  border?: string;
  text?: string; // Legacy saved preference, ignored by the dashboard.
};

/**
 * A user-editable band of the pace bar. `upTo` is this zone's exclusive upper
 * bound on the pace delta (usage% minus time-elapsed%, in percentage points);
 * `null` only on the last zone, which is open-ended above. Zones are a sorted,
 * contiguous, non-overlapping list by construction — there's no separate min,
 * since it's always the previous zone's `upTo` (the first zone is open-ended
 * below).
 */
export type PaceZone = {
  id: string;
  upTo: number | null;
  hue: number;
  saturation: number;
  label: string;
  overrides?: PaceZoneOverrides;
};

/** The zone whose range contains `delta`, walking zones in order since each
 *  one's range ends where the next begins. */
export function matchZone(delta: number, zones: PaceZone[]): PaceZone {
  return zones.find((z) => z.upTo == null || delta < z.upTo) ?? zones[zones.length - 1];
}

/**
 * How far usage runs ahead of an even pace, in percentage points, rounded to
 * match the "+N%" shown under the bar. Drives the zone colour instead of the
 * projection: a ratio explodes early in a window (2% used at 1% elapsed
 * projects to 200%), while the absolute gap stays small until real budget
 * has been burned ahead of time.
 */
export function paceDelta(pct: number, timePct: number): number {
  return Math.round(pct - timePct);
}

/** Format a pace delta percentage with an explicit sign and Unicode minus. */
export function formatPaceDelta(delta: number): string {
  return delta > 0 ? `+${delta}%` : delta < 0 ? `−${Math.abs(delta)}%` : "0%";
}

/**
 * Estimate usage at reset. Backend predictions win when available; otherwise
 * extrapolate linearly. Early in a window the elapsed time is floored so a
 * few minutes of usage can't explode the projection — but heavy early usage
 * still projects over pace instead of collapsing to the current value.
 */
export function projectedPeak(
  pct: number,
  timePct: number,
  predicted: number | null,
): number {
  if (predicted != null) return predicted;
  return (pct / Math.max(timePct, MIN_PROJECTION_TIME_PCT)) * 100;
}

/** Format the reset instant exactly enough to display and copy. */
export function formatResetTimestamp(
  iso: string | null | undefined,
  locales?: Intl.LocalesArgument,
  timeZone?: string,
): string {
  if (!iso) return "—";

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat(locales, {
    dateStyle: "medium",
    timeStyle: "long",
    timeZone,
  }).format(date);
}

/** Compact local reset timestamp for the dashboard's single-line detail row. */
export function formatCompactResetTimestamp(
  iso: string | null | undefined,
  timeZone?: string,
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";

  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${part("weekday")} ${part("day")} ${part("month")} at ${part("hour")}:${part("minute")}`;
}

/**
 * Length of a rolling window in ms, from the seconds the provider reported.
 * Falls back for payloads from a backend that predates the field.
 */
export function windowMs(seconds: number | null | undefined, fallbackMs: number): number {
  return seconds != null && seconds > 0 ? seconds * 1000 : fallbackMs;
}

/**
 * Name a rolling window after its actual length ("5-hour", "7-day") rather than
 * assuming Claude's pair, so a provider reporting a different period is labelled
 * for what it is instead of being mislabelled.
 */
export function windowLabel(ms: number): string {
  const hours = Math.round(ms / 3_600_000);
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24}-day`;
  if (hours >= 1) return `${hours}-hour`;
  return `${Math.max(1, Math.round(ms / 60_000))}-minute`;
}

/**
 * Whether to draw the short-window bar. ChatGPT accounts can report only a
 * weekly window; drawing a 0% 5-hour bar for them would be inventing data.
 * Claude always reports both, including on payloads written before the field
 * existed.
 */
export function hasShortWindow(
  provider: string | undefined,
  windowSeconds: number | null | undefined,
): boolean {
  return normalizeProvider(provider) === "claude-web" || windowSeconds != null;
}
