import { computeIdempotencyKey } from './hash.ts';
import { addDaysIso, compareOrderedEvents, parseIsoMs, toLocalDateString } from './time.ts';
import {
  CONSOLIDATION_MIN_DAYS,
  CONSOLIDATION_MIN_REVIEWS,
  DAY_MS,
  INTERVAL_DAYS,
  RULES_VERSION,
  type AssessmentEventInput,
  type AssessmentResult,
  type AttemptEventInput,
  type DetourRun,
  type DetourTriggerContext,
  type DiagnosticWaiverDecision,
  type DomainEffect,
  type MasteryState,
  type MasteryTransition,
  type SkillMasteryState,
} from './types.ts';

export interface ProjectMasteryInput {
  studentId: string;
  timezone: string;
  curriculumVersionId: string;
  initialStates?: ReadonlyMap<string, SkillMasteryState>;
  assessmentEvents: readonly AssessmentEventInput[];
  rawAttempts: readonly AttemptEventInput[];
  assessmentResults: readonly AssessmentResult[];
  diagnosticWaivers?: readonly DiagnosticWaiverDecision[];
  detourTriggers?: readonly DetourTriggerContext[];
  rulesVersion?: string;
}

export interface ProjectMasteryOutput {
  states: Map<string, SkillMasteryState>;
  transitions: MasteryTransition[];
  detourRuns: Map<string, DetourRun>;
  effects: DomainEffect[];
}

type TimelineStep =
  | {
      kind: 'PRACTICE_CONTACT';
      priority: 1;
      effectiveAt: string;
      orderKey: string;
      skillKey: string;
      eventId: string;
    }
  | {
      kind: 'DIAGNOSTIC_WAIVER';
      priority: 2;
      effectiveAt: string;
      orderKey: string;
      skillKey: string;
      eventId: string;
    }
  | {
      kind: 'ASSESSMENT_RESULT';
      priority: 3;
      effectiveAt: string;
      orderKey: string;
      result: AssessmentResult;
    };

function createEmptyState(
  studentId: string,
  skillKey: string,
  curriculumVersionId: string,
  rulesVersion: string,
): SkillMasteryState {
  return {
    studentId,
    skillKey,
    curriculumVersionId,
    state: 'NOT_STARTED',
    provisionalOrigin: null,
    enteredProvisionalAt: null,
    consolidatedAt: null,
    srsStep: 0,
    srsPassedCount: 0,
    holdStreak: 0,
    lastCountedReviewLocalDate: null,
    dueAt: null,
    lastEventId: null,
    lastEffectiveAt: null,
    rulesVersion,
  };
}

function intervalForStep(step: number): number {
  const clamped = Math.max(0, Math.min(step, INTERVAL_DAYS.length - 1));
  return INTERVAL_DAYS[clamped]!;
}

/**
 * Pure deterministic state machine projecting skill mastery states, transitions,
 * detour runs and idempotent side effects without ever reading wall-clock time.
 */
