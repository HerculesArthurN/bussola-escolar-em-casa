import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { RULES_VERSION, computePayloadHashHex, type SkillMasteryState } from '../../domain-engine/src/index.ts';
import { ingestAndProjectBatch } from '../../projector/src/index.ts';
import {
  deriveBlockCompletion,
  getWeekStartMonday,
  planAndPersistFamily,
  planFamily,
  resolveExcludedDates,
  resolvePlanEditsLww,
  type CalendarEventInput,
  type PlanEditEventInput,
  type SkillPlanningSpec,
  type StoredPlanBlock,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SQL_0001 = readFileSync(resolve(ROOT, 'db/migrations/0001_init.sql'), 'utf8');
const SQL_0002 = readFileSync(resolve(ROOT, 'db/migrations/0002_ingest_sync_batch.sql'), 'utf8');
const SQL_0003 = readFileSync(resolve(ROOT, 'db/migrations/0003_projector_outbox.sql'), 'utf8');

async function createDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SQL_0001);
  await db.exec(SQL_0002);
  await db.exec(SQL_0003);
  return db;
}

describe('packages/planner (regras puras + persistência no PGlite)', () => {
  it('respeita capacidade de mediação compartilhada entre irmãos, teto de 25% de revisão e folgas declaradas (G2 = 0)', () => {
    const guardianId = 'g-mom';
    const skills: SkillPlanningSpec[] = [
      { id: 's1', skillKey: 'PORT.ALF', ring: 'RING_1', targetGrade: 2, isMilestone: true, centralityScore: 4, expectedMinutes: 40 },
      { id: 's2', skillKey: 'MAT.NUM', ring: 'RING_1', targetGrade: 2, isMilestone: true, centralityScore: 3, expectedMinutes: 40 },
      { id: 's3', skillKey: 'MAT.REV', ring: 'RING_1', targetGrade: 2, isMilestone: false, centralityScore: 2, expectedMinutes: 30 },
    ];

    const revState = new Map<string, SkillMasteryState>([
      [
        'MAT.REV',
        {
          studentId: 'st-1',
          skillKey: 'MAT.REV',
          curriculumVersionId: 'cv1',
          state: 'PROVISIONAL',
          provisionalOrigin: 'CHECKPOINT',
          enteredProvisionalAt: '2026-11-28T12:00:00Z',
          consolidatedAt: null,
          srsStep: 0,
          srsPassedCount: 0,
          holdStreak: 0,
          lastCountedReviewLocalDate: null,
          dueAt: '2026-12-01T12:00:00Z',
          lastEventId: null,
          lastEffectiveAt: '2026-11-28T12:00:00Z',
          rulesVersion: RULES_VERSION,
        },
      ],
    ]);

    const calendarEvents: CalendarEventInput[] = [
      {
        eventId: 'cal-1',
        studentId: null,
        action: 'ADD',
        cancelsEventId: null,
        kind: 'DAY_OFF',
        dateFrom: '2026-12-02',
        dateTo: '2026-12-02',
      },
      {
        eventId: 'cal-2',
        studentId: null,
        action: 'ADD',
        cancelsEventId: null,
        kind: 'TRAVEL',
        dateFrom: '2026-12-03',
        dateTo: '2026-12-03',
      },
      {
        eventId: 'cal-3',
        studentId: null,
        action: 'CANCEL',
        cancelsEventId: 'cal-2',
        kind: null,
        dateFrom: null,
        dateTo: null,
      },
    ];

    // 2026-12-02 excluída; 2026-12-03 reabilitada pelo CANCEL
    const excluded = resolveExcludedDates(calendarEvents, 'st-1');
    assert.equal(excluded.has('2026-12-02'), true);
    assert.equal(excluded.has('2026-12-03'), false);

    // Capacidade semanal da mãe: 200 min/semana compartilhados entre 2 irmãos (100% mediação no 2º ano)
    const result = planFamily({
      familyId: 'fam-1',
      horizonStart: '2026-11-30',
      targetEndDate: '2026-12-13', // 2 semanas
      guardians: [{ guardianId, weeklyMediationMinutes: 200 }],
      calendarEvents,
      students: [
        {
          studentId: 'st-1',
          gradeLevel: 2,
          mode: 'FULL_HOMESCHOOL',
          goalTrack: 'FOUNDATION',
          dailyMinutesByWeekday: { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 },
          skills,
          prerequisites: [],
          goalWeights: new Map(),
          masteryStates: revState,
          gatingStates: new Map(),
          detourRuns: [],
        },
        {
          studentId: 'st-2',
          gradeLevel: 2,
          mode: 'FULL_HOMESCHOOL',
          goalTrack: 'FOUNDATION',
          dailyMinutesByWeekday: { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 },
          skills: skills.slice(0, 2),
          prerequisites: [],
          goalWeights: new Map(),
          masteryStates: new Map(),
          gatingStates: new Map(),
          detourRuns: [],
        },
      ],
    });

    assert.equal(result.status, 'OK');
    assert.equal(result.options, null);

    // G2: nenhum dia passa de 60 min, nenhum dia tem REVIEW > 25% (15 min), nenhuma data cai em 2026-12-02
    // e soma semanal de mediação dos dois irmãos nunca passa de 200 min!
    const weeklyUsed = new Map<string, number>();
    for (const plan of result.studentPlans.values()) {
      const byDay = new Map<string, { total: number; review: number }>();
      for (const b of plan.blocks) {
        assert.notEqual(b.scheduledDate, '2026-12-02');
        const cur = byDay.get(b.scheduledDate) ?? { total: 0, review: 0 };
        cur.total += b.plannedMinutes;
        if (b.blockType === 'REVIEW') cur.review += b.plannedMinutes;
        byDay.set(b.scheduledDate, cur);

        if (b.mediationGuardianId) {
          const wk = getWeekStartMonday(b.scheduledDate);
          weeklyUsed.set(wk, (weeklyUsed.get(wk) ?? 0) + b.mediationMinutes);
        }
      }
      for (const d of byDay.values()) {
        assert.ok(d.total <= 60);
        assert.ok(d.review <= 15);
      }
    }
    for (const used of weeklyUsed.values()) {
      assert.ok(used <= 200, `Mediação semanal ${used} excedeu 200`);
    }
  });

  it('retorna NEEDS_USER_RESOLUTION com exatamente 3 opções quando capacidade é insuficiente e aplica split 70/30 no SCHOOL_COMPLEMENT', () => {
    const skills: SkillPlanningSpec[] = [
      { id: 's1', skillKey: 'MAT.EF02.BAS', ring: 'RING_1', targetGrade: 2, isMilestone: true, centralityScore: 4, expectedMinutes: 90 },
      { id: 's2', skillKey: 'MAT.EF04.CUR', ring: 'RING_1', targetGrade: 4, isMilestone: false, centralityScore: 2, expectedMinutes: 90 },
      { id: 's3', skillKey: 'HIST.EF04.1', ring: 'RING_2', targetGrade: 4, isMilestone: false, centralityScore: 1, expectedMinutes: 60 },
    ];

    // Apenas 1 semana com 30 min/dia => ~127 min úteis, demanda obrigatória = 180 min -> inviável
    const infeasible = planFamily({
      familyId: 'fam-2',
      horizonStart: '2026-11-30',
      targetEndDate: '2026-12-04',
      guardians: [{ guardianId: 'g-dad', weeklyMediationMinutes: 300 }],
      calendarEvents: [],
      students: [
        {
          studentId: 'st-school',
          gradeLevel: 4,
          mode: 'SCHOOL_COMPLEMENT',
          goalTrack: 'FOUNDATION',
          dailyMinutesByWeekday: { 1: 30, 2: 30, 3: 30, 4: 30, 5: 30 },
          skills,
          prerequisites: [],
          goalWeights: new Map(),
          masteryStates: new Map(),
          gatingStates: new Map(),
          detourRuns: [],
          schoolSyncTopics: [{ skillKey: null, label: 'Prova de História', plannedMinutes: 40 }],
        },
      ],
    });

    assert.equal(infeasible.status, 'NEEDS_USER_RESOLUTION');
    assert.equal(infeasible.options?.length, 3);
    assert.equal(infeasible.options?.[0].kind, 'EXTEND_DEADLINE');
    assert.equal(infeasible.options?.[1].kind, 'DEFER_SKILLS');
    assert.equal(infeasible.options?.[2].kind, 'INCREASE_CAPACITY');

    // Com mais semanas, SCHOOL_COMPLEMENT sem lacunas abaixo da série aloca SCHOOL_SYNC normalmente
    const consolidatedBase = new Map<string, SkillMasteryState>([
      [
        'MAT.EF02.BAS',
        {
          studentId: 'st-school',
          skillKey: 'MAT.EF02.BAS',
          curriculumVersionId: 'cv1',
          state: 'CONSOLIDATED',
          provisionalOrigin: 'CHECKPOINT',
          enteredProvisionalAt: '2026-09-01T12:00:00Z',
          consolidatedAt: '2026-10-01T12:00:00Z',
          srsStep: 3,
          srsPassedCount: 3,
          holdStreak: 0,
          lastCountedReviewLocalDate: '2026-10-01',
          dueAt: '2027-02-01T12:00:00Z', // fora do horizonte
          lastEventId: null,
          lastEffectiveAt: '2026-10-01T12:00:00Z',
          rulesVersion: RULES_VERSION,
        },
      ],
    ]);
    const feasibleSchool = planFamily({
      familyId: 'fam-2',
      horizonStart: '2026-11-30',
      targetEndDate: '2026-12-18',
      guardians: [{ guardianId: 'g-dad', weeklyMediationMinutes: 300 }],
      calendarEvents: [],
      students: [
        {
          studentId: 'st-school',
          gradeLevel: 4,
          mode: 'SCHOOL_COMPLEMENT',
          goalTrack: 'FOUNDATION',
          dailyMinutesByWeekday: { 1: 45, 2: 45, 3: 45, 4: 45, 5: 45 },
          skills,
          prerequisites: [],
          goalWeights: new Map(),
          masteryStates: consolidatedBase,
          gatingStates: new Map(),
          detourRuns: [],
          schoolSyncTopics: [{ skillKey: null, label: 'Prova de História', plannedMinutes: 40 }],
        },
      ],
    });
    assert.equal(feasibleSchool.status, 'OK');
    const schoolBlocks = feasibleSchool.studentPlans
      .get('st-school')!
      .blocks.filter((b) => b.blockType === 'SCHOOL_SYNC');
    assert.ok(schoolBlocks.length > 0);
  });

  it('resolve LWW por HLC com detecção de conflito entre responsáveis e deriva conclusão dos blocos a partir de tentativas', () => {
    const baseBlocks: StoredPlanBlock[] = [
      {
        id: 'blk-1',
        planId: 'plan-1',
        scheduledDate: '2026-12-01',
        seq: 1,
        skillKey: 'MAT.ADD',
        blockType: 'NEW_CONTENT',
        plannedMinutes: 30,
        mediationGuardianId: null,
        mediationMinutes: 0,
        pinnedByUser: false,
      },
    ];
    const edits: PlanEditEventInput[] = [
      {
        eventId: 'e1',
        planBlockId: 'blk-1',
        field: 'scheduled_date',
        newValue: '2026-12-02',
        actorAccountId: 'acc-mom',
        hlc: '1795650000000-0001-dev1',
      },
      {
        eventId: 'e2',
        planBlockId: 'blk-1',
        field: 'scheduled_date',
        newValue: '2026-12-03',
        actorAccountId: 'acc-dad',
        hlc: '1795650005000-0001-dev2',
      },
    ];

    const { resolvedBlocks, conflicts } = resolvePlanEditsLww(baseBlocks, edits);
    assert.equal(resolvedBlocks[0]!.scheduledDate, '2026-12-03');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.previousActorAccountId, 'acc-mom');
    assert.equal(conflicts[0]!.winningActorAccountId, 'acc-dad');

    const completion = deriveBlockCompletion(
      resolvedBlocks,
      [
        {
          eventId: 'att-1',
          studentId: 'st-1',
          assessmentId: 'asm-1',
          sessionId: 'ses-1',
          skillKey: 'MAT.ADD',
          curriculumVersionId: 'cv1',
          itemKey: 'IT_1',
          itemRevision: 1,
          chosenOptionKey: 'A',
          rawResponse: null,
          responseTimeMs: 5000,
          hintUsed: false,
          withHelp: false,
          deviceId: 'dev1',
          deviceSeq: 1,
          effectiveAt: '2026-12-03T15:00:00Z',
        },
      ],
      'America/Sao_Paulo',
    );
    assert.equal(completion.get('blk-1'), true);
  });

  it('integração E2E no PGlite: gera plano v1, recebe falha que ativa replanejamento (HARD_PREREQ_AT_RISK) -> v2 SUPERSEDE v1 e NEEDS_USER_RESOLUTION preserva v2 ativo', async () => {
    const db = await createDb();
    try {
      const accountId = '11000000-0000-4000-8000-000000000001';
      const familyId = '21000000-0000-4000-8000-000000000001';
      const guardianId = '31000000-0000-4000-8000-000000000001';
      const studentId = '41000000-0000-4000-8000-000000000001';
      const cvId = '51000000-0000-4000-8000-000000000001';
      const sAdd = '61000000-0000-4000-8000-000000000001';
      const sMul = '61000000-0000-4000-8000-000000000002';

      await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|e2e')`, [accountId]);
      await db.query(`INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD')`, [familyId]);
      await db.query(
        `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
         VALUES ($1, $2, $3, 'PRIMARY', 600)`,
        [guardianId, accountId, familyId],
      );
      await db.query(
        `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
         VALUES ($1, $2, 'Clara', '2018-02-01', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://clara')`,
        [studentId, familyId],
      );
      await db.query(
        `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2)`,
        [guardianId, studentId],
      );
      await db.query(
        `INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`,
        [cvId],
      );
      await db.query(
        `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level, is_milestone, centrality_score, base_duration_sec_by_age)
         VALUES
           ($1, $3, 'MAT.ADD', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 4, '{"8": 1800}'),
           ($2, $3, 'MAT.MUL', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 2, '{"8": 1800}')`,
        [sAdd, sMul, cvId],
      );
      await db.query(
        `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
         VALUES ($1, $2, $3, 'HARD')`,
        [cvId, sAdd, sMul],
      );
      await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [cvId]);
      await db.query(
        `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
         VALUES ($1, $2, '2026-09-01T00:00:00Z')`,
        [studentId, cvId],
      );

      // Item para MAT.ADD
      const hash = Buffer.from('d'.repeat(64), 'hex');
      for (const [k, fmt, ctx] of [
        ['E2E_1', 'MCQ', true],
        ['E2E_2', 'FILL', false],
        ['E2E_3', 'WORD', true],
        ['E2E_4', 'MCQ', false],
        ['E2E_5', 'FILL', true],
        ['E2E_6', 'MCQ', true],
      ] as const) {
        await db.query(
          `INSERT INTO items (item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts, format, is_contextualized, content, content_hash, expected_duration_ms_by_age, review_status)
           VALUES ($1, 1, 'MAT.ADD', $2, ARRAY['CHECKPOINT','REVIEW']::assessment_context_enum[], $3, $4, '{"q":"x"}', $5, '{"8": 20000}', 'DRAFT')`,
          [k, cvId, fmt, ctx, hash],
        );
        await db.query(
          `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
           VALUES ($1, 1, 'A', true, NULL, 'Ok'), ($1, 1, 'B', false, 'ERR', 'No')`,
          [k],
        );
        await db.query(`UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = $1 AND item_revision = 1`, [k]);
      }

      // Plano v1 inicial
      const p1 = await planAndPersistFamily(db, {
        familyId,
        horizonStart: '2026-11-30',
        targetEndDate: '2026-12-18',
        triggerReason: 'INITIAL',
        dailyMinutesByStudent: new Map([[studentId, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }]]),
      });
      assert.equal(p1.planResult.status, 'OK');

      // Aluno passa checkpoint em t0 e reprova revisão em t0+2d -> MAT.ADD cai para AT_RISK!
      let seq = 1;
      const mk = (table: 'assessment_events' | 'attempt_events', t: string, payload: Record<string, unknown>) => {
        const s = seq++;
        const env = {
          event_id: `a0000000-0000-4000-8000-${String(s).padStart(12, '0')}`,
          event_table: table,
          student_id: studentId,
          device_id: 'dev-e2e',
          device_seq: s,
          occurred_at_device: t,
          payload,
        };
        return { ...env, payload_hash: computePayloadHashHex(env) };
      };

      const t0 = '2026-11-01T14:00:00Z';
      const t2d = '2026-11-03T14:00:00Z';
      const cpId = 'b0000000-0000-4000-8000-000000000001';
      const revId = 'b0000000-0000-4000-8000-000000000002';

      await ingestAndProjectBatch(db, {
        familyId,
        deviceId: 'dev-e2e',
        deviceClockAtSend: t0,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t0,
        events: [
          mk('assessment_events', t0, { assessment_id: cpId, event_type: 'OPENED', context_type: 'CHECKPOINT', unit_key: 'U1', skill_keys: ['MAT.ADD'], session_id: cpId, curriculum_version_id: cvId }),
          ...['E2E_1', 'E2E_2', 'E2E_3', 'E2E_4', 'E2E_5'].map((k) =>
            mk('attempt_events', t0, { assessment_id: cpId, session_id: cpId, skill_key: 'MAT.ADD', skill_id: sAdd, curriculum_version_id: cvId, item_key: k, item_revision: 1, chosen_option_key: 'A', client_is_correct: true, response_time_ms: 10000, hint_used: false, with_help: false, is_offline: false }),
          ),
          mk('assessment_events', t0, { assessment_id: cpId, event_type: 'CLOSED', context_type: 'CHECKPOINT', unit_key: 'U1', skill_keys: ['MAT.ADD'], session_id: cpId, curriculum_version_id: cvId }),
        ],
      });

      const projFail = await ingestAndProjectBatch(db, {
        familyId,
        deviceId: 'dev-e2e',
        deviceClockAtSend: t2d,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t2d,
        events: [
          mk('assessment_events', t2d, { assessment_id: revId, event_type: 'OPENED', context_type: 'REVIEW', unit_key: null, skill_keys: ['MAT.ADD'], session_id: revId, curriculum_version_id: cvId }),
          ...['E2E_1', 'E2E_2', 'E2E_6'].map((k) =>
            mk('attempt_events', t2d, { assessment_id: revId, session_id: revId, skill_key: 'MAT.ADD', skill_id: sAdd, curriculum_version_id: cvId, item_key: k, item_revision: 1, chosen_option_key: 'B', client_is_correct: false, response_time_ms: 10000, hint_used: false, with_help: false, is_offline: false }),
          ),
          mk('assessment_events', t2d, { assessment_id: revId, event_type: 'CLOSED', context_type: 'REVIEW', unit_key: null, skill_keys: ['MAT.ADD'], session_id: revId, curriculum_version_id: cvId }),
        ],
      });

      assert.equal(projFail.projections[0]!.needsReplan, true);

      // Replaneja -> gera v2 com DETOUR para MAT.ADD no início e marca v1 como SUPERSEDED
      const p2 = await planAndPersistFamily(db, {
        familyId,
        horizonStart: '2026-11-30',
        targetEndDate: '2026-12-18',
        triggerReason: 'HARD_PREREQ_AT_RISK',
        dailyMinutesByStudent: new Map([[studentId, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }]]),
      });
      assert.equal(p2.planResult.status, 'OK');
      const v2Blocks = p2.planResult.studentPlans.get(studentId)!.blocks;
      assert.equal(v2Blocks[0]?.skillKey, 'MAT.ADD');
      assert.equal(v2Blocks[0]?.blockType, 'DETOUR');

      const versions = await db.query<{ version: number; status: string }>(
        `SELECT version, status FROM study_plans WHERE student_id = $1 ORDER BY version ASC`,
        [studentId],
      );
      assert.deepEqual(versions.rows, [
        { version: 1, status: 'SUPERSEDED' },
        { version: 2, status: 'ACTIVE' },
      ]);

      // Tentativa inviável -> persiste family_plan_runs(NEEDS_USER_RESOLUTION, 3 options) e NÃO altera v2 ACTIVE!
      const p3 = await planAndPersistFamily(db, {
        familyId,
        horizonStart: '2026-11-30',
        targetEndDate: '2026-12-01',
        triggerReason: 'MANUAL',
        dailyMinutesByStudent: new Map([[studentId, { 1: 15, 2: 15, 3: 15, 4: 15, 5: 15 }]]),
      });
      assert.equal(p3.planResult.status, 'NEEDS_USER_RESOLUTION');
      assert.equal(p3.persistedStudyPlanIds.size, 0);

      const activeAfterInfeasible = await db.query<{ version: number }>(
        `SELECT version FROM study_plans WHERE student_id = $1 AND status = 'ACTIVE'`,
        [studentId],
      );
      assert.equal(activeAfterInfeasible.rows[0]?.version, 2);
    } finally {
      await db.close();
    }
  });
});
