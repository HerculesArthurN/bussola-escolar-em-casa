import {
  RULES_VERSION,
  computeIdempotencyKey,
  projectStudentDomain,
  type AssessmentContext,
  type AssessmentEventInput,
  type AssessmentEventType,
  type AttemptEventInput,
  type GatingOverrideAction,
  type GatingOverrideEventInput,
  type ItemDefinition,
  type ItemOptionDefinition,
  type ItemReviewStatus,
  type MasteryState,
  type PrerequisiteEdge,
  type QuarantineReason,
  type SkillNode,
} from '../../domain-engine/src/index.ts';
import { runInTransaction } from './db.ts';
import type {
  IngestAndProjectInput,
  IngestAndProjectResult,
  IngestBatchRow,
  PersistedEffectRecord,
  ReprojectStudentOptions,
  ReprojectStudentResult,
  SkillStateDiff,
  SqlExecutor,
} from './types.ts';

interface StudentRow {
  id: string;
  family_id: string;
  birth_date: string;
  grade_level: number;
  timezone: string;
}

interface SkillRow {
  id: string;
  skill_key: string;
  default_ring: 'RING_1' | 'RING_2' | 'RING_3';
  target_grade: number;
  is_milestone: boolean;
  centrality_score: number;
}

interface PrereqRow {
  source_skill_id: string;
  target_skill_id: string;
  edge_type: 'HARD' | 'SOFT';
}

interface AssessmentEventRow {
  event_id: string;
  student_id: string;
  assessment_id: string;
  event_type: AssessmentEventType;
  context_type: AssessmentContext;
  unit_key: string | null;
  skill_keys: string[];
  detour_run_id: string | null;
  session_id: string;
  curriculum_version_id: string;
  device_id: string;
  device_seq: string | number;
  effective_at: Date | string;
}

interface AttemptEventRow {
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
}

interface OverrideEventRow {
  event_id: string;
  student_id: string;
  skill_key: string;
  action: GatingOverrideAction;
  device_id: string;
  device_seq: string | number;
  effective_at: Date | string;
}

interface ItemRow {
  item_key: string;
  item_revision: number;
  skill_key: string;
  format: string;
  is_contextualized: boolean;
  allowed_contexts: AssessmentContext[];
  expected_duration_ms_by_age: Record<string, number>;
  empirical_median_ms: number | null;
  review_status: ItemReviewStatus;
  quarantine_reason: QuarantineReason | null;
  answer_spec: ItemDefinition['answerSpec'];
}

interface ItemOptionRow {
  item_key: string;
  item_revision: number;
  option_key: string;
  is_correct: boolean;
  misconception_code: string | null;
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function computeDeterministicAgeYears(
  birthDateStr: string,
  referenceIso: string,
): number {
  const [byStr, bmStr, bdStr] = birthDateStr.slice(0, 10).split('-');
  const by = Number(byStr);
  const bm = Number(bmStr);
  const bd = Number(bdStr);

  const ref = new Date(referenceIso);
  const ry = ref.getUTCFullYear();
  const rm = ref.getUTCMonth() + 1;
  const rd = ref.getUTCDate();

  let age = ry - by;
  if (rm < bm || (rm === bm && rd < bd)) {
    age -= 1;
  }
  return Math.max(1, age);
}

/**
 * Reprojects all derived tables for a student deterministically under an
 * exclusive per-student advisory lock (`hashtextextended(studentId, 1)`).
 */
export async function reprojectStudent(
  db: SqlExecutor,
  studentId: string,
  options: ReprojectStudentOptions = {},
): Promise<ReprojectStudentResult> {
  const rulesVersion = options.rulesVersion ?? RULES_VERSION;

  return runInTransaction(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))', [studentId]);

    const studentRes = await tx.query<StudentRow>(
      `SELECT id, family_id, birth_date::text AS birth_date, grade_level, timezone
       FROM students
       WHERE id = $1`,
      [studentId],
    );
    const student = studentRes.rows[0];
    if (!student) {
      throw new Error(`Estudante não encontrado: ${studentId}`);
    }

