import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { computePayloadHashHex } from '../../domain-engine/src/hash.ts';
import {
  ingestAndProjectBatch,
  reprojectStudent,
  type IngestSyncEventEnvelope,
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

const IDS = {
  accountId: '10000000-0000-4000-8000-000000000001',
  familyId: '20000000-0000-4000-8000-000000000001',
  guardianId: '30000000-0000-4000-8000-000000000001',
  studentId: '40000000-0000-4000-8000-000000000001',
  cvId: '50000000-0000-4000-8000-000000000001',
  skillAddId: '60000000-0000-4000-8000-000000000001',
  skillMulId: '60000000-0000-4000-8000-000000000002',
};

async function seedCurriculumAndStudent(db: PGlite): Promise<void> {
  await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|proj-1')`, [
    IDS.accountId,
  ]);
  await db.query(`INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD')`, [
    IDS.familyId,
  ]);
  await db.query(
    `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
     VALUES ($1, $2, $3, 'PRIMARY', 240)`,
    [IDS.guardianId, IDS.accountId, IDS.familyId],
  );
  await db.query(
    `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
     VALUES ($1, $2, 'Mateus', '2018-05-10', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://mateus')`,
    [IDS.studentId, IDS.familyId],
  );
  await db.query(
    `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2)`,
    [IDS.guardianId, IDS.studentId],
  );
  await db.query(
    `INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`,
    [IDS.cvId],
  );
  await db.query(
    `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level, is_milestone, centrality_score)
     VALUES
       ($1, $3, 'MAT.ADD', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 4),
       ($2, $3, 'MAT.MUL', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 2)`,
    [IDS.skillAddId, IDS.skillMulId, IDS.cvId],
  );
  await db.query(
    `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
     VALUES ($1, $2, $3, 'HARD')`,
    [IDS.cvId, IDS.skillAddId, IDS.skillMulId],
  );
  await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [IDS.cvId]);
  await db.query(
    `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
     VALUES ($1, $2, '2026-09-01T00:00:00Z')`,
    [IDS.studentId, IDS.cvId],
  );

  const hash = Buffer.from('c'.repeat(64), 'hex');
  const itemSpecs: Array<[string, string, boolean]> = [
    ['IT_1', 'MCQ', true],
    ['IT_2', 'FILL', false],
    ['IT_3', 'WORD', true],
    ['IT_4', 'MCQ', false],
    ['IT_5', 'FILL', true],
    ['IT_6', 'MCQ', true],
    ['IT_7', 'WORD', true],
    ['IT_8', 'FILL', false],
  ];
  for (const [itemKey, format, isCtx] of itemSpecs) {
    await db.query(
      `INSERT INTO items (
         item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts,
         format, is_contextualized, content, content_hash, expected_duration_ms_by_age, review_status
       ) VALUES ($1, 1, 'MAT.ADD', $2, ARRAY['PRACTICE','CHECKPOINT','REVIEW','RECOVERY','DETOUR']::assessment_context_enum[], $3, $4, '{"q":"x"}', $5, '{"8": 20000}', 'DRAFT')`,
      [itemKey, IDS.cvId, format, isCtx, hash],
    );
    await db.query(
      `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
       VALUES ($1, 1, 'A', true, NULL, 'Ok'), ($1, 1, 'B', false, 'ERR_BASE', 'Não')`,
      [itemKey],
    );
    await db.query(
      `UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = $1 AND item_revision = 1`,
      [itemKey],
    );
  }
}

let seq = 1;
function makeEnvelope(
  eventTable: IngestSyncEventEnvelope['event_table'],
  occurredAt: string,
  payload: Record<string, unknown>,
  eventIdSuffix?: string,
): IngestSyncEventEnvelope {
  const s = seq++;
  const hexNum = (eventIdSuffix ?? String(s)).padStart(12, '0');
  const envelope = {
    event_id: `70000000-0000-4000-8000-${hexNum}`,
    event_table: eventTable,
    student_id: IDS.studentId,
    device_id: 'dev-proj-1',
    device_seq: s,
    occurred_at_device: occurredAt,
    payload,
  };
  return {
    ...envelope,
    payload_hash: computePayloadHashHex(envelope),
  };
}

