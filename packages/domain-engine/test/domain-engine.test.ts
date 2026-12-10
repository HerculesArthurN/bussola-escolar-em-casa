import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RULES_VERSION,
  applyCurriculumMigrationChain,
  computeRing1Idb,
  projectStudentDomain,
  type AssessmentEventInput,
  type AttemptEventInput,
  type CurriculumMigrationStep,
  type ItemDefinition,
  type PrerequisiteEdge,
  type SkillMasteryState,
  type SkillNode,
} from '../src/index.ts';

const STUDENT_ID = '44444444-4444-4444-8444-444444444444';
const CV1 = '55555555-5555-4555-8555-555555555501';
const CV2 = '55555555-5555-4555-8555-555555555502';
const CV3 = '55555555-5555-4555-8555-555555555503';
const TZ = 'America/Sao_Paulo';

const SKILLS: SkillNode[] = [
  { id: 's1', skillKey: 'MAT.ADD', ring: 'RING_1', targetGrade: 3, isMilestone: true, centralityScore: 4 },
  { id: 's2', skillKey: 'MAT.MUL', ring: 'RING_1', targetGrade: 3, isMilestone: true, centralityScore: 3 },
  { id: 's3', skillKey: 'MAT.DIV', ring: 'RING_1', targetGrade: 3, isMilestone: false, centralityScore: 1 },
  { id: 's4', skillKey: 'CIEN.SOL', ring: 'RING_2', targetGrade: 3, isMilestone: false, centralityScore: 1 },
];

const PREREQS: PrerequisiteEdge[] = [
  { sourceSkillId: 's1', targetSkillId: 's2', edgeType: 'HARD' },
  { sourceSkillId: 's2', targetSkillId: 's3', edgeType: 'SOFT' },
];

function makeItem(
  itemKey: string,
  skillKey: string,
  format: string,
  isContextualized: boolean,
  overrides: Partial<ItemDefinition> = {},
): ItemDefinition {
  return {
    itemKey,
    itemRevision: 1,
    skillKey,
    format,
    isContextualized,
    allowedContexts: ['PRACTICE', 'CHECKPOINT', 'REVIEW', 'RECOVERY', 'DETOUR', 'DETOUR_PROBE', 'DIAGNOSTIC'],
    expectedDurationMsByAge: { '8': 20_000 },
    empiricalMedianMs: null,
    reviewStatus: 'PUBLISHED',
    quarantineReason: null,
    options: [
      { optionKey: 'A', isCorrect: true, misconceptionCode: null },
      { optionKey: 'B', isCorrect: false, misconceptionCode: 'ERR_CONCEPT' },
    ],
    answerSpec: null,
    ...overrides,
  };
}

function buildItemsMap(): Map<string, ItemDefinition> {
  const list: ItemDefinition[] = [
    makeItem('I_ADD_1', 'MAT.ADD', 'MCQ', true),
    makeItem('I_ADD_2', 'MAT.ADD', 'FILL', false),
    makeItem('I_ADD_3', 'MAT.ADD', 'MCQ', false),
    makeItem('I_ADD_4', 'MAT.ADD', 'WORD', true),
    makeItem('I_ADD_5', 'MAT.ADD', 'MCQ', false),
    makeItem('I_ADD_6', 'MAT.ADD', 'FILL', true),
    makeItem('I_ADD_7', 'MAT.ADD', 'MCQ', true),
    makeItem('I_ADD_8', 'MAT.ADD', 'WORD', true),
    makeItem('I_ADD_9', 'MAT.ADD', 'FILL', false),
    makeItem('I_ADD_10', 'MAT.ADD', 'MCQ', true),
    makeItem('I_ADD_11', 'MAT.ADD', 'WORD', false),
    makeItem('I_ADD_Q', 'MAT.ADD', 'MCQ', true, {
      reviewStatus: 'QUARANTINED',
      quarantineReason: 'CONTENT_ERROR',
    }),
    makeItem('I_MUL_1', 'MAT.MUL', 'MCQ', true),
    makeItem('I_MUL_2', 'MAT.MUL', 'FILL', false),
    makeItem('I_MUL_3', 'MAT.MUL', 'MCQ', false),
    makeItem('I_MUL_4', 'MAT.MUL', 'WORD', true),
    makeItem('I_MUL_5', 'MAT.MUL', 'MCQ', false),
  ];
  return new Map(list.map((it) => [`${it.itemKey}:${it.itemRevision}`, it]));
}

