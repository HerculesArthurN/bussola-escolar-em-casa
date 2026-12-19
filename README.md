# Bússola Acadêmica

Plataforma modular em TypeScript para acompanhamento pedagógico, avaliação de domínio por habilidades e planejamento de estudos.

## Visão Geral

O projeto organiza o núcleo de domínio, projeção de estado, planejamento de rotina e camada de API para acompanhar o progresso de estudantes ao longo de trilhas curriculares baseadas em habilidades e pré-requisitos.

## Principais Funcionalidades

- **Motor de Domínio (`packages/domain-engine`):** Avaliação de tentativas e evidências, cálculo de estados de domínio por habilidade, controle de pré-requisitos, migração curricular e métricas de progresso.
- **Projetor de Estado (`packages/projector`):** Processamento de eventos e atualização consistente das projeções de acompanhamento em banco relacional.
- **Planejador de Estudos (`packages/planner`):** Agendamento semanal de sessões, calendário, ajustes manuais e organização da carga de estudos.
- **Pedagogia (`packages/pedagogy`):** Seed piloto do Anel 1 (20 habilidades de Português e Matemática do 1º–5º ano, 100 itens publicados e 20 cartões de mediação), Mapa de Marcos e Fluência Leitora (PCPM).
- **Relatórios (`packages/reports`):** Geração de snapshot HTML imutável do Portfólio Familiar com digest SHA-256.
- **Camada de API (`packages/api`):** Endpoints para onboarding familiar com consentimento, sincronização offline-first, trilha/itens, overrides manuais, calendário/planos, alertas e painel parental.
- **Interface Web (`apps/web`):** Aplicação vanilla JS com 6 abas (Painel Semanal, Estudar, Plano, Marcos & Mediação, Fluência PCPM e Cadastro), fila offline em IndexedDB (`offline-queue.js`), Service Worker (`sw.js`) e exportação de portfólio/PDF via `@media print`.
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
| `pnpm run dev` | Inicia o servidor local em `http://127.0.0.1:3000` com PGlite e dados demo |
| `pnpm run typecheck` | Executa a verificação de tipos com `tsc --noEmit` |
| `pnpm run test:db` | Executa os testes de banco de dados e migrações |
| `pnpm run test:domain` | Executa os testes do motor de domínio |
| `pnpm run test:projector` | Executa os testes do projetor de eventos |
| `pnpm run test:planner` | Executa os testes do planejador de estudos |
| `pnpm run test:api` | Executa os testes da camada de API, guardrails e dashboard |
| `pnpm run test:flows` | Executa os testes dos fluxos de onboarding, trilha, override e calendário |
| `pnpm run test:pedagogy` | Executa os testes do seed Anel 1, marcos, mediação e fluência PCPM |
| `pnpm run test:reports` | Executa os testes de geração de portfólio imutável |
| `pnpm test` | Executa `typecheck` e todas as suítes de teste em sequência |

### Principais Rotas da API (`/v1`)

- `POST /v1/families` e `GET /v1/families/:id` — Cadastro multi-filhos com consentimento LGPD/ECA e consulta familiar
- `POST /v1/sync/events` e `GET /v1/sync/state` — Ingestão idempotente de lotes offline e projeção autoritativa
- `GET /v1/families/:id/dashboard` — Painel semanal "Sem Ruído" (IDB, consistência, ações e mediação compartilhada)
- `GET /v1/families/:id/plan`, `POST /v1/families/:id/calendar-events` e `POST /v1/families/:id/plan-runs/:runId/resolve` — Plano ativo, folgas neutras e resolução de inviabilidade
- `GET /v1/students/:id/skills`, `GET /v1/students/:id/next-items` e `POST /v1/students/:id/gating-overrides` — Trilha, próximos itens e liberação manual
- `GET /v1/students/:id/milestones`, `GET /v1/students/:id/fluency` e `GET /v1/curriculum/:versionId/mediation-cards/:skillKey` — Marcos, fluência PCPM e cartões de mediação
- `GET/POST /v1/students/:id/reports` e `POST /v1/families/:id/alerts/:alertId/ack` — Snapshots de portfólio e reconhecimento de alertas

## Estrutura do Projeto

```text
.
├── apps/
│   └── web/               # Interface web vanilla JS, fila offline IndexedDB e Service Worker
├── db/
│   ├── migrations/        # Scripts SQL de definição e evolução do esquema
│   └── tests/             # Testes automatizados da camada de banco
├── packages/
│   ├── api/               # Servidor HTTP, onboarding, sincronização, trilha e dashboard
│   ├── domain-engine/     # Motor puro de avaliação, domínio, pré-requisitos e métricas
│   ├── pedagogy/          # Seed piloto Anel 1, marcos, mediação e fluência PCPM
│   ├── planner/           # Agendador, calendário e serviço de planejamento
│   ├── projector/         # Projeção de eventos e persistência derivada
│   └── reports/           # Gerador de portfólio HTML imutável (SHA-256)
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
└── README.md
```

## Documentação

- [Status Atual do Projeto](docs/status-atual.md) — Registro consolidado do estágio atual (Dezembro/2026), módulos prontos e próximos passos para produção.
- [PRD v1.1](docs/PRD-v1.1.md) — Auditoria multiagente da v1.0 e especificação completa de produto.
- [Arquitetura de Dados v1.1](docs/arquitetura-dados-v1.1.md) — Separação fatos/projeções, ingest offline-first e máquina de estados.
- [Backlog MVP (Fase 1)](docs/backlog-mvp-fase1.md) — Épicos, histórias de usuário e critérios de aceite com status atualizado.

## Licença

Uso privado/proprietário (`"private": true` em `package.json`). Consulte os mantenedores do projeto antes de redistribuir ou publicar sob outra licença.
