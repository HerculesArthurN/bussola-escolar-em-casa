import type { SqlExecutor } from '../../projector/src/index.ts';
import { ApiHttpError } from './types.ts';

export const TELEMETRY_EVENT_NAMES = [
  'attempt_submitted',
  'checkpoint_completed',
  'review_completed',
  'mastery_state_changed',
  'detour_started',
  'detour_finished',
  'plan_recalculated',
  'plan_infeasible_option_chosen',
  'dashboard_opened',
  'action_clicked',
  'alert_emitted',
  'session_planned',
  'session_completed',
  'day_off_declared',
  'oral_check_recorded',
  'sync_completed',
  'rum_metric',
] as const;

export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

const TELEMETRY_SET = new Set<string>(TELEMETRY_EVENT_NAMES);

function isUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  return e.code === '42P01' || (typeof e.message === 'string' && e.message.includes('does not exist'));
}

export interface RecordTelemetryInput {
  familyId: string;
  eventName: TelemetryEventName;
  studentId?: string | null;
  accountId?: string | null;
  properties?: Record<string, unknown>;
  occurredAt?: string;
}

export async function recordTelemetryEvent(
  db: SqlExecutor,
  input: RecordTelemetryInput,
): Promise<{ recorded: boolean; eventName: TelemetryEventName }> {
  if (!TELEMETRY_SET.has(input.eventName)) {
    throw new ApiHttpError(
      400,
      'INVALID_TELEMETRY_EVENT',
      `Evento de telemetria inválido: ${input.eventName}`,
    );
  }
  const properties = input.properties ?? {};
  if (typeof properties !== 'object' || Array.isArray(properties) || properties === null) {
    throw new ApiHttpError(400, 'INVALID_TELEMETRY_PROPERTIES', 'properties deve ser um objeto JSON');
  }

  try {
    await db.query(
      `INSERT INTO telemetry_events (family_id, student_id, account_id, event_name, properties, occurred_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, COALESCE($6::timestamptz, now()))`,
      [
        input.familyId,
        input.studentId ?? null,
        input.accountId ?? null,
        input.eventName,
        JSON.stringify(properties),
        input.occurredAt ?? null,
      ],
    );
    return { recorded: true, eventName: input.eventName };
  } catch (err) {
    if (isUndefinedTableError(err)) {
      return { recorded: false, eventName: input.eventName };
    }
    throw err;
  }
}

export interface RecordMinorAccessInput {
  familyId: string;
  actorAccountId?: string | null;
  actorRole: 'PRIMARY' | 'SECONDARY' | 'CHILD' | 'TUTOR' | 'SYSTEM';
  studentId?: string | null;
  action: string;
  route: string;
}

export async function recordMinorAccess(
  db: SqlExecutor,
  input: RecordMinorAccessInput,
): Promise<{ recorded: boolean }> {
  try {
    await db.query(
      `INSERT INTO minor_access_audit_log (family_id, actor_account_id, actor_role, student_id, action, route)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.familyId,
        input.actorAccountId ?? null,
        input.actorRole,
        input.studentId ?? null,
        input.action,
        input.route,
      ],
    );
    return { recorded: true };
  } catch (err) {
    if (isUndefinedTableError(err)) {
      return { recorded: false };
    }
    throw err;
  }
}

export interface FamilyTelemetrySummary {
  familyId: string;
  totalEvents: number;
  countsByEvent: Record<string, number>;
}

export async function getFamilyTelemetrySummary(
  db: SqlExecutor,
  familyId: string,
): Promise<FamilyTelemetrySummary> {
  const res = await db.query<{ event_name: string; cnt: string | number }>(
    `SELECT event_name, COUNT(*)::int AS cnt
     FROM telemetry_events
     WHERE family_id = $1
     GROUP BY event_name
     ORDER BY event_name`,
    [familyId],
  );
  const countsByEvent: Record<string, number> = {};
  let totalEvents = 0;
  for (const row of res.rows) {
    const count = Number(row.cnt);
    countsByEvent[row.event_name] = count;
    totalEvents += count;
  }
  return {
    familyId,
    totalEvents,
    countsByEvent,
  };
}
