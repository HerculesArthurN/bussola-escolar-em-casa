import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  AreaScoreBand,
  EnemCompetencyScores,
  EnemEssayEvaluationRecord,
  ExamAreaWeights,
  ExamBandEstimate,
  ExamProfileRecord,
  SisuCoursePreset,
} from './types.ts';

export const ESTIMATE_DISCLAIMER =
  'Estimativa formativa baseada em simulados — não é nota oficial do ENEM ou SiSU.';

export const SISU_COURSE_PRESETS: readonly SisuCoursePreset[] = [
  {
    presetKey: 'MEDICINA',
    examName: 'ENEM / SiSU',
    courseName: 'Medicina',
    weights: { languages: 2, math: 2, nature: 4, humanities: 2, essay: 4 },
    targetCutoff: 790,
  },
  {
    presetKey: 'ENGENHARIA',
    examName: 'ENEM / SiSU',
    courseName: 'Engenharia',
    weights: { languages: 2, math: 4, nature: 3, humanities: 1, essay: 2 },
    targetCutoff: 735,
  },
  {
    presetKey: 'DIREITO',
    examName: 'ENEM / SiSU',
    courseName: 'Direito',
    weights: { languages: 3, math: 1, nature: 1, humanities: 4, essay: 4 },
    targetCutoff: 750,
  },
  {
    presetKey: 'COMPUTACAO',
    examName: 'ENEM / SiSU',
    courseName: 'Ciência da Computação',
    weights: { languages: 2, math: 4, nature: 3, humanities: 1, essay: 2 },
    targetCutoff: 745,
  },
];

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function validateWeights(weights: ExamAreaWeights): ExamAreaWeights {
  const keys: Array<keyof ExamAreaWeights> = ['languages', 'math', 'nature', 'humanities', 'essay'];
  let sum = 0;
  for (const k of keys) {
    const v = Number(weights[k]);
    if (!Number.isFinite(v) || v < 0 || v > 10) {
      throw new Error(`Peso inválido para '${k}' (informe entre 0 e 10).`);
    }
    sum += v;
  }
  if (sum <= 0) {
    throw new Error('A soma dos pesos deve ser maior que zero.');
  }
  return {
    languages: Number(weights.languages),
    math: Number(weights.math),
    nature: Number(weights.nature),
    humanities: Number(weights.humanities),
    essay: Number(weights.essay),
  };
}

function subjectToArea(subject: string): keyof ExamAreaWeights {
  const s = subject.toUpperCase();
  if (s === 'MATEMATICA') return 'math';
  if (s === 'FISICA' || s === 'QUIMICA' || s === 'BIOLOGIA') return 'nature';
  if (s === 'HISTORIA' || s === 'GEOGRAFIA' || s === 'FILOSOFIA' || s === 'SOCIOLOGIA') return 'humanities';
  return 'languages';
}

