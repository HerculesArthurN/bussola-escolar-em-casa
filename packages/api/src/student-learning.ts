import { randomUUID } from 'node:crypto';
import {
  computeGatingStates,
  computePayloadHashHex,
  type DetourRun,
  type GatingState,
  type PrerequisiteEdge,
  type SkillMasteryState,
  type SkillNode,
} from '../../domain-engine/src/index.ts';
import { ingestAndProjectBatch, type SqlExecutor } from '../../projector/src/index.ts';
import { consumePendingEffects } from './effects-consumer.ts';
import {
  ApiHttpError,
  type CreateGatingOverrideRequestBody,
  type NextLearningItem,
  type StudentSkillStatus,
} from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export async function assertStudentInFamily(
  db: SqlExecutor,
  studentId: string,
  familyId: string,
): Promise<{ id: string; familyId: string; gradeLevel: number; timezone: string }> {
  const res = await db.query<{
    id: string;
    family_id: string;
    grade_level: number;
    timezone: string;
  }>(`SELECT id, family_id, grade_level, timezone FROM students WHERE id = $1`, [studentId]);
  const st = res.rows[0];
  if (!st) {
    throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado');
  }
  if (st.family_id !== familyId) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Estudante pertence a outra família');
  }
  return {
    id: st.id,
    familyId: st.family_id,
    gradeLevel: st.grade_level,
    timezone: st.timezone,
  };
}

