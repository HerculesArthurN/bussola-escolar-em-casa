import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  SimulationAnswerRecord,
  SimulationErrorCategory,
  SimulationItemPrompt,
  SimulationRunRecord,
} from './types.ts';

export const SIMULATION_DISCLAIMER =
  'Simulado formativo — não é nota oficial do ENEM ou vestibular.';

const VALID_ERROR_CATEGORIES = new Set<string>([
  'CONCEPT_GAP',
  'READING_MISINTERPRETATION',
  'CALCULATION_SLIP',
  'TIME_PRESSURE',
  'GUESS',
]);

interface SimulationRunRow {
  id: string;
  family_id: string;
  student_id: string;
  title: string;
  subjects: string[];
  item_keys: string[];
  time_limit_sec: number;
  elapsed_sec: number | null;
  status: 'IN_PROGRESS' | 'COMPLETED';
  total_items: number;
  correct_count: number | null;
  coherence_index: number | null;
  error_breakdown: Record<string, number>;
  started_at: Date | string;
  completed_at: Date | string | null;
}

interface SimulationAnswerRow {
  id: string;
  simulation_id: string;
  item_key: string;
  skill_key: string;
  subject: string;
  chosen_option: string | null;
  correct_option: string;
  is_correct: boolean;
  response_time_ms: number;
  error_category: SimulationErrorCategory | null;
  error_confirmed_by_user: boolean;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRun(r: SimulationRunRow): SimulationRunRecord {
  return {
    id: r.id,
    familyId: r.family_id,
    studentId: r.student_id,
    title: r.title,
    subjects: r.subjects ?? [],
    itemKeys: r.item_keys ?? [],
    timeLimitSec: r.time_limit_sec,
    elapsedSec: r.elapsed_sec,
    status: r.status,
    totalItems: r.total_items,
    correctCount: r.correct_count,
    coherenceIndex: r.coherence_index,
    errorBreakdown: r.error_breakdown ?? {},
    startedAt: toIso(r.started_at),
    completedAt: r.completed_at ? toIso(r.completed_at) : null,
    disclaimer: SIMULATION_DISCLAIMER,
  };
}

function mapAnswer(r: SimulationAnswerRow): SimulationAnswerRecord {
  return {
    id: r.id,
    simulationId: r.simulation_id,
    itemKey: r.item_key,
    skillKey: r.skill_key,
    subject: r.subject,
    chosenOption: r.chosen_option,
    correctOption: r.correct_option,
    isCorrect: r.is_correct,
    responseTimeMs: r.response_time_ms,
    errorCategory: r.error_category,
    errorConfirmedByUser: r.error_confirmed_by_user,
  };
}

export function suggestErrorCategory(input: {
  isCorrect: boolean;
  responseTimeMs: number;
  expectedDurationMs: number;
}): SimulationErrorCategory | null {
  if (input.isCorrect) return null;
  const expected = Math.max(1000, input.expectedDurationMs);
  if (input.responseTimeMs < expected * 0.25) return 'GUESS';
  if (input.responseTimeMs > expected * 2.5) return 'TIME_PRESSURE';
  return 'CONCEPT_GAP';
}

export function computeCoherenceIndex(
  answers: ReadonlyArray<{ isCorrect: boolean; errorCategory: SimulationErrorCategory | null }>,
): number {
  if (answers.length === 0) return 0;
  const correct = answers.filter((a) => a.isCorrect).length;
  const guessErrors = answers.filter((a) => !a.isCorrect && a.errorCategory === 'GUESS').length;
  const accuracy = correct / answers.length;
  const penalty = (guessErrors / answers.length) * 0.5;
  return Number(Math.max(0, Math.min(1, accuracy - penalty + (1 - accuracy) * 0.15)).toFixed(4));
}

function buildErrorBreakdown(
  answers: ReadonlyArray<{ isCorrect: boolean; errorCategory: SimulationErrorCategory | null }>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const a of answers) {
    if (!a.isCorrect && a.errorCategory) {
      counts[a.errorCategory] = (counts[a.errorCategory] ?? 0) + 1;
    }
  }
  return counts;
}

