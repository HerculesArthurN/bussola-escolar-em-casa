import { toLocalDateString } from '../../domain-engine/src/time.ts';
import type { AttemptEventInput } from '../../domain-engine/src/types.ts';
import type {
  PlanEditConflict,
  PlanEditEventInput,
  PlanEditField,
  StoredPlanBlock,
} from './types.ts';

function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Applies field-level Last-Write-Wins (LWW) ordered strictly by Hybrid Logical Clock (HLC),
 * detecting concurrent edits by different actors on the same (block, field).
 */
export function resolvePlanEditsLww(
  baseBlocks: readonly StoredPlanBlock[],
  editEvents: readonly PlanEditEventInput[],
): {
  resolvedBlocks: StoredPlanBlock[];
  conflicts: PlanEditConflict[];
} {
  const orderedEdits = [...editEvents].sort((a, b) => {
    const h = compareLex(a.hlc, b.hlc);
    if (h !== 0) return h;
    return compareLex(a.eventId, b.eventId);
  });

  const blockMap = new Map<string, StoredPlanBlock>(
    baseBlocks.map((b) => [b.id, { ...b }]),
  );
  const lastActorByField = new Map<string, string>();
  const conflicts: PlanEditConflict[] = [];

  for (const ev of orderedEdits) {
    const block = blockMap.get(ev.planBlockId);
    if (!block) continue;

    const fieldKey = `${ev.planBlockId}:${ev.field}`;
    const prevActor = lastActorByField.get(fieldKey);
    if (prevActor !== undefined && prevActor !== ev.actorAccountId) {
      conflicts.push({
        planBlockId: ev.planBlockId,
        field: ev.field,
        previousActorAccountId: prevActor,
        winningActorAccountId: ev.actorAccountId,
        winningHlc: ev.hlc,
      });
    }
    lastActorByField.set(fieldKey, ev.actorAccountId);

    applyFieldEdit(block, ev.field, ev.newValue);
  }

  return {
    resolvedBlocks: [...blockMap.values()].sort((a, b) => {
      const d = compareLex(a.scheduledDate, b.scheduledDate);
      if (d !== 0) return d;
      return a.seq - b.seq;
    }),
    conflicts,
  };
}

function applyFieldEdit(
  block: StoredPlanBlock,
  field: PlanEditField,
  newValue: unknown,
): void {
  switch (field) {
    case 'scheduled_date':
      if (typeof newValue === 'string') {
        block.scheduledDate = newValue;
      }
      break;
    case 'seq':
      if (typeof newValue === 'number' && Number.isInteger(newValue) && newValue >= 1) {
        block.seq = newValue;
      }
      break;
    case 'planned_minutes':
      if (typeof newValue === 'number' && Number.isInteger(newValue) && newValue >= 1 && newValue <= 300) {
        block.plannedMinutes = newValue;
        if (block.mediationMinutes > newValue) {
          block.mediationMinutes = newValue;
        }
      }
      break;
    case 'mediation_guardian_id':
      if (newValue === null) {
        block.mediationGuardianId = null;
        block.mediationMinutes = 0;
      } else if (typeof newValue === 'string') {
        block.mediationGuardianId = newValue;
        if (block.mediationMinutes === 0) {
          block.mediationMinutes = block.plannedMinutes;
        }
      }
      break;
    case 'pinned_by_user':
      if (typeof newValue === 'boolean') {
        block.pinnedByUser = newValue;
      }
      break;
  }
}

/**
 * Derives block completion strictly from immutable attempt_events (never stored as mutable column).
 */
export function deriveBlockCompletion(
  blocks: readonly StoredPlanBlock[],
  attempts: readonly AttemptEventInput[],
  timezone: string,
): Map<string, boolean> {
  const remainingAttemptsBySkill = new Map<string, string[]>();
  for (const att of attempts) {
    const localDate = toLocalDateString(att.effectiveAt, timezone);
    const list = remainingAttemptsBySkill.get(att.skillKey) ?? [];
    list.push(localDate);
    remainingAttemptsBySkill.set(att.skillKey, list);
  }
  for (const list of remainingAttemptsBySkill.values()) {
    list.sort();
  }

  const orderedBlocks = [...blocks].sort((a, b) => {
    const d = compareLex(a.scheduledDate, b.scheduledDate);
    if (d !== 0) return d;
    return a.seq - b.seq;
  });

  const completion = new Map<string, boolean>();
  for (const block of orderedBlocks) {
    if (!block.skillKey) {
      completion.set(block.id, false);
      continue;
    }
    const dates = remainingAttemptsBySkill.get(block.skillKey);
    if (!dates || dates.length === 0) {
      completion.set(block.id, false);
      continue;
    }
    const idx = dates.findIndex((d) => d >= block.scheduledDate);
    if (idx >= 0) {
      dates.splice(idx, 1);
      completion.set(block.id, true);
    } else {
      completion.set(block.id, false);
    }
  }

  return completion;
}
