import { createHash } from 'node:crypto';
import {
  RULES_VERSION,
  computeRing1Idb,
  type MasteryState,
  type SkillMasteryState,
  type SkillNode,
} from '../../domain-engine/src/index.ts';
import type { SqlExecutor } from '../../projector/src/index.ts';
import type {
  GeneratedReportResult,
  ReportSkillSummary,
  StudentReportSnapshotRecord,
} from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderReportHtml(params: {
  displayName: string;
  gradeLevel: number;
  periodStart: string;
  periodEnd: string;
  rulesVersion: string;
  idb: number;
  consolidatedPct: number;
  checkpointsPassed: number;
  fluencyChecksCount: number;
  oralChecksCount: number;
  skills: ReportSkillSummary[];
  skillTitles: Map<string, string>;
  notebookEntries: Array<{
    skillKey: string;
    lessonCompleted: boolean;
    noteText: string;
    questionsText: string;
  }>;
}): string {
  const rows = params.skills
    .map(
      (s) =>
        `<tr><td>${escapeHtml(params.skillTitles.get(s.skillKey) ?? s.skillKey)}</td><td>${escapeHtml(s.subject)}</td><td>${s.targetGrade}º</td><td>${escapeHtml(s.state)}</td><td>${s.consolidatedAt ? escapeHtml(s.consolidatedAt.slice(0, 10)) : '—'}</td></tr>`,
    )
    .join('');

  const readCount = params.notebookEntries.filter((e) => e.lessonCompleted).length;
  const notebookSection =
    params.notebookEntries.length > 0
      ? `<h2>Caderno de Estudo &amp; Aulas Lidas (${readCount} lida(s))</h2>
         <ul>${params.notebookEntries
           .map((e) => {
             const label = escapeHtml(params.skillTitles.get(e.skillKey) ?? e.skillKey);
             const parts: string[] = [];
             if (e.lessonCompleted) parts.push('<strong>[Aula lida]</strong>');
             if (e.noteText.trim()) parts.push(`Resumo: ${escapeHtml(e.noteText.trim())}`);
             if (e.questionsText.trim()) parts.push(`Dúvida: ${escapeHtml(e.questionsText.trim())}`);
             return `<li><strong>${label}:</strong> ${parts.join(' · ')}</li>`;
           })
           .join('')}</ul>`
      : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><title>Portfólio Familiar — ${escapeHtml(params.displayName)}</title></head>
<body>
  <h1>Bússola Acadêmica — Portfólio Familiar</h1>
  <p><strong>Estudante:</strong> ${escapeHtml(params.displayName)} (${params.gradeLevel}º ano) · <strong>Período:</strong> ${escapeHtml(params.periodStart)} a ${escapeHtml(params.periodEnd)}</p>
  <p><strong>IDB (Anel 1):</strong> ${Math.round(params.idb * 100)}% · <strong>Consolidado:</strong> ${Math.round(params.consolidatedPct * 100)}%</p>
  <p><strong>Checkpoints aprovados:</strong> ${params.checkpointsPassed} · <strong>Leituras PCPM:</strong> ${params.fluencyChecksCount} · <strong>Verificações orais:</strong> ${params.oralChecksCount}</p>
  <table border="1" cellspacing="0" cellpadding="6">
    <thead><tr><th>Aula / Habilidade</th><th>Disciplina</th><th>Série</th><th>Estado</th><th>Consolidado em</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${notebookSection}
  <hr />
  <p><small>Aviso: registro familiar, sem valor de certificação oficial (PRD v1.1 §1.4 / RF-06.4). Motor de regras v${escapeHtml(params.rulesVersion)}.</small></p>
</body>
</html>`;
}

/**
 * Generates a reproducible, immutable portfolio report HTML snapshot for a student
 * and persists its SHA-256 digest in `report_snapshots`.
 */
export async function generateStudentReportSnapshot(
  db: SqlExecutor,
  studentId: string,
  periodStart: string,
  periodEnd: string,
  rulesVersion: string = RULES_VERSION,
): Promise<GeneratedReportResult> {
  const stRes = await db.query<{ display_name: string; grade_level: number }>(
    `SELECT display_name, grade_level FROM students WHERE id = $1`,
    [studentId],
  );
  const st = stRes.rows[0];
  if (!st) {
    throw new Error(`Estudante ${studentId} não encontrado`);
  }

  const cvRes = await db.query<{ curriculum_version_id: string }>(
    `SELECT curriculum_version_id FROM student_current_curriculum WHERE student_id = $1`,
    [studentId],
  );
  let cvId = cvRes.rows[0]?.curriculum_version_id ?? null;
  if (!cvId) {
    const pub = await db.query<{ id: string }>(
      `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
    );
    cvId = pub.rows[0]?.id ?? null;
  }
  if (!cvId) {
    throw new Error(`Nenhuma versão curricular publicada encontrada para ${studentId}`);
  }

  const skRows = await db.query<{
    id: string;
    skill_key: string;
    subject: string;
    default_ring: 'RING_1' | 'RING_2' | 'RING_3';
    target_grade: number;
    is_milestone: boolean;
    centrality_score: number;
  }>(
    `SELECT id, skill_key, subject, default_ring, target_grade, is_milestone, centrality_score
     FROM skills
     WHERE curriculum_version_id = $1
     ORDER BY target_grade ASC, subject ASC, skill_key ASC`,
    [cvId],
  );

  const msRows = await db.query<{
    skill_key: string;
    state: MasteryState;
    consolidated_at: Date | string | null;
  }>(
    `SELECT skill_key, state, consolidated_at
     FROM skill_mastery_states
     WHERE student_id = $1`,
    [studentId],
  );
  const msMap = new Map<string, { state: MasteryState; consolidatedAt: string | null }>(
    msRows.rows.map((r) => [
      r.skill_key,
      { state: r.state, consolidatedAt: r.consolidated_at ? toIso(r.consolidated_at) : null },
    ]),
  );

  const skillNodes: SkillNode[] = skRows.rows.map((r) => ({
    id: r.id,
    skillKey: r.skill_key,
    ring: r.default_ring,
    targetGrade: r.target_grade,
    isMilestone: r.is_milestone,
    centralityScore: r.centrality_score,
  }));

  const masteryForIdb = new Map<string, SkillMasteryState>();
  for (const [k, v] of msMap.entries()) {
    masteryForIdb.set(k, {
      studentId,
      skillKey: k,
      curriculumVersionId: cvId,
      state: v.state,
      provisionalOrigin: null,
      enteredProvisionalAt: null,
      consolidatedAt: v.consolidatedAt,
      srsStep: 0,
      srsPassedCount: 0,
      holdStreak: 0,
      lastCountedReviewLocalDate: null,
      dueAt: null,
      lastEventId: null,
      lastEffectiveAt: null,
      rulesVersion,
    });
  }

  const idbMetrics = computeRing1Idb(skillNodes, masteryForIdb, st.grade_level);

  const cpRes = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM assessment_results
     WHERE student_id = $1
       AND context_type = 'CHECKPOINT'
       AND outcome = 'PASS'
       AND effective_at::date BETWEEN $2::date AND $3::date`,
    [studentId, periodStart, periodEnd],
  );
  const fluRes = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM fluency_events
     WHERE student_id = $1
       AND effective_at::date BETWEEN $2::date AND $3::date`,
    [studentId, periodStart, periodEnd],
  );
  const oralRes = await db.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM oral_check_events
     WHERE student_id = $1
       AND effective_at::date BETWEEN $2::date AND $3::date`,
    [studentId, periodStart, periodEnd],
  );

  const skillsSummary: ReportSkillSummary[] = skRows.rows
    .filter((r) => r.default_ring === 'RING_1' && r.target_grade <= st.grade_level)
    .map((r) => ({
      skillKey: r.skill_key,
      subject: r.subject,
      targetGrade: r.target_grade,
      state: msMap.get(r.skill_key)?.state ?? 'NOT_STARTED',
      consolidatedAt: msMap.get(r.skill_key)?.consolidatedAt ?? null,
    }));

  const checkpointsPassed = Number(cpRes.rows[0]?.cnt ?? 0);
  const fluencyChecksCount = Number(fluRes.rows[0]?.cnt ?? 0);
  const oralChecksCount = Number(oralRes.rows[0]?.cnt ?? 0);

  const skillTitles = new Map<string, string>();
  const matCheck = await db.query<{ reg: string | null }>(
    `SELECT to_regclass('public.learning_materials') AS reg`,
  );
  if (matCheck.rows[0]?.reg) {
    const tRows = await db.query<{ skill_key: string; title: string }>(
      `SELECT DISTINCT ON (skill_key) skill_key, title
       FROM learning_materials
       WHERE skill_key IS NOT NULL
         AND material_type = 'STUDY_GUIDE'
         AND family_id IS NULL
         AND review_status = 'PUBLISHED'`,
    );
    for (const tr of tRows.rows) {
      skillTitles.set(tr.skill_key, tr.title.replace(/^Guia de estudo:\s*/i, '').trim());
    }
  }

  let notebookEntries: Array<{
    skillKey: string;
    lessonCompleted: boolean;
    noteText: string;
    questionsText: string;
  }> = [];
  const noteCheck = await db.query<{ reg: string | null }>(
    `SELECT to_regclass('public.student_lesson_notes') AS reg`,
  );
  if (noteCheck.rows[0]?.reg) {
    const nRows = await db.query<{
      skill_key: string;
      lesson_completed: boolean;
      note_text: string;
      questions_text: string;
    }>(
      `SELECT skill_key, lesson_completed, note_text, questions_text
       FROM student_lesson_notes
       WHERE student_id = $1
         AND (lesson_completed = true OR btrim(note_text) <> '' OR btrim(questions_text) <> '')
       ORDER BY updated_at DESC`,
      [studentId],
    );
    notebookEntries = nRows.rows.map((r) => ({
      skillKey: r.skill_key,
      lessonCompleted: r.lesson_completed,
      noteText: r.note_text,
      questionsText: r.questions_text,
    }));
  }

  const html = renderReportHtml({
    displayName: st.display_name,
    gradeLevel: st.grade_level,
    periodStart,
    periodEnd,
    rulesVersion,
    idb: idbMetrics.idb,
    consolidatedPct: idbMetrics.consolidatedPct,
    checkpointsPassed,
    fluencyChecksCount,
    oralChecksCount,
    skills: skillsSummary,
    skillTitles,
    notebookEntries,
  });

  const contentHashBuf = createHash('sha256').update(html, 'utf8').digest();
  const contentHashHex = contentHashBuf.toString('hex');
  const blobRef = `inline://reports/${studentId}/${contentHashHex}.html`;

  await db.query(
    `INSERT INTO report_snapshots (
       student_id, period_start, period_end, rules_version,
       curriculum_version_id, content_hash, blob_ref
     ) VALUES ($1, $2::date, $3::date, $4, $5, $6, $7)
     ON CONFLICT (student_id, content_hash) DO NOTHING`,
    [studentId, periodStart, periodEnd, rulesVersion, cvId, contentHashBuf, blobRef],
  );

  const snapRes = await db.query<{
    id: string;
    student_id: string;
    generated_at: Date | string;
    period_start: string;
    period_end: string;
    rules_version: string;
    curriculum_version_id: string;
    blob_ref: string;
  }>(
    `SELECT id, student_id, generated_at, period_start::text AS period_start,
            period_end::text AS period_end, rules_version, curriculum_version_id, blob_ref
     FROM report_snapshots
     WHERE student_id = $1 AND content_hash = $2`,
    [studentId, contentHashBuf],
  );
  const row = snapRes.rows[0]!;

  return {
    snapshot: {
      id: row.id,
      studentId: row.student_id,
      generatedAt: toIso(row.generated_at),
      periodStart: row.period_start,
      periodEnd: row.period_end,
      rulesVersion: row.rules_version,
      curriculumVersionId: row.curriculum_version_id,
      contentHashHex,
      blobRef: row.blob_ref,
    },
    html,
    summary: {
      idb: idbMetrics.idb,
      consolidatedPct: idbMetrics.consolidatedPct,
      checkpointsPassed,
      fluencyChecksCount,
      oralChecksCount,
      skills: skillsSummary,
    },
  };
}

export async function listStudentReportSnapshots(
  db: SqlExecutor,
  studentId: string,
): Promise<StudentReportSnapshotRecord[]> {
  const res = await db.query<{
    id: string;
    student_id: string;
    generated_at: Date | string;
    period_start: string;
    period_end: string;
    rules_version: string;
    curriculum_version_id: string;
    content_hash_hex: string;
    blob_ref: string;
  }>(
    `SELECT id, student_id, generated_at, period_start::text AS period_start,
            period_end::text AS period_end, rules_version, curriculum_version_id,
            encode(content_hash, 'hex') AS content_hash_hex, blob_ref
     FROM report_snapshots
     WHERE student_id = $1
     ORDER BY generated_at DESC`,
    [studentId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    generatedAt: toIso(r.generated_at),
    periodStart: r.period_start,
    periodEnd: r.period_end,
    rulesVersion: r.rules_version,
    curriculumVersionId: r.curriculum_version_id,
    contentHashHex: r.content_hash_hex,
    blobRef: r.blob_ref,
  }));
}