    const currRes = await tx.query<{
      curriculum_version_id: string;
      effective_from: Date | string;
    }>(
      `SELECT curriculum_version_id, effective_from
       FROM student_current_curriculum
       WHERE student_id = $1`,
      [studentId],
    );

    let curriculumVersionId = currRes.rows[0]?.curriculum_version_id ?? null;
    let referenceIso = currRes.rows[0]?.effective_from
      ? toIsoString(currRes.rows[0].effective_from)
      : null;

    if (!curriculumVersionId) {
      const fallbackCv = await tx.query<{ curriculum_version_id: string }>(
        `SELECT curriculum_version_id FROM (
           SELECT curriculum_version_id, effective_at FROM attempt_events WHERE student_id = $1
           UNION ALL
           SELECT curriculum_version_id, effective_at FROM assessment_events WHERE student_id = $1
         ) t
         ORDER BY effective_at DESC
         LIMIT 1`,
        [studentId],
      );
      curriculumVersionId = fallbackCv.rows[0]?.curriculum_version_id ?? null;
    }

    if (!curriculumVersionId) {
      const latestPublished = await tx.query<{ id: string; published_at: Date | string }>(
        `SELECT id, published_at
         FROM curriculum_versions
         WHERE status = 'PUBLISHED'
         ORDER BY published_at DESC
         LIMIT 1`,
      );
      curriculumVersionId = latestPublished.rows[0]?.id ?? null;
      if (!referenceIso && latestPublished.rows[0]?.published_at) {
        referenceIso = toIsoString(latestPublished.rows[0].published_at);
      }
    }

    if (!curriculumVersionId) {
      throw new Error(`Nenhuma versão de currículo encontrada para o estudante ${studentId}`);
    }

    const prevStateRows = await tx.query<{ skill_key: string; state: MasteryState }>(
      `SELECT skill_key, state FROM skill_mastery_states WHERE student_id = $1`,
      [studentId],
    );
    const prevStates = new Map<string, MasteryState>(
      prevStateRows.rows.map((r) => [r.skill_key, r.state]),
    );

    const skillRows = await tx.query<SkillRow>(
      `SELECT id, skill_key, default_ring, target_grade, is_milestone, centrality_score
       FROM skills
       WHERE curriculum_version_id = $1`,
      [curriculumVersionId],
    );
    const skills: SkillNode[] = skillRows.rows.map((r) => ({
      id: r.id,
      skillKey: r.skill_key,
      ring: r.default_ring,
      targetGrade: r.target_grade,
      isMilestone: r.is_milestone,
      centralityScore: r.centrality_score,
    }));
    const skillKeyById = new Map<string, string>(skills.map((s) => [s.id, s.skillKey]));

    const prereqRows = await tx.query<PrereqRow>(
      `SELECT source_skill_id, target_skill_id, edge_type
       FROM skill_prerequisites
       WHERE curriculum_version_id = $1`,
      [curriculumVersionId],
    );
    const prerequisites: PrerequisiteEdge[] = prereqRows.rows.map((r) => ({
      sourceSkillId: r.source_skill_id,
      targetSkillId: r.target_skill_id,
      edgeType: r.edge_type,
    }));

    const hardPrereqKeys = new Set<string>();
    for (const edge of prerequisites) {
      if (edge.edgeType === 'HARD') {
        const key = skillKeyById.get(edge.sourceSkillId);
        if (key) hardPrereqKeys.add(key);
      }
    }