export function projectMasteryStates(input: ProjectMasteryInput): ProjectMasteryOutput {
  const rulesVersion = input.rulesVersion ?? RULES_VERSION;
  const states = new Map<string, SkillMasteryState>();
  if (input.initialStates) {
    for (const [k, v] of input.initialStates.entries()) {
      states.set(k, { ...v });
    }
  }

  const transitions: MasteryTransition[] = [];
  const effects: DomainEffect[] = [];
  const detourRuns = new Map<string, DetourRun>();
  const consecutiveCheckpointFailures = new Map<string, number>();

  const detourTriggerById = new Map<string, DetourTriggerContext>();
  if (input.detourTriggers) {
    for (const dt of input.detourTriggers) {
      detourTriggerById.set(dt.detourRunId, dt);
    }
  }

  const contextByAssessmentId = new Map<string, AssessmentEventInput>();
  for (const ev of [...input.assessmentEvents].sort(compareOrderedEvents)) {
    if (!contextByAssessmentId.has(ev.assessmentId) || ev.eventType === 'CLOSED') {
      contextByAssessmentId.set(ev.assessmentId, ev);
    }
  }

  const timeline: TimelineStep[] = [];

  for (const ev of input.assessmentEvents) {
    if (ev.eventType === 'OPENED' && ev.contextType === 'PRACTICE') {
      for (const skillKey of ev.skillKeys) {
        timeline.push({
          kind: 'PRACTICE_CONTACT',
          priority: 1,
          effectiveAt: ev.effectiveAt,
          orderKey: `${ev.deviceId}:${ev.deviceSeq}:${ev.eventId}:${skillKey}`,
          skillKey,
          eventId: ev.eventId,
        });
      }
    }
  }

  for (const att of input.rawAttempts) {
    const ctx = contextByAssessmentId.get(att.assessmentId)?.contextType;
    if (ctx === 'PRACTICE') {
      timeline.push({
        kind: 'PRACTICE_CONTACT',
        priority: 1,
        effectiveAt: att.effectiveAt,
        orderKey: `${att.deviceId}:${att.deviceSeq}:${att.eventId}:${att.skillKey}`,
        skillKey: att.skillKey,
        eventId: att.eventId,
      });
    }
  }

  if (input.diagnosticWaivers) {
    for (const waiver of input.diagnosticWaivers) {
      timeline.push({
        kind: 'DIAGNOSTIC_WAIVER',
        priority: 2,
        effectiveAt: waiver.effectiveAt,
        orderKey: waiver.eventId,
        skillKey: waiver.skillKey,
        eventId: waiver.eventId,
      });
    }
  }

  for (const result of input.assessmentResults) {
    timeline.push({
      kind: 'ASSESSMENT_RESULT',
      priority: 3,
      effectiveAt: result.effectiveAt,
      orderKey: `${result.assessmentId}:${result.skillKey}`,
      result,
    });
  }

  timeline.sort((a, b) => {
    const timeDiff = parseIsoMs(a.effectiveAt) - parseIsoMs(b.effectiveAt);
    if (timeDiff !== 0) return timeDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.orderKey < b.orderKey) return -1;
    if (a.orderKey > b.orderKey) return 1;
    return 0;
  });

  const getOrCreate = (skillKey: string): SkillMasteryState => {
    let existing = states.get(skillKey);
    if (!existing) {
      existing = createEmptyState(
        input.studentId,
        skillKey,
        input.curriculumVersionId,
        rulesVersion,
      );
      states.set(skillKey, existing);
    }
    return existing;
  };

  const recordTransition = (
    skillKey: string,
    fromState: MasteryState,
    toState: MasteryState,
    effectiveAt: string,
    causeAssessmentId: string | null,
    causeEventId: string | null,
  ) => {
    if (fromState === toState) return;
    transitions.push({
      studentId: input.studentId,
      skillKey,
      fromState,
      toState,
      causeAssessmentId,
      causeEventId,
      effectiveAt,
      rulesVersion,
      idempotencyKey: computeIdempotencyKey(
        input.studentId,
        skillKey,
        fromState,
        toState,
        causeAssessmentId ?? causeEventId ?? effectiveAt,
        rulesVersion,
      ),
    });
  };

  const applyDiagnosticWaiver = (
    skillKey: string,
    t: string,
    causeAssessmentId: string | null,
    causeEventId: string | null,
  ) => {
    const st = getOrCreate(skillKey);
    if (st.state !== 'NOT_STARTED' && st.state !== 'IN_PROGRESS') {
      return;
    }
    const prev = st.state;
    st.state = 'PROVISIONAL';
    st.provisionalOrigin = 'DIAGNOSTIC';
    st.enteredProvisionalAt = t;
    st.consolidatedAt = null;
    st.srsStep = 0;
    st.srsPassedCount = 0;
    st.holdStreak = 0;
    st.lastCountedReviewLocalDate = null;
    st.dueAt = addDaysIso(t, intervalForStep(0));
    st.lastEventId = causeEventId;
    st.lastEffectiveAt = t;
    st.rulesVersion = rulesVersion;
    recordTransition(skillKey, prev, 'PROVISIONAL', t, causeAssessmentId, causeEventId);
  };

  for (const step of timeline) {
    if (step.kind === 'PRACTICE_CONTACT') {
      const st = getOrCreate(step.skillKey);
      if (st.state === 'NOT_STARTED') {
        st.state = 'IN_PROGRESS';
        st.lastEventId = step.eventId;
        st.lastEffectiveAt = step.effectiveAt;
        st.rulesVersion = rulesVersion;
        recordTransition(step.skillKey, 'NOT_STARTED', 'IN_PROGRESS', step.effectiveAt, null, step.eventId);
      }
      continue;
    }

    if (step.kind === 'DIAGNOSTIC_WAIVER') {
      applyDiagnosticWaiver(step.skillKey, step.effectiveAt, null, step.eventId);
      continue;
    }

    const res = step.result;
    const t = res.effectiveAt;
    const st = getOrCreate(res.skillKey);

    if (res.contextType === 'DIAGNOSTIC') {
      if (res.outcome === 'PASS') {
        applyDiagnosticWaiver(res.skillKey, t, res.assessmentId, null);
      } else if (res.outcome === 'FAIL' && st.state === 'NOT_STARTED') {
        st.state = 'IN_PROGRESS';
        st.lastEffectiveAt = t;
        st.rulesVersion = rulesVersion;
        recordTransition(res.skillKey, 'NOT_STARTED', 'IN_PROGRESS', t, res.assessmentId, null);
      }
      continue;
    }

    if (res.contextType === 'CHECKPOINT') {
      if (res.outcome === 'PASS') {
        consecutiveCheckpointFailures.set(res.skillKey, 0);
        if (st.state === 'NOT_STARTED' || st.state === 'IN_PROGRESS') {
          const prev = st.state;
          st.state = 'PROVISIONAL';
          st.provisionalOrigin = 'CHECKPOINT';
          st.enteredProvisionalAt = t;
          st.consolidatedAt = null;
          st.srsStep = 0;
          st.srsPassedCount = 0;
          st.holdStreak = 0;
          st.lastCountedReviewLocalDate = null;
          st.dueAt = addDaysIso(t, intervalForStep(0));
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, prev, 'PROVISIONAL', t, res.assessmentId, null);
        }
      } else if (res.outcome === 'FAIL') {
        if (st.state === 'NOT_STARTED') {
          st.state = 'IN_PROGRESS';
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, 'NOT_STARTED', 'IN_PROGRESS', t, res.assessmentId, null);
        }
        const fails = (consecutiveCheckpointFailures.get(res.skillKey) ?? 0) + 1;
        consecutiveCheckpointFailures.set(res.skillKey, fails);
        if (fails >= 2) {
          effects.push({
            kind: 'TRIGGER_ROOT_CAUSE_PROBE',
            idempotencyKey: computeIdempotencyKey(
              'TRIGGER_ROOT_CAUSE_PROBE',
              input.studentId,
              res.skillKey,
              res.assessmentId,
              rulesVersion,
            ),
            studentId: input.studentId,
            skillKey: res.skillKey,
            assessmentId: res.assessmentId,
            effectiveAt: t,
          });
        }
      }
      continue;
    }

    if (res.contextType === 'REVIEW') {
      if (st.state !== 'PROVISIONAL' && st.state !== 'CONSOLIDATED') {
        continue;
      }

      if (res.outcome === 'INSUFFICIENT_EVIDENCE') {
        st.dueAt = addDaysIso(t, 1);
        st.lastEffectiveAt = t;
        st.rulesVersion = rulesVersion;
        continue;
      }

      const localDate = toLocalDateString(t, input.timezone);
      const isWithinDueWindow =
        st.dueAt !== null && parseIsoMs(t) >= parseIsoMs(st.dueAt) - DAY_MS;
      const isDistinctDay = localDate !== st.lastCountedReviewLocalDate;

      if (!isWithinDueWindow || !isDistinctDay) {
        // Early or same-day review counts only as extra practice, never altering mastery/SRS.
        continue;
      }

      if (res.outcome === 'PASS') {
        const nextStep = Math.min(st.srsStep + 1, 5);
        const nextPassed = st.srsPassedCount + 1;
        const prev = st.state;

        st.srsStep = nextStep;
        st.srsPassedCount = nextPassed;
        st.holdStreak = 0;
        st.lastCountedReviewLocalDate = localDate;
        st.dueAt = addDaysIso(t, intervalForStep(nextStep));
        st.lastEffectiveAt = t;
        st.rulesVersion = rulesVersion;

        if (
          prev === 'PROVISIONAL' &&
          st.enteredProvisionalAt !== null &&
          nextPassed >= CONSOLIDATION_MIN_REVIEWS &&
          parseIsoMs(t) - parseIsoMs(st.enteredProvisionalAt) >= CONSOLIDATION_MIN_DAYS * DAY_MS
        ) {
          st.state = 'CONSOLIDATED';
          st.consolidatedAt = t;
          recordTransition(res.skillKey, prev, 'CONSOLIDATED', t, res.assessmentId, null);
        }
      } else if (res.outcome === 'HOLD') {
        const nextHoldStreak = st.holdStreak + 1;
        const halfInterval = Math.max(2, Math.floor(intervalForStep(st.srsStep) / 2));
        st.lastCountedReviewLocalDate = localDate;
        st.dueAt = addDaysIso(t, halfInterval);
        st.lastEffectiveAt = t;
        st.rulesVersion = rulesVersion;

        if (st.state === 'CONSOLIDATED' && nextHoldStreak >= 2) {
          st.state = 'PROVISIONAL';
          st.provisionalOrigin = st.provisionalOrigin ?? 'CHECKPOINT';
          st.enteredProvisionalAt = t;
          st.consolidatedAt = null;
          st.srsPassedCount = 0;
          st.holdStreak = 0;
          recordTransition(res.skillKey, 'CONSOLIDATED', 'PROVISIONAL', t, res.assessmentId, null);
        } else {
          st.holdStreak = nextHoldStreak;
        }
      } else if (res.outcome === 'FAIL') {
        if (
          st.state === 'PROVISIONAL' &&
          st.provisionalOrigin === 'DIAGNOSTIC' &&
          st.srsPassedCount === 0
        ) {
          st.state = 'IN_PROGRESS';
          st.provisionalOrigin = null;
          st.enteredProvisionalAt = null;
          st.consolidatedAt = null;
          st.srsStep = 0;
          st.srsPassedCount = 0;
          st.holdStreak = 0;
          st.lastCountedReviewLocalDate = null;
          st.dueAt = null;
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, 'PROVISIONAL', 'IN_PROGRESS', t, res.assessmentId, null);
          effects.push({
            kind: 'GUARDRAIL_G4_WAIVER_FAILED',
            idempotencyKey: computeIdempotencyKey(
              'GUARDRAIL_G4_WAIVER_FAILED',
              input.studentId,
              res.skillKey,
              res.assessmentId,
              rulesVersion,
            ),
            studentId: input.studentId,
            skillKey: res.skillKey,
            assessmentId: res.assessmentId,
            effectiveAt: t,
          });
        } else {
          const prev = st.state;
          st.state = 'AT_RISK';
          st.srsStep = Math.max(st.srsStep - 2, 0);
          st.consolidatedAt = null;
          st.holdStreak = 0;
          st.lastCountedReviewLocalDate = localDate;
          st.dueAt = null;
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, prev, 'AT_RISK', t, res.assessmentId, null);
        }
      }
      continue;
    }

    if (res.contextType === 'DETOUR_PROBE') {
      const detourId = res.detourRunId ?? res.assessmentId;
      const triggerCtx = detourTriggerById.get(detourId);
      let run = detourRuns.get(detourId);
      if (!run) {
        run = {
          id: detourId,
          studentId: input.studentId,
          triggerSkillKey: triggerCtx?.triggerSkillKey ?? res.skillKey,
          triggerAssessmentId: triggerCtx?.triggerAssessmentId ?? res.assessmentId,
          rootCauseSkillKey: null,
          status: 'PROBING',
          attemptNumber: triggerCtx?.attemptNumber ?? 1,
          openedAt: t,
          closedAt: null,
          rulesVersion,
        };
        detourRuns.set(detourId, run);
      }

      if (res.outcome === 'FAIL') {
        if (run.triggerSkillKey !== res.skillKey) {
          run.rootCauseSkillKey = res.skillKey;
          run.status = 'ACTIVE';
        }
        if (st.state === 'PROVISIONAL' || st.state === 'CONSOLIDATED') {
          const prev = st.state;
          st.state = 'AT_RISK';
          st.srsStep = Math.max(st.srsStep - 2, 0);
          st.consolidatedAt = null;
          st.holdStreak = 0;
          st.dueAt = null;
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, prev, 'AT_RISK', t, res.assessmentId, null);
        }
      }
      continue;
    }

    if (res.contextType === 'RECOVERY' || res.contextType === 'DETOUR') {
      const detourId = res.detourRunId;
      let run = detourId ? detourRuns.get(detourId) : undefined;
      if (detourId && !run) {
        const triggerCtx = detourTriggerById.get(detourId);
        const triggerSkillKey = triggerCtx?.triggerSkillKey ?? res.skillKey;
        const hasDistinctRoot = res.skillKey !== triggerSkillKey;
        run = {
          id: detourId,
          studentId: input.studentId,
          triggerSkillKey,
          triggerAssessmentId: triggerCtx?.triggerAssessmentId ?? res.assessmentId,
          rootCauseSkillKey: hasDistinctRoot ? res.skillKey : null,
          status: hasDistinctRoot ? 'ACTIVE' : 'PROBING',
          attemptNumber: triggerCtx?.attemptNumber ?? 1,
          openedAt: t,
          closedAt: null,
          rulesVersion,
        };
        detourRuns.set(detourId, run);
      }

      if (res.outcome === 'PASS') {
        if (st.state === 'AT_RISK') {
          st.state = 'PROVISIONAL';
          st.provisionalOrigin = 'RECOVERY';
          st.enteredProvisionalAt = t;
          st.consolidatedAt = null;
          st.srsPassedCount = 0;
          st.holdStreak = 0;
          st.lastCountedReviewLocalDate = null;
          st.dueAt = addDaysIso(t, intervalForStep(st.srsStep));
          st.lastEffectiveAt = t;
          st.rulesVersion = rulesVersion;
          recordTransition(res.skillKey, 'AT_RISK', 'PROVISIONAL', t, res.assessmentId, null);
        }
        if (run) {
          run.status = 'PASSED';
          run.closedAt = t;
        }
      } else if (res.outcome === 'FAIL' && res.contextType === 'DETOUR' && run) {
        if (run.attemptNumber >= 2) {
          run.status = 'ESCALATED';
          run.closedAt = t;
          effects.push({
            kind: 'RED_ALERT_DETOUR_ESCALATED',
            idempotencyKey: computeIdempotencyKey(
              'RED_ALERT_DETOUR_ESCALATED',
              input.studentId,
              res.skillKey,
              run.id,
              rulesVersion,
            ),
            studentId: input.studentId,
            skillKey: res.skillKey,
            detourRunId: run.id,
            effectiveAt: t,
          });
        } else {
          run.status = 'FAILED';
          run.closedAt = t;
        }
      }
    }
  }

  return { states, transitions, detourRuns, effects };
}
