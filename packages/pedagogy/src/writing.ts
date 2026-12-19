import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  ArgumentativeWritingPrompt,
  WritingRubricEvaluation,
  WritingRubricScores,
  WritingSubmissionRecord,
} from './types.ts';

export const ARGUMENTATIVE_WRITING_PROMPTS: readonly ArgumentativeWritingPrompt[] = [
  {
    promptKey: 'WRIT.EF06.LEITURA_DIARIA',
    targetGrade: 6,
    skillKey: 'PORT.EF06.PROD.PARAGRAFO_ARG',
    title: 'Parágrafo argumentativo: leitura diária de 20 minutos',
    statement:
      'Escreva um parágrafo defendendo se a família deveria reservar 20 minutos diários de leitura livre sem telas. Apresente sua ideia principal, uma justificativa clara e um exemplo concreto.',
    minWords: 50,
    checklist: [
      'Apresentou uma frase inicial clara com sua posição (tópico frasal)?',
      'Explicou pelo menos um motivo forte para sustentar sua ideia?',
      'Incluiu um exemplo concreto ou situação real?',
    ],
  },
  {
    promptKey: 'WRIT.EF07.HORTA_COMUNITARIA',
    targetGrade: 7,
    skillKey: 'PORT.EF07.PROD.ARTIGO_OPINIAO',
    title: 'Artigo de opinião: hortas comunitárias no bairro',
    statement:
      'Redija um artigo de opinião curto defendendo a criação de uma horta comunitária em um espaço livre do bairro. Organize em introdução com tese, dois argumentos distintos e conclusão.',
    minWords: 90,
    checklist: [
      'Tese explícita logo na introdução?',
      'Dois argumentos diferentes (ex.: saúde e convivência)?',
      'Conectivos ligando bem os parágrafos?',
      'Conclusão retoma a ideia principal?',
    ],
  },
  {
    promptKey: 'WRIT.EF08.TELAS_ESTUDO',
    targetGrade: 8,
    skillKey: 'PORT.EF08.PROD.CONTRA_ARG',
    title: 'Contra-argumentação: uso de celular durante os estudos',
    statement:
      'Escreva um texto argumentativo analisando o uso do celular durante a rotina de estudos. Apresente sua tese, cite um argumento contrário ao seu ponto de vista e refute-o com respeito e lógica.',
    minWords: 120,
    checklist: [
      'Tese clara e consistente do início ao fim?',
      'Antecipou um contra-argumento justo (sem distorcer)?',
      'Refutou a objeção com evidência ou raciocínio lógico?',
      'Vocabulário formal e pontuação revisada?',
    ],
  },
  {
    promptKey: 'WRIT.EF09.HABITOS_SUSTENTAVEIS',
    targetGrade: 9,
    skillKey: 'PORT.EF09.PROD.DISSERTACAO_ARG',
    title: 'Dissertação argumentativa: consumo consciente e reciclagem',
    statement:
      'Produza um texto dissertativo-argumentativo sobre como transformar hábitos cotidianos de consumo e reciclagem na comunidade. Apresente contextualização, tese, dois parágrafos de desenvolvimento e conclusão com proposta prática.',
    minWords: 160,
    checklist: [
      'Introdução contextualiza o tema e expõe a tese?',
      'Dois parágrafos de desenvolvimento complementares e coesos?',
      'Domínio da norma padrão (concordância, regência, pontuação)?',
      'Conclusão traz encaminhamento concreto (quem faz, o que faz e como)?',
    ],
  },
];

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function assertScoreInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 5) {
    throw new Error(`Pontuação inválida em '${label}': informe um inteiro entre 0 e 5.`);
  }
}

