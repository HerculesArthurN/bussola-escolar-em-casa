import type { MasteryState } from '../../domain-engine/src/index.ts';

export interface ReportSkillSummary {
  skillKey: string;
  subject: string;
  targetGrade: number;
  state: MasteryState;
  consolidatedAt: string | null;
}

export interface StudentReportSnapshotRecord {
  id: string;
  studentId: string;
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  rulesVersion: string;
  curriculumVersionId: string;
  contentHashHex: string;
  blobRef: string;
}

export interface GeneratedReportResult {
  snapshot: StudentReportSnapshotRecord;
  html: string;
  summary: {
    idb: number;
    consolidatedPct: number;
    checkpointsPassed: number;
    fluencyChecksCount: number;
    oralChecksCount: number;
    skills: ReportSkillSummary[];
  };
}
