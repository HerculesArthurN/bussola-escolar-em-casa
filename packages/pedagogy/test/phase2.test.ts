import assert from 'node:assert/strict';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createApiServer,
  runMigrations,
  withFamilyRlsContext,
  type StudentSkillStatus,
} from '../../api/src/index.ts';
import {
  seedPilotRing1Curriculum,
  type Ring3ProjectRecord,
  type SimulationAnswerRecord,
  type SimulationItemPrompt,
  type SimulationRunRecord,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = 'phase2-test-jwt-secret';

describe('Fase 2 (Anel 2, Anel 3, Simulados com Análise de Erro e Tutor Convidado)', () => {
  it('semeia 44 habilidades (36 Anel 1 + 8 Anel 2), roda simulado cronometrado, gerencia Anel 3 e impõe RBAC/revogação imediata de tutor', async () => {
    const db = new PGlite();
    const applied = await runMigrations(db, MIGRATIONS_DIR);
    assert.ok(applied.includes('0009_phase2_ring2_ring3_simulations.sql'));

    const seed = await seedPilotRing1Curriculum(db, '2.0.0', { includeRing2: true });
    assert.equal(seed.skillsInserted, 44);
    assert.equal(seed.edgesInserted, 46); // 38 Ring 1 + 8 cross-ring SOFT
    assert.equal(seed.itemsInserted, 180 + 24); // 36*5 + 8*3
    assert.equal(seed.materialsInserted, 44 + 10);

    const famA = {
      accountId: '17000000-0000-4000-8000-0000000000a1',
      familyId: '27000000-0000-4000-8000-0000000000a1',
      guardianId: '37000000-0000-4000-8000-0000000000a1',
      studentId: '47000000-0000-4000-8000-0000000000a1',
    };
    const famB = {
      accountId: '17000000-0000-4000-8000-0000000000b1',
      familyId: '27000000-0000-4000-8000-0000000000b1',
      guardianId: '37000000-0000-4000-8000-0000000000b1',
      studentId: '47000000-0000-4000-8000-0000000000b1',
    };

    await db.query(
      `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|p2-a'), ($2, 'auth|p2-b')`,
      [famA.accountId, famB.accountId],
    );
    await db.query(`INSERT INTO families (id) VALUES ($1), ($2)`, [famA.familyId, famB.familyId]);
    await db.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', 420), ($4, $5, $6, 'PRIMARY', 300)`,
      [famA.guardianId, famA.accountId, famA.familyId, famB.guardianId, famB.accountId, famB.familyId],
    );
    await db.query(
      `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
       VALUES
         ($1, $2, 'Clara', '2010-04-01', 10, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p2-clara'),
         ($3, $4, 'Enzo', '2010-09-12', 10, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p2-enzo')`,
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

      // 1) Simulado cronometrado (Anel 2: FISICA + HISTORIA)
      const startRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/simulations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({
          title: 'Simulado Ciências & Humanas',
          subjects: ['FISICA', 'HISTORIA'],
          timeLimitSec: 900,
          itemLimit: 4,
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        run: SimulationRunRecord;
        items: SimulationItemPrompt[];
      };
      assert.equal(started.items.length, 4);
      // Não deve vazar gabarito antes de finalizar
      assert.equal('isCorrect' in started.items[0]!.options[0]!, false);

      // Submete com 1 resposta errada rápida (GUESS) e outras com opção A
      const subRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/simulations/${started.run.id}/submit`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
          body: JSON.stringify({
            elapsedSec: 120,
            answers: started.items.map((it, idx) => ({
              itemKey: it.itemKey,
              chosenOption: idx === 0 ? 'C' : 'A',
              responseTimeMs: idx === 0 ? 1500 : 25000,
            })),
          }),
        },
      );
      assert.equal(subRes.status, 200);
      const submitted = (await subRes.json()) as {
        run: SimulationRunRecord;
        answers: SimulationAnswerRecord[];
        disclaimer: string;
      };
      assert.equal(submitted.run.status, 'COMPLETED');
      assert.ok(submitted.disclaimer.includes('não é nota oficial'));
      assert.equal(submitted.run.errorBreakdown['GUESS'], 1);

      const wrongAns = submitted.answers.find((a) => !a.isCorrect)!;
      const clsRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/simulations/${started.run.id}/answers/${wrongAns.id}/classify`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
          body: JSON.stringify({ errorCategory: 'READING_MISINTERPRETATION' }),
        },
      );
      assert.equal(clsRes.status, 200);
      const classified = (await clsRes.json()) as {
        run: SimulationRunRecord;
        answer: SimulationAnswerRecord;
      };
      assert.equal(classified.answer.errorConfirmedByUser, true);
      assert.equal(classified.run.errorBreakdown['READING_MISINTERPRETATION'], 1);

      // 2) Anel 3 — Projetos livres (zero alertas + RLS)
      const projRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/ring3-projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({
          title: 'Violão Clássico',
          category: 'MUSIC',
          description: 'Praticar escalas e acordes abertos.',
        }),
      });
      assert.equal(projRes.status, 201);
      const proj = (await projRes.json()) as Ring3ProjectRecord;

      const logRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/ring3-projects/${proj.id}/logs`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
          body: JSON.stringify({ note: 'Treinei dedilhado por 30 min.', minutes: 30 }),
        },
      );
      assert.equal(logRes.status, 200);
      const updatedProj = (await logRes.json()) as Ring3ProjectRecord;
      assert.equal(updatedProj.logEntries.length, 1);

      const seenByB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM ring3_projects`)).rows,
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(seenByB.length, 0);

      const alerts = await db.query<{ id: string }>(`SELECT id FROM parental_alerts`);
      assert.equal(alerts.rows.length, 0);

      // 3) Tutor convidado (escopo FISICA) + revogação imediata
      const grantRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/tutors`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({
          tutorAuthSubject: 'tutor|prof-fisica',
          subjects: ['FISICA'],
          expiresInDays: 15,
        }),
      });
      assert.equal(grantRes.status, 201);
      const grant = (await grantRes.json()) as { id: string };

      const tutorTokRes = await fetch(`${baseUrl}/v1/auth/tutor-token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ authSubject: 'tutor|prof-fisica', studentId: famA.studentId }),
      });
      assert.equal(tutorTokRes.status, 200);
      const { token: tutorToken } = (await tutorTokRes.json()) as { token: string };

      // Tutor vê apenas FISICA em /skills
      const tSkillsRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/skills`, {
        headers: { authorization: `Bearer ${tutorToken}` },
      });
      assert.equal(tSkillsRes.status, 200);
      const tSkills = (await tSkillsRes.json()) as { skills: StudentSkillStatus[] };
      assert.ok(tSkills.skills.length > 0);
      assert.ok(tSkills.skills.every((s) => s.subject === 'FISICA'));

      // Tutor lê Biblioteca e Simulados do aluno vinculado
      const tMats = await fetch(`${baseUrl}/v1/materials`, {
        headers: { authorization: `Bearer ${tutorToken}` },
      });
      assert.equal(tMats.status, 200);

      const tSims = await fetch(`${baseUrl}/v1/students/${famA.studentId}/simulations`, {
        headers: { authorization: `Bearer ${tutorToken}` },
      });
      assert.equal(tSims.status, 200);

      // Tutor é bloqueado (403) em dashboard, exclusão LGPD e redação (sem PORTUGUES)
      assert.equal(
        (await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
          headers: { authorization: `Bearer ${tutorToken}` },
        })).status,
        403,
      );
      assert.equal(
        (await fetch(`${baseUrl}/v1/students/${famA.studentId}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${tutorToken}` },
        })).status,
        403,
      );
      assert.equal(
        (await fetch(`${baseUrl}/v1/students/${famA.studentId}/writing-submissions`, {
          headers: { authorization: `Bearer ${tutorToken}` },
        })).status,
        403,
      );

      // Revogação tem efeito IMEDIATO sobre o JWT já emitido
      const revokeRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/tutors/${grant.id}/revoke`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${guardianToken}` },
        },
      );
      assert.equal(revokeRes.status, 200);

      const afterRevoke = await fetch(`${baseUrl}/v1/students/${famA.studentId}/skills`, {
        headers: { authorization: `Bearer ${tutorToken}` },
      });
      assert.equal(afterRevoke.status, 403);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