let seqCounter = 1;
function mkAttempt(
  assessmentId: string,
  sessionId: string,
  skillKey: string,
  itemKey: string,
  effectiveAt: string,
  correct = true,
  extra: Partial<AttemptEventInput> = {},
): AttemptEventInput {
  const seq = seqCounter++;
  return {
    eventId: `att-${seq}`,
    studentId: STUDENT_ID,
    assessmentId,
    sessionId,
    skillKey,
    curriculumVersionId: CV1,
    itemKey,
    itemRevision: 1,
    chosenOptionKey: correct ? 'A' : 'B',
    rawResponse: null,
    responseTimeMs: 12_000,
    hintUsed: false,
    withHelp: false,
    deviceId: 'dev-1',
    deviceSeq: seq,
    effectiveAt,
    ...extra,
  };
}

function mkClosedAssessment(
  assessmentId: string,
  sessionId: string,
  contextType: AssessmentEventInput['contextType'],
  skillKeys: string[],
  effectiveAt: string,
  detourRunId: string | null = null,
): AssessmentEventInput[] {
  const seq1 = seqCounter++;
  const seq2 = seqCounter++;
  return [
    {
      eventId: `asm-open-${seq1}`,
      studentId: STUDENT_ID,
      assessmentId,
      eventType: 'OPENED',
      contextType,
      unitKey: contextType === 'CHECKPOINT' ? 'U1' : null,
      skillKeys,
      detourRunId,
      sessionId,
      curriculumVersionId: CV1,
      deviceId: 'dev-1',
      deviceSeq: seq1,
      effectiveAt,
    },
    {
      eventId: `asm-close-${seq2}`,
      studentId: STUDENT_ID,
      assessmentId,
      eventType: 'CLOSED',
      contextType,
      unitKey: contextType === 'CHECKPOINT' ? 'U1' : null,
      skillKeys,
      detourRunId,
      sessionId,
      curriculumVersionId: CV1,
      deviceId: 'dev-1',
      deviceSeq: seq2,
      effectiveAt,
    },
  ];
}

