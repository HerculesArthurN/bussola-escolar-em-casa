import { compareOrderedEvents, parseIsoMs } from './time.ts';
import {
  RULES_VERSION,
  type AssessmentContext,
  type AssessmentEventInput,
  type AssessmentOutcome,
  type AssessmentResult,
  type AttemptEventInput,
  type EvidenceAnnotation,
  type ItemDefinition,
} from './types.ts';

function judgeSkillAssessment(
  contextType: AssessmentContext,
  validItems: number,
  validCorrect: number,
  validFormats: number,
  validContextualized: number,
): AssessmentOutcome {
  if (validItems === 0) {
    return 'INSUFFICIENT_EVIDENCE';
  }
  const score = validCorrect / validItems;

  switch (contextType) {
    case 'CHECKPOINT':
      if (validItems < 5 || validFormats < 2 || validContextualized < 1) {
        return 'INSUFFICIENT_EVIDENCE';
      }
      return score >= 0.8 ? 'PASS' : 'FAIL';

    case 'REVIEW':
      if (validItems < 3) {
        return 'INSUFFICIENT_EVIDENCE';
      }
      if (score >= 0.8) return 'PASS';
      if (score >= 0.7) return 'HOLD';
      return 'FAIL';

    case 'RECOVERY':
    case 'DETOUR':
      if (validItems < 4) {
        return 'INSUFFICIENT_EVIDENCE';
      }
      return score >= 0.75 ? 'PASS' : 'FAIL';

    case 'DETOUR_PROBE':
      if (validItems < 3) {
        return 'INSUFFICIENT_EVIDENCE';
      }
      return score >= 0.6 ? 'PASS' : 'FAIL';

    case 'DIAGNOSTIC':
    case 'PRACTICE':
    case 'SIMULATION':
      return score >= 0.8 ? 'PASS' : 'FAIL';
  }
}

/**
 * Evaluates all CLOSED assessments per (assessmentId, skillKey).
 * Assessments without a CLOSED event are ignored (not judged).
 */
export function evaluateAssessments(
  assessmentEvents: readonly AssessmentEventInput[],
  rawAttempts: readonly AttemptEventInput[],
  annotations: readonly EvidenceAnnotation[],
  itemsByRevision: ReadonlyMap<string, ItemDefinition>,
  rulesVersion: string = RULES_VERSION,
): AssessmentResult[] {
  const orderedEvents = [...assessmentEvents].sort(compareOrderedEvents);

  const openedSkillKeys = new Map<string, Set<string>>();
  const closedEvents = new Map<string, AssessmentEventInput>();

  for (const ev of orderedEvents) {
    if (ev.eventType === 'OPENED') {
      const set = openedSkillKeys.get(ev.assessmentId) ?? new Set<string>();
      for (const sk of ev.skillKeys) set.add(sk);
      openedSkillKeys.set(ev.assessmentId, set);
    } else if (ev.eventType === 'CLOSED') {
      closedEvents.set(ev.assessmentId, ev);
    }
  }

  const annotationByEventId = new Map<string, EvidenceAnnotation>();
  for (const ann of annotations) {
    annotationByEventId.set(ann.eventId, ann);
  }

  const attemptsByAssessment = new Map<string, AttemptEventInput[]>();
  for (const att of rawAttempts) {
    const list = attemptsByAssessment.get(att.assessmentId);
    if (list) list.push(att);
    else attemptsByAssessment.set(att.assessmentId, [att]);
  }

  const results: AssessmentResult[] = [];

  for (const closedEv of closedEvents.values()) {
    const assessmentAttempts = attemptsByAssessment.get(closedEv.assessmentId) ?? [];
    const skillSet = new Set<string>(closedEv.skillKeys);
    const openedSet = openedSkillKeys.get(closedEv.assessmentId);
    if (openedSet) {
      for (const sk of openedSet) skillSet.add(sk);
    }
    for (const att of assessmentAttempts) {
      skillSet.add(att.skillKey);
    }

    for (const skillKey of [...skillSet].sort()) {
      const skillAttempts = assessmentAttempts.filter((a) => a.skillKey === skillKey);
      let validItems = 0;
      let validCorrect = 0;
      let validContextualized = 0;
      const formats = new Set<string>();

      for (const att of skillAttempts) {
        const ann = annotationByEventId.get(att.eventId);
        if (!ann || !ann.isValidEvidence) continue;
        const item = itemsByRevision.get(`${att.itemKey}:${att.itemRevision}`);
        if (item && !item.allowedContexts.includes(closedEv.contextType)) {
          continue;
        }
        validItems += 1;
        if (ann.isCorrect) validCorrect += 1;
        if (item) {
          formats.add(item.format);
          if (item.isContextualized) validContextualized += 1;
        }
      }

      const outcome = judgeSkillAssessment(
        closedEv.contextType,
        validItems,
        validCorrect,
        formats.size,
        validContextualized,
      );

      results.push({
        studentId: closedEv.studentId,
        assessmentId: closedEv.assessmentId,
        skillKey,
        contextType: closedEv.contextType,
        effectiveAt: closedEv.effectiveAt,
        validItems,
        validCorrect,
        validFormats: formats.size,
        validContextualized,
        score: validItems > 0 ? Math.round((validCorrect / validItems) * 10_000) / 10_000 : null,
        outcome,
        detourRunId: closedEv.detourRunId,
        rulesVersion,
      });
    }
  }

  results.sort((a, b) => {
    const t = parseIsoMs(a.effectiveAt) - parseIsoMs(b.effectiveAt);
    if (t !== 0) return t;
    if (a.assessmentId < b.assessmentId) return -1;
    if (a.assessmentId > b.assessmentId) return 1;
    if (a.skillKey < b.skillKey) return -1;
    if (a.skillKey > b.skillKey) return 1;
    return 0;
  });

  return results;
}
