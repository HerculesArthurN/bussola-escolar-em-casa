-- ============================================================================
-- BÚSSOLA ACADÊMICA — PRONTIDÃO PARA PRODUÇÃO (RLS, AUTH PIN, KMS, TELEMETRIA)
-- ============================================================================
BEGIN;

-- ----------------------------------------------------------------------------
-- 1. FUNÇÕES AUXILIARES DE RLS (ROW-LEVEL SECURITY POR family_id)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_current_family_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_family_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app_rls_bypass() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.rls_bypass', true) = 'on';
$$;

-- ----------------------------------------------------------------------------
-- 2. PIN INFANTIL, TELEMETRIA (§9.4) E AUDITORIA DE ACESSO A MENORES (RNF-02)
-- ----------------------------------------------------------------------------

CREATE TABLE student_pins (
  student_id       uuid PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  family_id        uuid NOT NULL REFERENCES families(id),
  pin_hash         text NOT NULL,
  failed_attempts  integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     timestamptz NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_student_pins_family ON student_pins (family_id);

CREATE TABLE telemetry_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id    uuid NOT NULL REFERENCES families(id),
  student_id   uuid NULL REFERENCES students(id) ON DELETE SET NULL,
  account_id   uuid NULL REFERENCES accounts(id) ON DELETE SET NULL,
  event_name   text NOT NULL CHECK (event_name IN (
                 'attempt_submitted',
                 'checkpoint_completed',
                 'review_completed',
                 'mastery_state_changed',
                 'detour_started',
                 'detour_finished',
                 'plan_recalculated',
                 'plan_infeasible_option_chosen',
                 'dashboard_opened',
                 'action_clicked',
                 'alert_emitted',
                 'session_planned',
                 'session_completed',
                 'day_off_declared',
                 'oral_check_recorded',
                 'sync_completed',
                 'rum_metric'
               )),
  properties   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(properties) = 'object'),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_telemetry_family_event_time
  ON telemetry_events (family_id, event_name, occurred_at DESC);

CREATE TABLE minor_access_audit_log (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id         uuid NOT NULL,
  actor_account_id  uuid NULL,
  actor_role        text NOT NULL CHECK (actor_role IN ('PRIMARY','SECONDARY','CHILD','SYSTEM')),
  student_id        uuid NULL,
  action            text NOT NULL,
  route             text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_minor_access_family_time
  ON minor_access_audit_log (family_id, created_at DESC);

CREATE TRIGGER trg_minor_access_audit_log_append_only
  BEFORE UPDATE OR DELETE ON minor_access_audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_fact_mutation();

CREATE TRIGGER trg_minor_access_audit_log_no_truncate
  BEFORE TRUNCATE ON minor_access_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_fact_mutation();

-- ----------------------------------------------------------------------------
-- 3. ROW-LEVEL SECURITY (RLS) POR family_id
--    Sem FORCE ROW LEVEL SECURITY: o owner/superuser mantém compatibilidade
--    nos testes locais e migrations; conexões com SET LOCAL ROLE bussola_app
--    (ou bussola_projector) ficam estritamente isoladas por família.
-- ----------------------------------------------------------------------------

-- 3.1 Tabela families (id = family_id)
ALTER TABLE families ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_families_isolation ON families
  USING (app_rls_bypass() OR id = app_current_family_id())
  WITH CHECK (app_rls_bypass() OR id = app_current_family_id());

-- 3.2 Tabelas com family_id direto
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'guardians',
    'students',
    'sync_batches',
    'sync_rejections',
    'calendar_events',
    'family_plan_runs',
    'domain_effects',
    'parental_alerts',
    'student_pins',
    'telemetry_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (app_rls_bypass() OR family_id = app_current_family_id()) WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id())',
      'rls_' || t || '_isolation',
      t
    );
  END LOOP;
END $$;

-- 3.3 Logs append-only de auditoria e exclusão (WITH CHECK permissivo para sistema)
ALTER TABLE erasure_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_erasure_log_select ON erasure_log
  FOR SELECT USING (app_rls_bypass() OR family_id = app_current_family_id());
CREATE POLICY rls_erasure_log_insert ON erasure_log
  FOR INSERT WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id() OR app_current_family_id() IS NULL);