async function resolveStudentCurriculumVersionId(
  db: SqlExecutor,
  studentId: string,
): Promise<string> {
  const currRes = await db.query<{ curriculum_version_id: string }>(
    `SELECT curriculum_version_id FROM student_current_curriculum WHERE student_id = $1`,
    [studentId],
  );
  let cvId = currRes.rows[0]?.curriculum_version_id ?? null;
  if (!cvId) {
    const pubRes = await db.query<{ id: string }>(
      `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
    );
    cvId = pubRes.rows[0]?.id ?? null;
  }
  if (!cvId) {
    throw new ApiHttpError(
      400,
      'NO_PUBLISHED_CURRICULUM',
      'Nenhuma versão curricular publicada encontrada',
    );
  }
  return cvId;
}

/**
 * Handles `GET /v1/students/:studentId/skills`:
 * Returns all skills in the student's curriculum along with mastery state,
 * HARD-prerequisite gating state, and active/escalated detour runs.
 */
export async function handleGetStudentSkills(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
): Promise<{
  studentId: string;
  curriculumVersionId: string;
  skills: StudentSkillStatus[];
}> {
  await assertStudentInFamily(db, studentId, familyId);
  const cvId = await resolveStudentCurriculumVersionId(db, studentId);

  const skillRows = await db.query<{
    id: string;
    skill_key: string;
    subject: string;
    axis: string;
    target_grade: number;
    default_ring: 'RING_1' | 'RING_2' | 'RING_3';
    is_milestone: boolean;
    centrality_score: number;
  }>(
    `SELECT id, skill_key, subject, axis, target_grade, default_ring, is_milestone, centrality_score
     FROM skills
     WHERE curriculum_version_id = $1
     ORDER BY target_grade ASC, subject ASC, skill_key ASC`,
    [cvId],
  );

  const prereqRows = await db.query<{
    source_skill_id: string;
    target_skill_id: string;
    edge_type: 'HARD' | 'SOFT';
  }>(
    `SELECT source_skill_id, target_skill_id, edge_type
     FROM skill_prerequisites
     WHERE curriculum_version_id = $1`,
    [cvId],
  );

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
    [studentId],
  );

  const masteryByKey = new Map<string, SkillMasteryState>();
  for (const r of masteryRows.rows) {
    masteryByKey.set(r.skill_key, {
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
    });
  }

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
     WHERE student_id = $1`,
    [studentId],
  );

  let gatingByKey: Map<string, GatingState>;
  if (gatingRows.rows.length > 0) {
    gatingByKey = new Map(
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
  } else {
    const skillNodes: SkillNode[] = skillRows.rows.map((s) => ({
      id: s.id,
      skillKey: s.skill_key,
      ring: s.default_ring,
      targetGrade: s.target_grade,
      isMilestone: s.is_milestone,
      centralityScore: s.centrality_score,
    }));
    const edges: PrerequisiteEdge[] = prereqRows.rows.map((p) => ({
      sourceSkillId: p.source_skill_id,
      targetSkillId: p.target_skill_id,
      edgeType: p.edge_type,
    }));
    gatingByKey = computeGatingStates(studentId, skillNodes, edges, masteryByKey);
  }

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
  const detoursBySkill = new Map<string, DetourRun[]>();
  for (const r of detourRows.rows) {
    const run: DetourRun = {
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
    };
    const arr = detoursBySkill.get(r.trigger_skill_key);
    if (arr) arr.push(run);
    else detoursBySkill.set(r.trigger_skill_key, [run]);
  }

  const skills: StudentSkillStatus[] = skillRows.rows.map((s) => {
    const m = masteryByKey.get(s.skill_key);
    const g = gatingByKey.get(s.skill_key);
    return {
      skillId: s.id,
      skillKey: s.skill_key,
      subject: s.subject,
      axis: s.axis,
      targetGrade: s.target_grade,
      defaultRing: s.default_ring,
      isMilestone: s.is_milestone,
      masteryState: m?.state ?? 'NOT_STARTED',
      provisionalOrigin: m?.provisionalOrigin ?? null,
      dueAt: m?.dueAt ?? null,
      isUnlocked: g?.isUnlocked ?? true,
      viaOverride: g?.viaOverride ?? false,
      blockingSkillKeys: [...(g?.blockingSkillKeys ?? [])],
      activeDetours: detoursBySkill.get(s.skill_key) ?? [],
    };
  });

  return {
    studentId,
    curriculumVersionId: cvId,
    skills,
  };
}

/**
 * Handles `GET /v1/students/:studentId/next-items`:
 * Selects unlocked learning items for the student matching requested context / skill_key.
 */
export async function handleGetNextItems(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
  options: {
    context?: string | null;
    skillKey?: string | null;
    limit?: number;
  } = {},
): Promise<{
  studentId: string;
  curriculumVersionId: string;
  context: string;
  skills: StudentSkillStatus[];
  items: NextLearningItem[];
}> {
  const st = await assertStudentInFamily(db, studentId, familyId);
  const { curriculumVersionId, skills } = await handleGetStudentSkills(db, familyId, studentId);

  const context =
    options.context && options.context.trim() !== '' ? options.context.trim().toUpperCase() : 'PRACTICE';
  const limit = Math.max(1, Math.min(30, options.limit ?? 10));

  const stateRank = (state: SkillMasteryState['state']): number => {
    if (state === 'AT_RISK') return 0;
    if (state === 'IN_PROGRESS') return 1;
    if (state === 'NOT_STARTED') return 2;
    if (state === 'PROVISIONAL') return 3;
    return 4;
  };

  let targetSkills: StudentSkillStatus[];
  if (options.skillKey) {
    targetSkills = skills.filter((s) => s.skillKey === options.skillKey && s.isUnlocked);
  } else {
    targetSkills = skills
      .filter((s) => s.isUnlocked && s.masteryState !== 'CONSOLIDATED')
      .sort((a, b) => {
        const aInGrade = a.targetGrade <= st.gradeLevel ? 0 : 1;
        const bInGrade = b.targetGrade <= st.gradeLevel ? 0 : 1;
        if (aInGrade !== bInGrade) return aInGrade - bInGrade;
        const rDiff = stateRank(a.masteryState) - stateRank(b.masteryState);
        if (rDiff !== 0) return rDiff;
        if (a.targetGrade !== b.targetGrade) return a.targetGrade - b.targetGrade;
        return a.skillKey.localeCompare(b.skillKey);
      });
  }

  const targetKeys = targetSkills.map((s) => s.skillKey);
  if (targetKeys.length === 0) {
    return {
      studentId,
      curriculumVersionId,
      context,
      skills,
      items: [],
    };
  }

  const skillMap = new Map(targetSkills.map((s) => [s.skillKey, s]));

  const itemRows = await db.query<{
    item_key: string;
    item_revision: number;
    skill_key: string;
    format: string;
    is_contextualized: boolean;
    allowed_contexts: string[];
    content: Record<string, unknown>;
    expected_duration_ms_by_age: Record<string, number>;
  }>(
    `SELECT item_key, item_revision, skill_key, format, is_contextualized,
            allowed_contexts::text[] AS allowed_contexts, content, expected_duration_ms_by_age
     FROM items
     WHERE valid_from_version_id = $1
       AND review_status = 'PUBLISHED'
       AND skill_key = ANY($2::text[])
       AND $3::text = ANY(allowed_contexts::text[])
     ORDER BY item_key ASC, item_revision DESC`,
    [curriculumVersionId, targetKeys, context],
  );

  // If no items explicitly matched requested context (e.g. DIAGNOSTIC), fall back to any PUBLISHED item for target skills
  const effectiveItemRows =
    itemRows.rows.length > 0
      ? itemRows.rows
      : (
          await db.query<{
            item_key: string;
            item_revision: number;
            skill_key: string;
            format: string;
            is_contextualized: boolean;
            allowed_contexts: string[];
            content: Record<string, unknown>;
            expected_duration_ms_by_age: Record<string, number>;
          }>(
            `SELECT item_key, item_revision, skill_key, format, is_contextualized,
                    allowed_contexts::text[] AS allowed_contexts, content, expected_duration_ms_by_age
             FROM items
             WHERE valid_from_version_id = $1
               AND review_status = 'PUBLISHED'
               AND skill_key = ANY($2::text[])
             ORDER BY item_key ASC, item_revision DESC`,
            [curriculumVersionId, targetKeys],
          )
        ).rows;

  // Sort by targetSkills priority order, keeping latest revision per item_key
  const priorityOrder = new Map(targetKeys.map((k, idx) => [k, idx]));
  const seenKeys = new Set<string>();
  const selectedRows = effectiveItemRows
    .filter((r) => {
      if (seenKeys.has(r.item_key)) return false;
      seenKeys.add(r.item_key);
      return true;
    })
    .sort((a, b) => {
      const pa = priorityOrder.get(a.skill_key) ?? 999;
      const pb = priorityOrder.get(b.skill_key) ?? 999;
      if (pa !== pb) return pa - pb;
      return a.item_key.localeCompare(b.item_key);
    })
    .slice(0, limit);

  if (selectedRows.length === 0) {
    return {
      studentId,
      curriculumVersionId,
      context,
      skills,
      items: [],
    };
  }

  const selectedKeys = selectedRows.map((r) => r.item_key);
  const optRows = await db.query<{
    item_key: string;
    item_revision: number;
    option_key: string;
    is_correct: boolean;
    feedback_text: string;
  }>(
    `SELECT item_key, item_revision, option_key, is_correct, feedback_text
     FROM item_options
     WHERE item_key = ANY($1::text[])
     ORDER BY item_key ASC, option_key ASC`,
    [selectedKeys],
  );

  const optsByItem = new Map<string, NextLearningItem['options']>();
  for (const o of optRows.rows) {
    const idKey = `${o.item_key}:${o.item_revision}`;
    const arr = optsByItem.get(idKey) ?? [];
    arr.push({
      optionKey: o.option_key,
      isCorrect: o.is_correct,
      feedbackText: o.feedback_text,
    });
    optsByItem.set(idKey, arr);
  }

  const ageKey = String(st.gradeLevel + 5);
  const items: NextLearningItem[] = selectedRows.map((r) => {
    const sk = skillMap.get(r.skill_key)!;
    const durMap = r.expected_duration_ms_by_age ?? {};
    const expectedDurationMs = durMap[ageKey] ?? durMap['default'] ?? 20_000;
    return {
      itemKey: r.item_key,
      itemRevision: r.item_revision,
      skillId: sk.skillId,
      skillKey: r.skill_key,
      subject: sk.subject,
      targetGrade: sk.targetGrade,
      curriculumVersionId,
      format: r.format,
      isContextualized: r.is_contextualized,
      allowedContexts: r.allowed_contexts,
      expectedDurationMs,
      content: r.content ?? {},
      options: optsByItem.get(`${r.item_key}:${r.item_revision}`) ?? [],
    };
  });

  return {
    studentId,
    curriculumVersionId,
    context,
    skills,
    items,
  };
}

/**
 * Handles `POST /v1/students/:studentId/gating-overrides`:
 * Appends a `gating_override_events` fact through `ingestAndProjectBatch`
 * so `gating_states` is updated without touching mastery states or IDB.
 */
export async function handleCreateGatingOverride(
  db: SqlExecutor,
  familyId: string,
  guardianId: string,
  studentId: string,
  body: CreateGatingOverrideRequestBody,
) {
  await assertStudentInFamily(db, studentId, familyId);
  if (!body || typeof body.skillKey !== 'string' || body.skillKey.trim() === '') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'skillKey obrigatório');
  }
  if (typeof body.reason !== 'string' || body.reason.trim() === '') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'reason obrigatório para liberação manual');
  }
  const action = body.action ?? 'GRANT';
  if (action !== 'GRANT' && action !== 'REVOKE') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'action deve ser GRANT ou REVOKE');
  }

  const cvId = await resolveStudentCurriculumVersionId(db, studentId);
  const skCheck = await db.query<{ id: string }>(
    `SELECT id FROM skills WHERE curriculum_version_id = $1 AND skill_key = $2`,
    [cvId, body.skillKey.trim()],
  );
  if (skCheck.rows.length === 0) {
    throw new ApiHttpError(404, 'SKILL_NOT_FOUND', `Habilidade ${body.skillKey} não encontrada`);
  }

  const deviceId = `web-guardian-${guardianId}`;
  const seqRes = await db.query<{ next_seq: string | number }>(
    `SELECT COALESCE(MAX(device_seq), 0) + 1 AS next_seq FROM ingested_events WHERE device_id = $1`,
    [deviceId],
  );
  const deviceSeq = Number(seqRes.rows[0]?.next_seq ?? 1);
  const nowIso = new Date().toISOString();
  const payload = {
    curriculum_version_id: cvId,
    skill_key: body.skillKey.trim(),
    guardian_id: guardianId,
    reason: body.reason.trim(),
    action,
  };
  const eventId = randomUUID();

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
        event_table: 'gating_override_events',
        student_id: studentId,
        device_id: deviceId,
        device_seq: deviceSeq,
        occurred_at_device: nowIso,
        payload_hash: computePayloadHashHex(payload),
        payload,
      },
    ],
  });

  await consumePendingEffects(db, familyId);
  const updated = await handleGetStudentSkills(db, familyId, studentId);
  const skillStatus = updated.skills.find((s) => s.skillKey === body.skillKey.trim()) ?? null;

  return {
    eventId,
    status: batchRes.ingestRows[0]?.status ?? 'ACCEPTED',
    skill: skillStatus,
  };
}
