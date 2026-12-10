import type {
  AttemptEventInput,
  DetourRun,
  GatingState,
  SkillMasteryState,
} from '../../domain-engine/src/index.ts';
import {
  addDaysToDate,
  deriveBlockCompletion,
  planAndPersistFamily,
  type PlanBlockType,
  type PlannedBlock,
  type StoredPlanBlock,
  type ViabilityOption,
} from '../../planner/src/index.ts';
import {
  ingestAndProjectBatch,
  runInTransaction,
  type SqlExecutor,
} from '../../projector/src/index.ts';
import { consumePendingEffects } from './effects-consumer.ts';
import {
  ApiHttpError,
  type ResolvePlanRunRequestBody,
  type ResolvePlanRunResponseBody,
  type SyncEventsRequestBody,
  type SyncEventsResponseBody,
  type SyncStateResponseBody,
} from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export interface SyncHandlerOptions {
  receivedAtServer?: string;
  defaultHorizonStart?: string;
  defaultTargetEndDate?: string;
  dailyMinutesByStudent?: ReadonlyMap<string, Readonly<Record<number, number>>>;
}

/**
 * Handles `POST /v1/sync/events`:
 * 1) Validates envelope & batch size,
 * 2) Runs idempotent `ingestAndProjectBatch`,
 * 3) Runs `consumePendingEffects` with Ring 3 / weekly alert cap guardrails,
 * 4) If any projection flagged `needsReplan`, triggers `planAndPersistFamily`
 *    while honoring any pending `NEEDS_USER_RESOLUTION` lock.
 */
export async function handleSyncEvents(
  db: SqlExecutor,
  familyId: string,
  body: SyncEventsRequestBody,
  options: SyncHandlerOptions = {},
): Promise<SyncEventsResponseBody> {
  if (!body || typeof body.device_id !== 'string' || body.device_id.trim() === '') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'device_id obrigatório');
  }
  if (!body.device_clock_at_send || Number.isNaN(Date.parse(body.device_clock_at_send))) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'device_clock_at_send inválido');
  }
  if (!Array.isArray(body.events)) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'events deve ser um array');
  }
  if (body.events.length > 500) {
    throw new ApiHttpError(400, 'BATCH_TOO_LARGE', 'Lote excede o limite de 500 eventos');
  }

  const serverNow = options.receivedAtServer ?? new Date().toISOString();

  const batchRes = await ingestAndProjectBatch(db, {
    familyId,
    deviceId: body.device_id,
    deviceClockAtSend: body.device_clock_at_send,
    clientRulesVersion: body.client_rules_version ?? '1.1.0',
    appVersion: body.app_version ?? '1.0.0',
    events: body.events,
    receivedAtServer: serverNow,
  });

  const effectsConsumed = await consumePendingEffects(db, familyId);

  const needsReplanProjections = batchRes.projections.filter((p) => p.needsReplan);
  let replan: SyncEventsResponseBody['replan'] = {
    triggered: false,
    blockedByPendingResolution: false,
    familyPlanRunId: null,
    status: null,
    options: null,
  };

  if (needsReplanProjections.length > 0) {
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

    const serverDate = serverNow.slice(0, 10);
    const horizonStart =
      options.defaultHorizonStart ?? activePlanHorizon.rows[0]?.horizon_start ?? serverDate;
    const targetEndDate =
      options.defaultTargetEndDate ??
      activePlanHorizon.rows[0]?.target_end_date ??
      addDaysToDate(horizonStart, 27);

    const hasHardPrereq = needsReplanProjections.some((p) =>
      p.replanReasons.some((r) => r.startsWith('HARD_PREREQ_AT_RISK')),
    );

    const planOut = await planAndPersistFamily(db, {
      familyId,
      horizonStart,
      targetEndDate,
      triggerReason: hasHardPrereq ? 'HARD_PREREQ_AT_RISK' : 'DETOUR',
      dailyMinutesByStudent: options.dailyMinutesByStudent ?? new Map(),
    });

    replan = {
      triggered: !planOut.blockedByPendingResolution,
      blockedByPendingResolution: planOut.blockedByPendingResolution,
      familyPlanRunId: planOut.familyPlanRunId,
      status: planOut.planResult.status,
      options: planOut.planResult.options,
    };
  }

  // Cursor determinístico baseado no maior effective_at aceito ou serverNow
  const acceptedTimes = batchRes.ingestRows
    .map((r) => r.effectiveAt)
    .filter((t): t is string => t !== null)
    .sort();
  const projectionCursor = acceptedTimes.at(-1) ?? serverNow;

  return {
    batchId: batchRes.batchId,
    serverNow,
    projectionCursor,
    ingestRows: batchRes.ingestRows,
    updatedStudents: batchRes.projections.map((p) => ({
      studentId: p.studentId,
      diffs: p.diffs.map((d) => ({
        skillKey: d.skillKey,
        previousState: d.previousState,
        nextState: d.nextState,
      })),
      needsReplan: p.needsReplan,
      replanReasons: p.replanReasons,
    })),
    effectsConsumed,
    replan,
  };
}

