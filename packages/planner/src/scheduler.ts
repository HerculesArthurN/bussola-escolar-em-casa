import { computeIdempotencyKey } from '../../domain-engine/src/hash.ts';
import { toLocalDateString } from '../../domain-engine/src/time.ts';
import {
  addDaysToDate,
  enumerateStudyDates,
  resolveExcludedDates,
  type StudyDaySlot,
} from './calendar.ts';
import type {
  FamilyPlanInput,
  FamilyPlanResult,
  GuardianCapacitySpec,
  PlanBlockType,
  PlannedBlock,
  SkillPlanningSpec,
  StudentPlanOutput,
  StudentPlanningInput,
  ViabilityOption,
} from './types.ts';

interface DemandItem {
  studentId: string;
  skillKey: string | null;
  blockType: PlanBlockType;
  priorityRank: 1 | 2 | 3 | 4 | 5;
  sortScore: number;
  dueDate: string | null;
  requiredMinutes: number;
  mediationRatio: number;
  deferrable: boolean;
  mandatory: boolean;
}

const RING_WEIGHT: Readonly<Record<'RING_1' | 'RING_2' | 'RING_3', number>> = {
  RING_1: 3,
  RING_2: 2,
  RING_3: 1,
};

function defaultMediationRatio(gradeLevel: number): number {
  if (gradeLevel <= 2) return 1.0;
  if (gradeLevel <= 5) return 0.5;
  return 0.0;
}

function collectHardPrereqsOfRing1Milestones(student: StudentPlanningInput): Set<string> {
  const skillById = new Map(student.skills.map((s) => [s.id, s]));
  const prereqsByTarget = new Map<string, string[]>();
  for (const edge of student.prerequisites) {
    if (edge.edgeType !== 'HARD') continue;
    const list = prereqsByTarget.get(edge.targetSkillId) ?? [];
    list.push(edge.sourceSkillId);
    prereqsByTarget.set(edge.targetSkillId, list);
  }

  const result = new Set<string>();
  const queue: string[] = [];
  for (const sk of student.skills) {
    if (sk.ring === 'RING_1' && sk.isMilestone && sk.targetGrade <= student.gradeLevel) {
      for (const reqId of prereqsByTarget.get(sk.id) ?? []) {
        queue.push(reqId);
      }
    }
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const sk = skillById.get(id);
    if (sk) {
      result.add(sk.skillKey);
    }
    for (const parentId of prereqsByTarget.get(id) ?? []) {
      if (!visited.has(parentId)) {
        queue.push(parentId);
      }
    }
  }

  return result;
}

function topologicalRank(skills: readonly SkillPlanningSpec[], prerequisites: StudentPlanningInput['prerequisites']): Map<string, number> {
  const byId = new Map(skills.map((s) => [s.id, s]));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const sk of skills) {
    inDegree.set(sk.id, 0);
    adj.set(sk.id, []);
  }
  for (const e of prerequisites) {
    if (e.edgeType !== 'HARD') continue;
    if (!byId.has(e.sourceSkillId) || !byId.has(e.targetSkillId)) continue;
    adj.get(e.sourceSkillId)!.push(e.targetSkillId);
    inDegree.set(e.targetSkillId, (inDegree.get(e.targetSkillId) ?? 0) + 1);
  }

  const ready: SkillPlanningSpec[] = [];
  for (const sk of skills) {
    if ((inDegree.get(sk.id) ?? 0) === 0) ready.push(sk);
  }

  const rank = new Map<string, number>();
  let idx = 0;
  while (ready.length > 0) {
    ready.sort((a, b) => {
      if (a.isMilestone !== b.isMilestone) return a.isMilestone ? -1 : 1;
      if (a.centralityScore !== b.centralityScore) return b.centralityScore - a.centralityScore;
      return a.skillKey < b.skillKey ? -1 : a.skillKey > b.skillKey ? 1 : 0;
    });
    const current = ready.shift()!;
    rank.set(current.skillKey, idx++);
    for (const nextId of adj.get(current.id) ?? []) {
      const deg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) {
        const nextSkill = byId.get(nextId);
        if (nextSkill) ready.push(nextSkill);
      }
    }
  }

  for (const sk of skills) {
    if (!rank.has(sk.skillKey)) {
      rank.set(sk.skillKey, idx++);
    }
  }
  return rank;
}