describe('domain-engine (regras puras v1.1)', () => {
  it('é 100% determinístico e consolida somente com >=2 revisões em dias locais distintos e >=21 dias', () => {
    const items = buildItemsMap();
    const t0 = '2026-10-01T14:00:00Z';
    const t2d = '2026-10-03T15:00:00Z';
    const tSameDay = '2026-10-03T20:00:00Z'; // mesmo dia local America/Sao_Paulo -> ignorada
    const tEarly = '2026-10-05T15:00:00Z'; // due = t2d + 7d = Oct 10; Oct 5 < Oct 9 -> ignorada
    const t9d = '2026-10-10T15:00:00Z'; // 2ª revisão contada (<21d desde t0 -> ainda PROVISIONAL!)
    const t30d = '2026-10-31T15:00:00Z'; // 3ª revisão contada (>=21d desde t0 -> CONSOLIDATED!)

    const assessmentEvents: AssessmentEventInput[] = [
      ...mkClosedAssessment('cp-1', 'ses-1', 'CHECKPOINT', ['MAT.ADD'], t0),
      ...mkClosedAssessment('rev-1', 'ses-2', 'REVIEW', ['MAT.ADD'], t2d),
      ...mkClosedAssessment('rev-same', 'ses-2b', 'REVIEW', ['MAT.ADD'], tSameDay),
      ...mkClosedAssessment('rev-early', 'ses-2c', 'REVIEW', ['MAT.ADD'], tEarly),
      ...mkClosedAssessment('rev-2', 'ses-3', 'REVIEW', ['MAT.ADD'], t9d),
      ...mkClosedAssessment('rev-3', 'ses-4', 'REVIEW', ['MAT.ADD'], t30d),
    ];

    const rawAttempts: AttemptEventInput[] = [
      mkAttempt('cp-1', 'ses-1', 'MAT.ADD', 'I_ADD_1', t0),
      mkAttempt('cp-1', 'ses-1', 'MAT.ADD', 'I_ADD_2', t0),
      mkAttempt('cp-1', 'ses-1', 'MAT.ADD', 'I_ADD_3', t0),
      mkAttempt('cp-1', 'ses-1', 'MAT.ADD', 'I_ADD_4', t0),
      mkAttempt('cp-1', 'ses-1', 'MAT.ADD', 'I_ADD_5', t0),
      ...[
        ['rev-1', 'ses-2', t2d],
        ['rev-same', 'ses-2b', tSameDay],
        ['rev-early', 'ses-2c', tEarly],
        ['rev-2', 'ses-3', t9d],
        ['rev-3', 'ses-4', t30d],
      ].flatMap(([aid, sid, t]) => [
        mkAttempt(aid!, sid!, 'MAT.ADD', 'I_ADD_6', t!),
        mkAttempt(aid!, sid!, 'MAT.ADD', 'I_ADD_7', t!),
        mkAttempt(aid!, sid!, 'MAT.ADD', 'I_ADD_8', t!),
      ]),
    ];

    const out1 = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      assessmentEvents,
      rawAttempts,
    });
    const out2 = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      assessmentEvents,
      rawAttempts,
    });

    assert.equal(
      JSON.stringify([...out1.masteryStates.entries()]),
      JSON.stringify([...out2.masteryStates.entries()]),
    );
    const addState = out1.masteryStates.get('MAT.ADD')!;
    assert.equal(addState.state, 'CONSOLIDATED');
    assert.equal(addState.srsPassedCount, 3);
    assert.equal(addState.consolidatedAt, t30d);
    assert.equal(addState.rulesVersion, RULES_VERSION);

    // Gating: MAT.MUL desbloqueado pois MAT.ADD consolidou
    assert.equal(out1.gatingStates.get('MAT.MUL')?.isUnlocked, true);
  });

  it('detecta chute cruzando habilidades na mesma sessão e marca checkpoint insuficiente', () => {
    const items = buildItemsMap();
    const t0 = '2026-10-01T14:00:00Z';

    // 3 respostas rápidas consecutivas (< 5000ms) cruzando MAT.ADD -> MAT.MUL
    const rawAttempts: AttemptEventInput[] = [
      mkAttempt('cp-x', 'ses-mix', 'MAT.ADD', 'I_ADD_1', t0, true, { responseTimeMs: 1200 }),
      mkAttempt('cp-x', 'ses-mix', 'MAT.MUL', 'I_MUL_1', t0, true, { responseTimeMs: 1500 }),
      mkAttempt('cp-x', 'ses-mix', 'MAT.ADD', 'I_ADD_2', t0, true, { responseTimeMs: 1800 }),
      mkAttempt('cp-x', 'ses-mix', 'MAT.ADD', 'I_ADD_3', t0, true),
      mkAttempt('cp-x', 'ses-mix', 'MAT.ADD', 'I_ADD_4', t0, true),
      mkAttempt('cp-x', 'ses-mix', 'MAT.ADD', 'I_ADD_5', t0, true),
    ];

    const out = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      assessmentEvents: mkClosedAssessment('cp-x', 'ses-mix', 'CHECKPOINT', ['MAT.ADD'], t0),
      rawAttempts,
    });

    const cpRes = out.assessmentResults.find((r) => r.skillKey === 'MAT.ADD')!;
    assert.equal(cpRes.validItems, 3);
    assert.equal(cpRes.outcome, 'INSUFFICIENT_EVIDENCE');
    assert.equal(out.masteryStates.get('MAT.ADD')?.state ?? 'NOT_STARTED', 'NOT_STARTED');
  });

  it('trata fuso America/Sao_Paulo na virada UTC e reprovação de dispensa diagnóstica (Guardrail G4)', () => {
    const items = buildItemsMap();
    const tWaive = '2026-10-01T12:00:00Z';
    const tFail = '2026-10-03T12:00:00Z';

    const out = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      diagnosticWaivers: [
        { eventId: 'waive-1', studentId: STUDENT_ID, skillKey: 'MAT.ADD', effectiveAt: tWaive },
      ],
      assessmentEvents: mkClosedAssessment('rev-fail', 'ses-r1', 'REVIEW', ['MAT.ADD'], tFail),
      rawAttempts: [
        mkAttempt('rev-fail', 'ses-r1', 'MAT.ADD', 'I_ADD_6', tFail, false),
        mkAttempt('rev-fail', 'ses-r1', 'MAT.ADD', 'I_ADD_7', tFail, false),
        mkAttempt('rev-fail', 'ses-r1', 'MAT.ADD', 'I_ADD_8', tFail, true),
      ],
    });

    assert.equal(out.masteryStates.get('MAT.ADD')?.state, 'IN_PROGRESS');
    assert.equal(out.effects.some((e) => e.kind === 'GUARDRAIL_G4_WAIVER_FAILED'), true);
  });

  it('rebaixa CONSOLIDATED após 2 HOLDs seguidos e exige nova jornada após recuperação de AT_RISK', () => {
    const items = buildItemsMap();
    const tInit = '2026-10-01T12:00:00Z';
    const initialStates = new Map<string, SkillMasteryState>([
      [
        'MAT.ADD',
        {
          studentId: STUDENT_ID,
          skillKey: 'MAT.ADD',
          curriculumVersionId: CV1,
          state: 'CONSOLIDATED',
          provisionalOrigin: 'CHECKPOINT',
          enteredProvisionalAt: '2026-09-01T12:00:00Z',
          consolidatedAt: '2026-09-25T12:00:00Z',
          srsStep: 2, // interval 21d -> half = 10d
          srsPassedCount: 3,
          holdStreak: 0,
          lastCountedReviewLocalDate: '2026-09-25',
          dueAt: tInit,
          lastEventId: null,
          lastEffectiveAt: '2026-09-25T12:00:00Z',
          rulesVersion: RULES_VERSION,
        },
      ],
    ]);

    const tHold1 = '2026-10-01T14:00:00Z';
    const tHold2 = '2026-10-11T14:00:00Z';
    const tFail = '2026-10-21T14:00:00Z';
    const tRec = '2026-10-23T14:00:00Z';
    const tRevAfterRec = '2026-10-25T14:00:00Z';

    // 4 itens na revisão com 3 certos = 0.75 (HOLD)
    const holdAttempts = (aid: string, sid: string, t: string) => [
      mkAttempt(aid, sid, 'MAT.ADD', 'I_ADD_1', t, true),
      mkAttempt(aid, sid, 'MAT.ADD', 'I_ADD_2', t, true),
      mkAttempt(aid, sid, 'MAT.ADD', 'I_ADD_3', t, true),
      mkAttempt(aid, sid, 'MAT.ADD', 'I_ADD_4', t, false),
    ];

    const out = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      initialStates,
      assessmentEvents: [
        ...mkClosedAssessment('h1', 's-h1', 'REVIEW', ['MAT.ADD'], tHold1),
        ...mkClosedAssessment('h2', 's-h2', 'REVIEW', ['MAT.ADD'], tHold2),
        ...mkClosedAssessment('f1', 's-f1', 'REVIEW', ['MAT.ADD'], tFail),
        ...mkClosedAssessment('rec1', 's-r1', 'RECOVERY', ['MAT.ADD'], tRec),
        ...mkClosedAssessment('rev1', 's-rv1', 'REVIEW', ['MAT.ADD'], tRevAfterRec),
      ],
      rawAttempts: [
        ...holdAttempts('h1', 's-h1', tHold1),
        ...holdAttempts('h2', 's-h2', tHold2),
        // FAIL (<70%): 1/3
        mkAttempt('f1', 's-f1', 'MAT.ADD', 'I_ADD_5', tFail, true),
        mkAttempt('f1', 's-f1', 'MAT.ADD', 'I_ADD_6', tFail, false),
        mkAttempt('f1', 's-f1', 'MAT.ADD', 'I_ADD_7', tFail, false),
        // RECOVERY PASS (4/4 >= 75%)
        mkAttempt('rec1', 's-r1', 'MAT.ADD', 'I_ADD_1', tRec, true),
        mkAttempt('rec1', 's-r1', 'MAT.ADD', 'I_ADD_2', tRec, true),
        mkAttempt('rec1', 's-r1', 'MAT.ADD', 'I_ADD_3', tRec, true),
        mkAttempt('rec1', 's-r1', 'MAT.ADD', 'I_ADD_4', tRec, true),
        // 1ª revisão pós-recuperação PASS (ainda não pode consolidar!)
        mkAttempt('rev1', 's-rv1', 'MAT.ADD', 'I_ADD_8', tRevAfterRec, true),
        mkAttempt('rev1', 's-rv1', 'MAT.ADD', 'I_ADD_9', tRevAfterRec, true),
        mkAttempt('rev1', 's-rv1', 'MAT.ADD', 'I_ADD_10', tRevAfterRec, true),
      ],
    });

    assert.deepEqual(
      out.transitions.map((tr) => `${tr.fromState}->${tr.toState}`),
      ['CONSOLIDATED->PROVISIONAL', 'PROVISIONAL->AT_RISK', 'AT_RISK->PROVISIONAL'],
    );
    const st = out.masteryStates.get('MAT.ADD')!;
    assert.equal(st.state, 'PROVISIONAL');
    assert.equal(st.srsPassedCount, 1);
    assert.equal(st.enteredProvisionalAt, tRec);
  });

  it('escala no 2º desvio fracassado, aplica override manual sem alterar domínio e migra currículo em cadeia v1->v2->v3', () => {
    const items = buildItemsMap();
    const tProbe = '2026-10-01T12:00:00Z';
    const tDetour2 = '2026-10-03T12:00:00Z';

    const out = projectStudentDomain({
      studentId: STUDENT_ID,
      studentAgeYears: 8,
      gradeLevel: 3,
      timezone: TZ,
      curriculumVersionId: CV1,
      skills: SKILLS,
      prerequisites: PREREQS,
      itemsByRevision: items,
      detourTriggers: [
        {
          detourRunId: 'det-run-2',
          triggerSkillKey: 'MAT.MUL',
          triggerAssessmentId: 'cp-mul-2',
          attemptNumber: 2,
        },
      ],
      overrideEvents: [
        {
          eventId: 'ov-1',
          studentId: STUDENT_ID,
          skillKey: 'MAT.MUL',
          action: 'GRANT',
          deviceId: 'dev-parent',
          deviceSeq: 1,
          effectiveAt: tProbe,
        },
      ],
      assessmentEvents: [
        ...mkClosedAssessment('det-2', 'ses-d2', 'DETOUR', ['MAT.ADD'], tDetour2, 'det-run-2'),
      ],
      rawAttempts: [
        mkAttempt('det-2', 'ses-d2', 'MAT.ADD', 'I_ADD_1', tDetour2, false),
        mkAttempt('det-2', 'ses-d2', 'MAT.ADD', 'I_ADD_2', tDetour2, false),
        mkAttempt('det-2', 'ses-d2', 'MAT.ADD', 'I_ADD_3', tDetour2, false),
        mkAttempt('det-2', 'ses-d2', 'MAT.ADD', 'I_ADD_4', tDetour2, true),
      ],
    });

    assert.equal(out.detourRuns.get('det-run-2')?.status, 'ESCALATED');
    assert.equal(out.effects.some((e) => e.kind === 'RED_ALERT_DETOUR_ESCALATED'), true);
    // Override libera MAT.MUL mas não muda o estado de domínio de MAT.MUL
    assert.equal(out.gatingStates.get('MAT.MUL')?.isUnlocked, true);
    assert.equal(out.gatingStates.get('MAT.MUL')?.viaOverride, true);
    assert.equal(out.masteryStates.get('MAT.MUL')?.state ?? 'NOT_STARTED', 'NOT_STARTED');

    // Migração em cadeia v1 -> v2 -> v3 + IDB
    const v1States = new Map<string, SkillMasteryState>([
      [
        'MAT.ADD',
        {
          studentId: STUDENT_ID,
          skillKey: 'MAT.ADD',
          curriculumVersionId: CV1,
          state: 'CONSOLIDATED',
          provisionalOrigin: 'CHECKPOINT',
          enteredProvisionalAt: '2026-09-01T12:00:00Z',
          consolidatedAt: '2026-09-25T12:00:00Z',
          srsStep: 2,
          srsPassedCount: 3,
          holdStreak: 0,
          lastCountedReviewLocalDate: '2026-09-25',
          dueAt: '2026-10-16T12:00:00Z',
          lastEventId: null,
          lastEffectiveAt: '2026-09-25T12:00:00Z',
          rulesVersion: RULES_VERSION,
        },
      ],
      [
        'MAT.MUL',
        {
          studentId: STUDENT_ID,
          skillKey: 'MAT.MUL',
          curriculumVersionId: CV1,
          state: 'IN_PROGRESS',
          provisionalOrigin: null,
          enteredProvisionalAt: null,
          consolidatedAt: null,
          srsStep: 0,
          srsPassedCount: 0,
          holdStreak: 0,
          lastCountedReviewLocalDate: null,
          dueAt: null,
          lastEventId: null,
          lastEffectiveAt: '2026-09-26T12:00:00Z',
          rulesVersion: RULES_VERSION,
        },
      ],
    ]);

    const migrations: CurriculumMigrationStep[] = [
      {
        fromVersionId: CV1,
        toVersionId: CV2,
        migrationType: 'SPLIT',
        sourceSkillKeys: ['MAT.ADD'],
        targetSkillKeys: ['MAT.ADD.1', 'MAT.ADD.2'],
      },
      {
        fromVersionId: CV2,
        toVersionId: CV3,
        migrationType: 'MERGE',
        sourceSkillKeys: ['MAT.ADD.1', 'MAT.MUL'],
        targetSkillKeys: ['MAT.NUM.CORE'],
      },
    ];

    const migrated = applyCurriculumMigrationChain(
      STUDENT_ID,
      v1States,
      migrations,
      CV1,
      '2026-11-01T12:00:00Z',
    );
    // SPLIT v1->v2 manteve ambas no mínimo em PROVISIONAL; MERGE v2->v3 escolheu menor entre PROVISIONAL e IN_PROGRESS
    assert.equal(migrated.get('MAT.ADD.2')?.state, 'PROVISIONAL');
    assert.equal(migrated.get('MAT.NUM.CORE')?.state, 'IN_PROGRESS');

    const idb = computeRing1Idb(SKILLS, v1States, 3);
    // Pesos RING_1 até 3º ano: s1(3)*1.0 + s2(3)*0.3 + s3(1)*0 = 3.9 / 7 = 0.5571
    assert.equal(idb.totalWeight, 7);
    assert.equal(idb.idb, 0.5571);
    assert.equal(idb.consolidatedPct, 0.4286);
  });
});
