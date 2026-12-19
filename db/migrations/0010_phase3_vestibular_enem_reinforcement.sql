-- ============================================================================
-- BÚSSOLA ACADÊMICA — FASE 3: VESTIBULAR/SISU, REDAÇÃO C1–C5 E REFORÇO
-- ============================================================================
BEGIN;

CREATE TABLE exam_profiles (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id      uuid NOT NULL REFERENCES families(id),
  student_id     uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  exam_name      text NOT NULL CHECK (char_length(btrim(exam_name)) BETWEEN 2 AND 120),
  course_name    text NOT NULL CHECK (char_length(btrim(course_name)) BETWEEN 2 AND 120),
  weights        jsonb NOT NULL CHECK (jsonb_typeof(weights) = 'object'),
  target_cutoff  integer NULL CHECK (target_cutoff IS NULL OR target_cutoff BETWEEN 300 AND 1000),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_exam_profiles_student ON exam_profiles (student_id, created_at DESC);

ALTER TABLE exam_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_exam_profiles_isolation ON exam_profiles
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

CREATE TABLE enem_essay_evaluations (
  id                            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id                     uuid NOT NULL REFERENCES families(id),
  student_id                    uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  submission_id                 uuid NULL REFERENCES writing_submissions(id) ON DELETE SET NULL,
  essay_text                    text NOT NULL CHECK (char_length(btrim(essay_text)) >= 50),
  assisted_scores               jsonb NOT NULL CHECK (jsonb_typeof(assisted_scores) = 'object'),
  assisted_total                integer NOT NULL CHECK (assisted_total BETWEEN 0 AND 1000),
  assisted_feedback             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(assisted_feedback) = 'array'),
  human_scores                  jsonb NULL CHECK (human_scores IS NULL OR jsonb_typeof(human_scores) = 'object'),
  human_total                   integer NULL CHECK (human_total IS NULL OR human_total BETWEEN 0 AND 1000),
  human_reviewed_by_account_id  uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
  discrepancy_flagged           boolean NOT NULL DEFAULT false,
  created_at                    timestamptz NOT NULL DEFAULT now(),
  reviewed_at                   timestamptz NULL
);

CREATE INDEX idx_enem_essays_student ON enem_essay_evaluations (student_id, created_at DESC);

ALTER TABLE enem_essay_evaluations ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_enem_essays_isolation ON enem_essay_evaluations
  USING (app_rls_bypass() OR family_id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON exam_profiles, enem_essay_evaluations TO bussola_app;
GRANT SELECT ON exam_profiles, enem_essay_evaluations TO bussola_projector;

COMMIT;
