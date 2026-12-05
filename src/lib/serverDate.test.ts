import { describe, it, expect } from 'vitest';
import { format } from 'date-fns';
import {
  DEFAULT_TIME_ZONE,
  calendarDate,
  isAfterToday,
  resolveTimeZone,
  todayDateInTimeZone,
  todayInTimeZone,
} from './serverDate';

// 9:30 pm in Chicago (CST, UTC-6) on 2026-01-15, already 2026-01-16 in UTC.
const CHICAGO_EVENING = new Date('2026-01-16T03:30:00Z');

describe('todayInTimeZone', () => {
  it("gives the zone's date, not the UTC one", () => {
    expect(todayInTimeZone('America/Chicago', CHICAGO_EVENING)).toBe('2026-01-15');
    expect(todayInTimeZone('UTC', CHICAGO_EVENING)).toBe('2026-01-16');
    expect(todayInTimeZone('Asia/Tokyo', CHICAGO_EVENING)).toBe('2026-01-16');
    expect(todayInTimeZone('Pacific/Honolulu', CHICAGO_EVENING)).toBe('2026-01-15');
  });
});

describe('calendarDate', () => {
  it('is local midnight on the given day, whatever the browser zone', () => {
    const date = calendarDate('2024-12-20');
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2024, 11, 20]);
    expect([date.getHours(), date.getMinutes()]).toEqual([0, 0]);
  });

  it.each(['2024-12-20', '2024-01-01', '2024-02-29', '2024-03-10', '2024-11-03', '2024-12-31'])(
    'formats back to the same text: %s',
    (text) => {
      expect(format(calendarDate(text), 'yyyy-MM-dd')).toBe(text);
    }
  );
});

describe('todayDateInTimeZone', () => {
  it("is local midnight on the zone's date", () => {
    const today = todayDateInTimeZone('America/Chicago', CHICAGO_EVENING);
    expect([today.getFullYear(), today.getMonth(), today.getDate()]).toEqual([2026, 0, 15]);
    expect([today.getHours(), today.getMinutes()]).toEqual([0, 0]);
  });
});

describe('isAfterToday', () => {
  it("compares a calendar date with the zone's today", () => {
    const jan15 = new Date(2026, 0, 15);
    const jan16 = new Date(2026, 0, 16);
    expect(isAfterToday(jan15, 'America/Chicago', CHICAGO_EVENING)).toBe(false);
    expect(isAfterToday(jan16, 'America/Chicago', CHICAGO_EVENING)).toBe(true);
    expect(isAfterToday(jan16, 'Asia/Tokyo', CHICAGO_EVENING)).toBe(false);
  });
});

describe('resolveTimeZone', () => {
  it('keeps a zone the browser knows', () => {
    expect(resolveTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it.each([undefined, null, '', 'Nowhere/Land'])('falls back to Chicago for %s', (zone) => {
    expect(resolveTimeZone(zone)).toBe(DEFAULT_TIME_ZONE);
    expect(DEFAULT_TIME_ZONE).toBe('America/Chicago');
  });
});
