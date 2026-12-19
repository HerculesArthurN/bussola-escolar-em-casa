import type { DetourRun, GatingState, SkillMasteryState } from '../../domain-engine/src/index.ts';
import type { PlanBlockType, PlannedBlock, ViabilityOption } from '../../planner/src/index.ts';
import type { IngestBatchRow, IngestSyncEventEnvelope, PersistedEffectRecord } from '../../projector/src/index.ts';

export class ApiHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SyncEventsRequestBody {
  device_id: string;
  device_clock_at_send: string;
  client_rules_version: string;
  app_version: string;
  events: readonly IngestSyncEventEnvelope[];
}

export interface ConsumeEffectsResult {
  processedCount: number;
  immediateAlerts: ParentalAlertRecord[];
  digestAlerts: ParentalAlertRecord[];
  skippedRing3Count: number;
}

export interface ParentalAlertRecord {
  id: string;
  effectId: string;
  studentId: string;
  skillKey: string;
  ring: 'RING_1' | 'RING_2';
  severity: 'RED' | 'AMBER';
  deliveryChannel: 'IMMEDIATE' | 'WEEKLY_DIGEST';
  weekStartDate: string;
  title: string;
  recommendedAction: string;
  effectiveAt: string;
  acknowledgedAt: string | null;
}

export interface SyncEventsResponseBody {
  batchId: string | null;
  serverNow: string;
  projectionCursor: string;
  ingestRows: IngestBatchRow[];
  updatedStudents: Array<{
    studentId: string;
    diffs: Array<{ skillKey: string; previousState: string; nextState: string }>;
    needsReplan: boolean;
    replanReasons: string[];
  }>;
  effectsConsumed: ConsumeEffectsResult;
  replan: {
    triggered: boolean;
    blockedByPendingResolution: boolean;
    familyPlanRunId: string | null;
    status: 'OK' | 'NEEDS_USER_RESOLUTION' | null;
    options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
  };
}

export interface SyncStateResponseBody {
  studentId: string;
  curriculumVersionId: string | null;
  projectionCursor: string;
  masteryStates: SkillMasteryState[];
  gatingStates: GatingState[];
  detourRuns: DetourRun[];
  activePlan: {
    planId: string;
    version: number;
    horizonStart: string;
    targetEndDate: string;
    blocks: Array<PlannedBlock & { id: string; completed: boolean }>;
  } | null;
  pendingPlanResolution: {
    runId: string;
    options: [ViabilityOption, ViabilityOption, ViabilityOption];
  } | null;
}

export type DashboardActionKind =
  | 'RESOLVE_PLAN'
  | 'REVIEW_ALERT'
  | 'RECOVER_AT_RISK'
  | 'DUE_REVIEW'
  | 'NEXT_BLOCK'
  | 'ON_TRACK';

export interface DashboardAction {
  kind: DashboardActionKind;
  priority: number;
  title: string;
  description: string;
  skillKey: string | null;
  alertId: string | null;
  runId: string | null;
}

export interface StudentDashboardSummary {
  studentId: string;
  displayName: string;
  gradeLevel: number;
  mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
  baseMastery: {
    idb: number;
    consolidatedPct: number;
    skillCount: number;
  };
  consistency4Weeks: {
    consistencyPct: number;
    plannedBlocks: number;
    completedBlocks: number;
    excludedDaysCount: number;
  };
  nextActions: DashboardAction[];
  immediateAlerts: ParentalAlertRecord[];
  weeklyDigestCount: number;
  lessonsReadCount?: number;
  pendingQuestions?: Array<{
    skillKey: string;
    skillTitle: string;
    questionsText: string;
    updatedAt: string;
  }>;
}

export interface GuardianSharedMediationSummary {
  guardianId: string;
  role: 'PRIMARY' | 'SECONDARY';
  weeklyMediationMinutesCap: number;
  plannedMediationMinutesThisWeek: number;
  utilizationPct: number;
}

