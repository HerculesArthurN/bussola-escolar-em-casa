import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  getFluencyHistory,
  getMediationCard,
  getMilestoneMapForStudent,
} from '../../pedagogy/src/index.ts';
import {
  generateStudentReportSnapshot,
  listStudentReportSnapshots,
} from '../../reports/src/index.ts';
import type { SqlExecutor } from '../../projector/src/index.ts';
import { getFamilyDashboard } from './dashboard.ts';
import {
  handleAckAlert,
  handleGetSyncState,
  handleResolvePlanRun,
  handleSyncEvents,
  type SyncHandlerOptions,
} from './sync.ts';
import {
  ApiHttpError,
  type ResolvePlanRunRequestBody,
  type SyncEventsRequestBody,
} from './types.ts';

export interface ApiServerOptions extends SyncHandlerOptions {
  defaultDashboardDate?: string;
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 2 * 1024 * 1024) {
      throw new ApiHttpError(413, 'PAYLOAD_TOO_LARGE', 'Corpo da requisição excede 2 MB');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    throw new ApiHttpError(400, 'EMPTY_BODY', 'Corpo JSON obrigatório');
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ApiHttpError(400, 'INVALID_JSON', 'JSON inválido');
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', Buffer.byteLength(json));
  res.end(json);
}

async function authenticateGuardian(
  db: SqlExecutor,
  req: IncomingMessage,
  targetFamilyId?: string,
): Promise<{ accountId: string; familyId: string; guardianId: string }> {
  const accountIdHeader = req.headers['x-account-id'];
  const familyIdHeader = req.headers['x-family-id'];
  const accountId = Array.isArray(accountIdHeader) ? accountIdHeader[0] : accountIdHeader;
  const headerFamilyId = Array.isArray(familyIdHeader) ? familyIdHeader[0] : familyIdHeader;

  if (!accountId || !headerFamilyId) {
    throw new ApiHttpError(401, 'UNAUTHORIZED', 'Cabeçalhos x-account-id e x-family-id obrigatórios');
  }

  const effectiveFamilyId = targetFamilyId ?? headerFamilyId;
  if (effectiveFamilyId !== headerFamilyId) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso negado a outra família');
  }

  const authRes = await db.query<{ id: string }>(
    `SELECT id FROM guardians WHERE account_id = $1 AND family_id = $2`,
    [accountId, effectiveFamilyId],
  );
  const guardian = authRes.rows[0];
  if (!guardian) {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Conta não vinculada como responsável desta família');
  }

  return {
    accountId,
    familyId: effectiveFamilyId,
    guardianId: guardian.id,
  };
}

/**
 * Pure Node `http` request handler exposing sync, parental dashboard,
 * plan resolution, and alert acknowledgement endpoints.
 */
