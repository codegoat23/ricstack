/**
 * Usage / rate limit detection shared by providers, CLI runtimes and the orchestrator.
 *
 * Providers throw RateLimitError with a known reset time when the API tells us one. CLI
 * runtimes only give us text ("usage limit reached · resets 5pm", "try again in 2h 13m"),
 * so detectRateLimit() also reads common phrasings out of any error message.
 */

export class RateLimitError extends Error {
  readonly resetAt: Date | null;

  constructor(message: string, resetAt: Date | null = null) {
    super(message);
    this.name = 'RateLimitError';
    this.resetAt = resetAt;
  }
}

export interface RateLimitInfo {
  /** When the limit is expected to reset, or null when the message did not say. */
  resetAt: Date | null;
}

const RATE_LIMIT_TEXT =
  /rate[ _-]?limit|usage limit|quota|too many requests|\b429\b|resource[_ ]exhausted|limit reached|hit your (?:usage )?limit|out of credits|overloaded/i;

const MAX_RESET_HORIZON_MS = 7 * 24 * 60 * 60 * 1000;

const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
};

function unitMs(unit: string): number {
  const u = unit.toLowerCase();
  if (u.startsWith('d')) return UNIT_MS.d!;
  if (u.startsWith('h')) return UNIT_MS.h!;
  if (u.startsWith('m')) return UNIT_MS.m!;
  return UNIT_MS.s!;
}

/** "2 hours 13 minutes", "1h30m", "41.2s" → milliseconds. */
function parseDuration(text: string): number | null {
  const part = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m(?!s)|seconds?|secs?|s)(?![a-z])/gi;
  let total = 0;
  let matched = false;
  for (const m of text.matchAll(part)) {
    total += Number(m[1]) * unitMs(m[2]!);
    matched = true;
  }
  return matched ? total : null;
}

/** Next local occurrence of a clock time like "5pm", "3:45 PM", "17:00". */
function nextClockTime(hourText: string, minuteText: string | undefined, meridiem: string | undefined, now: Date): Date | null {
  let hour = Number(hourText);
  const minute = minuteText ? Number(minuteText) : 0;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase() === 'pm';
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  const candidate = new Date(now);
  candidate.setHours(hour, minute, 0, 0);
  if (candidate.getTime() <= now.getTime()) candidate.setDate(candidate.getDate() + 1);
  return candidate;
}

/** Reads a reset time out of a limit message. */
export function parseRateLimitReset(text: string, now: Date = new Date()): Date | null {
  // Claude CLI legacy format: "Claude AI usage limit reached|1735689600"
  const epoch = /\|\s*(\d{10})\b/.exec(text);
  if (epoch) return new Date(Number(epoch[1]) * 1000);

  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)/.exec(text);
  if (iso) {
    const d = new Date(iso[1]!);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // "try again in 2 hours 13 minutes", "retry in 41.2s", "resets in 3h"
  const relative =
    /(?:try again|retry|resets?|reset|available again|wait)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (relative) {
    const ms = parseDuration(relative[1]!);
    if (ms !== null && ms > 0) return new Date(now.getTime() + ms);
  }

  // "resets 5pm", "resets at 3:45 PM (Europe/Berlin)", "try again at 17:00"
  const clock =
    /(?:resets?|try again|retry|available again)\s+(?:at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|(\d{1,2}):(\d{2})\b)/i.exec(text);
  if (clock) {
    const d = clock[3]
      ? nextClockTime(clock[1]!, clock[2], clock[3], now)
      : nextClockTime(clock[4]!, clock[5], undefined, now);
    if (d) return d;
  }

  return null;
}

/** Parses an HTTP Retry-After value (seconds or HTTP date). */
export function parseRetryAfterHeader(value: string | null | undefined, now: Date = new Date()): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return new Date(now.getTime() + Number(trimmed) * 1000);
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Returns limit info when the error is a usage/rate limit, otherwise null. */
export function detectRateLimit(err: unknown, now: Date = new Date()): RateLimitInfo | null {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const isLimitError = err instanceof RateLimitError || RATE_LIMIT_TEXT.test(message);
  if (!isLimitError) return null;

  let resetAt = err instanceof RateLimitError ? err.resetAt : null;
  resetAt ??= parseRateLimitReset(message, now);

  // Ignore nonsense: already past, or implausibly far away.
  if (resetAt && (resetAt.getTime() <= now.getTime() || resetAt.getTime() - now.getTime() > MAX_RESET_HORIZON_MS)) {
    resetAt = null;
  }
  return { resetAt };
}
