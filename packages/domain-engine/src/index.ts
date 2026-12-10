export * from './types.ts';
export * from './hash.ts';
export * from './time.ts';
export * from './evidence.ts';
export * from './assessment.ts';
export * from './mastery.ts';
export * from './gating.ts';
export * from './migration.ts';
export * from './metrics.ts';

import { evaluateAssessments } from './assessment.ts';
import { annotateAttempts } from './evidence.ts';
import { computeGatingStates } from './gating.ts';
import { projectMasteryStates } from './mastery.ts';
import { computeRing1Idb } from './metrics.ts';
import {
  RULES_VERSION,
  type AssessmentEventInput,
  type AssessmentResult,
  type AttemptEventInput,
  type DetourRun,
  type DetourTriggerContext,
  type DiagnosticWaiverDecision,
  type DomainEffect,
  type EvidenceAnnotation,
  type GatingOverrideEventInput,
  type GatingState,
  type IdbMetricsResult,
  type ItemDefinition,
  type MasteryTransition,
  type PrerequisiteEdge,
  type SkillMasteryState,
  type SkillNode,
} from './types.ts';

export interface ProjectStudentDomainInput {
  studentId: string;
  studentAgeYears: number;
  gradeLevel: number;
  timezone: string;
  curriculumVersionId: string;
  skills: readonly SkillNode[];
  prerequisites: readonly PrerequisiteEdge[];
  itemsByRevision: ReadonlyMap<string, ItemDefinition>;
  assessmentEvents: readonly AssessmentEventInput[];
  rawAttempts: readonly AttemptEventInput[];
  overrideEvents?: readonly GatingOverrideEventInput[];
  diagnosticWaivers?: readonly DiagnosticWaiverDecision[];
  detourTriggers?: readonly DetourTriggerContext[];
  initialStates?: ReadonlyMap<string, SkillMasteryState>;
  rulesVersion?: string;
}

export interface ProjectStudentDomainOutput {
  annotations: EvidenceAnnotation[];
  assessmentResults: AssessmentResult[];
  masteryStates: Map<string, SkillMasteryState>;
  transitions: MasteryTransition[];
  detourRuns: Map<string, DetourRun>;
  gatingStates: Map<string, GatingState>;
  effects: DomainEffect[];
  ring1Metrics: IdbMetricsResult;
}

/**
 * End-to-end pure projection for a single student:
 * raw events -> evidence annotations -> assessment results -> mastery states
 * -> gating states -> Ring 1 IDB metrics.
 */
export function projectStudentDomain(
  input: ProjectStudentDomainInput,
): ProjectStudentDomainOutput {
  const rulesVersion = input.rulesVersion ?? RULES_VERSION;

  const annotations = annotateAttempts(
    input.rawAttempts,
    input.itemsByRevision,
    input.studentAgeYears,
    rulesVersion,
  );

  const assessmentResults = evaluateAssessments(
    input.assessmentEvents,
    input.rawAttempts,
    annotations,
    input.itemsByRevision,
    rulesVersion,
  );

  const mastery = projectMasteryStates({
    studentId: input.studentId,
    timezone: input.timezone,
    curriculumVersionId: input.curriculumVersionId,
    assessmentEvents: input.assessmentEvents,
    rawAttempts: input.rawAttempts,
    assessmentResults,
    rulesVersion,
    ...(input.initialStates ? { initialStates: input.initialStates } : {}),
    ...(input.diagnosticWaivers ? { diagnosticWaivers: input.diagnosticWaivers } : {}),
    ...(input.detourTriggers ? { detourTriggers: input.detourTriggers } : {}),
  });

  const gatingStates = computeGatingStates(
    input.studentId,
    input.skills,
    input.prerequisites,
    mastery.states,
    input.overrideEvents ?? [],
    rulesVersion,
  );

  const ring1Metrics = computeRing1Idb(input.skills, mastery.states, input.gradeLevel);

  return {
    annotations,
    assessmentResults,
    masteryStates: mastery.states,
    transitions: mastery.transitions,
    detourRuns: mastery.detourRuns,
    gatingStates,
    effects: mastery.effects,
    ring1Metrics,
  };
}
