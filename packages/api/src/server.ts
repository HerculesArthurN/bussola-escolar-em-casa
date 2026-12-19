import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  addRing3LogEntry,
  ARGUMENTATIVE_WRITING_PROMPTS,
  computeStudentExamBandEstimate,
  confirmSimulationErrorCategory,
  createAssistedEnemEvaluation,
  createFamilyLearningMaterial,
  createRing3Project,
  deleteFamilyLearningMaterial,
  evaluateWritingSubmission,
  generateAdaptiveReinforcementList,
  getFluencyHistory,
  getLearningMaterialById,
  getMediationCard,
  getMilestoneMapForStudent,
  listEnemEssayEvaluations,
  listExamProfiles,
  listLearningMaterials,
  listRing3Projects,
  listStudentSimulations,
  listStudentWritingSubmissions,
  reviewEnemEssayHuman,
  saveExamProfile,
  SISU_COURSE_PRESETS,
  startSimulation,
  submitArgumentativeWriting,
  submitSimulation,
} from '../../pedagogy/src/index.ts';
import {
  generateStudentReportSnapshot,
  listStudentReportSnapshots,
} from '../../reports/src/index.ts';
import type { SqlExecutor } from '../../projector/src/index.ts';
import {
  authenticateChildPin,
  authenticateRequest,
  issueGuardianToken,
  issueTutorToken,
  setStudentPin,
  type AuthContext,
  type GuardianAuthContext,
} from './auth.ts';
import {
  grantTutorAccess,
  listStudentTutors,
  revokeTutorGrant,
} from './tutors.ts';
import { getFamilyDashboard } from './dashboard.ts';
import { handleCreateCalendarEvent, handleGetFamilyPlan } from './family-plan.ts';
import {
  eraseStudentWithCryptoShredding,
  InMemoryKmsProvider,
  type KmsProvider,
} from './kms.ts';
import { handleCreateFamily, handleGetFamily } from './onboarding.ts';
import {
  assertStudentInFamily,
  handleCreateGatingOverride,
  handleGetNextItems,
  handleGetStudentLesson,
  handleGetStudentSkills,
  handleUpsertStudentLessonNote,
} from './student-learning.ts';
import {
  handleAckAlert,
  handleGetSyncState,
  handleResolvePlanRun,
  handleSyncEvents,
  type SyncHandlerOptions,
} from './sync.ts';
import {
  getFamilyTelemetrySummary,
  recordMinorAccess,
  recordTelemetryEvent,
  type TelemetryEventName,
} from './telemetry.ts';
import {
  ApiHttpError,
  type AddRing3LogRequestBody,
  type ChildPinAuthRequestBody,
  type ClassifySimulationErrorRequestBody,
  type CreateCalendarEventRequestBody,
  type CreateEnemEssayRequestBody,
  type CreateFamilyRequestBody,
  type CreateGatingOverrideRequestBody,
  type CreateLearningMaterialRequestBody,
  type CreateRing3ProjectRequestBody,
  type EvaluateWritingRequestBody,
  type GrantTutorRequestBody,
  type HumanReviewEnemEssayRequestBody,
  type IssueTokenRequestBody,
  type IssueTutorTokenRequestBody,
  type ResolvePlanRunRequestBody,
  type SaveExamProfileRequestBody,
  type SetStudentPinRequestBody,
  type StartSimulationRequestBody,
  type SubmitSimulationRequestBody,
  type SubmitWritingRequestBody,
  type SyncEventsRequestBody,
  type TelemetryEventRequestBody,
  type UpsertLessonNoteRequestBody,
} from './types.ts';

export interface ApiServerOptions extends SyncHandlerOptions {
  defaultDashboardDate?: string;
  jwtSecret?: string;
  allowDevHeaders?: boolean;
  kms?: KmsProvider;
}

const DEFAULT_DEV_JWT_SECRET = 'bussola-dev-jwt-secret';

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

function requireGuardian(auth: AuthContext): GuardianAuthContext {
  if (auth.kind !== 'GUARDIAN') {
    throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso restrito ao responsável');
  }
  return auth;
}

/**
 * Pure Node `http` request handler exposing sync, parental dashboard,
 * plan resolution, alert acknowledgement, JWT/PIN auth, LGPD erasure, and telemetry endpoints.
 */
