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

export type { PersistedEffectRecord, PlanBlockType };
