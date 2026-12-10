-- ============================================================================
-- BÚSSOLA ACADÊMICA — DDL POSTGRESQL (PRD v1.1 — PARTE B)
-- Requer PostgreSQL 14+ (triggers BEFORE ROW em tabelas particionadas,
-- FKs referenciando tabelas particionadas, gen_random_uuid() nativo).
-- ============================================================================
BEGIN;

-- ----------------------------------------------------------------------------
-- 0. FUNÇÕES AUXILIARES
-- ----------------------------------------------------------------------------

-- Valida nomes IANA de fuso (ex.: 'America/Sao_Paulo'). Marcada IMMUTABLE para uso em CHECK.
CREATE FUNCTION is_valid_timezone(tz text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  PERFORM TIMESTAMPTZ '2026-01-01 00:00:00+00' AT TIME ZONE tz;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END $$;

-- Garante append-only: bloqueia UPDATE/TRUNCATE sempre e DELETE fora do modo de exclusão LGPD.
CREATE FUNCTION forbid_fact_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.erasure_mode', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Tabela % é append-only: % não permitido', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

-- ----------------------------------------------------------------------------
-- 1. TIPOS ENUMERADOS
-- ----------------------------------------------------------------------------

CREATE TYPE plan_tier_enum              AS ENUM ('FREE_DIAGNOSTIC','FAMILY_STANDARD','FAMILY_PLUS');
CREATE TYPE guardian_role_enum          AS ENUM ('PRIMARY','SECONDARY');
CREATE TYPE study_mode_enum             AS ENUM ('FULL_HOMESCHOOL','SCHOOL_COMPLEMENT');
CREATE TYPE goal_track_enum             AS ENUM ('FOUNDATION','ENEM_SISU','CUSTOM_EXAM');
CREATE TYPE consent_scope_enum          AS ENUM ('CORE','EVIDENCE_PHOTOS','AI_PROCESSING','NOTIFICATIONS');
CREATE TYPE consent_action_enum         AS ENUM ('GRANT','REVOKE');

CREATE TYPE curriculum_status_enum      AS ENUM ('DRAFT','PUBLISHED','DEPRECATED');
CREATE TYPE ring_enum                   AS ENUM ('RING_1','RING_2','RING_3');
CREATE TYPE cognitive_level_enum        AS ENUM ('REMEMBER','UNDERSTAND','APPLY','ANALYZE','CREATE');
CREATE TYPE edge_type_enum              AS ENUM ('HARD','SOFT');
CREATE TYPE exam_tag_enum               AS ENUM ('NONE','LOW','HIGH');
CREATE TYPE migration_type_enum         AS ENUM ('SPLIT','MERGE','DEPRECATE','ADD','RENAME_KEY');
CREATE TYPE item_review_status_enum     AS ENUM ('DRAFT','SPECIALIST_OK','PEDAGOGY_OK','PUBLISHED','QUARANTINED');
CREATE TYPE quarantine_reason_enum      AS ENUM ('CONTENT_ERROR','STATS_ONLY');

CREATE TYPE fact_table_enum             AS ENUM ('assessment_events','attempt_events','oral_check_events',
                                                 'fluency_events','gating_override_events',
                                                 'calendar_events','plan_edit_events');
CREATE TYPE assessment_event_type_enum  AS ENUM ('OPENED','CLOSED','ABANDONED');
CREATE TYPE assessment_context_enum     AS ENUM ('DIAGNOSTIC','PRACTICE','CHECKPOINT','REVIEW','RECOVERY',
                                                 'DETOUR_PROBE','DETOUR','SIMULATION');
CREATE TYPE oral_check_result_enum      AS ENUM ('YES','PARTIAL','NO');
CREATE TYPE gating_override_action_enum AS ENUM ('GRANT','REVOKE');
CREATE TYPE calendar_event_kind_enum    AS ENUM ('DAY_OFF','VACATION','ILLNESS','TRAVEL');
CREATE TYPE calendar_action_enum        AS ENUM ('ADD','CANCEL');
CREATE TYPE sync_rejection_reason_enum  AS ENUM ('HASH_CONFLICT','SEQ_REUSE','FOREIGN_STUDENT',
                                                 'FUTURE_TIMESTAMP','OUTSIDE_WINDOW','INVALID_PAYLOAD');

CREATE TYPE assessment_outcome_enum     AS ENUM ('PASS','HOLD','FAIL','INSUFFICIENT_EVIDENCE');
CREATE TYPE mastery_state_enum          AS ENUM ('NOT_STARTED','IN_PROGRESS','PROVISIONAL','CONSOLIDATED','AT_RISK');
CREATE TYPE provisional_origin_enum     AS ENUM ('CHECKPOINT','DIAGNOSTIC','RECOVERY','MIGRATION');
CREATE TYPE detour_status_enum          AS ENUM ('PROBING','ACTIVE','PASSED','FAILED','ESCALATED');

CREATE TYPE plan_trigger_enum           AS ENUM ('INITIAL','DELAY_THRESHOLD','HARD_PREREQ_AT_RISK',
                                                 'CALENDAR','DETOUR','MANUAL','USER_RESOLUTION');
CREATE TYPE family_plan_run_status_enum AS ENUM ('OK','NEEDS_USER_RESOLUTION');
CREATE TYPE study_plan_status_enum      AS ENUM ('ACTIVE','SUPERSEDED','ARCHIVED');
CREATE TYPE plan_block_type_enum        AS ENUM ('NEW_CONTENT','REVIEW','DETOUR','SCHOOL_SYNC','FREE_RHYTHM');

-- ----------------------------------------------------------------------------
-- 2. IDENTIDADE, PAPÉIS E CONSENTIMENTO
-- ----------------------------------------------------------------------------

CREATE TABLE accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject  text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE families (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_tier   plan_tier_enum NOT NULL DEFAULT 'FREE_DIAGNOSTIC',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guardians (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                uuid NOT NULL REFERENCES accounts(id),
  family_id                 uuid NOT NULL REFERENCES families(id),
  role                      guardian_role_enum NOT NULL,
  weekly_mediation_minutes  integer NOT NULL DEFAULT 0
                            CHECK (weekly_mediation_minutes BETWEEN 0 AND 10080),
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (family_id, account_id)
);
CREATE UNIQUE INDEX ux_guardians_one_primary ON guardians (family_id) WHERE role = 'PRIMARY';

CREATE TABLE students (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id            uuid NOT NULL REFERENCES families(id),
  display_name         text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 40),
  birth_date           date NOT NULL,
  grade_level          smallint NOT NULL CHECK (grade_level BETWEEN 1 AND 13),
  timezone             text NOT NULL DEFAULT 'America/Sao_Paulo' CHECK (is_valid_timezone(timezone)),
  mode                 study_mode_enum NOT NULL,
  goal_track           goal_track_enum NOT NULL DEFAULT 'FOUNDATION',
  planning_prefs       jsonb NOT NULL
                       DEFAULT '{"gap_share_with_gaps": 0.70, "gap_share_without_gaps": 0.30}',
  accessibility_prefs  jsonb NOT NULL DEFAULT '{}',
  encryption_key_ref   text NOT NULL UNIQUE,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, family_id),
  CHECK (jsonb_typeof(planning_prefs) = 'object'),
  CHECK (jsonb_typeof(accessibility_prefs) = 'object'),
  CHECK (COALESCE((planning_prefs->>'gap_share_with_gaps')::numeric, 0.70)    BETWEEN 0 AND 1),
  CHECK (COALESCE((planning_prefs->>'gap_share_without_gaps')::numeric, 0.30) BETWEEN 0 AND 1)
);

