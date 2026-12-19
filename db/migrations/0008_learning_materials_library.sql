-- ============================================================================
-- BÚSSOLA ACADÊMICA — BIBLIOTECA E MATERIAIS DE APOIO DIDÁTICO
-- (Alunos, Pais e Professores/Tutores — catálogo global + acervo familiar)
-- ============================================================================
BEGIN;

CREATE TABLE learning_materials (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curriculum_version_id  uuid NULL REFERENCES curriculum_versions(id),
  family_id              uuid NULL REFERENCES families(id),
  skill_key              text NULL,
  subject                text NOT NULL CHECK (subject IN ('PORTUGUES','MATEMATICA','GERAL')),
  target_grade           smallint NULL CHECK (target_grade IS NULL OR target_grade BETWEEN 1 AND 13),
  audience               text NOT NULL CHECK (audience IN ('STUDENT','PARENT','TEACHER','ALL')),
  material_type          text NOT NULL CHECK (material_type IN (
                           'STUDY_GUIDE',
                           'READING_TEXT',
                           'WORKED_EXAMPLES',
                           'PARENT_GUIDE',
                           'TEACHER_PLAN',
                           'EXTERNAL_LINK',
                           'BOOK_RECOMMENDATION'
                         )),
  title                  text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 160),
  summary                text NOT NULL CHECK (char_length(btrim(summary)) > 0),
  body_markdown          text NOT NULL CHECK (char_length(btrim(body_markdown)) > 0),
  external_url           text NULL CHECK (external_url IS NULL OR external_url ~ '^https?://'),
  estimated_minutes      integer NOT NULL DEFAULT 10 CHECK (estimated_minutes BETWEEN 1 AND 240),
  tags                   text[] NOT NULL DEFAULT '{}',
  review_status          item_review_status_enum NOT NULL DEFAULT 'PUBLISHED',
  created_by_account_id  uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_learning_materials_lookup
  ON learning_materials (review_status, subject, target_grade, audience);

CREATE INDEX idx_learning_materials_skill
  ON learning_materials (skill_key)
  WHERE skill_key IS NOT NULL;

CREATE INDEX idx_learning_materials_family
  ON learning_materials (family_id)
  WHERE family_id IS NOT NULL;

CREATE UNIQUE INDEX ux_learning_materials_global_scope
  ON learning_materials (COALESCE(skill_key, ''), title)
  WHERE family_id IS NULL;

ALTER TABLE learning_materials ENABLE ROW LEVEL SECURITY;

CREATE POLICY rls_learning_materials_select ON learning_materials
  FOR SELECT USING (
    app_rls_bypass()
    OR family_id IS NULL
    OR family_id = app_current_family_id()
  );

CREATE POLICY rls_learning_materials_insert ON learning_materials
  FOR INSERT WITH CHECK (
    app_rls_bypass()
    OR family_id = app_current_family_id()
  );

CREATE POLICY rls_learning_materials_update ON learning_materials
  FOR UPDATE USING (
    app_rls_bypass()
    OR family_id = app_current_family_id()
  )
  WITH CHECK (
    app_rls_bypass()
    OR family_id = app_current_family_id()
  );

CREATE POLICY rls_learning_materials_delete ON learning_materials
  FOR DELETE USING (
    app_rls_bypass()
    OR family_id = app_current_family_id()
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON learning_materials TO bussola_app;
GRANT SELECT ON learning_materials TO bussola_projector;

COMMIT;
