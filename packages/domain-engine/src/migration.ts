import { addDaysIso } from './time.ts';
import {
  INTERVAL_DAYS,
  RULES_VERSION,
  type CurriculumMigrationStep,
  type MasteryState,
  type SkillMasteryState,
} from './types.ts';

const STATE_RANK: Readonly<Record<MasteryState, number>> = {
  NOT_STARTED: 0,
  IN_PROGRESS: 1,
  AT_RISK: 2,
  PROVISIONAL: 3,
  CONSOLIDATED: 4,
};

function cloneForVersion(
  base: SkillMasteryState,
  skillKey: string,
  toVersionId: string,
  rulesVersion: string,
): SkillMasteryState {
  return {
    ...base,
    skillKey,
    curriculumVersionId: toVersionId,
    rulesVersion,
  };
}

function makeFresh(
  studentId: string,
  skillKey: string,
  toVersionId: string,
  rulesVersion: string,
): SkillMasteryState {
  return {
    studentId,
    skillKey,
    curriculumVersionId: toVersionId,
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

function makeMigrationProvisional(
  studentId: string,
  skillKey: string,
  toVersionId: string,
  effectiveAt: string,
  rulesVersion: string,
): SkillMasteryState {
  return {
    studentId,
    skillKey,
    curriculumVersionId: toVersionId,
    state: 'PROVISIONAL',
    provisionalOrigin: 'MIGRATION',
    enteredProvisionalAt: effectiveAt,
    consolidatedAt: null,
    srsStep: 0,
    srsPassedCount: 0,
    holdStreak: 0,
    lastCountedReviewLocalDate: null,
    dueAt: addDaysIso(effectiveAt, INTERVAL_DAYS[0]),
    lastEventId: null,
    lastEffectiveAt: effectiveAt,
    rulesVersion,
  };
}

/**
 * Applies a single curriculum version migration step deterministically.
 */
function applySingleVersionMigration(
  studentId: string,
  currentStates: ReadonlyMap<string, SkillMasteryState>,
  steps: readonly CurriculumMigrationStep[],
  toVersionId: string,
  effectiveAt: string,
  rulesVersion: string,
): Map<string, SkillMasteryState> {
  const next = new Map<string, SkillMasteryState>();
  const touchedSources = new Set<string>();

  for (const step of steps) {
    for (const src of step.sourceSkillKeys) {
      touchedSources.add(src);
    }

    switch (step.migrationType) {
      case 'ADD': {
        for (const targetKey of step.targetSkillKeys) {
          if (!next.has(targetKey)) {
            next.set(targetKey, makeFresh(studentId, targetKey, toVersionId, rulesVersion));
          }
        }
        break;
      }

      case 'DEPRECATE': {
        // Archived: removed from active state map; historical snapshots remain reproducible.
        break;
      }

      case 'RENAME_KEY': {
        const srcKey = step.sourceSkillKeys[0]!;
        const dstKey = step.targetSkillKeys[0]!;
        const srcState = currentStates.get(srcKey);
        if (srcState) {
          next.set(dstKey, cloneForVersion(srcState, dstKey, toVersionId, rulesVersion));
        } else {
          next.set(dstKey, makeFresh(studentId, dstKey, toVersionId, rulesVersion));
        }
        break;
      }

      case 'SPLIT': {
        const srcKey = step.sourceSkillKeys[0]!;
        const srcState = currentStates.get(srcKey);
        for (const targetKey of step.targetSkillKeys) {
          if (!srcState || srcState.state === 'NOT_STARTED') {
            next.set(targetKey, makeFresh(studentId, targetKey, toVersionId, rulesVersion));
          } else if (srcState.state === 'CONSOLIDATED' || srcState.state === 'PROVISIONAL') {
            next.set(
              targetKey,
              makeMigrationProvisional(studentId, targetKey, toVersionId, effectiveAt, rulesVersion),
            );
          } else {
            next.set(targetKey, cloneForVersion(srcState, targetKey, toVersionId, rulesVersion));
          }
        }
        break;
      }

      case 'MERGE': {
        const targetKey = step.targetSkillKeys[0]!;
        let lowest: SkillMasteryState | null = null;
        for (const srcKey of step.sourceSkillKeys) {
          const st =
            currentStates.get(srcKey) ?? makeFresh(studentId, srcKey, toVersionId, rulesVersion);
          if (!lowest || STATE_RANK[st.state] < STATE_RANK[lowest.state]) {
            lowest = st;
          }
        }
        if (lowest) {
          next.set(targetKey, cloneForVersion(lowest, targetKey, toVersionId, rulesVersion));
        } else {
          next.set(targetKey, makeFresh(studentId, targetKey, toVersionId, rulesVersion));
        }
        break;
      }
    }
  }

  for (const [skillKey, state] of currentStates.entries()) {
    if (!touchedSources.has(skillKey) && !next.has(skillKey)) {
      next.set(skillKey, cloneForVersion(state, skillKey, toVersionId, rulesVersion));
    }
  }

  return next;
}

/**
 * Applies chained consecutive curriculum migrations (e.g. v1 -> v2 -> v3) deterministically.
 */
export function applyCurriculumMigrationChain(
  studentId: string,
  initialStates: ReadonlyMap<string, SkillMasteryState>,
  steps: readonly CurriculumMigrationStep[],
  fromVersionId: string,
  effectiveAt: string,
  rulesVersion: string = RULES_VERSION,
): Map<string, SkillMasteryState> {
  const byFromVersion = new Map<string, CurriculumMigrationStep[]>();
  for (const step of steps) {
    const list = byFromVersion.get(step.fromVersionId);
    if (list) list.push(step);
    else byFromVersion.set(step.fromVersionId, [step]);
  }

  let currentVersion = fromVersionId;
  let currentStates = new Map<string, SkillMasteryState>(initialStates);
  const visited = new Set<string>([currentVersion]);

  while (true) {
    const versionSteps = byFromVersion.get(currentVersion);
    if (!versionSteps || versionSteps.length === 0) break;

    const toVersionIds = new Set(versionSteps.map((s) => s.toVersionId));
    if (toVersionIds.size !== 1) {
      throw new Error(`Migração ambígua a partir de ${currentVersion}`);
    }
    const nextVersion = versionSteps[0]!.toVersionId;
    if (visited.has(nextVersion)) {
      throw new Error(`Ciclo detectado na cadeia de migração curricular em ${nextVersion}`);
    }
    visited.add(nextVersion);

    currentStates = applySingleVersionMigration(
      studentId,
      currentStates,
      versionSteps,
      nextVersion,
      effectiveAt,
      rulesVersion,
    );
    currentVersion = nextVersion;
  }

  return currentStates;
}
