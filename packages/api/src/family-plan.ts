import { randomUUID } from 'node:crypto';
import {
  computePayloadHashHex,
  type AttemptEventInput,
} from '../../domain-engine/src/index.ts';
import {
  addDaysToDate,
  deriveBlockCompletion,
  getWeekStartMonday,
  planAndPersistFamily,
  type PlanBlockType,
  type StoredPlanBlock,
  type ViabilityOption,
} from '../../planner/src/index.ts';
import { ingestAndProjectBatch, type SqlExecutor } from '../../projector/src/index.ts';
import { assertStudentInFamily } from './student-learning.ts';
import { ApiHttpError, type CreateCalendarEventRequestBody } from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export interface FamilyPlanResponse {
  familyId: string;
  referenceDate: string;
  weekStartDate: string;
  weekEndDate: string;
  guardians: Array<{
    guardianId: string;
    role: 'PRIMARY' | 'SECONDARY';
    weeklyMediationMinutesCap: number;
    plannedMediationMinutesThisWeek: number;
  }>;
  students: Array<{
    studentId: string;
    displayName: string;
    gradeLevel: number;
    mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
    activePlan: {
      planId: string;
      version: number;
      horizonStart: string;
      targetEndDate: string;
      blocks: Array<{
        id: string;
        scheduledDate: string;
        seq: number;
        skillKey: string | null;
        skillTitle?: string | null;
        blockType: PlanBlockType;
        plannedMinutes: number;
        mediationGuardianId: string | null;
        mediationMinutes: number;
        pinnedByUser: boolean;
        completed: boolean;
      }>;
    } | null;
  }>;
  calendarEvents: Array<{
    eventId: string;
    studentId: string | null;
    kind: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    cancelled: boolean;
  }>;
  pendingPlanResolution: {
    runId: string;
    options: [ViabilityOption, ViabilityOption, ViabilityOption];
    createdAt: string;
  } | null;
}

/**
 * Handles `GET /v1/families/:familyId/plan`:
 * Returns active study plans per child, weekly mediation load vs limit,
 * calendar events (days off), and any pending `NEEDS_USER_RESOLUTION` run.
 */