export function computeWeightedExamEstimate(input: {
  studentId: string;
  profile: ExamProfileRecord | null;
  areaStats: Partial<Record<keyof ExamAreaWeights, { correct: number; total: number }>>;
  coherenceIndex: number;
  latestEssayScore?: number | null;
}): ExamBandEstimate {
  const weights: ExamAreaWeights = input.profile?.weights ?? {
    languages: 1,
    math: 1,
    nature: 1,
    humanities: 1,
    essay: 1,
  };
  const coherence = Math.max(0, Math.min(1, Number.isFinite(input.coherenceIndex) ? input.coherenceIndex : 0.6));
  const halfSpread = Math.round(55 - coherence * 30); // 25..55 pts

  const areas: Array<keyof ExamAreaWeights> = ['languages', 'math', 'nature', 'humanities', 'essay'];
  const areaBands: AreaScoreBand[] = areas.map((area) => {
    if (area === 'essay') {
      const score = input.latestEssayScore !== null && input.latestEssayScore !== undefined
        ? Math.max(0, Math.min(1000, input.latestEssayScore))
        : 600;
      const spread = input.latestEssayScore !== null && input.latestEssayScore !== undefined ? 40 : 80;
      return {
        area,
        accuracyPct: Number((score / 1000).toFixed(4)),
        min: Math.max(0, Math.round(score - spread)),
        max: Math.min(1000, Math.round(score + spread)),
        mid: Math.round(score),
        sampleCount: input.latestEssayScore !== null && input.latestEssayScore !== undefined ? 1 : 0,
      };
    }

    const st = input.areaStats[area];
    const sampleCount = st?.total ?? 0;
    const accuracy = sampleCount > 0 ? st!.correct / sampleCount : 0.5;
    const baseMid = 340 + accuracy * 520 + (coherence - 0.5) * 40;
    const mid = Math.max(300, Math.min(950, Math.round(baseMid)));
    const areaSpread = sampleCount > 0 ? halfSpread : 65;
    return {
      area,
      accuracyPct: Number(accuracy.toFixed(4)),
      min: Math.max(300, mid - areaSpread),
      max: Math.min(950, mid + areaSpread),
      mid,
      sampleCount,
    };
  });

  let wSum = 0;
  let wMin = 0;
  let wMax = 0;
  let wMid = 0;
  for (const band of areaBands) {
    const w = weights[band.area];
    wSum += w;
    wMin += w * band.min;
    wMax += w * band.max;
    wMid += w * band.mid;
  }

  const weightedMin = Math.round(wMin / wSum);
  const weightedMax = Math.round(wMax / wSum);
  const weightedMid = Math.round(wMid / wSum);
  const targetCutoff = input.profile?.targetCutoff ?? null;

  return {
    studentId: input.studentId,
    profile: input.profile,
    areaBands,
    weightedMin,
    weightedMax,
    weightedMid,
    targetCutoff,
    gapToCutoff: targetCutoff !== null ? weightedMid - targetCutoff : null,
    coherenceIndex: Number(coherence.toFixed(4)),
    disclaimer: ESTIMATE_DISCLAIMER,
  };
}

function snap40(score: number): number {
  return Math.max(0, Math.min(200, Math.round(score / 40) * 40));
}

function countMatches(text: string, terms: readonly string[]): number {
  const lower = text.toLowerCase();
  return terms.reduce((acc, t) => (lower.includes(t) ? acc + 1 : acc), 0);
}

