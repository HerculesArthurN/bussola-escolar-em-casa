-- ============================================================================
-- BÚSSOLA ACADÊMICA — OUTBOX DE ALERTAS PARENTAIS E GUARDRAILS (v1.1)
-- ============================================================================
BEGIN;

ALTER TABLE domain_effects
  ADD COLUMN processed_at timestamptz NULL,
  ADD COLUMN skip_reason text NULL
    CHECK (skip_reason IS NULL OR skip_reason IN ('RING_3_EXCLUDED'));

CREATE INDEX idx_domain_effects_unprocessed
  ON domain_effects (family_id, effective_at ASC)
  WHERE processed_at IS NULL;

CREATE TABLE parental_alerts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effect_id           uuid NOT NULL UNIQUE REFERENCES domain_effects(id) ON DELETE CASCADE,
  family_id           uuid NOT NULL REFERENCES families(id),
  student_id          uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  skill_key           text NOT NULL,
  ring                ring_enum NOT NULL CHECK (ring IN ('RING_1', 'RING_2')),
  severity            text NOT NULL CHECK (severity IN ('RED', 'AMBER')),
  delivery_channel    text NOT NULL CHECK (delivery_channel IN ('IMMEDIATE', 'WEEKLY_DIGEST')),
  week_start_date     date NOT NULL,
  title               text NOT NULL,
  recommended_action  text NOT NULL,
  effective_at        timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  acknowledged_at     timestamptz NULL,
  CHECK (ring <> 'RING_2' OR severity = 'AMBER')
);

CREATE INDEX idx_parental_alerts_student_week
  ON parental_alerts (student_id, week_start_date, delivery_channel);

CREATE INDEX idx_parental_alerts_family_active
  ON parental_alerts (family_id, created_at DESC)
  WHERE acknowledged_at IS NULL;

GRANT SELECT, UPDATE (acknowledged_at) ON parental_alerts TO bussola_app;
GRANT SELECT, INSERT ON parental_alerts TO bussola_projector;
GRANT UPDATE (processed_at, skip_reason) ON domain_effects TO bussola_projector;

COMMIT;
