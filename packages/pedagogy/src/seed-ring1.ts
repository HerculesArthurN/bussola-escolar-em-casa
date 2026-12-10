import { runInTransaction, type SqlExecutor } from '../../projector/src/index.ts';

interface PilotSkillSeed {
  skillKey: string;
  subject: 'PORTUGUES' | 'MATEMATICA';
  axis: string;
  bnccCodes: string[];
  targetGrade: number;
  cognitiveLevel: 'REMEMBER' | 'UNDERSTAND' | 'APPLY' | 'ANALYZE' | 'CREATE';
  isMilestone: boolean;
  centralityScore: number;
  expectedSec: number;
}

const PILOT_SKILLS: readonly PilotSkillSeed[] = [
  // 1º ano
  { skillKey: 'PORT.EF01.ALF.FONEMAS', subject: 'PORTUGUES', axis: 'Alfabetização e Fluência', bnccCodes: ['EF01LP07'], targetGrade: 1, cognitiveLevel: 'UNDERSTAND', isMilestone: true, centralityScore: 5, expectedSec: 900 },
  { skillKey: 'PORT.EF01.ALF.DECOD', subject: 'PORTUGUES', axis: 'Alfabetização e Fluência', bnccCodes: ['EF01LP08'], targetGrade: 1, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 1200 },
  { skillKey: 'MAT.EF01.NUM.CONTAGEM', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF01MA02'], targetGrade: 1, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 900 },
  { skillKey: 'MAT.EF01.NUM.ADICAO', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF01MA08'], targetGrade: 1, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 4, expectedSec: 1200 },

  // 2º ano
  { skillKey: 'PORT.EF02.LEIT.FLUENCIA', subject: 'PORTUGUES', axis: 'Alfabetização e Fluência', bnccCodes: ['EF02LP01'], targetGrade: 2, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 1200 },
  { skillKey: 'PORT.EF02.PROD.FRASES', subject: 'PORTUGUES', axis: 'Produção Textual', bnccCodes: ['EF02LP14'], targetGrade: 2, cognitiveLevel: 'CREATE', isMilestone: true, centralityScore: 3, expectedSec: 1200 },
  { skillKey: 'MAT.EF02.NUM.VALOR_POS', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF02MA04'], targetGrade: 2, cognitiveLevel: 'UNDERSTAND', isMilestone: true, centralityScore: 5, expectedSec: 1200 },
  { skillKey: 'MAT.EF02.NUM.SUBTRACAO', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF02MA06'], targetGrade: 2, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 4, expectedSec: 1200 },

  // 3º ano
  { skillKey: 'PORT.EF03.LEIT.INFERENCIA', subject: 'PORTUGUES', axis: 'Leitura e Interpretação', bnccCodes: ['EF35LP04'], targetGrade: 3, cognitiveLevel: 'ANALYZE', isMilestone: true, centralityScore: 5, expectedSec: 1500 },
  { skillKey: 'MAT.EF03.NUM.MULT', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF03MA07'], targetGrade: 3, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 1500 },
  { skillKey: 'MAT.EF03.PROB.ENUNCIADOS', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF03MA06'], targetGrade: 3, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 4, expectedSec: 1500 },

  // 4º ano
  { skillKey: 'PORT.EF04.PROD.NARRATIVA', subject: 'PORTUGUES', axis: 'Produção Textual', bnccCodes: ['EF35LP25'], targetGrade: 4, cognitiveLevel: 'CREATE', isMilestone: true, centralityScore: 3, expectedSec: 1800 },
  { skillKey: 'MAT.EF04.NUM.DIVISAO', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF04MA07'], targetGrade: 4, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 1800 },
  { skillKey: 'MAT.EF04.MED.GRANDEZAS', subject: 'MATEMATICA', axis: 'Grandezas e Medidas', bnccCodes: ['EF04MA20'], targetGrade: 4, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 3, expectedSec: 1500 },

  // 5º ano
  { skillKey: 'PORT.EF05.LEIT.IDEIA_CENTRAL', subject: 'PORTUGUES', axis: 'Leitura e Interpretação', bnccCodes: ['EF35LP03'], targetGrade: 5, cognitiveLevel: 'ANALYZE', isMilestone: true, centralityScore: 5, expectedSec: 1800 },
  { skillKey: 'MAT.EF05.NUM.FRACOES', subject: 'MATEMATICA', axis: 'Números', bnccCodes: ['EF05MA03'], targetGrade: 5, cognitiveLevel: 'APPLY', isMilestone: true, centralityScore: 5, expectedSec: 1800 },
  { skillKey: 'MAT.EF05.EST.GRAFICOS', subject: 'MATEMATICA', axis: 'Probabilidade e Estatística', bnccCodes: ['EF05MA24'], targetGrade: 5, cognitiveLevel: 'ANALYZE', isMilestone: true, centralityScore: 4, expectedSec: 1500 },
];

const PILOT_EDGES: readonly [string, string, 'HARD' | 'SOFT'][] = [
  ['PORT.EF01.ALF.FONEMAS', 'PORT.EF01.ALF.DECOD', 'HARD'],
  ['PORT.EF01.ALF.DECOD', 'PORT.EF02.LEIT.FLUENCIA', 'HARD'],
  ['PORT.EF02.LEIT.FLUENCIA', 'PORT.EF03.LEIT.INFERENCIA', 'HARD'],
  ['PORT.EF03.LEIT.INFERENCIA', 'PORT.EF05.LEIT.IDEIA_CENTRAL', 'HARD'],
  ['PORT.EF02.PROD.FRASES', 'PORT.EF04.PROD.NARRATIVA', 'HARD'],
  ['MAT.EF01.NUM.CONTAGEM', 'MAT.EF01.NUM.ADICAO', 'HARD'],
  ['MAT.EF01.NUM.ADICAO', 'MAT.EF02.NUM.VALOR_POS', 'HARD'],
  ['MAT.EF02.NUM.VALOR_POS', 'MAT.EF02.NUM.SUBTRACAO', 'HARD'],
  ['MAT.EF02.NUM.VALOR_POS', 'MAT.EF03.NUM.MULT', 'HARD'],
  ['MAT.EF03.NUM.MULT', 'MAT.EF04.NUM.DIVISAO', 'HARD'],
  ['MAT.EF04.NUM.DIVISAO', 'MAT.EF05.NUM.FRACOES', 'HARD'],
  // Aresta cruzada Português -> Matemática (interpretação de enunciado -> problemas)
  ['PORT.EF03.LEIT.INFERENCIA', 'MAT.EF03.PROB.ENUNCIADOS', 'HARD'],
  ['MAT.EF03.NUM.MULT', 'MAT.EF03.PROB.ENUNCIADOS', 'HARD'],
  ['PORT.EF05.LEIT.IDEIA_CENTRAL', 'MAT.EF05.EST.GRAFICOS', 'SOFT'],
];

const PILOT_FLUENCY_TEXTS = [
  { textKey: 'FLU.EF01.GATO', targetGrade: 1, title: 'O gato e a bola', body: 'O gato viu a bola na sala. Ele pulou e rolou a bola até o sofá.', wordCount: 16, expectedWcpmMin: 25, expectedWcpmTarget: 45 },
  { textKey: 'FLU.EF02.HORTA', targetGrade: 2, title: 'A horta da vovó', body: 'Todo sábado cedinho, Pedro rega a horta da vovó com cuidado para ver os tomates crescerem vermelhos.', wordCount: 18, expectedWcpmMin: 50, expectedWcpmTarget: 75 },
  { textKey: 'FLU.EF03.RIO', targetGrade: 3, title: 'A viagem do rio', body: 'A água nasce pequena no alto da serra, desce pelas pedras e encontra outros riachos até chegar ao mar.', wordCount: 19, expectedWcpmMin: 70, expectedWcpmTarget: 95 },
  { textKey: 'FLU.EF04.ESTRELAS', targetGrade: 4, title: 'Mapa das estrelas', body: 'Antes das bússolas modernas, navegadores observavam o céu noturno para localizar constelações e manter o rumo seguro.', wordCount: 17, expectedWcpmMin: 85, expectedWcpmTarget: 115 },
  { textKey: 'FLU.EF05.ABELHAS', targetGrade: 5, title: 'O trabalho das abelhas', body: 'Ao visitar flores em busca de néctar, as abelhas transportam pólen e ajudam a multiplicar frutas e sementes.', wordCount: 18, expectedWcpmMin: 100, expectedWcpmTarget: 130 },
] as const;

export interface SeedPilotResult {
  curriculumVersionId: string;
  semver: string;
  skillsInserted: number;
  edgesInserted: number;
  mediationCardsInserted: number;
  fluencyTextsInserted: number;
}

/**
 * Seeds a published pilot Ring 1 curriculum (Portuguese & Math, 1st–5th grade)
 * with cross-subject HARD prerequisites, mediation cards, and calibrated fluency texts.
 */
export async function seedPilotRing1Curriculum(
  db: SqlExecutor,
  semver = '1.0.0',
): Promise<SeedPilotResult> {
  return runInTransaction(db, async (tx) => {
    const cvIns = await tx.query<{ id: string }>(
      `INSERT INTO curriculum_versions (semver, status)
       VALUES ($1, 'DRAFT')
       RETURNING id`,
      [semver],
    );
    const cvId = cvIns.rows[0]!.id;

    const skillIdByKey = new Map<string, string>();
    for (const sk of PILOT_SKILLS) {
      const skIns = await tx.query<{ id: string }>(
        `INSERT INTO skills (
           curriculum_version_id, skill_key, subject, default_ring, axis,
           bncc_codes, target_grade, cognitive_level, is_milestone,
           centrality_score, base_duration_sec_by_age
         ) VALUES ($1, $2, $3, 'RING_1', $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING id`,
        [
          cvId,
          sk.skillKey,
          sk.subject,
          sk.axis,
          sk.bnccCodes,
          sk.targetGrade,
          sk.cognitiveLevel,
          sk.isMilestone,
          sk.centralityScore,
          JSON.stringify({ default: sk.expectedSec }),
        ],
      );
      skillIdByKey.set(sk.skillKey, skIns.rows[0]!.id);
    }

    for (const [srcKey, dstKey, edgeType] of PILOT_EDGES) {
      await tx.query(
        `INSERT INTO skill_prerequisites (curriculum_version_id, source_skill_id, target_skill_id, edge_type)
         VALUES ($1, $2, $3, $4)`,
        [cvId, skillIdByKey.get(srcKey)!, skillIdByKey.get(dstKey)!, edgeType],
      );
    }

    // Publica a versão (dispara validação DAG curriculum_has_cycle() no PostgreSQL!)
    await tx.query(
      `UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE id = $1`,
      [cvId],
    );

    // Cartões de Mediação Parental publicados para habilidades-chave
    const cards = [
      {
        unitKey: 'U_PORT_EF03_LEIT',
        skillKey: 'PORT.EF03.LEIT.INFERENCIA',
        whatToMaster: 'Entender informações implícitas no texto sem depender apenas de frases literais.',
        threeMinuteSummary: 'Inferir é juntar pistas do texto com o que já sabemos para concluir algo que o autor não disse diretamente.',
        oralCheckQuestions: [
          { question: 'Por que o personagem pegou o guarda-chuva mesmo sem o texto falar a palavra chuva?', expectedAnswer: 'Porque o texto mencionou nuvens escuras e trovões.' },
        ],
        classicErrorsAndRoteSigns: ['Chutar a resposta sem voltar ao texto', 'Procurar apenas palavras idênticas às da pergunta'],
        howToHelpWithoutGivingAnswer: 'Peça para a criança sublinhar a pista no parágrafo antes de responder.',
        whenToSeekHelp: 'Se após 2 semanas a criança ainda lê palavra por palavra sem entender frases curtas, verifique a fluência leitora (PCPM).',
      },
      {
        unitKey: 'U_MAT_EF05_FRAC',
        skillKey: 'MAT.EF05.NUM.FRACOES',
        whatToMaster: 'Compreender frações como parte de um todo e comparar frações equivalentes.',
        threeMinuteSummary: 'O denominador mostra em quantas partes iguais o todo foi dividido; o numerador mostra quantas partes foram tomadas.',
        oralCheckQuestions: [
          { question: 'O que é maior: 1/3 ou 1/4 da mesma pizza? Por quê?', expectedAnswer: '1/3, porque dividir a mesma pizza em menos pedaços gera fatias maiores.' },
        ],
        classicErrorsAndRoteSigns: ['Achar que 1/4 é maior que 1/3 só porque 4 > 3', 'Somar denominadores ao somar frações'],
        howToHelpWithoutGivingAnswer: 'Use tiras de papel dobradas em partes iguais para comparar visualmente antes da conta.',
        whenToSeekHelp: 'Se a criança não domina divisão exata básica (MAT.EF04.NUM.DIVISAO), retorne ao pré-requisito antes de avançar.',
      },
    ];

    for (const c of cards) {
      await tx.query(
        `INSERT INTO mediation_cards (
           curriculum_version_id, unit_key, skill_key, what_to_master,
           three_minute_summary, oral_check_questions, classic_errors_and_rote_signs,
           how_to_help_without_giving_answer, when_to_seek_help, review_status
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, 'PUBLISHED')`,
        [
          cvId,
          c.unitKey,
          c.skillKey,
          c.whatToMaster,
          c.threeMinuteSummary,
          JSON.stringify(c.oralCheckQuestions),
          JSON.stringify(c.classicErrorsAndRoteSigns),
          c.howToHelpWithoutGivingAnswer,
          c.whenToSeekHelp,
        ],
      );
    }

    for (const ft of PILOT_FLUENCY_TEXTS) {
      await tx.query(
        `INSERT INTO fluency_texts (
           text_key, target_grade, title, body, word_count,
           expected_wcpm_min, expected_wcpm_target
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (text_key) DO NOTHING`,
        [
          ft.textKey,
          ft.targetGrade,
          ft.title,
          ft.body,
          ft.wordCount,
          ft.expectedWcpmMin,
          ft.expectedWcpmTarget,
        ],
      );
    }

    return {
      curriculumVersionId: cvId,
      semver,
      skillsInserted: PILOT_SKILLS.length,
      edgesInserted: PILOT_EDGES.length,
      mediationCardsInserted: cards.length,
      fluencyTextsInserted: PILOT_FLUENCY_TEXTS.length,
    };
  });
}