    const assessmentRows = await tx.query<AssessmentEventRow>(
      `SELECT event_id, student_id, assessment_id, event_type, context_type, unit_key,
              skill_keys, detour_run_id, session_id, curriculum_version_id,
              device_id, device_seq, effective_at
       FROM assessment_events
       WHERE student_id = $1
       ORDER BY effective_at ASC, device_id ASC, device_seq ASC, event_id ASC`,
      [studentId],
    );
    const assessmentEvents: AssessmentEventInput[] = assessmentRows.rows.map((r) => ({
      eventId: r.event_id,
      studentId: r.student_id,
      assessmentId: r.assessment_id,
      eventType: r.event_type,
      contextType: r.context_type,
      unitKey: r.unit_key,
      skillKeys: r.skill_keys ?? [],
      detourRunId: r.detour_run_id,
      sessionId: r.session_id,
      curriculumVersionId: r.curriculum_version_id,
      deviceId: r.device_id,
      deviceSeq: Number(r.device_seq),
      effectiveAt: toIsoString(r.effective_at),
    }));

    const attemptRows = await tx.query<AttemptEventRow>(
      `SELECT event_id, student_id, assessment_id, session_id, skill_key,
              curriculum_version_id, item_key, item_revision, chosen_option_key,
              raw_response, response_time_ms, hint_used, with_help,
              device_id, device_seq, effective_at
       FROM attempt_events
       WHERE student_id = $1
       ORDER BY effective_at ASC, device_id ASC, device_seq ASC, event_id ASC`,
      [studentId],
    );
    const rawAttempts: AttemptEventInput[] = attemptRows.rows.map((r) => ({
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
      effectiveAt: toIsoString(r.effective_at),
    }));

    const overrideRows = await tx.query<OverrideEventRow>(
      `SELECT event_id, student_id, skill_key, action, device_id, device_seq, effective_at
       FROM gating_override_events
       WHERE student_id = $1
       ORDER BY effective_at ASC, device_id ASC, device_seq ASC, event_id ASC`,
      [studentId],
    );
    const overrideEvents: GatingOverrideEventInput[] = overrideRows.rows.map((r) => ({
      eventId: r.event_id,
      studentId: r.student_id,
      skillKey: r.skill_key,
      action: r.action,
      deviceId: r.device_id,
      deviceSeq: Number(r.device_seq),
      effectiveAt: toIsoString(r.effective_at),
    }));

    const itemsByRevision = new Map<string, ItemDefinition>();
    const uniqueItemKeys = [...new Set(rawAttempts.map((a) => a.itemKey))];
    if (uniqueItemKeys.length > 0) {
      const itemRows = await tx.query<ItemRow>(
        `SELECT item_key, item_revision, skill_key, format, is_contextualized,
                allowed_contexts, expected_duration_ms_by_age, empirical_median_ms,
                review_status, quarantine_reason, answer_spec
         FROM items
         WHERE item_key = ANY($1::text[])`,
        [uniqueItemKeys],
      );
      const optionRows = await tx.query<ItemOptionRow>(
        `SELECT item_key, item_revision, option_key, is_correct, misconception_code
         FROM item_options
         WHERE item_key = ANY($1::text[])`,
        [uniqueItemKeys],
      );

      const optsByItemRev = new Map<string, ItemOptionDefinition[]>();
      for (const opt of optionRows.rows) {
        const key = `${opt.item_key}:${opt.item_revision}`;
        const list = optsByItemRev.get(key) ?? [];
        list.push({
          optionKey: opt.option_key,
          isCorrect: opt.is_correct,
          misconceptionCode: opt.misconception_code,
        });
        optsByItemRev.set(key, list);
      }

      for (const it of itemRows.rows) {
        const key = `${it.item_key}:${it.item_revision}`;
        itemsByRevision.set(key, {
          itemKey: it.item_key,
          itemRevision: it.item_revision,
          skillKey: it.skill_key,
          format: it.format,
          isContextualized: it.is_contextualized,
          allowedContexts: it.allowed_contexts,
          expectedDurationMsByAge: it.expected_duration_ms_by_age ?? {},
          empiricalMedianMs: it.empirical_median_ms,
          reviewStatus: it.review_status,
          quarantineReason: it.quarantine_reason,
          options: optsByItemRev.get(key) ?? [],
          answerSpec: it.answer_spec,
        });
      }
    }