function buildStudentDemand(
  student: StudentPlanningInput,
  usableStudentMinutes: number,
  targetEndDate: string,
  deferredSkillKeys: ReadonlySet<string>,
): DemandItem[] {
  const medRatio = student.mediationRatio ?? defaultMediationRatio(student.gradeLevel);
  const hardMilestonePrereqs = collectHardPrereqsOfRing1Milestones(student);
  const topoRank = topologicalRank(student.skills, student.prerequisites);
  const items: DemandItem[] = [];

  const activeDetourSkills = new Set<string>();
  for (const dr of student.detourRuns) {
    if (dr.status === 'PROBING' || dr.status === 'ACTIVE' || dr.status === 'ESCALATED') {
      if (dr.rootCauseSkillKey) activeDetourSkills.add(dr.rootCauseSkillKey);
      else activeDetourSkills.add(dr.triggerSkillKey);
    }
  }

  const hasRing1GapsBelowGrade = student.skills.some((sk) => {
    if (sk.ring !== 'RING_1' || sk.targetGrade >= student.gradeLevel) return false;
    const st = student.masteryStates.get(sk.skillKey)?.state ?? 'NOT_STARTED';
    return st !== 'PROVISIONAL' && st !== 'CONSOLIDATED';
  });

  const gapShare = hasRing1GapsBelowGrade
    ? (student.gapShareWithGaps ?? 0.7)
    : (student.gapShareWithoutGaps ?? 0.3);

  for (const sk of student.skills) {
    if (sk.targetGrade > student.gradeLevel) continue;
    if (deferredSkillKeys.has(sk.skillKey)) continue;

    const mastery = student.masteryStates.get(sk.skillKey);
    const state = mastery?.state ?? 'NOT_STARTED';
    const ringWeight = RING_WEIGHT[sk.ring];
    const goalWeight = student.goalWeights.get(sk.skillKey) ?? 1.0;

    if (sk.ring === 'RING_3') {
      if (student.includeRing3 && (state === 'NOT_STARTED' || state === 'IN_PROGRESS')) {
        items.push({
          studentId: student.studentId,
          skillKey: sk.skillKey,
          blockType: 'FREE_RHYTHM',
          priorityRank: 5,
          sortScore: sk.centralityScore * ringWeight,
          dueDate: null,
          requiredMinutes: Math.max(5, sk.expectedMinutes),
          mediationRatio: medRatio,
          deferrable: true,
          mandatory: false,
        });
      }
      continue;
    }

    // Revisão devida no horizonte (PROVISIONAL ou CONSOLIDATED)
    if (state === 'PROVISIONAL' || state === 'CONSOLIDATED') {
      if (mastery?.dueAt) {
        const dueDate = toLocalDateString(mastery.dueAt, 'UTC');
        if (dueDate <= targetEndDate) {
          items.push({
            studentId: student.studentId,
            skillKey: sk.skillKey,
            blockType: 'REVIEW',
            priorityRank: 2,
            sortScore: sk.centralityScore * ringWeight,
            dueDate,
            requiredMinutes: Math.max(5, Math.min(20, Math.ceil(sk.expectedMinutes * 0.4))),
            mediationRatio: medRatio,
            deferrable: false,
            mandatory: true,
          });
        }
      }
      continue;
    }

    // AT_RISK ou detour ativo
    if (state === 'AT_RISK' || activeDetourSkills.has(sk.skillKey)) {
      const isHardPrereq = hardMilestonePrereqs.has(sk.skillKey);
      items.push({
        studentId: student.studentId,
        skillKey: sk.skillKey,
        blockType: 'DETOUR',
        priorityRank: isHardPrereq ? 1 : 2,
        sortScore: sk.centralityScore * ringWeight * 10,
        dueDate: null,
        requiredMinutes: Math.max(10, sk.expectedMinutes),
        mediationRatio: medRatio,
        deferrable: false,
        mandatory: true,
      });
      continue;
    }

    // NOT_STARTED ou IN_PROGRESS
    if (sk.ring === 'RING_1') {
      const isHardPrereq = hardMilestonePrereqs.has(sk.skillKey);
      items.push({
        studentId: student.studentId,
        skillKey: sk.skillKey,
        blockType: 'NEW_CONTENT',
        priorityRank: isHardPrereq ? 1 : 3,
        sortScore:
          (sk.isMilestone ? 1000 : 0) +
          sk.centralityScore * ringWeight -
          (topoRank.get(sk.skillKey) ?? 0) * 0.01,
        dueDate: null,
        requiredMinutes: Math.max(5, sk.expectedMinutes),
        mediationRatio: medRatio,
        deferrable: !sk.isMilestone && !isHardPrereq,
        mandatory: true,
      });
    } else if (sk.ring === 'RING_2') {
      if (student.mode === 'SCHOOL_COMPLEMENT' && hasRing1GapsBelowGrade) {
        // No modo contraturno com lacunas na base, Ring 2 entra depois e é adiável
        items.push({
          studentId: student.studentId,
          skillKey: sk.skillKey,
          blockType: 'NEW_CONTENT',
          priorityRank: 4,
          sortScore: goalWeight * sk.centralityScore * ringWeight,
          dueDate: null,
          requiredMinutes: Math.max(5, sk.expectedMinutes),
          mediationRatio: medRatio,
          deferrable: true,
          mandatory: false,
        });
      } else {
        items.push({
          studentId: student.studentId,
          skillKey: sk.skillKey,
          blockType: 'NEW_CONTENT',
          priorityRank: 4,
          sortScore: goalWeight * sk.centralityScore * ringWeight,
          dueDate: null,
          requiredMinutes: Math.max(5, sk.expectedMinutes),
          mediationRatio: medRatio,
          deferrable: true,
          mandatory: true,
        });
      }
    }
  }

  if (student.mode === 'SCHOOL_COMPLEMENT' && student.schoolSyncTopics?.length) {
    const schoolBudget = Math.max(0, Math.floor(usableStudentMinutes * (1 - gapShare)));
    let allocatedSchool = 0;
    for (const topic of student.schoolSyncTopics) {
      if (topic.skillKey && deferredSkillKeys.has(topic.skillKey)) continue;
      if (allocatedSchool + topic.plannedMinutes > schoolBudget && schoolBudget > 0) continue;
      allocatedSchool += topic.plannedMinutes;
      items.push({
        studentId: student.studentId,
        skillKey: topic.skillKey,
        blockType: 'SCHOOL_SYNC',
        priorityRank: 4,
        sortScore: hasRing1GapsBelowGrade ? 1 : 50,
        dueDate: null,
        requiredMinutes: Math.max(5, topic.plannedMinutes),
        mediationRatio: medRatio,
        deferrable: true,
        mandatory: !hasRing1GapsBelowGrade,
      });
    }
  }

  return items;
}

