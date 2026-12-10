import type { MasteryState } from '../../domain-engine/src/index.ts';

export interface OralCheckQuestion {
  question: string;
  expectedAnswer: string;
}

export interface MediationCard {
  id: string;
  curriculumVersionId: string;
  unitKey: string;
  skillKey: string | null;
  whatToMaster: string;
  threeMinuteSummary: string;
  oralCheckQuestions: OralCheckQuestion[];
  classicErrorsAndRoteSigns: string[];
  howToHelpWithoutGivingAnswer: string;
  whenToSeekHelp: string;
  autonomousStudentMode: boolean;
  reviewStatus: 'DRAFT' | 'SPECIALIST_OK' | 'PEDAGOGY_OK' | 'PUBLISHED' | 'QUARANTINED';
}

export interface FluencyText {
  textKey: string;
  targetGrade: number;
  title: string;
  body: string;
  wordCount: number;
  expectedWcpmMin: number;
  expectedWcpmTarget: number;
}

export type FluencyBand = 'BELOW_EXPECTED' | 'DEVELOPING' | 'ON_TARGET';

export interface FluencyMetrics {
  wordsCorrect: number;
  wcpm: number;
  accuracyPct: number;
  band: FluencyBand;
  needsReadingAdaptation: boolean;
}

export interface FluencyHistoryEntry {
  eventId: string;
  textKey: string;
  targetGrade: number;
  wordsRead: number;
  errors: number;
  durationSec: number;
  effectiveAt: string;
  metrics: FluencyMetrics;
}

export interface StudentFluencyReport {
  studentId: string;
  latestBand: FluencyBand | null;
  needsReadingAdaptation: boolean;
  entries: FluencyHistoryEntry[];
}

export interface MilestoneMapEntry {
  skillKey: string;
  subject: string;
  axis: string;
  targetGrade: number;
  bnccCodes: string[];
  masteryState: MasteryState;
  consolidatedAt: string | null;
}

export interface StudentMilestoneMap {
  studentId: string;
  curriculumVersionId: string;
  gradeFilter: number | null;
  totalMilestones: number;
  consolidatedCount: number;
  provisionalCount: number;
  atRiskCount: number;
  milestones: MilestoneMapEntry[];
}
