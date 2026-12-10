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
import { handleCreateCalendarEvent, handleGetFamilyPlan } from './family-plan.ts';
import { handleCreateFamily, handleGetFamily } from './onboarding.ts';
import {
  assertStudentInFamily,
  handleCreateGatingOverride,
  handleGetNextItems,
  handleGetStudentSkills,
} from './student-learning.ts';
import {
  handleAckAlert,
  handleGetSyncState,
  handleResolvePlanRun,
  handleSyncEvents,
  type SyncHandlerOptions,
} from './sync.ts';
import {
  ApiHttpError,
  type CreateCalendarEventRequestBody,
  type CreateFamilyRequestBody,
  type CreateGatingOverrideRequestBody,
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

      if (method === 'POST' && path === '/v1/families') {
        const body = await readJsonBody<CreateFamilyRequestBody>(req);
        const out = await handleCreateFamily(db, body);
        sendJson(res, 201, out);
        return;
      }

      const familyMatch = /^\/v1\/families\/([^/]+)$/.exec(path);
      if (method === 'GET' && familyMatch) {
        const familyId = familyMatch[1]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const out = await handleGetFamily(db, auth.familyId);
        sendJson(res, 200, out);
        return;
      }

      const planMatch = /^\/v1\/families\/([^/]+)\/plan$/.exec(path);
      if (method === 'GET' && planMatch) {
        const familyId = planMatch[1]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const referenceDate =
          url.searchParams.get('reference_date') ??
          options.defaultDashboardDate ??
          new Date().toISOString().slice(0, 10);
        const out = await handleGetFamilyPlan(db, auth.familyId, referenceDate);
        sendJson(res, 200, out);
        return;
      }

      const calMatch = /^\/v1\/families\/([^/]+)\/calendar-events$/.exec(path);
      if (method === 'POST' && calMatch) {
        const familyId = calMatch[1]!;
        const auth = await authenticateGuardian(db, req, familyId);
        const body = await readJsonBody<CreateCalendarEventRequestBody>(req);
        const out = await handleCreateCalendarEvent(db, auth.familyId, auth.accountId, body, options);
        sendJson(res, 200, out);
        return;
      }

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
        await assertStudentInFamily(db, studentId, auth.familyId);
        const gradeParam = url.searchParams.get('grade');
        const gradeFilter = gradeParam ? Number(gradeParam) : null;
        const out = await getMilestoneMapForStudent(db, studentId, gradeFilter);
        sendJson(res, 200, out);
        return;
      }

      const skillsMatch = /^\/v1\/students\/([^/]+)\/skills$/.exec(path);
      if (method === 'GET' && skillsMatch) {
        const studentId = skillsMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const out = await handleGetStudentSkills(db, auth.familyId, studentId);
        sendJson(res, 200, out);
        return;
      }

      const nextItemsMatch = /^\/v1\/students\/([^/]+)\/next-items$/.exec(path);
      if (method === 'GET' && nextItemsMatch) {
        const studentId = nextItemsMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const context = url.searchParams.get('context');
        const skillKey = url.searchParams.get('skill_key');
        const limitParam = url.searchParams.get('limit');
        const out = await handleGetNextItems(db, auth.familyId, studentId, {
          context,
          skillKey,
          ...(limitParam ? { limit: Number(limitParam) } : {}),
        });
        sendJson(res, 200, out);
        return;
      }

      const overrideMatch = /^\/v1\/students\/([^/]+)\/gating-overrides$/.exec(path);
      if (method === 'POST' && overrideMatch) {
        const studentId = overrideMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        const body = await readJsonBody<CreateGatingOverrideRequestBody>(req);
        const out = await handleCreateGatingOverride(db, auth.familyId, auth.guardianId, studentId, body);
        sendJson(res, 200, out);
        return;
      }

      const fluencyMatch = /^\/v1\/students\/([^/]+)\/fluency$/.exec(path);
      if (method === 'GET' && fluencyMatch) {
        const studentId = fluencyMatch[1]!;
        const auth = await authenticateGuardian(db, req);
        await assertStudentInFamily(db, studentId, auth.familyId);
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
        await assertStudentInFamily(db, studentId, auth.familyId);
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
