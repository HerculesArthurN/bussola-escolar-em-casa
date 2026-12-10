import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { computePayloadHashHex } from '../../domain-engine/src/index.ts';
import { planAndPersistFamily } from '../../planner/src/index.ts';
import {
  consumePendingEffects,
  createApiServer,
  type FamilyDashboardResponse,
  type ResolvePlanRunResponseBody,
  type SyncEventsResponseBody,
  type SyncStateResponseBody,
} from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SQL_0001 = readFileSync(resolve(ROOT, 'db/migrations/0001_init.sql'), 'utf8');
const SQL_0002 = readFileSync(resolve(ROOT, 'db/migrations/0002_ingest_sync_batch.sql'), 'utf8');
const SQL_0003 = readFileSync(resolve(ROOT, 'db/migrations/0003_projector_outbox.sql'), 'utf8');
const SQL_0004 = readFileSync(resolve(ROOT, 'db/migrations/0004_alerts_and_sync_state.sql'), 'utf8');

async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SQL_0001);
  await db.exec(SQL_0002);
  await db.exec(SQL_0003);
  await db.exec(SQL_0004);
  return db;
}

const IDS = {
  accountId: '12000000-0000-4000-8000-000000000001',
  otherAccountId: '12000000-0000-4000-8000-000000000099',
  familyId: '22000000-0000-4000-8000-000000000001',
  otherFamilyId: '22000000-0000-4000-8000-000000000099',
  guardianId: '32000000-0000-4000-8000-000000000001',
  student1Id: '42000000-0000-4000-8000-000000000001',
  student2Id: '42000000-0000-4000-8000-000000000002',
  cvId: '52000000-0000-4000-8000-000000000001',
  skAddId: '62000000-0000-4000-8000-000000000001',
  skMulId: '62000000-0000-4000-8000-000000000002',
  skCienId: '62000000-0000-4000-8000-000000000003',
  skArtId: '62000000-0000-4000-8000-000000000004',
};