export async function startSimulation(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    title: string;
    subjects: string[];
    timeLimitSec: number;
    itemLimit?: number;
  },
): Promise<{ run: SimulationRunRecord; items: SimulationItemPrompt[] }> {
  const title = (input.title ?? '').trim();
  if (title.length < 2) throw new Error('Informe um título para o simulado.');
  if (!Array.isArray(input.subjects) || input.subjects.length === 0) {
    throw new Error('Selecione ao menos uma disciplina.');
  }
  const timeLimitSec = Math.round(input.timeLimitSec);
  if (!Number.isFinite(timeLimitSec) || timeLimitSec < 60 || timeLimitSec > 21600) {
    throw new Error('timeLimitSec deve estar entre 60 e 21600 segundos.');
  }
  const limit = Math.max(1, Math.min(40, Math.round(input.itemLimit ?? 8)));

  const itemRes = await db.query<{
    item_key: string;
    skill_key: string;
    subject: string;
    format: string;
    content: Record<string, unknown>;
    expected_duration_ms_by_age: Record<string, unknown>;
  }>(
    `SELECT DISTINCT ON (i.item_key)
            i.item_key, i.skill_key, s.subject, i.format, i.content, i.expected_duration_ms_by_age
     FROM items i
     JOIN skills s ON s.skill_key = i.skill_key
     WHERE i.review_status = 'PUBLISHED'
       AND s.subject = ANY($1::text[])
     ORDER BY i.item_key ASC
     LIMIT $2`,
    [input.subjects, limit],
  );

  if (itemRes.rows.length === 0) {
    throw new Error('Nenhum item publicado encontrado para as disciplinas selecionadas.');
  }

  const itemKeys = itemRes.rows.map((r) => r.item_key);
  const optRes = await db.query<{ item_key: string; option_key: string }>(
    `SELECT item_key, option_key
     FROM item_options
     WHERE item_key = ANY($1::text[]) AND item_revision = 1
     ORDER BY item_key ASC, option_key ASC`,
    [itemKeys],
  );

  const optsByItem = new Map<string, Array<{ optionKey: string }>>();
  for (const row of optRes.rows) {
    const arr = optsByItem.get(row.item_key) ?? [];
    arr.push({ optionKey: row.option_key });
    optsByItem.set(row.item_key, arr);
  }

  const runIns = await db.query<SimulationRunRow>(
    `INSERT INTO simulation_runs (
       family_id, student_id, title, subjects, item_keys, time_limit_sec, status, total_items
     ) VALUES ($1, $2, $3, $4, $5, $6, 'IN_PROGRESS', $7)
     RETURNING id, family_id, student_id, title, subjects, item_keys, time_limit_sec,
               elapsed_sec, status, total_items, correct_count, coherence_index,
               error_breakdown, started_at, completed_at`,
    [input.familyId, input.studentId, title, input.subjects, itemKeys, timeLimitSec, itemKeys.length],
  );

  const items: SimulationItemPrompt[] = itemRes.rows.map((r) => ({
    itemKey: r.item_key,
    skillKey: r.skill_key,
    subject: r.subject,
    format: r.format,
    content: r.content,
    expectedDurationMs: Number(r.expected_duration_ms_by_age?.['default'] ?? 30000),
    options: optsByItem.get(r.item_key) ?? [],
  }));

  return { run: mapRun(runIns.rows[0]!), items };
}

