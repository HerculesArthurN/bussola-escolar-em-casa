import type { SqlExecutor } from '../../projector/src/index.ts';
import { ApiHttpError } from './types.ts';

export interface TutorGrantRecord {
  id: string;
  tutorAccountId: string;
  tutorAuthSubject: string;
  studentId: string;
  subjects: string[];
  grantedByGuardianId: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  active: boolean;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export async function grantTutorAccess(
  db: SqlExecutor,
  input: {
    familyId: string;
    guardianId: string;
    studentId: string;
    tutorAuthSubject: string;
    subjects: string[];
    expiresInDays?: number;
  },
): Promise<TutorGrantRecord> {
  const subjectClean = (input.tutorAuthSubject ?? '').trim();
  if (!subjectClean) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'tutorAuthSubject obrigatório');
  }
  const subjects = Array.isArray(input.subjects)
    ? [...new Set(input.subjects.map((s) => String(s).trim().toUpperCase()).filter(Boolean))]
    : [];
  if (subjects.length === 0) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'Informe ao menos uma disciplina');
  }
  const stRes = await db.query<{ id: string }>(
    `SELECT id FROM students WHERE id = $1 AND family_id = $2`,
    [input.studentId, input.familyId],
  );
  if (!stRes.rows[0]) {
    throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado nesta família');
  }

  let accRes = await db.query<{ id: string }>(
    `SELECT id FROM accounts WHERE auth_subject = $1`,
    [subjectClean],
  );
  if (!accRes.rows[0]) {
    accRes = await db.query<{ id: string }>(
      `INSERT INTO accounts (auth_subject) VALUES ($1) RETURNING id`,
      [subjectClean],
    );
  }
  const tutorAccountId = accRes.rows[0]!.id;
  const days = Math.max(1, Math.min(365, Math.round(input.expiresInDays ?? 30)));
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();

  const ins = await db.query<{
    id: string;
    tutor_account_id: string;
    student_id: string;
    subjects: string[];
    granted_by_guardian_id: string;
    expires_at: Date | string;
    revoked_at: Date | string | null;
    created_at: Date | string;
  }>(
    `INSERT INTO tutor_grants (
       tutor_account_id, student_id, subjects, granted_by_guardian_id, expires_at
     ) VALUES ($1, $2, $3, $4, $5::timestamptz)
     RETURNING id, tutor_account_id, student_id, subjects, granted_by_guardian_id,
               expires_at, revoked_at, created_at`,
    [tutorAccountId, input.studentId, subjects, input.guardianId, expiresAt],
  );
  const r = ins.rows[0]!;
  return {
    id: r.id,
    tutorAccountId: r.tutor_account_id,
    tutorAuthSubject: subjectClean,
    studentId: r.student_id,
    subjects: r.subjects,
    grantedByGuardianId: r.granted_by_guardian_id,
    expiresAt: toIso(r.expires_at),
    revokedAt: r.revoked_at ? toIso(r.revoked_at) : null,
    createdAt: toIso(r.created_at),
    active: true,
  };
}

export async function listStudentTutors(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
): Promise<TutorGrantRecord[]> {
  const res = await db.query<{
    id: string;
    tutor_account_id: string;
    auth_subject: string;
    student_id: string;
    subjects: string[];
    granted_by_guardian_id: string;
    expires_at: Date | string;
    revoked_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT tg.id, tg.tutor_account_id, a.auth_subject, tg.student_id, tg.subjects,
            tg.granted_by_guardian_id, tg.expires_at, tg.revoked_at, tg.created_at
     FROM tutor_grants tg
     JOIN accounts a ON a.id = tg.tutor_account_id
     JOIN students s ON s.id = tg.student_id
     WHERE tg.student_id = $1 AND s.family_id = $2
     ORDER BY tg.created_at DESC`,
    [studentId, familyId],
  );
  const nowMs = Date.now();
  return res.rows.map((r) => {
    const expIso = toIso(r.expires_at);
    const revIso = r.revoked_at ? toIso(r.revoked_at) : null;
    return {
      id: r.id,
      tutorAccountId: r.tutor_account_id,
      tutorAuthSubject: r.auth_subject,
      studentId: r.student_id,
      subjects: r.subjects,
      grantedByGuardianId: r.granted_by_guardian_id,
      expiresAt: expIso,
      revokedAt: revIso,
      createdAt: toIso(r.created_at),
      active: !revIso && Date.parse(expIso) > nowMs,
    };
  });
}

export async function revokeTutorGrant(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
  grantId: string,
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `UPDATE tutor_grants tg
     SET revoked_at = now()
     FROM students s
     WHERE tg.id = $1
       AND tg.student_id = $2
       AND s.id = tg.student_id
       AND s.family_id = $3
       AND tg.revoked_at IS NULL
     RETURNING tg.id`,
    [grantId, studentId, familyId],
  );
  return res.rows.length > 0;
}
