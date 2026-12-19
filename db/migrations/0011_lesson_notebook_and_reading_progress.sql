-- ============================================================================
-- BÚSSOLA ACADÊMICA — CADERNO DE ESTUDO E PROGRESSO DE LEITURA POR AULA
-- ============================================================================
BEGIN;

CREATE TABLE student_lesson_notes (
  student_id        uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  skill_key         text NOT NULL,
  family_id         uuid NOT NULL REFERENCES families(id),
  lesson_completed  boolean NOT NULL DEFAULT false,
  completed_at      timestamptz NULL,
  note_text         text NOT NULL DEFAULT '',
  questions_text    text NOT NULL DEFAULT '',
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, skill_key)
);

CREATE INDEX idx_student_lesson_notes_family ON student_lesson_notes (family_id, updated_at DESC);

ALTER TABLE student_lesson_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY rls_student_lesson_notes_isolation ON student_lesson_notes
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON student_lesson_notes TO bussola_app;
GRANT SELECT ON student_lesson_notes TO bussola_projector;

COMMIT;