export function evaluateEnemEssayAssisted(essayText: string): {
  scores: EnemCompetencyScores;
  total: number;
  feedback: string[];
  disclaimer: string;
} {
  const text = (essayText ?? '').trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter((p) => p.length > 20).length;
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 10).length;

  const slangHits = countMatches(text, ['vc', 'pq', 'tb', 'tbm', 'blz', 'kkk', 'tipo assim']);
  const c1Raw = Math.min(200, (words >= 120 ? 120 : words >= 60 ? 80 : 40) + (sentences >= 4 ? 80 : 40) - slangHits * 40);
  const c1 = snap40(c1Raw);

  const repertoireHits = countMatches(text, [
    'dados', 'estudo', 'pesquisa', 'história', 'historia', 'constituição', 'constituicao',
    'sociedade', 'autor', 'filósofo', 'filosofo', 'ibge', 'unesco', 'lei', 'século', 'seculo',
  ]);
  const c2 = snap40((paragraphs >= 3 ? 120 : paragraphs >= 2 ? 80 : 40) + Math.min(80, repertoireHits * 40));

  const argHits = countMatches(text, [
    'porque', 'visto que', 'uma vez que', 'consequência', 'consequencia',
    'evidencia', 'evidência', 'demonstra', 'causa', 'impacto', 'problema', 'desafio',
  ]);
  const c3 = snap40(40 + Math.min(160, argHits * 40));

  const cohesiveHits = countMatches(text, [
    'portanto', 'além disso', 'alem disso', 'contudo', 'embora', 'entretanto',
    'dessa forma', 'nesse sentido', 'por conseguinte', 'todavia', 'logo', 'assim',
  ]);
  const c4 = snap40(40 + Math.min(160, cohesiveHits * 40));

  const hasAgent = countMatches(text, ['estado', 'governo', 'escola', 'ministério', 'ministerio', 'família', 'familia', 'mídia', 'midia', 'prefeitura', 'comunidade']) > 0;
  const hasAction = countMatches(text, ['promover', 'criar', 'ampliar', 'implementar', 'garantir', 'incentivar', 'investir', 'desenvolver']) > 0;
  const hasMeans = countMatches(text, ['por meio de', 'mediante', 'através de', 'atraves de', 'com apoio de']) > 0;
  const hasEffect = countMatches(text, ['a fim de', 'para que', 'com o objetivo de', 'visando']) > 0;
  const c5Parts = [hasAgent, hasAction, hasMeans, hasEffect].filter(Boolean).length;
  const c5 = snap40(c5Parts * 40 + (c5Parts === 4 ? 40 : 0));

  const scores: EnemCompetencyScores = { c1, c2, c3, c4, c5 };
  const total = c1 + c2 + c3 + c4 + c5;

  const feedback: string[] = [];
  if (c1 < 160) feedback.push('C1: revise extensão das frases, pontuação e evite abreviações informais.');
  if (c2 < 160) feedback.push('C2: organize em 3+ parágrafos e inclua repertório (dados, história ou legislação).');
  if (c3 < 160) feedback.push('C3: aprofunde relações de causa e consequência defendendo claramente sua tese.');
  if (c4 < 160) feedback.push('C4: varie operadores coesivos (além disso, contudo, portanto, dessa forma).');
  if (c5 < 160) feedback.push('C5: complete a proposta de intervenção com agente, ação, meio e finalidade.');

  return { scores, total, feedback, disclaimer: ESTIMATE_DISCLAIMER };
}

export function checkEnemDiscrepancy(
  assisted: EnemCompetencyScores,
  human: EnemCompetencyScores,
): boolean {
  const keys: Array<keyof EnemCompetencyScores> = ['c1', 'c2', 'c3', 'c4', 'c5'];
  let aTotal = 0;
  let hTotal = 0;
  for (const k of keys) {
    aTotal += assisted[k];
    hTotal += human[k];
    if (Math.abs(human[k] - assisted[k]) > 80) {
      return true;
    }
  }
  return Math.abs(hTotal - aTotal) > 100;
}

function assertEnemScore(val: number, label: string): void {
  if (!Number.isInteger(val) || val < 0 || val > 200) {
    throw new Error(`Competência '${label}' deve ser um inteiro entre 0 e 200.`);
  }
}

interface ExamProfileRow {
  id: string;
  family_id: string;
  student_id: string;
  exam_name: string;
  course_name: string;
  weights: ExamAreaWeights;
  target_cutoff: number | null;
  is_active: boolean;
  created_at: Date | string;
}

function mapProfile(r: ExamProfileRow): ExamProfileRecord {
  return {
    id: r.id,
    familyId: r.family_id,
    studentId: r.student_id,
    examName: r.exam_name,
    courseName: r.course_name,
    weights: r.weights,
    targetCutoff: r.target_cutoff,
    isActive: r.is_active,
    createdAt: toIso(r.created_at),
  };
}

export async function saveExamProfile(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    examName: string;
    courseName: string;
    weights: ExamAreaWeights;
    targetCutoff?: number | null;
  },
): Promise<ExamProfileRecord> {
  const examName = (input.examName ?? '').trim();
  const courseName = (input.courseName ?? '').trim();
  if (examName.length < 2 || courseName.length < 2) {
    throw new Error('Informe exame e curso desejado.');
  }
  const cleanWeights = validateWeights(input.weights);
  const cutoff =
    input.targetCutoff !== null && input.targetCutoff !== undefined
      ? Math.round(Number(input.targetCutoff))
      : null;
  if (cutoff !== null && (cutoff < 300 || cutoff > 1000)) {
    throw new Error('Nota de corte deve estar entre 300 e 1000.');
  }

  await db.query(
    `UPDATE exam_profiles SET is_active = false WHERE student_id = $1 AND family_id = $2`,
    [input.studentId, input.familyId],
  );
  const ins = await db.query<ExamProfileRow>(
    `INSERT INTO exam_profiles (family_id, student_id, exam_name, course_name, weights, target_cutoff, is_active)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, true)
     RETURNING id, family_id, student_id, exam_name, course_name, weights, target_cutoff, is_active, created_at`,
    [input.familyId, input.studentId, examName, courseName, JSON.stringify(cleanWeights), cutoff],
  );
  return mapProfile(ins.rows[0]!);
}