export function createApiHandler(db: SqlExecutor, options: ApiServerOptions = {}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (method === 'POST' && path === '/v1/sync/events') {
        const auth = await authenticateGuardian(db, req);
        const body = await readJsonBody<SyncEventsRequestBody>(req);
        const out = await handleSyncEvents(db, auth.familyId, body, options);
        sendJson(res, 200, out);
        return;
      }

      if (method === 'GET' && path === '/v1/sync/state') {
        const auth = await authenticateGuardian(db, req);
        const studentId = url.searchParams.get('student_id') ?? '';
        const since = url.searchParams.get('since');
        const out = await handleGetSyncState(db, auth.familyId, studentId, since);
        sendJson(res, 200, out);
        return;
      }

      const dashMatch = /^\/v1\/families\/([^/]+)\/dashboard$/.exec(path);
      if (method === 'GET' && dashMatch) {
        const familyId = dashMatch[1]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const referenceDate =
          url.searchParams.get('reference_date') ??
          options.defaultDashboardDate ??
          new Date().toISOString().slice(0, 10);
        const out = await getFamilyDashboard(db, auth.familyId, { referenceDate });
        sendJson(res, 200, out);
        return;
      }

      const resolveMatch = /^\/v1\/families\/([^/]+)\/plan-runs\/([^/]+)\/resolve$/.exec(path);
      if (method === 'POST' && resolveMatch) {
        const familyId = resolveMatch[1]!;
        const runId = resolveMatch[2]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const body = await readJsonBody<ResolvePlanRunRequestBody>(req);
        const out = await handleResolvePlanRun(db, auth.familyId, runId, body);
        sendJson(res, 200, out);
        return;
      }

      const ackMatch = /^\/v1\/families\/([^/]+)\/alerts\/([^/]+)\/ack$/.exec(path);
      if (method === 'POST' && ackMatch) {
        const familyId = ackMatch[1]!;
        const alertId = ackMatch[2]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const out = await handleAckAlert(db, auth.familyId, alertId);
        sendJson(res, 200, out);
        return;
      }

      const milestoneMatch = /^\/v1\/students\/([^/]+)\/milestones$/.exec(path);
      if (method === 'GET' && milestoneMatch) {
        const studentId = milestoneMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const stCheck = await db.query<{ family_id: string }>(
          `SELECT family_id FROM students WHERE id = $1`,
          [studentId],
        );
        if (!stCheck.rows[0]) {
          throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado');
        }
        if (stCheck.rows[0].family_id !== auth.familyId) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Estudante pertence a outra família');
        }
        const gradeParam = url.searchParams.get('grade');
        const gradeFilter = gradeParam ? Number(gradeParam) : null;
        const out = await getMilestoneMapForStudent(db, studentId, gradeFilter);
        sendJson(res, 200, out);
        return;
      }

      const fluencyMatch = /^\/v1\/students\/([^/]+)\/fluency$/.exec(path);
      if (method === 'GET' && fluencyMatch) {
        const studentId = fluencyMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const stCheck = await db.query<{ family_id: string }>(
          `SELECT family_id FROM students WHERE id = $1`,
          [studentId],
        );
        if (!stCheck.rows[0]) {
          throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado');
        }
        if (stCheck.rows[0].family_id !== auth.familyId) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Estudante pertence a outra família');
        }
        const out = await getFluencyHistory(db, studentId);
        sendJson(res, 200, out);
        return;
      }

      const cardMatch = /^\/v1\/curriculum\/([^/]+)\/mediation-cards\/([^/]+)$/.exec(path);
      if (method === 'GET' && cardMatch) {
        const versionId = cardMatch[1]!;
        const skillKey = decodeURIComponent(cardMatch[2]!);
        await authenticateGuardian(db, req);
        const card = await getMediationCard(db, versionId, skillKey);
        if (!card) {
          throw new ApiHttpError(404, 'CARD_NOT_FOUND', 'Cartão de mediação não encontrado');
        }
        sendJson(res, 200, card);
        return;
      }

      const reportsMatch = /^\/v1\/students\/([^/]+)\/reports$/.exec(path);
      if (reportsMatch && (method === 'GET' || method === 'POST')) {
        const studentId = reportsMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const stCheck = await db.query<{ family_id: string }>(
          `SELECT family_id FROM students WHERE id = $1`,
          [studentId],
        );
        if (!stCheck.rows[0]) {
          throw new ApiHttpError(404, 'STUDENT_NOT_FOUND', 'Estudante não encontrado');
        }
        if (stCheck.rows[0].family_id !== auth.familyId) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Estudante pertence a outra família');
        }
        if (method === 'GET') {
          const list = await listStudentReportSnapshots(db, studentId);
          sendJson(res, 200, { snapshots: list });
          return;
        }
        const body = await readJsonBody<{ periodStart: string; periodEnd: string }>(req);
        if (!body.periodStart || !body.periodEnd) {
          throw new ApiHttpError(400, 'INVALID_REQUEST', 'periodStart e periodEnd obrigatórios');
        }
        const generated = await generateStudentReportSnapshot(
          db,
          studentId,
          body.periodStart,
          body.periodEnd,
        );
        sendJson(res, 200, generated);
        return;
      }

      sendJson(res, 404, { error: 'NOT_FOUND', message: `Rota não encontrada: ${method} ${path}` });
    } catch (err) {
      if (err instanceof ApiHttpError) {
        sendJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Erro interno';
      sendJson(res, 500, { error: 'INTERNAL_ERROR', message });
    }
  };
}

export function createApiServer(db: SqlExecutor, options: ApiServerOptions = {}): http.Server {
  return http.createServer(createApiHandler(db, options));
}