    // Referência temporal determinística para idade (sem Date.now() / new Date() sem argumento)
    const allEffectiveAts = [
      ...assessmentEvents.map((e) => e.effectiveAt),
      ...rawAttempts.map((e) => e.effectiveAt),
      ...overrideEvents.map((e) => e.effectiveAt),
    ].sort();
    const maxEventIso = allEffectiveAts.at(-1) ?? referenceIso;
    const birthYear = Number(student.birth_date.slice(0, 4));
    const effectiveAgeRef = maxEventIso ?? `${birthYear + student.grade_level + 5}-01-01T00:00:00Z`;
    const studentAgeYears = computeDeterministicAgeYears(student.birth_date, effectiveAgeRef);

    const projection = projectStudentDomain({
      studentId,
      studentAgeYears,
      gradeLevel: student.grade_level,
      timezone: student.timezone,
      curriculumVersionId,
      skills,
      prerequisites,
      itemsByRevision,
      assessmentEvents,
      rawAttempts,
      overrideEvents,
      rulesVersion,
      ...(options.detourTriggers ? { detourTriggers: options.detourTriggers } : {}),
      ...(options.diagnosticWaivers ? { diagnosticWaivers: options.diagnosticWaivers } : {}),
    });

    // Diff entre estado anterior e novo + detecção de necessidade de replanejamento
    const diffs: SkillStateDiff[] = [];
    const replanReasons: string[] = [];
    let needsReplan = false;
    const extraEffects: PersistedEffectRecord[] = [];

    const allSkillKeys = new Set<string>([
      ...prevStates.keys(),
      ...projection.masteryStates.keys(),
    ]);

    for (const skillKey of [...allSkillKeys].sort()) {
      const previousState = prevStates.get(skillKey) ?? 'NONE';
      const nextSt = projection.masteryStates.get(skillKey);
      const nextState: MasteryState = nextSt?.state ?? 'NOT_STARTED';

      if (previousState !== nextState) {
        const wasDemotedFromConsolidated =
          previousState === 'CONSOLIDATED' && nextState !== 'CONSOLIDATED';
        diffs.push({
          skillKey,
          previousState,
          nextState,
          wasDemotedFromConsolidated,
        });

        if (nextState === 'AT_RISK') {
          needsReplan = true;
          replanReasons.push(
            hardPrereqKeys.has(skillKey)
              ? `HARD_PREREQ_AT_RISK:${skillKey}`
              : `SKILL_AT_RISK:${skillKey}`,
          );
        }

        if (wasDemotedFromConsolidated) {
          needsReplan = true;
          replanReasons.push(`CONSOLIDATED_DEMOTED:${skillKey}`);
          const revEffectiveAt = nextSt?.lastEffectiveAt ?? effectiveAgeRef;
          extraEffects.push({
            id: '',
            idempotencyKey: computeIdempotencyKey(
              'STATE_REVISED_AFTER_LATE_SYNC',
              studentId,
              skillKey,
              previousState,
              nextState,
              revEffectiveAt,
              rulesVersion,
            ),
            effectKind: 'STATE_REVISED_AFTER_LATE_SYNC',
            skillKey,
            effectiveAt: revEffectiveAt,
            payload: { previousState, nextState },
          });
        }
      }
    }

    for (const eff of projection.effects) {
      if (eff.kind === 'TRIGGER_ROOT_CAUSE_PROBE' || eff.kind === 'RED_ALERT_DETOUR_ESCALATED') {
        needsReplan = true;
        replanReasons.push(`${eff.kind}:${eff.skillKey}`);
      }
    }

