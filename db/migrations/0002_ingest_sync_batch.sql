-- ============================================================================
-- BÚSSOLA ACADÊMICA — INGEST TRANSACIONAL DE LOTES OFFLINE (PRD v1.1)
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION ingest_sync_batch(
  p_family_id             uuid,
  p_device_id             text,
  p_device_clock_at_send  timestamptz,
  p_client_rules_version  text,
  p_app_version           text,
  p_events                jsonb,
  p_received_at_server    timestamptz DEFAULT now(),
  p_future_tolerance_sec  integer DEFAULT 300,
  p_max_offline_days      integer DEFAULT 14
) RETURNS TABLE (
  batch_id          uuid,
  event_id          uuid,
  status            text,
  rejection_reason  sync_rejection_reason_enum,
  effective_at      timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch_id               uuid;
  v_received_at            timestamptz;
  v_offset_ms              bigint;
  v_elem                   jsonb;
  v_payload                jsonb;
  v_event_id               uuid;
  v_event_table_txt        text;
  v_event_table            fact_table_enum;
  v_student_id             uuid;
  v_device_seq             bigint;
  v_occurred_at            timestamptz;
  v_hash_hex               text;
  v_payload_hash           bytea;
  v_existing_hash          bytea;
  v_existing_effective_at  timestamptz;
  v_candidate_at           timestamptz;
  v_prev_at                timestamptz;
  v_next_at                timestamptz;
  v_effective_at           timestamptz;
  v_inserted_effective_at  timestamptz;
  v_skill_keys             text[];
BEGIN
  IF p_family_id IS NULL THEN
    RAISE EXCEPTION 'p_family_id obrigatório';
  END IF;
  IF p_device_id IS NULL OR btrim(p_device_id) = '' THEN
    RAISE EXCEPTION 'p_device_id obrigatório';
  END IF;
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN
    RAISE EXCEPTION 'p_events deve ser um array JSON';
  END IF;
  IF jsonb_array_length(p_events) > 500 THEN
    RAISE EXCEPTION 'Lote excede o limite de 500 eventos';
  END IF;

  -- Serializa envios concorrentes do mesmo dispositivo durante a transação
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device_id, 0));

  INSERT INTO sync_batches (
    family_id, device_id, device_clock_at_send, received_at_server,
    client_rules_version, app_version
  )
  VALUES (
    p_family_id, p_device_id, p_device_clock_at_send, COALESCE(p_received_at_server, now()),
    p_client_rules_version, p_app_version
  )
  RETURNING id, received_at_server, clock_offset_ms
  INTO v_batch_id, v_received_at, v_offset_ms;

  -- Ordena o lote por (device_seq ASC, event_id ASC) antes de processar
  FOR v_elem IN
    SELECT e
    FROM jsonb_array_elements(p_events) AS t(e)
    ORDER BY
      CASE
        WHEN (e->>'device_seq') ~ '^[0-9]{1,18}$' THEN (e->>'device_seq')::bigint
        ELSE 9223372036854775807
      END ASC,
      COALESCE(e->>'event_id', '') ASC
  LOOP
    v_event_id := NULL;
    v_student_id := NULL;
    v_event_table := NULL;
    v_device_seq := NULL;
    v_occurred_at := NULL;
    v_payload_hash := NULL;
    v_payload := NULL;

    -- Parse e validação estrutural do envelope
    BEGIN
      v_event_id := (v_elem->>'event_id')::uuid;
      v_event_table_txt := v_elem->>'event_table';
      v_event_table := v_event_table_txt::fact_table_enum;
      IF (v_elem->>'device_seq') ~ '^[0-9]{1,18}$' THEN
        v_device_seq := (v_elem->>'device_seq')::bigint;
      END IF;
      v_occurred_at := (v_elem->>'occurred_at_device')::timestamptz;
      v_hash_hex := v_elem->>'payload_hash';
      IF v_hash_hex IS NOT NULL AND v_hash_hex ~ '^[0-9a-fA-F]{64}$' THEN
        v_payload_hash := decode(v_hash_hex, 'hex');
      END IF;
      IF NULLIF(v_elem->>'student_id', '') IS NOT NULL THEN
        v_student_id := (v_elem->>'student_id')::uuid;
      END IF;
      v_payload := v_elem->'payload';
    EXCEPTION WHEN OTHERS THEN
      v_payload_hash := NULL;
    END;

    IF v_event_id IS NULL
       OR v_event_table IS NULL
       OR v_device_seq IS NULL
       OR v_device_seq < 1
       OR v_occurred_at IS NULL
       OR v_payload_hash IS NULL
       OR v_payload IS NULL
       OR jsonb_typeof(v_payload) <> 'object'
       OR (v_event_table NOT IN ('calendar_events', 'plan_edit_events') AND v_student_id IS NULL)
    THEN
      INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
      VALUES (
        COALESCE(v_event_id, '00000000-0000-0000-0000-000000000000'::uuid),
        v_batch_id, p_family_id, v_student_id, 'INVALID_PAYLOAD', v_elem
      );
      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'REJECTED';
      rejection_reason := 'INVALID_PAYLOAD';
      effective_at := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- Idempotência verificada ANTES da janela temporal (reenvio >14 dias continua DUPLICATE)
    SELECT ie.payload_hash, ie.effective_at
    INTO v_existing_hash, v_existing_effective_at
    FROM ingested_events ie
    WHERE ie.event_id = v_event_id;

    IF FOUND THEN
      IF v_existing_hash = v_payload_hash THEN
        batch_id := v_batch_id;
        event_id := v_event_id;
        status := 'DUPLICATE';
        rejection_reason := NULL;
        effective_at := v_existing_effective_at;
        RETURN NEXT;
      ELSE
        INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
        VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'HASH_CONFLICT', v_elem);
        batch_id := v_batch_id;
        event_id := v_event_id;
        status := 'CONFLICT';
        rejection_reason := 'HASH_CONFLICT';
        effective_at := NULL;
        RETURN NEXT;
      END IF;
      CONTINUE;
    END IF;

    -- Autorização familiar
    IF v_student_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM students s WHERE s.id = v_student_id AND s.family_id = p_family_id
    ) THEN
      INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
      VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'FOREIGN_STUDENT', v_elem);
      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'REJECTED';
      rejection_reason := 'FOREIGN_STUDENT';
      effective_at := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- Janela temporal contra relógio do servidor
    v_candidate_at := v_occurred_at + make_interval(secs => v_offset_ms / 1000.0);

    IF v_candidate_at > v_received_at + make_interval(secs => p_future_tolerance_sec) THEN
      INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
      VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'FUTURE_TIMESTAMP', v_elem);
      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'REJECTED';
      rejection_reason := 'FUTURE_TIMESTAMP';
      effective_at := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    IF v_candidate_at < v_received_at - make_interval(days => p_max_offline_days) THEN
      INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
      VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'OUTSIDE_WINDOW', v_elem);
      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'REJECTED';
      rejection_reason := 'OUTSIDE_WINDOW';
      effective_at := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- Limites monotônicos [prev_at, LEAST(v_received_at, next_at)] via index-only scan
    SELECT COALESCE(
      (SELECT ie.effective_at FROM ingested_events ie
       WHERE ie.device_id = p_device_id AND ie.device_seq < v_device_seq
       ORDER BY ie.device_seq DESC LIMIT 1),
      '-infinity'::timestamptz
    ) INTO v_prev_at;

    SELECT COALESCE(
      (SELECT ie.effective_at FROM ingested_events ie
       WHERE ie.device_id = p_device_id AND ie.device_seq > v_device_seq
       ORDER BY ie.device_seq ASC LIMIT 1),
      'infinity'::timestamptz
    ) INTO v_next_at;

    v_effective_at := LEAST(v_received_at, v_next_at, GREATEST(v_candidate_at, v_prev_at));

    -- Inserção atômica por evento (sub-bloco reverte ingested_events se a tabela de fato rejeitar o payload)
    BEGIN
      v_inserted_effective_at := NULL;

      INSERT INTO ingested_events (
        event_id, event_table, family_id, student_id, device_id, device_seq,
        batch_id, payload_hash, occurred_at_device, effective_at, received_at_server
      )
      VALUES (
        v_event_id, v_event_table, p_family_id, v_student_id, p_device_id, v_device_seq,
        v_batch_id, v_payload_hash, v_occurred_at, v_effective_at, v_received_at
      )
      ON CONFLICT DO NOTHING
      RETURNING ingested_events.effective_at INTO v_inserted_effective_at;

      IF v_inserted_effective_at IS NULL THEN
        INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
        VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'SEQ_REUSE', v_elem);
        batch_id := v_batch_id;
        event_id := v_event_id;
        status := 'CONFLICT';
        rejection_reason := 'SEQ_REUSE';
        effective_at := NULL;
        RETURN NEXT;
        CONTINUE;
      END IF;

      IF v_event_table = 'assessment_events' THEN
        SELECT COALESCE(array_agg(x), '{}'::text[])
        INTO v_skill_keys
        FROM jsonb_array_elements_text(COALESCE(v_payload->'skill_keys', '[]'::jsonb)) AS x;

        INSERT INTO assessment_events (
          event_id, student_id, assessment_id, event_type, context_type,
          unit_key, skill_keys, detour_run_id, session_id, curriculum_version_id,
          device_id, device_seq, occurred_at_device, effective_at
        )
        VALUES (
          v_event_id,
          v_student_id,
          (v_payload->>'assessment_id')::uuid,
          (v_payload->>'event_type')::assessment_event_type_enum,
          (v_payload->>'context_type')::assessment_context_enum,
          NULLIF(v_payload->>'unit_key', ''),
          v_skill_keys,
          NULLIF(v_payload->>'detour_run_id', '')::uuid,
          (v_payload->>'session_id')::uuid,
          (v_payload->>'curriculum_version_id')::uuid,
          p_device_id,
          v_device_seq,
          v_occurred_at,
          v_inserted_effective_at
        );

      ELSIF v_event_table = 'attempt_events' THEN
        INSERT INTO attempt_events (
          event_id, student_id, assessment_id, session_id,
          skill_key, skill_id, curriculum_version_id,
          item_key, item_revision, chosen_option_key, raw_response,
          client_is_correct, response_time_ms, hint_used, with_help, is_offline,
          device_id, device_seq, occurred_at_device, effective_at
        )
        VALUES (
          v_event_id,
          v_student_id,
          (v_payload->>'assessment_id')::uuid,
          (v_payload->>'session_id')::uuid,
          v_payload->>'skill_key',
          (v_payload->>'skill_id')::uuid,
          (v_payload->>'curriculum_version_id')::uuid,
          v_payload->>'item_key',
          (v_payload->>'item_revision')::integer,
          NULLIF(v_payload->>'chosen_option_key', ''),
          v_payload->'raw_response',
          (v_payload->>'client_is_correct')::boolean,
          (v_payload->>'response_time_ms')::integer,
          COALESCE((v_payload->>'hint_used')::boolean, false),
          COALESCE((v_payload->>'with_help')::boolean, false),
          COALESCE((v_payload->>'is_offline')::boolean, false),
          p_device_id,
          v_device_seq,
          v_occurred_at,
          v_inserted_effective_at
        );

      ELSIF v_event_table = 'oral_check_events' THEN
        INSERT INTO oral_check_events (
          event_id, student_id, curriculum_version_id, skill_key, guardian_id, result,
          device_id, device_seq, occurred_at_device, effective_at
        )
        VALUES (
          v_event_id,
          v_student_id,
          (v_payload->>'curriculum_version_id')::uuid,
          v_payload->>'skill_key',
          (v_payload->>'guardian_id')::uuid,
          (v_payload->>'result')::oral_check_result_enum,
          p_device_id,
          v_device_seq,
          v_occurred_at,
          v_inserted_effective_at
        );

      ELSIF v_event_table = 'fluency_events' THEN
        INSERT INTO fluency_events (
          event_id, student_id, text_key, words_read, errors, duration_sec, guardian_id,
          device_id, device_seq, occurred_at_device, effective_at
        )
        VALUES (
          v_event_id,
          v_student_id,
          v_payload->>'text_key',
          (v_payload->>'words_read')::integer,
          (v_payload->>'errors')::integer,
          (v_payload->>'duration_sec')::integer,
          (v_payload->>'guardian_id')::uuid,
          p_device_id,
          v_device_seq,
          v_occurred_at,
          v_inserted_effective_at
        );

      ELSIF v_event_table = 'gating_override_events' THEN
        INSERT INTO gating_override_events (
          event_id, student_id, curriculum_version_id, skill_key, guardian_id, reason, action,
          device_id, device_seq, occurred_at_device, effective_at
        )
        VALUES (
          v_event_id,
          v_student_id,
          (v_payload->>'curriculum_version_id')::uuid,
          v_payload->>'skill_key',
          (v_payload->>'guardian_id')::uuid,
          v_payload->>'reason',
          (v_payload->>'action')::gating_override_action_enum,
          p_device_id,
          v_device_seq,
          v_occurred_at,
          v_inserted_effective_at
        );

      ELSIF v_event_table = 'calendar_events' THEN
        INSERT INTO calendar_events (
          event_id, family_id, student_id, action, cancels_event_id,
          kind, date_from, date_to, actor_account_id, hlc
        )
        VALUES (
          v_event_id,
          p_family_id,
          v_student_id,
          COALESCE((v_payload->>'action')::calendar_action_enum, 'ADD'),
          NULLIF(v_payload->>'cancels_event_id', '')::uuid,
          NULLIF(v_payload->>'kind', '')::calendar_event_kind_enum,
          NULLIF(v_payload->>'date_from', '')::date,
          NULLIF(v_payload->>'date_to', '')::date,
          (v_payload->>'actor_account_id')::uuid,
          v_payload->>'hlc'
        );

      ELSIF v_event_table = 'plan_edit_events' THEN
        INSERT INTO plan_edit_events (
          event_id, plan_block_id, field, new_value, actor_account_id, hlc
        )
        VALUES (
          v_event_id,
          (v_payload->>'plan_block_id')::uuid,
          v_payload->>'field',
          v_payload->'new_value',
          (v_payload->>'actor_account_id')::uuid,
          v_payload->>'hlc'
        );
      END IF;

      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'ACCEPTED';
      rejection_reason := NULL;
      effective_at := v_inserted_effective_at;
      RETURN NEXT;

    EXCEPTION WHEN check_violation
                OR foreign_key_violation
                OR not_null_violation
                OR invalid_text_representation
                OR unique_violation THEN
      INSERT INTO sync_rejections (event_id, batch_id, family_id, student_id, reason, payload)
      VALUES (v_event_id, v_batch_id, p_family_id, v_student_id, 'INVALID_PAYLOAD', v_elem);
      batch_id := v_batch_id;
      event_id := v_event_id;
      status := 'REJECTED';
      rejection_reason := 'INVALID_PAYLOAD';
      effective_at := NULL;
      RETURN NEXT;
    END;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION ingest_sync_batch(uuid, text, timestamptz, text, text, jsonb, timestamptz, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest_sync_batch(uuid, text, timestamptz, text, text, jsonb, timestamptz, integer, integer) TO bussola_app;

COMMIT;
