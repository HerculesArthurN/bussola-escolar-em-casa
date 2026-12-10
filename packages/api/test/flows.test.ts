import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createApiServer,
  type CreateFamilyResponseBody,
  type FamilyPlanResponse,
  type NextLearningItem,
  type StudentSkillStatus,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS = [
  'db/migrations/0001_init.sql',
  'db/migrations/0002_ingest_sync_batch.sql',
  'db/migrations/0003_projector_outbox.sql',
  'db/migrations/0004_alerts_and_sync_state.sql',
  'db/migrations/0005_pedagogy_mediation_and_milestones.sql',
];

async function createMigratedDbWithCurriculum(): Promise<{ db: PGlite; cvId: string }> {
  const db = new PGlite();
  for (const rel of MIGRATIONS) {
    await db.exec(readFileSync(resolve(ROOT, rel), 'utf8'));
  }

  const cvId = '55000000-0000-4000-8000-000000000001';
  const sk1 = '65000000-0000-4000-8000-000000000001';
  const sk2 = '65000000-0000-4000-8000-000000000002';

  await db.query(`INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`, [cvId]);
  await db.query(
    `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level, is_milestone, centrality_score, base_duration_sec_by_age)
     VALUES
       ($1, $3, 'MAT.BASE', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 5, '{"default": 900}'),
       ($2, $3, 'MAT.AVAN', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 4, '{"default": 900}')`,
    [sk1, sk2, cvId],
  );
  await db.query(
    `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
     VALUES ($1, $2, $3, 'HARD')`,
    [cvId, sk1, sk2],
  );
  await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [cvId]);

  const hash = Buffer.from('a'.repeat(64), 'hex');
  for (const [key, sk, fmt, ctx] of [
    ['FLOW_B1', 'MAT.BASE', 'MCQ', true],
    ['FLOW_A1', 'MAT.AVAN', 'FILL', false],
  ] as const) {
    await db.query(
      `INSERT INTO items (item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts, format, is_contextualized, content, content_hash, expected_duration_ms_by_age, review_status)
       VALUES ($1, 1, $2, $3, ARRAY['PRACTICE','CHECKPOINT']::assessment_context_enum[], $4, $5, '{"prompt":"Quanto é 2+2?"}', $6, '{"default": 20000}', 'DRAFT')`,
      [key, sk, cvId, fmt, ctx, hash],
    );
    await db.query(
      `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
       VALUES ($1, 1, 'A', true, NULL, 'Correto!'), ($1, 1, 'B', false, 'ERR', 'Tente novamente')`,
      [key],
    );
    await db.query(`UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = $1 AND item_revision = 1`, [key]);
  }

  return { db, cvId };
}