export interface FamilyDashboardResponse {
  familyId: string;
  referenceDate: string;
  weekStartDate: string;
  sharedMediation: GuardianSharedMediationSummary[];
  pendingPlanResolution: {
    runId: string;
    options: [ViabilityOption, ViabilityOption, ViabilityOption];
    createdAt: string;
  } | null;
  students: StudentDashboardSummary[];
}

export interface ResolvePlanRunRequestBody {
  optionKind: ViabilityOption['kind'];
  horizonStart?: string;
  targetEndDate?: string;
  dailyMinutesByStudent?: Record<string, Record<number, number>>;
}

export interface ResolvePlanRunResponseBody {
  resolvedRunId: string;
  newRunId: string;
  status: 'OK' | 'NEEDS_USER_RESOLUTION';
  persistedStudyPlanIds: Record<string, string>;
  options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
}

export interface CreateFamilyStudentInput {
  displayName: string;
  birthDate: string;
  gradeLevel: number;
  mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
  timezone?: string;
  goalTrack?: 'FOUNDATION' | 'ENEM_SISU' | 'CUSTOM_EXAM';
  accessibilityPrefs?: Record<string, unknown>;
}

export interface CreateFamilyRequestBody {
  authSubject?: string;
  planTier?: 'FREE_DIAGNOSTIC' | 'FAMILY_STANDARD' | 'FAMILY_PLUS';
  weeklyMediationMinutes: number;
  consent: {
    accepted: boolean;
    policyVersion?: string;
    scopes?: Array<'CORE' | 'EVIDENCE_PHOTOS' | 'AI_PROCESSING' | 'NOTIFICATIONS'>;
  };
  students: CreateFamilyStudentInput[];
}

export interface CreateFamilyResponseBody {
  accountId: string;
  familyId: string;
  guardianId: string;
  curriculumVersionId: string;
  consentRecordedAt: string;
  students: Array<{
    id: string;
    displayName: string;
    birthDate: string;
    gradeLevel: number;
    mode: 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';
    timezone: string;
    goalTrack: 'FOUNDATION' | 'ENEM_SISU' | 'CUSTOM_EXAM';
  }>;
}

export interface StudentSkillStatus {
  skillId: string;
  skillKey: string;
  subject: string;
  axis: string;
  targetGrade: number;
  defaultRing: 'RING_1' | 'RING_2' | 'RING_3';
  isMilestone: boolean;
  masteryState: SkillMasteryState['state'];
  provisionalOrigin: SkillMasteryState['provisionalOrigin'];
  dueAt: string | null;
  isUnlocked: boolean;
  viaOverride: boolean;
  blockingSkillKeys: string[];
  activeDetours: DetourRun[];
  title?: string;
  summary?: string;
  estimatedMinutes?: number;
  bnccCodes?: string[];
  lessonCompleted?: boolean;
}

export interface StudentLessonNote {
  lessonCompleted: boolean;
  completedAt: string | null;
  noteText: string;
  questionsText: string;
  updatedAt: string;
}

export interface UpsertLessonNoteRequestBody {
  lessonCompleted?: boolean;
  noteText?: string;
  questionsText?: string;
}

export interface StudentLessonResponse {
  studentId: string;
  curriculumVersionId: string;
  skill: StudentSkillStatus;
  lesson: {
    title: string;
    summary: string;
    bodyMarkdown: string;
    estimatedMinutes: number;
    externalUrl: string | null;
  };
  mediationCard: {
    whatToMaster: string;
    threeMinuteSummary: string;
    oralCheckQuestions: Array<{ question: string; expectedAnswer: string }>;
    classicErrorsAndRoteSigns: string[];
    howToHelpWithoutGivingAnswer: string;
    whenToSeekHelp: string;
    autonomousStudentMode: boolean;
  } | null;
  relatedMaterials: Array<{
    id: string;
    title: string;
    summary: string;
    materialType: string;
    audience: string;
    externalUrl: string | null;
  }>;
  practiceCount: number;
  note: StudentLessonNote | null;
}