export function createApiHandler(db: SqlExecutor, options: ApiServerOptions = {}) {
  const jwtSecret = options.jwtSecret ?? process.env['JWT_SECRET'] ?? DEFAULT_DEV_JWT_SECRET;
  const allowDevHeaders =
    options.allowDevHeaders ?? process.env['BUSSOLA_ALLOW_DEV_HEADERS'] !== 'false';
  const kms = options.kms ?? new InMemoryKmsProvider();

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (method === 'POST' && path === '/v1/auth/token') {
        const body = await readJsonBody<IssueTokenRequestBody>(req);
        const out = await issueGuardianToken(db, {
          ...(body.authSubject !== undefined ? { authSubject: body.authSubject } : {}),
          ...(body.accountId !== undefined ? { accountId: body.accountId } : {}),
          familyId: body.familyId,
          jwtSecret,
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/child-pin') {
        const body = await readJsonBody<ChildPinAuthRequestBody>(req);
        const out = await authenticateChildPin(db, {
          familyId: body.familyId,
          studentId: body.studentId,
          pin: body.pin,
          jwtSecret,
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/tutor-token') {
        const body = await readJsonBody<IssueTutorTokenRequestBody>(req);
        const out = await issueTutorToken(db, {
          authSubject: body.authSubject,
          studentId: body.studentId,
          jwtSecret,
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && path === '/v1/families') {
        const body = await readJsonBody<CreateFamilyRequestBody>(req);
        const out = await handleCreateFamily(db, body);
        sendJson(res, 201, out);
        return;
      }

      if (method === 'POST' && path === '/v1/telemetry/events') {
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildAnyStudentInSelf: true,
        });
        const body = await readJsonBody<TelemetryEventRequestBody>(req);
        const studentId =
          auth.kind === 'CHILD' ? auth.studentId : (body.studentId ?? null);
        const out = await recordTelemetryEvent(db, {
          familyId: auth.familyId,
          studentId,
          accountId: auth.kind === 'GUARDIAN' ? auth.accountId : null,
          eventName: body.eventName as TelemetryEventName,
          ...(body.properties !== undefined ? { properties: body.properties } : {}),
          ...(body.occurredAt !== undefined ? { occurredAt: body.occurredAt } : {}),
        });
        sendJson(res, 201, out);
        return;
      }

      const telemetrySummaryMatch = /^\/v1\/families\/([^/]+)\/telemetry\/summary$/.exec(path);
      if (method === 'GET' && telemetrySummaryMatch) {
        const familyId = telemetrySummaryMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const out = await getFamilyTelemetrySummary(db, auth.familyId);
        sendJson(res, 200, out);
        return;
      }

      const familyMatch = /^\/v1\/families\/([^/]+)$/.exec(path);
      if (method === 'GET' && familyMatch) {
        const familyId = familyMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const out = await handleGetFamily(db, auth.familyId);
        sendJson(res, 200, out);
        return;
      }

      const planMatch = /^\/v1\/families\/([^/]+)\/plan$/.exec(path);
      if (method === 'GET' && planMatch) {
        const familyId = planMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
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
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const body = await readJsonBody<CreateCalendarEventRequestBody>(req);
        const out = await handleCreateCalendarEvent(db, auth.familyId, auth.accountId, body, options);
        await recordTelemetryEvent(db, {
          familyId: auth.familyId,
          studentId: body.studentId ?? null,
          accountId: auth.accountId,
          eventName: 'day_off_declared',
          properties: { action: body.action, kind: body.kind ?? null },
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && path === '/v1/sync/events') {
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildAnyStudentInSelf: true,
        });
        const body = await readJsonBody<SyncEventsRequestBody>(req);
        if (auth.kind === 'CHILD' && Array.isArray(body.events)) {
          const hasOtherStudent = body.events.some(
            (ev) => ev && ev.student_id !== auth.studentId,
          );
          if (hasOtherStudent) {
            throw new ApiHttpError(
              403,
              'FORBIDDEN',
              'Token infantil só pode sincronizar eventos do próprio estudante',
            );
          }
        }
        const out = await handleSyncEvents(db, auth.familyId, body, options);
        const actorAccountId = auth.kind === 'GUARDIAN' ? auth.accountId : null;
        await recordTelemetryEvent(db, {
          familyId: auth.familyId,
          studentId: auth.kind === 'CHILD' ? auth.studentId : null,
          accountId: actorAccountId,
          eventName: 'sync_completed',
          properties: {
            batchId: out.batchId,
            eventCount: body.events?.length ?? 0,
            acceptedCount: out.ingestRows.filter((r) => r.status === 'ACCEPTED').length,
          },
        });
        const acceptedIds = new Set(
          out.ingestRows.filter((r) => r.status === 'ACCEPTED').map((r) => r.eventId),
        );
        for (const ev of body.events ?? []) {
          if (!acceptedIds.has(ev.event_id)) continue;
          if (ev.event_table === 'attempt_events') {
            await recordTelemetryEvent(db, {
              familyId: auth.familyId,
              studentId: ev.student_id ?? null,
              accountId: actorAccountId,
              eventName: 'attempt_submitted',
              properties: { eventId: ev.event_id },
            });
          } else if (ev.event_table === 'oral_check_events') {
            await recordTelemetryEvent(db, {
              familyId: auth.familyId,
              studentId: ev.student_id ?? null,
              accountId: actorAccountId,
              eventName: 'oral_check_recorded',
              properties: { eventId: ev.event_id },
            });
          }
        }
        for (const st of out.updatedStudents) {
          for (const diff of st.diffs) {
            await recordTelemetryEvent(db, {
              familyId: auth.familyId,
              studentId: st.studentId,
              accountId: actorAccountId,
              eventName: 'mastery_state_changed',
              properties: diff,
            });
          }
        }
        for (const alert of [
          ...out.effectsConsumed.immediateAlerts,
          ...out.effectsConsumed.digestAlerts,
        ]) {
          await recordTelemetryEvent(db, {
            familyId: auth.familyId,
            studentId: alert.studentId,
            accountId: actorAccountId,
            eventName: 'alert_emitted',
            properties: { alertId: alert.id, severity: alert.severity, channel: alert.deliveryChannel },
          });
        }
        if (out.replan.triggered) {
          await recordTelemetryEvent(db, {
            familyId: auth.familyId,
            studentId: auth.kind === 'CHILD' ? auth.studentId : null,
            accountId: actorAccountId,
            eventName: 'plan_recalculated',
            properties: { status: out.replan.status, runId: out.replan.familyPlanRunId },
          });
        }
        sendJson(res, 200, out);
        return;
      }

      if (method === 'GET' && path === '/v1/sync/state') {
        const studentId = url.searchParams.get('student_id') ?? '';
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        const since = url.searchParams.get('since');
        const out = await handleGetSyncState(db, auth.familyId, studentId, since);
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.kind === 'GUARDIAN' ? auth.accountId : null,
          actorRole: auth.role,
          studentId,
          action: 'READ_SYNC_STATE',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const dashMatch = /^\/v1\/families\/([^/]+)\/dashboard$/.exec(path);
      if (method === 'GET' && dashMatch) {
        const familyId = dashMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const referenceDate =
          url.searchParams.get('reference_date') ??
          options.defaultDashboardDate ??
          new Date().toISOString().slice(0, 10);
        const out = await getFamilyDashboard(db, auth.familyId, { referenceDate });
        await recordTelemetryEvent(db, {
          familyId: auth.familyId,
          accountId: auth.accountId,
          eventName: 'dashboard_opened',
          properties: { referenceDate },
        });
        sendJson(res, 200, out);
        return;
      }

      const resolveMatch = /^\/v1\/families\/([^/]+)\/plan-runs\/([^/]+)\/resolve$/.exec(path);
      if (method === 'POST' && resolveMatch) {
        const familyId = resolveMatch[1]!;
        const runId = resolveMatch[2]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const body = await readJsonBody<ResolvePlanRunRequestBody>(req);
        const out = await handleResolvePlanRun(db, auth.familyId, runId, body);
        await recordTelemetryEvent(db, {
          familyId: auth.familyId,
          accountId: auth.accountId,
          eventName: 'plan_infeasible_option_chosen',
          properties: { runId, optionKind: body.optionKind, status: out.status },
        });
        sendJson(res, 200, out);
        return;
      }

      const ackMatch = /^\/v1\/families\/([^/]+)\/alerts\/([^/]+)\/ack$/.exec(path);
      if (method === 'POST' && ackMatch) {
        const familyId = ackMatch[1]!;
        const alertId = ackMatch[2]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            targetFamilyId: familyId,
          }),
        );
        const out = await handleAckAlert(db, auth.familyId, alertId);
        sendJson(res, 200, out);
        return;
      }

      const pinMatch = /^\/v1\/students\/([^/]+)\/pin$/.exec(path);
      if (method === 'POST' && pinMatch) {
        const studentId = pinMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        const body = await readJsonBody<SetStudentPinRequestBody>(req);
        const out = await setStudentPin(db, auth.familyId, studentId, body.pin);
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'SET_STUDENT_PIN',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const deleteStudentMatch = /^\/v1\/students\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && deleteStudentMatch) {
        const studentId = deleteStudentMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        if (auth.role !== 'PRIMARY') {
          throw new ApiHttpError(
            403,
            'FORBIDDEN',
            'Apenas o responsável PRIMARY pode solicitar a exclusão LGPD do estudante',
          );
        }
        const out = await eraseStudentWithCryptoShredding(db, kms, {
          familyId: auth.familyId,
          studentId,
          requestedByAccountId: auth.accountId,
        });
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'ERASE_STUDENT_LGPD',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const milestoneMatch = /^\/v1\/students\/([^/]+)\/milestones$/.exec(path);
      if (method === 'GET' && milestoneMatch) {
        const studentId = milestoneMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        await assertStudentInFamily(db, studentId, auth.familyId);
        const gradeParam = url.searchParams.get('grade');
        const gradeFilter = gradeParam ? Number(gradeParam) : null;
        const out = await getMilestoneMapForStudent(db, studentId, gradeFilter);
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'READ_MILESTONES',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const lessonNoteMatch = /^\/v1\/students\/([^/]+)\/lessons\/([^/]+)\/note$/.exec(path);
      if (method === 'PUT' && lessonNoteMatch) {
        const studentId = lessonNoteMatch[1]!;
        const skillKey = decodeURIComponent(lessonNoteMatch[2]!);
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        const body = await readJsonBody<UpsertLessonNoteRequestBody>(req);
        const note = await handleUpsertStudentLessonNote(db, auth.familyId, studentId, skillKey, body);
        sendJson(res, 200, note);
        return;
      }

      const lessonMatch = /^\/v1\/students\/([^/]+)\/lessons\/([^/]+)$/.exec(path);
      if (method === 'GET' && lessonMatch) {
        const studentId = lessonMatch[1]!;
        const skillKey = decodeURIComponent(lessonMatch[2]!);
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          allowTutorForStudentId: studentId,
        });
        const out = await handleGetStudentLesson(db, auth.familyId, studentId, skillKey);
        if (auth.kind === 'TUTOR' && !auth.subjects.includes(out.skill.subject.toUpperCase())) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Tutor não possui acesso a esta disciplina');
        }
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.kind === 'CHILD' ? null : auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'READ_LESSON',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const skillsMatch = /^\/v1\/students\/([^/]+)\/skills$/.exec(path);
      if (method === 'GET' && skillsMatch) {
        const studentId = skillsMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          allowTutorForStudentId: studentId,
        });
        const out = await handleGetStudentSkills(db, auth.familyId, studentId);
        const filteredSkills =
          auth.kind === 'TUTOR'
            ? {
                ...out,
                skills: out.skills.filter((s) => auth.subjects.includes(s.subject.toUpperCase())),
              }
            : out;
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.kind === 'CHILD' ? null : auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'READ_SKILLS',
          route: path,
        });
        sendJson(res, 200, filteredSkills);
        return;
      }

      const nextItemsMatch = /^\/v1\/students\/([^/]+)\/next-items$/.exec(path);
      if (method === 'GET' && nextItemsMatch) {
        const studentId = nextItemsMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        const context = url.searchParams.get('context');
        const skillKey = url.searchParams.get('skill_key');
        const limitParam = url.searchParams.get('limit');
        const out = await handleGetNextItems(db, auth.familyId, studentId, {
          context,
          skillKey,
          ...(limitParam ? { limit: Number(limitParam) } : {}),
        });
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.kind === 'GUARDIAN' ? auth.accountId : null,
          actorRole: auth.role,
          studentId,
          action: 'READ_NEXT_ITEMS',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      const overrideMatch = /^\/v1\/students\/([^/]+)\/gating-overrides$/.exec(path);
      if (method === 'POST' && overrideMatch) {
        const studentId = overrideMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        const body = await readJsonBody<CreateGatingOverrideRequestBody>(req);
        const out = await handleCreateGatingOverride(db, auth.familyId, auth.guardianId, studentId, body);
        sendJson(res, 200, out);
        return;
      }

      const fluencyMatch = /^\/v1\/students\/([^/]+)\/fluency$/.exec(path);
      if (method === 'GET' && fluencyMatch) {
        const studentId = fluencyMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        await assertStudentInFamily(db, studentId, auth.familyId);
        const out = await getFluencyHistory(db, studentId);
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'READ_FLUENCY',
          route: path,
        });
        sendJson(res, 200, out);
        return;
      }

      if (path === '/v1/materials' && method === 'GET') {
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildAnyStudentInSelf: true,
          allowTutorReadLibrary: true,
        });
        const gradeParam = url.searchParams.get('grade');
        const parsedGrade = gradeParam ? Number(gradeParam) : null;
        const materials = await listLearningMaterials(db, {
          familyId: auth.familyId,
          audience: url.searchParams.get('audience'),
          subject: url.searchParams.get('subject'),
          targetGrade: parsedGrade && Number.isInteger(parsedGrade) ? parsedGrade : null,
          skillKey: url.searchParams.get('skill_key'),
          materialType: url.searchParams.get('type'),
          search: url.searchParams.get('q'),
          childOnly: auth.kind === 'CHILD',
        });
        sendJson(res, 200, { materials });
        return;
      }

      if (path === '/v1/materials' && method === 'POST') {
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        const body = await readJsonBody<CreateLearningMaterialRequestBody>(req);
        let created;
        try {
          created = await createFamilyLearningMaterial(db, {
            familyId: auth.familyId,
            createdByAccountId: auth.accountId,
            ...(body.skillKey !== undefined ? { skillKey: body.skillKey } : {}),
            subject: body.subject,
            ...(body.targetGrade !== undefined ? { targetGrade: body.targetGrade } : {}),
            audience: body.audience,
            materialType: body.materialType,
            title: body.title,
            summary: body.summary,
            bodyMarkdown: body.bodyMarkdown,
            ...(body.externalUrl !== undefined ? { externalUrl: body.externalUrl } : {}),
            ...(body.estimatedMinutes !== undefined ? { estimatedMinutes: body.estimatedMinutes } : {}),
            ...(body.tags !== undefined ? { tags: body.tags } : {}),
          });
        } catch (err) {
          throw new ApiHttpError(
            400,
            'INVALID_MATERIAL',
            err instanceof Error ? err.message : 'Material inválido',
          );
        }
        sendJson(res, 201, created);
        return;
      }

      const materialByIdMatch = /^\/v1\/materials\/([^/]+)$/.exec(path);
      if (materialByIdMatch && (method === 'GET' || method === 'DELETE')) {
        const materialId = materialByIdMatch[1]!;
        if (method === 'GET') {
          const auth = await authenticateRequest(db, req, {
            jwtSecret,
            allowDevHeaders,
            allowChildAnyStudentInSelf: true,
            allowTutorReadLibrary: true,
          });
          const material = await getLearningMaterialById(db, {
            familyId: auth.familyId,
            materialId,
            childOnly: auth.kind === 'CHILD',
          });
          if (!material) {
            throw new ApiHttpError(404, 'MATERIAL_NOT_FOUND', 'Material não encontrado');
          }
          sendJson(res, 200, material);
          return;
        }
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        const deleted = await deleteFamilyLearningMaterial(db, {
          familyId: auth.familyId,
          materialId,
        });
        if (!deleted) {
          throw new ApiHttpError(404, 'MATERIAL_NOT_FOUND', 'Material próprio não encontrado ou é oficial');
        }
        sendJson(res, 200, { deleted: true, id: materialId });
        return;
      }

      if (method === 'GET' && path === '/v1/vestibular/presets') {
        await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildAnyStudentInSelf: true,
          allowTutorReadLibrary: true,
        });
        sendJson(res, 200, { presets: SISU_COURSE_PRESETS });
        return;
      }

      const examProfilesMatch = /^\/v1\/students\/([^/]+)\/exam-profiles$/.exec(path);
      if (examProfilesMatch && (method === 'GET' || method === 'POST')) {
        const studentId = examProfilesMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const profiles = await listExamProfiles(db, studentId);
          sendJson(res, 200, { profiles });
          return;
        }
        const body = await readJsonBody<SaveExamProfileRequestBody>(req);
        try {
          const created = await saveExamProfile(db, {
            familyId: auth.familyId,
            studentId,
            examName: body.examName,
            courseName: body.courseName,
            weights: body.weights,
            ...(body.targetCutoff !== undefined ? { targetCutoff: body.targetCutoff } : {}),
          });
          sendJson(res, 201, created);
        } catch (err) {
          throw new ApiHttpError(400, 'INVALID_PROFILE', err instanceof Error ? err.message : 'Perfil inválido');
        }
        return;
      }

      const examEstimateMatch = /^\/v1\/students\/([^/]+)\/exam-estimate$/.exec(path);
      if (method === 'GET' && examEstimateMatch) {
        const studentId = examEstimateMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          allowTutorForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        const estimate = await computeStudentExamBandEstimate(db, studentId);
        sendJson(res, 200, estimate);
        return;
      }

      const enemReviewMatch =
        /^\/v1\/students\/([^/]+)\/enem-essays\/([^/]+)\/human-review$/.exec(path);
      if (method === 'POST' && enemReviewMatch) {
        const studentId = enemReviewMatch[1]!;
        const evaluationId = enemReviewMatch[2]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowTutorForStudentId: studentId,
        });
        if (auth.kind === 'CHILD') {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso restrito ao responsável ou tutor de Português');
        }
        if (auth.kind === 'TUTOR' && !auth.subjects.includes('PORTUGUES')) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Tutor não possui permissão para revisar redação (PORTUGUES)');
        }
        await assertStudentInFamily(db, studentId, auth.familyId);
        const body = await readJsonBody<HumanReviewEnemEssayRequestBody>(req);
        try {
          const updated = await reviewEnemEssayHuman(db, {
            familyId: auth.familyId,
            studentId,
            evaluationId,
            scores: body.scores,
            reviewedByAccountId: auth.accountId,
          });
          if (!updated) throw new ApiHttpError(404, 'EVALUATION_NOT_FOUND', 'Avaliação não encontrada');
          sendJson(res, 200, updated);
        } catch (err) {
          if (err instanceof ApiHttpError) throw err;
          throw new ApiHttpError(400, 'INVALID_SCORES', err instanceof Error ? err.message : 'Notas inválidas');
        }
        return;
      }

      const enemEssaysMatch = /^\/v1\/students\/([^/]+)\/enem-essays$/.exec(path);
      if (enemEssaysMatch && (method === 'GET' || method === 'POST')) {
        const studentId = enemEssaysMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          ...(method === 'GET' ? { allowTutorForStudentId: studentId } : {}),
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const evaluations = await listEnemEssayEvaluations(db, studentId);
          sendJson(res, 200, { evaluations });
          return;
        }
        const body = await readJsonBody<CreateEnemEssayRequestBody>(req);
        try {
          const created = await createAssistedEnemEvaluation(db, {
            familyId: auth.familyId,
            studentId,
            essayText: body.essayText,
            ...(body.submissionId !== undefined ? { submissionId: body.submissionId } : {}),
          });
          sendJson(res, 201, created);
        } catch (err) {
          throw new ApiHttpError(400, 'INVALID_ESSAY', err instanceof Error ? err.message : 'Redação inválida');
        }
        return;
      }

      const reinforcementMatch = /^\/v1\/students\/([^/]+)\/reinforcement-list$/.exec(path);
      if (method === 'GET' && reinforcementMatch) {
        const studentId = reinforcementMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          allowTutorForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        const limitParam = url.searchParams.get('limit');
        const out = await generateAdaptiveReinforcementList(db, {
          familyId: auth.familyId,
          studentId,
          ...(limitParam ? { limit: Number(limitParam) } : {}),
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'GET' && path === '/v1/pedagogy/writing-prompts') {
        await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildAnyStudentInSelf: true,
        });
        const gradeParam = url.searchParams.get('grade');
        const gradeFilter = gradeParam ? Number(gradeParam) : null;
        const prompts =
          gradeFilter && Number.isInteger(gradeFilter)
            ? ARGUMENTATIVE_WRITING_PROMPTS.filter((p) => p.targetGrade === gradeFilter)
            : ARGUMENTATIVE_WRITING_PROMPTS;
        sendJson(res, 200, { prompts });
        return;
      }

      const tutorRevokeMatch = /^\/v1\/students\/([^/]+)\/tutors\/([^/]+)\/revoke$/.exec(path);
      if (method === 'POST' && tutorRevokeMatch) {
        const studentId = tutorRevokeMatch[1]!;
        const grantId = tutorRevokeMatch[2]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        const ok = await revokeTutorGrant(db, auth.familyId, studentId, grantId);
        if (!ok) {
          throw new ApiHttpError(404, 'TUTOR_GRANT_NOT_FOUND', 'Convite de tutor não encontrado ou já revogado');
        }
        sendJson(res, 200, { revoked: true, grantId });
        return;
      }

      const tutorsMatch = /^\/v1\/students\/([^/]+)\/tutors$/.exec(path);
      if (tutorsMatch && (method === 'GET' || method === 'POST')) {
        const studentId = tutorsMatch[1]!;
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        if (method === 'GET') {
          const tutors = await listStudentTutors(db, auth.familyId, studentId);
          sendJson(res, 200, { tutors });
          return;
        }
        const body = await readJsonBody<GrantTutorRequestBody>(req);
        const created = await grantTutorAccess(db, {
          familyId: auth.familyId,
          guardianId: auth.guardianId,
          studentId,
          tutorAuthSubject: body.tutorAuthSubject,
          subjects: body.subjects,
          ...(body.expiresInDays !== undefined ? { expiresInDays: body.expiresInDays } : {}),
        });
        sendJson(res, 201, created);
        return;
      }

      const ring3LogMatch = /^\/v1\/students\/([^/]+)\/ring3-projects\/([^/]+)\/logs$/.exec(path);
      if (method === 'POST' && ring3LogMatch) {
        const studentId = ring3LogMatch[1]!;
        const projectId = ring3LogMatch[2]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        const body = await readJsonBody<AddRing3LogRequestBody>(req);
        const updated = await addRing3LogEntry(db, {
          familyId: auth.familyId,
          studentId,
          projectId,
          note: body.note,
          minutes: body.minutes,
          ...(body.date !== undefined ? { date: body.date } : {}),
        });
        if (!updated) throw new ApiHttpError(404, 'PROJECT_NOT_FOUND', 'Projeto não encontrado');
        sendJson(res, 200, updated);
        return;
      }

      const ring3Match = /^\/v1\/students\/([^/]+)\/ring3-projects$/.exec(path);
      if (ring3Match && (method === 'GET' || method === 'POST')) {
        const studentId = ring3Match[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const projects = await listRing3Projects(db, studentId);
          sendJson(res, 200, { projects });
          return;
        }
        const body = await readJsonBody<CreateRing3ProjectRequestBody>(req);
        const created = await createRing3Project(db, {
          familyId: auth.familyId,
          studentId,
          title: body.title,
          category: body.category,
          ...(body.description !== undefined ? { description: body.description } : {}),
        });
        sendJson(res, 201, created);
        return;
      }

      const simClassifyMatch =
        /^\/v1\/students\/([^/]+)\/simulations\/([^/]+)\/answers\/([^/]+)\/classify$/.exec(path);
      if (method === 'POST' && simClassifyMatch) {
        const studentId = simClassifyMatch[1]!;
        const simulationId = simClassifyMatch[2]!;
        const answerId = simClassifyMatch[3]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          allowTutorForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        const body = await readJsonBody<ClassifySimulationErrorRequestBody>(req);
        const out = await confirmSimulationErrorCategory(db, {
          familyId: auth.familyId,
          studentId,
          simulationId,
          answerId,
          errorCategory: body.errorCategory,
        });
        if (!out) throw new ApiHttpError(404, 'ANSWER_NOT_FOUND', 'Resposta do simulado não encontrada');
        sendJson(res, 200, out);
        return;
      }

      const simSubmitMatch = /^\/v1\/students\/([^/]+)\/simulations\/([^/]+)\/submit$/.exec(path);
      if (method === 'POST' && simSubmitMatch) {
        const studentId = simSubmitMatch[1]!;
        const simulationId = simSubmitMatch[2]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        const body = await readJsonBody<SubmitSimulationRequestBody>(req);
        const out = await submitSimulation(db, {
          familyId: auth.familyId,
          studentId,
          simulationId,
          elapsedSec: body.elapsedSec,
          answers: body.answers ?? [],
        });
        sendJson(res, 200, out);
        return;
      }

      const simsMatch = /^\/v1\/students\/([^/]+)\/simulations$/.exec(path);
      if (simsMatch && (method === 'GET' || method === 'POST')) {
        const studentId = simsMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          ...(method === 'GET' ? { allowTutorForStudentId: studentId } : {}),
        });
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const simulations = await listStudentSimulations(db, studentId);
          sendJson(res, 200, { simulations });
          return;
        }
        const body = await readJsonBody<StartSimulationRequestBody>(req);
        const started = await startSimulation(db, {
          familyId: auth.familyId,
          studentId,
          title: body.title,
          subjects: body.subjects,
          timeLimitSec: body.timeLimitSec,
          ...(body.itemLimit !== undefined ? { itemLimit: body.itemLimit } : {}),
        });
        sendJson(res, 201, started);
        return;
      }

      const writingEvalMatch =
        /^\/v1\/students\/([^/]+)\/writing-submissions\/([^/]+)\/evaluate$/.exec(path);
      if (method === 'POST' && writingEvalMatch) {
        const studentId = writingEvalMatch[1]!;
        const submissionId = writingEvalMatch[2]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowTutorForStudentId: studentId,
        });
        if (auth.kind === 'CHILD') {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Acesso restrito ao responsável ou tutor de Português');
        }
        if (auth.kind === 'TUTOR' && !auth.subjects.includes('PORTUGUES')) {
          throw new ApiHttpError(
            403,
            'FORBIDDEN',
            'Tutor não possui permissão para avaliar redação (PORTUGUES)',
          );
        }
        await assertStudentInFamily(db, studentId, auth.familyId);
        const body = await readJsonBody<EvaluateWritingRequestBody>(req);
        if (!body.scores || typeof body.scores !== 'object') {
          throw new ApiHttpError(400, 'INVALID_REQUEST', 'scores obrigatório');
        }
        let updated;
        try {
          updated = await evaluateWritingSubmission(db, {
            familyId: auth.familyId,
            studentId,
            submissionId,
            scores: body.scores,
            ...(body.feedbackSummary !== undefined ? { feedbackSummary: body.feedbackSummary } : {}),
            evaluatedByAccountId: auth.accountId,
          });
        } catch (err) {
          throw new ApiHttpError(400, 'INVALID_RUBRIC', err instanceof Error ? err.message : 'Rubrica inválida');
        }
        if (!updated) {
          throw new ApiHttpError(404, 'SUBMISSION_NOT_FOUND', 'Redação não encontrada');
        }
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'EVALUATE_WRITING',
          route: path,
        });
        sendJson(res, 200, updated);
        return;
      }

      const writingMatch = /^\/v1\/students\/([^/]+)\/writing-submissions$/.exec(path);
      if (writingMatch && (method === 'GET' || method === 'POST')) {
        const studentId = writingMatch[1]!;
        const auth = await authenticateRequest(db, req, {
          jwtSecret,
          allowDevHeaders,
          allowChildForStudentId: studentId,
          ...(method === 'GET' ? { allowTutorForStudentId: studentId } : {}),
        });
        if (auth.kind === 'TUTOR' && !auth.subjects.includes('PORTUGUES')) {
          throw new ApiHttpError(403, 'FORBIDDEN', 'Tutor não possui acesso a PORTUGUES');
        }
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const submissions = await listStudentWritingSubmissions(db, studentId);
          await recordMinorAccess(db, {
            familyId: auth.familyId,
            actorAccountId: auth.kind === 'CHILD' ? null : auth.accountId,
            actorRole: auth.role,
            studentId,
            action: 'READ_WRITING',
            route: path,
          });
          sendJson(res, 200, { submissions });
          return;
        }
        const body = await readJsonBody<SubmitWritingRequestBody>(req);
        let created;
        try {
          created = await submitArgumentativeWriting(db, {
            familyId: auth.familyId,
            studentId,
            skillKey: body.skillKey,
            promptTitle: body.promptTitle,
            promptStatement: body.promptStatement,
            draftText: body.draftText,
          });
        } catch (err) {
          throw new ApiHttpError(400, 'INVALID_WRITING', err instanceof Error ? err.message : 'Redação inválida');
        }
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.kind === 'CHILD' ? null : auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'SUBMIT_WRITING',
          route: path,
        });
        sendJson(res, 201, created);
        return;
      }

      const cardMatch = /^\/v1\/curriculum\/([^/]+)\/mediation-cards\/([^/]+)$/.exec(path);
      if (method === 'GET' && cardMatch) {
        const versionId = cardMatch[1]!;
        const skillKey = decodeURIComponent(cardMatch[2]!);
        requireGuardian(await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }));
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
        const auth = requireGuardian(
          await authenticateRequest(db, req, { jwtSecret, allowDevHeaders }),
        );
        await assertStudentInFamily(db, studentId, auth.familyId);
        if (method === 'GET') {
          const list = await listStudentReportSnapshots(db, studentId);
          await recordMinorAccess(db, {
            familyId: auth.familyId,
            actorAccountId: auth.accountId,
            actorRole: auth.role,
            studentId,
            action: 'LIST_REPORTS',
            route: path,
          });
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
        await recordMinorAccess(db, {
          familyId: auth.familyId,
          actorAccountId: auth.accountId,
          actorRole: auth.role,
          studentId,
          action: 'GENERATE_REPORT',
          route: path,
        });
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
