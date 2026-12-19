import { createHash } from 'node:crypto';
import { runInTransaction, type SqlExecutor } from '../../projector/src/index.ts';
import { EF2_EDGES, EF2_SKILLS } from './seed-ring1-ef2.ts';
import { RING2_CROSS_EDGES, RING2_SKILLS } from './seed-ring2.ts';
import { seedLearningMaterialsForCurriculum } from './seed-materials.ts';

export type CurriculumSubject =
  | 'PORTUGUES'
  | 'MATEMATICA'
  | 'FISICA'
  | 'QUIMICA'
  | 'BIOLOGIA'
  | 'HISTORIA'
  | 'GEOGRAFIA'
  | 'FILOSOFIA'
  | 'SOCIOLOGIA'
  | 'INGLES';

export interface PilotSkillSeed {
  skillKey: string;
  subject: CurriculumSubject;
  defaultRing?: 'RING_1' | 'RING_2';
  axis: string;
  bnccCodes: string[];
  targetGrade: number;
  cognitiveLevel: 'REMEMBER' | 'UNDERSTAND' | 'APPLY' | 'ANALYZE' | 'CREATE';
  isMilestone: boolean;
  centralityScore: number;
  expectedSec: number;
  title: string;
  whatToMaster: string;
  threeMinuteSummary: string;
  oralQuestion: string;
  oralAnswer: string;
  classicErrors: string[];
  howToHelp: string;
  whenToSeekHelp: string;
  autonomousStudentMode?: boolean;
  samplePrompts: Array<{
    prompt: string;
    options: { A: string; B: string; C: string };
    correct: 'A' | 'B' | 'C';
    contextualized: boolean;
  }>;
}