function buildAssessmentEvents(
  assessmentId: string,
  sessionId: string,
  contextType: string,
  occurredAt: string,
  itemKeys: string[],
  allCorrect = true,
): IngestSyncEventEnvelope[] {
  const events: IngestSyncEventEnvelope[] = [
    makeEnvelope('assessment_events', occurredAt, {
      assessment_id: assessmentId,
      event_type: 'OPENED',
      context_type: contextType,
      unit_key: contextType === 'CHECKPOINT' ? 'U1' : null,
      skill_keys: ['MAT.ADD'],
      session_id: sessionId,
      curriculum_version_id: IDS.cvId,
    }),
  ];

  for (const itemKey of itemKeys) {
    events.push(
      makeEnvelope('attempt_events', occurredAt, {
        assessment_id: assessmentId,
        session_id: sessionId,
        skill_key: 'MAT.ADD',
        skill_id: IDS.skillAddId,
        curriculum_version_id: IDS.cvId,
        item_key: itemKey,
        item_revision: 1,
        chosen_option_key: allCorrect ? 'A' : 'B',
        client_is_correct: allCorrect,
        response_time_ms: 12000,
        hint_used: false,
        with_help: false,
        is_offline: true,
      }),
    );
  }

  events.push(
    makeEnvelope('assessment_events', occurredAt, {
      assessment_id: assessmentId,
      event_type: 'CLOSED',
      context_type: contextType,
      unit_key: contextType === 'CHECKPOINT' ? 'U1' : null,
      skill_keys: ['MAT.ADD'],
      session_id: sessionId,
      curriculum_version_id: IDS.cvId,
    }),
  );

  return events;
}

