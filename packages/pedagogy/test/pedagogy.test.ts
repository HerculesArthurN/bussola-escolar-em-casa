import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApiServer } from '../../api/src/index.ts';
import { computePayloadHashHex } from '../../domain-engine/src/index.ts';
import { ingestAndProjectBatch } from '../../projector/src/index.ts';
import {
  computeFluencyMetrics,
  getFluencyHistory,
  getMediationCard,
  getMilestoneMapForStudent,
  seedPilotRing1Curriculum,
  type MediationCard,
  type StudentFluencyReport,
  type StudentMilestoneMap,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SQL_FILES = [
  'db/migrations/0001_init.sql',
  'db/migrations/0002_ingest_sync_batch.sql',
  'db/migrations/0003_projector_outbox.sql',
  'db/migrations/0004_alerts_and_sync_state.sql',
  'db/migrations/0005_pedagogy_mediation_and_milestones.sql',
].map((rel) => readFileSync(resolve(ROOT, rel), 'utf8'));

async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite();
  for (const sql of SQL_FILES) {
    await db.exec(sql);
  }
  return db;
}

describe('packages/pedagogy (seed Ring 1, Cartões de Mediação, Mapa de Marcos e Fluência PCPM)', () => {
  it('calcula métricas PCPM e sinaliza adaptação de leitura quando abaixo do esperado', () => {
    const below = computeFluencyMetrics(40, 6, 60, 70, 95);
    assert.equal(below.wordsCorrect, 34);
    assert.equal(below.wcpm, 34);
    assert.equal(below.band, 'BELOW_EXPECTED');
    assert.equal(below.needsReadingAdaptation, true);

    const onTarget = computeFluencyMetrics(100, 2, 60, 70, 95);
    assert.equal(onTarget.wcpm, 98);
    assert.equal(onTarget.accuracyPct, 0.98);
    assert.equal(onTarget.band, 'ON_TARGET');
    assert.equal(onTarget.needsReadingAdaptation, false);
  });

  it('semeia currículo piloto do Anel 1 (1º–5º ano) sem ciclos e atende endpoints HTTP de marcos, fluência e cartões', async () => {
    const db = await createMigratedDb();
    const seed = await seedPilotRing1Curriculum(db, '1.0.0');
    assert.ok(seed.skillsInserted >= 20);
    assert.ok(seed.edgesInserted >= 14);
    assert.ok(seed.itemsInserted >= seed.skillsInserted * 5);
    assert.equal(seed.fluencyTextsInserted, 5);
    assert.equal(seed.mediationCardsInserted, seed.skillsInserted);

    const accountId = '13000000-0000-4000-8000-000000000001';
    const familyId = '23000000-0000-4000-8000-000000000001';
    const guardianId = '33000000-0000-4000-8000-000000000001';
    const studentId = '43000000-0000-4000-8000-000000000001';

    await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|ped-1')`, [accountId]);
    await db.query(`INSERT INTO families (id) VALUES ($1)`, [familyId]);
    await db.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', 300)`,
      [guardianId, accountId, familyId],
    );
    await db.query(
      `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
       VALUES ($1, $2, 'Davi', '2018-06-01', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://davi')`,
      [studentId, familyId],
    );
    await db.query(
      `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2)`,
      [guardianId, studentId],
    );
    await db.query(
      `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
       VALUES ($1, $2, '2026-09-01T00:00:00Z')`,
      [studentId, seed.curriculumVersionId],
    );

    // Registra um evento de fluência leitora via ingest_sync_batch
    const t0 = '2026-11-20T14:00:00Z';
    const fluEnv = {
      event_id: 'f3000000-0000-4000-8000-000000000001',
      event_table: 'fluency_events' as const,
      student_id: studentId,
      device_id: 'dev-ped-1',
      device_seq: 1,
      occurred_at_device: t0,
      payload: {
        text_key: 'FLU.EF03.RIO',
        words_read: 55,
        errors: 5,
        duration_sec: 60,
        guardian_id: guardianId,
      },
    };
    await ingestAndProjectBatch(db, {
      familyId,
      deviceId: 'dev-ped-1',
      deviceClockAtSend: t0,
      clientRulesVersion: '1.1.0',
      appVersion: '1.0.0',
      receivedAtServer: t0,
      events: [{ ...fluEnv, payload_hash: computePayloadHashHex(fluEnv) }],
    });

    // Validação direta dos serviços
    const card = await getMediationCard(db, seed.curriculumVersionId, 'PORT.EF03.LEIT.INFERENCIA');
    assert.ok(card);
    assert.equal(card.reviewStatus, 'PUBLISHED');

    const map = await getMilestoneMapForStudent(db, studentId, 3);
    assert.equal(map.gradeFilter, 3);
    assert.ok(map.totalMilestones >= 4);

    const flu = await getFluencyHistory(db, studentId);
    assert.equal(flu.entries.length, 1);
    assert.equal(flu.entries[0]!.metrics.wcpm, 50);
    assert.equal(flu.needsReadingAdaptation, true); // 50 < 70 (esperado 3º ano)

    // Validação dos 3 endpoints HTTP no servidor
    const server = createApiServer(db);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const headers = { 'x-account-id': accountId, 'x-family-id': familyId };

    try {
      const mRes = await fetch(`${baseUrl}/v1/students/${studentId}/milestones?grade=3`, { headers });
      assert.equal(mRes.status, 200);
      const mBody = (await mRes.json()) as StudentMilestoneMap;
      assert.ok(mBody.totalMilestones >= 4);

      const fRes = await fetch(`${baseUrl}/v1/students/${studentId}/fluency`, { headers });
      assert.equal(fRes.status, 200);
      const fBody = (await fRes.json()) as StudentFluencyReport;
      assert.equal(fBody.needsReadingAdaptation, true);

      const cRes = await fetch(
        `${baseUrl}/v1/curriculum/${seed.curriculumVersionId}/mediation-cards/MAT.EF05.NUM.FRACOES`,
        { headers },
      );
      assert.equal(cRes.status, 200);
      const cBody = (await cRes.json()) as MediationCard;
      assert.equal(cBody.skillKey, 'MAT.EF05.NUM.FRACOES');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
