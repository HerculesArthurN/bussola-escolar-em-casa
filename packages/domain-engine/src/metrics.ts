import type { IdbMetricsResult, MasteryState, SkillMasteryState, SkillNode } from './types.ts';

const STATE_VALUE: Readonly<Record<MasteryState, number>> = {
  CONSOLIDATED: 1.0,
  PROVISIONAL: 0.6,
  IN_PROGRESS: 0.3,
  AT_RISK: 0.3,
  NOT_STARTED: 0.0,
};

function skillWeight(skill: SkillNode): number {
  if (skill.isMilestone) return 3;
  if (skill.centralityScore >= 2) return 2;
  return 1;
}

/**
 * Computes the Ring 1 Base Mastery Index (IDB) and strict % Consolidated
 * across RING_1 skills up to the student's target grade (PRD §6).
 */
export function computeRing1Idb(
  skills: readonly SkillNode[],
  masteryStates: ReadonlyMap<string, SkillMasteryState>,
  maxGrade: number,
): IdbMetricsResult {
  const relevant = skills.filter((s) => s.ring === 'RING_1' && s.targetGrade <= maxGrade);
  if (relevant.length === 0) {
    return { idb: 0, consolidatedPct: 0, totalWeight: 0, skillCount: 0 };
  }

  let weightedSum = 0;
  let consolidatedWeightedSum = 0;
  let totalWeight = 0;

  for (const sk of relevant) {
    const w = skillWeight(sk);
    const st = masteryStates.get(sk.skillKey)?.state ?? 'NOT_STARTED';
    totalWeight += w;
    weightedSum += w * STATE_VALUE[st];
    if (st === 'CONSOLIDATED') {
      consolidatedWeightedSum += w;
    }
  }

  return {
    idb: totalWeight > 0 ? Math.round((weightedSum / totalWeight) * 10_000) / 10_000 : 0,
    consolidatedPct:
      totalWeight > 0 ? Math.round((consolidatedWeightedSum / totalWeight) * 10_000) / 10_000 : 0,
    totalWeight,
    skillCount: relevant.length,
  };
}
