import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, relative, resolve } from 'node:path';
import { seedPilotRing1Curriculum } from '../../pedagogy/src/index.ts';
import { planAndPersistFamily } from '../../planner/src/index.ts';
import { issueGuardianToken } from './auth.ts';
import { createDatabaseExecutorFromEnv, runMigrations } from './db-adapter.ts';
import { createApiHandler } from './server.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const WEB_DIR = resolve(ROOT, 'apps/web');
const MIGRATIONS_DIR = resolve(ROOT, 'db/migrations');
const JWT_SECRET = process.env['JWT_SECRET'] ?? 'bussola-dev-jwt-secret';

async function bootstrapDemo() {
  const managed = await createDatabaseExecutorFromEnv();
  const db = managed.db;
  await runMigrations(db, MIGRATIONS_DIR);

  const seed = await seedPilotRing1Curriculum(db, '1.0.0', { includeRing2: true });

  const accountId = '14000000-0000-4000-8000-000000000001';
  const familyId = '24000000-0000-4000-8000-000000000001';
  const guardianId = '34000000-0000-4000-8000-000000000001';
  const aliceId = '44000000-0000-4000-8000-000000000001';
  const brunoId = '44000000-0000-4000-8000-000000000002';

  if (managed.kind === 'pglite') {
    await db.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|demo-parent')`, [accountId]);
    await db.query(`INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD')`, [familyId]);
    await db.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', 420)`,
      [guardianId, accountId, familyId],
    );
    await db.query(
      `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
       VALUES
         ($1, $3, 'Alice', '2018-04-12', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://demo-alice'),
         ($2, $3, 'Bruno', '2016-07-20', 5, 'America/Sao_Paulo', 'SCHOOL_COMPLEMENT', 'kms://demo-bruno')`,
      [aliceId, brunoId, familyId],
    );
    await db.query(
      `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2), ($1, $3)`,
      [guardianId, aliceId, brunoId],
    );
    await db.query(
      `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
       VALUES ($1, $3, '2026-09-01T00:00:00Z'), ($2, $3, '2026-09-01T00:00:00Z')`,
      [aliceId, brunoId, seed.curriculumVersionId],
    );

    const today = new Date().toISOString().slice(0, 10);
    const horizonEnd = new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10);

    await planAndPersistFamily(db, {
      familyId,
      horizonStart: today,
      targetEndDate: horizonEnd,
      triggerReason: 'INITIAL',
      dailyMinutesByStudent: new Map([
        [aliceId, { 1: 90, 2: 90, 3: 90, 4: 90, 5: 90 }],
        [brunoId, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
      ]),
    });
  }

  const today = new Date().toISOString().slice(0, 10);
  const auth = await issueGuardianToken(db, {
    accountId,
    familyId,
    jwtSecret: JWT_SECRET,
    expiresInSeconds: 86_400,
  }).catch(() => null);

  return {
    db,
    kind: managed.kind,
    bootstrap: {
      accountId,
      familyId,
      guardianId,
      curriculumVersionId: seed.curriculumVersionId,
      referenceDate: today,
      token: auth?.token ?? null,
      students: [
        { id: aliceId, displayName: 'Alice', gradeLevel: 3 },
        { id: brunoId, displayName: 'Bruno', gradeLevel: 5 },
      ],
    },
  };
}

const PORT = Number(process.env['PORT'] ?? 3000);
const { db, kind, bootstrap } = await bootstrapDemo();
const apiHandler = createApiHandler(db, {
  defaultDashboardDate: bootstrap.referenceDate,
  jwtSecret: JWT_SECRET,
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/v1/dev/bootstrap') {
    const body = JSON.stringify(bootstrap);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
    return;
  }
  if (req.method === 'GET' && !url.pathname.startsWith('/v1/')) {
    const relPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const filePath = resolve(WEB_DIR, relPath);
    const relFromWeb = relative(WEB_DIR, filePath);
    if (!relFromWeb.startsWith('..') && existsSync(filePath) && statSync(filePath).isFile()) {
      const ext = extname(filePath).toLowerCase();
      const mime =
        ext === '.html'
          ? 'text/html; charset=utf-8'
          : ext === '.css'
            ? 'text/css; charset=utf-8'
            : ext === '.js'
              ? 'application/javascript; charset=utf-8'
              : ext === '.json'
                ? 'application/json; charset=utf-8'
                : 'application/octet-stream';
      res.writeHead(200, { 'content-type': mime });
      res.end(readFileSync(filePath));
      return;
    }
  }
  await apiHandler(req, res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Bússola Acadêmica (${kind}) rodando em http://127.0.0.1:${PORT}`);
});