export function evaluateWritingRubric(scores: WritingRubricScores): WritingRubricEvaluation {
  assertScoreInt(scores.thesisClarity, 'thesisClarity');
  assertScoreInt(scores.argumentEvidence, 'argumentEvidence');
  assertScoreInt(scores.cohesionCoherence, 'cohesionCoherence');
  assertScoreInt(scores.standardNorm, 'standardNorm');

  const totalScore =
    scores.thesisClarity +
    scores.argumentEvidence +
    scores.cohesionCoherence +
    scores.standardNorm;
  const maxScore = 20 as const;
  const percentage = Number((totalScore / maxScore).toFixed(4));

  const guidance: string[] = [];
  if (scores.thesisClarity < 3) {
    guidance.push('Deixe a tese (ponto de vista central) mais explícita já no primeiro parágrafo.');
  }
  if (scores.argumentEvidence < 3) {
    guidance.push('Substitua opiniões genéricas por motivos claros, exemplos concretos ou dados.');
  }
  if (scores.cohesionCoherence < 3) {
    guidance.push('Use conectivos variados (portanto, além disso, embora) para ligar ideias e parágrafos.');
  }
  if (scores.standardNorm < 3) {
    guidance.push('Revise pontuação, concordância verbal/nominal e ortografia na norma padrão.');
  }

  const allAtLeast3 =
    scores.thesisClarity >= 3 &&
    scores.argumentEvidence >= 3 &&
    scores.cohesionCoherence >= 3 &&
    scores.standardNorm >= 3;

  const band: WritingRubricEvaluation['band'] =
    totalScore >= 16 && allAtLeast3
      ? 'CONSOLIDATED_READY'
      : totalScore >= 12 && allAtLeast3
        ? 'DEVELOPING'
        : 'NEEDS_REVISION';

  return {
    totalScore,
    maxScore,
    percentage,
    band,
    guidance,
  };
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

interface WritingRow {
  id: string;
  family_id: string;
  student_id: string;
  skill_key: string;
  prompt_title: string;
  prompt_statement: string;
  draft_text: string;
  word_count: number;
  status: 'SUBMITTED' | 'EVALUATED' | 'REVISION_REQUESTED';
  rubric_scores: WritingRubricScores | null;
  total_score: number | null;
  feedback_summary: string | null;
  evaluated_by_account_id: string | null;
  submitted_at: Date | string;
  evaluated_at: Date | string | null;
}

function mapWritingRow(r: WritingRow): WritingSubmissionRecord {
  const evaluation = r.rubric_scores ? evaluateWritingRubric(r.rubric_scores) : null;
  return {
    id: r.id,
    familyId: r.family_id,
    studentId: r.student_id,
    skillKey: r.skill_key,
    promptTitle: r.prompt_title,
    promptStatement: r.prompt_statement,
    draftText: r.draft_text,
    wordCount: r.word_count,
    status: r.status,
    rubricScores: r.rubric_scores,
    totalScore: r.total_score,
    evaluation,
    feedbackSummary: r.feedback_summary,
    evaluatedByAccountId: r.evaluated_by_account_id,
    submittedAt: toIso(r.submitted_at),
    evaluatedAt: r.evaluated_at ? toIso(r.evaluated_at) : null,
  };
}

export async function submitArgumentativeWriting(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    skillKey: string;
    promptTitle: string;
    promptStatement: string;
    draftText: string;
  },
): Promise<WritingSubmissionRecord> {
  const draft = (input.draftText ?? '').trim();
  if (draft.length < 20) {
    throw new Error('O texto precisa ter ao menos 20 caracteres.');
  }
  const promptTitle = (input.promptTitle ?? '').trim();
  const promptStatement = (input.promptStatement ?? '').trim();
  if (!promptTitle || !promptStatement) {
    throw new Error('promptTitle e promptStatement são obrigatórios.');
  }
  const wordCount = Math.max(1, countWords(draft));

  const res = await db.query<WritingRow>(
    `INSERT INTO writing_submissions (
       family_id, student_id, skill_key, prompt_title, prompt_statement,
       draft_text, word_count, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'SUBMITTED')
     RETURNING id, family_id, student_id, skill_key, prompt_title, prompt_statement,
               draft_text, word_count, status, rubric_scores, total_score,
               feedback_summary, evaluated_by_account_id, submitted_at, evaluated_at`,
    [input.familyId, input.studentId, input.skillKey, promptTitle, promptStatement, draft, wordCount],
  );
  return mapWritingRow(res.rows[0]!);
}

export async function evaluateWritingSubmission(
  db: SqlExecutor,
  input: {
    familyId: string;
    studentId: string;
    submissionId: string;
    scores: WritingRubricScores;
    feedbackSummary?: string | null;
    evaluatedByAccountId: string;
  },
): Promise<WritingSubmissionRecord | null> {
  const evaluation = evaluateWritingRubric(input.scores);
  const nextStatus =
    evaluation.band === 'NEEDS_REVISION' ? 'REVISION_REQUESTED' : 'EVALUATED';

  const res = await db.query<WritingRow>(
    `UPDATE writing_submissions
     SET status = $4,
         rubric_scores = $5::jsonb,
         total_score = $6,
         feedback_summary = $7,
         evaluated_by_account_id = $8,
         evaluated_at = now()
     WHERE id = $1 AND student_id = $2 AND family_id = $3
     RETURNING id, family_id, student_id, skill_key, prompt_title, prompt_statement,
               draft_text, word_count, status, rubric_scores, total_score,
               feedback_summary, evaluated_by_account_id, submitted_at, evaluated_at`,
    [
      input.submissionId,
      input.studentId,
      input.familyId,
      nextStatus,
      JSON.stringify(input.scores),
      evaluation.totalScore,
      input.feedbackSummary ?? null,
      input.evaluatedByAccountId,
    ],
  );
  const row = res.rows[0];
  return row ? mapWritingRow(row) : null;
}

export async function listStudentWritingSubmissions(
  db: SqlExecutor,
  studentId: string,
): Promise<WritingSubmissionRecord[]> {
  const res = await db.query<WritingRow>(
    `SELECT id, family_id, student_id, skill_key, prompt_title, prompt_statement,
            draft_text, word_count, status, rubric_scores, total_score,
            feedback_summary, evaluated_by_account_id, submitted_at, evaluated_at
     FROM writing_submissions
     WHERE student_id = $1
     ORDER BY submitted_at DESC`,
    [studentId],
  );
  return res.rows.map(mapWritingRow);
}
