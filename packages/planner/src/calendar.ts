import type { CalendarEventInput } from './types.ts';

const DAY_MS = 86_400_000;

export interface StudyDaySlot {
  date: string;
  weekday: number;
  weekKey: string;
  capacityMinutes: number;
}

export function parseDateUtcMs(dateStr: string): number {
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(ms)) {
    throw new Error(`Data inválida: ${dateStr}`);
  }
  return ms;
}

export function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDaysToDate(dateStr: string, days: number): string {
  return formatUtcDate(parseDateUtcMs(dateStr) + days * DAY_MS);
}

/**
 * Returns the Monday (YYYY-MM-DD) of the ISO week containing `dateStr`.
 */
export function getWeekStartMonday(dateStr: string): string {
  const ms = parseDateUtcMs(dateStr);
  const dow = new Date(ms).getUTCDay(); // 0=Sun..6=Sat
  const offsetFromMonday = dow === 0 ? 6 : dow - 1;
  return formatUtcDate(ms - offsetFromMonday * DAY_MS);
}

/**
 * Expands active ADD calendar events (not cancelled by any CANCEL event)
 * into a set of excluded YYYY-MM-DD dates for the given student (family + student events).
 */
export function resolveExcludedDates(
  calendarEvents: readonly CalendarEventInput[],
  studentId: string,
): Set<string> {
  const cancelledIds = new Set<string>();
  for (const ev of calendarEvents) {
    if (ev.action === 'CANCEL' && ev.cancelsEventId) {
      cancelledIds.add(ev.cancelsEventId);
    }
  }

  const excluded = new Set<string>();
  for (const ev of calendarEvents) {
    if (ev.action !== 'ADD' || cancelledIds.has(ev.eventId)) continue;
    if (ev.studentId !== null && ev.studentId !== studentId) continue;
    if (!ev.dateFrom || !ev.dateTo) continue;

    const startMs = parseDateUtcMs(ev.dateFrom);
    const endMs = parseDateUtcMs(ev.dateTo);
    for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
      excluded.add(formatUtcDate(ms));
    }
  }

  return excluded;
}

/**
 * Enumerates study days between horizonStart and targetEndDate inclusive,
 * skipping excluded dates and days with 0 declared minutes.
 */
export function enumerateStudyDates(
  horizonStart: string,
  targetEndDate: string,
  excludedDates: ReadonlySet<string>,
  dailyMinutesByWeekday: Readonly<Record<number, number>>,
): StudyDaySlot[] {
  const startMs = parseDateUtcMs(horizonStart);
  const endMs = parseDateUtcMs(targetEndDate);
  const slots: StudyDaySlot[] = [];

  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const date = formatUtcDate(ms);
    if (excludedDates.has(date)) continue;
    const weekday = new Date(ms).getUTCDay();
    const capacityMinutes = Math.max(0, Math.floor(dailyMinutesByWeekday[weekday] ?? 0));
    if (capacityMinutes <= 0) continue;

    slots.push({
      date,
      weekday,
      weekKey: getWeekStartMonday(date),
      capacityMinutes,
    });
  }

  return slots;
}