export async function handleGetFamilyPlan(
  db: SqlExecutor,
  familyId: string,
  referenceDate: string,
): Promise<FamilyPlanResponse> {
  const famRes = await db.query<{ id: string }>(`SELECT id FROM families WHERE id = $1`, [
    familyId,
  ]);
  if (famRes.rows.length === 0) {
    throw new ApiHttpError(404, 'FAMILY_NOT_FOUND', `Família ${familyId} não encontrada`);
  }

  const weekStartDate = getWeekStartMonday(referenceDate);
  const weekEndDate = addDaysToDate(weekStartDate, 6);

  const guardianRows = await db.query<{
    id: string;
    role: 'PRIMARY' | 'SECONDARY';
    weekly_mediation_minutes: number;
  }>(
    `SELECT id, role, weekly_mediation_minutes
     FROM guardians
     WHERE family_id = $1
     ORDER BY role ASC, id ASC`,
    [familyId],
  );

  const medUsageRows = await db.query<{
    mediation_guardian_id: string;
    total_minutes: number;
  }>(
    `SELECT pb.mediation_guardian_id, COALESCE(SUM(pb.mediation_minutes), 0)::int AS total_minutes
     FROM plan_blocks pb
     JOIN study_plans sp ON sp.id = pb.plan_id
     JOIN students s ON s.id = sp.student_id
     WHERE s.family_id = $1
       AND sp.status = 'ACTIVE'
       AND pb.mediation_guardian_id IS NOT NULL
       AND pb.scheduled_date BETWEEN $2::date AND $3::date
     GROUP BY pb.mediation_guardian_id`,
    [familyId, weekStartDate, weekEndDate],
  );
  const medByGuardian = new Map(
    medUsageRows.rows.map((r) => [r.mediation_guardian_id, Number(r.total_minutes)]),
  );

  const skillTitleMap = new Map<string, string>();
  const matCheck = await db.query<{ reg: string | null }>(
    `SELECT to_regclass('public.learning_materials') AS reg`,
  );
  if (matCheck.rows[0]?.reg) {
    const tRows = await db.query<{ skill_key: string; title: string }>(
      `SELECT DISTINCT ON (skill_key) skill_key, title
       FROM learning_materials
       WHERE skill_key IS NOT NULL
         AND material_type = 'STUDY_GUIDE'
         AND family_id IS NULL
         AND review_status = 'PUBLISHED'`,
    );
    for (const tr of tRows.rows) {
      skillTitleMap.set(tr.skill_key, tr.title.replace(/^Guia de estudo:\s*/i, '').trim());
    }
  }

  const studentRows = await db.query<{
    id: string;
    display_name: string;
    grade_level: number;
    mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
    timezone: string;
  }>(
    `SELECT id, display_name, grade_level, mode, timezone
     FROM students
     WHERE family_id = $1
     ORDER BY created_at ASC, display_name ASC`,
    [familyId],
  );

  const students: FamilyPlanResponse['students'] = [];
  for (const st of studentRows.rows) {
    const planRes = await db.query<{
      id: string;
      version: number;
      horizon_start: string;
      target_end_date: string;
    }>(
      `SELECT id, version, horizon_start::text AS horizon_start, target_end_date::text AS target_end_date
       FROM study_plans
       WHERE student_id = $1 AND status = 'ACTIVE'
       LIMIT 1`,
      [st.id],
    );
    const activeRow = planRes.rows[0];
    let activePlan: FamilyPlanResponse['students'][number]['activePlan'] = null;

    if (activeRow) {
      const blkRows = await db.query<{
        id: string;
        plan_id: string;
        scheduled_date: string;
        seq: number;
        skill_key: string | null;
        block_type: PlanBlockType;
        planned_minutes: number;
        mediation_guardian_id: string | null;
        mediation_minutes: number;
        pinned_by_user: boolean;
      }>(
        `SELECT id, plan_id, scheduled_date::text AS scheduled_date, seq, skill_key,
                block_type, planned_minutes, mediation_guardian_id, mediation_minutes, pinned_by_user
         FROM plan_blocks
         WHERE plan_id = $1
         ORDER BY scheduled_date ASC, seq ASC`,
        [activeRow.id],
      );
      const storedBlocks: StoredPlanBlock[] = blkRows.rows.map((r) => ({
        id: r.id,
        planId: r.plan_id,
        scheduledDate: r.scheduled_date,
        seq: r.seq,
        skillKey: r.skill_key,
        blockType: r.block_type,
        plannedMinutes: r.planned_minutes,
        mediationGuardianId: r.mediation_guardian_id,
        mediationMinutes: r.mediation_minutes,
        pinnedByUser: r.pinned_by_user,
      }));

      const attemptRows = await db.query<{
        event_id: string;
        student_id: string;
        assessment_id: string;
        session_id: string;
        skill_key: string;
        curriculum_version_id: string;
        item_key: string;
        item_revision: number;
        chosen_option_key: string | null;
        raw_response: unknown;
        response_time_ms: number;
        hint_used: boolean;
        with_help: boolean;
        device_id: string;
        device_seq: string | number;
        effective_at: Date | string;
      }>(
        `SELECT event_id, student_id, assessment_id, session_id, skill_key,
                curriculum_version_id, item_key, item_revision, chosen_option_key,
                raw_response, response_time_ms, hint_used, with_help,
                device_id, device_seq, effective_at
         FROM attempt_events
         WHERE student_id = $1`,
        [st.id],
      );
      const attempts: AttemptEventInput[] = attemptRows.rows.map((r) => ({
        eventId: r.event_id,
        studentId: r.student_id,
        assessmentId: r.assessment_id,
        sessionId: r.session_id,
        skillKey: r.skill_key,
        curriculumVersionId: r.curriculum_version_id,
        itemKey: r.item_key,
        itemRevision: r.item_revision,
        chosenOptionKey: r.chosen_option_key,
        rawResponse: r.raw_response,
        responseTimeMs: r.response_time_ms,
        hintUsed: r.hint_used,
        withHelp: r.with_help,
        deviceId: r.device_id,
        deviceSeq: Number(r.device_seq),
        effectiveAt: toIso(r.effective_at),
      }));
      const completion = deriveBlockCompletion(storedBlocks, attempts, st.timezone);

      activePlan = {
        planId: activeRow.id,
        version: activeRow.version,
        horizonStart: activeRow.horizon_start,
        targetEndDate: activeRow.target_end_date,
        blocks: storedBlocks.map((b) => ({
          id: b.id,
          scheduledDate: b.scheduledDate,
          seq: b.seq,
          skillKey: b.skillKey,
          skillTitle: b.skillKey ? (skillTitleMap.get(b.skillKey) ?? null) : null,
          blockType: b.blockType,
          plannedMinutes: b.plannedMinutes,
          mediationGuardianId: b.mediationGuardianId,
          mediationMinutes: b.mediationMinutes,
          pinnedByUser: b.pinnedByUser,
          completed: completion.get(b.id) ?? false,
        })),
      };
    }

    students.push({
      studentId: st.id,
      displayName: st.display_name,
      gradeLevel: st.grade_level,
      mode: st.mode,
      activePlan,
    });
  }

  const calRows = await db.query<{
    event_id: string;
    student_id: string | null;
    action: 'ADD' | 'CANCEL';
    cancels_event_id: string | null;
    kind: string | null;
    date_from: string | null;
    date_to: string | null;
  }>(
    `SELECT event_id, student_id, action, cancels_event_id, kind::text AS kind,
            date_from::text AS date_from, date_to::text AS date_to
     FROM calendar_events
     WHERE family_id = $1
     ORDER BY date_from ASC NULLS LAST, event_id ASC`,
    [familyId],
  );
  const cancelledIds = new Set(
    calRows.rows.filter((r) => r.action === 'CANCEL' && r.cancels_event_id).map((r) => r.cancels_event_id!),
  );
  const calendarEvents = calRows.rows
    .filter((r) => r.action === 'ADD')
    .map((r) => ({
      eventId: r.event_id,
      studentId: r.student_id,
      kind: r.kind,
      dateFrom: r.date_from,
      dateTo: r.date_to,
      cancelled: cancelledIds.has(r.event_id),
    }));

  const runRes = await db.query<{
    id: string;
    status: 'OK' | 'NEEDS_USER_RESOLUTION';
    options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
    created_at: Date | string;
  }>(
    `SELECT id, status, options, created_at
     FROM family_plan_runs
     WHERE family_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [familyId],
  );
  const latestRun = runRes.rows[0];
  const pendingPlanResolution =
    latestRun && latestRun.status === 'NEEDS_USER_RESOLUTION' && latestRun.options
      ? {
          runId: latestRun.id,
          options: latestRun.options,
          createdAt: toIso(latestRun.created_at),
        }
      : null;

  return {
    familyId,
    referenceDate,
    weekStartDate,
    weekEndDate,
    guardians: guardianRows.rows.map((g) => ({
      guardianId: g.id,
      role: g.role,
      weeklyMediationMinutesCap: g.weekly_mediation_minutes,
      plannedMediationMinutesThisWeek: medByGuardian.get(g.id) ?? 0,
    })),
    students,
    calendarEvents,
    pendingPlanResolution,
  };
}

/**
 * Handles `POST /v1/families/:familyId/calendar-events`:
 * Appends a `calendar_events` fact (ADD/CANCEL) via `ingestAndProjectBatch`
 * and triggers replanning with `triggerReason = 'CALENDAR'`.
 */
export async function handleCreateCalendarEvent(
  db: SqlExecutor,
  familyId: string,
  accountId: string,
  body: CreateCalendarEventRequestBody,
  options: {
    receivedAtServer?: string;
    defaultHorizonStart?: string;
    defaultTargetEndDate?: string;
    dailyMinutesByStudent?: ReadonlyMap<string, Readonly<Record<number, number>>>;
  } = {},
) {
  if (!body || (body.action !== 'ADD' && body.action !== 'CANCEL')) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'action deve ser ADD ou CANCEL');
  }

  let targetStudentId: string | null = body.studentId ?? null;
  if (targetStudentId) {
    await assertStudentInFamily(db, targetStudentId, familyId);
  }

  if (body.action === 'ADD') {
    if (!body.kind || !body.dateFrom || !body.dateTo) {
      throw new ApiHttpError(
        400,
        'INVALID_REQUEST',
        'kind, dateFrom e dateTo são obrigatórios para ADD',
      );
    }
    if (body.dateTo < body.dateFrom) {
      throw new ApiHttpError(400, 'INVALID_DATE_RANGE', 'dateTo deve ser >= dateFrom');
    }
  } else {
    if (!body.cancelsEventId) {
      throw new ApiHttpError(
        400,
        'INVALID_REQUEST',
        'cancelsEventId obrigatório para CANCEL',
      );
    }
    const existing = await db.query<{ event_id: string; student_id: string | null }>(
      `SELECT event_id, student_id FROM calendar_events WHERE event_id = $1 AND family_id = $2`,
      [body.cancelsEventId, familyId],
    );
    if (!existing.rows[0]) {
      throw new ApiHttpError(404, 'CALENDAR_EVENT_NOT_FOUND', 'Evento de calendário não encontrado');
    }
    if (targetStudentId === null) {
      targetStudentId = existing.rows[0].student_id;
    }
  }

  const deviceId = `web-calendar-${accountId}`;
  const seqRes = await db.query<{ next_seq: string | number }>(
    `SELECT COALESCE(MAX(device_seq), 0) + 1 AS next_seq FROM ingested_events WHERE device_id = $1`,
    [deviceId],
  );
  const deviceSeq = Number(seqRes.rows[0]?.next_seq ?? 1);
  const nowIso = options.receivedAtServer ?? new Date().toISOString();
  const hlc = `${String(Date.now()).padStart(13, '0')}-${String(deviceSeq).padStart(4, '0')}-${deviceId}`;
  const eventId = randomUUID();

  const payload =
    body.action === 'ADD'
      ? {
          action: 'ADD',
          kind: body.kind!,
          date_from: body.dateFrom!,
          date_to: body.dateTo!,
          actor_account_id: accountId,
          hlc,
        }
      : {
          action: 'CANCEL',
          cancels_event_id: body.cancelsEventId!,
          actor_account_id: accountId,
          hlc,
        };

  const batchRes = await ingestAndProjectBatch(db, {
    familyId,
    deviceId,
    deviceClockAtSend: nowIso,
    clientRulesVersion: '1.1.0',
    appVersion: '1.0.0',
    receivedAtServer: nowIso,
    events: [
      {
        event_id: eventId,
        event_table: 'calendar_events',
        student_id: targetStudentId,
        device_id: deviceId,
        device_seq: deviceSeq,
        occurred_at_device: nowIso,
        payload_hash: computePayloadHashHex(payload),
        payload,
      },
    ],
  });

  const activePlanHorizon = await db.query<{
    horizon_start: string;
    target_end_date: string;
  }>(
    `SELECT sp.horizon_start::text AS horizon_start, sp.target_end_date::text AS target_end_date
     FROM study_plans sp
     JOIN students s ON s.id = sp.student_id
     WHERE s.family_id = $1 AND sp.status = 'ACTIVE'
     ORDER BY sp.created_at DESC
     LIMIT 1`,
    [familyId],
  );

  const serverDate = nowIso.slice(0, 10);
  const horizonStart =
    options.defaultHorizonStart ?? activePlanHorizon.rows[0]?.horizon_start ?? serverDate;
  const targetEndDate =
    options.defaultTargetEndDate ??
    activePlanHorizon.rows[0]?.target_end_date ??
    addDaysToDate(horizonStart, 27);

  let dailyMinutesByStudent = options.dailyMinutesByStudent;
  if (!dailyMinutesByStudent || dailyMinutesByStudent.size === 0) {
    const stRows = await db.query<{ id: string }>(
      `SELECT id FROM students WHERE family_id = $1`,
      [familyId],
    );
    const map = new Map<string, Record<number, number>>();
    for (const r of stRows.rows) {
      map.set(r.id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 });
    }
    dailyMinutesByStudent = map;
  }

  const planOut = await planAndPersistFamily(db, {
    familyId,
    horizonStart,
    targetEndDate,
    triggerReason: 'CALENDAR',
    triggeredByEventId: eventId,
    dailyMinutesByStudent,
  });

  return {
    eventId,
    ingestStatus: batchRes.ingestRows[0]?.status ?? 'ACCEPTED',
    replan: {
      triggered: !planOut.blockedByPendingResolution,
      blockedByPendingResolution: planOut.blockedByPendingResolution,
      familyPlanRunId: planOut.familyPlanRunId,
      status: planOut.planResult.status,
      options: planOut.planResult.options,
    },
  };
}