async function seedFamily(db: PGlite): Promise<void> {
  await db.query(
    `INSERT INTO accounts (id, auth_subject) VALUES ($1, 'auth|fam-api'), ($2, 'auth|other')`,
    [IDS.accountId, IDS.otherAccountId],
  );
  await db.query(
    `INSERT INTO families (id, plan_tier) VALUES ($1, 'FAMILY_STANDARD'), ($2, 'FAMILY_STANDARD')`,
    [IDS.familyId, IDS.otherFamilyId],
  );
  await db.query(
    `INSERT INTO guardians (id, account_id, family_id, role, weekly_mediation_minutes)
     VALUES
       ($1, $2, $3, 'PRIMARY', 400),
       ('32000000-0000-4000-8000-000000000099', $4, $5, 'PRIMARY', 200)`,
    [IDS.guardianId, IDS.accountId, IDS.familyId, IDS.otherAccountId, IDS.otherFamilyId],
  );
  await db.query(
    `INSERT INTO students (id, family_id, display_name, birth_date, grade_level, timezone, mode, encryption_key_ref)
     VALUES
       ($1, $3, 'Alice', '2018-03-01', 3, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://alice'),
       ($2, $3, 'Bruno', '2016-03-01', 5, 'America/Sao_Paulo', 'FULL_HOMESCHOOL', 'kms://bruno')`,
    [IDS.student1Id, IDS.student2Id, IDS.familyId],
  );
  await db.query(
    `INSERT INTO guardian_student_links (guardian_id, student_id) VALUES ($1, $2), ($1, $3)`,
    [IDS.guardianId, IDS.student1Id, IDS.student2Id],
  );
  await db.query(
    `INSERT INTO curriculum_versions (id, semver, status) VALUES ($1, '1.0.0', 'DRAFT')`,
    [IDS.cvId],
  );
  await db.query(
    `INSERT INTO skills (id, curriculum_version_id, skill_key, subject, default_ring, axis, target_grade, cognitive_level, is_milestone, centrality_score, base_duration_sec_by_age)
     VALUES
       ($1, $5, 'MAT.ADD', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 4, '{"8": 1500}'),
       ($2, $5, 'MAT.MUL', 'MATEMATICA', 'RING_1', 'Números', 3, 'APPLY', true, 2, '{"8": 1500}'),
       ($3, $5, 'CIEN.AGUA', 'CIENCIAS', 'RING_2', 'Matéria', 3, 'UNDERSTAND', false, 1, '{"8": 1200}'),
       ($4, $5, 'ART.COR', 'ARTES', 'RING_3', 'Artes Visuais', 3, 'CREATE', false, 1, '{"8": 900}')`,
    [IDS.skAddId, IDS.skMulId, IDS.skCienId, IDS.skArtId, IDS.cvId],
  );
  await db.query(
    `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
     VALUES ($1, $2, $3, 'HARD')`,
    [IDS.cvId, IDS.skAddId, IDS.skMulId],
  );
  await db.query(`UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`, [IDS.cvId]);
  await db.query(
    `INSERT INTO student_curriculum_assignments (student_id, curriculum_version_id, effective_from)
     VALUES ($1, $3, '2026-09-01T00:00:00Z'), ($2, $3, '2026-09-01T00:00:00Z')`,
    [IDS.student1Id, IDS.student2Id, IDS.cvId],
  );

  const hash = Buffer.from('e'.repeat(64), 'hex');
  for (const [k, fmt, ctx] of [
    ['API_1', 'MCQ', true],
    ['API_2', 'FILL', false],
    ['API_3', 'WORD', true],
    ['API_4', 'MCQ', false],
    ['API_5', 'FILL', true],
    ['API_6', 'MCQ', true],
  ] as const) {
    await db.query(
      `INSERT INTO items (item_key, item_revision, skill_key, valid_from_version_id, allowed_contexts, format, is_contextualized, content, content_hash, expected_duration_ms_by_age, review_status)
       VALUES ($1, 1, 'MAT.ADD', $2, ARRAY['CHECKPOINT','REVIEW']::assessment_context_enum[], $3, $4, '{"q":"x"}', $5, '{"8": 20000}', 'DRAFT')`,
      [k, IDS.cvId, fmt, ctx, hash],
    );
    await db.query(
      `INSERT INTO item_options (item_key, item_revision, option_key, is_correct, misconception_code, feedback_text)
       VALUES ($1, 1, 'A', true, NULL, 'Ok'), ($1, 1, 'B', false, 'ERR', 'No')`,
      [k],
    );
    await db.query(`UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = $1 AND item_revision = 1`, [k]);
  }
}