ALTER TABLE minor_access_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_minor_access_audit_log_select ON minor_access_audit_log
  FOR SELECT USING (app_rls_bypass() OR family_id = app_current_family_id());
CREATE POLICY rls_minor_access_audit_log_insert ON minor_access_audit_log
  FOR INSERT WITH CHECK (app_rls_bypass() OR family_id = app_current_family_id() OR app_current_family_id() IS NULL);

-- 3.4 Tabelas escopadas por student_id
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'guardian_student_links',
    'tutor_grants',
    'consent_records',
    'student_curriculum_assignments',
    'assessment_events',
    'attempt_events',
    'oral_check_events',
    'fluency_events',
    'gating_override_events',
    'evidence_annotations',
    'assessment_results',
    'skill_mastery_states',
    'mastery_transitions',
    'gating_states',
    'detour_runs',
    'study_plans',
    'report_snapshots'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (app_rls_bypass() OR EXISTS (SELECT 1 FROM students s WHERE s.id = %I.student_id AND s.family_id = app_current_family_id())) WITH CHECK (app_rls_bypass() OR EXISTS (SELECT 1 FROM students s WHERE s.id = %I.student_id AND s.family_id = app_current_family_id()))',
      'rls_' || t || '_isolation',
      t,
      t,
      t
    );
  END LOOP;
END $$;

-- 3.5 ingested_events (student_id pode ser NULL em eventos de família/calendário)
ALTER TABLE ingested_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_ingested_events_isolation ON ingested_events
  USING (
    app_rls_bypass()
    OR student_id IS NULL
    OR EXISTS (
      SELECT 1 FROM students s
      WHERE s.id = ingested_events.student_id
        AND s.family_id = app_current_family_id()
    )
  )
  WITH CHECK (
    app_rls_bypass()
    OR student_id IS NULL
    OR EXISTS (
      SELECT 1 FROM students s
      WHERE s.id = ingested_events.student_id
        AND s.family_id = app_current_family_id()
    )
  );

-- 3.6 plan_blocks e plan_edit_events
ALTER TABLE plan_blocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_plan_blocks_isolation ON plan_blocks
  USING (
    app_rls_bypass()
    OR EXISTS (
      SELECT 1 FROM study_plans sp
      JOIN students s ON s.id = sp.student_id
      WHERE sp.id = plan_blocks.plan_id
        AND s.family_id = app_current_family_id()
    )
  )
  WITH CHECK (
    app_rls_bypass()
    OR EXISTS (
      SELECT 1 FROM study_plans sp
      JOIN students s ON s.id = sp.student_id
      WHERE sp.id = plan_blocks.plan_id
        AND s.family_id = app_current_family_id()
    )
  );

ALTER TABLE plan_edit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY rls_plan_edit_events_isolation ON plan_edit_events
  USING (
    app_rls_bypass()
    OR EXISTS (
      SELECT 1 FROM plan_blocks pb
      JOIN study_plans sp ON sp.id = pb.plan_id
      JOIN students s ON s.id = sp.student_id
      WHERE pb.id = plan_edit_events.plan_block_id
        AND s.family_id = app_current_family_id()
    )
  )
  WITH CHECK (
    app_rls_bypass()
    OR EXISTS (
      SELECT 1 FROM plan_blocks pb
      JOIN study_plans sp ON sp.id = pb.plan_id
      JOIN students s ON s.id = sp.student_id
      WHERE pb.id = plan_edit_events.plan_block_id
        AND s.family_id = app_current_family_id()
    )
  );

-- ----------------------------------------------------------------------------
-- 4. PERMISSÕES DOS PAPÉIS
-- ----------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE, DELETE ON student_pins TO bussola_app;
GRANT SELECT, INSERT ON telemetry_events, minor_access_audit_log TO bussola_app, bussola_projector;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bussola_app;
GRANT EXECUTE ON FUNCTION app_current_family_id(), app_rls_bypass() TO bussola_app, bussola_projector, bussola_privacy;
GRANT EXECUTE ON FUNCTION erase_student(uuid, uuid) TO bussola_privacy;

COMMIT;
