-- ============================================================================
-- BÚSSOLA ACADÊMICA — CAMADA PEDAGÓGICA DO MVP (CARTÕES E FLUÊNCIA PCPM)
-- ============================================================================
BEGIN;

CREATE TABLE mediation_cards (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curriculum_version_id           uuid NOT NULL REFERENCES curriculum_versions(id),
  unit_key                        text NOT NULL CHECK (char_length(btrim(unit_key)) > 0),
  skill_key                       text NULL,
  what_to_master                  text NOT NULL,
  three_minute_summary            text NOT NULL,
  oral_check_questions            jsonb NOT NULL DEFAULT '[]'
                                  CHECK (jsonb_typeof(oral_check_questions) = 'array'),
  classic_errors_and_rote_signs   jsonb NOT NULL DEFAULT '[]'
                                  CHECK (jsonb_typeof(classic_errors_and_rote_signs) = 'array'),
  how_to_help_without_giving_answer text NOT NULL,
  when_to_seek_help               text NOT NULL,
  autonomous_student_mode         boolean NOT NULL DEFAULT false,
  review_status                   item_review_status_enum NOT NULL DEFAULT 'DRAFT',
  created_at                      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (curriculum_version_id, skill_key)
    REFERENCES skills (curriculum_version_id, skill_key)
);

CREATE UNIQUE INDEX ux_mediation_cards_scope
  ON mediation_cards (curriculum_version_id, unit_key, COALESCE(skill_key, ''));

CREATE INDEX idx_mediation_cards_skill
  ON mediation_cards (curriculum_version_id, skill_key)
  WHERE skill_key IS NOT NULL;

CREATE TABLE fluency_texts (
  text_key              text PRIMARY KEY CHECK (text_key ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$'),
  target_grade          smallint NOT NULL CHECK (target_grade BETWEEN 1 AND 5),
  title                 text NOT NULL,
  body                  text NOT NULL,
  word_count            integer NOT NULL CHECK (word_count > 0),
  expected_wcpm_min     integer NOT NULL CHECK (expected_wcpm_min > 0),
  expected_wcpm_target  integer NOT NULL CHECK (expected_wcpm_target >= expected_wcpm_min),
  created_at            timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON mediation_cards, fluency_texts TO bussola_app, bussola_projector;

COMMIT;