CREATE TABLE guardian_student_links (
  guardian_id  uuid NOT NULL REFERENCES guardians(id),
  student_id   uuid NOT NULL REFERENCES students(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guardian_id, student_id)
);

CREATE TABLE tutor_grants (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tutor_account_id        uuid NOT NULL REFERENCES accounts(id),
  student_id              uuid NOT NULL REFERENCES students(id),
  subjects                text[] NOT NULL CHECK (cardinality(subjects) > 0),
  granted_by_guardian_id  uuid NOT NULL REFERENCES guardians(id),
  expires_at              timestamptz NOT NULL,
  revoked_at              timestamptz NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE TABLE consent_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guardian_id     uuid NOT NULL,
  student_id      uuid NOT NULL,
  policy_version  text NOT NULL CHECK (policy_version <> ''),
  scope           consent_scope_enum NOT NULL,
  action          consent_action_enum NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  evidence_hash   bytea NOT NULL CHECK (octet_length(evidence_hash) = 32),
  FOREIGN KEY (guardian_id, student_id) REFERENCES guardian_student_links (guardian_id, student_id)
);

-- ----------------------------------------------------------------------------
-- 3. CURRÍCULO, GRAFO, MIGRAÇÕES E ITENS
-- ----------------------------------------------------------------------------

CREATE TABLE curriculum_versions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  semver               text NOT NULL UNIQUE CHECK (semver ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  status               curriculum_status_enum NOT NULL DEFAULT 'DRAFT',
  published_at         timestamptz NULL,
  previous_version_id  uuid NULL REFERENCES curriculum_versions(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, previous_version_id),
  CHECK (previous_version_id IS NULL OR previous_version_id <> id),
  CHECK ((status = 'DRAFT') = (published_at IS NULL))
);

CREATE TABLE skills (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curriculum_version_id     uuid NOT NULL REFERENCES curriculum_versions(id),
  skill_key                 text NOT NULL CHECK (skill_key ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$'),
  subject                   text NOT NULL CHECK (subject <> ''),
  default_ring              ring_enum NOT NULL,
  axis                      text NOT NULL,
  bncc_codes                text[] NOT NULL DEFAULT '{}',
  enem_codes                text[] NOT NULL DEFAULT '{}',
  target_grade              smallint NOT NULL CHECK (target_grade BETWEEN 1 AND 13),
  cognitive_level           cognitive_level_enum NOT NULL,
  is_milestone              boolean NOT NULL DEFAULT false,
  centrality_score          double precision NOT NULL DEFAULT 0 CHECK (centrality_score >= 0),
  base_duration_sec_by_age  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(base_duration_sec_by_age) = 'object'),
  UNIQUE (curriculum_version_id, skill_key),
  UNIQUE (curriculum_version_id, id),
  UNIQUE (curriculum_version_id, id, skill_key)
);

CREATE TABLE skill_prerequisites (
  curriculum_version_id  uuid NOT NULL,
  source_skill_id        uuid NOT NULL,
  target_skill_id        uuid NOT NULL,
  edge_type              edge_type_enum NOT NULL,
  PRIMARY KEY (curriculum_version_id, source_skill_id, target_skill_id),
  FOREIGN KEY (curriculum_version_id, source_skill_id) REFERENCES skills (curriculum_version_id, id),
  FOREIGN KEY (curriculum_version_id, target_skill_id) REFERENCES skills (curriculum_version_id, id),
  CHECK (source_skill_id <> target_skill_id)
);

CREATE TABLE skill_goal_weights (
  curriculum_version_id  uuid NOT NULL,
  skill_key              text NOT NULL,
  goal_track             goal_track_enum NOT NULL,
  weight                 double precision NOT NULL CHECK (weight >= 0),
  exam_tag               exam_tag_enum NOT NULL DEFAULT 'NONE',
  PRIMARY KEY (curriculum_version_id, skill_key, goal_track),
  FOREIGN KEY (curriculum_version_id, skill_key) REFERENCES skills (curriculum_version_id, skill_key)
);

