import type { SqlExecutor } from '../../projector/src/index.ts';
import type { PilotSkillSeed } from './seed-ring1.ts';
import type { MaterialAudience, MaterialType } from './types.ts';

export interface CuratedLibraryMaterialSeed {
  skillKey: string | null;
  subject: 'PORTUGUES' | 'MATEMATICA' | 'GERAL';
  targetGrade: number | null;
  audience: MaterialAudience;
  materialType: MaterialType;
  title: string;
  summary: string;
  bodyMarkdown: string;
  externalUrl: string | null;
  estimatedMinutes: number;
  tags: string[];
}

export const CURATED_LIBRARY_MATERIALS: readonly CuratedLibraryMaterialSeed[] = [
  {
    skillKey: null,
    subject: 'MATEMATICA',
    targetGrade: null,
    audience: 'STUDENT',
    materialType: 'EXTERNAL_LINK',
    title: 'Portal da Matemática (OBMEP / IMPA)',
    summary: 'Videoaulas gratuitas, cadernos de exercícios e soluções comentadas de Matemática para o Fundamental e Médio.',
    bodyMarkdown:
      '## Como aproveitar este portal\n- Escolha a série e o tópico que está estudando na trilha do Anel 1.\n- Assista primeiro à explicação curta e resolva **ao menos 3 exercícios** no caderno antes de olhar a solução.\n- Se travar em um conceito básico (como frações ou sinais), volte ao módulo anterior.\n\n**Dica:** anote o erro cometido — explicar o próprio erro é a forma mais rápida de consolidar.',
    externalUrl: 'https://portaldaobmep.impa.br',
    estimatedMinutes: 20,
    tags: ['matematica', 'videoaulas', 'gratuito', 'exercicios'],
  },
  {
    skillKey: null,
    subject: 'PORTUGUES',
    targetGrade: null,
    audience: 'STUDENT',
    materialType: 'EXTERNAL_LINK',
    title: 'Biblioteca Digital Domínio Público (MEC)',
    summary: 'Obras literárias, contos clássicos, fábulas e textos de leitura gratuita em língua portuguesa.',
    bodyMarkdown:
      '## Sugestão de leitura guiada\n- Para **1º–5º ano**: escolha fábulas curtas e contos populares para leitura em voz alta (treinando fluência e compreensão).\n- Para **6º–9º ano**: explore crônicas e contos clássicos brasileiros para ampliar repertório de interpretação e argumentação.\n\n**Atividade rápida:** ao final da leitura, escreva em 2 frases qual foi o conflito principal do texto.',
    externalUrl: 'http://www.dominiopublico.gov.br',
    estimatedMinutes: 25,
    tags: ['leitura', 'literatura', 'gratuito', 'portugues'],
  },
  {
    skillKey: null,
    subject: 'GERAL',
    targetGrade: null,
    audience: 'TEACHER',
    materialType: 'EXTERNAL_LINK',
    title: 'Base Nacional Comum Curricular (BNCC — MEC)',
    summary: 'Documento oficial de referência com códigos e habilidades mapeadas por ano escolar.',
    bodyMarkdown:
      '## Uso pedagógico pelo professor ou tutor\n- Os códigos **BNCC** exibidos no Mapa de Marcos e nas habilidades da Bússola Acadêmica permitem cruzar rapidamente cada trilha com a expectativa nacional.\n- Utilize a BNCC para planejar projetos interdisciplinares (Anel 2) sempre respeitando os pré-requisitos do Anel 1.\n- Lembrete: o registro familiar na plataforma não substitui certificação escolar oficial.',
    externalUrl: 'https://basenacionalcomum.mec.gov.br',
    estimatedMinutes: 15,
    tags: ['bncc', 'planejamento', 'professor', 'referencia'],
  },
  {
    skillKey: 'MAT.EF05.NUM.FRACOES',
    subject: 'MATEMATICA',
    targetGrade: 5,
    audience: 'STUDENT',
    materialType: 'WORKED_EXAMPLES',
    title: 'Exemplos resolvidos: Frações equivalentes e soma',
    summary: 'Passo a passo comentado de comparação, equivalência e adição de frações com mesmo denominador.',
    bodyMarkdown:
      '## Exemplo 1 — Fração equivalente\nQueremos uma fração equivalente a **1/2** com denominador 6.\n- Multiplicamos numerador e denominador por 3.\n- Resultado: **(1 × 3) / (2 × 3) = 3/6**.\n\n## Exemplo 2 — Soma com mesmo denominador\nUma barra tem 8 partes. Maria comeu **2/8** e João comeu **3/8**.\n- Somamos apenas os numeradores: **2 + 3 = 5**.\n- Mantemos o denominador: **5/8**.\n\n## Atenção ao erro clássico\nNunca some os denominadores! **1/4 + 1/4** não é 2/8 — é **2/4** (metade).',
    externalUrl: null,
    estimatedMinutes: 12,
    tags: ['fracoes', 'exemplos', '5ano'],
  },
  {
    skillKey: 'PORT.EF02.LEIT.FLUENCIA',
    subject: 'PORTUGUES',
    targetGrade: 2,
    audience: 'STUDENT',
    materialType: 'READING_TEXT',
    title: 'Coletânea curta de leitura em voz alta (1º–3º ano)',
    summary: 'Pequenos textos ritmados para treino de fluência, entonação e compreensão sem pressão.',
    bodyMarkdown:
      '## Texto 1 — O relógio da cozinha\nTodo dia de manhã, o relógio faz tic-tac em cima da mesa. Ele avisa a hora do café, da leitura e do passeio no quintal.\n\n## Texto 2 — A pipa amarela\nO vento soprou forte na praça. A pipa amarela subiu bem alto, passou perto da árvore e balançou como um passarinho feliz.\n\n## Como treinar\n- Leia uma vez devagar passando o dedo sob as linhas.\n- Leia uma segunda vez respeitando os pontos finais.',
    externalUrl: null,
    estimatedMinutes: 10,
    tags: ['fluencia', 'alfabetizacao', 'leitura'],
  },
  {
    skillKey: null,
    subject: 'GERAL',
    targetGrade: null,
    audience: 'PARENT',
    materialType: 'PARENT_GUIDE',
    title: 'Guia de rotina sem culpa para famílias educadoras',
    summary: 'Como organizar blocos curtos, lidar com imprevistos e evitar sobrecarga na mediação entre irmãos.',
    bodyMarkdown:
      '## 3 princípios práticos\n- **Menos e frequente vence muito e raro:** 20–30 minutos de foco real superam 2 horas com distração.\n- **Folgas são neutras:** doença, viagem ou descanso registrados no calendário não punem a consistência.\n- **Separe papéis:** use a marcação "feito com ajuda" sem culpa — ela protege o diagnóstico real da base.\n\n## Quando ajustar o plano\nSe a mediação semanal passar do limite combinado, use uma das 3 opções explícitas do Planejador: estender prazo, adiar habilidades ou ajustar disponibilidade.',
    externalUrl: null,
    estimatedMinutes: 8,
    tags: ['pais', 'rotina', 'mediacao', 'multi-filhos'],
  },
  {
    skillKey: null,
    subject: 'PORTUGUES',
    targetGrade: 1,
    audience: 'PARENT',
    materialType: 'PARENT_GUIDE',
    title: 'Como mediar alfabetização em casa (1º e 2º ano)',
    summary: 'Roteiro objetivo para apoiar consciência fonêmica, decodificação e leitura oral em sessões de até 15 minutos.',
    bodyMarkdown:
      '## Antes de começar\n- Escolha um lugar tranquilo e sem notificações.\n- Mantenha a sessão em **no máximo 15 minutos**.\n\n## Durante a prática\n- Sempre destaque o **som** da letra antes do nome.\n- Se a criança travar em uma palavra, ajude dividindo em sílabas em vez de ler a palavra inteira por ela.\n- Valorize o esforço e encerre com uma leitura prazerosa de história curta.\n\n## Sinal de alerta\nSe o teste de fluência (PCPM) ficar abaixo do esperado por duas medições seguidas, ative adaptações de leitura (fonte maior, pausas e leitura compartilhada).',
    externalUrl: null,
    estimatedMinutes: 10,
    tags: ['pais', 'alfabetizacao', '1ano', '2ano'],
  },
  {
    skillKey: 'PORT.EF09.PROD.DISSERTACAO_ARG',
    subject: 'PORTUGUES',
    targetGrade: 9,
    audience: 'TEACHER',
    materialType: 'TEACHER_PLAN',
    title: 'Plano de aula: Oficina de dissertação argumentativa (6º–9º)',
    summary: 'Roteiro de 4 etapas para tutores e professores conduzirem planejamento, escrita, revisão e feedback por rubrica.',
    bodyMarkdown:
      '## Objetivo\nConsolidar clareza de tese, progressão de argumentos, coesão e domínio da norma padrão.\n\n## Sequência sugerida (50 min)\n- **10 min — Leitura modelo:** identifique tese, dois argumentos e fechamento em um artigo curto.\n- **10 min — Esquema:** estudante escreve 4 tópicos (Tese, Arg 1, Arg 2, Encaminhamento).\n- **20 min — Rascunho:** produção na aba Redação (6º–9º).\n- **10 min — Rubrica dialogada:** avalie cada dimensão (0–5) e escolha **apenas 1 foco de reescrita** por vez.',
    externalUrl: null,
    estimatedMinutes: 15,
    tags: ['professor', 'redacao', 'rubrica', '6a9ano'],
  },
  {
    skillKey: null,
    subject: 'MATEMATICA',
    targetGrade: 7,
    audience: 'TEACHER',
    materialType: 'TEACHER_PLAN',
    title: 'Diagnóstico de causa raiz em Matemática (Fundamental II)',
    summary: 'Como investigar se erros em álgebra vêm de lacunas em frações, inteiros ou interpretação de enunciados.',
    bodyMarkdown:
      '## Fluxo de sondagem rápida\nQuando o estudante erra duas vezes uma equação do 1º/2º grau, investigue nesta ordem:\n- **1. Leitura do enunciado:** o aluno consegue explicar a pergunta com as próprias palavras?\n- **2. Operações com inteiros e frações:** erra sinal ou equivalência?\n- **3. Álgebra:** apenas agora revise o passo de isolar a incógnita.\n\n**Dica de tutoria:** desbloqueio manual (override) permite avançar por necessidade pontual sem mascarar o estado real no IDB.',
    externalUrl: null,
    estimatedMinutes: 12,
    tags: ['professor', 'tutor', 'causa-raiz', 'matematica'],
  },
  {
    skillKey: null,
    subject: 'GERAL',
    targetGrade: null,
    audience: 'ALL',
    materialType: 'BOOK_RECOMMENDATION',
    title: 'Curadoria de leituras de apoio por faixa etária',
    summary: 'Lista inicial de gêneros e obras clássicas recomendadas para construir hábito leitor do 1º ao 9º ano.',
    bodyMarkdown:
      '## 1º ao 3º ano (Leitura compartilhada e fluência)\n- Fábulas de Esopo e La Fontaine (edições adaptadas e ilustradas)\n- Parlendas, trava-línguas e cantigas brasileiras\n\n## 4º e 5º ano (Autonomia inicial)\n- Contos de fadas clássicos e lendas do folclore brasileiro\n- Histórias curtas de aventura e ciência ilustrada\n\n## 6º ao 9º ano (Repertório crítico e argumentação)\n- Crônicas brasileiras cotidianas (bom ponte para leitura inferencial)\n- Clássicos infantojuvenis e textos de divulgação científica',
    externalUrl: null,
    estimatedMinutes: 10,
    tags: ['livros', 'curadoria', 'leitura', 'familias'],
  },
];

