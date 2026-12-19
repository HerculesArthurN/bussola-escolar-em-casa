import assert from 'node:assert/strict';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createApiServer,
  runMigrations,
  withFamilyRlsContext,
} from '../../api/src/index.ts';
import {
  ARGUMENTATIVE_WRITING_PROMPTS,
  evaluateWritingRubric,
  getMediationCard,
  getMilestoneMapForStudent,
  seedPilotRing1Curriculum,
  type WritingSubmissionRecord,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = 'phase15-test-jwt-secret';

async function createMigratedDb() {
  const db = new PGlite();
  const applied = await runMigrations(db, MIGRATIONS_DIR);
  assert.ok(applied.includes('0007_phase15_argumentative_writing.sql'));
  return db;
}

describe('Fase 1.5 (Anel 1 do 6º–9º ano + Produção Textual Argumentativa)', () => {
  it('avalia rubrica argumentativa corretamente (CONSOLIDATED_READY, DEVELOPING, NEEDS_REVISION)', () => {
    const strong = evaluateWritingRubric({
      thesisClarity: 5,
      argumentEvidence: 4,
      cohesionCoherence: 4,
      standardNorm: 4,
    });
    assert.equal(strong.totalScore, 17);
    assert.equal(strong.band, 'CONSOLIDATED_READY');
    assert.deepEqual(strong.guidance, []);

    const dev = evaluateWritingRubric({
      thesisClarity: 3,
      argumentEvidence: 3,
      cohesionCoherence: 3,
      standardNorm: 4,
    });
    assert.equal(dev.totalScore, 13);
    assert.equal(dev.band, 'DEVELOPING');

    const weakDim = evaluateWritingRubric({
      thesisClarity: 5,
      argumentEvidence: 5,
      cohesionCoherence: 2,
      standardNorm: 5,
    });
    assert.equal(weakDim.totalScore, 17);
    assert.equal(weakDim.band, 'NEEDS_REVISION');
    assert.equal(weakDim.guidance.length, 1);

    const lowTotal = evaluateWritingRubric({
      thesisClarity: 2,
      argumentEvidence: 2,
      cohesionCoherence: 2,
      standardNorm: 2,
    });
    assert.equal(lowTotal.band, 'NEEDS_REVISION');
    assert.equal(lowTotal.guidance.length, 4);
  });

  it('semeia 36 habilidades (1º–9º ano), 180 itens, 36 cartões (autônomo no 8º–9º) sem ciclos e atende API/RBAC/RLS de redação', async () => {
    const db = await createMigratedDb();
    const seed = await seedPilotRing1Curriculum(db, '1.5.0');
    assert.equal(seed.skillsInserted, 36);
    assert.equal(seed.itemsInserted, 180);
    assert.equal(seed.mediationCardsInserted, 36);
    assert.equal(seed.edgesInserted, 38);
    assert.equal(ARGUMENTATIVE_WRITING_PROMPTS.length, 4);

    // Cartão do 6º ano não é autônomo; cartão do 8º e 9º ano são autônomos
    const card6 = await getMediationCard(db, seed.curriculumVersionId, 'PORT.EF06.PROD.PARAGRAFO_ARG');
    const card8 = await getMediationCard(db, seed.curriculumVersionId, 'PORT.EF08.PROD.CONTRA_ARG');
    const card9 = await getMediationCard(db, seed.curriculumVersionId, 'PORT.EF09.PROD.DISSERTACAO_ARG');
    assert.ok(card6 && card8 && card9);
    assert.equal(card6.autonomousStudentMode, false);
    assert.equal(card8.autonomousStudentMode, true);
    assert.equal(card9.autonomousStudentMode, true);

    const famA = {
      accountId: '15000000-0000-4000-8000-0000000000a1',
      familyId: '25000000-0000-4000-8000-0000000000a1',
      guardianId: '35000000-0000-4000-8000-0000000000a1',
      studentId: '45000000-0000-4000-8000-0000000000a1',
    };
    const famB = {
      accountId: '15000000-0000-4000-8000-0000000000b1',
      familyId: '25000000-0000-4000-8000-0000000000b1',
      guardianId: '35000000-0000-4000-8000-0000000000b1',
      studentId: '45000000-0000-4000-8000-0000000000b1',
    };

    await db.query(
      `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|p15-a'), ($2, 'auth|p15-b')`,
      [famA.accountId, famB.accountId],
    );
    await db.query(`INSERT INTO families (id) VALUES ($1), ($2)`, [famA.familyId, famB.familyId]);
    await db.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', 360), ($4, $5, $6, 'PRIMARY', 360)`,
      [famA.guardianId, famA.accountId, famA.familyId, famB.guardianId, famB.accountId, famB.familyId],
    );
    await db.query(
      `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
       VALUES
         ($1, $2, 'Lucas', '2012-03-10', 9, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p15-lucas'),
         ($3, $4, 'Sofia', '2013-07-22', 8, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p15-sofia')`,
      [famA.studentId, famA.familyId, famB.studentId, famB.familyId],
    );
    await db.query(
      `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2), ($3, $4)`,
      [famA.guardianId, famA.studentId, famB.guardianId, famB.studentId],
    );
    await db.query(
      `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
       VALUES ($1, $3, '2026-09-01T00:00:00Z'), ($2, $3, '2026-09-01T00:00:00Z')`,
      [famA.studentId, famB.studentId, seed.curriculumVersionId],
    );

    // Verifica Mapa de Marcos para 6º–9º ano
    for (const grade of [6, 7, 8, 9]) {
      const m = await getMilestoneMapForStudent(db, famA.studentId, grade);
      assert.equal(m.gradeFilter, grade);
      assert.equal(m.totalMilestones, 4);
    }

    const server = createApiServer(db, { jwtSecret: JWT_SECRET, allowDevHeaders: false });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const gTokRes = await fetch(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: famA.accountId, familyId: famA.familyId }),
      });
      const { token: guardianToken } = (await gTokRes.json()) as { token: string };

      await fetch(`${baseUrl}/v1/students/${famA.studentId}/pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({ pin: '2468' }),
      });
      const cTokRes = await fetch(`${baseUrl}/v1/auth/child-pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: famA.familyId, studentId: famA.studentId, pin: '2468' }),
      });
      const { token: childToken } = (await cTokRes.json()) as { token: string };

      // 1) Propostas de redação
      const promptsRes = await fetch(`${baseUrl}/v1/pedagogy/writing-prompts?grade=9`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      assert.equal(promptsRes.status, 200);
      const { prompts } = (await promptsRes.json()) as { prompts: Array<{ skillKey: string; title: string; statement: string }> };
      assert.equal(prompts.length, 1);

      // 2) Estudante (CHILD JWT) envia redação
      const submitRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/writing-submissions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
        body: JSON.stringify({
          skillKey: prompts[0]!.skillKey,
          promptTitle: prompts[0]!.title,
          promptStatement: prompts[0]!.statement,
          draftText:
            'A transformação dos hábitos de consumo depende de educação contínua e organização comunitária. Quando famílias separam resíduos corretamente, o volume enviado aos aterros diminui significativamente. Além disso, cooperativas locais fortalecem a economia do bairro.',
        }),
      });
      assert.equal(submitRes.status, 201);
      const sub = (await submitRes.json()) as WritingSubmissionRecord;
      assert.equal(sub.status, 'SUBMITTED');
      assert.ok(sub.wordCount > 20);

      // 3) Estudante NÃO pode auto-avaliar (403)
      const selfEvalRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/writing-submissions/${sub.id}/evaluate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
          body: JSON.stringify({
            scores: { thesisClarity: 5, argumentEvidence: 5, cohesionCoherence: 5, standardNorm: 5 },
          }),
        },
      );
      assert.equal(selfEvalRes.status, 403);

      // 4) Responsável avalia com rubrica
      const evalRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/writing-submissions/${sub.id}/evaluate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
          body: JSON.stringify({
            scores: { thesisClarity: 4, argumentEvidence: 4, cohesionCoherence: 4, standardNorm: 5 },
            feedbackSummary: 'Excelente clareza e progressão de ideias.',
          }),
        },
      );
      assert.equal(evalRes.status, 200);
      const evaluated = (await evalRes.json()) as WritingSubmissionRecord;
      assert.equal(evaluated.status, 'EVALUATED');
      assert.equal(evaluated.totalScore, 17);
      assert.equal(evaluated.evaluation?.band, 'CONSOLIDATED_READY');

      // 5) RLS isola writing_submissions entre Family A e Family B
      const seenByB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => {
          const r = await tx.query<{ id: string }>(`SELECT id FROM writing_submissions`);
          return r.rows;
        },
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(seenByB.length, 0);

      const seenByA = await withFamilyRlsContext(
        db,
        famA.familyId,
        async (tx) => {
          const r = await tx.query<{ id: string }>(`SELECT id FROM writing_submissions`);
          return r.rows;
        },
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(seenByA.length, 1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
