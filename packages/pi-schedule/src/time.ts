const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DURATION_UNITS: Record<string, number> = {
  s: SECOND,
  sec: SECOND,
  secs: SECOND,
  second: SECOND,
  seconds: SECOND,
  m: MINUTE,
  min: MINUTE,
  mins: MINUTE,
  minute: MINUTE,
  minutes: MINUTE,
  h: HOUR,
  hr: HOUR,
  hrs: HOUR,
  hour: HOUR,
  hours: HOUR,
  d: DAY,
  day: DAY,
  days: DAY,
};

/** One `<number><unit>` part of a duration, such as `1h` or `30 minutes`. */
const DURATION_PART = /(\d+)\s*([a-z]+)\s*/y;

/** `HH:MM` on a 24-hour clock. */
const CLOCK_TIME = /^(\d{1,2}):(\d{2})$/;

/** ISO 8601 date and time. Without `Z` or an offset, JavaScript reads it as local time. */
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Reads a duration such as `90s`, `20m`, `1h30m`, `1h 30m`, or `2 days` in milliseconds.
 * Returns `undefined` for anything else, including zero.
 */
export function parseScheduleDuration(text: string): number | undefined {
  const input = text.trim().toLowerCase();
  if (!input) return undefined;
  let total = 0;
  DURATION_PART.lastIndex = 0;
  while (DURATION_PART.lastIndex < input.length) {
    const match = DURATION_PART.exec(input);
    if (!match) return undefined;
    const unit = DURATION_UNITS[match[2] ?? ""];
    if (!unit) return undefined;
    total += Number(match[1]) * unit;
  }
  return total > 0 && Number.isSafeInteger(total) ? total : undefined;
}

/**
 * Reads a local clock time (`18:00`, the next time the clock shows it) or an ISO 8601 date and
 * time. Returns the time in milliseconds since the epoch, or `undefined` when it is not a time.
 */
export function parseScheduleTime(text: string, now: number): number | undefined {
  const input = text.trim();
  const clock = CLOCK_TIME.exec(input);
  if (clock) {
    const hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    if (hours > 23 || minutes > 59) return undefined;
    const time = new Date(now);
    time.setHours(hours, minutes, 0, 0);
    if (time.getTime() <= now) time.setDate(time.getDate() + 1);
    return time.getTime();
  }
  if (!ISO_DATE_TIME.test(input)) return undefined;
  const time = Date.parse(input.replace(" ", "T"));
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Short duration for people and the model: `45s`, `12m`, `1h 5m`, or `2d 3h`.
 * Rounds up by default, so a countdown never shows less time than is left. Round down to
 * report time that has passed, such as how late a job runs.
 */
export function formatScheduleDuration(
  milliseconds: number,
  rounding: "up" | "down" = "up",
): string {
  const whole = rounding === "up" ? Math.ceil : Math.floor;
  const seconds = Math.max(0, whole(milliseconds / SECOND));
  if (seconds < 60) return `${seconds}s`;
  const minutes = whole(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  if (days > 0) return hours ? `${days}d ${hours}h` : `${days}d`;
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local time of day, with the date when it is not today: `18:00` or `2026-12-24 09:00`. */
export function formatScheduleTime(time: number, now: number): string {
  const date = new Date(time);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === new Date(now).toDateString()) return clock;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

/** When a job runs, relative to now: `18:00 (in 20m)`, or `due` once its time has passed. */
export function formatScheduleDue(time: number, now: number): string {
  if (time <= now) return "due";
  return `${formatScheduleTime(time, now)} (in ${formatScheduleDuration(time - now)})`;
}
