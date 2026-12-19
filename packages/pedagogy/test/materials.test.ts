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
  CURATED_LIBRARY_MATERIALS,
  seedPilotRing1Curriculum,
  type LearningMaterialRecord,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = 'materials-test-jwt-secret';

describe('Biblioteca & Materiais de Apoio (alunos, pais e professores)', () => {
  it('semeia 46+ materiais globais, filtra por público/série/habilidade, aplica RBAC infantil e isola acervo familiar via RLS', async () => {
    const db = new PGlite();
    const applied = await runMigrations(db, MIGRATIONS_DIR);
    assert.ok(applied.includes('0008_learning_materials_library.sql'));

    const seed = await seedPilotRing1Curriculum(db, '1.6.0');
    assert.equal(seed.materialsInserted, 36 + CURATED_LIBRARY_MATERIALS.length);
    assert.ok(seed.materialsInserted >= 46);

    const famA = {
      accountId: '16000000-0000-4000-8000-0000000000a1',
      familyId: '26000000-0000-4000-8000-0000000000a1',
      guardianId: '36000000-0000-4000-8000-0000000000a1',
      studentId: '46000000-0000-4000-8000-0000000000a1',
    };
    const famB = {
      accountId: '16000000-0000-4000-8000-0000000000b1',
      familyId: '26000000-0000-4000-8000-0000000000b1',
      guardianId: '36000000-0000-4000-8000-0000000000b1',
      studentId: '46000000-0000-4000-8000-0000000000b1',
    };

    await db.query(
      `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|mat-a'), ($2, 'auth|mat-b')`,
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
         ($1, $2, 'Maya', '2016-05-10', 5, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://mat-maya'),
         ($3, $4, 'Theo', '2016-08-22', 5, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://mat-theo')`,
      [famA.studentId, famA.familyId, famB.studentId, famB.familyId],
    );
    await db.query(
      `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2), ($3, $4)`,
      [famA.guardianId, famA.studentId, famB.guardianId, famB.studentId],
    );

    const server = createApiServer(db, { jwtSecret: JWT_SECRET, allowDevHeaders: false });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const tokARes = await fetch(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: famA.accountId, familyId: famA.familyId }),
      });
      const { token: tokenA } = (await tokARes.json()) as { token: string };

      const tokBRes = await fetch(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: famB.accountId, familyId: famB.familyId }),
      });
      const { token: tokenB } = (await tokBRes.json()) as { token: string };

      await fetch(`${baseUrl}/v1/students/${famA.studentId}/pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ pin: '1357' }),
      });
      const childTokRes = await fetch(`${baseUrl}/v1/auth/child-pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: famA.familyId, studentId: famA.studentId, pin: '1357' }),
      });
      const { token: childToken } = (await childTokRes.json()) as { token: string };

      // 1) Guardian vê materiais de todos os públicos (incluindo TEACHER e PARENT)
      const allRes = await fetch(`${baseUrl}/v1/materials`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(allRes.status, 200);
      const { materials: allMats } = (await allRes.json()) as { materials: LearningMaterialRecord[] };
      assert.equal(allMats.length, 36 + CURATED_LIBRARY_MATERIALS.length);
      assert.ok(allMats.some((m) => m.audience === 'TEACHER'));
      assert.ok(allMats.some((m) => m.audience === 'PARENT'));

      // 2) Filtro por skill_key (usado pelo botão "Material de apoio" na aba Estudar)
      const skillRes = await fetch(`${baseUrl}/v1/materials?skill_key=MAT.EF05.NUM.FRACOES`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      const { materials: fracMats } = (await skillRes.json()) as { materials: LearningMaterialRecord[] };
      assert.ok(fracMats.length >= 2); // guia de estudo + exemplos resolvidos

      // 3) Filtro por audience=TEACHER e busca textual
      const teacherRes = await fetch(`${baseUrl}/v1/materials?audience=TEACHER&q=BNCC`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      const { materials: teacherMats } = (await teacherRes.json()) as { materials: LearningMaterialRecord[] };
      assert.ok(teacherMats.some((m) => m.title.includes('BNCC')));

      // 4) RBAC: CHILD só recebe STUDENT/ALL e não pode criar/excluir
      const childListRes = await fetch(`${baseUrl}/v1/materials`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      const { materials: childMats } = (await childListRes.json()) as { materials: LearningMaterialRecord[] };
      assert.ok(childMats.length > 0);
      assert.ok(childMats.every((m) => m.audience === 'STUDENT' || m.audience === 'ALL'));

      const childPost = await fetch(`${baseUrl}/v1/materials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
        body: JSON.stringify({
          subject: 'GERAL',
          audience: 'STUDENT',
          materialType: 'STUDY_GUIDE',
          title: 'Tentativa inválida',
          summary: 'Resumo',
          bodyMarkdown: 'Conteúdo',
        }),
      });
      assert.equal(childPost.status, 403);

      // 5) Ciclo de material próprio da Família A + isolamento RLS para Família B
      const createRes = await fetch(`${baseUrl}/v1/materials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          subject: 'MATEMATICA',
          targetGrade: 5,
          audience: 'STUDENT',
          materialType: 'BOOK_RECOMMENDATION',
          title: 'Caderno próprio da Família A',
          summary: 'Exercícios extras selecionados em casa.',
          bodyMarkdown: '## Lista da semana\n- Página 12 a 15',
          externalUrl: 'https://example.org/caderno',
        }),
      });
      assert.equal(createRes.status, 201);
      const customMat = (await createRes.json()) as LearningMaterialRecord;
      assert.equal(customMat.isOfficial, false);

      // Família A encontra o material próprio
      const getCustomA = await fetch(`${baseUrl}/v1/materials/${customMat.id}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(getCustomA.status, 200);

      // Família B NÃO vê o material próprio da Família A (HTTP e RLS no banco)
      const getCustomB = await fetch(`${baseUrl}/v1/materials/${customMat.id}`, {
        headers: { authorization: `Bearer ${tokenB}` },
      });
      assert.equal(getCustomB.status, 404);

      const seenByB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => {
          const r = await tx.query<{ id: string; family_id: string | null }>(
            `SELECT id, family_id FROM learning_materials WHERE family_id IS NOT NULL`,
          );
          return r.rows;
        },
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(seenByB.length, 0);

      // Família B não consegue excluir material da Família A; Família A consegue
      const delByB = await fetch(`${baseUrl}/v1/materials/${customMat.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenB}` },
      });
      assert.equal(delByB.status, 404);

      const delByA = await fetch(`${baseUrl}/v1/materials/${customMat.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(delByA.status, 200);

      // CHILD não pode excluir material
      const childDel = await fetch(`${baseUrl}/v1/materials/${fracMats[0]!.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${childToken}` },
      });
      assert.equal(childDel.status, 403);

      // 6) Aula guiada (GET /lessons/:skillKey) + Caderno de Estudo (PUT .../note) + RLS
      const lessonRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/lessons/MAT.EF05.NUM.FRACOES`,
        { headers: { authorization: `Bearer ${childToken}` } },
      );
      assert.equal(lessonRes.status, 200);
      const lessonData = (await lessonRes.json()) as {
        lesson: { title: string; bodyMarkdown: string };
        note: { lessonCompleted: boolean } | null;
      };
      assert.ok(lessonData.lesson.title.includes('Frações'));
      assert.ok(lessonData.lesson.bodyMarkdown.includes('Objetivo da aula'));
      assert.equal(lessonData.note, null);

      const noteRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/lessons/MAT.EF05.NUM.FRACOES/note`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
          body: JSON.stringify({
            lessonCompleted: true,
            noteText: 'Entendi que não se soma denominadores.',
            questionsText: 'Como comparar 2/3 e 3/5?',
          }),
        },
      );
      assert.equal(noteRes.status, 200);
      const savedNote = (await noteRes.json()) as { lessonCompleted: boolean; noteText: string };
      assert.equal(savedNote.lessonCompleted, true);
      assert.equal(savedNote.noteText, 'Entendi que não se soma denominadores.');

      const skillsAfter = await fetch(`${baseUrl}/v1/students/${famA.studentId}/skills`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      const { skills: skList } = (await skillsAfter.json()) as {
        skills: Array<{ skillKey: string; lessonCompleted?: boolean }>;
      };
      assert.equal(
        skList.find((s) => s.skillKey === 'MAT.EF05.NUM.FRACOES')?.lessonCompleted,
        true,
      );

      const notesSeenByB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => (await tx.query(`SELECT skill_key FROM student_lesson_notes`)).rows,
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(notesSeenByB.length, 0);

      // 7) Dúvida do caderno e aulas lidas aparecem no Painel dos Pais e no Portfólio Familiar
      const dashRes = await fetch(
        `${baseUrl}/v1/families/${famA.familyId}/dashboard?reference_date=2026-12-19`,
        { headers: { authorization: `Bearer ${tokenA}` } },
      );
      assert.equal(dashRes.status, 200);
      const dashBody = (await dashRes.json()) as {
        students: Array<{
          lessonsReadCount?: number;
          pendingQuestions?: Array<{ skillKey: string; skillTitle: string; questionsText: string }>;
        }>;
      };
      assert.equal(dashBody.students[0]!.lessonsReadCount, 1);
      assert.equal(dashBody.students[0]!.pendingQuestions![0]!.questionsText, 'Como comparar 2/3 e 3/5?');
      assert.ok(dashBody.students[0]!.pendingQuestions![0]!.skillTitle.includes('Frações'));

      const repRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ periodStart: '2026-11-19', periodEnd: '2026-12-19' }),
      });
      assert.equal(repRes.status, 200);
      const repBody = (await repRes.json()) as { html: string };
      assert.ok(repBody.html.includes('Caderno de Estudo'));
      assert.ok(repBody.html.includes('Entendi que não se soma denominadores.'));
      assert.ok(repBody.html.includes('Como comparar 2/3 e 3/5?'));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
