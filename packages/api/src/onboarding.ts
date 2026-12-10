import { createHash, randomUUID } from 'node:crypto';
import { addDaysToDate, planAndPersistFamily } from '../../planner/src/index.ts';
import { runInTransaction, type SqlExecutor } from '../../projector/src/index.ts';
import {
  ApiHttpError,
  type CreateFamilyRequestBody,
  type CreateFamilyResponseBody,
} from './types.ts';

const ALLOWED_ACCESSIBILITY_KEYS = new Set([
  'fontScale',
  'highContrast',
  'audioReadAloud',
  'reducedMotion',
  'dyslexiaFont',
  'captionEnabled',
  'uiTheme',
]);

const CLINICAL_FIELD_PATTERN =
  /diag|cid|clinical|clinic|medic|disorder|laudo|tdah|adhd|tea|autis|dislex|dyslex|syndrome|sindrome|transtorn/i;

function sanitizeAccessibilityPrefs(
  prefs: Record<string, unknown> | undefined,
  studentName: string,
): Record<string, unknown> {
  if (!prefs) return {};
  if (typeof prefs !== 'object' || Array.isArray(prefs)) {
    throw new ApiHttpError(
      400,
      'INVALID_ACCESSIBILITY_PREFS',
      `accessibilityPrefs inválido para ${studentName}`,
    );
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(prefs)) {
    if (CLINICAL_FIELD_PATTERN.test(key) || !ALLOWED_ACCESSIBILITY_KEYS.has(key)) {
      throw new ApiHttpError(
        400,
        'CLINICAL_DATA_FORBIDDEN',
        `Campo '${key}' não permitido em accessibility_prefs (apenas preferências de interface)`,
      );
    }
    clean[key] = value;
  }
  return clean;
}

/**
 * Handles `POST /v1/families`:
 * Creates account, family, primary guardian, students, links, explicit LGPD/ECA consent records
 * (in the same atomic transaction, rejecting if consent is missing), and initial study plan.
 */
export async function handleCreateFamily(
  db: SqlExecutor,
  body: CreateFamilyRequestBody,
): Promise<CreateFamilyResponseBody> {
  if (!body || typeof body !== 'object') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'Corpo da requisição obrigatório');
  }
  if (!body.consent || body.consent.accepted !== true) {
    throw new ApiHttpError(
      400,
      'CONSENT_REQUIRED',
      'Consentimento explícito LGPD/ECA Digital obrigatório antes do cadastro do menor',
    );
  }
  if (
    typeof body.weeklyMediationMinutes !== 'number' ||
    !Number.isInteger(body.weeklyMediationMinutes) ||
    body.weeklyMediationMinutes < 0 ||
    body.weeklyMediationMinutes > 10080
  ) {
    throw new ApiHttpError(
      400,
      'INVALID_MEDIATION_CAPACITY',
      'weeklyMediationMinutes deve ser um inteiro entre 0 e 10080',
    );
  }
  if (!Array.isArray(body.students) || body.students.length === 0) {
    throw new ApiHttpError(400, 'STUDENTS_REQUIRED', 'Informe ao menos um estudante');
  }

  const sanitizedStudents = body.students.map((st, idx) => {
    const name = typeof st.displayName === 'string' ? st.displayName.trim() : '';
    if (!name || name.length > 40) {
      throw new ApiHttpError(
        400,
        'INVALID_STUDENT',
        `Nome inválido para estudante #${idx + 1}`,
      );
    }
    if (!st.birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(st.birthDate)) {
      throw new ApiHttpError(
        400,
        'INVALID_STUDENT',
        `birthDate inválido para ${name} (use YYYY-MM-DD)`,
      );
    }
    if (
      typeof st.gradeLevel !== 'number' ||
      !Number.isInteger(st.gradeLevel) ||
      st.gradeLevel < 1 ||
      st.gradeLevel > 13
    ) {
      throw new ApiHttpError(400, 'INVALID_STUDENT', `gradeLevel inválido para ${name}`);
    }
    if (st.mode !== 'FULL_HOMESCHOOL' && st.mode !== 'SCHOOL_COMPLEMENT') {
      throw new ApiHttpError(400, 'INVALID_STUDENT', `mode inválido para ${name}`);
    }
    return {
      id: randomUUID(),
      displayName: name,
      birthDate: st.birthDate,
      gradeLevel: st.gradeLevel,
      mode: st.mode,
      timezone: st.timezone ?? 'America/Sao_Paulo',
      goalTrack: st.goalTrack ?? 'FOUNDATION',
      accessibilityPrefs: sanitizeAccessibilityPrefs(st.accessibilityPrefs, name),
    };
  });

  const pubRes = await db.query<{ id: string }>(
    `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
  );
  const curriculumVersionId = pubRes.rows[0]?.id;
  if (!curriculumVersionId) {
    throw new ApiHttpError(
      400,
      'NO_PUBLISHED_CURRICULUM',
      'Nenhuma versão de currículo PUBLISHED disponível',
    );
  }

  const accountId = randomUUID();
  const familyId = randomUUID();
  const guardianId = randomUUID();
  const authSubject =
    typeof body.authSubject === 'string' && body.authSubject.trim() !== ''
      ? body.authSubject.trim()
      : `auth|family-${familyId}`;
  const planTier = body.planTier ?? 'FAMILY_STANDARD';
  const policyVersion =
    typeof body.consent.policyVersion === 'string' && body.consent.policyVersion.trim() !== ''
      ? body.consent.policyVersion.trim()
      : '2026.1';
  const scopes =
    Array.isArray(body.consent.scopes) && body.consent.scopes.length > 0
      ? body.consent.scopes
      : (['CORE'] as const);
  const recordedAt = new Date().toISOString();

  await runInTransaction(db, async (tx) => {
    await tx.query(`INSERT INTO accounts (id, auth_subject) VALUES ($1, $2)`, [
      accountId,
      authSubject,
    ]);
    await tx.query(`INSERT INTO families (id, plan_tier) VALUES ($1, $2)`, [familyId, planTier]);
    await tx.query(
      `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
       VALUES ($1, $2, $3, 'PRIMARY', $4)`,
      [guardianId, accountId, familyId, body.weeklyMediationMinutes],
    );

    for (const st of sanitizedStudents) {
      await tx.query(
        `INSERT INTO students (
           id, family_id, display_name, birth_date, grade_level,
           timezone, mode, goal_track, accessibility_prefs, encryption_key_ref
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
        [
          st.id,
          familyId,
          st.displayName,
          st.birthDate,
          st.gradeLevel,
          st.timezone,
          st.mode,
          st.goalTrack,
          JSON.stringify(st.accessibilityPrefs),
          `kms://${st.id}`,
        ],
      );

      await tx.query(
        `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2)`,
        [guardianId, st.id],
      );

      for (const scope of scopes) {
        const evidenceHash = createHash('sha256')
          .update(`${familyId}|${guardianId}|${st.id}|${policyVersion}|${scope}|${recordedAt}`)
          .digest();
        await tx.query(
          `INSERT INTO consent_records (
             guardian_id, student_id, policy_version, scope, action, recorded_at, evidence_hash
           ) VALUES ($1, $2, $3, $4, 'GRANT', $5, $6)`,
          [guardianId, st.id, policyVersion, scope, recordedAt, evidenceHash],
        );
      }

      await tx.query(
        `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
         VALUES ($1, $2, $3)`,
        [st.id, curriculumVersionId, recordedAt],
      );
    }
  });

  // Gera plano inicial para a família recém-criada (sem bloquear cadastro caso falhe por capacidade)
  const today = new Date().toISOString().slice(0, 10);
  const horizonEnd = addDaysToDate(today, 27);
  const dailyMinutesByStudent = new Map<string, Record<number, number>>();
  for (const st of sanitizedStudents) {
    dailyMinutesByStudent.set(st.id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 });
  }
  await planAndPersistFamily(db, {
    familyId,
    horizonStart: today,
    targetEndDate: horizonEnd,
    triggerReason: 'INITIAL',
    dailyMinutesByStudent,
  });

  return {
    accountId,
    familyId,
    guardianId,
    curriculumVersionId,
    consentRecordedAt: recordedAt,
    students: sanitizedStudents.map((st) => ({
      id: st.id,
      displayName: st.displayName,
      birthDate: st.birthDate,
      gradeLevel: st.gradeLevel,
      mode: st.mode,
      timezone: st.timezone,
      goalTrack: st.goalTrack,
    })),
  };
}

