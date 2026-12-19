import type { MasteryState } from '../../domain-engine/src/index.ts';

export interface OralCheckQuestion {
  question: string;
  expectedAnswer: string;
}

export interface MediationCard {
  id: string;
  curriculumVersionId: string;
  unitKey: string;
  skillKey: string | null;
  whatToMaster: string;
  threeMinuteSummary: string;
  oralCheckQuestions: OralCheckQuestion[];
  classicErrorsAndRoteSigns: string[];
  howToHelpWithoutGivingAnswer: string;
  whenToSeekHelp: string;
  autonomousStudentMode: boolean;
  reviewStatus: 'DRAFT' | 'SPECIALIST_OK' | 'PEDAGOGY_OK' | 'PUBLISHED' | 'QUARANTINED';
}

export interface FluencyText {
  textKey: string;
  targetGrade: number;
  title: string;
  body: string;
  wordCount: number;
  expectedWcpmMin: number;
  expectedWcpmTarget: number;
}

export type FluencyBand = 'BELOW_EXPECTED' | 'DEVELOPING' | 'ON_TARGET';

export interface FluencyMetrics {
  wordsCorrect: number;
  wcpm: number;
  accuracyPct: number;
  band: FluencyBand;
  needsReadingAdaptation: boolean;
}

export interface FluencyHistoryEntry {
  eventId: string;
  textKey: string;
  targetGrade: number;
  wordsRead: number;
  errors: number;
  durationSec: number;
  effectiveAt: string;
  metrics: FluencyMetrics;
}

export interface StudentFluencyReport {
  studentId: string;
  latestBand: FluencyBand | null;
  needsReadingAdaptation: boolean;
  entries: FluencyHistoryEntry[];
}

export interface MilestoneMapEntry {
  skillKey: string;
  subject: string;
  axis: string;
  targetGrade: number;
  bnccCodes: string[];
  masteryState: MasteryState;
  consolidatedAt: string | null;
  title?: string;
}

export interface StudentMilestoneMap {
  studentId: string;
  curriculumVersionId: string;
  gradeFilter: number | null;
  totalMilestones: number;
  consolidatedCount: number;
  provisionalCount: number;
  atRiskCount: number;
  milestones: MilestoneMapEntry[];
}

export interface WritingRubricScores {
  thesisClarity: number;
  argumentEvidence: number;
  cohesionCoherence: number;
  standardNorm: number;
}

export type WritingBand = 'CONSOLIDATED_READY' | 'DEVELOPING' | 'NEEDS_REVISION';

export interface WritingRubricEvaluation {
  totalScore: number;
  maxScore: 20;
  percentage: number;
  band: WritingBand;
  guidance: string[];
}

export interface ArgumentativeWritingPrompt {
  promptKey: string;
  targetGrade: number;
  skillKey: string;
  title: string;
  statement: string;
  minWords: number;
  checklist: string[];
}

export interface WritingSubmissionRecord {
  id: string;
  familyId: string;
  studentId: string;
  skillKey: string;
  promptTitle: string;
  promptStatement: string;
  draftText: string;
  wordCount: number;
  status: 'SUBMITTED' | 'EVALUATED' | 'REVISION_REQUESTED';
  rubricScores: WritingRubricScores | null;
  totalScore: number | null;
  evaluation: WritingRubricEvaluation | null;
  feedbackSummary: string | null;
  evaluatedByAccountId: string | null;
  submittedAt: string;
  evaluatedAt: string | null;
}

export type MaterialAudience = 'STUDENT' | 'PARENT' | 'TEACHER' | 'ALL';

export type MaterialType =
  | 'STUDY_GUIDE'
  | 'READING_TEXT'
  | 'WORKED_EXAMPLES'
  | 'PARENT_GUIDE'
  | 'TEACHER_PLAN'
  | 'EXTERNAL_LINK'
  | 'BOOK_RECOMMENDATION';

export interface LearningMaterialRecord {
  id: string;
  curriculumVersionId: string | null;
  familyId: string | null;
  isOfficial: boolean;
  skillKey: string | null;
  subject: 'PORTUGUES' | 'MATEMATICA' | 'GERAL';
  targetGrade: number | null;
  audience: MaterialAudience;
  materialType: MaterialType;
  title: string;
  summary: string;
  bodyMarkdown: string;
  externalUrl: string | null;
  estimatedMinutes: number;
  tags: string[];
  reviewStatus: 'DRAFT' | 'SPECIALIST_OK' | 'PEDAGOGY_OK' | 'PUBLISHED' | 'QUARANTINED';
  createdByAccountId: string | null;
  createdAt: string;
}

