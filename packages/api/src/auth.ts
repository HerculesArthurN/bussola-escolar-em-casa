import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { SqlExecutor } from '../../projector/src/index.ts';
import { ApiHttpError } from './types.ts';

export interface GuardianTokenClaims {
  sub: string;
  kind: 'GUARDIAN';
  accountId: string;
  familyId: string;
  guardianId: string;
  role: 'PRIMARY' | 'SECONDARY';
  iat: number;
  exp: number;
}

export interface ChildTokenClaims {
  sub: string;
  kind: 'CHILD';
  familyId: string;
  studentId: string;
  role: 'CHILD';
  iat: number;
  exp: number;
}

export interface TutorTokenClaims {
  sub: string;
  kind: 'TUTOR';
  accountId: string;
  familyId: string;
  studentId: string;
  grantId: string;
  subjects: string[];
  role: 'TUTOR';
  iat: number;
  exp: number;
}

export type TokenClaims = GuardianTokenClaims | ChildTokenClaims | TutorTokenClaims;

export interface GuardianAuthContext {
  kind: 'GUARDIAN';
  accountId: string;
  familyId: string;
  guardianId: string;
  role: 'PRIMARY' | 'SECONDARY';
}

export interface ChildAuthContext {
  kind: 'CHILD';
  familyId: string;
  studentId: string;
  role: 'CHILD';
}

export interface TutorAuthContext {
  kind: 'TUTOR';
  accountId: string;
  familyId: string;
  studentId: string;
  grantId: string;
  subjects: string[];
  role: 'TUTOR';
}

export type AuthContext = GuardianAuthContext | ChildAuthContext | TutorAuthContext;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

export function signJwt(
  claims:
    | Omit<GuardianTokenClaims, 'iat' | 'exp'>
    | Omit<ChildTokenClaims, 'iat' | 'exp'>
    | Omit<TutorTokenClaims, 'iat' | 'exp'>,
  secret: string,
  expiresInSeconds = 3600,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadObj: TokenClaims = {
    ...claims,
    iat: nowSec,
    exp: nowSec + expiresInSeconds,
  } as TokenClaims;
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const data = `${header}.${payload}`;
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyJwt(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): TokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new ApiHttpError(401, 'INVALID_TOKEN', 'Token JWT malformado');
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const data = `${headerB64}.${payloadB64}`;
  const expectedSig = createHmac('sha256', secret).update(data).digest();
  let actualSig: Buffer;
  try {
    actualSig = base64UrlDecode(sigB64);
  } catch {
    throw new ApiHttpError(401, 'INVALID_TOKEN', 'Assinatura JWT inválida');
  }
  if (expectedSig.length !== actualSig.length || !timingSafeEqual(expectedSig, actualSig)) {
    throw new ApiHttpError(401, 'INVALID_TOKEN', 'Assinatura JWT inválida');
  }

  let claims: TokenClaims;
  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as { alg?: string };
    if (header.alg !== 'HS256') {
      throw new Error('unsupported alg');
    }
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as TokenClaims;
  } catch {
    throw new ApiHttpError(401, 'INVALID_TOKEN', 'Payload JWT inválido');
  }

  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    throw new ApiHttpError(401, 'TOKEN_EXPIRED', 'Token JWT expirado');
  }
  if (claims.kind !== 'GUARDIAN' && claims.kind !== 'CHILD' && claims.kind !== 'TUTOR') {
    throw new ApiHttpError(401, 'INVALID_TOKEN', 'Tipo de token desconhecido');
  }
  return claims;
}

const PIN_PATTERN = /^\d{4,6}$/;
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

