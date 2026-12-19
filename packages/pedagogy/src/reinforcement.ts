import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  AdaptiveReinforcementItem,
  AdaptiveReinforcementList,
  SimulationErrorCategory,
} from './types.ts';

export async function generateAdaptiveReinforcementList(
  db: SqlExecutor,
  input: { familyId: string; studentId: string; limit?: number },
): Promise<AdaptiveReinforcementList> {
  const limit = Math.max(1, Math.min(12, Math.round(input.limit ?? 5)));

  const statsMap = new Map<
    string,
    {
      skillKey: string;
      subject: string;
      errorCount: number;
      masteryState: string;
      categoryCounts: Record<string, number>;
      reasons: string[];
    }
  >();

  const ensureEntry = (skillKey: string, subject: string) => {
    let cur = statsMap.get(skillKey);
    if (!cur) {
      cur = {
        skillKey,
        subject,
        errorCount: 0,
        masteryState: 'NOT_STARTED',
        categoryCounts: {},
        reasons: [],
      };
      statsMap.set(skillKey, cur);
    }
    return cur;
  };

  // 1) Erros em simulados
  const simErrRes = await db.query<{
    skill_key: string;
    subject: string;
    error_category: SimulationErrorCategory | null;
  }>(
    `SELECT sa.skill_key, sa.subject, sa.error_category
     FROM simulation_answers sa
     JOIN simulation_runs sr ON sr.id = sa.simulation_id
     WHERE sr.student_id = $1 AND sr.family_id = $2 AND sa.is_correct = false`,
    [input.studentId, input.familyId],
  );
  for (const row of simErrRes.rows) {
    const entry = ensureEntry(row.skill_key, row.subject);
    entry.errorCount += 1;
    if (row.error_category) {
      entry.categoryCounts[row.error_category] = (entry.categoryCounts[row.error_category] ?? 0) + 1;
    }
    if (!entry.reasons.includes('Erros em simulado')) {
      entry.reasons.push('Erros em simulado');
    }
  }

  // 2) Habilidades AT_RISK / IN_PROGRESS
  const masteryRes = await db.query<{ skill_key: string; state: string; subject: string }>(
    `SELECT DISTINCT ON (sms.skill_key) sms.skill_key, sms.state::text AS state, s.subject
     FROM skill_mastery_states sms
     JOIN skills s ON s.skill_key = sms.skill_key
     WHERE sms.student_id = $1 AND sms.state IN ('AT_RISK', 'IN_PROGRESS')`,
    [input.studentId],
  );
  for (const row of masteryRes.rows) {
    const entry = ensureEntry(row.skill_key, row.subject);
    entry.masteryState = row.state;
    const label = row.state === 'AT_RISK' ? 'Habilidade em risco' : 'Em aprendizagem';
    if (!entry.reasons.includes(label)) {
      entry.reasons.push(label);
    }
    if (row.state === 'AT_RISK') {
      entry.errorCount += 2; // peso maior na priorização
    }
  }

  // 3) Tentativas incorretas recentes (attempt_events)
  const attRes = await db.query<{ skill_key: string; subject: string; cnt: number }>(
    `SELECT ae.skill_key, s.subject, COUNT(*)::int AS cnt
     FROM attempt_events ae
     JOIN skills s ON s.skill_key = ae.skill_key
     LEFT JOIN item_options io
       ON io.item_key = ae.item_key
      AND io.item_revision = ae.item_revision
      AND io.option_key = (ae.raw_response->>'option_key')
     WHERE ae.student_id = $1 AND COALESCE(io.is_correct, false) = false
     GROUP BY ae.skill_key, s.subject`,
    [input.studentId],
  );
  for (const row of attRes.rows) {
    const entry = ensureEntry(row.skill_key, row.subject);
    entry.errorCount += Number(row.cnt);
    if (!entry.reasons.includes('Erros na prática')) {
      entry.reasons.push('Erros na prática');
    }
  }

  const ranked = [...statsMap.values()]
    .sort((a, b) => b.errorCount - a.errorCount || a.skillKey.localeCompare(b.skillKey))
    .slice(0, limit);

  const items: AdaptiveReinforcementItem[] = [];
  for (const entry of ranked) {
    let dominantErrorCategory: SimulationErrorCategory | null = null;
    let maxCatCount = 0;
    for (const [cat, cnt] of Object.entries(entry.categoryCounts)) {
      if (cnt > maxCatCount) {
        maxCatCount = cnt;
        dominantErrorCategory = cat as SimulationErrorCategory;
      }
    }

    const recRes = await db.query<{ item_key: string; content: Record<string, unknown> }>(
      `SELECT DISTINCT ON (item_key) item_key, content
       FROM items
       WHERE skill_key = $1 AND review_status = 'PUBLISHED'
       ORDER BY item_key ASC
       LIMIT 2`,
      [entry.skillKey],
    );

    const guideRes = await db.query<{ id: string; title: string }>(
      `SELECT id, title
       FROM learning_materials
       WHERE skill_key = $1
         AND material_type = 'STUDY_GUIDE'
         AND (family_id IS NULL OR family_id = $2)
       ORDER BY (family_id IS NOT NULL) DESC
       LIMIT 1`,
      [entry.skillKey, input.familyId],
    );

    items.push({
      skillKey: entry.skillKey,
      subject: entry.subject,
      reason: entry.reasons.join(' · ') || 'Reforço recomendado',
      errorCount: entry.errorCount,
      dominantErrorCategory,
      masteryState: entry.masteryState,
      recommendedItems: recRes.rows.map((r) => ({
        itemKey: r.item_key,
        prompt: String(r.content?.['prompt'] ?? r.item_key),
      })),
      studyGuideId: guideRes.rows[0]?.id ?? null,
      studyGuideTitle: guideRes.rows[0]?.title ?? null,
    });
  }

  return {
    studentId: input.studentId,
    generatedAt: new Date().toISOString(),
    items,
  };
}