export type Ring3Category =
  | 'ARTS'
  | 'MUSIC'
  | 'SPORTS'
  | 'MAKER'
  | 'LANGUAGES'
  | 'VALUES'
  | 'NATURE'
  | 'OTHER';

export interface Ring3LogEntry {
  date: string;
  note: string;
  minutes: number;
}

export interface Ring3ProjectRecord {
  id: string;
  familyId: string;
  studentId: string;
  title: string;
  category: Ring3Category;
  description: string;
  status: 'ACTIVE' | 'COMPLETED' | 'PAUSED';
  logEntries: Ring3LogEntry[];
  createdAt: string;
}

export type SimulationErrorCategory =
  | 'CONCEPT_GAP'
  | 'READING_MISINTERPRETATION'
  | 'CALCULATION_SLIP'
  | 'TIME_PRESSURE'
  | 'GUESS';

export interface SimulationItemPrompt {
  itemKey: string;
  skillKey: string;
  subject: string;
  format: string;
  content: Record<string, unknown>;
  expectedDurationMs: number;
  options: Array<{ optionKey: string }>;
}

export interface SimulationAnswerRecord {
  id: string;
  simulationId: string;
  itemKey: string;
  skillKey: string;
  subject: string;
  chosenOption: string | null;
  correctOption: string;
  isCorrect: boolean;
  responseTimeMs: number;
  errorCategory: SimulationErrorCategory | null;
  errorConfirmedByUser: boolean;
}

export interface SimulationRunRecord {
  id: string;
  familyId: string;
  studentId: string;
  title: string;
  subjects: string[];
  itemKeys: string[];
  timeLimitSec: number;
  elapsedSec: number | null;
  status: 'IN_PROGRESS' | 'COMPLETED';
  totalItems: number;
  correctCount: number | null;
  coherenceIndex: number | null;
  errorBreakdown: Record<string, number>;
  startedAt: string;
  completedAt: string | null;
  disclaimer?: string;
}

export interface ExamAreaWeights {
  languages: number;
  math: number;
  nature: number;
  humanities: number;
  essay: number;
}

export interface SisuCoursePreset {
  presetKey: string;
  examName: string;
  courseName: string;
  weights: ExamAreaWeights;
  targetCutoff: number;
}

export interface ExamProfileRecord {
  id: string;
  familyId: string;
  studentId: string;
  examName: string;
  courseName: string;
  weights: ExamAreaWeights;
  targetCutoff: number | null;
  isActive: boolean;
  createdAt: string;
}

export interface AreaScoreBand {
  area: keyof ExamAreaWeights;
  accuracyPct: number;
  min: number;
  max: number;
  mid: number;
  sampleCount: number;
}

export interface ExamBandEstimate {
  studentId: string;
  profile: ExamProfileRecord | null;
  areaBands: AreaScoreBand[];
  weightedMin: number;
  weightedMax: number;
  weightedMid: number;
  targetCutoff: number | null;
  gapToCutoff: number | null;
  coherenceIndex: number;
  disclaimer: string;
}

export interface EnemCompetencyScores {
  c1: number;
  c2: number;
  c3: number;
  c4: number;
  c5: number;
}

export interface EnemEssayEvaluationRecord {
  id: string;
  familyId: string;
  studentId: string;
  submissionId: string | null;
  essayText: string;
  assistedScores: EnemCompetencyScores;
  assistedTotal: number;
  assistedFeedback: string[];
  humanScores: EnemCompetencyScores | null;
  humanTotal: number | null;
  humanReviewedByAccountId: string | null;
  discrepancyFlagged: boolean;
  createdAt: string;
  reviewedAt: string | null;
  disclaimer: string;
}

export interface AdaptiveReinforcementItem {
  skillKey: string;
  subject: string;
  reason: string;
  errorCount: number;
  dominantErrorCategory: SimulationErrorCategory | null;
  masteryState: string;
  recommendedItems: Array<{ itemKey: string; prompt: string }>;
  studyGuideId: string | null;
  studyGuideTitle: string | null;
}

export interface AdaptiveReinforcementList {
  studentId: string;
  generatedAt: string;
  items: AdaptiveReinforcementItem[];
}
