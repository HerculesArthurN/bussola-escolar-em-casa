import type { MasteryState } from '../../domain-engine/src/index.ts';
import type { SqlExecutor } from '../../projector/src/index.ts';
import { computeFluencyMetrics } from './fluency.ts';
import type {
  FluencyHistoryEntry,
  MediationCard,
  MilestoneMapEntry,
  OralCheckQuestion,
  StudentFluencyReport,
  StudentMilestoneMap,
} from './types.ts';

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export async function getMediationCard(
  db: SqlExecutor,
  curriculumVersionId: string,
  skillKey: string,
): Promise<MediationCard | null> {
  const res = await db.query<{
    id: string;
    curriculum_version_id: string;
    unit_key: string;
    skill_key: string | null;
    what_to_master: string;
    three_minute_summary: string;
    oral_check_questions: OralCheckQuestion[];
    classic_errors_and_rote_signs: string[];
    how_to_help_without_giving_answer: string;
    when_to_seek_help: string;
    autonomous_student_mode: boolean;
    review_status: MediationCard['reviewStatus'];
  }>(
    `SELECT id, curriculum_version_id, unit_key, skill_key, what_to_master,
            three_minute_summary, oral_check_questions, classic_errors_and_rote_signs,
            how_to_help_without_giving_answer, when_to_seek_help,
            autonomous_student_mode, review_status
     FROM mediation_cards
     WHERE curriculum_version_id = $1
       AND skill_key = $2
       AND review_status = 'PUBLISHED'
     LIMIT 1`,
    [curriculumVersionId, skillKey],
  );
  const r = res.rows[0];
  if (!r) return null;

  return {
    id: r.id,
    curriculumVersionId: r.curriculum_version_id,
    unitKey: r.unit_key,
    skillKey: r.skill_key,
    whatToMaster: r.what_to_master,
    threeMinuteSummary: r.three_minute_summary,
    oralCheckQuestions: r.oral_check_questions ?? [],
    classicErrorsAndRoteSigns: r.classic_errors_and_rote_signs ?? [],
    howToHelpWithoutGivingAnswer: r.how_to_help_without_giving_answer,
    whenToSeekHelp: r.when_to_seek_help,
    autonomousStudentMode: r.autonomous_student_mode,
    reviewStatus: r.review_status,
  };
}

/**
 * Returns the student's Ring 1 Milestone Map (RF-04.3) crossed with projected mastery states.
 */
export async function getMilestoneMapForStudent(
  db: SqlExecutor,
  studentId: string,
  gradeFilter?: number | null,
): Promise<StudentMilestoneMap> {
  const currRes = await db.query<{ curriculum_version_id: string }>(
    `SELECT curriculum_version_id FROM student_current_curriculum WHERE student_id = $1`,
    [studentId],
  );
  let cvId = currRes.rows[0]?.curriculum_version_id ?? null;
  if (!cvId) {
    const pub = await db.query<{ id: string }>(
      `SELECT id FROM curriculum_versions WHERE status = 'PUBLISHED' ORDER BY published_at DESC LIMIT 1`,
    );
    cvId = pub.rows[0]?.id ?? null;
  }
  if (!cvId) {
    throw new Error(`Nenhuma versão curricular encontrada para o estudante ${studentId}`);
  }

  const rows = await db.query<{
    skill_key: string;
    subject: string;
    axis: string;
    target_grade: number;
    bncc_codes: string[];
    state: MasteryState | null;
    consolidated_at: Date | string | null;
  }>(
    `SELECT sk.skill_key, sk.subject, sk.axis, sk.target_grade, sk.bncc_codes,
            sms.state, sms.consolidated_at
     FROM skills sk
     LEFT JOIN skill_mastery_states sms
       ON sms.student_id = $1 AND sms.skill_key = sk.skill_key
     WHERE sk.curriculum_version_id = $2
       AND sk.default_ring = 'RING_1'
       AND sk.is_milestone = true
       AND ($3::smallint IS NULL OR sk.target_grade = $3::smallint)
     ORDER BY sk.target_grade ASC, sk.subject ASC, sk.skill_key ASC`,
    [studentId, cvId, gradeFilter ?? null],
  );

  const titleMap = new Map<string, string>();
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
      titleMap.set(tr.skill_key, tr.title.replace(/^Guia de estudo:\s*/i, '').trim());
    }
  }

  const milestones: MilestoneMapEntry[] = rows.rows.map((r) => {
    const friendlyTitle = titleMap.get(r.skill_key);
    return {
      skillKey: r.skill_key,
      subject: r.subject,
      axis: r.axis,
      targetGrade: r.target_grade,
      bnccCodes: r.bncc_codes ?? [],
      masteryState: r.state ?? 'NOT_STARTED',
      consolidatedAt: r.consolidated_at ? toIso(r.consolidated_at) : null,
      ...(friendlyTitle ? { title: friendlyTitle } : {}),
    };
  });

  return {
    studentId,
    curriculumVersionId: cvId,
    gradeFilter: gradeFilter ?? null,
    totalMilestones: milestones.length,
    consolidatedCount: milestones.filter((m) => m.masteryState === 'CONSOLIDATED').length,
    provisionalCount: milestones.filter((m) => m.masteryState === 'PROVISIONAL').length,
    atRiskCount: milestones.filter((m) => m.masteryState === 'AT_RISK').length,
    milestones,
  };
}

/**
 * Returns the student's oral reading fluency history (PCPM) and reading adaptation flag.
 */
export async function getFluencyHistory(
  db: SqlExecutor,
  studentId: string,
): Promise<StudentFluencyReport> {
  const rows = await db.query<{
    event_id: string;
    text_key: string;
    words_read: number;
    errors: number;
    duration_sec: number;
    effective_at: Date | string;
    target_grade: number;
    expected_wcpm_min: number;
    expected_wcpm_target: number;
  }>(
    `SELECT fe.event_id, fe.text_key, fe.words_read, fe.errors, fe.duration_sec, fe.effective_at,
            ft.target_grade, ft.expected_wcpm_min, ft.expected_wcpm_target
     FROM fluency_events fe
     JOIN fluency_texts ft ON ft.text_key = fe.text_key
     WHERE fe.student_id = $1
     ORDER BY fe.effective_at ASC, fe.device_seq ASC`,
    [studentId],
  );

  const entries: FluencyHistoryEntry[] = rows.rows.map((r) => ({
    eventId: r.event_id,
    textKey: r.text_key,
    targetGrade: r.target_grade,
    wordsRead: r.words_read,
    errors: r.errors,
    durationSec: r.duration_sec,
    effectiveAt: toIso(r.effective_at),
    metrics: computeFluencyMetrics(
      r.words_read,
      r.errors,
      r.duration_sec,
      r.expected_wcpm_min,
      r.expected_wcpm_target,
    ),
  }));

  const latest = entries.at(-1) ?? null;

  return {
    studentId,
    latestBand: latest?.metrics.band ?? null,
    needsReadingAdaptation: latest?.metrics.needsReadingAdaptation ?? false,
    entries,
  };
}
