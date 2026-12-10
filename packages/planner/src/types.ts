import type {
  DetourRun,
  GatingState,
  PrerequisiteEdge,
  SkillMasteryState,
} from '../../domain-engine/src/index.ts';

export type StudyMode = 'FULL_HOMESCHOOL' | 'SCHOOL_COMPLEMENT';

export type GoalTrack = 'FOUNDATION' | 'ENEM_SISU' | 'CUSTOM_EXAM';

export type PlanBlockType =
  | 'NEW_CONTENT'
  | 'REVIEW'
  | 'DETOUR'
  | 'SCHOOL_SYNC'
  | 'FREE_RHYTHM';

export type PlanTriggerReason =
  | 'INITIAL'
  | 'DELAY_THRESHOLD'
  | 'HARD_PREREQ_AT_RISK'
  | 'CALENDAR'
  | 'DETOUR'
  | 'MANUAL'
  | 'USER_RESOLUTION';

export interface GuardianCapacitySpec {
  guardianId: string;
  weeklyMediationMinutes: number;
}

export interface SkillPlanningSpec {
  id: string;
  skillKey: string;
  ring: 'RING_1' | 'RING_2' | 'RING_3';
  targetGrade: number;
  isMilestone: boolean;
  centralityScore: number;
  expectedMinutes: number;
}

export interface SchoolSyncTopic {
  skillKey: string | null;
  label: string;
  plannedMinutes: number;
}

export interface PinnedBlockInput {
  scheduledDate: string;
  skillKey: string | null;
  blockType: PlanBlockType;
  plannedMinutes: number;
  mediationGuardianId: string | null;
  mediationMinutes: number;
}

export interface StudentPlanningInput {
  studentId: string;
  gradeLevel: number;
  mode: StudyMode;
  goalTrack: GoalTrack;
  dailyMinutesByWeekday: Readonly<Record<number, number>>;
  gapShareWithGaps?: number;
  gapShareWithoutGaps?: number;
  mediationRatio?: number;
  skills: readonly SkillPlanningSpec[];
  prerequisites: readonly PrerequisiteEdge[];
  goalWeights: ReadonlyMap<string, number>;
  masteryStates: ReadonlyMap<string, SkillMasteryState>;
  gatingStates: ReadonlyMap<string, GatingState>;
  detourRuns: readonly DetourRun[];
  schoolSyncTopics?: readonly SchoolSyncTopic[];
  includeRing3?: boolean;
  pinnedBlocks?: readonly PinnedBlockInput[];
}

export interface CalendarEventInput {
  eventId: string;
  studentId: string | null;
  action: 'ADD' | 'CANCEL';
  cancelsEventId: string | null;
  kind: string | null;
  dateFrom: string | null;
  dateTo: string | null;
}

export type PlanEditField =
  | 'scheduled_date'
  | 'seq'
  | 'planned_minutes'
  | 'mediation_guardian_id'
  | 'pinned_by_user';

export interface PlanEditEventInput {
  eventId: string;
  planBlockId: string;
  field: PlanEditField;
  newValue: unknown;
  actorAccountId: string;
  hlc: string;
}

export interface StoredPlanBlock {
  id: string;
  planId: string;
  scheduledDate: string;
  seq: number;
  skillKey: string | null;
  blockType: PlanBlockType;
  plannedMinutes: number;
  mediationGuardianId: string | null;
  mediationMinutes: number;
  pinnedByUser: boolean;
}

export interface PlanEditConflict {
  planBlockId: string;
  field: PlanEditField;
  previousActorAccountId: string;
  winningActorAccountId: string;
  winningHlc: string;
}

export interface PlannedBlock {
  studentId: string;
  scheduledDate: string;
  seq: number;
  skillKey: string | null;
  blockType: PlanBlockType;
  plannedMinutes: number;
  mediationGuardianId: string | null;
  mediationMinutes: number;
  pinnedByUser: boolean;
}

export type ViabilityOption =
  | {
      kind: 'EXTEND_DEADLINE';
      extraWeeks: number;
      newTargetEndDate: string;
      summary: string;
    }
  | {
      kind: 'DEFER_SKILLS';
      deferredByStudent: Array<{
        studentId: string;
        skillKeys: string[];
        savedMinutes: number;
      }>;
      totalSavedMinutes: number;
      summary: string;
    }
  | {
      kind: 'INCREASE_CAPACITY';
      extraDailyMinutesByStudent: Array<{
        studentId: string;
        extraDailyMinutes: number;
        exceeds15PctCap: boolean;
      }>;
      extraWeeklyMediationByGuardian: Array<{
        guardianId: string;
        extraWeeklyMinutes: number;
        exceeds15PctCap: boolean;
      }>;
      summary: string;
    };

export interface StudentPlanOutput {
  studentId: string;
  blocks: PlannedBlock[];
  totalPlannedMinutes: number;
  totalUsableMinutes: number;
  totalReviewMinutes: number;
  deferredMandatorySkills: string[];
}

export interface FamilyPlanInput {
  familyId: string;
  horizonStart: string;
  targetEndDate: string;
  guardians: readonly GuardianCapacitySpec[];
  students: readonly StudentPlanningInput[];
  calendarEvents: readonly CalendarEventInput[];
  deferredSkillKeysByStudent?: ReadonlyMap<string, readonly string[]>;
}

export interface FamilyPlanResult {
  status: 'OK' | 'NEEDS_USER_RESOLUTION';
  options: [ViabilityOption, ViabilityOption, ViabilityOption] | null;
  studentPlans: Map<string, StudentPlanOutput>;
  guardianWeeklyMediationUsed: Map<string, Map<string, number>>;
  inputWatermark: string;
}