CREATE TABLE curriculum_migrations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_version_id    uuid NOT NULL REFERENCES curriculum_versions(id),
  to_version_id      uuid NOT NULL,
  migration_type     migration_type_enum NOT NULL,
  source_skill_keys  text[] NOT NULL DEFAULT '{}',
  target_skill_keys  text[] NOT NULL DEFAULT '{}',
  FOREIGN KEY (to_version_id, from_version_id) REFERENCES curriculum_versions (id, previous_version_id),
  CHECK (
       (migration_type = 'ADD'        AND cardinality(source_skill_keys) = 0  AND cardinality(target_skill_keys) >= 1)
    OR (migration_type = 'DEPRECATE'  AND cardinality(source_skill_keys) >= 1 AND cardinality(target_skill_keys) = 0)
    OR (migration_type = 'SPLIT'      AND cardinality(source_skill_keys) = 1  AND cardinality(target_skill_keys) >= 2)
    OR (migration_type = 'MERGE'      AND cardinality(source_skill_keys) >= 2 AND cardinality(target_skill_keys) = 1)
    OR (migration_type = 'RENAME_KEY' AND cardinality(source_skill_keys) = 1  AND cardinality(target_skill_keys) = 1)
  )
);

CREATE TABLE items (
  item_key                     text NOT NULL CHECK (item_key ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{2,79}$'),
  item_revision                integer NOT NULL CHECK (item_revision >= 1),
  skill_key                    text NOT NULL,
  valid_from_version_id        uuid NOT NULL REFERENCES curriculum_versions(id),
  valid_to_version_id          uuid NULL REFERENCES curriculum_versions(id),
  allowed_contexts             assessment_context_enum[] NOT NULL CHECK (cardinality(allowed_contexts) > 0),
  format                       text NOT NULL,
  is_contextualized            boolean NOT NULL DEFAULT false,
  content                      jsonb NOT NULL,
  answer_spec                  jsonb NULL,
  content_hash                 bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  expected_duration_ms_by_age  jsonb NOT NULL DEFAULT '{}',
  empirical_median_ms          integer NULL CHECK (empirical_median_ms > 0),
  empirical_difficulty         double precision NULL,
  irt_params                   jsonb NULL,
  review_status                item_review_status_enum NOT NULL DEFAULT 'DRAFT',
  quarantine_reason            quarantine_reason_enum NULL,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_key, item_revision),
  UNIQUE (item_key, item_revision, skill_key),
  FOREIGN KEY (valid_from_version_id, skill_key) REFERENCES skills (curriculum_version_id, skill_key),
  CHECK ((review_status = 'QUARANTINED') = (quarantine_reason IS NOT NULL))
);

CREATE TABLE item_options (
  item_key            text NOT NULL,
  item_revision       integer NOT NULL,
  option_key          text NOT NULL CHECK (option_key <> ''),
  is_correct          boolean NOT NULL,
  misconception_code  text NULL,
  feedback_text       text NOT NULL,
  PRIMARY KEY (item_key, item_revision, option_key),
  FOREIGN KEY (item_key, item_revision) REFERENCES items (item_key, item_revision),
  CHECK (NOT is_correct OR misconception_code IS NULL)
);

-- 3.1 Integridade de currículo -------------------------------------------------

