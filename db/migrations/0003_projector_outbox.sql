-- ============================================================================
-- BÚSSOLA ACADÊMICA — OUTBOX DE EFEITOS IDEMPOTENTES DO PROJETOR (v1.1)
-- ============================================================================
BEGIN;

CREATE TABLE domain_effects (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  text NOT NULL UNIQUE,
  student_id       uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  family_id        uuid NOT NULL REFERENCES families(id),
  effect_kind      text NOT NULL CHECK (effect_kind IN (
                     'RED_ALERT_DETOUR_ESCALATED',
                     'GUARDRAIL_G4_WAIVER_FAILED',
                     'TRIGGER_ROOT_CAUSE_PROBE',
                     'STATE_REVISED_AFTER_LATE_SYNC'
                   )),
  skill_key        text NOT NULL,
  payload          jsonb NOT NULL,
  effective_at     timestamptz NOT NULL,
  rules_version    text NOT NULL,
  emitted_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_domain_effects_family_time ON domain_effects (family_id, emitted_at DESC);
CREATE INDEX idx_domain_effects_student     ON domain_effects (student_id, effective_at DESC);

GRANT SELECT ON domain_effects TO bussola_app, bussola_projector;
GRANT INSERT ON domain_effects TO bussola_projector;

COMMIT;
