import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApiServer } from '../../api/src/index.ts';
import { seedPilotRing1Curriculum } from '../../pedagogy/src/index.ts';
import {
  generateStudentReportSnapshot,
  listStudentReportSnapshots,
  type GeneratedReportResult,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SQL_FILES = [
  'db/migrations/0001_init.sql',
  'db/migrations/0002_ingest_sync_batch.sql',
  'db/migrations/0003_projector_outbox.sql',
  'db/migrations/0004_alerts_and_sync_state.sql',
  'db/migrations/0005_pedagogy_mediation_and_milestones.sql',
].map((rel) => readFileSync(resolve(ROOT, rel), 'utf8'));

describe('packages/reports (report_snapshots imutável + aviso legal + endpoints HTTP)', () => {
  it('gera snapshot imutável idempotente com aviso legal e expõe POST/GET /v1/students/:id/reports', async () => {
    const db = new PGlite();
    for (const sql of SQL_FILES) {
      await db.exec(sql);
    }
    const seed = await seedPilotRing1Curriculum(db, '1.0.0');

    const accountId = '15000000-0000-4000-8000-000000000001';
    const familyId = '25000000-0000-4000-8000-000000000001';
    const guardianId = '35000000-0000-4000-8000-000000000001';
    const studentId = '45000000-0000-4000-8000-000000000001';

    await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|rep-1')`, [accountId]);
    await db.query(`INSERT INTO families (id) VALUES ($1)`, [familyId]);
    await db.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', 300)`,
      [guardianId, accountId, familyId],
    );
    await db.query(
      `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
       VALUES ($1, $2, 'Sofia', '2018-01-15', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://sofia')`,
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

    const r1 = await generateStudentReportSnapshot(db, studentId, '2026-09-01', '2026-12-01');
    assert.match(r1.html, /sem valor de certificação oficial/);
    assert.equal(r1.snapshot.contentHashHex.length, 64);

    // Gerar de novo para o mesmo estado e período reutiliza o mesmo snapshot (idempotente)
    const r2 = await generateStudentReportSnapshot(db, studentId, '2026-09-01', '2026-12-01');
    assert.equal(r2.snapshot.id, r1.snapshot.id);
    assert.equal(r2.snapshot.contentHashHex, r1.snapshot.contentHashHex);

    const list = await listStudentReportSnapshots(db, studentId);
    assert.equal(list.length, 1);

    // Endpoints HTTP POST/GET /v1/students/:id/reports
    const server = createApiServer(db);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const headers = {
      'content-type': 'application/json',
      'x-account-id': accountId,
      'x-family-id': familyId,
    };

    try {
      const postRes = await fetch(`${baseUrl}/v1/students/${studentId}/reports`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ periodStart: '2026-09-01', periodEnd: '2026-12-10' }),
      });
      assert.equal(postRes.status, 200);
      const postBody = (await postRes.json()) as GeneratedReportResult;
      assert.match(postBody.html, /Sofia/);

      const getRes = await fetch(`${baseUrl}/v1/students/${studentId}/reports`, { headers });
      assert.equal(getRes.status, 200);
      const getBody = (await getRes.json()) as { snapshots: unknown[] };
      assert.equal(getBody.snapshots.length, 2);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  });
});
