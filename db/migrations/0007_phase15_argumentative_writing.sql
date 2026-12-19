-- ============================================================================
-- BÚSSOLA ACADÊMICA — FASE 1.5: PRODUÇÃO TEXTUAL ARGUMENTATIVA (6º–9º ANO)
-- ============================================================================
BEGIN;

CREATE TABLE writing_submissions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id                uuid NOT NULL REFERENCES families(id),
  student_id               uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  skill_key                text NOT NULL,
  prompt_title             text NOT NULL CHECK (char_length(btrim(prompt_title)) > 0),
  prompt_statement         text NOT NULL CHECK (char_length(btrim(prompt_statement)) > 0),
  draft_text               text NOT NULL CHECK (char_length(btrim(draft_text)) >= 20),
  word_count               integer NOT NULL CHECK (word_count > 0),
  status                   text NOT NULL DEFAULT 'SUBMITTED'
                           CHECK (status IN ('SUBMITTED','EVALUATED','REVISION_REQUESTED')),
  rubric_scores            jsonb NULL
                           CHECK (rubric_scores IS NULL OR jsonb_typeof(rubric_scores) = 'object'),
  total_score              integer NULL
                           CHECK (total_score IS NULL OR total_score BETWEEN 0 AND 20),
  feedback_summary         text NULL,
  evaluated_by_account_id  uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
  submitted_at             timestamptz NOT NULL DEFAULT now(),
  evaluated_at             timestamptz NULL
);

CREATE INDEX idx_writing_submissions_student_time
  ON writing_submissions (student_id, submitted_at DESC);

ALTER TABLE writing_submissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY rls_writing_submissions_isolation ON writing_submissions
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

GRANT SELECT, INSERT, UPDATE ON writing_submissions TO bussola_app;
GRANT SELECT ON writing_submissions TO bussola_projector;

COMMIT;
