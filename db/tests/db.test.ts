import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { computePayloadHashHex } from '../../packages/domain-engine/src/hash.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const SQL_0001 = readFileSync(resolve(ROOT, 'db/migrations/0001_init.sql'), 'utf8');
const SQL_0002 = readFileSync(resolve(ROOT, 'db/migrations/0002_ingest_sync_batch.sql'), 'utf8');

async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SQL_0001);
  await db.exec(SQL_0002);
  return db;
}

interface SeedIds {
  accountId: string;
  familyId: string;
  guardianId: string;
  studentId: string;
  curriculumVersionId: string;
  skill1Id: string;
  skill2Id: string;
}

async function seedBase(db: PGlite): Promise<SeedIds> {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const familyId = '22222222-2222-4222-8222-222222222222';
  const guardianId = '33333333-3333-4333-8333-333333333333';
  const studentId = '44444444-4444-4444-8444-444444444444';
  const curriculumVersionId = '55555555-5555-4555-8555-555555555555';
  const skill1Id = '66666666-6666-4666-8666-666666666601';
  const skill2Id = '66666666-6666-4666-8666-666666666602';

  await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|parent-1')`, [
    accountId,
  ]);
  await db.query(`INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD')`, [
    familyId,
  ]);
  await db.query(
    `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
     VALUES ($1, $2, $3, 'PRIMARY', 300)`,
    [guardianId, accountId, familyId],
  );
  await db.query(
    `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
     VALUES ($1, $2, 'Lucas', '2018-04-10', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://key-lucas')`,
    [studentId, familyId],
  );
  await db.query(
    `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2)`,
    [guardianId, studentId],
  );
  await db.query(
    `INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`,
    [curriculumVersionId],
  );
  await db.query(
    `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level, is_milestone)
     VALUES
       ($1, $3, 'MAT.EF03.ADD', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true),
       ($2, $3, 'MAT.EF03.MUL', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true)`,
    [skill1Id, skill2Id, curriculumVersionId],
  );

  const itemHash = Buffer.from('a'.repeat(64), 'hex');
  await db.query(
    `INSERT INTO items (item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts, format, is_contextualized, content, content_hash, review_status)
     VALUES ('ITEM_ADD_1', 1, 'MAT.EF03.ADD', $1, ARRAY['PRACTICE','CHECKPOINT','REVIEW']::assessment_context_enum[], 'MCQ', true, '{"q":"2+3"}', $2, 'DRAFT')`,
    [curriculumVersionId, itemHash],
  );
  await db.query(
    `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
     VALUES
       ('ITEM_ADD_1', 1, 'A', true, NULL, 'Correto!'),
       ('ITEM_ADD_1', 1, 'B', false, 'ERR_COUNT', 'Reveja a soma.')`,
    [],
  );
  await db.query(
    `UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = 'ITEM_ADD_1' AND item_revision = 1`,
  );
  return { accountId, familyId, guardianId, studentId, curriculumVersionId, skill1Id, skill2Id };
}

