import type {
  DetourRun,
  GatingState,
  PrerequisiteEdge,
  SkillMasteryState,
} from '../../domain-engine/src/index.ts';
import { runInTransaction, type SqlExecutor } from '../../projector/src/index.ts';
import { planFamily } from './scheduler.ts';
import type {
  CalendarEventInput,
  FamilyPlanResult,
  GoalTrack,
  GuardianCapacitySpec,
  PlanBlockType,
  PlanTriggerReason,
  PinnedBlockInput,
  SchoolSyncTopic,
  SkillPlanningSpec,
  StudentPlanningInput,
  StudyMode,
  ViabilityOption,
} from './types.ts';

export interface PlanAndPersistParams {
  familyId: string;
  horizonStart: string;
  targetEndDate: string;
  triggerReason: PlanTriggerReason;
  triggeredByEventId?: string | null;
  dailyMinutesByStudent: ReadonlyMap<string, Readonly<Record<number, number>>>;
  schoolSyncTopicsByStudent?: ReadonlyMap<string, readonly SchoolSyncTopic[]>;
  includeRing3ByStudent?: ReadonlyMap<string, boolean>;
  deferredSkillKeysByStudent?: ReadonlyMap<string, readonly string[]>;
}

export interface PlanAndPersistResult {
  familyPlanRunId: string;
  blockedByPendingResolution: boolean;
  planResult: FamilyPlanResult;
  persistedStudyPlanIds: Map<string, string>;
}

const AUTOMATIC_PLAN_TRIGGERS = new Set<PlanTriggerReason>([
  'HARD_PREREQ_AT_RISK',
  'DELAY_THRESHOLD',
  'CALENDAR',
  'DETOUR',
]);

function resolveExpectedMinutes(
  baseDurationByAge: Record<string, number>,
  gradeLevel: number,
): number {
  const ageGuess = String(gradeLevel + 5);
  const byAge = baseDurationByAge[ageGuess] ?? baseDurationByAge['default'];
  if (typeof byAge === 'number' && byAge > 0) {
    return Math.max(5, Math.ceil(byAge / 60));
  }
  return 20;
}

/**
 * Loads projected domain state, shared guardian capacity, and calendar events
 * for a family, runs `planFamily()`, and persists `family_plan_runs`,
 * `study_plans`, and `plan_blocks` atomically without cutting active plans
 * silently when `NEEDS_USER_RESOLUTION`.
 */