function buildSkillStudyGuideMarkdown(sk: PilotSkillSeed): string {
  const examples = sk.samplePrompts.slice(0, 2);
  const exampleBlocks = examples
    .map((ex, i) => {
      const correctText = ex.options[ex.correct];
      return [
        `### Exemplo ${i + 1}${ex.contextualized ? ' (no dia a dia)' : ''}`,
        `**Situação:** ${ex.prompt}`,
        `- **A)** ${ex.options.A}`,
        `- **B)** ${ex.options.B}`,
        `- **C)** ${ex.options.C}`,
        `**Como pensar:** a resposta correta é **${ex.correct}) ${correctText}**. Compare cada alternativa com o conceito acima para perceber por que as outras não se encaixam.`,
      ].join('\n');
    })
    .join('\n\n');

  const errorsList = sk.classicErrors.map((e) => `- ${e}`).join('\n');

  return [
    `## 1. Objetivo da aula\n${sk.whatToMaster}`,
    `## 2. Entenda o conceito\n${sk.threeMinuteSummary}\n\n**Dica para quem está estudando:** ${sk.howToHelp}`,
    exampleBlocks ? `## 3. Exemplos resolvidos passo a passo\n${exampleBlocks}` : '',
    `## 4. Erros comuns para evitar\n${errorsList}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function seedLearningMaterialsForCurriculum(
  tx: SqlExecutor,
  curriculumVersionId: string,
  skills: readonly PilotSkillSeed[],
): Promise<number> {
  const check = await tx.query<{ reg: string | null }>(
    `SELECT to_regclass('public.learning_materials') AS reg`,
  );
  if (!check.rows[0]?.reg) {
    return 0;
  }

  let inserted = 0;

  for (const sk of skills) {
    const title = `Guia de estudo: ${sk.title}`;
    const bodyMarkdown = buildSkillStudyGuideMarkdown(sk);
    const res = await tx.query<{ id: string }>(
      `INSERT INTO learning_materials (
         curriculum_version_id, family_id, skill_key, subject, target_grade,
         audience, material_type, title, summary, body_markdown,
         external_url, estimated_minutes, tags, review_status
       ) VALUES (
         $1, NULL, $2, $3, $4,
         'STUDENT', 'STUDY_GUIDE', $5, $6, $7,
         NULL, $8, $9, 'PUBLISHED'
       )
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        curriculumVersionId,
        sk.skillKey,
        sk.subject,
        sk.targetGrade,
        title,
        sk.whatToMaster,
        bodyMarkdown,
        Math.max(5, Math.min(30, Math.round(sk.expectedSec / 90))),
        [sk.subject.toLowerCase(), `${sk.targetGrade}ano`, 'guia'],
      ],
    );
    if (res.rows.length > 0) inserted += 1;
  }

  for (const mat of CURATED_LIBRARY_MATERIALS) {
    const res = await tx.query<{ id: string }>(
      `INSERT INTO learning_materials (
         curriculum_version_id, family_id, skill_key, subject, target_grade,
         audience, material_type, title, summary, body_markdown,
         external_url, estimated_minutes, tags, review_status
       ) VALUES (
         $1, NULL, $2, $3, $4,
         $5, $6, $7, $8, $9,
         $10, $11, $12, 'PUBLISHED'
       )
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        curriculumVersionId,
        mat.skillKey,
        mat.subject,
        mat.targetGrade,
        mat.audience,
        mat.materialType,
        mat.title,
        mat.summary,
        mat.bodyMarkdown,
        mat.externalUrl,
        mat.estimatedMinutes,
        mat.tags,
      ],
    );
    if (res.rows.length > 0) inserted += 1;
  }

  return inserted;
}
