import { toLocalDateString } from '../../domain-engine/src/index.ts';
import { getWeekStartMonday } from '../../planner/src/index.ts';
import { runInTransaction, type SqlExecutor } from '../../projector/src/index.ts';
import type { ConsumeEffectsResult, ParentalAlertRecord } from './types.ts';

interface PendingEffectRow {
  id: string;
  idempotency_key: string;
  student_id: string;
  family_id: string;
  effect_kind:
    | 'RED_ALERT_DETOUR_ESCALATED'
    | 'GUARDRAIL_G4_WAIVER_FAILED'
    | 'TRIGGER_ROOT_CAUSE_PROBE'
    | 'STATE_REVISED_AFTER_LATE_SYNC';
  skill_key: string;
  payload: Record<string, unknown>;
  effective_at: Date | string;
}

function formatAlertCopy(
  effectKind: PendingEffectRow['effect_kind'],
  skillKey: string,
): { title: string; recommendedAction: string } {
  switch (effectKind) {
    case 'RED_ALERT_DETOUR_ESCALATED':
      return {
        title: `Atenção prioritária em ${skillKey}`,
        recommendedAction: `Seu filho falhou duas vezes no reforço de ${skillKey}. Use o Cartão de Mediação com material concreto ou procure apoio de tutor.`,
      };
    case 'TRIGGER_ROOT_CAUSE_PROBE':
      return {
        title: `Base precisa de verificação em ${skillKey}`,
        recommendedAction: `Houve duas falhas no checkpoint de ${skillKey}. Aplique a sondagem curta de pré-requisitos antes de avançar.`,
      };
    case 'STATE_REVISED_AFTER_LATE_SYNC':
      return {
        title: `Domínio revisado após sincronização em ${skillKey}`,
        recommendedAction: `Um registro offline recente identificou queda em ${skillKey}. Revise o bloco de reforço sugerido no plano.`,
      };
    case 'GUARDRAIL_G4_WAIVER_FAILED':
      return {
        title: `Dispensa diagnóstica não confirmada em ${skillKey}`,
        recommendedAction: `A revisão de ${skillKey} indicou necessidade de prática completa. A habilidade voltou para a trilha normal.`,
      };
  }
}

/**
 * Consumes pending `domain_effects` for a family under an exclusive family lock
 * (advisory lock namespace 3), enforcing PRD v1.1 alert guardrails:
 * - G1 = 0: RING_3 effects never generate parental alerts (`skip_reason = 'RING_3_EXCLUDED'`).
 * - RING_2 alerts are always AMBER (never RED).
 * - RF-06.2: max 3 IMMEDIATE alerts per student per week; overflow routes to WEEKLY_DIGEST.
 */
