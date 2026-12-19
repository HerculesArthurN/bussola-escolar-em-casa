-- ============================================================================
-- BÚSSOLA ACADÊMICA — FASE 2: ANEL 2, ANEL 3, SIMULADOS E TUTOR CONVIDADO
-- ============================================================================
BEGIN;

-- 1. Expandir minor_access_audit_log.actor_role para incluir TUTOR
ALTER TABLE minor_access_audit_log
  DROP CONSTRAINT IF EXISTS minor_access_audit_log_actor_role_check;
ALTER TABLE minor_access_audit_log
  ADD CONSTRAINT minor_access_audit_log_actor_role_check
  CHECK (actor_role IN ('PRIMARY','SECONDARY','CHILD','TUTOR','SYSTEM'));

-- 2. Expandir learning_materials.subject para incluir disciplinas do Anel 2
ALTER TABLE learning_materials
  DROP CONSTRAINT IF EXISTS learning_materials_subject_check;
ALTER TABLE learning_materials
  ADD CONSTRAINT learning_materials_subject_check
  CHECK (subject IN (
    'PORTUGUES','MATEMATICA','GERAL',
    'FISICA','QUIMICA','BIOLOGIA','HISTORIA','GEOGRAFIA',
    'FILOSOFIA','SOCIOLOGIA','INGLES'
  ));

-- 3. Anel 3 — Projetos & Interesses Livres (G1 = 0 alertas, sem impacto no IDB)
CREATE TABLE ring3_projects (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id    uuid NOT NULL REFERENCES families(id),
  student_id   uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 120),
  category     text NOT NULL CHECK (category IN (
                 'ARTS','MUSIC','SPORTS','MAKER','LANGUAGES','VALUES','NATURE','OTHER'
               )),
  description  text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','PAUSED')),
  log_entries  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(log_entries) = 'array'),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ring3_projects_student ON ring3_projects (student_id, created_at DESC);

ALTER TABLE ring3_projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_ring3_projects_isolation ON ring3_projects
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

-- 4. Simulados Cronometrados & Análise de Erro
CREATE TABLE simulation_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id        uuid NOT NULL REFERENCES families(id),
  student_id       uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  title            text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 160),
  subjects         text[] NOT NULL CHECK (cardinality(subjects) > 0),
  item_keys        text[] NOT NULL DEFAULT '{}',
  time_limit_sec   integer NOT NULL CHECK (time_limit_sec BETWEEN 60 AND 21600),
  elapsed_sec      integer NULL CHECK (elapsed_sec IS NULL OR elapsed_sec >= 0),
  status           text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  total_items      integer NOT NULL CHECK (total_items > 0),
  correct_count    integer NULL CHECK (correct_count IS NULL OR correct_count >= 0),
  coherence_index  double precision NULL CHECK (coherence_index IS NULL OR coherence_index BETWEEN 0 AND 1),
  error_breakdown  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(error_breakdown) = 'object'),
  started_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz NULL
);

CREATE INDEX idx_simulation_runs_student ON simulation_runs (student_id, started_at DESC);

ALTER TABLE simulation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_simulation_runs_isolation ON simulation_runs
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

CREATE TABLE simulation_answers (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  simulation_id            uuid NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
  family_id                uuid NOT NULL REFERENCES families(id),
  item_key                 text NOT NULL,
  skill_key                text NOT NULL,
  subject                  text NOT NULL,
  chosen_option            text NULL,
  correct_option           text NOT NULL,
  is_correct               boolean NOT NULL,
  response_time_ms         integer NOT NULL CHECK (response_time_ms >= 0),
  error_category           text NULL CHECK (error_category IS NULL OR error_category IN (
                             'CONCEPT_GAP',
                             'READING_MISINTERPRETATION',
                             'CALCULATION_SLIP',
                             'TIME_PRESSURE',
                             'GUESS'
                           )),
  error_confirmed_by_user  boolean NOT NULL DEFAULT false
);

CREATE INDEX idx_simulation_answers_sim ON simulation_answers (simulation_id);

ALTER TABLE simulation_answers ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_simulation_answers_isolation ON simulation_answers
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

-- 5. Permissões
GRANT SELECT, INSERT, UPDATE, DELETE ON ring3_projects, simulation_runs, simulation_answers TO bussola_app;
GRANT SELECT ON ring3_projects, simulation_runs, simulation_answers TO bussola_projector;

COMMIT;