CREATE FUNCTION curriculum_has_cycle(p_version_id uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE v_removed integer;
BEGIN
  DROP TABLE IF EXISTS pg_temp._dag_edges;
  CREATE TEMP TABLE _dag_edges ON COMMIT DROP AS
    SELECT source_skill_id AS s, target_skill_id AS t
    FROM skill_prerequisites WHERE curriculum_version_id = p_version_id;
  LOOP
    DELETE FROM _dag_edges e
    WHERE NOT EXISTS (SELECT 1 FROM _dag_edges x WHERE x.t = e.s);
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    EXIT WHEN v_removed = 0;
  END LOOP;
  RETURN EXISTS (SELECT 1 FROM _dag_edges);
END $$;

CREATE FUNCTION guard_curriculum_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Versão % não-DRAFT não pode ser apagada', OLD.semver;
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.status = OLD.status THEN
    IF OLD.status <> 'DRAFT'
       AND (NEW.semver, NEW.previous_version_id, NEW.published_at)
           IS DISTINCT FROM (OLD.semver, OLD.previous_version_id, OLD.published_at) THEN
      RAISE EXCEPTION 'Versão % não-DRAFT é imutável', OLD.semver;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN
    IF curriculum_has_cycle(NEW.id) THEN
      RAISE EXCEPTION 'Publicação de % bloqueada: grafo de pré-requisitos contém ciclo', NEW.semver;
    END IF;
    NEW.published_at := COALESCE(NEW.published_at, now());
  ELSIF OLD.status = 'PUBLISHED' AND NEW.status = 'DEPRECATED' THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'Transição de status inválida: % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_curriculum_versions_guard
  BEFORE UPDATE OR DELETE ON curriculum_versions
  FOR EACH ROW EXECUTE FUNCTION guard_curriculum_version();

CREATE FUNCTION assert_curriculum_draft() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_status curriculum_status_enum;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN
    SELECT status INTO v_status FROM curriculum_versions
    WHERE id = (to_jsonb(OLD) ->> TG_ARGV[0])::uuid;
    IF v_status <> 'DRAFT' THEN
      RAISE EXCEPTION '% em % bloqueado: versão de currículo não está em DRAFT', TG_OP, TG_TABLE_NAME;
    END IF;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    SELECT status INTO v_status FROM curriculum_versions
    WHERE id = (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
    IF v_status <> 'DRAFT' THEN
      RAISE EXCEPTION '% em % bloqueado: versão de currículo não está em DRAFT', TG_OP, TG_TABLE_NAME;
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER trg_skills_draft_only BEFORE INSERT OR UPDATE OR DELETE ON skills
  FOR EACH ROW EXECUTE FUNCTION assert_curriculum_draft('curriculum_version_id');
CREATE TRIGGER trg_prereqs_draft_only BEFORE INSERT OR UPDATE OR DELETE ON skill_prerequisites
  FOR EACH ROW EXECUTE FUNCTION assert_curriculum_draft('curriculum_version_id');
CREATE TRIGGER trg_goal_weights_draft_only BEFORE INSERT OR UPDATE OR DELETE ON skill_goal_weights
  FOR EACH ROW EXECUTE FUNCTION assert_curriculum_draft('curriculum_version_id');
CREATE TRIGGER trg_migrations_draft_only BEFORE INSERT OR UPDATE OR DELETE ON curriculum_migrations
  FOR EACH ROW EXECUTE FUNCTION assert_curriculum_draft('to_version_id');

CREATE FUNCTION guard_item_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.review_status IN ('PUBLISHED','QUARANTINED') THEN
      RAISE EXCEPTION 'Item %/% publicado não pode ser apagado', OLD.item_key, OLD.item_revision;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.review_status IN ('PUBLISHED','QUARANTINED') THEN
    IF NEW.review_status NOT IN ('PUBLISHED','QUARANTINED') THEN
      RAISE EXCEPTION 'Item publicado não pode voltar para %', NEW.review_status;
    END IF;
    IF (NEW.item_key, NEW.item_revision, NEW.skill_key, NEW.valid_from_version_id,
        NEW.allowed_contexts, NEW.format, NEW.is_contextualized, NEW.content,
        NEW.answer_spec, NEW.content_hash, NEW.expected_duration_ms_by_age)
       IS DISTINCT FROM
       (OLD.item_key, OLD.item_revision, OLD.skill_key, OLD.valid_from_version_id,
        OLD.allowed_contexts, OLD.format, OLD.is_contextualized, OLD.content,
        OLD.answer_spec, OLD.content_hash, OLD.expected_duration_ms_by_age) THEN
      RAISE EXCEPTION 'Conteúdo de item publicado é imutável: crie item_revision %', OLD.item_revision + 1;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_items_immutable BEFORE UPDATE OR DELETE ON items
  FOR EACH ROW EXECUTE FUNCTION guard_item_immutability();

CREATE FUNCTION guard_item_option_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_status item_review_status_enum;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN
    SELECT review_status INTO v_status FROM items
    WHERE item_key = OLD.item_key AND item_revision = OLD.item_revision;
    IF v_status IN ('PUBLISHED','QUARANTINED') THEN
      RAISE EXCEPTION 'Alternativas do item %/% publicado são imutáveis', OLD.item_key, OLD.item_revision;
    END IF;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') THEN
    SELECT review_status INTO v_status FROM items
    WHERE item_key = NEW.item_key AND item_revision = NEW.item_revision;
    IF v_status IN ('PUBLISHED','QUARANTINED') THEN
      RAISE EXCEPTION 'Alternativas do item %/% publicado são imutáveis', NEW.item_key, NEW.item_revision;
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER trg_item_options_immutable BEFORE INSERT OR UPDATE OR DELETE ON item_options
  FOR EACH ROW EXECUTE FUNCTION guard_item_option_immutability();

-- ----------------------------------------------------------------------------
-- 4. SINCRONIZAÇÃO E FATOS APPEND-ONLY
-- ----------------------------------------------------------------------------

CREATE TABLE sync_batches (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id             uuid NOT NULL REFERENCES families(id),
  device_id             text NOT NULL,
  device_clock_at_send  timestamptz NOT NULL,
  received_at_server    timestamptz NOT NULL DEFAULT now(),
  clock_offset_ms       bigint GENERATED ALWAYS AS
                        ((extract(epoch FROM (received_at_server - device_clock_at_send)) * 1000)::bigint) STORED,
  client_rules_version  text NOT NULL,
  app_version           text NOT NULL
);

CREATE TABLE ingested_events (
  event_id            uuid PRIMARY KEY,
  event_table         fact_table_enum NOT NULL,
  family_id           uuid NOT NULL REFERENCES families(id),
  student_id          uuid NULL,
  device_id           text NOT NULL,
  device_seq          bigint NOT NULL CHECK (device_seq >= 1),
  batch_id            uuid NOT NULL REFERENCES sync_batches(id),
  payload_hash        bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
  occurred_at_device  timestamptz NOT NULL,
  effective_at        timestamptz NOT NULL,
  received_at_server  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, device_seq) INCLUDE (effective_at),
  UNIQUE (event_id, student_id),
  FOREIGN KEY (student_id, family_id) REFERENCES students (id, family_id),
  CHECK (effective_at <= received_at_server),
  CHECK (event_table IN ('calendar_events','plan_edit_events') OR student_id IS NOT NULL)
);

ALTER TABLE ingested_events SET (
  autovacuum_vacuum_insert_scale_factor = 0.0,
  autovacuum_vacuum_insert_threshold = 20000
);

CREATE TABLE assessment_events (
  event_id               uuid NOT NULL,
  student_id             uuid NOT NULL,
  assessment_id          uuid NOT NULL,
  event_type             assessment_event_type_enum NOT NULL,
  context_type           assessment_context_enum NOT NULL,
  unit_key               text NULL,
  skill_keys             text[] NOT NULL DEFAULT '{}',
  detour_run_id          uuid NULL,
  session_id             uuid NOT NULL,
  curriculum_version_id  uuid NOT NULL REFERENCES curriculum_versions(id),
  device_id              text NOT NULL,
  device_seq             bigint NOT NULL,
  occurred_at_device     timestamptz NOT NULL,
  effective_at           timestamptz NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (event_id, student_id) REFERENCES ingested_events (event_id, student_id),
  CHECK (event_type <> 'OPENED' OR cardinality(skill_keys) > 0),
  CHECK (context_type <> 'CHECKPOINT' OR unit_key IS NOT NULL),
  CHECK (context_type NOT IN ('DETOUR','DETOUR_PROBE') OR detour_run_id IS NOT NULL)
) PARTITION BY HASH (student_id);

CREATE TABLE attempt_events (
  event_id               uuid NOT NULL,
  student_id             uuid NOT NULL,
  assessment_id          uuid NOT NULL,
  session_id             uuid NOT NULL,
  skill_key              text NOT NULL,
  skill_id               uuid NOT NULL,
  curriculum_version_id  uuid NOT NULL,
  item_key               text NOT NULL,
  item_revision          integer NOT NULL,
  chosen_option_key      text NULL,
  raw_response           jsonb NULL,
  client_is_correct      boolean NOT NULL,
  response_time_ms       integer NOT NULL CHECK (response_time_ms BETWEEN 0 AND 86400000),
  hint_used              boolean NOT NULL DEFAULT false,
  with_help              boolean NOT NULL DEFAULT false,
  is_offline             boolean NOT NULL DEFAULT false,
  device_id              text NOT NULL,
  device_seq             bigint NOT NULL,
  occurred_at_device     timestamptz NOT NULL,
  effective_at           timestamptz NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (event_id, student_id) REFERENCES ingested_events (event_id, student_id),
  FOREIGN KEY (curriculum_version_id, skill_id, skill_key) REFERENCES skills (curriculum_version_id, id, skill_key),
  FOREIGN KEY (item_key, item_revision, skill_key) REFERENCES items (item_key, item_revision, skill_key),
  FOREIGN KEY (item_key, item_revision, chosen_option_key) REFERENCES item_options (item_key, item_revision, option_key),
  CHECK (chosen_option_key IS NOT NULL OR raw_response IS NOT NULL)
) PARTITION BY HASH (student_id);

CREATE TABLE oral_check_events (
  event_id               uuid NOT NULL,
  student_id             uuid NOT NULL,
  curriculum_version_id  uuid NOT NULL,
  skill_key              text NOT NULL,
  guardian_id            uuid NOT NULL,
  result                 oral_check_result_enum NOT NULL,
  device_id              text NOT NULL,
  device_seq             bigint NOT NULL,
  occurred_at_device     timestamptz NOT NULL,
  effective_at           timestamptz NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (event_id, student_id) REFERENCES ingested_events (event_id, student_id),
  FOREIGN KEY (curriculum_version_id, skill_key) REFERENCES skills (curriculum_version_id, skill_key),
  FOREIGN KEY (guardian_id, student_id) REFERENCES guardian_student_links (guardian_id, student_id)
) PARTITION BY HASH (student_id);

CREATE TABLE fluency_events (
  event_id            uuid NOT NULL,
  student_id          uuid NOT NULL,
  text_key            text NOT NULL,
  words_read          integer NOT NULL CHECK (words_read >= 0),
  errors              integer NOT NULL CHECK (errors >= 0),
  duration_sec        integer NOT NULL CHECK (duration_sec BETWEEN 1 AND 600),
  guardian_id         uuid NOT NULL,
  device_id           text NOT NULL,
  device_seq          bigint NOT NULL,
  occurred_at_device  timestamptz NOT NULL,
  effective_at        timestamptz NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (event_id, student_id) REFERENCES ingested_events (event_id, student_id),
  FOREIGN KEY (guardian_id, student_id) REFERENCES guardian_student_links (guardian_id, student_id),
  CHECK (errors <= words_read)
) PARTITION BY HASH (student_id);

CREATE TABLE gating_override_events (
  event_id               uuid NOT NULL,
  student_id             uuid NOT NULL,
  curriculum_version_id  uuid NOT NULL,
  skill_key              text NOT NULL,
  guardian_id            uuid NOT NULL,
  reason                 text NOT NULL CHECK (char_length(btrim(reason)) > 0),
  action                 gating_override_action_enum NOT NULL,
  device_id              text NOT NULL,
  device_seq             bigint NOT NULL,
  occurred_at_device     timestamptz NOT NULL,
  effective_at           timestamptz NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (event_id, student_id) REFERENCES ingested_events (event_id, student_id),
  FOREIGN KEY (curriculum_version_id, skill_key) REFERENCES skills (curriculum_version_id, skill_key),
  FOREIGN KEY (guardian_id, student_id) REFERENCES guardian_student_links (guardian_id, student_id)
) PARTITION BY HASH (student_id);

DO $$
DECLARE t text; i int;
BEGIN
  FOREACH t IN ARRAY ARRAY['assessment_events','attempt_events','oral_check_events',
                           'fluency_events','gating_override_events'] LOOP
    FOR i IN 0..15 LOOP
      EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
                     t || '_p' || lpad(i::text, 2, '0'), t, i);
    END LOOP;
  END LOOP;
