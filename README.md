# Bússola Acadêmica

Plataforma modular em TypeScript para acompanhamento pedagógico, avaliação de domínio por habilidades e planejamento de estudos.

## Visão Geral

O projeto organiza o núcleo de domínio, projeção de estado, planejamento de rotina e camada de API para acompanhar o progresso de estudantes ao longo de trilhas curriculares baseadas em habilidades e pré-requisitos.

## Principais Funcionalidades

- **Motor de Domínio (`packages/domain-engine`):** Avaliação de tentativas e evidências, cálculo de estados de domínio por habilidade, controle de pré-requisitos, migração curricular e métricas de progresso.
- **Projetor de Estado (`packages/projector`):** Processamento de eventos e atualização consistente das projeções de acompanhamento em banco relacional.
- **Planejador de Estudos (`packages/planner`):** Agendamento semanal de sessões, calendário, ajustes manuais e organização da carga de estudos.
- **Pedagogia & Biblioteca (`packages/pedagogy`):** Anel 1 (1º–9º ano, 36 habilidades) + Anel 2 (8 disciplinas, 8 habilidades e arestas `SOFT`), **54 materiais didáticos oficiais** (+ acervo familiar), Mapa de Marcos, Fluência Leitora (PCPM), Redação Argumentativa (6º–9º), Projetos Livres (Anel 3), Simulados Cronometrados, Pesos SiSU/Vestibulares, Redação ENEM (C1–C5) e Lista Adaptativa de Reforço.
- **Relatórios (`packages/reports`):** Geração de snapshot HTML imutável do Portfólio Familiar com digest SHA-256.
- **Camada de API (`packages/api`):** Endpoints REST `/v1` com adaptador PostgreSQL gerenciado (`DATABASE_URL` / `pg.Pool`) + RLS por `family_id`, autenticação JWT HS256, PIN infantil com lockout, conta de Tutor Convidado com revogação imediata, exclusão LGPD com crypto-shredding KMS, telemetria (§9.4) e auditoria de acesso a menores (RNF-02).
- **Interface Web (`apps/web`):** Aplicação vanilla JS com **5 abas principais** (*Início*, *Trilha de Estudo* com aula em 3 passos + Caderno de Aula + flashcard + áudio `pt-BR`, *Biblioteca*, *Rotina & Plano* e *Mais Recursos* com **5 sub-abas**), títulos humanos em todo o app, modos de acessibilidade RNF-06 (Dislexia, Alto Contraste, Foco), fila offline em IndexedDB e **Service Worker v3** (cache offline de aulas e biblioteca).
- **Migrações de Banco de Dados (`db/migrations`):** 11 migrações SQL versionadas (`0001`–`0011`, incluindo `0011_lesson_notebook_and_reading_progress.sql`) com RLS, partições `HASH` e testes automatizados.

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

3. **Execução em produção (Docker + PostgreSQL 16):** copie `.env.example` para `.env`, ajuste `POSTGRES_PASSWORD` e `JWT_SECRET`, e execute:
   ```bash
   docker compose up --build
   ```
   Em desenvolvimento local sem `DATABASE_URL`, o servidor usa PGlite automaticamente sem variáveis obrigatórias.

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
| `pnpm run test:prod` | Adaptador Postgres, RLS, JWT, PIN infantil, KMS/LGPD e telemetria §9.4 |
| `pnpm run test:phase15` | Anel 1 (6º–9º ano) e redação argumentativa com rubrica |
| `pnpm run test:materials` | Biblioteca Didática, filtros, RBAC infantil e RLS familiar |
| `pnpm run test:phase2` | Anel 2, Anel 3, simulados cronometrados e tutor convidado |
| `pnpm run test:phase3` | Pesos SiSU, estimativa de faixa, ENEM C1–C5 e reforço adaptativo |
| `pnpm test` | Executa `typecheck` e todas as 13 suítes de teste em sequência |

### Principais Rotas da API (`/v1`)

- `POST /v1/families` e `GET /v1/families/:id` — Cadastro multi-filhos com consentimento LGPD/ECA e consulta familiar
- `POST /v1/sync/events` e `GET /v1/sync/state` — Ingestão idempotente de lotes offline e projeção autoritativa
- `GET /v1/families/:id/dashboard` — Painel semanal "Sem Ruído" (IDB, consistência, ações e mediação compartilhada)
- `GET /v1/families/:id/plan`, `POST /v1/families/:id/calendar-events` e `POST /v1/families/:id/plan-runs/:runId/resolve` — Plano ativo, folgas neutras e resolução de inviabilidade
- `GET /v1/students/:id/skills`, `GET /v1/students/:id/lessons/:skillKey`, `PUT /v1/students/:id/lessons/:skillKey/note`, `GET /v1/students/:id/next-items` e `POST /v1/students/:id/gating-overrides` — Trilha guiada, aula didática completa, caderno/progresso de leitura, próximos itens e liberação manual
- `GET /v1/students/:id/milestones`, `GET /v1/students/:id/fluency` e `GET /v1/curriculum/:versionId/mediation-cards/:skillKey` — Marcos, fluência PCPM e cartões de mediação
- `GET/POST /v1/students/:id/reports` e `POST /v1/families/:id/alerts/:alertId/ack` — Snapshots de portfólio e reconhecimento de alertas
- `POST /v1/auth/token`, `POST /v1/auth/child-pin`, `POST /v1/auth/tutor-token`, `POST /v1/students/:id/pin` e `DELETE /v1/students/:id` — Auth JWT/PIN/Tutor e exclusão LGPD + KMS
- `POST /v1/telemetry/events` e `GET /v1/families/:id/telemetry/summary` — Telemetria (§9.4)
- `GET/POST /v1/materials` e `DELETE /v1/materials/:id` — Biblioteca & Materiais de Apoio
- `GET /v1/pedagogy/writing-prompts`, `GET/POST /v1/students/:id/writing-submissions` e `POST .../evaluate` — Redação Argumentativa (6º–9º)
- `GET/POST /v1/students/:id/ring3-projects`, `GET/POST /v1/students/:id/simulations` e `GET/POST /v1/students/:id/tutors` — Fase 2
- `GET /v1/vestibular/presets`, `GET/POST /v1/students/:id/exam-profiles`, `GET /v1/students/:id/exam-estimate`, `GET/POST /v1/students/:id/enem-essays` e `GET /v1/students/:id/reinforcement-list` — Fase 3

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
