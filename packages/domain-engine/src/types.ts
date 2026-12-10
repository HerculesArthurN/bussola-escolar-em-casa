export const RULES_VERSION = '1.1.0' as const;

export const INTERVAL_DAYS = [2, 7, 21, 45, 90, 90] as const;

export const DAY_MS = 86_400_000;
export const CONSOLIDATION_MIN_DAYS = 21;
export const CONSOLIDATION_MIN_REVIEWS = 2;

export type AssessmentEventType = 'OPENED' | 'CLOSED' | 'ABANDONED';

export type AssessmentContext =
  | 'DIAGNOSTIC'
  | 'PRACTICE'
  | 'CHECKPOINT'
  | 'REVIEW'
  | 'RECOVERY'
  | 'DETOUR_PROBE'
  | 'DETOUR'
  | 'SIMULATION';

export type AssessmentOutcome = 'PASS' | 'HOLD' | 'FAIL' | 'INSUFFICIENT_EVIDENCE';

export type MasteryState =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'PROVISIONAL'
  | 'CONSOLIDATED'
  | 'AT_RISK';

export type ProvisionalOrigin = 'CHECKPOINT' | 'DIAGNOSTIC' | 'RECOVERY' | 'MIGRATION';

export type DetourStatus = 'PROBING' | 'ACTIVE' | 'PASSED' | 'FAILED' | 'ESCALATED';

export type EdgeType = 'HARD' | 'SOFT';

export type GatingOverrideAction = 'GRANT' | 'REVOKE';

export type CurriculumMigrationType = 'SPLIT' | 'MERGE' | 'DEPRECATE' | 'ADD' | 'RENAME_KEY';

export type ItemReviewStatus =
  | 'DRAFT'
  | 'SPECIALIST_OK'
  | 'PEDAGOGY_OK'
  | 'PUBLISHED'
  | 'QUARANTINED';

export type QuarantineReason = 'CONTENT_ERROR' | 'STATS_ONLY';

export interface ItemOptionDefinition {
  optionKey: string;
  isCorrect: boolean;
  misconceptionCode: string | null;
}

export type AnswerSpec =
  | { kind: 'exact'; expected: string }
  | { kind: 'numeric'; expected: number; tolerance?: number };

export interface ItemDefinition {
  itemKey: string;
  itemRevision: number;
  skillKey: string;
  format: string;
  isContextualized: boolean;
  allowedContexts: readonly AssessmentContext[];
  expectedDurationMsByAge: Readonly<Record<string, number>>;
  empiricalMedianMs: number | null;
  reviewStatus: ItemReviewStatus;
  quarantineReason: QuarantineReason | null;
  options: readonly ItemOptionDefinition[];
  answerSpec: AnswerSpec | null;
}

export interface AttemptEventInput {
  eventId: string;
  studentId: string;
  assessmentId: string;
  sessionId: string;
  skillKey: string;
  curriculumVersionId: string;
  itemKey: string;
  itemRevision: number;
  chosenOptionKey: string | null;
  rawResponse: unknown;
  responseTimeMs: number;
  hintUsed: boolean;
  withHelp: boolean;
  deviceId: string;
  deviceSeq: number;
  effectiveAt: string;
}

export interface AssessmentEventInput {
  eventId: string;
  studentId: string;
  assessmentId: string;
  eventType: AssessmentEventType;
  contextType: AssessmentContext;
  unitKey: string | null;
  skillKeys: readonly string[];
  detourRunId: string | null;
  sessionId: string;
  curriculumVersionId: string;
  deviceId: string;
  deviceSeq: number;
  effectiveAt: string;
}

export interface EvidenceAnnotation {
  studentId: string;
  eventId: string;
  sessionId: string;
  assessmentId: string;
  skillKey: string;
  effectiveAt: string;
  isCorrect: boolean;
  misconceptionCode: string | null;
  isGuessPattern: boolean;
  isValidEvidence: boolean;
  rulesVersion: string;
}

export interface AssessmentResult {
  studentId: string;
  assessmentId: string;
  skillKey: string;
  contextType: AssessmentContext;
  effectiveAt: string;
  validItems: number;
  validCorrect: number;
  validFormats: number;
  validContextualized: number;
  score: number | null;
  outcome: AssessmentOutcome;
  detourRunId: string | null;
  rulesVersion: string;
}

export interface SkillMasteryState {
  studentId: string;
  skillKey: string;
  curriculumVersionId: string;
  state: MasteryState;
  provisionalOrigin: ProvisionalOrigin | null;
  enteredProvisionalAt: string | null;
  consolidatedAt: string | null;
  srsStep: number;
  srsPassedCount: number;
  holdStreak: number;
  lastCountedReviewLocalDate: string | null;
  dueAt: string | null;
  lastEventId: string | null;
  lastEffectiveAt: string | null;
  rulesVersion: string;
}

export interface MasteryTransition {
  studentId: string;
  skillKey: string;
  fromState: MasteryState;
  toState: MasteryState;
  causeAssessmentId: string | null;
  causeEventId: string | null;
  effectiveAt: string;
  rulesVersion: string;
  idempotencyKey: string;
}

export interface DetourRun {
  id: string;
  studentId: string;
  triggerSkillKey: string;
  triggerAssessmentId: string;
  rootCauseSkillKey: string | null;
  status: DetourStatus;
  attemptNumber: number;
  openedAt: string;
  closedAt: string | null;
  rulesVersion: string;
}

export type DomainEffect =
  | {
      kind: 'RED_ALERT_DETOUR_ESCALATED';
      idempotencyKey: string;
      studentId: string;
      skillKey: string;
      detourRunId: string;
      effectiveAt: string;
    }
  | {
      kind: 'GUARDRAIL_G4_WAIVER_FAILED';
      idempotencyKey: string;
      studentId: string;
      skillKey: string;
      assessmentId: string;
      effectiveAt: string;
    }
  | {
      kind: 'TRIGGER_ROOT_CAUSE_PROBE';
      idempotencyKey: string;
      studentId: string;
      skillKey: string;
      assessmentId: string;
      effectiveAt: string;
    };

export interface SkillNode {
  id: string;
  skillKey: string;
  ring: 'RING_1' | 'RING_2' | 'RING_3';
  targetGrade: number;
  isMilestone: boolean;
  centralityScore: number;
}

export interface PrerequisiteEdge {
  sourceSkillId: string;
  targetSkillId: string;
  edgeType: EdgeType;
}

export interface GatingOverrideEventInput {
  eventId: string;
  studentId: string;
  skillKey: string;
  action: GatingOverrideAction;
  deviceId: string;
  deviceSeq: number;
  effectiveAt: string;
}

export interface GatingState {
  studentId: string;
  skillKey: string;
  isUnlocked: boolean;
  viaOverride: boolean;
  blockingSkillKeys: readonly string[];
  rulesVersion: string;
}

export interface CurriculumMigrationStep {
  fromVersionId: string;
  toVersionId: string;
  migrationType: CurriculumMigrationType;
  sourceSkillKeys: readonly string[];
  targetSkillKeys: readonly string[];
}

export interface DiagnosticWaiverDecision {
  eventId: string;
  studentId: string;
  skillKey: string;
  effectiveAt: string;
}

export interface DetourTriggerContext {
  detourRunId: string;
  triggerSkillKey: string;
  triggerAssessmentId: string;
  attemptNumber: number;
}

export interface IdbMetricsResult {
  idb: number;
  consolidatedPct: number;
  totalWeight: number;
  skillCount: number;
}