END $$;

CREATE TABLE calendar_events (
  event_id          uuid PRIMARY KEY REFERENCES ingested_events(event_id),
  family_id         uuid NOT NULL REFERENCES families(id),
  student_id        uuid NULL,
  action            calendar_action_enum NOT NULL DEFAULT 'ADD',
  cancels_event_id  uuid NULL REFERENCES calendar_events(event_id),
  kind              calendar_event_kind_enum NULL,
  date_from         date NULL,
  date_to           date NULL,
  actor_account_id  uuid NOT NULL REFERENCES accounts(id),
  hlc               text NOT NULL,
  FOREIGN KEY (student_id, family_id) REFERENCES students (id, family_id),
  CHECK (
       (action = 'ADD'    AND kind IS NOT NULL AND date_from IS NOT NULL AND date_to IS NOT NULL
                          AND date_to >= date_from AND date_to - date_from <= 366 AND cancels_event_id IS NULL)
    OR (action = 'CANCEL' AND cancels_event_id IS NOT NULL)
  )
);

CREATE TABLE student_curriculum_assignments (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id             uuid NOT NULL REFERENCES students(id),
  curriculum_version_id  uuid NOT NULL REFERENCES curriculum_versions(id),
  effective_from         timestamptz NOT NULL,
  recorded_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, effective_from)
);

CREATE FUNCTION assert_curriculum_published() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM curriculum_versions
                 WHERE id = NEW.curriculum_version_id AND status = 'PUBLISHED') THEN
    RAISE EXCEPTION 'Aluno só pode ser fixado em versão de currículo PUBLISHED';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_assignment_requires_published BEFORE INSERT ON student_curriculum_assignments
  FOR EACH ROW EXECUTE FUNCTION assert_curriculum_published();