export async function consumePendingEffects(
  db: SqlExecutor,
  familyId: string,
): Promise<ConsumeEffectsResult> {
  return runInTransaction(db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 3))', [familyId]);

    const pendingRes = await tx.query<PendingEffectRow>(
      `SELECT id, idempotency_key, student_id, family_id, effect_kind, skill_key, payload, effective_at
       FROM domain_effects
       WHERE family_id = $1 AND processed_at IS NULL
       ORDER BY effective_at ASC, id ASC`,
      [familyId],
    );

    const immediateAlerts: ParentalAlertRecord[] = [];
    const digestAlerts: ParentalAlertRecord[] = [];
    let skippedRing3Count = 0;

    for (const eff of pendingRes.rows) {
      const studentRes = await tx.query<{ timezone: string }>(
        `SELECT timezone FROM students WHERE id = $1`,
        [eff.student_id],
      );
      const timezone = studentRes.rows[0]?.timezone ?? 'America/Sao_Paulo';

      const cvRes = await tx.query<{ curriculum_version_id: string }>(
        `SELECT curriculum_version_id
         FROM student_current_curriculum
         WHERE student_id = $1`,
        [eff.student_id],
      );
      let cvId = cvRes.rows[0]?.curriculum_version_id ?? null;
      if (!cvId) {
        const pubRes = await tx.query<{ id: string }>(
          `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
        );
        cvId = pubRes.rows[0]?.id ?? null;
      }

      let ring: 'RING_1' | 'RING_2' | 'RING_3' = 'RING_1';
      if (cvId) {
        const skillRes = await tx.query<{ default_ring: 'RING_1' | 'RING_2' | 'RING_3' }>(
          `SELECT default_ring FROM skills WHERE curriculum_version_id = $1 AND skill_key = $2`,
          [cvId, eff.skill_key],
        );
        ring = skillRes.rows[0]?.default_ring ?? 'RING_1';
      }

      // Guardrail G1: nunca emitir alerta do Anel 3
      if (ring === 'RING_3') {
        await tx.query(
          `UPDATE domain_effects
           SET processed_at = now(), skip_reason = 'RING_3_EXCLUDED'
           WHERE id = $1`,
          [eff.id],
        );
        skippedRing3Count += 1;
        continue;
      }

      const effectiveIso =
        eff.effective_at instanceof Date
          ? eff.effective_at.toISOString()
          : new Date(eff.effective_at).toISOString();
      const localDate = toLocalDateString(effectiveIso, timezone);
      const weekStartDate = getWeekStartMonday(localDate);

      const countRes = await tx.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
         FROM parental_alerts
         WHERE student_id = $1
           AND week_start_date = $2
           AND delivery_channel = 'IMMEDIATE'`,
        [eff.student_id, weekStartDate],
      );
      const immediateCount = Number(countRes.rows[0]?.cnt ?? 0);
      const deliveryChannel: 'IMMEDIATE' | 'WEEKLY_DIGEST' =
        immediateCount < 3 ? 'IMMEDIATE' : 'WEEKLY_DIGEST';

      const severity: 'RED' | 'AMBER' =
        ring === 'RING_2'
          ? 'AMBER'
          : eff.effect_kind === 'GUARDRAIL_G4_WAIVER_FAILED'
            ? 'AMBER'
            : 'RED';

      const { title, recommendedAction } = formatAlertCopy(eff.effect_kind, eff.skill_key);

      const insRes = await tx.query<{
        id: string;
        effect_id: string;
        student_id: string;
        skill_key: string;
        ring: 'RING_1' | 'RING_2';
        severity: 'RED' | 'AMBER';
        delivery_channel: 'IMMEDIATE' | 'WEEKLY_DIGEST';
        week_start_date: string;
        title: string;
        recommended_action: string;
        effective_at: Date | string;
        acknowledged_at: Date | string | null;
      }>(
        `INSERT INTO parental_alerts (
           effect_id, family_id, student_id, skill_key, ring, severity,
           delivery_channel, week_start_date, title, recommended_action, effective_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (effect_id) DO NOTHING
         RETURNING id, effect_id, student_id, skill_key, ring, severity,
                   delivery_channel, week_start_date::text AS week_start_date,
                   title, recommended_action, effective_at, acknowledged_at`,
        [
          eff.id,
          eff.family_id,
          eff.student_id,
          eff.skill_key,
          ring,
          severity,
          deliveryChannel,
          weekStartDate,
          title,
          recommendedAction,
          effectiveIso,
        ],
      );

      await tx.query(`UPDATE domain_effects SET processed_at = now() WHERE id = $1`, [eff.id]);

      const row = insRes.rows[0];
      if (row) {
        const record: ParentalAlertRecord = {
          id: row.id,
          effectId: row.effect_id,
          studentId: row.student_id,
          skillKey: row.skill_key,
          ring: row.ring,
          severity: row.severity,
          deliveryChannel: row.delivery_channel,
          weekStartDate: row.week_start_date,
          title: row.title,
          recommendedAction: row.recommended_action,
          effectiveAt:
            row.effective_at instanceof Date
              ? row.effective_at.toISOString()
              : new Date(row.effective_at).toISOString(),
          acknowledgedAt: row.acknowledged_at
            ? new Date(row.acknowledged_at).toISOString()
            : null,
        };
        if (record.deliveryChannel === 'IMMEDIATE') {
          immediateAlerts.push(record);
        } else {
          digestAlerts.push(record);
        }
      }
    }

    return {
      processedCount: pendingRes.rows.length,
      immediateAlerts,
      digestAlerts,
      skippedRing3Count,
    };
  });
}