export async function submitSimulation(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    simulationId: string;
    elapsedSec: number;
    answers: Array<{ itemKey: string; chosenOption: string | null; responseTimeMs: number }>;
  },
): Promise<{ run: SimulationRunRecord; answers: SimulationAnswerRecord[]; disclaimer: string }> {
  const runRes = await db.query<SimulationRunRow>(
    `SELECT id, family_id, student_id, title, subjects, item_keys, time_limit_sec,
            elapsed_sec, status, total_items, correct_count, coherence_index,
            error_breakdown, started_at, completed_at
     FROM simulation_runs
     WHERE id = $1 AND student_id = $2 AND family_id = $3`,
    [input.simulationId, input.studentId, input.familyId],
  );
  const run = runRes.rows[0];
  if (!run) throw new Error('Simulado não encontrado.');
  if (run.status === 'COMPLETED') {
    const existingAnswers = await db.query<SimulationAnswerRow>(
      `SELECT id, simulation_id, item_key, skill_key, subject, chosen_option,
              correct_option, is_correct, response_time_ms, error_category, error_confirmed_by_user
       FROM simulation_answers WHERE simulation_id = $1`,
      [run.id],
    );
    return {
      run: mapRun(run),
      answers: existingAnswers.rows.map(mapAnswer),
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }

  const metaRes = await db.query<{
    item_key: string;
    skill_key: string;
    subject: string;
    expected_ms: number;
    correct_option: string;
  }>(
    `SELECT DISTINCT ON (i.item_key)
            i.item_key,
            i.skill_key,
            s.subject,
            COALESCE((i.expected_duration_ms_by_age->>'default')::int, 30000) AS expected_ms,
            o.option_key AS correct_option
     FROM items i
     JOIN skills s ON s.skill_key = i.skill_key
     JOIN item_options o ON o.item_key = i.item_key AND o.item_revision = i.item_revision AND o.is_correct = true
     WHERE i.item_key = ANY($1::text[]) AND i.item_revision = 1`,
    [run.item_keys],
  );
  const metaMap = new Map(metaRes.rows.map((r) => [r.item_key, r]));
  const answerInputMap = new Map(input.answers.map((a) => [a.itemKey, a]));

  const savedAnswers: SimulationAnswerRecord[] = [];
  for (const itemKey of run.item_keys) {
    const meta = metaMap.get(itemKey);
    if (!meta) continue;
    const given = answerInputMap.get(itemKey);
    const chosen = given?.chosenOption ?? null;
    const rtMs = Math.max(0, Math.round(given?.responseTimeMs ?? 0));
    const isCorrect = chosen === meta.correct_option;
    const errorCategory = suggestErrorCategory({
      isCorrect,
      responseTimeMs: rtMs,
      expectedDurationMs: Number(meta.expected_ms || 30000),
    });

    const ins = await db.query<SimulationAnswerRow>(
      `INSERT INTO simulation_answers (
         simulation_id, family_id, item_key, skill_key, subject,
         chosen_option, correct_option, is_correct, response_time_ms, error_category
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, simulation_id, item_key, skill_key, subject, chosen_option,
                 correct_option, is_correct, response_time_ms, error_category, error_confirmed_by_user`,
      [
        run.id,
        input.familyId,
        itemKey,
        meta.skill_key,
        meta.subject,
        chosen,
        meta.correct_option,
        isCorrect,
        rtMs,
        errorCategory,
      ],
    );
    savedAnswers.push(mapAnswer(ins.rows[0]!));
  }

  const correctCount = savedAnswers.filter((a) => a.isCorrect).length;
  const coherenceIndex = computeCoherenceIndex(savedAnswers);
  const errorBreakdown = buildErrorBreakdown(savedAnswers);

  const upd = await db.query<SimulationRunRow>(
    `UPDATE simulation_runs
     SET status = 'COMPLETED',
         elapsed_sec = $2,
         correct_count = $3,
         coherence_index = $4,
         error_breakdown = $5::jsonb,
         completed_at = now()
     WHERE id = $1
     RETURNING id, family_id, student_id, title, subjects, item_keys, time_limit_sec,
               elapsed_sec, status, total_items, correct_count, coherence_index,
               error_breakdown, started_at, completed_at`,
    [run.id, Math.max(0, Math.round(input.elapsedSec)), correctCount, coherenceIndex, JSON.stringify(errorBreakdown)],
  );

  return {
    run: mapRun(upd.rows[0]!),
    answers: savedAnswers,
    disclaimer: SIMULATION_DISCLAIMER,
  };
}

export async function confirmSimulationErrorCategory(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    simulationId: string;
    answerId: string;
    errorCategory: SimulationErrorCategory;
  },
): Promise<{ answer: SimulationAnswerRecord; run: SimulationRunRecord } | null> {
  if (!VALID_ERROR_CATEGORIES.has(input.errorCategory)) {
    throw new Error('Categoria de erro inválida.');
  }
  const ansRes = await db.query<SimulationAnswerRow>(
    `UPDATE simulation_answers sa
     SET error_category = $4, error_confirmed_by_user = true
     FROM simulation_runs sr
     WHERE sa.id = $1
       AND sa.simulation_id = $2
       AND sa.family_id = $3
       AND sr.id = sa.simulation_id
       AND sr.student_id = $5
     RETURNING sa.id, sa.simulation_id, sa.item_key, sa.skill_key, sa.subject,
               sa.chosen_option, sa.correct_option, sa.is_correct,
               sa.response_time_ms, sa.error_category, sa.error_confirmed_by_user`,
    [input.answerId, input.simulationId, input.familyId, input.errorCategory, input.studentId],
  );
  const updatedAns = ansRes.rows[0];
  if (!updatedAns) return null;

  const allAnsRes = await db.query<SimulationAnswerRow>(
    `SELECT id, simulation_id, item_key, skill_key, subject, chosen_option,
            correct_option, is_correct, response_time_ms, error_category, error_confirmed_by_user
     FROM simulation_answers WHERE simulation_id = $1`,
    [input.simulationId],
  );
  const allAns = allAnsRes.rows.map(mapAnswer);
  const breakdown = buildErrorBreakdown(allAns);
  const coherence = computeCoherenceIndex(allAns);

  const updRun = await db.query<SimulationRunRow>(
    `UPDATE simulation_runs
     SET error_breakdown = $2::jsonb, coherence_index = $3
     WHERE id = $1
     RETURNING id, family_id, student_id, title, subjects, item_keys, time_limit_sec,
               elapsed_sec, status, total_items, correct_count, coherence_index,
               error_breakdown, started_at, completed_at`,
    [input.simulationId, JSON.stringify(breakdown), coherence],
  );
  return { answer: mapAnswer(updatedAns), run: mapRun(updRun.rows[0]!) };
}

export async function listStudentSimulations(
  db: SqlExecutor,
  studentId: string,
): Promise<Array<{ run: SimulationRunRecord; answers: SimulationAnswerRecord[] }>> {
  const runsRes = await db.query<SimulationRunRow>(
    `SELECT id, family_id, student_id, title, subjects, item_keys, time_limit_sec,
            elapsed_sec, status, total_items, correct_count, coherence_index,
            error_breakdown, started_at, completed_at
     FROM simulation_runs
     WHERE student_id = $1
     ORDER BY started_at DESC`,
    [studentId],
  );
  const result: Array<{ run: SimulationRunRecord; answers: SimulationAnswerRecord[] }> = [];
  for (const r of runsRes.rows) {
    const ansRes = await db.query<SimulationAnswerRow>(
      `SELECT id, simulation_id, item_key, skill_key, subject, chosen_option,
              correct_option, is_correct, response_time_ms, error_category, error_confirmed_by_user
       FROM simulation_answers WHERE simulation_id = $1 ORDER BY item_key ASC`,
      [r.id],
    );
    result.push({ run: mapRun(r), answers: ansRes.rows.map(mapAnswer) });
  }
  return result;
}