CREATE TABLE sync_rejections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL,
  batch_id     uuid NULL REFERENCES sync_batches(id),
  family_id    uuid NULL,
  student_id   uuid NULL,
  reason       sync_rejection_reason_enum NOT NULL,
  payload      jsonb NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE erasure_log (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id                uuid NOT NULL,
  requested_by_account_id  uuid NOT NULL,
  erased_at                timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 5. PROJEÇÕES (RECOMPUTÁVEIS), PLANOS E SNAPSHOTS
-- ----------------------------------------------------------------------------

CREATE TABLE evidence_annotations (
  student_id          uuid NOT NULL,
  event_id            uuid NOT NULL,
  session_id          uuid NOT NULL,
  assessment_id       uuid NOT NULL,
  skill_key           text NOT NULL,
  effective_at        timestamptz NOT NULL,
  is_correct          boolean NOT NULL,
  misconception_code  text NULL,
  is_guess_pattern    boolean NOT NULL,
  is_valid_evidence   boolean NOT NULL,
  rules_version       text NOT NULL,
  PRIMARY KEY (student_id, event_id),
  FOREIGN KEY (student_id, event_id) REFERENCES attempt_events (student_id, event_id) ON DELETE CASCADE,
  CHECK (NOT (is_guess_pattern AND is_valid_evidence)),
  CHECK (NOT is_correct OR misconception_code IS NULL)
);

CREATE TABLE assessment_results (
  student_id            uuid NOT NULL REFERENCES students(id),
  assessment_id         uuid NOT NULL,
  skill_key             text NOT NULL,
  context_type          assessment_context_enum NOT NULL,
  effective_at          timestamptz NOT NULL,
  valid_items           integer NOT NULL CHECK (valid_items >= 0),
  valid_correct         integer NOT NULL,
  valid_formats         smallint NOT NULL DEFAULT 0 CHECK (valid_formats >= 0),
  valid_contextualized  smallint NOT NULL DEFAULT 0,
  score                 numeric(5,4) GENERATED ALWAYS AS
                        (CASE WHEN valid_items > 0 THEN round(valid_correct::numeric / valid_items, 4) END) STORED,
  outcome               assessment_outcome_enum NOT NULL,
  rules_version         text NOT NULL,
  PRIMARY KEY (student_id, assessment_id, skill_key),
  CHECK (valid_correct BETWEEN 0 AND valid_items),
  CHECK (valid_contextualized BETWEEN 0 AND valid_items),
  CHECK (outcome = 'INSUFFICIENT_EVIDENCE' OR valid_items > 0)
);

CREATE TABLE skill_mastery_states (
  student_id                      uuid NOT NULL REFERENCES students(id),
  skill_key                       text NOT NULL,
  curriculum_version_id           uuid NOT NULL,
  state                           mastery_state_enum NOT NULL DEFAULT 'NOT_STARTED',
  provisional_origin              provisional_origin_enum NULL,
  entered_provisional_at          timestamptz NULL,
  consolidated_at                 timestamptz NULL,
  srs_step                        smallint NOT NULL DEFAULT 0 CHECK (srs_step BETWEEN 0 AND 5),
  srs_passed_count                smallint NOT NULL DEFAULT 0 CHECK (srs_passed_count >= 0),
  hold_streak                     smallint NOT NULL DEFAULT 0 CHECK (hold_streak >= 0),
  last_counted_review_local_date  date NULL,
  due_at                          timestamptz NULL,
  last_event_id                   uuid NULL,
  last_effective_at               timestamptz NULL,
  rules_version                   text NOT NULL,
  PRIMARY KEY (student_id, skill_key),
  FOREIGN KEY (curriculum_version_id, skill_key) REFERENCES skills (curriculum_version_id, skill_key),
  CONSTRAINT ck_sms_not_started CHECK (state <> 'NOT_STARTED' OR (
      provisional_origin IS NULL AND entered_provisional_at IS NULL
      AND due_at IS NULL AND srs_passed_count = 0)),
  CONSTRAINT ck_sms_in_progress CHECK (state <> 'IN_PROGRESS' OR provisional_origin IS NULL),
  CONSTRAINT ck_sms_provisional_fields CHECK (state NOT IN ('PROVISIONAL','CONSOLIDATED') OR (
      provisional_origin IS NOT NULL AND entered_provisional_at IS NOT NULL AND due_at IS NOT NULL)),
  CONSTRAINT ck_sms_consolidated_at CHECK ((state = 'CONSOLIDATED') = (consolidated_at IS NOT NULL)),
  CONSTRAINT ck_sms_consolidation_rule CHECK (state <> 'CONSOLIDATED' OR (
      srs_passed_count >= 2
      AND extract(epoch FROM (consolidated_at - entered_provisional_at)) >= 21 * 86400)),
  CONSTRAINT ck_sms_at_risk_no_due CHECK (state <> 'AT_RISK' OR due_at IS NULL)
);

CREATE TABLE mastery_transitions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id           uuid NOT NULL REFERENCES students(id),
  skill_key            text NOT NULL,
  from_state           mastery_state_enum NOT NULL,
  to_state             mastery_state_enum NOT NULL,
  cause_assessment_id  uuid NULL,
  cause_event_id       uuid NULL,
  effective_at         timestamptz NOT NULL,
  rules_version        text NOT NULL,
  idempotency_key      text NOT NULL UNIQUE,
  CHECK (from_state <> to_state)
);

CREATE TABLE gating_states (
  student_id           uuid NOT NULL REFERENCES students(id),
  skill_key            text NOT NULL,
  is_unlocked          boolean NOT NULL,
  via_override         boolean NOT NULL DEFAULT false,
  blocking_skill_keys  text[] NOT NULL DEFAULT '{}',
  rules_version        text NOT NULL,
  PRIMARY KEY (student_id, skill_key),
  CHECK (NOT via_override OR is_unlocked),
  CHECK (via_override OR is_unlocked = (cardinality(blocking_skill_keys) = 0))
);

CREATE TABLE detour_runs (
  id                     uuid PRIMARY KEY,
  student_id             uuid NOT NULL REFERENCES students(id),
  trigger_skill_key      text NOT NULL,
  trigger_assessment_id  uuid NOT NULL,
  root_cause_skill_key   text NULL,
  status                 detour_status_enum NOT NULL DEFAULT 'PROBING',
  attempt_number         smallint NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  opened_at              timestamptz NOT NULL,
  closed_at              timestamptz NULL,
  rules_version          text NOT NULL,
  UNIQUE (student_id, trigger_skill_key, trigger_assessment_id),
  CHECK (status NOT IN ('ACTIVE','PASSED','ESCALATED') OR root_cause_skill_key IS NOT NULL),
  CHECK ((status IN ('PASSED','FAILED','ESCALATED')) = (closed_at IS NOT NULL)),
  CHECK (closed_at IS NULL OR closed_at >= opened_at),
  CHECK (root_cause_skill_key IS DISTINCT FROM trigger_skill_key)
);

