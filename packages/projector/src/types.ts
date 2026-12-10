import type {
  DetourTriggerContext,
  DiagnosticWaiverDecision,
  DomainEffect,
  MasteryState,
  ProjectStudentDomainOutput,
} from '../../domain-engine/src/index.ts';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  transaction?<R>(callback: (tx: SqlExecutor) => Promise<R>): Promise<R>;
}

export interface ReprojectStudentOptions {
  rulesVersion?: string;
  detourTriggers?: readonly DetourTriggerContext[];
  diagnosticWaivers?: readonly DiagnosticWaiverDecision[];
}

export interface SkillStateDiff {
  skillKey: string;
  previousState: MasteryState | 'NONE';
  nextState: MasteryState;
  wasDemotedFromConsolidated: boolean;
}

export interface PersistedEffectRecord {
  id: string;
  idempotencyKey: string;
  effectKind:
    | DomainEffect['kind']
    | 'STATE_REVISED_AFTER_LATE_SYNC';
  skillKey: string;
  effectiveAt: string;
  payload: Record<string, unknown>;
}

export interface ReprojectStudentResult {
  studentId: string;
  familyId: string;
  curriculumVersionId: string;
  diffs: SkillStateDiff[];
  newlyEmittedEffects: PersistedEffectRecord[];
  needsReplan: boolean;
  replanReasons: string[];
  projection: ProjectStudentDomainOutput;
}

export interface IngestSyncEventEnvelope {
  event_id: string;
  event_table:
    | 'assessment_events'
    | 'attempt_events'
    | 'oral_check_events'
    | 'fluency_events'
    | 'gating_override_events'
    | 'calendar_events'
    | 'plan_edit_events';
  student_id?: string | null;
  device_id: string;
  device_seq: number;
  occurred_at_device: string;
  payload_hash: string;
  payload: Record<string, unknown>;
}

export interface IngestAndProjectInput {
  familyId: string;
  deviceId: string;
  deviceClockAtSend: string;
  clientRulesVersion: string;
  appVersion: string;
  events: readonly IngestSyncEventEnvelope[];
  receivedAtServer?: string;
  futureToleranceSec?: number;
  maxOfflineDays?: number;
  reprojectOptions?: ReprojectStudentOptions;
}

export interface IngestBatchRow {
  batchId: string;
  eventId: string | null;
  studentId: string | null;
  status: 'ACCEPTED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED';
  rejectionReason: string | null;
  effectiveAt: string | null;
}

export interface IngestAndProjectResult {
  batchId: string | null;
  ingestRows: IngestBatchRow[];
  projections: ReprojectStudentResult[];
}