    // Persistência das projeções (append-only não se aplica a projeções)
    await tx.query(`DELETE FROM evidence_annotations WHERE student_id = $1`, [studentId]);
    for (const ann of projection.annotations) {
      await tx.query(
        `INSERT INTO evidence_annotations (
           student_id, event_id, session_id, assessment_id, skill_key, effective_at,
           is_correct, misconception_code, is_guess_pattern, is_valid_evidence, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          ann.studentId,
          ann.eventId,
          ann.sessionId,
          ann.assessmentId,
          ann.skillKey,
          ann.effectiveAt,
          ann.isCorrect,
          ann.misconceptionCode,
          ann.isGuessPattern,
          ann.isValidEvidence,
          ann.rulesVersion,
        ],
      );
    }

    await tx.query(`DELETE FROM assessment_results WHERE student_id = $1`, [studentId]);
    for (const res of projection.assessmentResults) {
      await tx.query(
        `INSERT INTO assessment_results (
           student_id, assessment_id, skill_key, context_type, effective_at,
           valid_items, valid_correct, valid_formats, valid_contextualized,
           outcome, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          res.studentId,
          res.assessmentId,
          res.skillKey,
          res.contextType,
          res.effectiveAt,
          res.validItems,
          res.validCorrect,
          res.validFormats,
          res.validContextualized,
          res.outcome,
          res.rulesVersion,
        ],
      );
    }

    await tx.query(`DELETE FROM skill_mastery_states WHERE student_id = $1`, [studentId]);
    for (const st of projection.masteryStates.values()) {
      await tx.query(
        `INSERT INTO skill_mastery_states (
           student_id, skill_key, curriculum_version_id, state, provisional_origin,
           entered_provisional_at, consolidated_at, srs_step, srs_passed_count,
           hold_streak, last_counted_review_local_date, due_at, last_event_id,
           last_effective_at, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          st.studentId,
          st.skillKey,
          st.curriculumVersionId,
          st.state,
          st.provisionalOrigin,
          st.enteredProvisionalAt,
          st.consolidatedAt,
          st.srsStep,
          st.srsPassedCount,
          st.holdStreak,
          st.lastCountedReviewLocalDate,
          st.dueAt,
          st.lastEventId,
          st.lastEffectiveAt,
          st.rulesVersion,
        ],
      );
    }

    await tx.query(`DELETE FROM gating_states WHERE student_id = $1`, [studentId]);
    for (const gs of projection.gatingStates.values()) {
      await tx.query(
        `INSERT INTO gating_states (
           student_id, skill_key, is_unlocked, via_override, blocking_skill_keys, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          gs.studentId,
          gs.skillKey,
          gs.isUnlocked,
          gs.viaOverride,
          [...gs.blockingSkillKeys],
          gs.rulesVersion,
        ],
      );
    }

    for (const dr of projection.detourRuns.values()) {
      await tx.query(
        `INSERT INTO detour_runs (
           id, student_id, trigger_skill_key, trigger_assessment_id,
           root_cause_skill_key, status, attempt_number, opened_at, closed_at, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE SET
           root_cause_skill_key = EXCLUDED.root_cause_skill_key,
           status = EXCLUDED.status,
           attempt_number = EXCLUDED.attempt_number,
           closed_at = EXCLUDED.closed_at,
           rules_version = EXCLUDED.rules_version`,
        [
          dr.id,
          dr.studentId,
          dr.triggerSkillKey,
          dr.triggerAssessmentId,
          dr.rootCauseSkillKey,
          dr.status,
          dr.attemptNumber,
          dr.openedAt,
          dr.closedAt,
          dr.rulesVersion,
        ],
      );
    }

