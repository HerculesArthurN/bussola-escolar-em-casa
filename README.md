# Bússola Acadêmica

Plataforma modular em TypeScript para acompanhamento pedagógico, avaliação de domínio por habilidades e planejamento de estudos.

## Visão Geral

O projeto organiza o núcleo de domínio, projeção de estado, planejamento de rotina e camada de API para acompanhar o progresso de estudantes ao longo de trilhas curriculares baseadas em habilidades e pré-requisitos.

## Principais Funcionalidades

- **Motor de Domínio (`packages/domain-engine`):** Avaliação de tentativas e evidências, cálculo de estados de domínio por habilidade, controle de pré-requisitos, migração curricular e métricas de progresso.
- **Projetor de Estado (`packages/projector`):** Processamento de eventos e atualização consistente das projeções de acompanhamento em banco relacional.
- **Planejador de Estudos (`packages/planner`):** Agendamento semanal de sessões, calendário, ajustes manuais e organização da carga de estudos.
- **Camada de API (`packages/api`):** Endpoints para sincronização de eventos, consumo de efeitos, alertas e leitura de painéis de acompanhamento.
- **Migrações de Banco de Dados (`db/migrations`):** Esquema SQL versionado e testes automatizados de banco em ambiente local.

## Tech Stack

- **Linguagem:** TypeScript (`ES2023`, `NodeNext`, modo `strict`)
- **Runtime:** Node.js (execução nativa de TypeScript e `node:test`)
- **Gerenciador de Pacotes:** pnpm
- **Banco de Dados (testes e execução local):** PostgreSQL via `@electric-sql/pglite`

## Pré-requisitos e Instalação

### Pré-requisitos
- Node.js 24+ (ou versão compatível com suporte nativo a `node --test` e TypeScript)
- pnpm

### Passo a passo

1. Clone o repositório:
   ```bash
   git clone <URL_DO_REPOSITORIO>
   cd bussola-escolar-em-casa
   ```

2. Instale as dependências:
   ```bash
   pnpm install
   ```

3. (Opcional) Caso adicione variáveis de ambiente no futuro, copie o template `.env.example` para `.env` e preencha os valores locais. Atualmente, os testes e módulos locais executam sem variáveis de ambiente obrigatórias.

4. Execute a verificação de tipos e a suíte completa de testes:
   ```bash
   pnpm test
   ```

### Scripts Disponíveis

| Script | Descrição |
|---|---|
| `pnpm run typecheck` | Executa a verificação de tipos com `tsc --noEmit` |
| `pnpm run test:db` | Executa os testes de banco de dados e migrações |
| `pnpm run test:domain` | Executa os testes do motor de domínio |
| `pnpm run test:projector` | Executa os testes do projetor de eventos |
| `pnpm run test:planner` | Executa os testes do planejador de estudos |
| `pnpm run test:api` | Executa os testes da camada de API |
| `pnpm test` | Executa `typecheck` e todas as suítes de teste em sequência |

## Estrutura do Projeto

```text
.
├── db/
│   ├── migrations/        # Scripts SQL de definição e evolução do esquema
│   └── tests/             # Testes automatizados da camada de banco
├── packages/
│   ├── api/               # Servidor HTTP, sincronização e endpoints de dashboard
│   ├── domain-engine/     # Motor puro de avaliação, domínio, pré-requisitos e métricas
│   ├── planner/           # Agendador, calendário e serviço de planejamento
│   └── projector/         # Projeção de eventos e persistência derivada
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
└── README.md
```

## Licença

Uso privado/proprietário (`"private": true` em `package.json`). Consulte os mantenedores do projeto antes de redistribuir ou publicar sob outra licença.
