import {
  computeRing1Idb,
  type AttemptEventInput,
  type SkillMasteryState,
  type SkillNode,
} from '../../domain-engine/src/index.ts';
import {
  addDaysToDate,
  deriveBlockCompletion,
  getWeekStartMonday,
  resolveExcludedDates,
  type CalendarEventInput,
  type PlanBlockType,
  type StoredPlanBlock,
  type ViabilityOption,
} from '../../planner/src/index.ts';
import type { SqlExecutor } from '../../projector/src/index.ts';
import {
  ApiHttpError,
  type DashboardAction,
  type FamilyDashboardResponse,
  type GuardianSharedMediationSummary,
  type ParentalAlertRecord,
  type StudentDashboardSummary,
} from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

/**
 * Builds the "no-noise" parental dashboard (RF-06.1) for a family at a given reference date:
 * 1) Base Mastery Index (IDB) + explicit % Consolidated,
 * 2) 4-week rolling consistency excluding declared days off,
 * 3) 1–3 prioritized actionable next steps, plus multi-child shared mediation load.
 */
export async function getFamilyDashboard(
  db: SqlExecutor,
  familyId: string,
  options: { referenceDate: string },
): Promise<FamilyDashboardResponse> {
  const famRes = await db.query<{ id: string }>(`SELECT id FROM families WHERE id = $1`, [
    familyId,
  ]);
  if (famRes.rows.length === 0) {
    throw new ApiHttpError(404, 'FAMILY_NOT_FOUND', `Família ${familyId} não encontrada`);
  }

  const referenceDate = options.referenceDate;
  const weekStartDate = getWeekStartMonday(referenceDate);
  const weekEndDate = addDaysToDate(weekStartDate, 6);
  const windowStartDate = addDaysToDate(referenceDate, -27);

  // 1. Responsáveis e carga semanal compartilhada de mediação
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

  const mediationUsageRows = await db.query<{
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
  const usedByGuardian = new Map<string, number>(
    mediationUsageRows.rows.map((r) => [r.mediation_guardian_id, Number(r.total_minutes)]),
  );

  const sharedMediation: GuardianSharedMediationSummary[] = guardianRows.rows.map((g) => {
    const planned = usedByGuardian.get(g.id) ?? 0;
    const cap = g.weekly_mediation_minutes;
    return {
      guardianId: g.id,
      role: g.role,
      weeklyMediationMinutesCap: cap,
      plannedMediationMinutesThisWeek: planned,
      utilizationPct: cap > 0 ? Math.round((planned / cap) * 10_000) / 10_000 : 0,
    };
  });

  // 2. Pendência de resolução do planejador
  const latestRunRes = await db.query<{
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
  const latestRun = latestRunRes.rows[0];
  const pendingPlanResolution =
    latestRun && latestRun.status === 'NEEDS_USER_RESOLUTION' && latestRun.options
      ? {
          runId: latestRun.id,
          options: latestRun.options,
          createdAt: toIso(latestRun.created_at),
        }
      : null;

  // 3. Eventos de calendário da família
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
     WHERE family_id = $1`,
    [familyId],
  );
  const calendarEvents: CalendarEventInput[] = calRows.rows.map((r) => ({
    eventId: r.event_id,
    studentId: r.student_id,
    action: r.action,
    cancelsEventId: r.cancels_event_id,
    kind: r.kind,
    dateFrom: r.date_from,
    dateTo: r.date_to,
  }));

  // 4. Mapa global de títulos humanos das aulas (quando Biblioteca estiver migrada)
  const skillTitleMap = new Map<string, string>();
  const matTableCheck = await db.query<{ reg: string | null }>(
    `SELECT to_regclass('public.learning_materials') AS reg`,
  );
  if (matTableCheck.rows[0]?.reg) {
    const titleRows = await db.query<{ skill_key: string; title: string }>(
      `SELECT DISTINCT ON (skill_key) skill_key, title
       FROM learning_materials
       WHERE skill_key IS NOT NULL
         AND material_type = 'STUDY_GUIDE'
         AND family_id IS NULL
         AND review_status = 'PUBLISHED'`,
    );
    for (const tr of titleRows.rows) {
      skillTitleMap.set(tr.skill_key, tr.title.replace(/^Guia de estudo:\s*/i, '').trim());
    }
  }
  const blockTypeLabels: Record<string, string> = {
    NEW_CONTENT: 'Aula nova',
    REVIEW: 'Revisão',
    DETOUR: 'Reforço guiado',
    SCHOOL_SYNC: 'Contraturno',
    FREE_RHYTHM: 'Ritmo livre',
  };

  // 5. Estudantes da família
  const studentRows = await db.query<{
    id: string;
    display_name: string;
    grade_level: number;
    timezone: string;
    mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
  }>(
    `SELECT id, display_name, grade_level, timezone, mode
     FROM students
     WHERE family_id = $1
     ORDER BY display_name ASC, id ASC`,
    [familyId],
  );

  const students: StudentDashboardSummary[] = [];

  for (const st of studentRows.rows) {
    const currRes = await db.query<{ curriculum_version_id: string }>(
      `SELECT curriculum_version_id FROM student_current_curriculum WHERE student_id = $1`,
      [st.id],
    );
    let cvId = currRes.rows[0]?.curriculum_version_id ?? null;
    if (!cvId) {
      const pubRes = await db.query<{ id: string }>(
        `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
      );
      cvId = pubRes.rows[0]?.id ?? null;
    }

    const skills: SkillNode[] = [];
    const skillRingByKey = new Map<string, 'RING_1' | 'RING_2' | 'RING_3'>();
    if (cvId) {
      const skRows = await db.query<{
        id: string;
        skill_key: string;
        default_ring: 'RING_1' | 'RING_2' | 'RING_3';
        target_grade: number;
        is_milestone: boolean;
        centrality_score: number;
      }>(
        `SELECT id, skill_key, default_ring, target_grade, is_milestone, centrality_score
         FROM skills
         WHERE curriculum_version_id = $1`,
        [cvId],
      );
      for (const r of skRows.rows) {
        skills.push({
          id: r.id,
          skillKey: r.skill_key,
          ring: r.default_ring,
          targetGrade: r.target_grade,
          isMilestone: r.is_milestone,
          centralityScore: r.centrality_score,
        });
        skillRingByKey.set(r.skill_key, r.default_ring);
      }
    }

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
       WHERE student_id = $1`,
      [st.id],
    );
    const masteryStates = new Map<string, SkillMasteryState>(
      masteryRows.rows.map((r) => [
        r.skill_key,
        {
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
        },
      ]),
    );

    const idbMetrics = computeRing1Idb(skills, masteryStates, st.grade_level);

    // Consistência em janela móvel de 4 semanas descontando folgas
    const excludedDates = resolveExcludedDates(calendarEvents, st.id);
    let excludedDaysCount = 0;
    for (let i = 0; i < 28; i++) {
      if (excludedDates.has(addDaysToDate(windowStartDate, i))) {
        excludedDaysCount += 1;
      }
    }

    const blockRows = await db.query<{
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
      `SELECT pb.id, pb.plan_id, pb.scheduled_date::text AS scheduled_date, pb.seq,
              pb.skill_key, pb.block_type, pb.planned_minutes, pb.mediation_guardian_id,
              pb.mediation_minutes, pb.pinned_by_user
       FROM plan_blocks pb
       JOIN study_plans sp ON sp.id = pb.plan_id
       WHERE sp.student_id = $1
         AND sp.status = 'ACTIVE'
         AND pb.scheduled_date BETWEEN $2::date AND $3::date
       ORDER BY pb.scheduled_date ASC, pb.seq ASC`,
      [st.id, windowStartDate, referenceDate],
    );

    const nonExcludedBlocks: StoredPlanBlock[] = blockRows.rows
      .filter((r) => !excludedDates.has(r.scheduled_date))
      .map((r) => ({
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
       WHERE student_id = $1
         AND effective_at >= ($2::date - interval '1 day')::timestamptz`,
      [st.id, windowStartDate],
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

    const completion = deriveBlockCompletion(nonExcludedBlocks, attempts, st.timezone);
    const completedBlocks = nonExcludedBlocks.filter((b) => completion.get(b.id) === true).length;
    const plannedBlocksCount = nonExcludedBlocks.length;
    const consistencyPct =
      plannedBlocksCount > 0
        ? Math.round((completedBlocks / plannedBlocksCount) * 10_000) / 10_000
        : 1;

    // Alertas ativos (não reconhecidos)
    const alertRows = await db.query<{
      id: string;
      effect_id: string;
      student_id: string;
      skill_key: string;
      ring: 'RING_1' | 'RING_2';
      severity: 'RED' | 'AMBER';
      delivery_channel: 'IMMEDIATE' | 'WEEKLY_DIGEST';
      week_start_date: string;
      title: string;
      recommended_action: string;
      effective_at: Date | string;
      acknowledged_at: Date | string | null;
    }>(
      `SELECT id, effect_id, student_id, skill_key, ring, severity, delivery_channel,
              week_start_date::text AS week_start_date, title, recommended_action,
              effective_at, acknowledged_at
       FROM parental_alerts
       WHERE student_id = $1 AND acknowledged_at IS NULL
       ORDER BY
         CASE WHEN severity = 'RED' THEN 0 ELSE 1 END ASC,
         effective_at DESC`,
      [st.id],
    );

    const immediateAlerts: ParentalAlertRecord[] = [];
    let weeklyDigestCount = 0;
    for (const a of alertRows.rows) {
      if (a.delivery_channel === 'WEEKLY_DIGEST') {
        weeklyDigestCount += 1;
        continue;
      }
      immediateAlerts.push({
        id: a.id,
        effectId: a.effect_id,
        studentId: a.student_id,
        skillKey: a.skill_key,
        ring: a.ring,
        severity: a.severity,
        deliveryChannel: a.delivery_channel,
        weekStartDate: a.week_start_date,
        title: a.title,
        recommendedAction: a.recommended_action,
        effectiveAt: toIso(a.effective_at),
        acknowledgedAt: a.acknowledged_at ? toIso(a.acknowledged_at) : null,
      });
    }

    // Próximas ações (1 a 3 ações priorizadas)
    const nextActions: DashboardAction[] = [];

    if (pendingPlanResolution) {
      nextActions.push({
        kind: 'RESOLVE_PLAN',
        priority: 1,
        title: 'Escolher ajuste do cronograma',
        description: 'O plano atual excedeu a disponibilidade. Escolha uma das 3 opções de ajuste.',
        skillKey: null,
        alertId: null,
        runId: pendingPlanResolution.runId,
      });
    }

    for (const al of immediateAlerts) {
      if (al.severity === 'RED' && nextActions.length < 3) {
        nextActions.push({
          kind: 'REVIEW_ALERT',
          priority: 2,
          title: al.title,
          description: al.recommendedAction,
          skillKey: al.skillKey,
          alertId: al.id,
          runId: null,
        });
      }
    }

    for (const [sk, ms] of masteryStates.entries()) {
      if (nextActions.length >= 3) break;
      const ring = skillRingByKey.get(sk) ?? 'RING_1';
      if (ring === 'RING_3') continue;
      if (ms.state === 'AT_RISK') {
        const friendly = skillTitleMap.get(sk) ?? sk;
        nextActions.push({
          kind: 'RECOVER_AT_RISK',
          priority: 3,
          title: `Reforçar ${friendly}`,
          description: `Habilidade em risco; aplicar micro-prática e reavaliação.`,
          skillKey: sk,
          alertId: null,
          runId: null,
        });
      } else if (
        (ms.state === 'PROVISIONAL' || ms.state === 'CONSOLIDATED') &&
        ms.dueAt &&
        ms.dueAt.slice(0, 10) <= referenceDate
      ) {
        const friendly = skillTitleMap.get(sk) ?? sk;
        nextActions.push({
          kind: 'DUE_REVIEW',
          priority: 3,
          title: `Revisão pendente: ${friendly}`,
          description: `Revisão espaçada prevista para consolidar retenção.`,
          skillKey: sk,
          alertId: null,
          runId: null,
        });
      }
    }

    if (nextActions.length < 3) {
      const nextBlockRes = await db.query<{
        scheduled_date: string;
        skill_key: string | null;
        block_type: PlanBlockType;
        planned_minutes: number;
      }>(
        `SELECT pb.scheduled_date::text AS scheduled_date, pb.skill_key, pb.block_type, pb.planned_minutes
         FROM plan_blocks pb
         JOIN study_plans sp ON sp.id = pb.plan_id
         WHERE sp.student_id = $1 AND sp.status = 'ACTIVE' AND pb.scheduled_date >= $2::date
         ORDER BY pb.scheduled_date ASC, pb.seq ASC
         LIMIT 3`,
        [st.id, referenceDate],
      );
      for (const blk of nextBlockRes.rows) {
        if (nextActions.length >= 3) break;
        const friendly = blk.skill_key
          ? (skillTitleMap.get(blk.skill_key) ?? blk.skill_key)
          : (blockTypeLabels[blk.block_type] ?? blk.block_type);
        nextActions.push({
          kind: 'NEXT_BLOCK',
          priority: 4,
          title: `Próxima aula (${blk.scheduled_date}): ${friendly}`,
          description: `Sessão guiada de ${blk.planned_minutes} min — leitura, exemplo e prática.`,
          skillKey: blk.skill_key,
          alertId: null,
          runId: null,
        });
      }
    }

    if (nextActions.length === 0) {
      nextActions.push({
        kind: 'ON_TRACK',
        priority: 5,
        title: 'Tudo em dia nesta semana',
        description: 'Nenhuma pendência crítica no Anel 1 no momento.',
        skillKey: null,
        alertId: null,
        runId: null,
      });
    }

    let lessonsReadCount = 0;
    const pendingQuestions: Array<{
      skillKey: string;
      skillTitle: string;
      questionsText: string;
      updatedAt: string;
    }> = [];
    const notesCheck = await db.query<{ reg: string | null }>(
      `SELECT to_regclass('public.student_lesson_notes') AS reg`,
    );
    if (notesCheck.rows[0]?.reg) {
      const readRes = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM student_lesson_notes WHERE student_id = $1 AND lesson_completed = true`,
        [st.id],
      );
      lessonsReadCount = Number(readRes.rows[0]?.cnt ?? 0);

      const qRes = await db.query<{
        skill_key: string;
        questions_text: string;
        updated_at: Date | string;
      }>(
        `SELECT skill_key, questions_text, updated_at
         FROM student_lesson_notes
         WHERE student_id = $1 AND btrim(questions_text) <> ''
         ORDER BY updated_at DESC
         LIMIT 3`,
        [st.id],
      );
      for (const qr of qRes.rows) {
        pendingQuestions.push({
          skillKey: qr.skill_key,
          skillTitle: skillTitleMap.get(qr.skill_key) ?? qr.skill_key,
          questionsText: qr.questions_text,
          updatedAt: toIso(qr.updated_at),
        });
      }
    }

    students.push({
      studentId: st.id,
      displayName: st.display_name,
      gradeLevel: st.grade_level,
      mode: st.mode,
      baseMastery: {
        idb: idbMetrics.idb,
        consolidatedPct: idbMetrics.consolidatedPct,
        skillCount: idbMetrics.skillCount,
      },
      consistency4Weeks: {
        consistencyPct,
        plannedBlocks: plannedBlocksCount,
        completedBlocks,
        excludedDaysCount,
      },
      nextActions: nextActions.slice(0, 3),
      immediateAlerts,
      weeklyDigestCount,
      lessonsReadCount,
      pendingQuestions,
    });
  }

  return {
    familyId,
    referenceDate,
    weekStartDate,
    sharedMediation,
    pendingPlanResolution,
    students,
  };
}