describe('packages/projector (loop ingest -> domain-engine -> PostgreSQL)', () => {
  it('fecha o ciclo completo até CONSOLIDATED, desbloqueia dependente HARD e é idempotente ao reprocessar', async () => {
    const db = await createDb();
    try {
      await seedCurriculumAndStudent(db);

      const t0 = '2026-10-01T14:00:00Z';
      const t2d = '2026-10-03T14:00:00Z';
      const t9d = '2026-10-10T14:00:00Z';
      const t30d = '2026-10-31T14:00:00Z';

      await ingestAndProjectBatch(db, {
        familyId: IDS.familyId,
        deviceId: 'dev-proj-1',
        deviceClockAtSend: t0,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t0,
        events: buildAssessmentEvents(
          '80000000-0000-4000-8000-000000000001',
          '90000000-0000-4000-8000-000000000001',
          'CHECKPOINT',
          t0,
          ['IT_1', 'IT_2', 'IT_3', 'IT_4', 'IT_5'],
        ),
      });

      await ingestAndProjectBatch(db, {
        familyId: IDS.familyId,
        deviceId: 'dev-proj-1',
        deviceClockAtSend: t2d,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t2d,
        events: buildAssessmentEvents(
          '80000000-0000-4000-8000-000000000002',
          '90000000-0000-4000-8000-000000000002',
          'REVIEW',
          t2d,
          ['IT_6', 'IT_7', 'IT_8'],
        ),
      });

      await ingestAndProjectBatch(db, {
        familyId: IDS.familyId,
        deviceId: 'dev-proj-1',
        deviceClockAtSend: t9d,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t9d,
        events: buildAssessmentEvents(
          '80000000-0000-4000-8000-000000000003',
          '90000000-0000-4000-8000-000000000003',
          'REVIEW',
          t9d,
          ['IT_6', 'IT_7', 'IT_8'],
        ),
      });

      const finalRes = await ingestAndProjectBatch(db, {
        familyId: IDS.familyId,
        deviceId: 'dev-proj-1',
        deviceClockAtSend: t30d,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: t30d,
        events: buildAssessmentEvents(
          '80000000-0000-4000-8000-000000000004',
          '90000000-0000-4000-8000-000000000004',
          'REVIEW',
          t30d,
          ['IT_6', 'IT_7', 'IT_8'],
        ),
      });

      assert.equal(finalRes.projections.length, 1);
      assert.equal(
        finalRes.projections[0]!.projection.masteryStates.get('MAT.ADD')?.state,
        'CONSOLIDATED',
      );

      // Verifica persistência real no Postgres (mastery, score gerado, gating, transitions)
      const smsRow = await db.query<{ state: string; srs_passed_count: number }>(
        `SELECT state, srs_passed_count FROM skill_mastery_states WHERE student_id = $1 AND skill_key = 'MAT.ADD'`,
        [IDS.studentId],
      );
      assert.equal(smsRow.rows[0]?.state, 'CONSOLIDATED');
      assert.equal(smsRow.rows[0]?.srs_passed_count, 3);

      const gateRow = await db.query<{ is_unlocked: boolean }>(
        `SELECT is_unlocked FROM gating_states WHERE student_id = $1 AND skill_key = 'MAT.MUL'`,
        [IDS.studentId],
      );
      assert.equal(gateRow.rows[0]?.is_unlocked, true);

      const resRow = await db.query<{ score: string }>(
        `SELECT score::text FROM assessment_results WHERE student_id = $1 AND assessment_id = '80000000-0000-4000-8000-000000000001'`,
        [IDS.studentId],
      );
      assert.equal(Number(resRow.rows[0]?.score), 1);

      // Reprocessamento idempotente: zero diffs e zero duplicatas
      const countBefore = await db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM mastery_transitions WHERE student_id = $1`,
        [IDS.studentId],
      );
      const rerun = await reprojectStudent(db, IDS.studentId);
      const countAfter = await db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM mastery_transitions WHERE student_id = $1`,
        [IDS.studentId],
      );
      assert.equal(rerun.diffs.length, 0);
      assert.equal(rerun.newlyEmittedEffects.length, 0);
      assert.equal(countBefore.rows[0]?.cnt, countAfter.rows[0]?.cnt);
    } finally {
      await db.close();
    }
  });

  it('recalcula após revisão reprovada tardia, emite STATE_REVISED_AFTER_LATE_SYNC, sinaliza needsReplan e funciona com erase_student', async () => {
    const db = await createDb();
    try {
      await seedCurriculumAndStudent(db);

      const t0 = '2026-10-01T14:00:00Z';
      const t2d = '2026-10-03T14:00:00Z';
      const t9d = '2026-10-10T14:00:00Z';
      const t30d = '2026-10-31T14:00:00Z';
      const tLateFail = '2026-11-10T14:00:00Z';

      // Leva MAT.ADD para CONSOLIDATED
      for (const [aid, sid, t, ctx, items] of [
        ['80000000-0000-4000-8000-000000000101', '90000000-0000-4000-8000-000000000101', t0, 'CHECKPOINT', ['IT_1', 'IT_2', 'IT_3', 'IT_4', 'IT_5']],
        ['80000000-0000-4000-8000-000000000102', '90000000-0000-4000-8000-000000000102', t2d, 'REVIEW', ['IT_6', 'IT_7', 'IT_8']],
        ['80000000-0000-4000-8000-000000000103', '90000000-0000-4000-8000-000000000103', t9d, 'REVIEW', ['IT_6', 'IT_7', 'IT_8']],
        ['80000000-0000-4000-8000-000000000104', '90000000-0000-4000-8000-000000000104', t30d, 'REVIEW', ['IT_6', 'IT_7', 'IT_8']],
      ] as const) {
        await ingestAndProjectBatch(db, {
          familyId: IDS.familyId,
          deviceId: 'dev-proj-1',
          deviceClockAtSend: t,
          clientRulesVersion: '1.1.0',
          appVersion: '1.0.0',
          receivedAtServer: t,
          events: buildAssessmentEvents(aid, sid, ctx, t, [...items], true),
        });
      }

      // Simula nova revisão reprovada que derruba CONSOLIDATED -> AT_RISK
      // (due_at após t30d é t30d + 45d = 2026-12-15; então tLateFail em 2026-12-16 conta!)
      const tDueFail = '2026-12-16T14:00:00Z';
      void tLateFail;
      const resFail = await ingestAndProjectBatch(db, {
        familyId: IDS.familyId,
        deviceId: 'dev-proj-1',
        deviceClockAtSend: tDueFail,
        clientRulesVersion: '1.1.0',
        appVersion: '1.0.0',
        receivedAtServer: tDueFail,
        events: buildAssessmentEvents(
          '80000000-0000-4000-8000-000000000105',
          '90000000-0000-4000-8000-000000000105',
          'REVIEW',
          tDueFail,
          ['IT_6', 'IT_7', 'IT_8'],
          false,
        ),
      });

      const proj = resFail.projections[0]!;
      assert.equal(proj.needsReplan, true);
      assert.ok(proj.replanReasons.includes('HARD_PREREQ_AT_RISK:MAT.ADD'));
      assert.ok(
        proj.newlyEmittedEffects.some((e) => e.effectKind === 'STATE_REVISED_AFTER_LATE_SYNC'),
      );

      // Re-projetar novamente não reemite o mesmo efeito (idempotency_key único)
      const projRepeat = await reprojectStudent(db, IDS.studentId);
      assert.equal(projRepeat.newlyEmittedEffects.length, 0);

      // erase_student apaga student + domain_effects via ON DELETE CASCADE sem erro
      await db.query(`SELECT erase_student($1, $2)`, [IDS.studentId, IDS.accountId]);
      const effLeft = await db.query(
        `SELECT 1 FROM domain_effects WHERE student_id = $1`,
        [IDS.studentId],
      );
      assert.equal(effLeft.rows.length, 0);
    } finally {
      await db.close();
    }
  });
});