describe('packages/api (fluxos onboarding, next-items, override e calendário)', () => {
  it('rejeita cadastro sem consentimento ou com dado clínico, cria família multi-filhos, libera gating via override e replaneja calendário', async () => {
    const { db } = await createMigratedDbWithCurriculum();
    const today = new Date().toISOString().slice(0, 10);
    const server = createApiServer(db, { defaultDashboardDate: today });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Sem consentimento -> 400
      const noConsentRes = await fetch(`${baseUrl}/v1/families`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          weeklyMediationMinutes: 300,
          consent: { accepted: false },
          students: [{ displayName: 'Ana', birthDate: '2018-02-01', gradeLevel: 3, mode: 'FULL_HOMESCHOOL' }],
        }),
      });
      assert.equal(noConsentRes.status, 400);

      // 2. Dado clínico em accessibilityPrefs -> 400
      const clinicalRes = await fetch(`${baseUrl}/v1/families`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          weeklyMediationMinutes: 300,
          consent: { accepted: true },
          students: [
            {
              displayName: 'Ana',
              birthDate: '2018-02-01',
              gradeLevel: 3,
              mode: 'FULL_HOMESCHOOL',
              accessibilityPrefs: { diagnosis: 'TDAH' },
            },
          ],
        }),
      });
      assert.equal(clinicalRes.status, 400);

      // 3. Cadastro válido multi-filhos -> 201
      const createRes = await fetch(`${baseUrl}/v1/families`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          weeklyMediationMinutes: 420,
          consent: { accepted: true, policyVersion: '2026.1', scopes: ['CORE'] },
          students: [
            {
              displayName: 'Ana',
              birthDate: '2018-02-01',
              gradeLevel: 3,
              mode: 'FULL_HOMESCHOOL',
              accessibilityPrefs: { fontScale: 1.2, highContrast: false },
            },
            {
              displayName: 'Lucas',
              birthDate: '2016-05-10',
              gradeLevel: 5,
              mode: 'SCHOOL_COMPLEMENT',
            },
          ],
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as CreateFamilyResponseBody;
      assert.equal(created.students.length, 2);

      const authHeaders = {
        'content-type': 'application/json',
        'x-account-id': created.accountId,
        'x-family-id': created.familyId,
      };
      const anaId = created.students[0]!.id;

      // Verifica consent_records gravado
      const consentRows = await db.query(
        `SELECT 1 FROM consent_records WHERE guardian_id = $1 AND student_id = $2`,
        [created.guardianId, anaId],
      );
      assert.equal(consentRows.rows.length, 1);

      // GET /v1/families/:id
      const famRes = await fetch(`${baseUrl}/v1/families/${created.familyId}`, { headers: authHeaders });
      assert.equal(famRes.status, 200);
      const famData = (await famRes.json()) as { students: unknown[] };
      assert.equal(famData.students.length, 2);

      // 4. Skills e next-items: MAT.AVAN começa bloqueada por MAT.BASE
      const skillsRes1 = await fetch(`${baseUrl}/v1/students/${anaId}/skills`, { headers: authHeaders });
      assert.equal(skillsRes1.status, 200);
      const skillsBody1 = (await skillsRes1.json()) as { skills: StudentSkillStatus[] };
      const avan1 = skillsBody1.skills.find((s) => s.skillKey === 'MAT.AVAN');
      assert.equal(avan1?.isUnlocked, false);

      const nextRes1 = await fetch(`${baseUrl}/v1/students/${anaId}/next-items?context=PRACTICE`, {
        headers: authHeaders,
      });
      assert.equal(nextRes1.status, 200);
      const nextBody1 = (await nextRes1.json()) as { items: NextLearningItem[] };
      assert.equal(nextBody1.items.length, 1);
      assert.equal(nextBody1.items[0]?.itemKey, 'FLOW_B1');

      // 5. Override manual em MAT.AVAN
      const ovRes = await fetch(`${baseUrl}/v1/students/${anaId}/gating-overrides`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          skillKey: 'MAT.AVAN',
          reason: 'Aluno já estudou esse tema em casa',
          action: 'GRANT',
        }),
      });
      assert.equal(ovRes.status, 200);
      const ovBody = (await ovRes.json()) as { skill: StudentSkillStatus };
      assert.equal(ovBody.skill.isUnlocked, true);
      assert.equal(ovBody.skill.viaOverride, true);
      assert.equal(ovBody.skill.masteryState, 'NOT_STARTED');

      const nextRes2 = await fetch(
        `${baseUrl}/v1/students/${anaId}/next-items?context=PRACTICE&skill_key=MAT.AVAN`,
        { headers: authHeaders },
      );
      const nextBody2 = (await nextRes2.json()) as { items: NextLearningItem[] };
      assert.equal(nextBody2.items[0]?.itemKey, 'FLOW_A1');

      // 6. Plano e Calendário: adiciona folga e verifica plano atualizado
      const planRes1 = await fetch(`${baseUrl}/v1/families/${created.familyId}/plan`, {
        headers: authHeaders,
      });
      assert.equal(planRes1.status, 200);
      const plan1 = (await planRes1.json()) as FamilyPlanResponse;
      assert.ok(plan1.students[0]?.activePlan);
      const blockDate = plan1.students[0]!.activePlan!.blocks[0]?.scheduledDate ?? today;

      const calAddRes = await fetch(`${baseUrl}/v1/families/${created.familyId}/calendar-events`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          action: 'ADD',
          kind: 'DAY_OFF',
          dateFrom: blockDate,
          dateTo: blockDate,
        }),
      });
      assert.equal(calAddRes.status, 200);
      const calAddBody = (await calAddRes.json()) as { eventId: string };

      const planRes2 = await fetch(`${baseUrl}/v1/families/${created.familyId}/plan`, {
        headers: authHeaders,
      });
      const plan2 = (await planRes2.json()) as FamilyPlanResponse;
      assert.equal(plan2.calendarEvents.length, 1);
      const blocksOnDayOff = plan2.students[0]!.activePlan!.blocks.filter(
        (b) => b.scheduledDate === blockDate,
      );
      assert.equal(blocksOnDayOff.length, 0);

      // Cancela folga
      const calCancelRes = await fetch(
        `${baseUrl}/v1/families/${created.familyId}/calendar-events`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            action: 'CANCEL',
            cancelsEventId: calAddBody.eventId,
          }),
        },
      );
      assert.equal(calCancelRes.status, 200);
      const planRes3 = await fetch(`${baseUrl}/v1/families/${created.familyId}/plan`, {
        headers: authHeaders,
      });
      const plan3 = (await planRes3.json()) as FamilyPlanResponse;
      assert.equal(plan3.calendarEvents[0]?.cancelled, true);
    } finally {
      server.close();
      await db.close();
    }
  });
});
