import { DAY_MS } from './types.ts';

export interface OrderableEvent {
  effectiveAt: string;
  deviceId: string;
  deviceSeq: number;
  eventId: string;
}

/**
 * Parses an ISO-8601 timestamp strictly, throwing on invalid values.
 */
export function parseIsoMs(isoTimestamp: string): number {
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) {
    throw new Error(`Timestamp inválido: ${isoTimestamp}`);
  }
  return ms;
}

/**
 * Locale-independent lexicographic string comparison.
 */
function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Total deterministic order for events: (effectiveAt, deviceId, deviceSeq, eventId).
 */
export function compareOrderedEvents(a: OrderableEvent, b: OrderableEvent): number {
  const timeDiff = parseIsoMs(a.effectiveAt) - parseIsoMs(b.effectiveAt);
  if (timeDiff !== 0) return timeDiff;

  const deviceDiff = compareLex(a.deviceId, b.deviceId);
  if (deviceDiff !== 0) return deviceDiff;

  const seqDiff = a.deviceSeq - b.deviceSeq;
  if (seqDiff !== 0) return seqDiff;

  return compareLex(a.eventId, b.eventId);
}

/**
 * Converts a UTC/offset ISO timestamp into the student's local YYYY-MM-DD calendar date.
 */
export function toLocalDateString(isoTimestamp: string, timezone: string): string {
  const ms = parseIsoMs(isoTimestamp);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error(`Falha ao formatar data local para fuso ${timezone}`);
  }
  return `${year}-${month}-${day}`;
}

/**
 * Adds a fixed integer number of 24-hour days to an ISO timestamp.
 */
export function addDaysIso(isoTimestamp: string, days: number): string {
  return new Date(parseIsoMs(isoTimestamp) + days * DAY_MS).toISOString();
}
