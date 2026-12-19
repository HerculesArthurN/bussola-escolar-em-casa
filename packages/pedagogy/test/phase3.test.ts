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
  checkEnemDiscrepancy,
  computeWeightedExamEstimate,
  evaluateEnemEssayAssisted,
  seedPilotRing1Curriculum,
  type AdaptiveReinforcementList,
  type EnemEssayEvaluationRecord,
  type ExamBandEstimate,
  type ExamProfileRecord,
  type SimulationItemPrompt,
  type SimulationRunRecord,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = 'phase3-test-jwt-secret';

describe('Fase 3 (Pesos SiSU, Estimativa de Faixa, Redação ENEM C1–C5 e Reforço Adaptativo)', () => {
  it('calcula faixa ponderada, avalia redação C1–C5 assistida e detecta discrepância >80/100', () => {
    const est = computeWeightedExamEstimate({
      studentId: 's1',
      profile: {
        id: 'p1',
        familyId: 'f1',
        studentId: 's1',
        examName: 'ENEM / SiSU',
        courseName: 'Medicina',
        weights: { languages: 2, math: 2, nature: 4, humanities: 2, essay: 4 },
        targetCutoff: 790,
        isActive: true,
        createdAt: '2026-12-19T00:00:00Z',
      },
      areaStats: {
        nature: { correct: 9, total: 10 },
        math: { correct: 8, total: 10 },
        languages: { correct: 7, total: 10 },
        humanities: { correct: 8, total: 10 },
      },
      coherenceIndex: 0.9,
      latestEssayScore: 880,
    });
    assert.ok(est.weightedMin <= est.weightedMid && est.weightedMid <= est.weightedMax);
    assert.equal(est.gapToCutoff, est.weightedMid - 790);
    assert.ok(est.disclaimer.includes('não é nota oficial'));

    const weak = evaluateEnemEssayAssisted('vc acha q isso e bom pq sim tb kkk');
    const strong = evaluateEnemEssayAssisted(
      'Segundo dados de pesquisa do IBGE e da Constituição, a sociedade brasileira enfrenta o desafio da leitura crítica. Isso ocorre porque muitas escolas carecem de acervo atualizado, o que gera impacto direto na formação cidadã e evidencia a desigualdade educacional.\n\n' +
        'Além disso, embora iniciativas digitais tenham crescido, o hábito de leitura profunda ainda demanda acompanhamento constante. Dessa forma, os estudantes frequentemente apresentam dificuldade em interpretar textos complexos, visto que não exercitam a síntese argumentativa desde os anos iniciais.\n\n' +
        'Portanto, o governo deve ampliar políticas públicas de bibliotecas comunitárias, por meio de investimentos contínuos e formação de mediadores, a fim de garantir acesso democrático ao livro em todo o país.',
    );
    assert.ok(strong.total > weak.total);

    assert.equal(
      checkEnemDiscrepancy(
        { c1: 120, c2: 120, c3: 120, c4: 120, c5: 120 },
        { c1: 160, c2: 120, c3: 120, c4: 120, c5: 120 },
      ),
      false,
    );
    assert.equal(
      checkEnemDiscrepancy(
        { c1: 120, c2: 120, c3: 120, c4: 120, c5: 120 },
        { c1: 200, c2: 160, c3: 160, c4: 120, c5: 120 }, // total diff = 160 > 100
      ),
      true,
    );
    assert.equal(
      checkEnemDiscrepancy(
        { c1: 80, c2: 120, c3: 120, c4: 120, c5: 120 },
        { c1: 200, c2: 120, c3: 120, c4: 120, c5: 120 }, // c1 diff = 120 > 80
      ),
      true,
    );
  });

  it('atende fluxo HTTP completo: presets SiSU, perfil, estimativa, redação C1–C5, RBAC, reforço adaptativo e RLS', async () => {
    const db = new PGlite();
    const applied = await runMigrations(db, MIGRATIONS_DIR);
    assert.ok(applied.includes('0010_phase3_vestibular_enem_reinforcement.sql'));

    const seed = await seedPilotRing1Curriculum(db, '3.0.0', { includeRing2: true });
    assert.equal(seed.skillsInserted, 44);

    const famA = {
      accountId: '18000000-0000-4000-8000-0000000000a1',
      familyId: '28000000-0000-4000-8000-0000000000a1',
      guardianId: '38000000-0000-4000-8000-0000000000a1',
      studentId: '48000000-0000-4000-8000-0000000000a1',
    };
    const famB = {
      accountId: '18000000-0000-4000-8000-0000000000b1',
      familyId: '28000000-0000-4000-8000-0000000000b1',
      guardianId: '38000000-0000-4000-8000-0000000000b1',
      studentId: '48000000-0000-4000-8000-0000000000b1',
    };

    await db.query(
      `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|p3-a'), ($2, 'auth|p3-b')`,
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
         ($1, $2, 'Helena', '2009-02-10', 11, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p3-helena'),
         ($3, $4, 'Gabriel', '2009-11-05', 11, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://p3-gabriel')`,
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
      const gTokRes = await fetch(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: famA.accountId, familyId: famA.familyId }),
      });
      const { token: guardianToken } = (await gTokRes.json()) as { token: string };

      await fetch(`${baseUrl}/v1/students/${famA.studentId}/pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({ pin: '9753' }),
      });
      const cTokRes = await fetch(`${baseUrl}/v1/auth/child-pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: famA.familyId, studentId: famA.studentId, pin: '9753' }),
      });
      const { token: childToken } = (await cTokRes.json()) as { token: string };

      // 1) Presets SiSU
      const presetsRes = await fetch(`${baseUrl}/v1/vestibular/presets`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      assert.equal(presetsRes.status, 200);
      const { presets } = (await presetsRes.json()) as { presets: Array<{ presetKey: string }> };
      assert.equal(presets.length, 4);

      // 2) Salvar perfil SiSU
      const profRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/exam-profiles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
        body: JSON.stringify({
          examName: 'ENEM / SiSU',
          courseName: 'Engenharia',
          weights: { languages: 2, math: 4, nature: 3, humanities: 1, essay: 2 },
          targetCutoff: 735,
        }),
      });
      assert.equal(profRes.status, 201);
      const profile = (await profRes.json()) as ExamProfileRecord;
      assert.equal(profile.isActive, true);

      // 3) Rodar simulado com erro intencional em FISICA para alimentar estimativa e lista de reforço
      const startRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/simulations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
        body: JSON.stringify({
          title: 'Simulado Física',
          subjects: ['FISICA'],
          timeLimitSec: 600,
          itemLimit: 3,
        }),
      });
      const started = (await startRes.json()) as {
        run: SimulationRunRecord;
        items: SimulationItemPrompt[];
      };
      await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/simulations/${started.run.id}/submit`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
          body: JSON.stringify({
            elapsedSec: 90,
            answers: started.items.map((it) => ({
              itemKey: it.itemKey,
              chosenOption: 'C', // opção errada no seed
              responseTimeMs: 25000,
            })),
          }),
        },
      );

      // 4) Redação ENEM assistida + bloqueio CHILD na revisão humana + discrepância
      const essayRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/enem-essays`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
        body: JSON.stringify({
          essayText:
            'A educação científica na sociedade atual é essencial porque ajuda jovens a avaliar evidências e dados. Contudo, muitos estudantes enfrentam dificuldades de leitura.\n\nPortanto, a escola deve ampliar projetos práticos por meio de oficinas a fim de fortalecer o pensamento crítico.',
        }),
      });
      assert.equal(essayRes.status, 201);
      const evalRec = (await essayRes.json()) as EnemEssayEvaluationRecord;
      assert.ok(evalRec.assistedTotal >= 0 && evalRec.assistedTotal <= 1000);

      // CHILD recebe 403 na revisão humana
      assert.equal(
        (await fetch(
          `${baseUrl}/v1/students/${famA.studentId}/enem-essays/${evalRec.id}/human-review`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${childToken}` },
            body: JSON.stringify({ scores: { c1: 160, c2: 160, c3: 160, c4: 160, c5: 160 } }),
          },
        )).status,
        403,
      );

      // GUARDIAN revisa com nota bem diferente -> discrepancyFlagged = true
      const revRes = await fetch(
        `${baseUrl}/v1/students/${famA.studentId}/enem-essays/${evalRec.id}/human-review`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${guardianToken}` },
          body: JSON.stringify({ scores: { c1: 200, c2: 200, c3: 200, c4: 200, c5: 200 } }),
        },
      );
      assert.equal(revRes.status, 200);
      const reviewed = (await revRes.json()) as EnemEssayEvaluationRecord;
      assert.equal(reviewed.humanTotal, 1000);
      assert.equal(reviewed.discrepancyFlagged, true);

      // 5) Estimativa de faixa ponderada
      const estRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/exam-estimate`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      assert.equal(estRes.status, 200);
      const est = (await estRes.json()) as ExamBandEstimate;
      assert.equal(est.profile?.courseName, 'Engenharia');
      assert.ok(est.disclaimer.includes('não é nota oficial'));

      // 6) Lista adaptativa de reforço retorna FISICA com guia de estudo
      const refRes = await fetch(`${baseUrl}/v1/students/${famA.studentId}/reinforcement-list`, {
        headers: { authorization: `Bearer ${childToken}` },
      });
      assert.equal(refRes.status, 200);
      const refList = (await refRes.json()) as AdaptiveReinforcementList;
      assert.ok(refList.items.some((i) => i.subject === 'FISICA' && i.studyGuideId !== null));

      // 7) RLS isola exam_profiles e enem_essay_evaluations para Família B
      const seenB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => ({
          profiles: (await tx.query(`SELECT id FROM exam_profiles`)).rows.length,
          essays: (await tx.query(`SELECT id FROM enem_essay_evaluations`)).rows.length,
        }),
        { role: 'bussola_app', enforceRole: true },
      );
      assert.equal(seenB.profiles, 0);
      assert.equal(seenB.essays, 0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