export async function listExamProfiles(
  db: SqlExecutor,
  studentId: string,
): Promise<ExamProfileRecord[]> {
  const res = await db.query<ExamProfileRow>(
    `SELECT id, family_id, student_id, exam_name, course_name, weights, target_cutoff, is_active, created_at
     FROM exam_profiles
     WHERE student_id = $1
     ORDER BY is_active DESC, created_at DESC`,
    [studentId],
  );
  return res.rows.map(mapProfile);
}

export async function computeStudentExamBandEstimate(
  db: SqlExecutor,
  studentId: string,
): Promise<ExamBandEstimate> {
  const profiles = await listExamProfiles(db, studentId);
  const activeProfile = profiles.find((p) => p.isActive) ?? profiles[0] ?? null;

  const ansRes = await db.query<{ subject: string; is_correct: boolean }>(
    `SELECT sa.subject, sa.is_correct
     FROM simulation_answers sa
     JOIN simulation_runs sr ON sr.id = sa.simulation_id
     WHERE sr.student_id = $1`,
    [studentId],
  );

  const areaStats: Partial<Record<keyof ExamAreaWeights, { correct: number; total: number }>> = {};
  for (const row of ansRes.rows) {
    const area = subjectToArea(row.subject);
    const cur = areaStats[area] ?? { correct: 0, total: 0 };
    cur.total += 1;
    if (row.is_correct) cur.correct += 1;
    areaStats[area] = cur;
  }

  const cohRes = await db.query<{ avg_coh: number | null }>(
    `SELECT AVG(coherence_index) AS avg_coh
     FROM simulation_runs
     WHERE student_id = $1 AND status = 'COMPLETED' AND coherence_index IS NOT NULL`,
    [studentId],
  );
  const coherenceIndex = cohRes.rows[0]?.avg_coh !== null && cohRes.rows[0]?.avg_coh !== undefined
    ? Number(cohRes.rows[0].avg_coh)
    : 0.6;

  const essayRes = await db.query<{ score: number }>(
    `SELECT COALESCE(human_total, assisted_total) AS score
     FROM enem_essay_evaluations
     WHERE student_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [studentId],
  );
  const latestEssayScore = essayRes.rows[0]?.score ?? null;

  return computeWeightedExamEstimate({
    studentId,
    profile: activeProfile,
    areaStats,
    coherenceIndex,
    latestEssayScore,
  });
}

interface EnemEssayRow {
  id: string;
  family_id: string;
  student_id: string;
  submission_id: string | null;
  essay_text: string;
  assisted_scores: EnemCompetencyScores;
  assisted_total: number;
  assisted_feedback: string[];
  human_scores: EnemCompetencyScores | null;
  human_total: number | null;
  human_reviewed_by_account_id: string | null;
  discrepancy_flagged: boolean;
  created_at: Date | string;
  reviewed_at: Date | string | null;
}

function mapEssay(r: EnemEssayRow): EnemEssayEvaluationRecord {
  return {
    id: r.id,
    familyId: r.family_id,
    studentId: r.student_id,
    submissionId: r.submission_id,
    essayText: r.essay_text,
    assistedScores: r.assisted_scores,
    assistedTotal: r.assisted_total,
    assistedFeedback: Array.isArray(r.assisted_feedback) ? r.assisted_feedback : [],
    humanScores: r.human_scores,
    humanTotal: r.human_total,
    humanReviewedByAccountId: r.human_reviewed_by_account_id,
    discrepancyFlagged: r.discrepancy_flagged,
    createdAt: toIso(r.created_at),
    reviewedAt: r.reviewed_at ? toIso(r.reviewed_at) : null,
    disclaimer: ESTIMATE_DISCLAIMER,
  };
}

export async function createAssistedEnemEvaluation(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    essayText: string;
    submissionId?: string | null;
  },
): Promise<EnemEssayEvaluationRecord> {
  const text = (input.essayText ?? '').trim();
  if (text.length < 50) {
    throw new Error('A redação precisa ter ao menos 50 caracteres para análise C1–C5.');
  }
  const assisted = evaluateEnemEssayAssisted(text);
  const res = await db.query<EnemEssayRow>(
    `INSERT INTO enem_essay_evaluations (
       family_id, student_id, submission_id, essay_text,
       assisted_scores, assisted_total, assisted_feedback
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb)
     RETURNING id, family_id, student_id, submission_id, essay_text,
               assisted_scores, assisted_total, assisted_feedback,
               human_scores, human_total, human_reviewed_by_account_id,
               discrepancy_flagged, created_at, reviewed_at`,
    [
      input.familyId,
      input.studentId,
      input.submissionId ?? null,
      text,
      JSON.stringify(assisted.scores),
      assisted.total,
      JSON.stringify(assisted.feedback),
    ],
  );
  return mapEssay(res.rows[0]!);
}

export async function reviewEnemEssayHuman(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    evaluationId: string;
    scores: EnemCompetencyScores;
    reviewedByAccountId: string;
  },
): Promise<EnemEssayEvaluationRecord | null> {
  assertEnemScore(input.scores.c1, 'c1');
  assertEnemScore(input.scores.c2, 'c2');
  assertEnemScore(input.scores.c3, 'c3');
  assertEnemScore(input.scores.c4, 'c4');
  assertEnemScore(input.scores.c5, 'c5');

  const existingRes = await db.query<{ assisted_scores: EnemCompetencyScores }>(
    `SELECT assisted_scores FROM enem_essay_evaluations
     WHERE id = $1 AND student_id = $2 AND family_id = $3`,
    [input.evaluationId, input.studentId, input.familyId],
  );
  const existing = existingRes.rows[0];
  if (!existing) return null;

  const humanTotal =
    input.scores.c1 + input.scores.c2 + input.scores.c3 + input.scores.c4 + input.scores.c5;
  const discrepancy = checkEnemDiscrepancy(existing.assisted_scores, input.scores);

  const upd = await db.query<EnemEssayRow>(
    `UPDATE enem_essay_evaluations
     SET human_scores = $4::jsonb,
         human_total = $5,
         human_reviewed_by_account_id = $6,
         discrepancy_flagged = $7,
         reviewed_at = now()
     WHERE id = $1 AND student_id = $2 AND family_id = $3
     RETURNING id, family_id, student_id, submission_id, essay_text,
               assisted_scores, assisted_total, assisted_feedback,
               human_scores, human_total, human_reviewed_by_account_id,
               discrepancy_flagged, created_at, reviewed_at`,
    [
      input.evaluationId,
      input.studentId,
      input.familyId,
      JSON.stringify(input.scores),
      humanTotal,
      input.reviewedByAccountId,
      discrepancy,
    ],
  );
  return upd.rows[0] ? mapEssay(upd.rows[0]) : null;
}

export async function listEnemEssayEvaluations(
  db: SqlExecutor,
  studentId: string,
): Promise<EnemEssayEvaluationRecord[]> {
  const res = await db.query<EnemEssayRow>(
    `SELECT id, family_id, student_id, submission_id, essay_text,
            assisted_scores, assisted_total, assisted_feedback,
            human_scores, human_total, human_reviewed_by_account_id,
            discrepancy_flagged, created_at, reviewed_at
     FROM enem_essay_evaluations
     WHERE student_id = $1
     ORDER BY created_at DESC`,
    [studentId],
  );
  return res.rows.map(mapEssay);
}