interface AllocationAttempt {
  studentSlots: Map<string, StudyDaySlot[]>;
  studentPlans: Map<string, StudentPlanOutput>;
  guardianWeeklyMediationUsed: Map<string, Map<string, number>>;
  unallocatedMandatory: Array<{
    item: DemandItem;
    remainingMinutes: number;
    blockedByMediation: boolean;
  }>;
  deferrableAllocated: DemandItem[];
}

function runAllocation(
  input: FamilyPlanInput,
  targetEndDate: string,
  deferredByStudent: ReadonlyMap<string, ReadonlySet<string>>,
  extraDailyMinutesByStudent: ReadonlyMap<string, number>,
  extraWeeklyMediationByGuardian: ReadonlyMap<string, number>,
): AllocationAttempt {
  const studentSlots = new Map<string, StudyDaySlot[]>();
  const studentUsableBudget = new Map<string, number>();
  const studentDayRemaining = new Map<string, Map<string, number>>();
  const studentDayReviewCap = new Map<string, Map<string, number>>();
  const studentDayReviewUsed = new Map<string, Map<string, number>>();
  const studentDaySeq = new Map<string, Map<string, number>>();
  const studentBlocks = new Map<string, PlannedBlock[]>();

  const guardianWeeklyCap = new Map<string, number>(
    input.guardians.map((g) => [
      g.guardianId,
      g.weeklyMediationMinutes + (extraWeeklyMediationByGuardian.get(g.guardianId) ?? 0),
    ]),
  );
  const guardianWeeklyMediationUsed = new Map<string, Map<string, number>>(
    input.guardians.map((g) => [g.guardianId, new Map<string, number>()]),
  );

  for (const st of input.students) {
    const excluded = resolveExcludedDates(input.calendarEvents, st.studentId);
    const extraDaily = extraDailyMinutesByStudent.get(st.studentId) ?? 0;
    const adjustedWeekdays: Record<number, number> = {};
    for (let dow = 0; dow <= 6; dow++) {
      const base = st.dailyMinutesByWeekday[dow] ?? 0;
      adjustedWeekdays[dow] = base > 0 ? base + extraDaily : 0;
    }

    const slots = enumerateStudyDates(input.horizonStart, targetEndDate, excluded, adjustedWeekdays);
    studentSlots.set(st.studentId, slots);

    const totalRaw = slots.reduce((acc, s) => acc + s.capacityMinutes, 0);
    studentUsableBudget.set(st.studentId, Math.floor(totalRaw * 0.85));

    const remMap = new Map<string, number>();
    const revCapMap = new Map<string, number>();
    const revUsedMap = new Map<string, number>();
    const seqMap = new Map<string, number>();
    for (const slot of slots) {
      remMap.set(slot.date, slot.capacityMinutes);
      revCapMap.set(slot.date, Math.floor(slot.capacityMinutes * 0.25));
      revUsedMap.set(slot.date, 0);
      seqMap.set(slot.date, 1);
    }
    studentDayRemaining.set(st.studentId, remMap);
    studentDayReviewCap.set(st.studentId, revCapMap);
    studentDayReviewUsed.set(st.studentId, revUsedMap);
    studentDaySeq.set(st.studentId, seqMap);
    studentBlocks.set(st.studentId, []);
  }

  // Reserva blocos fixados pelo usuário antes de alocar novos
  const studentHorizonRemaining = new Map<string, number>(studentUsableBudget);
  for (const st of input.students) {
    const remMap = studentDayRemaining.get(st.studentId)!;
    const revUsedMap = studentDayReviewUsed.get(st.studentId)!;
    const seqMap = studentDaySeq.get(st.studentId)!;
    const blocks = studentBlocks.get(st.studentId)!;

    for (const pinned of st.pinnedBlocks ?? []) {
      if (pinned.scheduledDate < input.horizonStart || pinned.scheduledDate > targetEndDate) {
        continue;
      }
      const seq = seqMap.get(pinned.scheduledDate) ?? 1;
      seqMap.set(pinned.scheduledDate, seq + 1);
      blocks.push({
        studentId: st.studentId,
        scheduledDate: pinned.scheduledDate,
        seq,
        skillKey: pinned.skillKey,
        blockType: pinned.blockType,
        plannedMinutes: pinned.plannedMinutes,
        mediationGuardianId: pinned.mediationGuardianId,
        mediationMinutes: pinned.mediationMinutes,
        pinnedByUser: true,
      });

      const prevRem = remMap.get(pinned.scheduledDate) ?? 0;
      remMap.set(pinned.scheduledDate, Math.max(0, prevRem - pinned.plannedMinutes));
      studentHorizonRemaining.set(
        st.studentId,
        Math.max(0, (studentHorizonRemaining.get(st.studentId) ?? 0) - pinned.plannedMinutes),
      );
      if (pinned.blockType === 'REVIEW') {
        revUsedMap.set(
          pinned.scheduledDate,
          (revUsedMap.get(pinned.scheduledDate) ?? 0) + pinned.plannedMinutes,
        );
      }
      if (pinned.mediationGuardianId && pinned.mediationMinutes > 0) {
        const weekKey = slotsWeekKey(pinned.scheduledDate);
        const gMap = guardianWeeklyMediationUsed.get(pinned.mediationGuardianId);
        if (gMap) {
          gMap.set(weekKey, (gMap.get(weekKey) ?? 0) + pinned.mediationMinutes);
        }
      }
    }
  }

  // Constrói e ordena fila global de demandas de todos os filhos juntos
  const allDemand: DemandItem[] = [];
  for (const st of input.students) {
    const usable = studentUsableBudget.get(st.studentId) ?? 0;
    const deferred = deferredByStudent.get(st.studentId) ?? new Set<string>();
    allDemand.push(...buildStudentDemand(st, usable, targetEndDate, deferred));
  }

  allDemand.sort((a, b) => {
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.priorityRank === 2 && a.dueDate !== b.dueDate) {
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate < b.dueDate ? -1 : 1;
    }
    if (a.sortScore !== b.sortScore) return b.sortScore - a.sortScore;
    if (a.studentId !== b.studentId) return a.studentId < b.studentId ? -1 : 1;
    const ak = a.skillKey ?? '';
    const bk = b.skillKey ?? '';
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });

  const unallocatedMandatory: AllocationAttempt['unallocatedMandatory'] = [];
  const deferrableAllocated: DemandItem[] = [];

  for (const item of allDemand) {
    const slots = studentSlots.get(item.studentId) ?? [];
    const remMap = studentDayRemaining.get(item.studentId)!;
    const revCapMap = studentDayReviewCap.get(item.studentId)!;
    const revUsedMap = studentDayReviewUsed.get(item.studentId)!;
    const seqMap = studentDaySeq.get(item.studentId)!;
    const blocks = studentBlocks.get(item.studentId)!;

    let remaining = item.requiredMinutes;
    let blockedByMediation = false;
    const minDate = item.blockType === 'REVIEW' && item.dueDate ? item.dueDate : input.horizonStart;

    for (const slot of slots) {
      if (remaining <= 0) break;
      if (slot.date < minDate && item.blockType === 'REVIEW') {
        // Permite até 1 dia antes do dueDate (conforme regra do domínio)
        const dueMinus1 = addDaysToDate(minDate, -1);
        if (slot.date < dueMinus1) continue;
      }

      const horizonRem = studentHorizonRemaining.get(item.studentId) ?? 0;
      if (horizonRem <= 0) break;

      const dayRem = remMap.get(slot.date) ?? 0;
      if (dayRem <= 0) continue;

      let maxAllowedForBlock = Math.min(remaining, dayRem, horizonRem, 30);
      if (item.blockType === 'REVIEW') {
        const revRem = (revCapMap.get(slot.date) ?? 0) - (revUsedMap.get(slot.date) ?? 0);
        if (revRem <= 0) continue;
        maxAllowedForBlock = Math.min(maxAllowedForBlock, revRem);
      }
      if (maxAllowedForBlock <= 0) continue;

      let chunkMinutes = maxAllowedForBlock;
      let mediationMinutes = Math.round(chunkMinutes * item.mediationRatio);
      if (item.mediationRatio > 0 && mediationMinutes === 0 && chunkMinutes >= 1) {
        mediationMinutes = 1;
      }
      mediationMinutes = Math.min(chunkMinutes, mediationMinutes);

      let chosenGuardianId: string | null = null;
      if (mediationMinutes > 0) {
        // Escolhe responsável com maior folga semanal na semana deste slot
        let bestRemaining = -1;
        for (const g of input.guardians) {
          const cap = guardianWeeklyCap.get(g.guardianId) ?? 0;
          const used = guardianWeeklyMediationUsed.get(g.guardianId)?.get(slot.weekKey) ?? 0;
          const left = cap - used;
          if (left > bestRemaining) {
            bestRemaining = left;
            chosenGuardianId = g.guardianId;
          }
        }

        if (chosenGuardianId === null || bestRemaining <= 0) {
          blockedByMediation = true;
          continue;
        }
        if (bestRemaining < mediationMinutes) {
          // Reduz o bloco proporcionalmente para caber na capacidade restante da semana
          const scaledChunk = Math.max(1, Math.floor(bestRemaining / Math.max(0.01, item.mediationRatio)));
          chunkMinutes = Math.min(chunkMinutes, scaledChunk);
          mediationMinutes = Math.min(chunkMinutes, bestRemaining);
          if (mediationMinutes <= 0) {
            blockedByMediation = true;
            continue;
          }
        }
      }

      // Aloca bloco
      const seq = seqMap.get(slot.date) ?? 1;
      seqMap.set(slot.date, seq + 1);
      blocks.push({
        studentId: item.studentId,
        scheduledDate: slot.date,
        seq,
        skillKey: item.skillKey,
        blockType: item.blockType,
        plannedMinutes: chunkMinutes,
        mediationGuardianId: mediationMinutes > 0 ? chosenGuardianId : null,
        mediationMinutes,
        pinnedByUser: false,
      });

      remaining -= chunkMinutes;
      remMap.set(slot.date, dayRem - chunkMinutes);
      studentHorizonRemaining.set(item.studentId, horizonRem - chunkMinutes);
      if (item.blockType === 'REVIEW') {
        revUsedMap.set(slot.date, (revUsedMap.get(slot.date) ?? 0) + chunkMinutes);
      }
      if (mediationMinutes > 0 && chosenGuardianId) {
        const gMap = guardianWeeklyMediationUsed.get(chosenGuardianId)!;
        gMap.set(slot.weekKey, (gMap.get(slot.weekKey) ?? 0) + mediationMinutes);
      }
    }

    if (remaining > 0 && item.mandatory) {
      unallocatedMandatory.push({
        item,
        remainingMinutes: remaining,
        blockedByMediation,
      });
    } else if (remaining < item.requiredMinutes && item.deferrable && item.skillKey) {
      deferrableAllocated.push(item);
    }
  }

  const studentPlans = new Map<string, StudentPlanOutput>();
  for (const st of input.students) {
    const blocks = (studentBlocks.get(st.studentId) ?? []).sort((a, b) => {
      if (a.scheduledDate !== b.scheduledDate) {
        return a.scheduledDate < b.scheduledDate ? -1 : 1;
      }
      return a.seq - b.seq;
    });
    const totalPlannedMinutes = blocks.reduce((acc, b) => acc + b.plannedMinutes, 0);
    const totalReviewMinutes = blocks
      .filter((b) => b.blockType === 'REVIEW')
      .reduce((acc, b) => acc + b.plannedMinutes, 0);
    const deferredMandatorySkills = unallocatedMandatory
      .filter((u) => u.item.studentId === st.studentId && u.item.skillKey !== null)
      .map((u) => u.item.skillKey as string);

    studentPlans.set(st.studentId, {
      studentId: st.studentId,
      blocks,
      totalPlannedMinutes,
      totalUsableMinutes: studentUsableBudget.get(st.studentId) ?? 0,
      totalReviewMinutes,
      deferredMandatorySkills: [...new Set(deferredMandatorySkills)],
    });
  }

  return {
    studentSlots,
    studentPlans,
    guardianWeeklyMediationUsed,
    unallocatedMandatory,
    deferrableAllocated,
  };
}