/**
 * Handles `GET /v1/sync/state?student_id=...&since=...`:
 * Returns authoritative server projections so offline clients replace provisional state.
 */
export async function handleGetSyncState(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
  sinceIso?: string | null,
): Promise<SyncStateResponseBody> {
  if (!studentId) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'student_id obrigatório');
  }

  const stRes = await db.query<{ id: string; family_id: string; timezone: string }>(
    `SELECT id, family_id, timezone FROM students WHERE id = $1`,
    [studentId],
  );
  const st = stRes.rows[0];
  if (!st) {
    throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado');
  }
  if (st.family_id !== familyId) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Estudante pertence a outra família');
  }

  const currRes = await db.query<{ curriculum_version_id: string }>(
    `SELECT curriculum_version_id FROM student_current_curriculum WHERE student_id = $1`,
    [studentId],
  );
  const curriculumVersionId = currRes.rows[0]?.curriculum_version_id ?? null;

  const sinceFilter = sinceIso && !Number.isNaN(Date.parse(sinceIso)) ? sinceIso : null;

  const masteryRows = await db.query<{
    student_id: string;
    skill_key: string;
    curriculum_version_id: string;
    state: SkillMasteryState['state'];
    provisional_origin: SkillMasteryState['provisionalOrigin'];
    entered_provisional_at: Date | string | null;
    consolidated_at: Date | string | null;
    srs_step: number;
    srs_passed_count: number;
    hold_streak: number;
    last_counted_review_local_date: string | null;
    due_at: Date | string | null;
    last_event_id: string | null;
    last_effective_at: Date | string | null;
    rules_version: string;
  }>(
    `SELECT student_id, skill_key, curriculum_version_id, state, provisional_origin,
            entered_provisional_at, consolidated_at, srs_step, srs_passed_count,
            hold_streak, last_counted_review_local_date::text AS last_counted_review_local_date,
            due_at, last_event_id, last_effective_at, rules_version
     FROM skill_mastery_states
     WHERE student_id = $1
       AND ($2::timestamptz IS NULL OR last_effective_at > $2::timestamptz)
     ORDER BY skill_key ASC`,
    [studentId, sinceFilter],
  );

  const masteryStates: SkillMasteryState[] = masteryRows.rows.map((r) => ({
    studentId: r.student_id,
    skillKey: r.skill_key,
    curriculumVersionId: r.curriculum_version_id,
    state: r.state,
    provisionalOrigin: r.provisional_origin,
    enteredProvisionalAt: r.entered_provisional_at ? toIso(r.entered_provisional_at) : null,
    consolidatedAt: r.consolidated_at ? toIso(r.consolidated_at) : null,
    srsStep: r.srs_step,
    srsPassedCount: r.srs_passed_count,
    holdStreak: r.hold_streak,
    lastCountedReviewLocalDate: r.last_counted_review_local_date,
    dueAt: r.due_at ? toIso(r.due_at) : null,
    lastEventId: r.last_event_id,
    lastEffectiveAt: r.last_effective_at ? toIso(r.last_effective_at) : null,
    rulesVersion: r.rules_version,
  }));

  const gatingRows = await db.query<{
    student_id: string;
    skill_key: string;
    is_unlocked: boolean;
    via_override: boolean;
    blocking_skill_keys: string[];
    rules_version: string;
  }>(
    `SELECT student_id, skill_key, is_unlocked, via_override, blocking_skill_keys, rules_version
     FROM gating_states
     WHERE student_id = $1
     ORDER BY skill_key ASC`,
    [studentId],
  );
  const gatingStates: GatingState[] = gatingRows.rows.map((r) => ({
    studentId: r.student_id,
    skillKey: r.skill_key,
    isUnlocked: r.is_unlocked,
    viaOverride: r.via_override,
    blockingSkillKeys: r.blocking_skill_keys,
    rulesVersion: r.rules_version,
  }));

  const detourRows = await db.query<{
    id: string;
    student_id: string;
    trigger_skill_key: string;
    trigger_assessment_id: string;
    root_cause_skill_key: string | null;
    status: DetourRun['status'];
    attempt_number: number;
    opened_at: Date | string;
    closed_at: Date | string | null;
    rules_version: string;
  }>(
    `SELECT id, student_id, trigger_skill_key, trigger_assessment_id, root_cause_skill_key,
            status, attempt_number, opened_at, closed_at, rules_version
     FROM detour_runs
     WHERE student_id = $1
     ORDER BY opened_at DESC`,
    [studentId],
  );
  const detourRuns: DetourRun[] = detourRows.rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    triggerSkillKey: r.trigger_skill_key,
    triggerAssessmentId: r.trigger_assessment_id,
    rootCauseSkillKey: r.root_cause_skill_key,
    status: r.status,
    attemptNumber: r.attempt_number,
    openedAt: toIso(r.opened_at),
    closedAt: r.closed_at ? toIso(r.closed_at) : null,
    rulesVersion: r.rules_version,
  }));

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
    [studentId],
  );
  const activePlanRow = planRes.rows[0];
  let activePlan: SyncStateResponseBody['activePlan'] = null;

  if (activePlanRow) {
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
      `SELECT id, plan_id, scheduled_date::text AS scheduled_date, seq, skill_key, block_type,
              planned_minutes, mediation_guardian_id, mediation_minutes, pinned_by_user
       FROM plan_blocks
       WHERE plan_id = $1
       ORDER BY scheduled_date ASC, seq ASC`,
      [activePlanRow.id],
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
      [studentId],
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
    const blocks: Array<PlannedBlock & { id: string; completed: boolean }> = storedBlocks.map(
      (b) => ({
        id: b.id,
        studentId,
        scheduledDate: b.scheduledDate,
        seq: b.seq,
        skillKey: b.skillKey,
        blockType: b.blockType,
        plannedMinutes: b.plannedMinutes,
        mediationGuardianId: b.mediationGuardianId,
        mediationMinutes: b.mediationMinutes,
        pinnedByUser: b.pinnedByUser,
        completed: completion.get(b.id) ?? false,
      }),
    );

    activePlan = {
      planId: activePlanRow.id,
      version: activePlanRow.version,
      horizonStart: activePlanRow.horizon_start,
      targetEndDate: activePlanRow.target_end_date,
      blocks,
    };
  }

  const runRes = await db.query<{
    id: string;
    status: 'OK' | 'NEEDS_USER_RESOLUTION';
    options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
  }>(
    `SELECT id, status, options
     FROM family_plan_runs
     WHERE family_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [familyId],
  );
  const latestRun = runRes.rows[0];
  const pendingPlanResolution =
    latestRun && latestRun.status === 'NEEDS_USER_RESOLUTION' && latestRun.options
      ? { runId: latestRun.id, options: latestRun.options }
      : null;

  const maxEffective = masteryStates
    .map((m) => m.lastEffectiveAt)
    .filter((t): t is string => t !== null)
    .sort()
    .at(-1);

  return {
    studentId,
    curriculumVersionId,
    projectionCursor: maxEffective ?? sinceFilter ?? new Date(0).toISOString(),
    masteryStates,
    gatingStates,
    detourRuns,
    activePlan,
    pendingPlanResolution,
  };
}

/**
 * Handles `POST /v1/families/:familyId/plan-runs/:runId/resolve`:
 * Applies the guardian's explicit choice among the 3 viability options
 * and unlocks the family planner via `triggerReason = 'USER_RESOLUTION'`.
 */
export async function handleResolvePlanRun(
  db: SqlExecutor,
  familyId: string,
  runId: string,
  body: ResolvePlanRunRequestBody,
): Promise<ResolvePlanRunResponseBody> {
  const runRes = await db.query<{
    id: string;
    family_id: string;
    status: 'OK' | 'NEEDS_USER_RESOLUTION';
    options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
  }>(
    `SELECT id, family_id, status, options
     FROM family_plan_runs
     WHERE id = $1`,
    [runId],
  );
  const run = runRes.rows[0];
  if (!run) {
    throw new ApiHttpError(404, 'PLAN_RUN_NOT_FOUND', 'Execução de plano não encontrada');
  }
  if (run.family_id !== familyId) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Execução de plano pertence a outra família');
  }
  if (run.status !== 'NEEDS_USER_RESOLUTION' || !run.options) {
    throw new ApiHttpError(409, 'ALREADY_RESOLVED', 'Execução de plano não aguarda resolução');
  }

  const chosen = run.options.find((o) => o.kind === body.optionKind);
  if (!chosen) {
    throw new ApiHttpError(400, 'INVALID_OPTION', `Opção ${body.optionKind} não disponível`);
  }

  const activePlanRes = await db.query<{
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

  const horizonStart =
    body.horizonStart ?? activePlanRes.rows[0]?.horizon_start ?? '2026-11-30';
  let targetEndDate =
    body.targetEndDate ??
    activePlanRes.rows[0]?.target_end_date ??
    addDaysToDate(horizonStart, 27);

  const dailyMinutesByStudent = new Map<string, Record<number, number>>();
  if (body.dailyMinutesByStudent) {
    for (const [sid, map] of Object.entries(body.dailyMinutesByStudent)) {
      dailyMinutesByStudent.set(sid, { ...map });
    }
  } else {
    const stRows = await db.query<{ id: string }>(
      `SELECT id FROM students WHERE family_id = $1`,
      [familyId],
    );
    for (const r of stRows.rows) {
      dailyMinutesByStudent.set(r.id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 });
    }
  }

  let deferredSkillKeysByStudent: Map<string, string[]> | undefined;

  if (chosen.kind === 'EXTEND_DEADLINE') {
    targetEndDate = chosen.newTargetEndDate;
  } else if (chosen.kind === 'DEFER_SKILLS') {
    deferredSkillKeysByStudent = new Map<string, string[]>();
    for (const entry of chosen.deferredByStudent) {
      deferredSkillKeysByStudent.set(entry.studentId, [...entry.skillKeys]);
    }
  } else if (chosen.kind === 'INCREASE_CAPACITY') {
    await runInTransaction(db, async (tx) => {
      for (const gAdj of chosen.extraWeeklyMediationByGuardian) {
        await tx.query(
          `UPDATE guardians
           SET weekly_mediation_minutes = weekly_mediation_minutes + $1
           WHERE id = $2 AND family_id = $3`,
          [gAdj.extraWeeklyMinutes, gAdj.guardianId, familyId],
        );
      }
    });
    for (const sAdj of chosen.extraDailyMinutesByStudent) {
      const cur = dailyMinutesByStudent.get(sAdj.studentId) ?? {
        1: 60,
        2: 60,
        3: 60,
        4: 60,
        5: 60,
      };
      for (const dow of Object.keys(cur)) {
        const d = Number(dow);
        if ((cur[d] ?? 0) > 0) {
          cur[d] = (cur[d] ?? 0) + sAdj.extraDailyMinutes;
        }
      }
      dailyMinutesByStudent.set(sAdj.studentId, cur);
    }
  }

  const out = await planAndPersistFamily(db, {
    familyId,
    horizonStart,
    targetEndDate,
    triggerReason: 'USER_RESOLUTION',
    dailyMinutesByStudent,
    ...(deferredSkillKeysByStudent ? { deferredSkillKeysByStudent } : {}),
  });

  const persistedStudyPlanIds: Record<string, string> = {};
  for (const [sid, pid] of out.persistedStudyPlanIds.entries()) {
    persistedStudyPlanIds[sid] = pid;
  }

  return {
    resolvedRunId: runId,
    newRunId: out.familyPlanRunId,
    status: out.planResult.status,
    persistedStudyPlanIds,
    options: out.planResult.options,
  };
}

/**
 * Handles `POST /v1/families/:familyId/alerts/:alertId/ack`.
 */
export async function handleAckAlert(
  db: SqlExecutor,
  familyId: string,
  alertId: string,
): Promise<{ id: string; acknowledgedAt: string }> {
  const res = await db.query<{ id: string; acknowledged_at: Date | string }>(
    `UPDATE parental_alerts
     SET acknowledged_at = COALESCE(acknowledged_at, now())
     WHERE id = $1 AND family_id = $2
     RETURNING id, acknowledged_at`,
    [alertId, familyId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new ApiHttpError(404, 'ALERT_NOT_FOUND', 'Alerta não encontrado');
  }
  return {
    id: row.id,
    acknowledgedAt: toIso(row.acknowledged_at),
  };
}