CREATE TABLE report_snapshots (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id             uuid NOT NULL REFERENCES students(id),
  generated_at           timestamptz NOT NULL DEFAULT now(),
  period_start           date NOT NULL,
  period_end             date NOT NULL,
  rules_version          text NOT NULL,
  curriculum_version_id  uuid NOT NULL REFERENCES curriculum_versions(id),
  content_hash           bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  blob_ref               text NOT NULL,
  UNIQUE (student_id, content_hash),
  CHECK (period_end >= period_start)
);

CREATE TABLE family_plan_runs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id              uuid NOT NULL REFERENCES families(id),
  triggered_by_event_id  uuid NULL REFERENCES ingested_events(event_id) ON DELETE SET NULL,
  trigger_reason         plan_trigger_enum NOT NULL,
  status                 family_plan_run_status_enum NOT NULL,
  options                jsonb NULL,
  input_watermark        text NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'NEEDS_USER_RESOLUTION' OR
         CASE WHEN jsonb_typeof(options) = 'array' THEN jsonb_array_length(options) = 3 ELSE false END),
  CHECK (status = 'NEEDS_USER_RESOLUTION' OR options IS NULL)
);

CREATE TABLE study_plans (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id          uuid NOT NULL REFERENCES students(id),
  family_plan_run_id  uuid NOT NULL REFERENCES family_plan_runs(id),
  version             integer NOT NULL CHECK (version >= 1),
  horizon_start       date NOT NULL,
  target_end_date     date NOT NULL,
  status              study_plan_status_enum NOT NULL DEFAULT 'ACTIVE',
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, version),
  CHECK (target_end_date >= horizon_start)
);
CREATE UNIQUE INDEX ux_study_plans_one_active ON study_plans (student_id) WHERE status = 'ACTIVE';

CREATE TABLE plan_blocks (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id                uuid NOT NULL REFERENCES study_plans(id),
  scheduled_date         date NOT NULL,
  seq                    smallint NOT NULL CHECK (seq >= 1),
  skill_key              text NULL,
  block_type             plan_block_type_enum NOT NULL,
  planned_minutes        integer NOT NULL CHECK (planned_minutes BETWEEN 1 AND 300),
  mediation_guardian_id  uuid NULL REFERENCES guardians(id),
  mediation_minutes      integer NOT NULL DEFAULT 0,
  pinned_by_user         boolean NOT NULL DEFAULT false,
  UNIQUE (plan_id, scheduled_date, seq),
  CHECK (block_type IN ('SCHOOL_SYNC','FREE_RHYTHM') OR skill_key IS NOT NULL),
  CHECK (mediation_minutes BETWEEN 0 AND planned_minutes),
  CHECK ((mediation_guardian_id IS NULL) = (mediation_minutes = 0))
);

