import assert from 'node:assert/strict';
import http from 'node:http';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { seedPilotRing1Curriculum } from '../../pedagogy/src/index.ts';
import {
  createApiServer,
  createPgPoolExecutor,
  InMemoryKmsProvider,
  runMigrations,
  signJwt,
  withFamilyRlsContext,
  type PgClientLike,
  type PgPoolLike,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = 'test-jwt-secret-key-for-prod-readiness';

async function createMigratedDb() {
  const db = new PGlite();
  const applied = await runMigrations(db, MIGRATIONS_DIR);
  assert.ok(applied.includes('0006_rls_auth_telemetry.sql'));
  await seedPilotRing1Curriculum(db, '1.0.0');
  return db;
}

async function seedTwoFamilies(db: PGlite) {
  const famA = {
    accountId: '10000000-0000-4000-8000-0000000000a1',
    familyId: '20000000-0000-4000-8000-0000000000a1',
    guardianId: '30000000-0000-4000-8000-0000000000a1',
    aliceId: '40000000-0000-4000-8000-0000000000a1',
    brunoId: '40000000-0000-4000-8000-0000000000a2',
    aliceKey: 'kms://test/fam-a/alice',
    brunoKey: 'kms://test/fam-a/bruno',
  };
  const famB = {
    accountId: '10000000-0000-4000-8000-0000000000b1',
    familyId: '20000000-0000-4000-8000-0000000000b1',
    guardianId: '30000000-0000-4000-8000-0000000000b1',
    carlaId: '40000000-0000-4000-8000-0000000000b1',
    carlaKey: 'kms://test/fam-b/carla',
  };

  const cvRes = await db.query<{ id: string }>(
    `SELECT id FROM curriculum_versions WHERE semver = '1.0.0'`,
  );
  const cvId = cvRes.rows[0]!.id;

  await db.query(
    `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|fam-a'), ($2, 'auth|fam-b')`,
    [famA.accountId, famB.accountId],
  );
  await db.query(
    `INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD'), ($2, 'FAMILY_STANDARD')`,
    [famA.familyId, famB.familyId],
  );
  await db.query(
    `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
     VALUES ($1, $2, $3, 'PRIMARY', 420), ($4, $5, $6, 'PRIMARY', 300)`,
    [famA.guardianId, famA.accountId, famA.familyId, famB.guardianId, famB.accountId, famB.familyId],
  );
  await db.query(
    `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
     VALUES
       ($1, $4, 'Alice', '2018-04-12', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', $5),
       ($2, $4, 'Bruno', '2016-07-20', 5, 'America/Sao_Paulo', 'SCHOOL_COMPLEMENT', $6),
       ($3, $7, 'Carla', '2017-01-10', 4, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', $8)`,
    [
      famA.aliceId,
      famA.brunoId,
      famB.carlaId,
      famA.familyId,
      famA.aliceKey,
      famA.brunoKey,
      famB.familyId,
      famB.carlaKey,
    ],
  );
  await db.query(
    `INSERT INTO guardian_student_links (guardian_id, student_id)
     VALUES ($1, $2), ($1, $3), ($4, $5)`,
    [famA.guardianId, famA.aliceId, famA.brunoId, famB.guardianId, famB.carlaId],
  );
  await db.query(
    `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
     VALUES ($1, $4, '2026-09-01T00:00:00Z'), ($2, $4, '2026-09-01T00:00:00Z'), ($3, $4, '2026-09-01T00:00:00Z')`,
    [famA.aliceId, famA.brunoId, famB.carlaId, cvId],
  );

  return { famA, famB, cvId };
}

async function startServer(
  db: PGlite,
  options: { allowDevHeaders?: boolean; kms?: InMemoryKmsProvider } = {},
) {
  const server = createApiServer(db, {
    jwtSecret: JWT_SECRET,
    allowDevHeaders: options.allowDevHeaders ?? false,
    ...(options.kms ? { kms: options.kms } : {}),
    defaultDashboardDate: '2026-12-19',
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res()))),
  };
}