export function hashPin(pin: string): string {
  if (!PIN_PATTERN.test(pin)) {
    throw new ApiHttpError(400, 'INVALID_PIN_FORMAT', 'O PIN infantil deve ter de 4 a 6 dígitos numéricos');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  if (!PIN_PATTERN.test(pin)) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = scryptSync(pin, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function setStudentPin(
  db: SqlExecutor,
  familyId: string,
  studentId: string,
  pin: string,
): Promise<{ studentId: string; updated: boolean }> {
  const stRes = await db.query<{ id: string }>(
    `SELECT id FROM students WHERE id = $1 AND family_id = $2`,
    [studentId, familyId],
  );
  if (!stRes.rows[0]) {
    throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado nesta família');
  }
  const pinHash = hashPin(pin);
  await db.query(
    `INSERT INTO student_pins (student_id, family_id, pin_hash, failed_attempts, locked_until, updated_at)
     VALUES ($1, $2, $3, 0, NULL, now())
     ON CONFLICT (student_id) DO UPDATE
       SET pin_hash = EXCLUDED.pin_hash,
           failed_attempts = 0,
           locked_until = NULL,
           updated_at = now()`,
    [studentId, familyId, pinHash],
  );
  return { studentId, updated: true };
}

export async function authenticateChildPin(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    pin: string;
    jwtSecret: string;
    now?: Date;
    expiresInSeconds?: number;
  },
): Promise<{ token: string; studentId: string; familyId: string; role: 'CHILD'; expiresIn: number }> {
  const now = input.now ?? new Date();
  const expiresIn = input.expiresInSeconds ?? 3600;

  if (!input.familyId || !input.studentId || typeof input.pin !== 'string') {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'familyId, studentId e pin obrigatórios');
  }

  const pinRes = await db.query<{
    pin_hash: string;
    failed_attempts: number;
    locked_until: Date | string | null;
  }>(
    `SELECT pin_hash, failed_attempts, locked_until
     FROM student_pins
     WHERE student_id = $1 AND family_id = $2`,
    [input.studentId, input.familyId],
  );

  const row = pinRes.rows[0];
  if (!row) {
    throw new ApiHttpError(401, 'INVALID_PIN', 'PIN não configurado ou inválido');
  }

  if (row.locked_until) {
    const lockedUntil = row.locked_until instanceof Date ? row.locked_until : new Date(row.locked_until);
    if (lockedUntil.getTime() > now.getTime()) {
      throw new ApiHttpError(
        429,
        'PIN_LOCKED',
        `PIN temporariamente bloqueado até ${lockedUntil.toISOString()}`,
      );
    }
  }

  if (!verifyPin(input.pin, row.pin_hash)) {
    const nextAttempts = row.failed_attempts + 1;
    const lockedUntil =
      nextAttempts >= MAX_PIN_ATTEMPTS ? new Date(now.getTime() + PIN_LOCK_MS).toISOString() : null;
    await db.query(
      `UPDATE student_pins
       SET failed_attempts = $2,
           locked_until = $3::timestamptz,
           updated_at = now()
       WHERE student_id = $1`,
      [input.studentId, nextAttempts, lockedUntil],
    );
    if (lockedUntil) {
      throw new ApiHttpError(
        429,
        'PIN_LOCKED',
        `PIN bloqueado por 15 minutos após ${MAX_PIN_ATTEMPTS} tentativas inválidas`,
      );
    }
    throw new ApiHttpError(401, 'INVALID_PIN', 'PIN inválido');
  }

  await db.query(
    `UPDATE student_pins
     SET failed_attempts = 0, locked_until = NULL, updated_at = now()
     WHERE student_id = $1`,
    [input.studentId],
  );

  const nowSec = Math.floor(now.getTime() / 1000);
  const token = signJwt(
    {
      sub: input.studentId,
      kind: 'CHILD',
      familyId: input.familyId,
      studentId: input.studentId,
      role: 'CHILD',
    },
    input.jwtSecret,
    expiresIn,
    nowSec,
  );

  return {
    token,
    studentId: input.studentId,
    familyId: input.familyId,
    role: 'CHILD',
    expiresIn,
  };
}

export async function issueGuardianToken(
  db: SqlExecutor,
  input: {
    authSubject?: string;
    accountId?: string;
    familyId: string;
    jwtSecret: string;
    expiresInSeconds?: number;
    nowSec?: number;
  },
): Promise<{
  token: string;
  accountId: string;
  familyId: string;
  guardianId: string;
  role: 'PRIMARY' | 'SECONDARY';
  expiresIn: number;
}> {
  if (!input.familyId || (!input.accountId && !input.authSubject)) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'familyId e (accountId ou authSubject) obrigatórios');
  }

  const res = input.accountId
    ? await db.query<{ id: string; account_id: string; role: 'PRIMARY' | 'SECONDARY' }>(
        `SELECT g.id, g.account_id, g.role
         FROM guardians g
         WHERE g.account_id = $1 AND g.family_id = $2`,
        [input.accountId, input.familyId],
      )
    : await db.query<{ id: string; account_id: string; role: 'PRIMARY' | 'SECONDARY' }>(
        `SELECT g.id, g.account_id, g.role
         FROM guardians g
         JOIN accounts a ON a.id = g.account_id
         WHERE a.auth_subject = $1 AND g.family_id = $2`,
        [input.authSubject, input.familyId],
      );

  const guardian = res.rows[0];
  if (!guardian) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Conta não vinculada como responsável desta família');
  }

  const expiresIn = input.expiresInSeconds ?? 3600;
  const token = signJwt(
    {
      sub: guardian.account_id,
      kind: 'GUARDIAN',
      accountId: guardian.account_id,
      familyId: input.familyId,
      guardianId: guardian.id,
      role: guardian.role,
    },
    input.jwtSecret,
    expiresIn,
    input.nowSec,
  );

  return {
    token,
    accountId: guardian.account_id,
    familyId: input.familyId,
    guardianId: guardian.id,
    role: guardian.role,
    expiresIn,
  };
}