CREATE TABLE plan_edit_events (
  event_id          uuid PRIMARY KEY REFERENCES ingested_events(event_id),
  plan_block_id     uuid NOT NULL REFERENCES plan_blocks(id),
  field             text NOT NULL CHECK (field IN ('scheduled_date','seq','planned_minutes',
                                                   'mediation_guardian_id','pinned_by_user')),
  new_value         jsonb NOT NULL,
  actor_account_id  uuid NOT NULL REFERENCES accounts(id),
  hlc               text NOT NULL CHECK (hlc ~ '^[0-9]{13}-[0-9]{4,}-.+$'),
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 6. APPEND-ONLY NO BANCO
-- ----------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'consent_records','ingested_events','assessment_events','attempt_events','oral_check_events',
    'fluency_events','gating_override_events','calendar_events','plan_edit_events',
    'student_curriculum_assignments','sync_rejections','report_snapshots','erasure_log'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION forbid_fact_mutation()', 'trg_' || t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I
                    FOR EACH STATEMENT EXECUTE FUNCTION forbid_fact_mutation()', 'trg_' || t || '_no_truncate', t);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 7. ÍNDICES PRINCIPAIS
-- ----------------------------------------------------------------------------

CREATE INDEX idx_guardians_family            ON guardians (family_id);
CREATE INDEX idx_students_family             ON students (family_id);
CREATE INDEX idx_gsl_student                 ON guardian_student_links (student_id);
CREATE INDEX idx_tutor_grants_active         ON tutor_grants (student_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX idx_consent_student_scope       ON consent_records (student_id, scope, recorded_at DESC);

CREATE INDEX idx_skills_version_grade_ring   ON skills (curriculum_version_id, target_grade, default_ring);
CREATE INDEX idx_skills_key                  ON skills (skill_key);
CREATE INDEX idx_prereq_target               ON skill_prerequisites (curriculum_version_id, target_skill_id);
CREATE INDEX idx_migrations_from             ON curriculum_migrations (from_version_id);
CREATE INDEX idx_items_skill_status          ON items (skill_key, review_status);

CREATE INDEX idx_ingested_student            ON ingested_events (student_id);
CREATE INDEX idx_ingested_batch              ON ingested_events (batch_id);
CREATE INDEX idx_sync_batches_family         ON sync_batches (family_id, received_at_server DESC);
CREATE INDEX idx_sync_rejections_batch       ON sync_rejections (batch_id);
CREATE INDEX idx_sync_rejections_student     ON sync_rejections (student_id);

CREATE INDEX idx_attempts_session_order      ON attempt_events (student_id, session_id, effective_at, device_id, device_seq);
CREATE INDEX idx_attempts_skill_order        ON attempt_events (student_id, skill_key, effective_at, device_id, device_seq);
CREATE INDEX idx_attempts_assessment         ON attempt_events (student_id, assessment_id);
CREATE INDEX idx_attempts_item_exposure      ON attempt_events (student_id, item_key);
CREATE INDEX idx_assessment_events_lookup    ON assessment_events (student_id, assessment_id, effective_at);
CREATE UNIQUE INDEX ux_assessment_single_open_close
  ON assessment_events (student_id, assessment_id, event_type) WHERE event_type IN ('OPENED','CLOSED');
CREATE INDEX idx_oral_checks_skill           ON oral_check_events (student_id, skill_key, effective_at);
CREATE INDEX idx_fluency_student_time        ON fluency_events (student_id, effective_at);
CREATE INDEX idx_overrides_skill             ON gating_override_events (student_id, skill_key, effective_at);
CREATE INDEX idx_calendar_family_dates       ON calendar_events (family_id, date_from, date_to);
CREATE INDEX idx_calendar_student            ON calendar_events (student_id) WHERE student_id IS NOT NULL;
CREATE INDEX idx_plan_edits_block_hlc        ON plan_edit_events (plan_block_id, hlc);

CREATE INDEX idx_evidence_skill_time         ON evidence_annotations (student_id, skill_key, effective_at);
CREATE INDEX idx_results_skill_time          ON assessment_results (student_id, skill_key, effective_at);
CREATE INDEX idx_mastery_due_queue           ON skill_mastery_states (student_id, due_at)
  WHERE state IN ('PROVISIONAL','CONSOLIDATED');
CREATE INDEX idx_mastery_at_risk             ON skill_mastery_states (student_id) WHERE state = 'AT_RISK';
CREATE INDEX idx_transitions_skill_time      ON mastery_transitions (student_id, skill_key, effective_at DESC);
CREATE INDEX idx_detours_student_status      ON detour_runs (student_id, status);
CREATE INDEX idx_family_plan_runs_family     ON family_plan_runs (family_id, created_at DESC);
CREATE INDEX idx_plan_blocks_mediator_date   ON plan_blocks (mediation_guardian_id, scheduled_date)
  WHERE mediation_guardian_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 8. VISÕES
-- ----------------------------------------------------------------------------

CREATE VIEW student_current_curriculum AS
SELECT DISTINCT ON (student_id) student_id, curriculum_version_id, effective_from
FROM student_curriculum_assignments
ORDER BY student_id, effective_from DESC;

-- ----------------------------------------------------------------------------
-- 9. EXCLUSÃO LGPD
-- ----------------------------------------------------------------------------

CREATE FUNCTION erase_student(p_student_id uuid, p_requested_by_account_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_family_id uuid;
BEGIN
  SELECT family_id INTO v_family_id FROM students WHERE id = p_student_id FOR UPDATE;
  IF v_family_id IS NULL THEN
    RAISE EXCEPTION 'Aluno % não encontrado', p_student_id;
  END IF;

  PERFORM set_config('app.erasure_mode', 'on', true);

  DELETE FROM plan_edit_events pe
   USING plan_blocks pb, study_plans sp
   WHERE pe.plan_block_id = pb.id AND pb.plan_id = sp.id AND sp.student_id = p_student_id;
  DELETE FROM plan_blocks pb USING study_plans sp
   WHERE pb.plan_id = sp.id AND sp.student_id = p_student_id;
  DELETE FROM study_plans WHERE student_id = p_student_id;

  DELETE FROM evidence_annotations  WHERE student_id = p_student_id;
  DELETE FROM assessment_results    WHERE student_id = p_student_id;
  DELETE FROM mastery_transitions   WHERE student_id = p_student_id;
  DELETE FROM skill_mastery_states  WHERE student_id = p_student_id;
  DELETE FROM gating_states         WHERE student_id = p_student_id;
  DELETE FROM detour_runs           WHERE student_id = p_student_id;
  DELETE FROM report_snapshots      WHERE student_id = p_student_id;

  DELETE FROM attempt_events          WHERE student_id = p_student_id;
  DELETE FROM assessment_events       WHERE student_id = p_student_id;
  DELETE FROM oral_check_events       WHERE student_id = p_student_id;
  DELETE FROM fluency_events          WHERE student_id = p_student_id;
  DELETE FROM gating_override_events  WHERE student_id = p_student_id;
  DELETE FROM calendar_events         WHERE student_id = p_student_id;
  DELETE FROM student_curriculum_assignments WHERE student_id = p_student_id;
  DELETE FROM sync_rejections         WHERE student_id = p_student_id;
  DELETE FROM ingested_events         WHERE student_id = p_student_id;

  DELETE FROM consent_records         WHERE student_id = p_student_id;
  DELETE FROM tutor_grants            WHERE student_id = p_student_id;
  DELETE FROM guardian_student_links  WHERE student_id = p_student_id;
  DELETE FROM students                WHERE id = p_student_id;

  INSERT INTO erasure_log (family_id, requested_by_account_id) VALUES (v_family_id, p_requested_by_account_id);

  PERFORM set_config('app.erasure_mode', 'off', true);
END $$;

-- ----------------------------------------------------------------------------
-- 10. PAPÉIS E PERMISSÕES
-- ----------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bussola_app')       THEN CREATE ROLE bussola_app NOLOGIN;       END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bussola_projector') THEN CREATE ROLE bussola_projector NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bussola_privacy')   THEN CREATE ROLE bussola_privacy NOLOGIN;   END IF;
END $$;

GRANT USAGE ON SCHEMA public TO bussola_app, bussola_projector, bussola_privacy;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bussola_app, bussola_projector;

GRANT INSERT ON sync_batches, ingested_events, sync_rejections, assessment_events, attempt_events,
                oral_check_events, fluency_events, gating_override_events, calendar_events,
                plan_edit_events, consent_records TO bussola_app;
GRANT INSERT, UPDATE ON accounts, families, guardians, students, guardian_student_links, tutor_grants TO bussola_app;

GRANT INSERT, UPDATE, DELETE ON evidence_annotations, assessment_results, skill_mastery_states,
                                mastery_transitions, gating_states, detour_runs,
                                family_plan_runs, study_plans, plan_blocks TO bussola_projector;
GRANT INSERT ON student_curriculum_assignments, report_snapshots TO bussola_projector;

REVOKE ALL ON FUNCTION erase_student(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_student(uuid, uuid) TO bussola_privacy;

COMMIT;