describe('packages/api (prontidão para produção: Postgres adapter, RLS, JWT/PIN, KMS e telemetria)', () => {
  it('runMigrations é idempotente e createPgPoolExecutor gerencia checkout/commit/rollback/release', async () => {
    const db = await createMigratedDb();
    try {
      const secondRun = await runMigrations(db, MIGRATIONS_DIR);
      assert.deepEqual(secondRun, []);
    } finally {
      await db.close();
    }

    const calls: string[] = [];
    let released = 0;
    const mockClient: PgClientLike = {
      async query<T>(sql: string) {
        calls.push(sql);
        return { rows: [] as T[] };
      },
      release() {
        released += 1;
      },
    };
    const mockPool: PgPoolLike = {
      async query<T>(sql: string) {
        calls.push(`pool:${sql}`);
        return { rows: [] as T[] };
      },
      async connect() {
        calls.push('connect');
        return mockClient;
      },
      async end() {
        calls.push('end');
      },
    };

    const exec = createPgPoolExecutor(mockPool);
    await exec.transaction!(async (tx) => {
      await tx.query('SELECT 1');
    });
    assert.deepEqual(calls, ['connect', 'BEGIN', 'SELECT 1', 'COMMIT']);
    assert.equal(released, 1);

    calls.length = 0;
    await assert.rejects(
      () =>
        exec.transaction!(async (tx) => {
          await tx.query('SELECT 2');
          throw new Error('boom');
        }),
      /boom/,
    );
    assert.deepEqual(calls, ['connect', 'BEGIN', 'SELECT 2', 'ROLLBACK']);
    assert.equal(released, 2);
  });

  it('RLS isola estritamente os dados entre Family A e Family B sob ROLE bussola_app', async () => {
    const db = await createMigratedDb();
    try {
      const { famA, famB } = await seedTwoFamilies(db);

      await db.query(
        `INSERT INTO telemetry_events (family_id, student_id, event_name)
         VALUES ($1, $2, 'dashboard_opened'), ($3, $4, 'dashboard_opened')`,
        [famA.familyId, famA.aliceId, famB.familyId, famB.carlaId],
      );
      const runA = '50000000-0000-4000-8000-0000000000a1';
      const runB = '50000000-0000-4000-8000-0000000000b1';
      await db.query(
        `INSERT INTO family_plan_runs (id, family_id, trigger_reason, status, input_watermark)
         VALUES ($1, $2, 'INITIAL', 'OK', 'wm-a'), ($3, $4, 'INITIAL', 'OK', 'wm-b')`,
        [runA, famA.familyId, runB, famB.familyId],
      );
      await db.query(
        `INSERT INTO study_plans (student_id, family_plan_run_id, version, status, horizon_start, target_end_date)
         VALUES ($1, $2, 1, 'ACTIVE', '2026-12-19', '2027-01-19'),
                ($3, $4, 1, 'ACTIVE', '2026-12-19', '2027-01-19')`,
        [famA.aliceId, runA, famB.carlaId, runB],
      );

      const seenByA = await withFamilyRlsContext(
        db,
        famA.familyId,
        async (tx) => {
          const students = await tx.query<{ id: string }>(`SELECT id FROM students ORDER BY id`);
          const telemetry = await tx.query<{ family_id: string }>(`SELECT family_id FROM telemetry_events`);
          const plans = await tx.query<{ student_id: string }>(`SELECT student_id FROM study_plans`);
          return { students: students.rows, telemetry: telemetry.rows, plans: plans.rows };
        },
        { role: 'bussola_app', enforceRole: true },
      );

      assert.deepEqual(
        seenByA.students.map((r) => r.id).sort(),
        [famA.aliceId, famA.brunoId].sort(),
      );
      assert.equal(seenByA.telemetry.length, 1);
      assert.equal(seenByA.telemetry[0]!.family_id, famA.familyId);
      assert.equal(seenByA.plans.length, 1);
      assert.equal(seenByA.plans[0]!.student_id, famA.aliceId);

      const seenByB = await withFamilyRlsContext(
        db,
        famB.familyId,
        async (tx) => {
          const students = await tx.query<{ id: string }>(`SELECT id FROM students ORDER BY id`);
          return students.rows;
        },
        { role: 'bussola_app', enforceRole: true },
      );
      assert.deepEqual(
        seenByB.map((r) => r.id),
        [famB.carlaId],
      );
    } finally {
      await db.close();
    }
  });

  it('JWT, dev headers desabilitados, PIN infantil com lockout, RBAC, exclusão LGPD/KMS e telemetria §9.4', async () => {
    const db = await createMigratedDb();
    const kms = new InMemoryKmsProvider();
    const { baseUrl, close } = await startServer(db, { allowDevHeaders: false, kms });

    try {
      const { famA, famB } = await seedTwoFamilies(db);

      // 1) Dev headers rejeitados quando allowDevHeaders=false
      const devHeaderRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
        headers: { 'x-account-id': famA.accountId, 'x-family-id': famA.familyId },
      });
      assert.equal(devHeaderRes.status, 401);

      // 2) Emissão de JWT do responsável A
      const tokenRes = await fetch(`${baseUrl}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: famA.accountId, familyId: famA.familyId }),
      });
      assert.equal(tokenRes.status, 200);
      const { token: tokenA } = (await tokenRes.json()) as { token: string };
      assert.ok(tokenA);

      // 3) Token inválido e expirado -> 401
      const badTokenRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
        headers: { authorization: 'Bearer invalid.jwt.token' },
      });
      assert.equal(badTokenRes.status, 401);

      const expiredToken = signJwt(
        {
          sub: famA.accountId,
          kind: 'GUARDIAN',
          accountId: famA.accountId,
          familyId: famA.familyId,
          guardianId: famA.guardianId,
          role: 'PRIMARY',
        },
        JWT_SECRET,
        60,
        Math.floor(Date.now() / 1000) - 3600,
      );
      const expRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
        headers: { authorization: `Bearer ${expiredToken}` },
      });
      assert.equal(expRes.status, 401);

      // 4) Cross-family -> 403
      const crossFamRes = await fetch(`${baseUrl}/v1/families/${famB.familyId}/dashboard`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(crossFamRes.status, 403);

      // 5) Dashboard válido com Bearer token (registra telemetria dashboard_opened)
      const dashRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(dashRes.status, 200);

      // 6) PIN infantil + lockout após 5 tentativas + reset + Child JWT RBAC
      const setPinRes = await fetch(`${baseUrl}/v1/students/${famA.aliceId}/pin`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ pin: '1234' }),
      });
      assert.equal(setPinRes.status, 200);

      for (let i = 1; i <= 4; i++) {
        const bad = await fetch(`${baseUrl}/v1/auth/child-pin`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ familyId: famA.familyId, studentId: famA.aliceId, pin: '9999' }),
        });
        assert.equal(bad.status, 401);
      }
      const fifth = await fetch(`${baseUrl}/v1/auth/child-pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: famA.familyId, studentId: famA.aliceId, pin: '9999' }),
      });
      assert.equal(fifth.status, 429);

      // Reconfigurar PIN desbloqueia e permite login
      await fetch(`${baseUrl}/v1/students/${famA.aliceId}/pin`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ pin: '4321' }),
      });
      const childAuthRes = await fetch(`${baseUrl}/v1/auth/child-pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ familyId: famA.familyId, studentId: famA.aliceId, pin: '4321' }),
      });
      assert.equal(childAuthRes.status, 200);
      const { token: aliceToken } = (await childAuthRes.json()) as { token: string };

      // Alice acessa próprios skills e next-items
      const ownSkills = await fetch(`${baseUrl}/v1/students/${famA.aliceId}/skills`, {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      assert.equal(ownSkills.status, 200);

      const ownItems = await fetch(
        `${baseUrl}/v1/students/${famA.aliceId}/next-items?context=PRACTICE&limit=2`,
        { headers: { authorization: `Bearer ${aliceToken}` } },
      );
      assert.equal(ownItems.status, 200);

      // Alice bloqueada em dados do irmão, dashboard, overrides e exclusão
      const siblingSkills = await fetch(`${baseUrl}/v1/students/${famA.brunoId}/skills`, {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      assert.equal(siblingSkills.status, 403);

      const childDash = await fetch(`${baseUrl}/v1/families/${famA.familyId}/dashboard`, {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      assert.equal(childDash.status, 403);

      const childOverride = await fetch(
        `${baseUrl}/v1/students/${famA.aliceId}/gating-overrides`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${aliceToken}`,
          },
          body: JSON.stringify({ skillKey: 'MAT.EF01.NUM.CONTAGEM', reason: 'teste' }),
        },
      );
      assert.equal(childOverride.status, 403);

      const childDelete = await fetch(`${baseUrl}/v1/students/${famA.aliceId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      assert.equal(childDelete.status, 403);

      // 7) Telemetria cliente + rejeição de evento inválido + calendário
      const telOk = await fetch(`${baseUrl}/v1/telemetry/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          eventName: 'action_clicked',
          studentId: famA.aliceId,
          properties: { action: 'export_pdf' },
        }),
      });
      assert.equal(telOk.status, 201);

      const rumOk = await fetch(`${baseUrl}/v1/telemetry/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({
          eventName: 'rum_metric',
          properties: { metric: 'node_load_ms', value: 420 },
        }),
      });
      assert.equal(rumOk.status, 201);

      const telBad = await fetch(`${baseUrl}/v1/telemetry/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ eventName: 'evento_invalido' }),
      });
      assert.equal(telBad.status, 400);

      const calRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/calendar-events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          action: 'ADD',
          kind: 'DAY_OFF',
          dateFrom: '2026-12-25',
          dateTo: '2026-12-25',
        }),
      });
      assert.equal(calRes.status, 200);

      const sumRes = await fetch(`${baseUrl}/v1/families/${famA.familyId}/telemetry/summary`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(sumRes.status, 200);
      const summary = (await sumRes.json()) as {
        totalEvents: number;
        countsByEvent: Record<string, number>;
      };
      assert.ok(summary.countsByEvent['dashboard_opened']! >= 1);
      assert.ok(summary.countsByEvent['action_clicked']! >= 1);
      assert.ok(summary.countsByEvent['rum_metric']! >= 1);
      assert.ok(summary.countsByEvent['day_off_declared']! >= 1);

      // 8) Exclusão LGPD + KMS Crypto-Shredding
      const delRes = await fetch(`${baseUrl}/v1/students/${famA.brunoId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(delRes.status, 200);
      const delBody = (await delRes.json()) as {
        erased: boolean;
        keyRef: string;
        keyDestroyed: boolean;
      };
      assert.equal(delBody.erased, true);
      assert.equal(delBody.keyDestroyed, true);
      assert.equal(await kms.isKeyDestroyed(famA.brunoKey), true);

      const erasureLog = await db.query<{ family_id: string }>(
        `SELECT family_id FROM erasure_log WHERE family_id = $1`,
        [famA.familyId],
      );
      assert.equal(erasureLog.rows.length, 1);

      const auditLog = await db.query<{ action: string }>(
        `SELECT action FROM minor_access_audit_log WHERE family_id = $1`,
        [famA.familyId],
      );
      assert.ok(auditLog.rows.some((r) => r.action === 'ERASE_STUDENT_LGPD'));
      assert.ok(auditLog.rows.some((r) => r.action === 'READ_SKILLS'));
    } finally {
      await close();
      await db.close();
    }
  });
});