function slotsWeekKey(dateStr: string): string {
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  const dow = new Date(ms).getUTCDay();
  const offset = dow === 0 ? 6 : dow - 1;
  return new Date(ms - offset * 86_400_000).toISOString().slice(0, 10);
}

function buildViabilityOptions(
  input: FamilyPlanInput,
  initialAttempt: AllocationAttempt,
  baseDeferred: ReadonlyMap<string, ReadonlySet<string>>,
): [ViabilityOption, ViabilityOption, ViabilityOption] {
  const zeroNum = new Map<string, number>();

  // Opção 1: EXTEND_DEADLINE (testa +1..+52 semanas)
  let extraWeeks = 52;
  let newTargetEndDate = addDaysToDate(input.targetEndDate, 52 * 7);
  for (let w = 1; w <= 52; w++) {
    const candidateEnd = addDaysToDate(input.targetEndDate, w * 7);
    const probe = runAllocation(input, candidateEnd, baseDeferred, zeroNum, zeroNum);
    if (probe.unallocatedMandatory.length === 0) {
      extraWeeks = w;
      newTargetEndDate = candidateEnd;
      break;
    }
  }
  const optExtend: ViabilityOption = {
    kind: 'EXTEND_DEADLINE',
    extraWeeks,
    newTargetEndDate,
    summary: `Estender o prazo em ${extraWeeks} semana(s), até ${newTargetEndDate}, preservando todas as habilidades obrigatórias.`,
  };

  // Opção 2: DEFER_SKILLS (adiar habilidades adiáveis de menor prioridade até o restante caber)
  const deferredSetByStudent = new Map<string, Set<string>>();
  for (const [sid, set] of baseDeferred.entries()) {
    deferredSetByStudent.set(sid, new Set(set));
  }
  const savedMinutesByStudent = new Map<string, number>();

  // Primeiro adia as obrigatórias que não couberam e são adiáveis, depois outras adiáveis se necessário
  const sortDeferrableFirst = (a: DemandItem, b: DemandItem) => {
    if (a.deferrable !== b.deferrable) return a.deferrable ? -1 : 1;
    if (a.priorityRank !== b.priorityRank) return b.priorityRank - a.priorityRank;
    return a.sortScore - b.sortScore;
  };
  const candidateDeferrals: DemandItem[] = [
    ...initialAttempt.unallocatedMandatory
      .map((u) => u.item)
      .filter((it) => it.skillKey !== null)
      .sort(sortDeferrableFirst),
    ...initialAttempt.deferrableAllocated
      .filter((it) => it.skillKey !== null)
      .sort(sortDeferrableFirst),
  ];

  for (const cand of candidateDeferrals) {
    if (!cand.skillKey) continue;
    const stSet = deferredSetByStudent.get(cand.studentId) ?? new Set<string>();
    if (stSet.has(cand.skillKey)) continue;
    stSet.add(cand.skillKey);
    deferredSetByStudent.set(cand.studentId, stSet);
    savedMinutesByStudent.set(
      cand.studentId,
      (savedMinutesByStudent.get(cand.studentId) ?? 0) + cand.requiredMinutes,
    );

    const probe = runAllocation(input, input.targetEndDate, deferredSetByStudent, zeroNum, zeroNum);
    if (probe.unallocatedMandatory.length === 0) break;
  }

  const deferredByStudent = [...deferredSetByStudent.entries()].map(([studentId, set]) => ({
    studentId,
    skillKeys: [...set],
    savedMinutes: savedMinutesByStudent.get(studentId) ?? 0,
  }));
  const totalSavedMinutes = deferredByStudent.reduce((acc, d) => acc + d.savedMinutes, 0);
  const optDefer: ViabilityOption = {
    kind: 'DEFER_SKILLS',
    deferredByStudent,
    totalSavedMinutes,
    summary: `Adiar ${deferredByStudent.reduce((a, b) => a + b.skillKeys.length, 0)} habilidade(s) não bloqueantes (${totalSavedMinutes} min) para manter a data-alvo ${input.targetEndDate}.`,
  };

  // Opção 3: INCREASE_CAPACITY
  const extraDailyMap = new Map<string, number>();
  const extraGuardianMap = new Map<string, number>();
  const weekSet = new Set<string>();
  for (const slots of initialAttempt.studentSlots.values()) {
    for (const s of slots) weekSet.add(s.weekKey);
  }
  const numWeeks = Math.max(1, weekSet.size);

  let totalMediationShortfall = 0;
  for (const u of initialAttempt.unallocatedMandatory) {
    const slots = initialAttempt.studentSlots.get(u.item.studentId) ?? [];
    const numDays = Math.max(1, slots.length);
    const neededDaily = Math.ceil(u.remainingMinutes / numDays / 0.85);
    extraDailyMap.set(
      u.item.studentId,
      (extraDailyMap.get(u.item.studentId) ?? 0) + neededDaily,
    );
    if (u.blockedByMediation) {
      totalMediationShortfall += Math.ceil(u.remainingMinutes * u.item.mediationRatio);
    }
  }

  if (totalMediationShortfall > 0 && input.guardians.length > 0) {
    const perGuardian = Math.ceil(totalMediationShortfall / numWeeks / input.guardians.length);
    for (const g of input.guardians) {
      extraGuardianMap.set(g.guardianId, perGuardian);
    }
  }

  const extraDailyMinutesByStudent = [...extraDailyMap.entries()].map(
    ([studentId, extraDailyMinutes]) => {
      const st = input.students.find((s) => s.studentId === studentId)!;
      const activeDays = Object.values(st.dailyMinutesByWeekday).filter((m) => m > 0);
      const avgDaily =
        activeDays.length > 0
          ? activeDays.reduce((a, b) => a + b, 0) / activeDays.length
          : 0;
      return {
        studentId,
        extraDailyMinutes,
        exceeds15PctCap: extraDailyMinutes > Math.floor(avgDaily * 0.15),
      };
    },
  );

  const extraWeeklyMediationByGuardian = [...extraGuardianMap.entries()].map(
    ([guardianId, extraWeeklyMinutes]) => {
      const g: GuardianCapacitySpec = input.guardians.find((x) => x.guardianId === guardianId)!;
      return {
        guardianId,
        extraWeeklyMinutes,
        exceeds15PctCap: extraWeeklyMinutes > Math.floor(g.weeklyMediationMinutes * 0.15),
      };
    },
  );

  const optIncrease: ViabilityOption = {
    kind: 'INCREASE_CAPACITY',
    extraDailyMinutesByStudent,
    extraWeeklyMediationByGuardian,
    summary: `Aumentar carga diária e/ou capacidade semanal de mediação para manter todo o escopo até ${input.targetEndDate}.`,
  };

  return [optExtend, optDefer, optIncrease];
}