export async function issueTutorToken(
  db: SqlExecutor,
  input: {
    authSubject: string;
    studentId: string;
    jwtSecret: string;
    expiresInSeconds?: number;
    nowSec?: number;
  },
): Promise<{
  token: string;
  accountId: string;
  familyId: string;
  studentId: string;
  grantId: string;
  subjects: string[];
  role: 'TUTOR';
  expiresIn: number;
}> {
  if (!input.authSubject || !input.studentId) {
    throw new ApiHttpError(400, 'INVALID_REQUEST', 'authSubject e studentId obrigatórios');
  }
  const res = await db.query<{
    id: string;
    tutor_account_id: string;
    family_id: string;
    student_id: string;
    subjects: string[];
  }>(
    `SELECT tg.id, tg.tutor_account_id, s.family_id, tg.student_id, tg.subjects
     FROM tutor_grants tg
     JOIN accounts a ON a.id = tg.tutor_account_id
     JOIN students s ON s.id = tg.student_id
     WHERE a.auth_subject = $1
       AND tg.student_id = $2
       AND tg.revoked_at IS NULL
       AND tg.expires_at > now()
     ORDER BY tg.created_at DESC
     LIMIT 1`,
    [input.authSubject, input.studentId],
  );
  const grant = res.rows[0];
  if (!grant) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Nenhum convite de tutor ativo encontrado para este estudante');
  }
  const expiresIn = input.expiresInSeconds ?? 3600;
  const token = signJwt(
    {
      sub: grant.tutor_account_id,
      kind: 'TUTOR',
      accountId: grant.tutor_account_id,
      familyId: grant.family_id,
      studentId: grant.student_id,
      grantId: grant.id,
      subjects: grant.subjects,
      role: 'TUTOR',
    },
    input.jwtSecret,
    expiresIn,
    input.nowSec,
  );
  return {
    token,
    accountId: grant.tutor_account_id,
    familyId: grant.family_id,
    studentId: grant.student_id,
    grantId: grant.id,
    subjects: grant.subjects,
    role: 'TUTOR',
    expiresIn,
  };
}

export interface AuthenticateRequestOptions {
  jwtSecret: string;
  allowDevHeaders: boolean;
  targetFamilyId?: string;
  allowChildForStudentId?: string;
  allowChildAnyStudentInSelf?: boolean;
  allowTutorForStudentId?: string;
  allowTutorReadLibrary?: boolean;
}