export async function planAndPersistFamily(
  db: SqlExecutor,
  params: PlanAndPersistParams,
): Promise<PlanAndPersistResult> {
  return runInTransaction(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2))', [
      params.familyId,
    ]);

    if (AUTOMATIC_PLAN_TRIGGERS.has(params.triggerReason)) {
      const latestRun = await tx.query<{
        id: string;
        status: 'OK' | 'NEEDS_USER_RESOLUTION';
        options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
        input_watermark: string;
      }>(
        `SELECT id, status, options, input_watermark
         FROM family_plan_runs
         WHERE family_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [params.familyId],
      );
      const pending = latestRun.rows[0];
      if (pending && pending.status === 'NEEDS_USER_RESOLUTION') {
        return {
          familyPlanRunId: pending.id,
          blockedByPendingResolution: true,
          planResult: {
            status: 'NEEDS_USER_RESOLUTION',
            options: pending.options,
            studentPlans: new Map(),
            guardianWeeklyMediationUsed: new Map(),
            inputWatermark: pending.input_watermark,
          },
          persistedStudyPlanIds: new Map(),
        };
      }
    }

    const guardianRows = await tx.query<{ id: string; weekly_mediation_minutes: number }>(
      `SELECT id, weekly_mediation_minutes
       FROM guardians
       WHERE family_id = $1
       ORDER BY id ASC`,
      [params.familyId],
    );
    const guardians: GuardianCapacitySpec[] = guardianRows.rows.map((r) => ({
      guardianId: r.id,
      weeklyMediationMinutes: r.weekly_mediation_minutes,
    }));

    const studentRows = await tx.query<{
      id: string;
      grade_level: number;
      mode: StudyMode;
      goal_track: GoalTrack;
      planning_prefs: Record<string, number>;
    }>(
      `SELECT id, grade_level, mode, goal_track, planning_prefs
       FROM students
       WHERE family_id = $1
       ORDER BY id ASC`,
      [params.familyId],
    );

    const calRows = await tx.query<{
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
      [params.familyId],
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

    const studentsInput: StudentPlanningInput[] = [];

    for (const st of studentRows.rows) {
      const currRes = await tx.query<{ curriculum_version_id: string }>(
        `SELECT curriculum_version_id
         FROM student_current_curriculum
         WHERE student_id = $1`,
        [st.id],
      );
      let cvId = currRes.rows[0]?.curriculum_version_id ?? null;
      if (!cvId) {
        const latestPub = await tx.query<{ id: string }>(
          `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
        );
        cvId = latestPub.rows[0]?.id ?? null;
      }
      if (!cvId) {
        throw new Error(`Nenhuma versão de currículo publicada encontrada para aluno ${st.id}`);
      }

      const skillRows = await tx.query<{
        id: string;
        skill_key: string;
        default_ring: 'RING_1' | 'RING_2' | 'RING_3';
        target_grade: number;
        is_milestone: boolean;
        centrality_score: number;
        base_duration_sec_by_age: Record<string, number>;
      }>(
        `SELECT id, skill_key, default_ring, target_grade, is_milestone,
                centrality_score, base_duration_sec_by_age
         FROM skills
         WHERE curriculum_version_id = $1`,
        [cvId],
      );
      const skills: SkillPlanningSpec[] = skillRows.rows.map((r) => ({
        id: r.id,
        skillKey: r.skill_key,
        ring: r.default_ring,
        targetGrade: r.target_grade,
        isMilestone: r.is_milestone,
        centralityScore: r.centrality_score,
        expectedMinutes: resolveExpectedMinutes(r.base_duration_sec_by_age ?? {}, st.grade_level),
      }));

      const prereqRows = await tx.query<{
        source_skill_id: string;
        target_skill_id: string;
        edge_type: 'HARD' | 'SOFT';
      }>(
        `SELECT source_skill_id, target_skill_id, edge_type
         FROM skill_prerequisites
         WHERE curriculum_version_id = $1`,
        [cvId],
      );
      const prerequisites: PrerequisiteEdge[] = prereqRows.rows.map((r) => ({
        sourceSkillId: r.source_skill_id,
        targetSkillId: r.target_skill_id,
        edgeType: r.edge_type,
      }));

      const weightRows = await tx.query<{ skill_key: string; weight: number }>(
        `SELECT skill_key, weight
         FROM skill_goal_weights
         WHERE curriculum_version_id = $1 AND goal_track = $2`,
        [cvId, st.goal_track],
      );
      const goalWeights = new Map<string, number>(
        weightRows.rows.map((r) => [r.skill_key, r.weight]),
      );

      const masteryRows = await tx.query<{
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
            enteredProvisionalAt: r.entered_provisional_at
              ? new Date(r.entered_provisional_at).toISOString()
              : null,
            consolidatedAt: r.consolidated_at
              ? new Date(r.consolidated_at).toISOString()
              : null,
            srsStep: r.srs_step,
            srsPassedCount: r.srs_passed_count,
            holdStreak: r.hold_streak,
            lastCountedReviewLocalDate: r.last_counted_review_local_date,
            dueAt: r.due_at ? new Date(r.due_at).toISOString() : null,
            lastEventId: r.last_event_id,
            lastEffectiveAt: r.last_effective_at
              ? new Date(r.last_effective_at).toISOString()
              : null,
            rulesVersion: r.rules_version,
          },
        ]),
      );

      const gatingRows = await tx.query<{
        student_id: string;
        skill_key: string;
        is_unlocked: boolean;
        via_override: boolean;
        blocking_skill_keys: string[];
        rules_version: string;
      }>(
        `SELECT student_id, skill_key, is_unlocked, via_override, blocking_skill_keys, rules_version
         FROM gating_states
         WHERE student_id = $1`,
        [st.id],
      );
      const gatingStates = new Map<string, GatingState>(
        gatingRows.rows.map((r) => [
          r.skill_key,
          {
            studentId: r.student_id,
            skillKey: r.skill_key,
            isUnlocked: r.is_unlocked,
            viaOverride: r.via_override,
            blockingSkillKeys: r.blocking_skill_keys,
            rulesVersion: r.rules_version,
          },
        ]),
      );

      const detourRows = await tx.query<{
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
         WHERE student_id = $1`,
        [st.id],
      );
      const detourRuns: DetourRun[] = detourRows.rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        triggerSkillKey: r.trigger_skill_key,
        triggerAssessmentId: r.trigger_assessment_id,
        rootCauseSkillKey: r.root_cause_skill_key,
        status: r.status,
        attemptNumber: r.attempt_number,
        openedAt: new Date(r.opened_at).toISOString(),
        closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
        rulesVersion: r.rules_version,
      }));

      const pinnedRows = await tx.query<{
        scheduled_date: string;
        skill_key: string | null;
        block_type: PlanBlockType;
        planned_minutes: number;
        mediation_guardian_id: string | null;
        mediation_minutes: number;
      }>(
        `SELECT pb.scheduled_date::text AS scheduled_date, pb.skill_key, pb.block_type,
                pb.planned_minutes, pb.mediation_guardian_id, pb.mediation_minutes
         FROM plan_blocks pb
         JOIN study_plans sp ON sp.id = pb.plan_id
         WHERE sp.student_id = $1 AND sp.status = 'ACTIVE' AND pb.pinned_by_user = true`,
        [st.id],
      );
      const pinnedBlocks: PinnedBlockInput[] = pinnedRows.rows.map((r) => ({
        scheduledDate: r.scheduled_date,
        skillKey: r.skill_key,
        blockType: r.block_type,
        plannedMinutes: r.planned_minutes,
        mediationGuardianId: r.mediation_guardian_id,
        mediationMinutes: r.mediation_minutes,
      }));

      const dailyMinutesByWeekday = params.dailyMinutesByStudent.get(st.id) ?? {
        1: 60,
        2: 60,
        3: 60,
        4: 60,
        5: 60,
      };
      const schoolSync = params.schoolSyncTopicsByStudent?.get(st.id);
      const includeRing3 = params.includeRing3ByStudent?.get(st.id) ?? false;

      studentsInput.push({
        studentId: st.id,
        gradeLevel: st.grade_level,
        mode: st.mode,
        goalTrack: st.goal_track,
        dailyMinutesByWeekday,
        gapShareWithGaps: st.planning_prefs?.gap_share_with_gaps ?? 0.7,
        gapShareWithoutGaps: st.planning_prefs?.gap_share_without_gaps ?? 0.3,
        skills,
        prerequisites,
        goalWeights,
        masteryStates,
        gatingStates,
        detourRuns,
        includeRing3,
        pinnedBlocks,
        ...(schoolSync ? { schoolSyncTopics: schoolSync } : {}),
      });
    }

    const planResult = planFamily({
      familyId: params.familyId,
      horizonStart: params.horizonStart,
      targetEndDate: params.targetEndDate,
      guardians,
      students: studentsInput,
      calendarEvents,
      ...(params.deferredSkillKeysByStudent
        ? { deferredSkillKeysByStudent: params.deferredSkillKeysByStudent }
        : {}),
    });

    const runIns = await tx.query<{ id: string }>(
      `INSERT INTO family_plan_runs (
         family_id, triggered_by_event_id, trigger_reason, status, options, input_watermark
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id`,
      [
        params.familyId,
        params.triggeredByEventId ?? null,
        params.triggerReason,
        planResult.status,
        planResult.options ? JSON.stringify(planResult.options) : null,
        planResult.inputWatermark,
      ],
    );
    const familyPlanRunId = runIns.rows[0]!.id;
    const persistedStudyPlanIds = new Map<string, string>();

    if (planResult.status === 'OK') {
      for (const [studentId, studentPlan] of planResult.studentPlans.entries()) {
        const verRes = await tx.query<{ max_ver: number }>(
          `SELECT COALESCE(MAX(version), 0) AS max_ver FROM study_plans WHERE student_id = $1`,
          [studentId],
        );
        const nextVersion = Number(verRes.rows[0]?.max_ver ?? 0) + 1;

        await tx.query(
          `UPDATE study_plans SET status = 'SUPERSEDED'
           WHERE student_id = $1 AND status = 'ACTIVE'`,
          [studentId],
        );

        const spIns = await tx.query<{ id: string }>(
          `INSERT INTO study_plans (
             student_id, family_plan_run_id, version, horizon_start, target_end_date, status
           ) VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
           RETURNING id`,
          [
            studentId,
            familyPlanRunId,
            nextVersion,
            params.horizonStart,
            params.targetEndDate,
          ],
        );
        const studyPlanId = spIns.rows[0]!.id;
        persistedStudyPlanIds.set(studentId, studyPlanId);

        for (const block of studentPlan.blocks) {
          await tx.query(
            `INSERT INTO plan_blocks (
               plan_id, scheduled_date, seq, skill_key, block_type,
               planned_minutes, mediation_guardian_id, mediation_minutes, pinned_by_user
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              studyPlanId,
              block.scheduledDate,
              block.seq,
              block.skillKey,
              block.blockType,
              block.plannedMinutes,
              block.mediationGuardianId,
              block.mediationMinutes,
              block.pinnedByUser,
            ],
          );
        }
      }
    }

    return {
      familyPlanRunId,
      blockedByPendingResolution: false,
      planResult,
      persistedStudyPlanIds,
    };
  });
}