/**
 * Handles `GET /v1/families/:familyId`:
 * Returns family metadata, guardians, and registered students.
 */
export async function handleGetFamily(db: SqlExecutor, familyId: string) {
  const famRes = await db.query<{ id: string; plan_tier: string; created_at: Date | string }>(
    `SELECT id, plan_tier, created_at FROM families WHERE id = $1`,
    [familyId],
  );
  const fam = famRes.rows[0];
  if (!fam) {
    throw new ApiHttpError(404, 'FAMILY_NOT_FOUND', `Família ${familyId} não encontrada`);
  }

  const guardiansRes = await db.query<{
    id: string;
    account_id: string;
    role: 'PRIMARY' | 'SECONDARY';
    weekly_mediation_minutes: number;
  }>(
    `SELECT id, account_id, role, weekly_mediation_minutes
     FROM guardians WHERE family_id = $1 ORDER BY role ASC, id ASC`,
    [familyId],
  );

  const studentsRes = await db.query<{
    id: string;
    display_name: string;
    birth_date: string;
    grade_level: number;
    timezone: string;
    mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
    goal_track: 'FOUNDATION' | 'ENEM_SISU' | 'CUSTOM_EXAM';
    accessibility_prefs: Record<string, unknown>;
    curriculum_version_id: string | null;
  }>(
    `SELECT s.id, s.display_name, s.birth_date::text AS birth_date, s.grade_level,
            s.timezone, s.mode, s.goal_track, s.accessibility_prefs,
            scc.curriculum_version_id
     FROM students s
     LEFT JOIN student_current_curriculum scc ON scc.student_id = s.id
     WHERE s.family_id = $1
     ORDER BY s.created_at ASC, s.display_name ASC`,
    [familyId],
  );

  return {
    familyId: fam.id,
    planTier: fam.plan_tier,
    guardians: guardiansRes.rows.map((g) => ({
      id: g.id,
      accountId: g.account_id,
      role: g.role,
      weeklyMediationMinutes: g.weekly_mediation_minutes,
    })),
    students: studentsRes.rows.map((s) => ({
      id: s.id,
      displayName: s.display_name,
      birthDate: s.birth_date,
      gradeLevel: s.grade_level,
      timezone: s.timezone,
      mode: s.mode,
      goalTrack: s.goal_track,
      accessibilityPrefs: s.accessibility_prefs ?? {},
      curriculumVersionId: s.curriculum_version_id,
    })),
  };
}