const PILOT_SKILLS: readonly PilotSkillSeed[] = [
  // 1º ano — Português (2) e Matemática (2)
  {
    skillKey: 'PORT.EF01.ALF.FONEMAS',
    subject: 'PORTUGUES',
    axis: 'Alfabetização e Fluência',
    bnccCodes: ['EF01LP07'],
    targetGrade: 1,
    cognitiveLevel: 'UNDERSTAND',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 900,
    title: 'Consciência fonêmica e sons iniciais',
    whatToMaster: 'Reconhecer sons iniciais, rimas e sílabas em palavras faladas e escritas.',
    threeMinuteSummary: 'Antes de ler frases longas, a criança precisa perceber que palavras diferentes podem começar ou terminar com o mesmo som.',
    oralQuestion: 'Qual palavra rima com BOLA: COLA ou CASA?',
    oralAnswer: 'COLA, porque termina com o mesmo som -OLA.',
    classicErrors: ['Confundir o nome da letra com o som na palavra', 'Olhar só para a letra inicial ignorando a rima'],
    howToHelp: 'Brinque de encontrar rimas em objetos da casa antes de ir para o papel.',
    whenToSeekHelp: 'Se após várias semanas houver dificuldade persistente em identificar sílabas simples.',
    samplePrompts: [
      { prompt: 'Qual palavra começa com o mesmo som de BOLA?', options: { A: 'BICO', B: 'PATO', C: 'GATO' }, correct: 'A', contextualized: false },
      { prompt: 'Na cantiga "O sapo não lava o pé", qual palavra rima com SAPO?', options: { A: 'PATO', B: 'PAPO', C: 'PEIXE' }, correct: 'B', contextualized: true },
      { prompt: 'Quantas sílabas tem a palavra MACACO?', options: { A: '2 sílabas', B: '3 sílabas', C: '4 sílabas' }, correct: 'B', contextualized: false },
      { prompt: 'Lucas quer desenhar algo que rima com PÃO. O que ele pode desenhar?', options: { A: 'MÃO', B: 'SOL', C: 'MESA' }, correct: 'A', contextualized: true },
      { prompt: 'Qual palavra tem som inicial diferente das outras: CASA, CAMA, DADO?', options: { A: 'CASA', B: 'CAMA', C: 'DADO' }, correct: 'C', contextualized: false },
    ],
  },
  {
    skillKey: 'PORT.EF01.ALF.DECOD',
    subject: 'PORTUGUES',
    axis: 'Alfabetização e Fluência',
    bnccCodes: ['EF01LP08'],
    targetGrade: 1,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1200,
    title: 'Decodificação de sílabas simples',
    whatToMaster: 'Ler e montar palavras com sílabas simples (consoante + vogal).',
    threeMinuteSummary: 'Juntar consoante e vogal em voz alta ajuda a criança a decodificar palavras novas sem adivinhar pela figura.',
    oralQuestion: 'Se juntarmos B+O e L+A, que palavra formamos?',
    oralAnswer: 'BOLA.',
    classicErrors: ['Adivinhar a palavra inteira pela primeira letra', 'Inverter a ordem das sílabas'],
    howToHelp: 'Peça que passe o dedo sob cada sílaba enquanto lê devagar.',
    whenToSeekHelp: 'Se houver inversão constante ou recusa após 4 semanas de prática curta.',
    samplePrompts: [
      { prompt: 'Qual palavra se forma juntando PA + TO?', options: { A: 'PATO', B: 'TAPA', C: 'POTE' }, correct: 'A', contextualized: false },
      { prompt: 'No bilhete da geladeira está escrito: "COMER MAÇÃ". Qual fruta é?', options: { A: 'BANANA', B: 'MAÇÃ', C: 'PERA' }, correct: 'B', contextualized: true },
      { prompt: 'Qual sílaba completa a palavra BO__CA?', options: { A: 'NE', B: 'LA', C: 'TO' }, correct: 'A', contextualized: false },
      { prompt: 'Ana leu "VACA" na placa da fazenda. Com qual sílaba começa?', options: { A: 'CA', B: 'VA', C: 'FA' }, correct: 'B', contextualized: true },
      { prompt: 'Qual palavra tem exatamente 2 sílabas simples?', options: { A: 'MALA', B: 'SOL', C: 'PANELA' }, correct: 'A', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF01.NUM.CONTAGEM',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF01MA02'],
    targetGrade: 1,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 900,
    title: 'Contagem e correspondência um a um',
    whatToMaster: 'Contar coleções até 20 associando cada objeto a um número.',
    threeMinuteSummary: 'Contar certo significa apontar um objeto por vez sem pular nem contar o mesmo duas vezes.',
    oralQuestion: 'Se há 7 lápis na mesa e tirarmos 1, quantos ficam?',
    oralAnswer: '6 lápis.',
    classicErrors: ['Recitar números mais rápido do que aponta os objetos', 'Contar o mesmo item duas vezes'],
    howToHelp: 'Mova cada tampinha ou lápis para o lado conforme conta.',
    whenToSeekHelp: 'Se errar correspondência um-a-um com quantidades menores que 10.',
    samplePrompts: [
      { prompt: 'Qual número vem logo depois de 14?', options: { A: '13', B: '15', C: '16' }, correct: 'B', contextualized: false },
      { prompt: 'Pedro contou 8 maçãs na cesta e colocou mais 1. Quantas maçãs há agora?', options: { A: '7', B: '9', C: '10' }, correct: 'B', contextualized: true },
      { prompt: 'Qual grupo tem a MAIOR quantidade?', options: { A: '12 figurinhas', B: '9 figurinhas', C: '15 figurinhas' }, correct: 'C', contextualized: false },
      { prompt: 'Na fila do lanche, Maria é a 4ª criança. Quantas estão na frente dela?', options: { A: '3 crianças', B: '4 crianças', C: '5 crianças' }, correct: 'A', contextualized: true },
      { prompt: 'Qual sequência está em ordem crescente?', options: { A: '5, 4, 3', B: '6, 7, 8', C: '9, 7, 8' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF01.NUM.ADICAO',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF01MA08'],
    targetGrade: 1,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1200,
    title: 'Adição simples com significado de juntar',
    whatToMaster: 'Resolver adições até 20 entendendo juntar e acrescentar.',
    threeMinuteSummary: 'Somar é juntar duas quantidades ou acrescentar mais elementos a um grupo que já existe.',
    oralQuestion: 'Você tem 4 figurinhas e ganha 3. Como descobre o total?',
    oralAnswer: 'Partindo do 4 e contando 3 passos: 5, 6, 7.',
    classicErrors: ['Contar os dois grupos do zero errando a transição', 'Confundir + com -'],
    howToHelp: 'Incentive guardar o maior número na cabeça e continuar contando nos dedos.',
    whenToSeekHelp: 'Se não associar adição a juntar quantidades concretas.',
    samplePrompts: [
      { prompt: 'Quanto é 5 + 3?', options: { A: '7', B: '8', C: '9' }, correct: 'B', contextualized: false },
      { prompt: 'Em um galho havia 6 passarinhos e chegaram mais 4. Quantos ficaram?', options: { A: '9', B: '10', C: '11' }, correct: 'B', contextualized: true },
      { prompt: 'Quanto é 9 + 5?', options: { A: '14', B: '13', C: '15' }, correct: 'A', contextualized: false },
      { prompt: 'Júlia leu 7 páginas de manhã e 6 à tarde. Quantas páginas leu ao todo?', options: { A: '12', B: '13', C: '14' }, correct: 'B', contextualized: true },
      { prompt: 'Qual soma dá 10?', options: { A: '6 + 3', B: '7 + 3', C: '5 + 4' }, correct: 'B', contextualized: false },
    ],
  },

  // 2º ano — Português (2) e Matemática (2)
  {
    skillKey: 'PORT.EF02.LEIT.FLUENCIA',
    subject: 'PORTUGUES',
    axis: 'Alfabetização e Fluência',
    bnccCodes: ['EF02LP01'],
    targetGrade: 2,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1200,
    title: 'Leitura fluida de frases curtas',
    whatToMaster: 'Ler frases e pequenos textos compreendendo o sentido geral sem soletrar sílaba por sílaba.',
    threeMinuteSummary: 'Quando a leitura fica mais automática, sobra atenção para entender a história.',
    oralQuestion: 'Na frase "O cachorro correu atrás da bola azul", o que era azul?',
    oralAnswer: 'A bola.',
    classicErrors: ['Ler palavras corretas mas não lembrar o sentido da frase', 'Pular palavras pequenas como "de", "na"'],
    howToHelp: 'Leia uma frase primeiro com entonação e peça para a criança repetir como um locutor.',
    whenToSeekHelp: 'Se PCPM ficar abaixo de 50 palavras por minuto no 2º ano.',
    samplePrompts: [
      { prompt: 'Leia: "Marina guardou o livro na mochila." Onde Marina guardou o livro?', options: { A: 'Na mesa', B: 'Na mochila', C: 'No armário' }, correct: 'B', contextualized: true },
      { prompt: 'Qual frase está escrita com sentido completo?', options: { A: 'O menino regou as flores.', B: 'Menino flores o regou.', C: 'As regou menino.' }, correct: 'A', contextualized: false },
      { prompt: 'No aviso "Não pise na grama", o que devemos fazer?', options: { A: 'Andar apenas na calçada', B: 'Correr no jardim', C: 'Regar a grama' }, correct: 'A', contextualized: true },
      { prompt: 'Em "O pão quentinho saiu do forno", qual palavra descreve o pão?', options: { A: 'Saiu', B: 'Quentinho', C: 'Forno' }, correct: 'B', contextualized: false },
      { prompt: 'Leia: "Hoje vai chover, leve o guarda-chuva." Por que levar o guarda-chuva?', options: { A: 'Porque faz sol', B: 'Porque vai chover', C: 'Porque está frio' }, correct: 'B', contextualized: true },
    ],
  },
  {
    skillKey: 'PORT.EF02.PROD.FRASES',
    subject: 'PORTUGUES',
    axis: 'Produção Textual',
    bnccCodes: ['EF02LP14'],
    targetGrade: 2,
    cognitiveLevel: 'CREATE',
    isMilestone: true,
    centralityScore: 3,
    expectedSec: 1200,
    title: 'Escrita de frases com espaçamento e ponto final',
    whatToMaster: 'Separar palavras corretamente e iniciar/finalizar frases simples.',
    threeMinuteSummary: 'Escrever frases legíveis exige deixar espaço entre as palavras e marcar onde a ideia termina.',
    oralQuestion: 'O que falta na frase "o gato dormiu no tapete"?',
    oralAnswer: 'Letra maiúscula no início e ponto final no fim.',
    classicErrors: ['Escrever duas palavras grudadas (hipossegmentação)', 'Esquecer pontuação final'],
    howToHelp: 'Conte em voz alta quantas palavras terá a frase antes de escrever.',
    whenToSeekHelp: 'Se persistir escrita sem segmentação após treino guiado.',
    samplePrompts: [
      { prompt: 'Qual frase tem o espaçamento correto entre todas as palavras?', options: { A: 'O sol brilha hoje.', B: 'Osol brilha hoje.', C: 'O sol brilhahoje.' }, correct: 'A', contextualized: false },
      { prompt: 'Para escrever um bilhete convidando um amigo, qual frase está clara?', options: { A: 'Venha brincar comigo sábado.', B: 'Venha brincar', C: 'Sábado comigo.' }, correct: 'A', contextualized: true },
      { prompt: 'Qual sinal usamos para fechar uma pergunta?', options: { A: 'Ponto final (.)', B: 'Ponto de interrogação (?)', C: 'Vírgula (,)' }, correct: 'B', contextualized: false },
      { prompt: 'Qual opção completa corretamente o recado: "Comprei leite ___ pão"?', options: { A: 'e', B: 'ou', C: 'mas' }, correct: 'A', contextualized: true },
      { prompt: 'Qual frase começa com letra maiúscula e termina com ponto?', options: { A: 'a chuva caiu', B: 'A chuva caiu.', C: 'A chuva caiu' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF02.NUM.VALOR_POS',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF02MA04'],
    targetGrade: 2,
    cognitiveLevel: 'UNDERSTAND',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1200,
    title: 'Valor posicional: unidades, dezenas e centenas',
    whatToMaster: 'Entender que a posição do algarismo define seu valor (ex.: 42 = 4 dezenas + 2 unidades).',
    threeMinuteSummary: 'Em nosso sistema decimal, 10 unidades formam 1 dezena e 10 dezenas formam 1 centena.',
    oralQuestion: 'No número 53, quanto vale o algarismo 5?',
    oralAnswer: '50 (5 dezenas).',
    classicErrors: ['Achar que 53 e 35 têm o mesmo valor', 'Ler 102 como 12'],
    howToHelp: 'Use palitos amarrados em grupos de 10 para mostrar a diferença entre dezenas e unidades.',
    whenToSeekHelp: 'Se a criança não consegue decompor números de 2 algarismos.',
    samplePrompts: [
      { prompt: 'No número 64, qual algarismo ocupa a casa das dezenas?', options: { A: '4', B: '6', C: '64' }, correct: 'B', contextualized: false },
      { prompt: 'Um pacote tem 10 figurinhas. Se João tem 3 pacotes e 4 figurinhas soltas, quantas tem?', options: { A: '34', B: '43', C: '14' }, correct: 'A', contextualized: true },
      { prompt: 'Qual número representa 1 centena, 2 dezenas e 5 unidades?', options: { A: '152', B: '125', C: '215' }, correct: 'B', contextualized: false },
      { prompt: 'Na caixa cabem 100 lápis. Se há 1 caixa cheia e 8 lápis avulsos, qual é o total?', options: { A: '18', B: '180', C: '108' }, correct: 'C', contextualized: true },
      { prompt: 'Qual número é MAIOR: 89 ou 91?', options: { A: '89', B: '91', C: 'São iguais' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF02.NUM.SUBTRACAO',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF02MA06'],
    targetGrade: 2,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1200,
    title: 'Subtração com ideias de tirar e comparar',
    whatToMaster: 'Resolver subtrações entendendo tirar uma parte ou descobrir quanto falta.',
    threeMinuteSummary: 'Subtrair não é só perder ou tirar: também usamos subtração para comparar dois valores ("quantos a mais?").',
    oralQuestion: 'Você tem 15 reais e quer comprar um caderno de 11. Quanto sobra?',
    oralAnswer: '4 reais.',
    classicErrors: ['Subtrair o menor do maior invertendo a ordem', 'Somar quando o problema pergunta "quantos a mais"'],
    howToHelp: 'Pergunte: "o resultado deve ser maior ou menor do que tínhamos no início?".',
    whenToSeekHelp: 'Se persistir erro na interpretação entre somar e subtrair.',
    samplePrompts: [
      { prompt: 'Quanto é 18 - 7?', options: { A: '11', B: '12', C: '10' }, correct: 'A', contextualized: false },
      { prompt: 'Clara tem 24 figurinhas e deu 9 para seu irmão. Com quantas ficou?', options: { A: '15', B: '16', C: '33' }, correct: 'A', contextualized: true },
      { prompt: 'Quanto falta para 13 chegar a 20?', options: { A: '6', B: '7', C: '8' }, correct: 'B', contextualized: false },
      { prompt: 'Um livro tem 35 páginas. Tiago já leu 15. Quantas ainda faltam?', options: { A: '20', B: '25', C: '50' }, correct: 'A', contextualized: true },
      { prompt: 'Quanto é 40 - 15?', options: { A: '35', B: '25', C: '15' }, correct: 'B', contextualized: false },
    ],
  },

  // 3º ano — Português (2) e Matemática (2)
  {
    skillKey: 'PORT.EF03.LEIT.INFERENCIA',
    subject: 'PORTUGUES',
    axis: 'Leitura e Interpretação',
    bnccCodes: ['EF35LP04'],
    targetGrade: 3,
    cognitiveLevel: 'ANALYZE',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1500,
    title: 'Inferência de informações implícitas',
    whatToMaster: 'Entender informações implícitas no texto sem depender apenas de frases literais.',
    threeMinuteSummary: 'Inferir é juntar pistas do texto com o que já sabemos para concluir algo que o autor não disse diretamente.',
    oralQuestion: 'Por que o personagem pegou o guarda-chuva mesmo sem o texto falar a palavra chuva?',
    oralAnswer: 'Porque o texto mencionou nuvens escuras e trovões.',
    classicErrors: ['Chutar a resposta sem voltar ao texto', 'Procurar apenas palavras idênticas às da pergunta'],
    howToHelp: 'Peça para a criança sublinhar a pista no parágrafo antes de responder.',
    whenToSeekHelp: 'Se após 2 semanas a criança ainda lê palavra por palavra sem entender frases curtas, verifique a fluência leitora (PCPM).',
    samplePrompts: [
      { prompt: 'Texto: "Rafael vestiu o casaco grosso, colocou luvas e viu fumaça sair da boca ao falar." Como estava o tempo?', options: { A: 'Muito frio', B: 'Muito quente', C: 'Ensolarado' }, correct: 'A', contextualized: true },
      { prompt: 'Texto: "A vela apagou de repente e todos correram para pegar a lanterna." O que aconteceu?', options: { A: 'Acabou a energia elétrica', B: 'Amanheceu o dia', C: 'Começou o recreio' }, correct: 'A', contextualized: true },
      { prompt: 'Quando um texto diz "ela bocejou três vezes seguidas", o que podemos concluir?', options: { A: 'Ela está com sono', B: 'Ela está correndo', C: 'Ela está com fome' }, correct: 'A', contextualized: false },
      { prompt: 'Texto: "Os pratos estavam vazios e só restavam migalhas de bolo na mesa." O que já aconteceu?', options: { A: 'A festa ainda vai começar', B: 'As pessoas já comeram o bolo', C: 'O bolo ainda está assando' }, correct: 'B', contextualized: true },
      { prompt: 'Para fazer uma boa inferência, precisamos:', options: { A: 'Inventar qualquer história', B: 'Usar pistas do texto + nosso conhecimento', C: 'Ler só o título' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'PORT.EF03.GRAM.PONTUACAO',
    subject: 'PORTUGUES',
    axis: 'Análise Linguística',
    bnccCodes: ['EF03LP07'],
    targetGrade: 3,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1200,
    title: 'Pontuação expressiva e mudança de sentido',
    whatToMaster: 'Reconhecer como ponto final, interrogação, exclamação e vírgula mudam o sentido da frase.',
    threeMinuteSummary: 'A pontuação guia a respiração e a intenção: afirmar, perguntar ou demonstrar surpresa.',
    oralQuestion: 'Qual a diferença entre "Você vai." e "Você vai?"?',
    oralAnswer: 'A primeira afirma uma certeza; a segunda faz uma pergunta.',
    classicErrors: ['Ler perguntas com tom de afirmação', 'Não perceber pausa da vírgula em listas'],
    howToHelp: 'Leia a mesma frase trocando o ponto final por ? e ! para a criança ouvir a diferença.',
    whenToSeekHelp: 'Se não distingue pergunta de afirmação na leitura.',
    samplePrompts: [
      { prompt: 'Qual pontuação mostra surpresa em: "Que bolo delicioso___"', options: { A: '.', B: '?', C: '!' }, correct: 'C', contextualized: false },
      { prompt: 'Em uma receita: "Misture farinha, ovos, leite e açúcar." Para que servem as vírgulas?', options: { A: 'Separar os itens da lista', B: 'Fazer uma pergunta', C: 'Encerrar o texto' }, correct: 'A', contextualized: true },
      { prompt: 'Qual frase expressa uma dúvida?', options: { A: 'A loja já fechou.', B: 'A loja já fechou?', C: 'A loja já fechou!' }, correct: 'B', contextualized: false },
      { prompt: 'No diálogo "— Você trouxe o mapa?", o travessão indica:', options: { A: 'A fala de um personagem', B: 'Uma lista de compras', C: 'O título do livro' }, correct: 'A', contextualized: true },
      { prompt: 'Qual sinal encerra uma frase declarativa comum?', options: { A: 'Ponto final (.)', B: 'Ponto de interrogação (?)', C: 'Dois-pontos (:)' }, correct: 'A', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF03.NUM.MULT',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF03MA07'],
    targetGrade: 3,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1500,
    title: 'Multiplicação como soma de parcelas iguais',
    whatToMaster: 'Compreender o conceito de multiplicação (grupos iguais e disposição retangular) antes da memorização mecânica.',
    threeMinuteSummary: '3 × 4 significa 3 grupos com 4 elementos em cada um (4 + 4 + 4).',
    oralQuestion: 'Como você explica 4 × 5 usando somas?',
    oralAnswer: '5 + 5 + 5 + 5 = 20.',
    classicErrors: ['Somar os fatores (fazer 3 + 4 = 7 em vez de 3 × 4)', 'Errar contagem em fileiras'],
    howToHelp: 'Monte fileiras com feijões ou bloquinhos (ex.: 3 linhas de 4) para visualizar a multiplicação.',
    whenToSeekHelp: 'Se confundir multiplicação com adição após prática concreta.',
    samplePrompts: [
      { prompt: 'Qual multiplicação representa a soma 6 + 6 + 6 + 6?', options: { A: '4 × 6', B: '4 + 6', C: '6 × 6' }, correct: 'A', contextualized: false },
      { prompt: 'Uma caixa tem 5 fileiras com 4 bombons em cada. Quantos bombons há na caixa?', options: { A: '9', B: '20', C: '25' }, correct: 'B', contextualized: true },
      { prompt: 'Quanto é 7 × 3?', options: { A: '10', B: '21', C: '24' }, correct: 'B', contextualized: false },
      { prompt: 'Cada bicicleta tem 2 rodas. Quantas rodas têm 6 bicicletas juntas?', options: { A: '8', B: '12', C: '14' }, correct: 'B', contextualized: true },
      { prompt: 'Quanto é 8 × 5?', options: { A: '35', B: '40', C: '45' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF03.PROB.ENUNCIADOS',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF03MA06'],
    targetGrade: 3,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1500,
    title: 'Resolução de problemas com enunciados',
    whatToMaster: 'Interpretar enunciados com 1 ou 2 etapas escolhendo a operação adequada.',
    threeMinuteSummary: 'O segredo dos problemas não está em palavras mágicas isoladas, mas em desenhar o que está acontecendo na história.',
    oralQuestion: 'Em um problema, o que devemos identificar antes de fazer a conta?',
    oralAnswer: 'O que já sabemos (dados) e o que a pergunta quer descobrir.',
    classicErrors: ['Pegar os números do texto e somar automaticamente sem ler', 'Esquecer a segunda etapa do problema'],
    howToHelp: 'Peça para a criança contar a história do problema sem mencionar os números primeiro.',
    whenToSeekHelp: 'Se houver dificuldade de leitura no enunciado, verifique interpretação (PORT.EF03.LEIT.INFERENCIA).',
    samplePrompts: [
      { prompt: 'Bia comprou 3 pacotes com 6 adesivos cada e ganhou mais 2 avulsos. Quantos tem agora?', options: { A: '11', B: '20', C: '18' }, correct: 'B', contextualized: true },
      { prompt: 'Um ônibus levava 28 passageiros. Desceram 9 na primeira parada e subiram 4. Quantos ficaram?', options: { A: '23', B: '15', C: '33' }, correct: 'A', contextualized: true },
      { prompt: 'Qual operação resolve: "Dividir igualmente 24 balas entre 4 amigos"?', options: { A: '24 + 4', B: '24 - 4', C: '24 ÷ 4' }, correct: 'C', contextualized: false },
      { prompt: 'Carlos economizou R$ 15 na semana passada e o dobro nesta semana. Quanto juntou ao todo?', options: { A: 'R$ 30', B: 'R$ 45', C: 'R$ 20' }, correct: 'B', contextualized: true },
      { prompt: 'Para resolver um problema em 2 etapas, o que fazemos primeiro?', options: { A: 'Organizamos os dados e a pergunta', B: 'Chutamos uma conta', C: 'Ignoramos a pergunta' }, correct: 'A', contextualized: false },
    ],
  },

  // 4º ano — Português (2) e Matemática (2)
  {
    skillKey: 'PORT.EF04.LEIT.CAUSA_EFEITO',
    subject: 'PORTUGUES',
    axis: 'Leitura e Interpretação',
    bnccCodes: ['EF35LP05'],
    targetGrade: 4,
    cognitiveLevel: 'ANALYZE',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1500,
    title: 'Relações de causa e consequência',
    whatToMaster: 'Identificar o motivo (causa) e o resultado (consequência) em textos narrativos e informativos.',
    threeMinuteSummary: 'Todo acontecimento numa história tem um "porquê" (causa) e um "e então o que aconteceu?" (efeito).',
    oralQuestion: 'Na frase "Como não regamos a planta, suas folhas murcharam", qual é a causa?',
    oralAnswer: 'Não ter regado a planta.',
    classicErrors: ['Inverter causa e efeito', 'Confundir ordem em que aparece na frase com ordem temporal'],
    howToHelp: 'Use as perguntas "Por que isso aconteceu?" (causa) e "O que isso provocou?" (efeito).',
    whenToSeekHelp: 'Se não consegue conectar parágrafos ligados por "porque", "portanto" ou "por isso".',
    samplePrompts: [
      { prompt: 'Em "A ponte ficou interditada porque a chuva forte alagou a estrada", qual foi a CAUSA?', options: { A: 'A ponte interditada', B: 'A chuva forte alagou a estrada', C: 'O trânsito parado' }, correct: 'B', contextualized: true },
      { prompt: 'Qual conectivo indica consequência na frase: "Estudou muito, ___ foi bem na apresentação"?', options: { A: 'por isso', B: 'embora', C: 'antes' }, correct: 'A', contextualized: false },
      { prompt: 'Se um texto diz "O pneu furou; assim, chegamos atrasados", o atraso é:', options: { A: 'A causa', B: 'A consequência', C: 'O personagem' }, correct: 'B', contextualized: true },
      { prompt: 'Em "Dormiu tarde ontem, logo acordou cansado", por que acordou cansado?', options: { A: 'Porque dormiu tarde ontem', B: 'Porque acordou cedo demais', C: 'Porque correu muito' }, correct: 'A', contextualized: false },
      { prompt: 'Qual frase mostra uma relação clara de causa e efeito?', options: { A: 'O vento derrubou a árvore, deixando a rua bloqueada.', B: 'O caderno é azul e a mochila é verde.', C: 'Hoje é terça-feira.' }, correct: 'A', contextualized: true },
    ],
  },
  {
    skillKey: 'PORT.EF04.PROD.NARRATIVA',
    subject: 'PORTUGUES',
    axis: 'Produção Textual',
    bnccCodes: ['EF35LP25'],
    targetGrade: 4,
    cognitiveLevel: 'CREATE',
    isMilestone: true,
    centralityScore: 3,
    expectedSec: 1800,
    title: 'Estrutura narrativa: início, conflito e desfecho',
    whatToMaster: 'Planejar e organizar uma pequena narrativa com situação inicial, problema (conflito) e solução.',
    threeMinuteSummary: 'Uma boa história apresenta quem e onde (início), o desafio (meio) e como tudo se resolve (fim).',
    oralQuestion: 'O que acontece no meio de quase toda história?',
    oralAnswer: 'Surge um problema ou desafio que os personagens precisam resolver.',
    classicErrors: ['Escrever tudo num bloco só sem parágrafos', 'Terminar a história abruptamente sem resolver o conflito'],
    howToHelp: 'Antes de escrever, faça 3 tópicos rápidos: Onde começa / Qual o problema / Como termina.',
    whenToSeekHelp: 'Se os textos ainda são apenas frases soltas sem sequência.',
    samplePrompts: [
      { prompt: 'Qual parte da narrativa apresenta o problema que muda a rotina dos personagens?', options: { A: 'Conflito', B: 'Título', C: 'Assinatura' }, correct: 'A', contextualized: false },
      { prompt: 'Num texto sobre um cachorro perdido que encontra o caminho de casa, onde aparece o DESFECHO?', options: { A: 'Quando ele volta para sua família', B: 'Quando ele nasce', C: 'Na capa do caderno' }, correct: 'A', contextualized: true },
      { prompt: 'Qual expressão ajuda a iniciar um novo momento na narrativa?', options: { A: 'De repente,', B: 'Portanto somando,', C: 'Fim.' }, correct: 'A', contextualized: false },
      { prompt: 'Leia: "Era uma vez uma vila tranquila até que o poço secou." Qual é a situação inicial?', options: { A: 'A vila era tranquila', B: 'O poço secou', C: 'Todos se mudaram' }, correct: 'A', contextualized: true },
      { prompt: 'Para organizar bem uma narrativa em parágrafos, devemos:', options: { A: 'Separar introdução, desenvolvimento e desfecho', B: 'Escrever tudo numa única linha', C: 'Não usar pontuação' }, correct: 'A', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF04.NUM.DIVISAO',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF04MA07'],
    targetGrade: 4,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1800,
    title: 'Divisão por 1 algarismo e significado do resto',
    whatToMaster: 'Resolver divisões exatas e com resto, interpretando o que fazer com o resto no problema.',
    threeMinuteSummary: 'Dividir é repartir em partes iguais ou descobrir quantos grupos cabem em um total.',
    oralQuestion: 'Se 13 crianças vão em carros que cabem 4 pessoas, quantos carros são necessários?',
    oralAnswer: '4 carros (3 cheios levam 12 e 1 criança precisa do 4º carro).',
    classicErrors: ['Ignorar o resto quando o problema exige arredondar para cima', 'Esquecer da relação com a multiplicação'],
    howToHelp: 'Mostre sempre a prova real: quociente × divisor + resto = dividendo.',
    whenToSeekHelp: 'Se não domina a tabuada básica de multiplicação (MAT.EF03.NUM.MULT).',
    samplePrompts: [
      { prompt: 'Quanto é 36 ÷ 4?', options: { A: '8', B: '9', C: '7' }, correct: 'B', contextualized: false },
      { prompt: 'Uma professora quer repartir igualmente 45 livros em 5 prateleiras. Quantos livros vão em cada?', options: { A: '8', B: '9', C: '10' }, correct: 'B', contextualized: true },
      { prompt: 'Na divisão 23 ÷ 5, qual é o quociente e qual é o resto?', options: { A: 'Quociente 4 e resto 3', B: 'Quociente 5 e resto 3', C: 'Quociente 4 e resto 2' }, correct: 'A', contextualized: false },
      { prompt: 'Precisamos embalar 19 ovos em caixas de 6. Quantas caixas ficam COMPLETAS?', options: { A: '3 caixas', B: '4 caixas', C: '2 caixas' }, correct: 'A', contextualized: true },
      { prompt: 'Qual multiplicação confirma que 56 ÷ 7 = 8?', options: { A: '7 × 8 = 56', B: '7 + 8 = 56', C: '8 × 8 = 56' }, correct: 'A', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF04.MED.GRANDEZAS',
    subject: 'MATEMATICA',
    axis: 'Grandezas e Medidas',
    bnccCodes: ['EF04MA20'],
    targetGrade: 4,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 3,
    expectedSec: 1500,
    title: 'Medidas de comprimento, massa e capacidade',
    whatToMaster: 'Converter e comparar unidades usuais (m/cm, kg/g, L/mL) em situações do dia a dia.',
    threeMinuteSummary: '1 metro tem 100 centímetros; 1 quilograma tem 1000 gramas; 1 litro tem 1000 mililitros.',
    oralQuestion: 'Quantos copos de 250 mL enchem uma garrafa de 1 litro?',
    oralAnswer: '4 copos (4 × 250 = 1000 mL).',
    classicErrors: ['Confundir fator 100 (m->cm) com fator 1000 (kg->g e L->mL)', 'Somar medidas em unidades diferentes sem converter'],
    howToHelp: 'Use embalagens da cozinha (500 g, 1 L, régua de 30 cm) para comparar na prática.',
    whenToSeekHelp: 'Se houver confusão entre qual grandeza mede comprimento, massa ou volume.',
    samplePrompts: [
      { prompt: 'Quantos centímetros equivalem a 2 metros?', options: { A: '20 cm', B: '200 cm', C: '2000 cm' }, correct: 'B', contextualized: false },
      { prompt: 'Uma receita pede 1 kg de farinha, mas você só tem um pacote de 400 g. Quantos gramas faltam?', options: { A: '600 g', B: '500 g', C: '400 g' }, correct: 'A', contextualized: true },
      { prompt: 'Qual unidade é mais adequada para medir a distância entre duas cidades?', options: { A: 'Centímetro (cm)', B: 'Quilômetro (km)', C: 'Mililitro (mL)' }, correct: 'B', contextualized: false },
      { prompt: 'Uma jarra tem 1,5 litro de suco. Quantos mililitros (mL) há na jarra?', options: { A: '150 mL', B: '1500 mL', C: '1050 mL' }, correct: 'B', contextualized: true },
      { prompt: 'Meio quilograma (0,5 kg) corresponde a:', options: { A: '50 g', B: '500 g', C: '5000 g' }, correct: 'B', contextualized: false },
    ],
  },

  // 5º ano — Português (2) e Matemática (2)
  {
    skillKey: 'PORT.EF05.LEIT.IDEIA_CENTRAL',
    subject: 'PORTUGUES',
    axis: 'Leitura e Interpretação',
    bnccCodes: ['EF35LP03'],
    targetGrade: 5,
    cognitiveLevel: 'ANALYZE',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1800,
    title: 'Ideia central e síntese de parágrafos',
    whatToMaster: 'Identificar o assunto principal de um texto informativo e diferenciá-lo de exemplos secundários.',
    threeMinuteSummary: 'A ideia central responde "do que este texto realmente trata?" enquanto exemplos e números apenas sustentam essa ideia.',
    oralQuestion: 'Depois de ler um parágrafo, como resumir sua ideia principal em uma frase?',
    oralAnswer: 'Retirando detalhes menores e dizendo o tema principal + o que o texto afirma sobre ele.',
    classicErrors: ['Copiar apenas a primeira frase como se fosse sempre a ideia central', 'Confundir um exemplo curioso com o tema do texto'],
    howToHelp: 'Peça que a criança dê um novo título curto para cada parágrafo lido.',
    whenToSeekHelp: 'Se houver dificuldade de resumir textos curtos de 2 parágrafos.',
    samplePrompts: [
      { prompt: 'Texto: "As abelhas polinizam flores, garantem a produção de frutas e mantêm florestas vivas." Qual é a ideia central?', options: { A: 'O papel essencial das abelhas na natureza e alimentação', B: 'Como fazer mel em casa', C: 'Cores das flores do jardim' }, correct: 'A', contextualized: true },
      { prompt: 'O que diferencia a ideia central de um detalhe secundário?', options: { A: 'A ideia central resume o todo; o detalhe exemplifica', B: 'O detalhe é sempre o título', C: 'Não há diferença' }, correct: 'A', contextualized: false },
      { prompt: 'Texto: "Beber água regula a temperatura corporal, ajuda na digestão e melhora a disposição." Melhor título:', options: { A: 'Importância da água para o corpo humano', B: 'Receita de suco natural', C: 'Rios do Brasil' }, correct: 'A', contextualized: true },
      { prompt: 'Qual estratégia ajuda a encontrar a ideia central de um texto longo?', options: { A: 'Resumir cada parágrafo em uma frase curta', B: 'Ler apenas a última palavra', C: 'Contar o número de vírgulas' }, correct: 'A', contextualized: false },
      { prompt: 'Texto: "Reciclar papel reduz o corte de árvores e economiza energia elétrica." Esse trecho destaca:', options: { A: 'Benefícios ambientais da reciclagem de papel', B: 'Como fabricar lápis', C: 'Preço do caderno escolar' }, correct: 'A', contextualized: true },
    ],
  },
  {
    skillKey: 'PORT.EF05.PROD.ARGUMENTO',
    subject: 'PORTUGUES',
    axis: 'Produção Textual',
    bnccCodes: ['EF05LP19'],
    targetGrade: 5,
    cognitiveLevel: 'CREATE',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1800,
    title: 'Defesa de opinião com argumentos',
    whatToMaster: 'Sustentar um ponto de vista usando justificativas claras e dados em vez de apenas "porque eu gosto".',
    threeMinuteSummary: 'Argumentar é apresentar uma opinião seguida de um motivo forte ou evidência que ajude o leitor a concordar.',
    oralQuestion: 'Qual argumento é mais forte para defender mais tempo de leitura: "é legal" ou "amplia o vocabulário"?',
    oralAnswer: '"Amplia o vocabulário", porque traz um benefício concreto.',
    classicErrors: ['Repetir a própria opinião como se fosse justificativa', 'Mudar de assunto no meio do argumento'],
    howToHelp: 'Sempre pergunte "E por que isso importa?" após a primeira resposta da criança.',
    whenToSeekHelp: 'Se não consegue distinguir opinião pessoal de argumento justificável.',
    samplePrompts: [
      { prompt: 'Qual frase apresenta uma opinião acompanhada de argumento?', options: { A: 'Devemos plantar árvores na praça porque elas reduzem o calor e atraem pássaros.', B: 'Eu gosto de árvores.', C: 'A praça tem cinco bancos.' }, correct: 'A', contextualized: true },
      { prompt: 'O que torna um argumento convincente em um texto de opinião?', options: { A: 'Explicações claras e fatos relacionados ao tema', B: 'Repetir a mesma palavra dez vezes', C: 'Escrever sem pontuação' }, correct: 'A', contextualized: false },
      { prompt: 'Para defender o uso de bicicleta na escola, qual justificativa é mais sólida?', options: { A: 'Diminui o trânsito e estimula a saúde física.', B: 'A bicicleta é azul.', C: 'Porque sim.' }, correct: 'A', contextualized: true },
      { prompt: 'Qual conectivo introduz uma justificativa?', options: { A: 'visto que / porque', B: 'ontem / amanhã', C: 'acima / abaixo' }, correct: 'A', contextualized: false },
      { prompt: 'Em uma carta de leitor ao jornal do bairro pedindo faixa de pedestre, qual é o foco principal?', options: { A: 'Segurança das crianças na travessia da rua', B: 'Contar uma piada', C: 'Listar frutas da estação' }, correct: 'A', contextualized: true },
    ],
  },
  {
    skillKey: 'MAT.EF05.NUM.FRACOES',
    subject: 'MATEMATICA',
    axis: 'Números',
    bnccCodes: ['EF05MA03'],
    targetGrade: 5,
    cognitiveLevel: 'APPLY',
    isMilestone: true,
    centralityScore: 5,
    expectedSec: 1800,
    title: 'Frações: parte do todo e equivalência',
    whatToMaster: 'Compreender frações como parte de um todo e comparar frações equivalentes.',
    threeMinuteSummary: 'O denominador mostra em quantas partes iguais o todo foi dividido; o numerador mostra quantas partes foram tomadas.',
    oralQuestion: 'O que é maior: 1/3 ou 1/4 da mesma pizza? Por quê?',
    oralAnswer: '1/3, porque dividir a mesma pizza em menos pedaços gera fatias maiores.',
    classicErrors: ['Achar que 1/4 é maior que 1/3 só porque 4 > 3', 'Somar denominadores ao somar frações'],
    howToHelp: 'Use tiras de papel dobradas em partes iguais para comparar visualmente antes da conta.',
    whenToSeekHelp: 'Se a criança não domina divisão exata básica (MAT.EF04.NUM.DIVISAO), retorne ao pré-requisito antes de avançar.',
    samplePrompts: [
      { prompt: 'Qual fração é equivalente a 1/2?', options: { A: '2/4', B: '1/4', C: '2/3' }, correct: 'A', contextualized: false },
      { prompt: 'Uma barra de chocolate tem 8 quadradinhos iguais. Se Pedro comeu 3, qual fração restou?', options: { A: '3/8', B: '5/8', C: '5/3' }, correct: 'B', contextualized: true },
      { prompt: 'Qual fração é MAIOR: 1/3 ou 1/5 (do mesmo inteiro)?', options: { A: '1/3', B: '1/5', C: 'São iguais' }, correct: 'A', contextualized: false },
      { prompt: 'Em uma turma de 20 alunos, 1/4 prefere leitura silenciosa. Quantos alunos são?', options: { A: '4 alunos', B: '5 alunos', C: '10 alunos' }, correct: 'B', contextualized: true },
      { prompt: 'Quanto é 2/6 + 3/6?', options: { A: '5/12', B: '5/6', C: '6/6' }, correct: 'B', contextualized: false },
    ],
  },
  {
    skillKey: 'MAT.EF05.EST.GRAFICOS',
    subject: 'MATEMATICA',
    axis: 'Probabilidade e Estatística',
    bnccCodes: ['EF05MA24'],
    targetGrade: 5,
    cognitiveLevel: 'ANALYZE',
    isMilestone: true,
    centralityScore: 4,
    expectedSec: 1500,
    title: 'Leitura e comparação de gráficos e tabelas',
    whatToMaster: 'Interpretar dados em tabelas e gráficos de colunas, calculando diferenças e totais.',
    threeMinuteSummary: 'Antes de olhar as barras de um gráfico, leia o título e os eixos para saber o que está sendo medido.',
    oralQuestion: 'Por que precisamos observar a escala do eixo vertical antes de comparar duas barras?',
    oralAnswer: 'Para saber quanto cada marcação vale (de 1 em 1, de 10 em 10, etc.).',
    classicErrors: ['Comparar apenas pela altura visual sem ler a escala', 'Esquecer de somar todas as categorias ao buscar o total'],
    howToHelp: 'Peça para a criança criar uma tabelinha com os livros lidos no mês e desenhar as barras.',
    whenToSeekHelp: 'Se houver erro ao cruzar linha e coluna em tabelas simples.',
    samplePrompts: [
      { prompt: 'Num gráfico de barras: Segunda=12 livros, Terça=18 livros, Quarta=10 livros. Qual foi o total?', options: { A: '30', B: '40', C: '28' }, correct: 'B', contextualized: true },
      { prompt: 'Na mesma pesquisa (Segunda=12, Terça=18), quantos livros a mais foram lidos na Terça?', options: { A: '6 livros', B: '8 livros', C: '30 livros' }, correct: 'A', contextualized: true },
      { prompt: 'Qual elemento do gráfico informa o significado de cada barra ou cor?', options: { A: 'Legenda e rótulos dos eixos', B: 'Margem da folha', C: 'Número da página' }, correct: 'A', contextualized: false },
      { prompt: 'Em uma votação: Futebol=15, Natação=9, Ciclismo=6. Qual esporte ficou com metade dos votos ao todo?', options: { A: 'Futebol (15 de 30)', B: 'Natação (9 de 30)', C: 'Ciclismo (6 de 30)' }, correct: 'A', contextualized: true },
      { prompt: 'Para comparar quantidades entre categorias diferentes, qual gráfico é mais comum?', options: { A: 'Gráfico de colunas/barras', B: 'Mapa político', C: 'Receita culinária' }, correct: 'A', contextualized: false },
    ],
  },
];

const PILOT_EDGES: readonly [string, string, 'HARD' | 'SOFT'][] = [
  ['PORT.EF01.ALF.FONEMAS', 'PORT.EF01.ALF.DECOD', 'HARD'],
  ['PORT.EF01.ALF.DECOD', 'PORT.EF02.LEIT.FLUENCIA', 'HARD'],
  ['PORT.EF02.LEIT.FLUENCIA', 'PORT.EF03.LEIT.INFERENCIA', 'HARD'],
  ['PORT.EF02.LEIT.FLUENCIA', 'PORT.EF03.GRAM.PONTUACAO', 'SOFT'],
  ['PORT.EF03.LEIT.INFERENCIA', 'PORT.EF04.LEIT.CAUSA_EFEITO', 'HARD'],
  ['PORT.EF04.LEIT.CAUSA_EFEITO', 'PORT.EF05.LEIT.IDEIA_CENTRAL', 'SOFT'],
  ['PORT.EF03.LEIT.INFERENCIA', 'PORT.EF05.LEIT.IDEIA_CENTRAL', 'HARD'],
  ['PORT.EF02.PROD.FRASES', 'PORT.EF04.PROD.NARRATIVA', 'HARD'],
  ['PORT.EF04.PROD.NARRATIVA', 'PORT.EF05.PROD.ARGUMENTO', 'HARD'],
  ['MAT.EF01.NUM.CONTAGEM', 'MAT.EF01.NUM.ADICAO', 'HARD'],
  ['MAT.EF01.NUM.ADICAO', 'MAT.EF02.NUM.VALOR_POS', 'HARD'],
  ['MAT.EF02.NUM.VALOR_POS', 'MAT.EF02.NUM.SUBTRACAO', 'HARD'],
  ['MAT.EF02.NUM.VALOR_POS', 'MAT.EF03.NUM.MULT', 'HARD'],
  ['MAT.EF03.NUM.MULT', 'MAT.EF04.NUM.DIVISAO', 'HARD'],
  ['MAT.EF04.NUM.DIVISAO', 'MAT.EF05.NUM.FRACOES', 'HARD'],
  // Arestas cruzadas Português -> Matemática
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
  itemsInserted: number;
  mediationCardsInserted: number;
  fluencyTextsInserted: number;
  materialsInserted: number;
}

export interface SeedPilotOptions {
  includeRing2?: boolean;
}

/**
 * Seeds a published pilot Ring 1 curriculum (Portuguese & Math, 1st–9th grade,
 * >=2 skills per grade per subject, >=5 items in >=2 formats per skill,
 * mediation cards per skill, and calibrated fluency texts).
 * When `options.includeRing2` is true, also seeds the 8 Ring 2 disciplines
 * and SOFT cross-ring edges.
 */
export async function seedPilotRing1Curriculum(
  db: SqlExecutor,
  semver = '1.0.0',
  options: SeedPilotOptions = {},
): Promise<SeedPilotResult> {
  const allSkills: readonly PilotSkillSeed[] = options.includeRing2
    ? [...PILOT_SKILLS, ...EF2_SKILLS, ...RING2_SKILLS]
    : [...PILOT_SKILLS, ...EF2_SKILLS];
  const allEdges: readonly [string, string, 'HARD' | 'SOFT'][] = options.includeRing2
    ? [...PILOT_EDGES, ...EF2_EDGES, ...RING2_CROSS_EDGES]
    : [...PILOT_EDGES, ...EF2_EDGES];

  return runInTransaction(db, async (tx) => {
    const cvIns = await tx.query<{ id: string }>(
      `INSERT INTO curriculum_versions (semver, status)
       VALUES ($1, 'DRAFT')
       RETURNING id`,
      [semver],
    );
    const cvId = cvIns.rows[0]!.id;

    const skillIdByKey = new Map<string, string>();
    for (const sk of allSkills) {
      const skIns = await tx.query<{ id: string }>(
        `INSERT INTO skills (
           curriculum_version_id, skill_key, subject, default_ring, axis,
           bncc_codes, target_grade, cognitive_level, is_milestone,
           centrality_score, base_duration_sec_by_age
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         RETURNING id`,
        [
          cvId,
          sk.skillKey,
          sk.subject,
          sk.defaultRing ?? 'RING_1',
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

    for (const [srcKey, dstKey, edgeType] of allEdges) {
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

    let itemsInserted = 0;
    let mediationCardsInserted = 0;

    for (const sk of allSkills) {
      const safePrefix = sk.skillKey.replace(/[^A-Za-z0-9_.-]/g, '_');

      for (let i = 0; i < sk.samplePrompts.length; i += 1) {
        const sample = sk.samplePrompts[i]!;
        const itemKey = `ITM.${safePrefix}.${i + 1}`;
        const format = i % 2 === 0 ? 'MCQ' : 'WORD';
        const contentObj = {
          prompt: sample.prompt,
          options: sample.options,
        };
        const contentJson = JSON.stringify(contentObj);
        const contentHash = createHash('sha256').update(contentJson, 'utf8').digest();

        await tx.query(
          `INSERT INTO items (
             item_key, item_revision, skill_key, valid_from_version_id,
             allowed_contexts, format, is_contextualized, content,
             content_hash, expected_duration_ms_by_age, review_status
           ) VALUES (
             $1, 1, $2, $3,
             ARRAY['DIAGNOSTIC','PRACTICE','CHECKPOINT','REVIEW','SIMULATION']::assessment_context_enum[],
             $4, $5, $6::jsonb, $7, '{"default": 30000}'::jsonb, 'DRAFT'
           )`,
          [itemKey, sk.skillKey, cvId, format, sample.contextualized, contentJson, contentHash],
        );

        for (const optKey of ['A', 'B', 'C'] as const) {
          const isCorrect = optKey === sample.correct;
          await tx.query(
            `INSERT INTO item_options (
               item_key, item_revision, option_key, is_correct, misconception_code, feedback_text
             ) VALUES ($1, 1, $2, $3, $4, $5)`,
            [
              itemKey,
              optKey,
              isCorrect,
              isCorrect ? null : 'CONCEPT_ERR',
              isCorrect ? 'Excelente raciocínio!' : 'Releia com atenção e tente novamente.',
            ],
          );
        }

        await tx.query(
          `UPDATE items SET review_status = 'PUBLISHED' WHERE item_key = $1 AND item_revision = 1`,
          [itemKey],
        );
        itemsInserted += 1;
      }

      const unitKey = `U_${safePrefix.replaceAll('.', '_')}`;
      await tx.query(
        `INSERT INTO mediation_cards (
           curriculum_version_id, unit_key, skill_key, what_to_master,
           three_minute_summary, oral_check_questions, classic_errors_and_rote_signs,
           how_to_help_without_giving_answer, when_to_seek_help,
           autonomous_student_mode, review_status
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, 'PUBLISHED')`,
        [
          cvId,
          unitKey,
          sk.skillKey,
          sk.whatToMaster,
          sk.threeMinuteSummary,
          JSON.stringify([{ question: sk.oralQuestion, expectedAnswer: sk.oralAnswer }]),
          JSON.stringify(sk.classicErrors),
          sk.howToHelp,
          sk.whenToSeekHelp,
          Boolean(sk.autonomousStudentMode),
        ],
      );
      mediationCardsInserted += 1;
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

    const materialsInserted = await seedLearningMaterialsForCurriculum(tx, cvId, allSkills);

    return {
      curriculumVersionId: cvId,
      semver,
      skillsInserted: allSkills.length,
      edgesInserted: allEdges.length,
      itemsInserted,
      mediationCardsInserted,
      fluencyTextsInserted: PILOT_FLUENCY_TEXTS.length,
      materialsInserted,
    };
  });
}
