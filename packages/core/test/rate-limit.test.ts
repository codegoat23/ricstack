import { describe, expect, it } from 'vitest';
import {
  detectRateLimit,
  parseRateLimitReset,
  parseRetryAfterHeader,
  RateLimitError,
} from '../src/index.js';

// Fixed local time: 2026-12-20 14:10:00
const NOW = new Date(2026, 11, 20, 14, 10, 0);

describe('parseRateLimitReset', () => {
  it('reads relative durations', () => {
    expect(parseRateLimitReset("You've hit your usage limit. Try again in 2 hours 13 minutes.", NOW)?.getTime()).toBe(
      NOW.getTime() + (2 * 60 + 13) * 60_000,
    );
    expect(parseRateLimitReset('Quota exceeded. Please retry in 41.2s', NOW)?.getTime()).toBe(NOW.getTime() + 41_200);
    expect(parseRateLimitReset('limit reached, resets in 1h30m', NOW)?.getTime()).toBe(NOW.getTime() + 90 * 60_000);
  });

  it('reads clock times as the next local occurrence', () => {
    const fivePm = parseRateLimitReset('5-hour limit reached · resets 5pm (Africa/Nairobi)', NOW)!;
    expect([fivePm.getHours(), fivePm.getMinutes(), fivePm.getDate()]).toEqual([17, 0, 20]);

    // 9am has already passed today, so it means tomorrow.
    const nineAm = parseRateLimitReset('Usage limit reached. Resets at 9:30 AM', NOW)!;
    expect([nineAm.getHours(), nineAm.getMinutes(), nineAm.getDate()]).toEqual([9, 30, 21]);

    const h24 = parseRateLimitReset('rate limited, try again at 16:45', NOW)!;
    expect([h24.getHours(), h24.getMinutes()]).toEqual([16, 45]);
  });

  it('reads epoch and ISO formats', () => {
    expect(parseRateLimitReset('Claude AI usage limit reached|1798000000', NOW)?.getTime()).toBe(1798000000 * 1000);
    expect(parseRateLimitReset('quota resets at 2026-12-20T18:00:00Z', NOW)?.toISOString()).toBe(
      '2026-12-20T18:00:00.000Z',
    );
  });

  it('returns null when no time is given', () => {
    expect(parseRateLimitReset('Rate limit exceeded', NOW)).toBeNull();
    expect(parseRateLimitReset('retry 3 times', NOW)).toBeNull();
  });
});

describe('detectRateLimit', () => {
  it('recognises limit errors from CLIs and APIs, and ignores other errors', () => {
    expect(detectRateLimit(new Error('Claude CLI exited with code 1: usage limit reached · resets 5pm'), NOW)?.resetAt?.getHours()).toBe(17);
    expect(detectRateLimit(new Error('OpenAI API error (429): Too Many Requests'), NOW)).toEqual({ resetAt: null });
    expect(detectRateLimit(new Error('Gemini API error (429): RESOURCE_EXHAUSTED'), NOW)).not.toBeNull();
    expect(detectRateLimit(new Error('Builder could not parse JSON output'), NOW)).toBeNull();
    expect(detectRateLimit(new Error('model timed out'), NOW)).toBeNull();
  });

  it('prefers the reset time carried by RateLimitError and drops implausible ones', () => {
    const at = new Date(NOW.getTime() + 600_000);
    expect(detectRateLimit(new RateLimitError('429', at), NOW)?.resetAt).toEqual(at);
    expect(detectRateLimit(new RateLimitError('429', new Date(NOW.getTime() - 1000)), NOW)?.resetAt).toBeNull();
    expect(detectRateLimit(new RateLimitError('429', new Date(NOW.getTime() + 30 * 86_400_000)), NOW)?.resetAt).toBeNull();
  });
});

describe('parseRetryAfterHeader', () => {
  it('accepts seconds and HTTP dates', () => {
    expect(parseRetryAfterHeader('120', NOW)?.getTime()).toBe(NOW.getTime() + 120_000);
    expect(parseRetryAfterHeader('Sun, 20 Dec 2026 18:00:00 GMT', NOW)?.toISOString()).toBe('2026-12-20T18:00:00.000Z');
    expect(parseRetryAfterHeader(null, NOW)).toBeNull();
  });
});