describe('packages/api (HTTP + consumidor de efeitos + guardrails + dashboard)', () => {
  it('impõe guardrails no consumidor de efeitos: G1=0 (Ring 3 excluído), Ring 2 sempre AMBER e teto de 3 IMMEDIATE/semana com transbordo para WEEKLY_DIGEST', async () => {
    const db = await createMigratedDb();
    try {
      await seedFamily(db);

      const effectsToInsert = [
        ['k-r3', 'ART.COR', 'TRIGGER_ROOT_CAUSE_PROBE', '2026-11-30T14:00:00Z'],
        ['k-r2', 'CIEN.AGUA', 'TRIGGER_ROOT_CAUSE_PROBE', '2026-11-30T15:00:00Z'],
        ['k-r1-1', 'MAT.ADD', 'TRIGGER_ROOT_CAUSE_PROBE', '2026-12-01T14:00:00Z'],
        ['k-r1-2', 'MAT.MUL', 'RED_ALERT_DETOUR_ESCALATED', '2026-12-02T14:00:00Z'],
        ['k-r1-3', 'MAT.ADD', 'STATE_REVISED_AFTER_LATE_SYNC', '2026-12-03T14:00:00Z'],
      ] as const;

      for (const [ikey, sk, kind, ts] of effectsToInsert) {
        await db.query(
          `INSERT INTO domain_effects (idempotency_key, student_id, family_id, effect_kind, skill_key, payload, effective_at, rules_version)
           VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6, '1.1.0')`,
          [ikey, IDS.student1Id, IDS.familyId, kind, sk, ts],
        );
      }

      const consumed = await consumePendingEffects(db, IDS.familyId);
      assert.equal(consumed.processedCount, 5);
      assert.equal(consumed.skippedRing3Count, 1);
      assert.equal(consumed.immediateAlerts.length, 3);
      assert.equal(consumed.digestAlerts.length, 1);

      // Ring 3 nunca entra em parental_alerts e fica marcado com RING_3_EXCLUDED
      const r3Check = await db.query<{ skip_reason: string | null }>(
        `SELECT skip_reason FROM domain_effects WHERE idempotency_key = 'k-r3'`,
      );
      assert.equal(r3Check.rows[0]?.skip_reason, 'RING_3_EXCLUDED');

      const ring3Alerts = await db.query(
        `SELECT 1 FROM parental_alerts WHERE skill_key = 'ART.COR'`,
      );
      assert.equal(ring3Alerts.rows.length, 0);

      // Ring 2 entra apenas como AMBER
      const ring2Alert = consumed.immediateAlerts.find((a) => a.skillKey === 'CIEN.AGUA');
      assert.equal(ring2Alert?.severity, 'AMBER');

      // 4º alerta válido da semana cai em WEEKLY_DIGEST
      assert.equal(consumed.digestAlerts[0]?.deliveryChannel, 'WEEKLY_DIGEST');

      // Reexecução é no-op
      const secondRun = await consumePendingEffects(db, IDS.familyId);
      assert.equal(secondRun.processedCount, 0);
    } finally {
      await db.close();
    }
  });

  it('atende POST /v1/sync/events, GET /v1/sync/state, trava NEEDS_USER_RESOLUTION, resolve via /resolve, exibe dashboard de 3 blocos e reconhece alertas', async () => {
    const db = await createMigratedDb();
    await seedFamily(db);

    const server = createApiServer(db, {
      receivedAtServer: '2026-11-03T14:00:00Z',
      defaultHorizonStart: '2026-11-30',
      defaultTargetEndDate: '2026-12-18',
      defaultDashboardDate: '2026-12-03',
      dailyMinutesByStudent: new Map([
        [IDS.student1Id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
        [IDS.student2Id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
      ]),
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = {
      'content-type': 'application/json',
      'x-account-id': IDS.accountId,
      'x-family-id': IDS.familyId,
    };

    try {
      // 1. Auth guardrails: 401 sem headers e 403 outra conta
      const res401 = await fetch(`${baseUrl}/v1/families/${IDS.familyId}/dashboard`);
      assert.equal(res401.status, 401);

      const res403 = await fetch(`${baseUrl}/v1/families/${IDS.familyId}/dashboard`, {
        headers: { 'x-account-id': IDS.otherAccountId, 'x-family-id': IDS.familyId },
      });
      assert.equal(res403.status, 403);

      // 2. Gera plano v1 inicial e registra 1 dia de folga no calendário
      await planAndPersistFamily(db, {
        familyId: IDS.familyId,
        horizonStart: '2026-11-30',
        targetEndDate: '2026-12-18',
        triggerReason: 'INITIAL',
        dailyMinutesByStudent: new Map([
          [IDS.student1Id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
          [IDS.student2Id, { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 }],
        ]),
      });

      // 3. Sincroniza checkpoint aprovado em MAT.ADD (t0)
      let seq = 1;
      const mkEvent = (table: 'assessment_events' | 'attempt_events', t: string, payload: Record<string, unknown>) => {
        const s = seq++;
        const env = {
          event_id: `c0000000-0000-4000-8000-${String(s).padStart(12, '0')}`,
          event_table: table,
          student_id: IDS.student1Id,
          device_id: 'dev-api-1',
          device_seq: s,
          occurred_at_device: t,
          payload,
        };
        return { ...env, payload_hash: computePayloadHashHex(env) };
      };

      const t0 = '2026-11-01T14:00:00Z';
      const t2d = '2026-11-03T14:00:00Z';
      const cpId = 'd0000000-0000-4000-8000-000000000001';
      const sync1Res = await fetch(`${baseUrl}/v1/sync/events`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          device_id: 'dev-api-1',
          device_clock_at_send: t2d,
          client_rules_version: '1.1.0',
          app_version: '1.0.0',
          events: [
            mkEvent('assessment_events', t0, { assessment_id: cpId, event_type: 'OPENED', context_type: 'CHECKPOINT', unit_key: 'U1', skill_keys: ['MAT.ADD'], session_id: cpId, curriculum_version_id: IDS.cvId }),
            ...['API_1', 'API_2', 'API_3', 'API_4', 'API_5'].map((k) =>
              mkEvent('attempt_events', t0, { assessment_id: cpId, session_id: cpId, skill_key: 'MAT.ADD', skill_id: IDS.skAddId, curriculum_version_id: IDS.cvId, item_key: k, item_revision: 1, chosen_option_key: 'A', client_is_correct: true, response_time_ms: 9000, hint_used: false, with_help: false, is_offline: false }),
            ),
            mkEvent('assessment_events', t0, { assessment_id: cpId, event_type: 'CLOSED', context_type: 'CHECKPOINT', unit_key: 'U1', skill_keys: ['MAT.ADD'], session_id: cpId, curriculum_version_id: IDS.cvId }),
          ],
        }),
      });
      assert.equal(sync1Res.status, 200);
      const sync1Body = (await sync1Res.json()) as SyncEventsResponseBody;
      assert.equal(sync1Body.updatedStudents[0]?.diffs[0]?.nextState, 'PROVISIONAL');

      // 4. GET /v1/sync/state retorna estado autoritativo + plano ativo
      const stateRes = await fetch(`${baseUrl}/v1/sync/state?student_id=${IDS.student1Id}`, {
        headers: authHeaders,
      });
      assert.equal(stateRes.status, 200);
      const stateBody = (await stateRes.json()) as SyncStateResponseBody;
      assert.equal(stateBody.masteryStates.find((m) => m.skillKey === 'MAT.ADD')?.state, 'PROVISIONAL');
      assert.equal(stateBody.gatingStates.find((g) => g.skillKey === 'MAT.MUL')?.isUnlocked, true);
      assert.equal(stateBody.activePlan?.version, 1);

      // 5. Coloca família em NEEDS_USER_RESOLUTION manualmente (prazo curto impossível)
      const infeasibleRun = await planAndPersistFamily(db, {
        familyId: IDS.familyId,
        horizonStart: '2026-11-30',
        targetEndDate: '2026-12-01',
        triggerReason: 'MANUAL',
        dailyMinutesByStudent: new Map([
          [IDS.student1Id, { 1: 15, 2: 15, 3: 15, 4: 15, 5: 15 }],
          [IDS.student2Id, { 1: 15, 2: 15, 3: 15, 4: 15, 5: 15 }],
        ]),
      });
      assert.equal(infeasibleRun.planResult.status, 'NEEDS_USER_RESOLUTION');

      // 6. Envia revisão reprovada (t0+2d -> AT_RISK) enquanto há NEEDS_USER_RESOLUTION pendente:
      //    replan automático deve ser BLOQUEADO sem sobrescrever plano v1 nem criar novo run!
      const revId = 'd0000000-0000-4000-8000-000000000002';
      const sync2Res = await fetch(`${baseUrl}/v1/sync/events`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          device_id: 'dev-api-1',
          device_clock_at_send: t2d,
          client_rules_version: '1.1.0',
          app_version: '1.0.0',
          events: [
            mkEvent('assessment_events', t2d, { assessment_id: revId, event_type: 'OPENED', context_type: 'REVIEW', unit_key: null, skill_keys: ['MAT.ADD'], session_id: revId, curriculum_version_id: IDS.cvId }),
            ...['API_1', 'API_2', 'API_6'].map((k) =>
              mkEvent('attempt_events', t2d, { assessment_id: revId, session_id: revId, skill_key: 'MAT.ADD', skill_id: IDS.skAddId, curriculum_version_id: IDS.cvId, item_key: k, item_revision: 1, chosen_option_key: 'B', client_is_correct: false, response_time_ms: 9000, hint_used: false, with_help: false, is_offline: false }),
            ),
            mkEvent('assessment_events', t2d, { assessment_id: revId, event_type: 'CLOSED', context_type: 'REVIEW', unit_key: null, skill_keys: ['MAT.ADD'], session_id: revId, curriculum_version_id: IDS.cvId }),
          ],
        }),
      });
      assert.equal(sync2Res.status, 200);
      const sync2Body = (await sync2Res.json()) as SyncEventsResponseBody;
      assert.equal(sync2Body.replan.blockedByPendingResolution, true);
      assert.equal(sync2Body.replan.familyPlanRunId, infeasibleRun.familyPlanRunId);

      // 7. Dashboard reflete pendência (RESOLVE_PLAN como 1ª ação), 3 blocos, multi-filhos e mediação compartilhada
      const dash1Res = await fetch(
        `${baseUrl}/v1/families/${IDS.familyId}/dashboard?reference_date=2026-12-03`,
        { headers: authHeaders },
      );
      assert.equal(dash1Res.status, 200);
      const dash1 = (await dash1Res.json()) as FamilyDashboardResponse;
      assert.equal(dash1.students.length, 2);
      assert.equal(dash1.pendingPlanResolution?.runId, infeasibleRun.familyPlanRunId);
      assert.equal(dash1.pendingPlanResolution?.options.length, 3);
      assert.equal(dash1.sharedMediation.length, 1);
      assert.ok(dash1.sharedMediation[0]!.plannedMediationMinutesThisWeek <= 400);

      const aliceDash = dash1.students.find((s) => s.studentId === IDS.student1Id)!;
      assert.ok(aliceDash.nextActions.length >= 1 && aliceDash.nextActions.length <= 3);
      assert.equal(aliceDash.nextActions[0]?.kind, 'RESOLVE_PLAN');
      assert.equal(aliceDash.baseMastery.consolidatedPct, 0);

      // 8. Responsável resolve pendência escolhendo EXTEND_DEADLINE via POST .../resolve
      const resolveRes = await fetch(
        `${baseUrl}/v1/families/${IDS.familyId}/plan-runs/${infeasibleRun.familyPlanRunId}/resolve`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            optionKind: 'EXTEND_DEADLINE',
            horizonStart: '2026-11-30',
            dailyMinutesByStudent: {
              [IDS.student1Id]: { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 },
              [IDS.student2Id]: { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 },
            },
          }),
        },
      );
      assert.equal(resolveRes.status, 200);
      const resolveBody = (await resolveRes.json()) as ResolvePlanRunResponseBody;
      assert.equal(resolveBody.status, 'OK');
      assert.ok(resolveBody.persistedStudyPlanIds[IDS.student1Id]);

      // 9. Testa ack de alerta parental
      await db.query(
        `INSERT INTO domain_effects (idempotency_key, student_id, family_id, effect_kind, skill_key, payload, effective_at, rules_version)
         VALUES ('k-ack-test', $1, $2, 'RED_ALERT_DETOUR_ESCALATED', 'MAT.ADD', '{}'::jsonb, '2026-12-03T12:00:00Z', '1.1.0')`,
        [IDS.student1Id, IDS.familyId],
      );
      const consumed = await consumePendingEffects(db, IDS.familyId);
      const alertId = consumed.immediateAlerts[0]!.id;

      const ackRes = await fetch(
        `${baseUrl}/v1/families/${IDS.familyId}/alerts/${alertId}/ack`,
        { method: 'POST', headers: authHeaders },
      );
      assert.equal(ackRes.status, 200);

      const dash2Res = await fetch(
        `${baseUrl}/v1/families/${IDS.familyId}/dashboard?reference_date=2026-12-03`,
        { headers: authHeaders },
      );
      const dash2 = (await dash2Res.json()) as FamilyDashboardResponse;
      assert.equal(dash2.pendingPlanResolution, null);
      assert.equal(
        dash2.students.find((s) => s.studentId === IDS.student1Id)!.immediateAlerts.length,
        0,
      );
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      await db.close();
    }
  });
});