export interface NextLearningItem {
  itemKey: string;
  itemRevision: number;
  skillId: string;
  skillKey: string;
  subject: string;
  targetGrade: number;
  curriculumVersionId: string;
  format: string;
  isContextualized: boolean;
  allowedContexts: string[];
  expectedDurationMs: number;
  content: Record<string, unknown>;
  options: Array<{
    optionKey: string;
    isCorrect: boolean;
    feedbackText: string;
  }>;
}

export interface CreateGatingOverrideRequestBody {
  skillKey: string;
  reason: string;
  action?: 'GRANT' | 'REVOKE';
}

export interface CreateCalendarEventRequestBody {
  studentId?: string | null;
  action: 'ADD' | 'CANCEL';
  cancelsEventId?: string | null;
  kind?: 'DAY_OFF' | 'VACATION' | 'ILLNESS' | 'TRAVEL';
  dateFrom?: string;
  dateTo?: string;
}

export interface IssueTokenRequestBody {
  authSubject?: string;
  accountId?: string;
  familyId: string;
}

export interface ChildPinAuthRequestBody {
  familyId: string;
  studentId: string;
  pin: string;
}

export interface SetStudentPinRequestBody {
  pin: string;
}

export interface TelemetryEventRequestBody {
  eventName: string;
  studentId?: string | null;
  properties?: Record<string, unknown>;
  occurredAt?: string;
}

export interface SubmitWritingRequestBody {
  skillKey: string;
  promptTitle: string;
  promptStatement: string;
  draftText: string;
}

export interface EvaluateWritingRequestBody {
  scores: {
    thesisClarity: number;
    argumentEvidence: number;
    cohesionCoherence: number;
    standardNorm: number;
  };
  feedbackSummary?: string | null;
}

export interface CreateLearningMaterialRequestBody {
  skillKey?: string | null;
  subject: 'PORTUGUES' | 'MATEMATICA' | 'GERAL';
  targetGrade?: number | null;
  audience: 'STUDENT' | 'PARENT' | 'TEACHER' | 'ALL';
  materialType:
    | 'STUDY_GUIDE'
    | 'READING_TEXT'
    | 'WORKED_EXAMPLES'
    | 'PARENT_GUIDE'
    | 'TEACHER_PLAN'
    | 'EXTERNAL_LINK'
    | 'BOOK_RECOMMENDATION';
  title: string;
  summary: string;
  bodyMarkdown: string;
  externalUrl?: string | null;
  estimatedMinutes?: number;
  tags?: string[];
}

export interface IssueTutorTokenRequestBody {
  authSubject: string;
  studentId: string;
}

export interface GrantTutorRequestBody {
  tutorAuthSubject: string;
  subjects: string[];
  expiresInDays?: number;
}

export interface CreateRing3ProjectRequestBody {
  title: string;
  category: 'ARTS' | 'MUSIC' | 'SPORTS' | 'MAKER' | 'LANGUAGES' | 'VALUES' | 'NATURE' | 'OTHER';
  description?: string;
}

export interface AddRing3LogRequestBody {
  note: string;
  minutes: number;
  date?: string;
}

export interface StartSimulationRequestBody {
  title: string;
  subjects: string[];
  timeLimitSec: number;
  itemLimit?: number;
}

export interface SubmitSimulationRequestBody {
  elapsedSec: number;
  answers: Array<{ itemKey: string; chosenOption: string | null; responseTimeMs: number }>;
}

export interface ClassifySimulationErrorRequestBody {
  errorCategory:
    | 'CONCEPT_GAP'
    | 'READING_MISINTERPRETATION'
    | 'CALCULATION_SLIP'
    | 'TIME_PRESSURE'
    | 'GUESS';
}

export interface SaveExamProfileRequestBody {
  examName: string;
  courseName: string;
  weights: {
    languages: number;
    math: number;
    nature: number;
    humanities: number;
    essay: number;
  };
  targetCutoff?: number | null;
}

export interface CreateEnemEssayRequestBody {
  essayText: string;
  submissionId?: string | null;
}

export interface HumanReviewEnemEssayRequestBody {
  scores: {
    c1: number;
    c2: number;
    c3: number;
    c4: number;
    c5: number;
  };
}

export type { PersistedEffectRecord, PlanBlockType };