describe('PostgreSQL DDL & ingest_sync_batch', () => {
  it('aplica migrations e cria índices esperados (incluindo INCLUDE effective_at)', async () => {
    const db = await createMigratedDb();
    try {
      const idx = await db.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = 'public'
           AND indexname IN (
             'ux_guardians_one_primary',
             'ux_study_plans_one_active',
             'ingested_events_device_id_device_seq_effective_at_key',
             'ingested_events_device_id_device_seq_key'
           )`,
      );
      const defs = idx.rows.map((r) => `${r.indexname}: ${r.indexdef}`).join('\n');
      assert.match(defs, /ux_guardians_one_primary/);
      assert.match(defs, /ux_study_plans_one_active/);
      assert.match(defs, /INCLUDE \(effective_at\)/i);
    } finally {
      await db.close();
    }
  });

  it('bloqueia publicação com ciclo no grafo e protege imutabilidade de versão e item publicados', async () => {
    const db = await createMigratedDb();
    try {
      const ids = await seedBase(db);
      // Cria ciclo A -> B -> A
      await db.query(
        `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
         VALUES ($1, $2, $3, 'HARD'), ($1, $3, $2, 'HARD')`,
        [ids.curriculumVersionId, ids.skill1Id, ids.skill2Id],
      );

      await assert.rejects(
        () =>
          db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [
            ids.curriculumVersionId,
          ]),
        /contém ciclo/,
      );

      // Remove a aresta de retorno para formar um DAG válido e publica
      await db.query(
        `DELETE FROM skill_prerequisites WHERE curriculum_version_id = $1 AND source_skill_id = $2`,
        [ids.curriculumVersionId, ids.skill2Id],
      );
      await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [
        ids.curriculumVersionId,
      ]);

      // Alterar skill ou opção de item já publicado deve falhar
      await assert.rejects(
        () =>
          db.query(`UPDATE skills SET axis = 'Outro' WHERE id = $1`, [ids.skill1Id]),
        /não está em DRAFT/,
      );
      await assert.rejects(
        () =>
          db.query(
            `UPDATE items SET content = '{"q":"mudou"}' WHERE item_key = 'ITEM_ADD_1' AND item_revision = 1`,
          ),
        /Conteúdo de item publicado é imutável/,
      );
      await assert.rejects(
        () =>
          db.query(
            `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
             VALUES ('ITEM_ADD_1', 1, 'C', false, 'E2', 'Outra')`,
          ),
        /Alternativas do item .* publicado são imutáveis/,
      );
    } finally {
      await db.close();
    }
  });

  it('faz ingest ordenado, preenche lacuna mantendo monotonicidade, detecta DUPLICATE/HASH_CONFLICT/SEQ_REUSE e respeita append-only + erase_student', async () => {
    const db = await createMigratedDb();
    try {
      // Seed com item inicialmente DRAFT para inserir opções antes de publicar
      const accountId = '11111111-1111-4111-8111-111111111111';
      const familyId = '22222222-2222-4222-8222-222222222222';
      const otherFamilyId = '22222222-2222-4222-8222-999999999999';
      const guardianId = '33333333-3333-4333-8333-333333333333';
      const studentId = '44444444-4444-4444-8444-444444444444';
      const otherStudentId = '44444444-4444-4444-8444-999999999999';
      const cvId = '55555555-5555-4555-8555-555555555555';
      const skillId = '66666666-6666-4666-8666-666666666601';

      await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|p1')`, [accountId]);
      await db.query(`INSERT INTO families (id) VALUES ($1), ($2)`, [familyId, otherFamilyId]);
      await db.query(
        `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes) VALUES ($1, $2, $3, 'PRIMARY', 180)`,
        [guardianId, accountId, familyId],
      );
      await db.query(
        `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
         VALUES
           ($1, $2, 'Ana', '2018-01-01', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://ana'),
           ($3, $4, 'Beto', '2018-01-01', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://beto')`,
        [studentId, familyId, otherStudentId, otherFamilyId],
      );
      await db.query(`INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`, [cvId]);
      await db.query(
        `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level)
         VALUES ($1, $2, 'MAT.EF03.ADD', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY')`,
        [skillId, cvId],
      );
      await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [cvId]);

      const itemHash = Buffer.from('b'.repeat(64), 'hex');
      await db.query(
        `INSERT INTO items (item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts, format, is_contextualized, content, content_hash, review_status)
         VALUES ('ITEM_1', 1, 'MAT.EF03.ADD', $1, ARRAY['PRACTICE','CHECKPOINT']::assessment_context_enum[], 'MCQ', true, '{"q":"1+1"}', $2, 'DRAFT')`,
        [cvId, itemHash],
      );
      await db.query(
        `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
         VALUES ('ITEM_1', 1, 'A', true, NULL, 'Ok'), ('ITEM_1', 1, 'B', false, 'E1', 'Não')`,
      );
      await db.query(
        `UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = 'ITEM_1' AND item_revision = 1`,
      );

      const sessionId = '77777777-7777-4777-8777-777777777701';
      const assessmentId = '88888888-8888-4888-8888-888888888801';
      const makeAttemptEnvelope = (eventId: string, seq: number, occurredAt: string, option = 'A') => {
        const payload = {
          assessment_id: assessmentId,
          session_id: sessionId,
          skill_key: 'MAT.EF03.ADD',
          skill_id: skillId,
          curriculum_version_id: cvId,
          item_key: 'ITEM_1',
          item_revision: 1,
          chosen_option_key: option,
          client_is_correct: option === 'A',
          response_time_ms: 4200,
          hint_used: false,
          with_help: false,
          is_offline: true,
        };
        const envelope = {
          event_id: eventId,
          event_table: 'attempt_events',
          student_id: studentId,
          device_id: 'dev-tablet-1',
          device_seq: seq,
          occurred_at_device: occurredAt,
          payload,
        };
        return {
          ...envelope,
          payload_hash: computePayloadHashHex(envelope),
        };
      };

      // Lote 1: seq 12 e seq 10 fora de ordem (12 antes de 10); relógio do device sem skew (received = 10:10Z)
      const ev10 = makeAttemptEnvelope('99999999-9999-4999-8999-000000000010', 10, '2026-11-20T10:00:00Z');
      const ev12 = makeAttemptEnvelope('99999999-9999-4999-8999-000000000012', 12, '2026-11-20T10:05:00Z');

      const res1 = await db.query<{
        event_id: string;
        status: string;
        rejection_reason: string | null;
        effective_at: Date;
      }>(
        `SELECT event_id, status, rejection_reason, effective_at
         FROM ingest_sync_batch($1, 'dev-tablet-1', '2026-11-20T10:10:00Z', '1.1.0', '1.0.0', $2::jsonb, '2026-11-20T10:10:00Z')`,
        [familyId, JSON.stringify([ev12, ev10])],
      );

      assert.equal(res1.rows.length, 2);
      assert.equal(res1.rows[0]!.event_id, ev10.event_id);
      assert.equal(res1.rows[0]!.status, 'ACCEPTED');
      assert.equal(res1.rows[1]!.event_id, ev12.event_id);
      assert.equal(res1.rows[1]!.status, 'ACCEPTED');
      assert.ok(res1.rows[0]!.effective_at.getTime() < res1.rows[1]!.effective_at.getTime());

      // Lote 2: preenche lacuna seq=11 com relógio adiantado (10:08Z) -> deve ser clamped ao teto next_at (10:05Z)!
      const ev11 = makeAttemptEnvelope('99999999-9999-4999-8999-000000000011', 11, '2026-11-20T10:08:00Z');
      const res2 = await db.query<{ status: string; effective_at: Date }>(
        `SELECT status, effective_at
         FROM ingest_sync_batch($1, 'dev-tablet-1', '2026-11-20T10:12:00Z', '1.1.0', '1.0.0', $2::jsonb, '2026-11-20T10:12:00Z')`,
        [familyId, JSON.stringify([ev11])],
      );
      assert.equal(res2.rows[0]!.status, 'ACCEPTED');
      assert.equal(res2.rows[0]!.effective_at.toISOString(), '2026-11-20T10:05:00.000Z');

      // Lote 3: reenvio de ev10 mais de 14 dias depois (2026-12-20) -> DUPLICATE com effective_at original!
      // + HASH_CONFLICT em ev11
      // + SEQ_REUSE em seq=12 com novo event_id
      // + FOREIGN_STUDENT
      // + FUTURE_TIMESTAMP
      // + OUTSIDE_WINDOW
      // + INVALID_PAYLOAD (opção inexistente 'Z', sem vazar em ingested_events)
      const ev11Tampered = {
        ...ev11,
        payload_hash: 'f'.repeat(64),
      };
      const evSeqReuse = makeAttemptEnvelope('99999999-9999-4999-8999-000000000099', 12, '2026-12-20T10:00:00Z');
      const evForeign = {
        ...makeAttemptEnvelope('99999999-9999-4999-8999-000000000020', 20, '2026-12-20T10:00:00Z'),
        student_id: otherStudentId,
      };
      const evFuture = makeAttemptEnvelope('99999999-9999-4999-8999-000000000021', 21, '2026-12-20T12:00:00Z');
      const evOld = makeAttemptEnvelope('99999999-9999-4999-8999-000000000022', 22, '2026-11-01T10:00:00Z');
      const evBadOption = makeAttemptEnvelope('99999999-9999-4999-8999-000000000023', 23, '2026-12-20T10:00:00Z', 'Z');

      const res3 = await db.query<{
        event_id: string | null;
        status: string;
        rejection_reason: string | null;
        effective_at: Date | null;
      }>(
        `SELECT event_id, status, rejection_reason, effective_at
         FROM ingest_sync_batch($1, 'dev-tablet-1', '2026-12-20T10:10:00Z', '1.1.0', '1.0.0', $2::jsonb, '2026-12-20T10:10:00Z')`,
        [
          familyId,
          JSON.stringify([ev10, ev11Tampered, evSeqReuse, evForeign, evFuture, evOld, evBadOption]),
        ],
      );

      const byId = new Map(res3.rows.map((r) => [r.event_id, r]));
      assert.equal(byId.get(ev10.event_id)?.status, 'DUPLICATE');
      assert.equal(
        byId.get(ev10.event_id)?.effective_at?.toISOString(),
        '2026-11-20T10:00:00.000Z',
      );
      assert.equal(byId.get(ev11.event_id)?.rejection_reason, 'HASH_CONFLICT');
      assert.equal(byId.get(evSeqReuse.event_id)?.rejection_reason, 'SEQ_REUSE');
      assert.equal(byId.get(evForeign.event_id)?.rejection_reason, 'FOREIGN_STUDENT');
      assert.equal(byId.get(evFuture.event_id)?.rejection_reason, 'FUTURE_TIMESTAMP');
      assert.equal(byId.get(evOld.event_id)?.rejection_reason, 'OUTSIDE_WINDOW');
      assert.equal(byId.get(evBadOption.event_id)?.rejection_reason, 'INVALID_PAYLOAD');

      // Verifica que evBadOption não ficou órfão em ingested_events
      const orphan = await db.query(
        `SELECT 1 FROM ingested_events WHERE event_id = $1`,
        [evBadOption.event_id],
      );
      assert.equal(orphan.rows.length, 0);

      // Append-only: UPDATE e DELETE diretos devem falhar
      await assert.rejects(
        () => db.query(`UPDATE attempt_events SET response_time_ms = 999 WHERE student_id = $1`, [studentId]),
        /append-only/,
      );
      await assert.rejects(
        () => db.query(`DELETE FROM ingested_events WHERE student_id = $1`, [studentId]),
        /append-only/,
      );

      // Exclusão LGPD via erase_student deve apagar tudo do aluno e registrar erasure_log
      await db.query(`SELECT erase_student($1, $2)`, [studentId, accountId]);

      const leftStudent = await db.query(`SELECT 1 FROM students WHERE id = $1`, [studentId]);
      const leftEvents = await db.query(`SELECT 1 FROM attempt_events WHERE student_id = $1`, [studentId]);
      const erasure = await db.query<{ family_id: string }>(
        `SELECT family_id FROM erasure_log WHERE family_id = $1`,
        [familyId],
      );
      assert.equal(leftStudent.rows.length, 0);
      assert.equal(leftEvents.rows.length, 0);
      assert.equal(erasure.rows.length, 1);

      // Outro aluno permanece intacto e append-only continua ativo após erase_student
      const otherCheck = await db.query(`SELECT 1 FROM students WHERE id = $1`, [otherStudentId]);
      assert.equal(otherCheck.rows.length, 1);
    } finally {
      await db.close();
    }
  });
});
