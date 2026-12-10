import { compareOrderedEvents } from './time.ts';
import {
  RULES_VERSION,
  type GatingOverrideAction,
  type GatingOverrideEventInput,
  type GatingState,
  type PrerequisiteEdge,
  type SkillMasteryState,
  type SkillNode,
} from './types.ts';

/**
 * Computes gating state per skill from HARD prerequisite edges and manual guardian overrides.
 * Manual overrides unlock dependent skills without altering mastery states or KPIs.
 */
export function computeGatingStates(
  studentId: string,
  skills: readonly SkillNode[],
  prerequisites: readonly PrerequisiteEdge[],
  masteryStates: ReadonlyMap<string, SkillMasteryState>,
  overrideEvents: readonly GatingOverrideEventInput[] = [],
  rulesVersion: string = RULES_VERSION,
): Map<string, GatingState> {
  const skillById = new Map<string, SkillNode>();
  for (const sk of skills) {
    skillById.set(sk.id, sk);
  }

  const hardPrereqsByTargetKey = new Map<string, string[]>();
  for (const edge of prerequisites) {
    if (edge.edgeType !== 'HARD') continue;
    const source = skillById.get(edge.sourceSkillId);
    const target = skillById.get(edge.targetSkillId);
    if (!source || !target) continue;
    const list = hardPrereqsByTargetKey.get(target.skillKey);
    if (list) list.push(source.skillKey);
    else hardPrereqsByTargetKey.set(target.skillKey, [source.skillKey]);
  }

  const latestOverrideBySkill = new Map<string, GatingOverrideAction>();
  for (const ev of [...overrideEvents].sort(compareOrderedEvents)) {
    latestOverrideBySkill.set(ev.skillKey, ev.action);
  }

  const result = new Map<string, GatingState>();
  for (const sk of skills) {
    const prereqKeys = hardPrereqsByTargetKey.get(sk.skillKey) ?? [];
    const blockingSkillKeys: string[] = [];

    for (const reqKey of prereqKeys) {
      const reqState = masteryStates.get(reqKey)?.state ?? 'NOT_STARTED';
      const reqOverride = latestOverrideBySkill.get(reqKey) === 'GRANT';
      if (reqState !== 'PROVISIONAL' && reqState !== 'CONSOLIDATED' && !reqOverride) {
        blockingSkillKeys.push(reqKey);
      }
    }
    blockingSkillKeys.sort();

    const viaOverride = latestOverrideBySkill.get(sk.skillKey) === 'GRANT';
    const isUnlocked = viaOverride || blockingSkillKeys.length === 0;

    result.set(sk.skillKey, {
      studentId,
      skillKey: sk.skillKey,
      isUnlocked,
      viaOverride,
      blockingSkillKeys,
      rulesVersion,
    });
  }

  return result;
}