/**
 * Pure multi-child family planner (no Date.now()).
 * Guarantees G2 = 0 (never exceeds declared student daily cap or shared guardian weekly cap)
 * and strict 25% daily review ceiling. Returns 3 quantified options when infeasible.
 */
export function planFamily(input: FamilyPlanInput): FamilyPlanResult {
  const baseDeferred = new Map<string, ReadonlySet<string>>();
  if (input.deferredSkillKeysByStudent) {
    for (const [sid, keys] of input.deferredSkillKeysByStudent.entries()) {
      baseDeferred.set(sid, new Set(keys));
    }
  }
  const zeroNum = new Map<string, number>();

  const attempt = runAllocation(input, input.targetEndDate, baseDeferred, zeroNum, zeroNum);

  const watermark = computeIdempotencyKey(
    input.familyId,
    input.horizonStart,
    input.targetEndDate,
    JSON.stringify(input.guardians),
    JSON.stringify(
      input.students.map((s) => ({
        id: s.studentId,
        mode: s.mode,
        states: [...s.masteryStates.entries()].map(([k, v]) => [k, v.state, v.dueAt]),
      })),
    ),
    JSON.stringify(input.calendarEvents),
  );

  if (attempt.unallocatedMandatory.length > 0) {
    return {
      status: 'NEEDS_USER_RESOLUTION',
      options: buildViabilityOptions(input, attempt, baseDeferred),
      studentPlans: attempt.studentPlans,
      guardianWeeklyMediationUsed: attempt.guardianWeeklyMediationUsed,
      inputWatermark: watermark,
    };
  }

  return {
    status: 'OK',
    options: null,
    studentPlans: attempt.studentPlans,
    guardianWeeklyMediationUsed: attempt.guardianWeeklyMediationUsed,
    inputWatermark: watermark,
  };
}