    for (const tr of projection.transitions) {
      await tx.query(
        `INSERT INTO mastery_transitions (
           student_id, skill_key, from_state, to_state, cause_assessment_id,
           cause_event_id, effective_at, rules_version, idempotency_key
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          tr.studentId,
          tr.skillKey,
          tr.fromState,
          tr.toState,
          tr.causeAssessmentId,
          tr.causeEventId,
          tr.effectiveAt,
          tr.rulesVersion,
          tr.idempotencyKey,
        ],
      );
    }

    const allEffectsToPersist: Array<{
      idempotencyKey: string;
      effectKind: PersistedEffectRecord['effectKind'];
      skillKey: string;
      effectiveAt: string;
      payload: Record<string, unknown>;
    }> = [
      ...projection.effects.map((eff) => ({
        idempotencyKey: eff.idempotencyKey,
        effectKind: eff.kind,
        skillKey: eff.skillKey,
        effectiveAt: eff.effectiveAt,
        payload: eff,
      })),
      ...extraEffects.map((eff) => ({
        idempotencyKey: eff.idempotencyKey,
        effectKind: eff.effectKind,
        skillKey: eff.skillKey,
        effectiveAt: eff.effectiveAt,
        payload: eff.payload,
      })),
    ];

    const newlyEmittedEffects: PersistedEffectRecord[] = [];
    for (const eff of allEffectsToPersist) {
      const ins = await tx.query<{
        id: string;
        idempotency_key: string;
        effect_kind: PersistedEffectRecord['effectKind'];
        skill_key: string;
        effective_at: Date | string;
        payload: Record<string, unknown>;
      }>(
        `INSERT INTO domain_effects (
           idempotency_key, student_id, family_id, effect_kind, skill_key,
           payload, effective_at, rules_version
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id, idempotency_key, effect_kind, skill_key, effective_at, payload`,
        [
          eff.idempotencyKey,
          studentId,
          student.family_id,
          eff.effectKind,
          eff.skillKey,
          JSON.stringify(eff.payload),
          eff.effectiveAt,
          rulesVersion,
        ],
      );
      const inserted = ins.rows[0];
      if (inserted) {
        newlyEmittedEffects.push({
          id: inserted.id,
          idempotencyKey: inserted.idempotency_key,
          effectKind: inserted.effect_kind,
          skillKey: inserted.skill_key,
          effectiveAt: toIsoString(inserted.effective_at),
          payload: inserted.payload,
        });
      }
    }

    return {
      studentId,
      familyId: student.family_id,
      curriculumVersionId,
      diffs,
      newlyEmittedEffects,
      needsReplan,
      replanReasons: [...new Set(replanReasons)],
      projection,
    };
  });
}

/**
 * End-to-end orchestrator: ingests a device sync batch atomically and then
 * reprojects each affected student deterministically in sorted order.
 */
export async function ingestAndProjectBatch(
  db: SqlExecutor,
  input: IngestAndProjectInput,
): Promise<IngestAndProjectResult> {
  const ingestRes = await db.query<{
    batch_id: string;
    event_id: string | null;
    status: IngestBatchRow['status'];
    rejection_reason: string | null;
    effective_at: Date | string | null;
  }>(
    `SELECT batch_id, event_id, status, rejection_reason, effective_at
     FROM ingest_sync_batch($1, $2, $3, $4, $5, $6::jsonb, COALESCE($7::timestamptz, now()), $8, $9)`,
    [
      input.familyId,
      input.deviceId,
      input.deviceClockAtSend,
      input.clientRulesVersion,
      input.appVersion,
      JSON.stringify(input.events),
      input.receivedAtServer ?? null,
      input.futureToleranceSec ?? 300,
      input.maxOfflineDays ?? 14,
    ],
  );

  const studentByEventId = new Map<string, string | null>();
  for (const ev of input.events) {
    studentByEventId.set(ev.event_id, ev.student_id ?? null);
  }

  const ingestRows: IngestBatchRow[] = ingestRes.rows.map((r) => ({
    batchId: r.batch_id,
    eventId: r.event_id,
    studentId: r.event_id ? (studentByEventId.get(r.event_id) ?? null) : null,
    status: r.status,
    rejectionReason: r.rejection_reason,
    effectiveAt: r.effective_at ? toIsoString(r.effective_at) : null,
  }));

  const affectedStudentIds = [
    ...new Set(
      ingestRows
        .filter((r) => r.status === 'ACCEPTED' && r.studentId !== null)
        .map((r) => r.studentId as string),
    ),
  ].sort();

  const projections: ReprojectStudentResult[] = [];
  for (const studentId of affectedStudentIds) {
    const proj = await reprojectStudent(db, studentId, input.reprojectOptions);
    projections.push(proj);
  }

  return {
    batchId: ingestRows[0]?.batchId ?? null,
    ingestRows,
    projections,
  };
}