export async function authenticateRequest(
  db: SqlExecutor,
  req: IncomingMessage,
  options: AuthenticateRequestOptions,
): Promise<AuthContext> {
  const authHeaderRaw = req.headers['authorization'];
  const authHeader = Array.isArray(authHeaderRaw) ? authHeaderRaw[0] : authHeaderRaw;

  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const claims = verifyJwt(token, options.jwtSecret);

    if (claims.kind === 'CHILD') {
      if (options.targetFamilyId && options.targetFamilyId !== claims.familyId) {
        throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso negado a outra família');
      }
      const allowedByStudent =
        Boolean(options.allowChildForStudentId) &&
        options.allowChildForStudentId === claims.studentId;
      if (!allowedByStudent && !options.allowChildAnyStudentInSelf) {
        throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso restrito ao responsável');
      }
      return {
        kind: 'CHILD',
        familyId: claims.familyId,
        studentId: claims.studentId,
        role: 'CHILD',
      };
    }

    if (claims.kind === 'TUTOR') {
      if (options.targetFamilyId && options.targetFamilyId !== claims.familyId) {
        throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso negado a outra família');
      }
      const allowedByStudent =
        Boolean(options.allowTutorForStudentId) &&
        options.allowTutorForStudentId === claims.studentId;
      if (!allowedByStudent && !options.allowTutorReadLibrary) {
        throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso não permitido para tutor convidado');
      }
      const grantRes = await db.query<{ subjects: string[] }>(
        `SELECT subjects FROM tutor_grants
         WHERE id = $1
           AND tutor_account_id = $2
           AND student_id = $3
           AND revoked_at IS NULL
           AND expires_at > now()`,
        [claims.grantId, claims.accountId, claims.studentId],
      );
      const activeGrant = grantRes.rows[0];
      if (!activeGrant) {
        throw new ApiHttpError(403, 'TUTOR_GRANT_REVOKED', 'Acesso de tutor revogado ou expirado');
      }
      return {
        kind: 'TUTOR',
        accountId: claims.accountId,
        familyId: claims.familyId,
        studentId: claims.studentId,
        grantId: claims.grantId,
        subjects: activeGrant.subjects,
        role: 'TUTOR',
      };
    }

    const effectiveFamilyId = options.targetFamilyId ?? claims.familyId;
    if (effectiveFamilyId !== claims.familyId) {
      throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso negado a outra família');
    }

    const authRes = await db.query<{ id: string; role: 'PRIMARY' | 'SECONDARY' }>(
      `SELECT id, role FROM guardians WHERE account_id = $1 AND family_id = $2`,
      [claims.accountId, effectiveFamilyId],
    );
    const guardian = authRes.rows[0];
    if (!guardian) {
      throw new ApiHttpError(403, 'FORBIDDEN', 'Conta não vinculada como responsável desta família');
    }

    return {
      kind: 'GUARDIAN',
      accountId: claims.accountId,
      familyId: effectiveFamilyId,
      guardianId: guardian.id,
      role: guardian.role,
    };
  }

  if (!options.allowDevHeaders) {
    throw new ApiHttpError(401, 'UNAUTHORIZED', 'Token Bearer obrigatório');
  }

  const accountIdHeader = req.headers['x-account-id'];
  const familyIdHeader = req.headers['x-family-id'];
  const accountId = Array.isArray(accountIdHeader) ? accountIdHeader[0] : accountIdHeader;
  const headerFamilyId = Array.isArray(familyIdHeader) ? familyIdHeader[0] : familyIdHeader;

  if (!accountId || !headerFamilyId) {
    throw new ApiHttpError(401, 'UNAUTHORIZED', 'Cabeçalhos x-account-id e x-family-id ou Bearer token obrigatórios');
  }

  const effectiveFamilyId = options.targetFamilyId ?? headerFamilyId;
  if (effectiveFamilyId !== headerFamilyId) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso negado a outra família');
  }

  const authRes = await db.query<{ id: string; role: 'PRIMARY' | 'SECONDARY' }>(
    `SELECT id, role FROM guardians WHERE account_id = $1 AND family_id = $2`,
    [accountId, effectiveFamilyId],
  );
  const guardian = authRes.rows[0];
  if (!guardian) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Conta não vinculada como responsável desta família');
  }

  return {
    kind: 'GUARDIAN',
    accountId,
    familyId: effectiveFamilyId,
    guardianId: guardian.id,
    role: guardian.role,
  };
}
