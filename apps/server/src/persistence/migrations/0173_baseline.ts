export const baselineStatements: ReadonlyArray<string> = [
  `CREATE TABLE model_settings (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      settings_json TEXT CHECK(settings_json IS NULL OR (json_valid(settings_json) AND json_type(settings_json) = 'object'))
    )`,
  `CREATE TABLE session_messages (
      message_rowid INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      message_json TEXT NOT NULL,
      client_id TEXT,
      created_at TEXT NOT NULL,
      search_text TEXT, author TEXT,
      UNIQUE (session_id, message_id),
      UNIQUE (session_id, seq)
    )`,
  `CREATE TABLE session_turns (
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      user_message_id TEXT NOT NULL,
      message_start_id TEXT NOT NULL,
      message_end_id TEXT NOT NULL,
      message_start_seq INTEGER NOT NULL,
      message_end_seq INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      PRIMARY KEY (session_id, turn_id),
      UNIQUE (session_id, turn_index)
    )`,
  `CREATE TABLE chat_runs (
      run_id TEXT PRIMARY KEY CHECK(length(run_id) > 0),
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      status TEXT NOT NULL CHECK(status IN ('pending', 'running', 'backgrounded', 'interrupted', 'error', 'failed', 'cancelled', 'completed')),
      stop_reason TEXT CHECK(stop_reason IS NULL OR length(stop_reason) > 0),
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT,
      last_seq INTEGER CHECK(last_seq IS NULL OR last_seq >= 0),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      error_code TEXT CHECK(error_code IS NULL OR length(error_code) > 0),
      error_message TEXT,
      client_id TEXT CHECK(client_id IS NULL OR length(client_id) > 0),
      assistant_message_id TEXT NOT NULL CHECK(length(assistant_message_id) > 0),
      model_id TEXT CHECK(model_id IS NULL OR length(model_id) > 0),
      reasoning_effort TEXT CHECK(reasoning_effort IS NULL OR length(reasoning_effort) > 0), authority_json TEXT CHECK(authority_json IS NULL OR (json_valid(authority_json) AND json_type(authority_json) = 'object')), completion_message_id TEXT,
      CHECK(updated_at >= started_at),
      CHECK(ended_at IS NULL OR (ended_at >= started_at AND ended_at <= updated_at)),
      CHECK(status NOT IN ('pending', 'running', 'backgrounded') OR (ended_at IS NULL AND stop_reason IS NULL AND error_code IS NULL AND error_message IS NULL)),
      CHECK(status IN ('pending', 'running', 'backgrounded') OR ended_at IS NOT NULL),
      CHECK(status <> 'interrupted' OR stop_reason IS NOT NULL),
      CHECK(status <> 'completed' OR (error_code IS NULL AND error_message IS NULL))
    )`,
  `CREATE TABLE chat_idempotency_keys (
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      client_id TEXT NOT NULL CHECK(length(client_id) > 0),
      request_hash TEXT NOT NULL CHECK(length(request_hash) > 0),
      run_id TEXT CHECK(run_id IS NULL OR length(run_id) > 0),
      message_id TEXT CHECK(message_id IS NULL OR length(message_id) > 0),
      message_json TEXT,
      status TEXT NOT NULL CHECK(status IN ('accepted', 'queued', 'running', 'ingested', 'completed', 'cancelled', 'error', 'failed', 'interrupted')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT,
      PRIMARY KEY (session_id, client_id),
      CHECK(status IN ('accepted', 'cancelled') OR run_id IS NOT NULL),
      CHECK(updated_at >= created_at),
      CHECK(expires_at IS NULL OR expires_at >= updated_at)
    )`,
  `CREATE TABLE session_queued_messages (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE CHECK(length(session_id) > 0),
      client_id TEXT NOT NULL CHECK(length(client_id) > 0),
      message TEXT NOT NULL,
      images_json TEXT NOT NULL DEFAULT '[]'
        CHECK(json_valid(images_json) AND json_type(images_json) = 'array'),
      enqueued_at TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0 CHECK(position >= 0), sent_from TEXT CHECK(sent_from IS NULL OR sent_from IN ('answer', 'visualization')), failed_reason TEXT CHECK(failed_reason IS NULL OR length(failed_reason) > 0), failed_at TEXT,
      PRIMARY KEY (session_id, client_id),
      CHECK(length(message) > 0 OR json_array_length(images_json) > 0)
    )`,
  `CREATE TABLE tool_calls (
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE CHECK(length(run_id) > 0),
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE CHECK(length(session_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      tool_name TEXT NOT NULL CHECK(length(tool_name) > 0),
      arguments_json TEXT NOT NULL CHECK(json_valid(arguments_json) AND json_type(arguments_json) = 'object'),
      changes_state INTEGER NOT NULL CHECK(changes_state IN (0, 1)),
      status TEXT NOT NULL CHECK(status IN ('running', 'ready', 'completed', 'paused', 'uncertain')),
      result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
      started_at TEXT NOT NULL,
      ended_at TEXT, effect TEXT CHECK(effect IS NULL OR effect IN ('none', 'run_record', 'arden_db', 'local_files', 'external')),
      PRIMARY KEY (run_id, tool_call_id),
      UNIQUE (run_id, session_id, tool_call_id),
      CHECK(
        (status IN ('running', 'ready') AND result_json IS NULL AND ended_at IS NULL) OR
        (status = 'paused' AND result_json IS NULL AND ended_at IS NOT NULL) OR
        (status IN ('completed', 'uncertain') AND result_json IS NOT NULL AND ended_at IS NOT NULL)
      ),
      CHECK(ended_at IS NULL OR ended_at >= started_at)
    )`,
  `CREATE TABLE tool_approvals (
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      tool_name TEXT NOT NULL CHECK(length(tool_name) > 0),
      action TEXT NOT NULL CHECK(length(action) > 0),
      scope TEXT NOT NULL CHECK(length(scope) > 0),
      preview TEXT,
      diff TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
      requested_at TEXT NOT NULL,
      resolved_at TEXT,
      expires_at TEXT,
      result_feedback TEXT,
      kind TEXT NOT NULL DEFAULT 'tool_approval' CHECK(kind IN ('tool_approval', 'tool_outcome')),
      payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object'),
      resolution_json TEXT CHECK(resolution_json IS NULL OR (json_valid(resolution_json) AND json_type(resolution_json) = 'object')),
      PRIMARY KEY (run_id, tool_call_id),
      FOREIGN KEY (run_id, session_id, tool_call_id)
        REFERENCES tool_calls(run_id, session_id, tool_call_id) ON DELETE CASCADE,
      CHECK(expires_at IS NULL OR expires_at >= requested_at),
      CHECK(
        (status = 'pending' AND resolved_at IS NULL AND resolution_json IS NULL) OR
        (status IN ('approved', 'rejected') AND resolved_at IS NOT NULL AND resolution_json IS NOT NULL)
      )
    )`,
  `CREATE TABLE run_model_usage (
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      sample_id TEXT NOT NULL CHECK(length(sample_id) > 0),
      usage_json TEXT CHECK(usage_json IS NULL OR json_valid(usage_json)), admitted_at TEXT, responded_at TEXT,
      PRIMARY KEY (run_id, sample_id)
    )`,
  `CREATE TABLE run_sidecars (
      run_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      context_manifest_json TEXT NOT NULL DEFAULT '[]',
      source_refs_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE chat_compactions (
      compaction_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      boundary_seq INTEGER NOT NULL,
      messages_before INTEGER NOT NULL,
      messages_after INTEGER NOT NULL,
      rehydration_state TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, compaction_id)
    )`,
  `CREATE TABLE journal_streams (
      stream_id TEXT PRIMARY KEY,
      head_sequence INTEGER NOT NULL CHECK (head_sequence >= 0),
      retained_from_sequence INTEGER CHECK (
        retained_from_sequence IS NULL OR
        (retained_from_sequence >= 1 AND retained_from_sequence <= head_sequence)
      )
    )`,
  `CREATE TABLE journal_records (
      stream_id TEXT NOT NULL REFERENCES journal_streams(stream_id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK (sequence >= 1),
      event_type TEXT NOT NULL CHECK (length(event_type) > 0),
      data_json TEXT NOT NULL,
      attributes_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (stream_id, sequence)
    )`,
  `CREATE TABLE session_event_checkpoints (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      checkpoint_seq INTEGER NOT NULL CHECK(checkpoint_seq >= 0)
    )`,
  `CREATE TABLE letter_subjects (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      PRIMARY KEY (session_id, message_id)
    )`,
  `CREATE TABLE transcript_search_clock (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      head_sequence INTEGER NOT NULL DEFAULT 0 CHECK(head_sequence >= 0)
    )`,
  `CREATE TABLE transcript_search_source (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      source_id TEXT NOT NULL UNIQUE CHECK(length(source_id) = 32)
    )`,
  `CREATE TABLE transcript_search_changes (
      sequence INTEGER PRIMARY KEY CHECK(sequence >= 1),
      message_rowid INTEGER NOT NULL
    )`,
  `CREATE TABLE automation_deliveries (
      delivery_id TEXT PRIMARY KEY
        CHECK(length(delivery_id) = 64 AND delivery_id NOT GLOB '*[^0-9a-f]*'),
      task_id TEXT REFERENCES scheduled_tasks(task_id) ON DELETE SET NULL,
      delivered_at TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
      status TEXT NOT NULL DEFAULT 'delivered' CHECK(status IN ('pending', 'delivered', 'discarded')),
      created_at TEXT NOT NULL DEFAULT '',
      destinations TEXT NOT NULL
        CHECK(json_valid(destinations) AND json_type(destinations) = 'array')
    , attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0), next_attempt_at TEXT, last_error TEXT, communication_sequence INTEGER CHECK(
        communication_sequence IS NULL OR communication_sequence > 0
      ))`,
  `CREATE TABLE delivery_incidents (
      incident_id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL UNIQUE
        REFERENCES automation_deliveries(delivery_id) ON DELETE CASCADE,
      code TEXT NOT NULL CHECK(code = 'delivery.unroutable'),
      summary TEXT NOT NULL,
      source_run_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
  `CREATE TABLE automation_event_dedupe (
      task_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      seen_at TEXT NOT NULL,
      PRIMARY KEY (task_id, event_key)
    )`,
  `CREATE TABLE automation_idle_state (
      task_id TEXT PRIMARY KEY REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
      latest_input_sequence INTEGER NOT NULL CHECK(latest_input_sequence > 0),
      latest_input_at TEXT NOT NULL,
      consumed_input_sequence INTEGER NOT NULL DEFAULT 0 CHECK(consumed_input_sequence >= 0),
      CHECK(consumed_input_sequence <= latest_input_sequence)
    )`,
  `CREATE TABLE automation_event_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      source TEXT NOT NULL
        CHECK(source IN ('scheduled', 'manual', 'event', 'idle', 'count', 'wake')),
      event_key TEXT NOT NULL,
      context TEXT NOT NULL,
      created_at TEXT NOT NULL,
      claimed_at TEXT,
      lease_expires_at TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_attempt_at TEXT
    )`,
  `CREATE TABLE automation_count_state (
      task_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      through_sequence INTEGER CHECK(through_sequence IS NULL OR through_sequence >= 0),
      count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, session_id)
    )`,
  `CREATE TABLE automation_trigger_cursor (
      stream_id TEXT PRIMARY KEY,
      after_sequence INTEGER NOT NULL
    )`,
  `CREATE TABLE run_questions (
      question_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE RESTRICT,
      tool_call_id TEXT NOT NULL,
      content TEXT NOT NULL CHECK(json_valid(content)),
      resolution TEXT CHECK(resolution IS NULL OR json_valid(resolution)),
      closed_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(run_id, tool_call_id)
    )`,
  `CREATE TABLE home_presence (
      client_id TEXT PRIMARY KEY,
      sequence INTEGER NOT NULL CHECK(sequence >= 0),
      last_seen_at TEXT,
      lease_until TEXT NOT NULL
    )`,
  `CREATE TABLE home_letter (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      window_id TEXT NOT NULL,
      window_since TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      source_fingerprint TEXT,
      run_id TEXT,
      generated_at TEXT,
      body_json TEXT CHECK(body_json IS NULL OR json_valid(body_json)),
      sources_json TEXT CHECK(sources_json IS NULL OR json_valid(sources_json)),
      snapshot_json TEXT CHECK(snapshot_json IS NULL OR json_valid(snapshot_json)),
      CHECK ((run_id IS NULL AND source_fingerprint IS NULL AND generated_at IS NULL AND body_json IS NULL AND sources_json IS NULL AND snapshot_json IS NULL)
        OR (run_id IS NOT NULL AND source_fingerprint IS NOT NULL AND generated_at IS NOT NULL AND body_json IS NOT NULL AND sources_json IS NOT NULL AND snapshot_json IS NOT NULL))
    )`,
  `CREATE TABLE home_letters (
      letter_id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE,
      window_id TEXT NOT NULL,
      window_since TEXT NOT NULL,
      window_through TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      body_json TEXT NOT NULL CHECK(json_valid(body_json)),
      sources_json TEXT NOT NULL CHECK(json_valid(sources_json))
    )`,
  `CREATE TABLE inbox_reads (
      item_key TEXT PRIMARY KEY,
      read_at TEXT NOT NULL
    )`,
  `CREATE TABLE inbox_dismissals (
      item_key TEXT PRIMARY KEY,
      dismissed_at TEXT NOT NULL
    )`,
  `CREATE TABLE monitor_state (
      namespace TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE storage_retention (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      agent_trace_days INTEGER CHECK(agent_trace_days IS NULL OR agent_trace_days BETWEEN 1 AND 3650),
      wiki_history_days INTEGER CHECK(wiki_history_days IS NULL OR wiki_history_days BETWEEN 1 AND 3650)
    )`,
  `CREATE TABLE storage_settings (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      max_space_gib REAL CHECK(max_space_gib IS NULL OR max_space_gib BETWEEN 0.1 AND 1000000),
      allow_archived_session_deletion INTEGER NOT NULL DEFAULT 0
        CHECK(allow_archived_session_deletion IN (0, 1)),
      allow_inactive_session_deletion INTEGER NOT NULL DEFAULT 0
        CHECK(allow_inactive_session_deletion IN (0, 1)),
      inactive_session_days INTEGER NOT NULL DEFAULT 90
        CHECK(inactive_session_days BETWEEN 1 AND 3650),
      minimum_current_sessions INTEGER NOT NULL DEFAULT 100
        CHECK(minimum_current_sessions BETWEEN 1 AND 100000)
    )`,
  `CREATE TABLE session_file_cleanup (
      session_id TEXT PRIMARY KEY CHECK(length(session_id) > 0),
      queued_at TEXT NOT NULL
    )`,
  `CREATE TABLE managed_output_gc_candidates (
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
      PRIMARY KEY(session_id, sha256)
    )`,
  `CREATE TABLE mcp_servers (
      name TEXT PRIMARY KEY,
      preset_id TEXT CHECK(preset_id IN (
        'github',
        'linear',
        'notion',
        'slack',
        'vercel'
      )),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      transport_json TEXT NOT NULL
        CHECK(json_valid(transport_json) AND json_type(transport_json) = 'object'),
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE chat_summaries (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(title) > 0),
      summary TEXT NOT NULL CHECK(length(summary) > 0),
      topics_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(topics_json) AND json_type(topics_json) = 'array'),
      through_sequence INTEGER NOT NULL CHECK(through_sequence >= 0),
      run_id TEXT,
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE communication_sequence_clock (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      current_sequence INTEGER NOT NULL CHECK(current_sequence >= 0)
    )`,
  `CREATE TABLE paired_devices (
      dev TEXT PRIMARY KEY CHECK(length(dev) = 22),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
      ed_pub TEXT NOT NULL CHECK(length(ed_pub) = 43),
      x_pub TEXT NOT NULL CHECK(length(x_pub) = 43),
      added_at TEXT NOT NULL,
      last_seen_at TEXT,
      revoked_at TEXT,
      push_token TEXT CHECK(push_token IS NULL OR length(push_token) BETWEEN 64 AND 200),
      push_env TEXT CHECK(push_env IS NULL OR push_env IN ('sandbox', 'production')),
      push_topic TEXT CHECK(push_topic IS NULL OR length(push_topic) BETWEEN 1 AND 128),
      CHECK((push_token IS NULL) = (push_env IS NULL) AND (push_token IS NULL) = (push_topic IS NULL))
    )`,
  `CREATE TABLE relay_commands (
      cid TEXT PRIMARY KEY CHECK(length(cid) BETWEEN 1 AND 128),
      kind TEXT NOT NULL CHECK(kind IN ('send', 'answer', 'decide', 'stop', 'capture', 'register_push')),
      state TEXT NOT NULL CHECK(state IN ('running', 'done', 'stopping', 'rejected')),
      result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
      created_at TEXT NOT NULL
    )`,
  `CREATE TABLE chat_event_cursors (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      checked_at TEXT NOT NULL
    )`,
  `CREATE TABLE chat_event_deliveries (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      event_key TEXT NOT NULL CHECK(length(event_key) > 0),
      message_id TEXT NOT NULL,
      delivered_at TEXT NOT NULL,
      PRIMARY KEY (session_id, event_key)
    ) WITHOUT ROWID`,
  `CREATE TABLE data_backfills (
      name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 64),
      cursor TEXT,
      converted INTEGER NOT NULL DEFAULT 0 CHECK(converted >= 0),
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    )`,
  `CREATE TABLE session_context_hidden (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (session_id, seq)
    ) WITHOUT ROWID`,
  `CREATE TABLE chat_upload_cleanup (
      upload_id TEXT PRIMARY KEY CHECK(length(upload_id) = 36),
      queued_at TEXT NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0 CHECK(failures >= 0),
      retry_after TEXT
    )`,
  `CREATE TABLE session_todos (
      session_id TEXT NOT NULL,
      edited INTEGER NOT NULL CHECK(edited IN (0, 1)),
      items_json TEXT NOT NULL,
      explanation TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, edited)
    )`,
  `CREATE TABLE code_mode_scripts (
      script_ref TEXT PRIMARY KEY CHECK(length(script_ref) BETWEEN 1 AND 512),
      origin_session_ref TEXT NOT NULL
        REFERENCES sessions(public_ref) ON DELETE CASCADE
        CHECK(length(origin_session_ref) BETWEEN 1 AND 512),
      origin_run_id TEXT NOT NULL CHECK(length(origin_run_id) BETWEEN 1 AND 512),
      origin_tool_call_id TEXT NOT NULL CHECK(length(origin_tool_call_id) BETWEEN 1 AND 512),
      profile_hash TEXT NOT NULL CHECK(length(profile_hash) BETWEEN 1 AND 512),
      status TEXT NOT NULL CHECK(status IN (
        'running', 'succeeded', 'failed', 'cancelled', 'needs_attention'
      )),
      version INTEGER NOT NULL CHECK(version >= 1),
      attempt INTEGER NOT NULL CHECK(attempt >= 1),
      auto_retries INTEGER NOT NULL DEFAULT 0 CHECK(auto_retries >= 0),
      error_json TEXT CHECK(error_json IS NULL OR (json_valid(error_json) AND json_type(error_json) = 'object')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT, progress_json TEXT
      CHECK(progress_json IS NULL OR (json_valid(progress_json) AND json_type(progress_json) = 'object')),
      UNIQUE(origin_run_id, origin_tool_call_id),
      CHECK(updated_at >= created_at),
      CHECK((status = 'running') = (ended_at IS NULL))
    )`,
  `CREATE TABLE deferred_tool_calls (
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      tool_name TEXT NOT NULL CHECK(length(tool_name) > 0),
      action TEXT NOT NULL CHECK(length(action) > 0),
      scope TEXT NOT NULL CHECK(length(scope) > 0),
      preview TEXT,
      diff TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object'),
      arguments_json TEXT NOT NULL CHECK(json_valid(arguments_json) AND json_type(arguments_json) = 'object'),
      changes_state INTEGER NOT NULL CHECK(changes_state IN (0, 1)),
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'ran')),
      requested_at TEXT NOT NULL,
      resolved_at TEXT,
      result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND json_type(result_json) = 'object')),
      PRIMARY KEY (run_id, tool_call_id),
      FOREIGN KEY (run_id, session_id, tool_call_id)
        REFERENCES tool_calls(run_id, session_id, tool_call_id) ON DELETE CASCADE,
      CHECK((status = 'pending') = (resolved_at IS NULL)),
      CHECK((status = 'ran') = (result_json IS NOT NULL))
    )`,
  `CREATE TABLE connection_cursors (
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      cursor TEXT,
      poll_after TEXT,
      polled_at TEXT NOT NULL, since TEXT, watched_from TEXT,
      PRIMARY KEY (source, account)
    )`,
  `CREATE TABLE connection_item_threads (
      item_id TEXT PRIMARY KEY CHECK(length(item_id) > 0),
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      thread_key TEXT NOT NULL CHECK(length(thread_key) > 0)
    )`,
  `CREATE TABLE answer_block_state (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      message_id TEXT NOT NULL CHECK(length(message_id) > 0),
      block_index INTEGER NOT NULL CHECK(block_index >= 0),
      state_json TEXT NOT NULL CHECK(
        json_valid(state_json) AND json_type(state_json) = 'object' AND length(CAST(state_json AS BLOB)) <= 8192
      ),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, message_id, block_index)
    ) WITHOUT ROWID`,
  `CREATE TABLE message_turns (
      message_rowid INTEGER PRIMARY KEY,
      turn_id TEXT
    )`,
  `CREATE TABLE approval_reviews (
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE CHECK(length(run_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      tool_name TEXT NOT NULL CHECK(length(tool_name) > 0),
      reviewed_at TEXT NOT NULL,
      rung TEXT NOT NULL CHECK(rung IN ('always_ask', 'standing', 'boundary', 'override', 'requirement', 'default')),
      model_id TEXT,
      decision TEXT NOT NULL CHECK(decision IN ('allow', 'ask')),
      decided_by TEXT NOT NULL CHECK(decided_by IN ('outcome', 'policy', 'timed_out', 'failed', 'stopped')),
      verdict TEXT CHECK(verdict IS NULL OR verdict IN ('allow', 'ask')),
      risk TEXT CHECK(risk IS NULL OR risk IN ('low', 'medium', 'high', 'critical')),
      user_authorization TEXT CHECK(user_authorization IS NULL OR user_authorization IN ('high', 'medium', 'low', 'unknown')),
      authorization_source TEXT CHECK(authorization_source IS NULL OR authorization_source IN ('owner', 'brief')),
      policy_category TEXT CHECK(policy_category IS NULL OR policy_category IN ('none', 'external_send', 'delete_data', 'spend')),
      narrowly_scoped INTEGER CHECK(narrowly_scoped IS NULL OR narrowly_scoped IN (0, 1)),
      malicious_prompt_injection INTEGER CHECK(malicious_prompt_injection IS NULL OR malicious_prompt_injection IN (0, 1)),
      abbreviated INTEGER CHECK(abbreviated IS NULL OR abbreviated IN (0, 1)),
      rationale TEXT,
      PRIMARY KEY (run_id, tool_call_id),
      CHECK((verdict IS NULL) = (decided_by IN ('timed_out', 'failed', 'stopped'))),
      CHECK((verdict IS NULL) = (risk IS NULL) AND (verdict IS NULL) = (user_authorization IS NULL)
        AND (verdict IS NULL) = (authorization_source IS NULL)
        AND (verdict IS NULL) = (policy_category IS NULL)),
      CHECK(decision = 'ask' OR decided_by = 'outcome')
    )`,
  `CREATE TABLE relay_push_notified (
      key TEXT PRIMARY KEY CHECK(length(key) BETWEEN 1 AND 256),
      notified_at TEXT NOT NULL
    )`,
  `CREATE TABLE entity_events (
      key TEXT PRIMARY KEY CHECK(length(key) BETWEEN 1 AND 256),
      entity TEXT NOT NULL CHECK(entity IN ('task', 'automation')),
      entity_id TEXT NOT NULL,
      event TEXT NOT NULL CHECK(event IN ('done', 'paused', 'failed')),
      run_id TEXT,
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('own', 'chat', 'gone')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      delivery_error TEXT
    )`,
  `CREATE TABLE run_tells (
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      n INTEGER NOT NULL CHECK(n >= 1),
      tool_call_id TEXT NOT NULL,
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('chat', 'parent')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      delivery_error TEXT,
      PRIMARY KEY (run_id, n),
      UNIQUE (run_id, tool_call_id)
    )`,
  `CREATE TABLE managed_output_lifecycle_lock (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      generation INTEGER NOT NULL CHECK(generation >= 0),
      holder_pid INTEGER CHECK(holder_pid IS NULL OR holder_pid > 0),
      holder_token TEXT CHECK(
        (holder_pid IS NULL AND holder_token IS NULL) OR
        (holder_pid IS NOT NULL AND holder_token IS NOT NULL AND length(holder_token) > 0)
      )
    )`,
  `CREATE TABLE run_question_timers (
      question_id TEXT PRIMARY KEY REFERENCES run_questions(question_id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      seconds INTEGER NOT NULL CHECK(seconds > 0),
      fallback_choice_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'elapsed', 'cancelled'))
    )`,
  `CREATE TABLE session_fork_requests (
      request_id TEXT PRIMARY KEY,
      source_session_id TEXT NOT NULL,
      request_json TEXT NOT NULL,
      child_session_id TEXT NOT NULL UNIQUE REFERENCES sessions(session_id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('preparing', 'ready'))
    )`,
  `CREATE TABLE automation_instruction_revisions (
      revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      instruction_json TEXT NOT NULL CHECK(json_valid(instruction_json)),
      instruction_hash TEXT NOT NULL CHECK(length(instruction_hash) = 64),
      prompt_author TEXT CHECK(prompt_author IN ('owner', 'agent')),
      source_run_id TEXT,
      source_tool_call_id TEXT,
      written_at TEXT NOT NULL,
      CHECK((source_run_id IS NULL) = (source_tool_call_id IS NULL))
    )`,
  `CREATE TABLE automation_instruction_candidates (
      automation_ref TEXT PRIMARY KEY,
      call_rowid INTEGER NOT NULL,
      source_run_id TEXT NOT NULL,
      source_tool_call_id TEXT NOT NULL
    )`,
  `CREATE TABLE task_proposal_revisions (
      proposal_id TEXT NOT NULL REFERENCES task_proposals(proposal_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (proposal_id, version)
    )`,
  `CREATE TABLE session_revisions (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (session_id, version)
    )`,
  `CREATE TABLE automation_configuration_revisions (
      task_id TEXT NOT NULL REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (task_id, version)
    )`,
  `CREATE TABLE session_membership_changes (
      session_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      PRIMARY KEY (session_id, version),
      FOREIGN KEY (session_id, version) REFERENCES session_revisions(session_id, version) ON DELETE CASCADE
    )`,
  `CREATE TABLE question_decisions (
      decision_id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('answered', 'closed', 'baseline_answered', 'baseline_closed')),
      answer_kind TEXT,
      choice_id TEXT,
      choice_ids_json TEXT CHECK(choice_ids_json IS NULL OR
        (json_valid(choice_ids_json) AND json_type(choice_ids_json) = 'array')),
      occurred_at TEXT,
      recorded_at TEXT NOT NULL,
      UNIQUE(question_id, kind)
    )`,
  `CREATE TABLE tool_approval_decisions (
      decision_id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('resolved', 'baseline')),
      status TEXT NOT NULL CHECK(status IN ('approved', 'rejected')),
      requested_at TEXT NOT NULL,
      resolved_at TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    )`,
  `CREATE TABLE task_proposal_mutation_links (
      proposal_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (proposal_id, version),
      FOREIGN KEY (proposal_id, version) REFERENCES task_proposal_revisions(proposal_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE session_mutation_links (
      session_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (session_id, version),
      FOREIGN KEY (session_id, version) REFERENCES session_revisions(session_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE automation_configuration_mutation_links (
      task_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (task_id, version),
      FOREIGN KEY (task_id, version) REFERENCES automation_configuration_revisions(task_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE tool_call_targets (
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(length(source) > 0),
      object_id TEXT NOT NULL CHECK(length(object_id) > 0),
      at TEXT NOT NULL,
      title TEXT,
      href TEXT,
      origin TEXT NOT NULL DEFAULT 'named' CHECK(origin IN ('named', 'created')), place TEXT,
      PRIMARY KEY (run_id, tool_call_id, source, object_id),
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE pending_decision_visibility_unresolved (
    source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    approval_run_id TEXT,
    approval_tool_call_id TEXT,
    deferred_run_id TEXT,
    deferred_tool_call_id TEXT,
    PRIMARY KEY (source_kind, run_id, tool_call_id),
    FOREIGN KEY (approval_run_id, approval_tool_call_id)
      REFERENCES tool_approvals(run_id, tool_call_id) ON DELETE CASCADE,
    FOREIGN KEY (deferred_run_id, deferred_tool_call_id)
      REFERENCES deferred_tool_calls(run_id, tool_call_id) ON DELETE CASCADE,
    CHECK((source_kind = 'run' AND approval_run_id IS NOT NULL
      AND approval_tool_call_id IS NOT NULL AND approval_run_id = run_id
      AND approval_tool_call_id = tool_call_id AND deferred_run_id IS NULL
      AND deferred_tool_call_id IS NULL)
      OR (source_kind = 'deferred' AND deferred_run_id IS NOT NULL
      AND deferred_tool_call_id IS NOT NULL AND deferred_run_id = run_id
      AND deferred_tool_call_id = tool_call_id AND approval_run_id IS NULL
      AND approval_tool_call_id IS NULL))
  )`,
  `CREATE TABLE capability_offers (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      candidates_json TEXT NOT NULL
        CHECK(json_valid(candidates_json) AND json_type(candidates_json) = 'array'),
      offered_at TEXT NOT NULL,
      outcome TEXT CHECK(outcome IS NULL OR outcome IN ('connected', 'declined', 'expired')),
      outcome_at TEXT,
      PRIMARY KEY (session_id, tool_call_id),
      CHECK((outcome IS NULL) = (outcome_at IS NULL))
    )`,
  `CREATE TABLE pending_decision_visibility (
    viewer_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    source_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    route_basis TEXT NOT NULL CHECK(route_basis IN (
      'source_v1', 'agent_delegation_v1', 'side_outcome_recovery_v1', 'automation_creator_v1')),
    approval_run_id TEXT,
    approval_tool_call_id TEXT,
    deferred_run_id TEXT,
    deferred_tool_call_id TEXT,
    PRIMARY KEY (viewer_session_id, source_kind, run_id, tool_call_id),
    FOREIGN KEY (approval_run_id, approval_tool_call_id)
      REFERENCES tool_approvals(run_id, tool_call_id) ON DELETE CASCADE,
    FOREIGN KEY (deferred_run_id, deferred_tool_call_id)
      REFERENCES deferred_tool_calls(run_id, tool_call_id) ON DELETE CASCADE,
    CHECK((source_kind = 'run' AND approval_run_id IS NOT NULL
      AND approval_tool_call_id IS NOT NULL AND approval_run_id = run_id
      AND approval_tool_call_id = tool_call_id AND deferred_run_id IS NULL
      AND deferred_tool_call_id IS NULL)
      OR (source_kind = 'deferred' AND deferred_run_id IS NOT NULL
      AND deferred_tool_call_id IS NOT NULL AND deferred_run_id = run_id
      AND deferred_tool_call_id = tool_call_id AND approval_run_id IS NULL
      AND approval_tool_call_id IS NULL)),
    CHECK(route_basis != 'side_outcome_recovery_v1' OR source_kind = 'run')
  )`,
  `CREATE TABLE shown_asks (
      ask_kind TEXT NOT NULL CHECK(ask_kind IN ('question', 'card')),
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      ask_id TEXT NOT NULL CHECK(length(ask_id) > 0),
      viewer_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      route_basis TEXT,
      PRIMARY KEY (ask_kind, run_id, ask_id, viewer_session_id)
    ) WITHOUT ROWID`,
  `CREATE TABLE journaled_decision_routes (
      source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      viewer_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      source_session_id TEXT NOT NULL CHECK(length(source_session_id) > 0),
      route_basis TEXT NOT NULL CHECK(length(route_basis) > 0),
      PRIMARY KEY (source_kind, run_id, tool_call_id, viewer_session_id)
    ) WITHOUT ROWID`,
  `CREATE TABLE session_context_stage (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      source_revision INTEGER NOT NULL,
      context_generation INTEGER NOT NULL,
      source_count INTEGER NOT NULL,
      from_seq INTEGER NOT NULL,
      head_seq INTEGER,
      active_count INTEGER NOT NULL,
      newest_seq INTEGER NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT -1
    )`,
  `CREATE TABLE session_pending_archives (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      requested_at TEXT NOT NULL
    )`,
  `CREATE TABLE browser_procedure_settings (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      since TEXT NOT NULL
    )`,
  `CREATE TABLE browser_procedure_revisions (
      procedure_id TEXT NOT NULL REFERENCES browser_procedures(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      specification_json TEXT NOT NULL CHECK(json_valid(specification_json)),
      evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
      created_at TEXT NOT NULL,
      PRIMARY KEY(procedure_id, revision)
    )`,
  `CREATE TABLE browser_procedure_jobs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending','running','completed','failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
      error TEXT,
      lease_token TEXT,
      lease_until INTEGER,
      retry_at INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    , outcome TEXT CHECK(outcome IS NULL OR outcome IN ('saved', 'skipped')), outcome_reason TEXT CHECK(outcome_reason IS NULL OR length(outcome_reason) BETWEEN 1 AND 2000))`,
  `CREATE TABLE drive_uploads (
      session_id TEXT NOT NULL,
      account_ref TEXT NOT NULL,
      operation_key TEXT NOT NULL,
      remote_file_id TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      intent_hash TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
      status TEXT NOT NULL CHECK(status IN ('reserved','confirmed')),
      PRIMARY KEY(session_id,account_ref,operation_key)
    )`,
  `CREATE TABLE browser_procedures (
      id TEXT PRIMARY KEY,
      origin TEXT NOT NULL,
      profile_ref TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('candidate','accepted','suspended')),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
      revision INTEGER NOT NULL CHECK(revision >= 1),
      success_count INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE browser_procedure_invocations (
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      tool_call_id TEXT NOT NULL,
      parent_tool_call_id TEXT NOT NULL,
      input_json TEXT NOT NULL CHECK(json_valid(input_json)),
      policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
      procedure_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      input_hash TEXT NOT NULL,
      tab_ref TEXT NOT NULL,
      read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1)),
      status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','uncertain','not_applicable')),
      created_at TEXT NOT NULL,
      ended_at TEXT,
      PRIMARY KEY(run_id,tool_call_id),
      UNIQUE(run_id,parent_tool_call_id),
      FOREIGN KEY(procedure_id,revision) REFERENCES browser_procedure_revisions(procedure_id,revision)
    )`,
  `CREATE TABLE permission_changes (
      change_id INTEGER PRIMARY KEY AUTOINCREMENT,
      permission_kind TEXT NOT NULL
        CHECK(permission_kind IN ('standing', 'command', 'override', 'rule')),
      permission_id TEXT,
      action TEXT NOT NULL CHECK(action IN ('baseline', 'granted', 'revoked', 'changed')),
      principal TEXT,
      subject_kind TEXT,
      server_name TEXT,
      tool_name TEXT,
      argument_count INTEGER CHECK(argument_count IS NULL OR argument_count >= 0),
      previous_mode TEXT,
      next_mode TEXT,
      source_question_id TEXT,
      source_session_id TEXT,
      source_run_id TEXT,
      source_tool_call_id TEXT,
      occurred_at TEXT,
      recorded_at TEXT NOT NULL,
      CHECK((source_run_id IS NULL) = (source_tool_call_id IS NULL)),
      CHECK((permission_kind = 'override') = (permission_id IS NULL)),
      CHECK(permission_kind != 'override' OR (tool_name IS NOT NULL AND action IN ('baseline', 'changed'))),
      CHECK(permission_kind != 'command' OR argument_count IS NOT NULL),
      CHECK((permission_kind = 'rule') = (subject_kind IS NOT NULL))
    )`,
  `CREATE TABLE permission_settings (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      default_mode TEXT NOT NULL DEFAULT 'safe'
        CHECK(default_mode IN ('read_only', 'ask', 'safe', 'allow'))
    )`,
  `CREATE TABLE spaces (
      space_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      instructions TEXT,
      instructions_source TEXT CHECK (instructions_source IN ('manual','generated') OR instructions_source IS NULL),
      page_path TEXT,
      page_id TEXT,
      inference_policy TEXT NOT NULL DEFAULT '{"enabled":false}' CHECK(json_valid(inference_policy)),
      policy_generation INTEGER NOT NULL DEFAULT 0 CHECK(policy_generation >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    , pinned_position INTEGER CHECK(pinned_position IS NULL OR pinned_position >= 0), mark TEXT CHECK(mark IS NULL OR json_valid(mark)))`,
  `CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY,
      public_ref TEXT NOT NULL UNIQUE,
      started_at TEXT NOT NULL,
      last_activity TEXT NOT NULL,
      last_accessed_at TEXT,
      name TEXT,
      archived_at TEXT,
      session_type TEXT NOT NULL DEFAULT 'chat' CHECK(session_type IN ('chat', 'channel', 'agent')),
      origin_automation_id TEXT,
      parent_session_id TEXT,
      parent_run_id TEXT,
      parent_tool_call_id TEXT,
      space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
      chat_model TEXT,
      context_generation INTEGER NOT NULL DEFAULT 0,
      active_message_count INTEGER NOT NULL DEFAULT 0,
      parent_message_id TEXT,
      has_unread INTEGER NOT NULL DEFAULT 0 CHECK(has_unread IN (0, 1)),
      visible_message_count INTEGER NOT NULL DEFAULT 0,
      metadata TEXT,
      messages TEXT, context_from_seq INTEGER, context_head_seq INTEGER, legacy_context_revision INTEGER NOT NULL DEFAULT 0,
      CHECK(
        (session_type = 'agent'
          AND parent_session_id IS NOT NULL
          AND parent_run_id IS NOT NULL
          AND parent_tool_call_id IS NOT NULL
          AND parent_message_id IS NULL)
        OR
        (session_type <> 'agent'
          AND parent_run_id IS NULL
          AND parent_tool_call_id IS NULL)
      )
    )`,
  `CREATE TABLE execution_budgets (
      budget_id TEXT PRIMARY KEY CHECK(length(budget_id) > 0),
      generation INTEGER NOT NULL DEFAULT 0 CHECK(generation >= 0),
      tokens_used INTEGER NOT NULL DEFAULT 0 CHECK(tokens_used >= 0),
      token_limit INTEGER CHECK(token_limit IS NULL OR token_limit > 0),
      focus_id TEXT,
      focus_session_id TEXT
    , task_item_id TEXT REFERENCES space_tasks(item_id) ON DELETE CASCADE)`,
  `CREATE TABLE space_task_sources (
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      source TEXT NOT NULL CHECK(json_valid(source)),
      created_at TEXT NOT NULL,
      PRIMARY KEY(item_id, source_key)
    )`,
  `CREATE TABLE space_task_result_reads (
      item_id TEXT PRIMARY KEY REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      result_key TEXT NOT NULL,
      read_at TEXT NOT NULL
    )`,
  `CREATE TABLE space_task_holds (
      item_id TEXT PRIMARY KEY REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      question_id TEXT NOT NULL REFERENCES run_questions(question_id) ON DELETE RESTRICT,
      task_generation INTEGER NOT NULL CHECK(task_generation >= 0),
      acknowledged_at TEXT NOT NULL
    )`,
  `CREATE TABLE space_review_checkpoints (
      space_id TEXT PRIMARY KEY REFERENCES spaces(space_id) ON DELETE CASCADE,
      reviewed_input TEXT NOT NULL CHECK(json_valid(reviewed_input)),
      run_id TEXT REFERENCES chat_runs(run_id) ON DELETE SET NULL,
      reviewed_at TEXT NOT NULL
    )`,
  `CREATE TABLE space_conversations (
      space_id TEXT PRIMARY KEY REFERENCES spaces(space_id) ON DELETE CASCADE,
      session_id TEXT NOT NULL UNIQUE REFERENCES sessions(session_id) ON DELETE RESTRICT
    )`,
  `CREATE TABLE space_continuity_seen (
      space_id TEXT PRIMARY KEY REFERENCES spaces(space_id) ON DELETE CASCADE,
      state_version INTEGER NOT NULL DEFAULT 0 CHECK(state_version >= 0),
      arrivals_through INTEGER NOT NULL DEFAULT 0 CHECK(arrivals_through >= 0),
      task_events_through INTEGER NOT NULL DEFAULT 0 CHECK(task_events_through >= 0),
      question_changes_through INTEGER NOT NULL DEFAULT 0 CHECK(question_changes_through >= 0),
      last_acknowledgement_hash TEXT CHECK(
        last_acknowledgement_hash IS NULL OR (
          length(last_acknowledgement_hash) = 64 AND
          last_acknowledgement_hash NOT GLOB '*[^0-9a-f]*'
        )
      ),
      acknowledged_at TEXT
    )`,
  `CREATE TABLE focus_choices (
      choice_id TEXT PRIMARY KEY CHECK(length(choice_id) > 0),
      question_id TEXT NOT NULL UNIQUE REFERENCES run_questions(question_id) ON DELETE RESTRICT,
      source_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
      space_id TEXT NOT NULL REFERENCES spaces(space_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision >= 0),
      target_json TEXT NOT NULL CHECK(json_valid(target_json)),
      capture_policy_json TEXT NOT NULL CHECK(json_valid(capture_policy_json)),
      status TEXT NOT NULL CHECK(status IN ('offered', 'settled')),
      decision TEXT CHECK(decision IN ('continue_here', 'open_target') OR decision IS NULL),
      result_session_id TEXT REFERENCES sessions(session_id) ON DELETE RESTRICT,
      settlement_client_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      settled_at TEXT, target_session_id TEXT REFERENCES sessions(session_id) ON DELETE RESTRICT, transition TEXT CHECK(transition IN ('moved', 'kept', 'typed_here', 'brought_back') OR transition IS NULL), transitioned_at TEXT,
      CHECK(updated_at >= created_at),
      CHECK((status = 'offered') = (decision IS NULL AND result_session_id IS NULL AND settlement_client_id IS NULL AND settled_at IS NULL)),
      CHECK(status != 'settled' OR (decision IS NOT NULL AND result_session_id IS NOT NULL AND settlement_client_id IS NOT NULL AND settled_at IS NOT NULL))
    )`,
  `CREATE TABLE automation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      automation_ref TEXT,
      origin TEXT NOT NULL DEFAULT '{"kind":"unrecorded"}' CHECK(json_valid(origin)),
      item_id TEXT,
      task_generation INTEGER,
      purpose TEXT CHECK(purpose IS NULL OR purpose IN ('user_automation', 'space_review', 'task_execution', 'system')),
      handler TEXT,
      context_mode TEXT NOT NULL DEFAULT 'continue' CHECK(context_mode IN ('fresh', 'continue', 'fork')),
      trigger_json TEXT CHECK(trigger_json IS NULL OR json_valid(trigger_json)),
      input_json TEXT CHECK(input_json IS NULL OR json_valid(input_json)),
      claim_count INTEGER NOT NULL DEFAULT 0 CHECK(claim_count >= 0),
      disposition TEXT CHECK(disposition IS NULL OR disposition IN ('completed', 'no_change', 'needs_you', 'skipped_no_input', 'superseded', 'failed')),
      chat_run_id TEXT,
      chat_session_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('running', 'completed', 'failed', 'cancelled', 'interrupted')),
      result TEXT,
      error TEXT, followup_json TEXT CHECK(followup_json IS NULL OR json_valid(followup_json)), skip_json TEXT CHECK(skip_json IS NULL OR json_valid(skip_json)), outcome TEXT CHECK(outcome IS NULL OR outcome IN (
      'finished', 'no_change', 'needs_you', 'blocked', 'failed', 'interrupted', 'cancelled',
      'superseded', 'skipped:prefilter', 'skipped:space_review_gate')), instruction_revision_id INTEGER,
      CHECK((item_id IS NULL AND task_generation IS NULL) OR
        (item_id IS NOT NULL AND task_generation IS NOT NULL AND task_generation >= 0))
    )`,
  `CREATE TABLE space_tasks (
      item_id TEXT PRIMARY KEY,
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      home_session_id TEXT REFERENCES sessions(session_id),
      stable_key TEXT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('open', 'deferred', 'done', 'cancelled')),
      owner TEXT NOT NULL CHECK(owner IN ('worker', 'user', 'external')),
      runs_in TEXT NOT NULL DEFAULT 'background' CHECK(runs_in IN ('chat', 'background')),
      token_budget INTEGER CHECK(token_budget IS NULL OR token_budget > 0),
      blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0, 1)),
      waiting_on TEXT,
      due_at TEXT,
      next_attempt_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      created_by TEXT,
      body TEXT,
      seq INTEGER,
      block_count INTEGER NOT NULL DEFAULT 0,
      last_block_reason TEXT,
      capture TEXT NOT NULL DEFAULT '{"basis":"unrecorded","reason":null}' CHECK(json_valid(capture)),
      generation INTEGER NOT NULL DEFAULT 0 CHECK(generation >= 0),
      continuation_context TEXT, origin_message_id TEXT, original_body TEXT,
      UNIQUE(space_id, stable_key),
      CHECK((blocked = 1 AND waiting_on IN ('you', 'external')) OR (blocked = 0 AND waiting_on IS NULL)),
      CHECK(runs_in = 'background' OR home_session_id IS NOT NULL)
    )`,
  `CREATE TABLE space_task_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      item_id TEXT REFERENCES space_tasks(item_id) ON DELETE SET NULL,
      run_ref TEXT,
      operation_index INTEGER,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      result_summary TEXT CHECK(result_summary IS NULL OR (length(trim(result_summary)) BETWEEN 1 AND 500)),
      content_kind TEXT NOT NULL DEFAULT 'summary' CHECK(content_kind = 'summary' OR (content_kind = 'result' AND event_type = 'done')),
      source_refs TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, stop_cause TEXT
      CHECK(stop_cause IN ('request_invalid', 'run_interrupted', 'provider_unavailable', 'rate_limited', 'stalled', 'failed')), state_version INTEGER,
      UNIQUE(run_ref, operation_index)
    )`,
  `CREATE TABLE space_task_comments (
      comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('note','ask'))
    )`,
  `CREATE TABLE space_task_attachments (
      attachment_id INTEGER PRIMARY KEY AUTOINCREMENT,
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      media_type TEXT NOT NULL,
      data BLOB NOT NULL CHECK(typeof(data) = 'blob'),
      size INTEGER NOT NULL CHECK(size = length(data)) CHECK(size BETWEEN 1 AND 20971520),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
  `CREATE TABLE scheduled_tasks (
      task_id TEXT PRIMARY KEY,
      automation_ref TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      description TEXT,
      description_source TEXT CHECK (description_source IN ('manual', 'generated') OR description_source IS NULL),
      prompt TEXT NOT NULL,
      model TEXT,
      context_mode TEXT NOT NULL DEFAULT 'continue' CHECK(context_mode IN ('fresh', 'continue', 'fork')),
      triggers TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_run_at TEXT,
      next_run_at TEXT,
      last_result TEXT,
      job_held_since TEXT,
      auto_approve INTEGER NOT NULL DEFAULT 0,
      handler TEXT,
      builtin INTEGER NOT NULL DEFAULT 0,
      cooldown_minutes INTEGER,
      thread_id TEXT,
      idempotency_key TEXT,
      idempotency_scope TEXT,
      tool_scope TEXT NOT NULL DEFAULT 'read_only'
        CHECK(tool_scope IN ('read_only', 'reports', 'browser', 'all', 'space', 'memory_capture', 'chat_summary')),
      triggers_source TEXT,
      purpose TEXT NOT NULL DEFAULT 'user_automation' CHECK(purpose IN ('user_automation', 'space_review', 'task_execution', 'system')),
      owner_space_id TEXT,
      owner_task_id TEXT,
      followup_generation INTEGER NOT NULL DEFAULT 0, trigger_last_id INTEGER NOT NULL DEFAULT 0 CHECK(trigger_last_id >= 0), prompt_author TEXT CHECK(prompt_author IN ('owner', 'agent')), instruction_revision_id INTEGER, paused_at TEXT, failed_runs INTEGER NOT NULL DEFAULT 0, failed_item TEXT, failed_attempt INTEGER, auto_resume_at TEXT, auto_resumes INTEGER NOT NULL DEFAULT 0,
      CHECK(purpose != 'user_automation' OR (thread_id IS NOT NULL AND context_mode IN ('fresh', 'continue'))),
      CHECK (
        (purpose = 'user_automation' AND owner_space_id IS NULL AND owner_task_id IS NULL) OR
        (purpose = 'space_review' AND owner_space_id IS NOT NULL AND owner_task_id IS NULL) OR
        (purpose = 'task_execution' AND owner_task_id IS NOT NULL) OR
        (purpose = 'system' AND owner_space_id IS NULL AND owner_task_id IS NULL)
      )
    )`,
  `CREATE TABLE connection_items (
      item_id TEXT PRIMARY KEY CHECK(length(item_id) > 0),
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      external_id TEXT NOT NULL CHECK(length(external_id) > 0),
      thread_key TEXT NOT NULL CHECK(length(thread_key) > 0),
      title TEXT NOT NULL CHECK(length(title) <= 300),
      sender TEXT CHECK(sender IS NULL OR length(sender) <= 200),
      received_at TEXT NOT NULL,
      snippet TEXT NOT NULL CHECK(length(snippet) <= 300),
      fetched_at TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending', 'routed')),
      owner_space_id TEXT REFERENCES spaces(space_id) ON DELETE SET NULL,
      route_basis TEXT CHECK(route_basis IS NULL OR route_basis IN ('thread', 'conflict', 'router', 'home', 'user')),
      route_reason TEXT CHECK(route_reason IS NULL OR length(route_reason) <= 500),
      routed_at TEXT, detail TEXT CHECK(detail IS NULL OR json_valid(detail)),
      UNIQUE(source, account, external_id),
      CHECK((state = 'pending') = (routed_at IS NULL)),
      CHECK(state = 'routed' OR (owner_space_id IS NULL AND route_basis IS NULL AND route_reason IS NULL)),
      CHECK(state = 'pending' OR (route_basis IS NOT NULL AND route_reason IS NOT NULL))
    )`,
  `CREATE TABLE connection_threads (
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      thread_key TEXT NOT NULL CHECK(length(thread_key) > 0),
      owner_space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      basis TEXT NOT NULL CHECK(basis IN ('thread', 'router', 'user')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source, account, thread_key),
      CHECK(owner_space_id IS NOT NULL OR basis = 'user')
    )`,
  `CREATE TABLE space_chat_links (
      space_id TEXT NOT NULL REFERENCES spaces(space_id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      linked_at TEXT NOT NULL,
      PRIMARY KEY (space_id, session_id)
    )`,
  `CREATE TABLE run_endings (
      run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK(purpose IN ('chat', 'user_automation', 'system', 'task_execution', 'space_review')),
      status TEXT NOT NULL CHECK(status IN ('finished', 'blocked', 'failed', 'cancelled', 'silent', 'waiting')),
      detail TEXT,
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('own', 'chat', 'parent', 'sender', 'gone')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      decided INTEGER NOT NULL CHECK(decided IN (0, 1)),
      delivery_error TEXT
    )`,
  `CREATE TABLE space_task_revisions (
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (item_id, version)
    )`,
  `CREATE TABLE space_revisions (
      space_id TEXT NOT NULL REFERENCES spaces(space_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (space_id, version)
    )`,
  `CREATE TABLE space_task_mutation_links (
      item_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (item_id, version),
      FOREIGN KEY (item_id, version) REFERENCES space_task_revisions(item_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE space_mutation_links (
      space_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (space_id, version),
      FOREIGN KEY (space_id, version) REFERENCES space_revisions(space_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
  `CREATE TABLE task_contract_lines (
      line_id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('rule', 'criterion', 'decision')),
      text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000),
      rejected TEXT CHECK(rejected IS NULL OR (kind = 'decision' AND length(rejected) BETWEEN 1 AND 2000)),
      source_message_id TEXT NOT NULL CHECK(length(source_message_id) > 0),
      evidence_json TEXT CHECK(evidence_json IS NULL OR (kind = 'criterion'
        AND json_valid(evidence_json) AND json_type(evidence_json) = 'array')),
      created_at TEXT NOT NULL,
      retired_at TEXT
    )`,
  `CREATE TABLE task_contract_proposals (
      question_id TEXT PRIMARY KEY CHECK(length(question_id) > 0),
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      change_json TEXT NOT NULL CHECK(json_valid(change_json)
        AND json_extract(change_json, '$.kind') IN ('add', 'retire')),
      source_message_id TEXT NOT NULL CHECK(length(source_message_id) > 0),
      decision TEXT CHECK(decision IS NULL OR decision IN ('confirmed', 'dismissed')),
      created_at TEXT NOT NULL
    )`,
  `CREATE TABLE usage_daily (
      day TEXT NOT NULL CHECK(length(day) = 10),
      space_id TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT 'user' CHECK(origin IN ('user', 'automation')),
      session_type TEXT NOT NULL CHECK(session_type IN ('', 'chat', 'channel', 'agent')),
      model_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK(kind IN ('chat', 'chat_title', 'letter_subject', 'chat_triage', 'focus_offer', 'space_overview', 'space_instructions', 'automation_description', 'recipe_draft', 'capture', 'item_routing', 'helper_review', 'claim_check', 'compaction', 'automation_prefilter', 'space_review_gate', 'composer_shortcut', 'run_activity')),
      total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens >= 0),
      output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
      cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_read_tokens >= 0),
      cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens >= 0),
      runs INTEGER NOT NULL DEFAULT 0 CHECK(runs >= 0), cost REAL CHECK(cost IS NULL OR cost >= 0),
      PRIMARY KEY (day, space_id, origin, session_type, model_id, kind)
    )`,
  `CREATE TABLE permission_offers (
      question_id TEXT PRIMARY KEY CHECK(length(question_id) > 0),
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      tool_name TEXT CHECK(tool_name IS NULL OR length(tool_name) BETWEEN 1 AND 256),
      server_name TEXT CHECK(server_name IS NULL OR length(server_name) > 0),
      change_json TEXT NOT NULL CHECK(json_valid(change_json)
        AND json_extract(change_json, '$.kind') IN ('tool', 'site', 'connector', 'mode', 'command', 'words', 'rule', 'path')),
      source_kind TEXT NOT NULL CHECK(source_kind IN ('message', 'approvals')),
      source_message_id TEXT,
      choices_json TEXT NOT NULL CHECK(json_valid(choices_json) AND json_type(choices_json) = 'array'),
      decision TEXT CHECK(decision IS NULL OR decision IN ('chat', 'space', 'automation', 'system', 'everywhere', 'no')),
      created_at TEXT NOT NULL,
      settled_at TEXT,
      CHECK((json_extract(change_json, '$.kind') IN ('tool', 'site')) = (tool_name IS NOT NULL)),
      CHECK(json_extract(change_json, '$.kind') != 'connector' OR server_name IS NOT NULL),
      CHECK((source_kind = 'message') = (source_message_id IS NOT NULL)),
      CHECK((decision IS NULL) = (settled_at IS NULL))
    )`,
  `CREATE TABLE journal_retention_cursors (
      name TEXT PRIMARY KEY CHECK(length(name) > 0),
      after_rowid INTEGER NOT NULL CHECK(after_rowid >= 0),
      stream_id TEXT,
      sequence INTEGER
    ) WITHOUT ROWID`,
  `CREATE TABLE journal_retention_held (
      run_id TEXT PRIMARY KEY CHECK(length(run_id) > 0),
      stream_id TEXT NOT NULL REFERENCES journal_streams(stream_id) ON DELETE CASCADE,
      from_sequence INTEGER NOT NULL CHECK(from_sequence >= 1),
      through_sequence INTEGER NOT NULL CHECK(through_sequence >= from_sequence)
    ) WITHOUT ROWID`,
  `CREATE TABLE chat_upload_refs (
      upload_id TEXT NOT NULL CHECK(length(upload_id) = 36),
      message_rowid INTEGER NOT NULL,
      PRIMARY KEY (upload_id, message_rowid)
    ) WITHOUT ROWID`,
  `CREATE TABLE chat_upload_unlisted (
      message_rowid INTEGER PRIMARY KEY
    )`,
  `CREATE TABLE automation_delivery_runs (
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      delivery_id TEXT NOT NULL REFERENCES automation_deliveries(delivery_id) ON DELETE CASCADE,
      PRIMARY KEY (run_id, delivery_id)
    ) WITHOUT ROWID`,
  `CREATE TABLE session_sizes (
      session_id TEXT PRIMARY KEY,
      message_json_bytes INTEGER NOT NULL DEFAULT 0,
      search_text_bytes INTEGER NOT NULL DEFAULT 0,
      run_bytes INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`,
  `CREATE TABLE session_type_sizes (
      session_type TEXT PRIMARY KEY,
      message_json_bytes INTEGER NOT NULL DEFAULT 0,
      search_text_bytes INTEGER NOT NULL DEFAULT 0,
      run_bytes INTEGER NOT NULL DEFAULT 0,
      own_bytes INTEGER NOT NULL DEFAULT 0,
      sessions INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`,
  `CREATE TABLE row_counts (
      name TEXT PRIMARY KEY CHECK(length(name) > 0),
      rows INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`,
  `CREATE TABLE trace_trim_due (
      session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('agent', 'fork')),
      run_id TEXT NOT NULL,
      ended_at TEXT NOT NULL
    ) WITHOUT ROWID`,
  `CREATE TABLE browser_procedure_candidates (
      run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE
    ) WITHOUT ROWID`,
  `CREATE TABLE memory_capture_unread (
      range_id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      read_seq INTEGER NOT NULL CHECK(read_seq >= -1),
      read_offset INTEGER CHECK(read_offset IS NULL OR (read_offset > 0 AND read_seq >= 0)),
      through_seq INTEGER
        CHECK(through_seq IS NULL OR through_seq >= read_seq + (read_offset IS NULL)),
      prepared_json TEXT CHECK(prepared_json IS NULL OR json_valid(prepared_json)),
      prepared_cut_seq INTEGER
        CHECK(prepared_cut_seq IS NULL OR (prepared_json IS NOT NULL AND prepared_cut_seq > read_seq)),
      updated_at TEXT NOT NULL
    , tried_at TEXT)`,
  `CREATE TABLE "task_proposals" (
      proposal_id TEXT PRIMARY KEY CHECK(length(proposal_id) > 0),
      place TEXT NOT NULL CHECK(place IN ('space', 'chat', 'home')),
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      chat_session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE,
      dedupe_key TEXT NOT NULL UNIQUE CHECK(length(dedupe_key) > 0),
      stable_key TEXT NOT NULL CHECK(length(stable_key) > 0),
      text TEXT NOT NULL CHECK(length(trim(text)) > 0),
      body TEXT,
      owner TEXT NOT NULL CHECK(owner IN ('worker', 'user', 'external')),
      capture_json TEXT NOT NULL CHECK(json_valid(capture_json)),
      sources_json TEXT NOT NULL CHECK(json_valid(sources_json) AND json_type(sources_json) = 'array'),
      signal_json TEXT CHECK(signal_json IS NULL OR (json_valid(signal_json) AND json_type(signal_json) = 'object')),
      evidence_revision_key TEXT NOT NULL CHECK(length(evidence_revision_key) > 0),
      candidate_hash TEXT NOT NULL CHECK(length(candidate_hash) > 0),
      source_run_id TEXT CHECK(source_run_id IS NULL OR length(source_run_id) > 0),
      source_session_id TEXT REFERENCES sessions(session_id),
      source_turn_id TEXT CHECK(source_turn_id IS NULL OR length(source_turn_id) > 0),
      source_tool_call_id TEXT CHECK(source_tool_call_id IS NULL OR length(source_tool_call_id) > 0),
      capture_policy_json TEXT CHECK(capture_policy_json IS NULL OR json_valid(capture_policy_json)),
      revision INTEGER NOT NULL CHECK(revision >= 0),
      seq INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('held', 'offered', 'accepted', 'rejected', 'expired', 'retired')),
      item_id TEXT REFERENCES space_tasks(item_id) ON DELETE SET NULL,
      settlement_client_id TEXT,
      settlement_decision TEXT CHECK(settlement_decision IN ('accept', 'reject') OR settlement_decision IS NULL),
      settlement_task_json TEXT CHECK(settlement_task_json IS NULL OR json_valid(settlement_task_json)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      settled_at TEXT,
      retirement_json TEXT CHECK(retirement_json IS NULL OR (json_valid(retirement_json) AND json_type(retirement_json) = 'object')),
      put_off_until TEXT,
      waiting_since TEXT,
      CHECK((status = 'retired') = (retirement_json IS NOT NULL)),
      CHECK(status != 'retired' OR (settlement_client_id IS NULL AND settlement_decision IS NULL AND settled_at IS NOT NULL)),
      CHECK(status != 'expired' OR (settlement_client_id IS NULL AND settlement_decision IS NULL AND settled_at IS NOT NULL)),
      CHECK(updated_at >= created_at),
      CHECK((place = 'space') = (space_id IS NOT NULL)),
      CHECK((place = 'chat') = (chat_session_id IS NOT NULL)),
      CHECK((source_run_id IS NULL) = (source_session_id IS NULL)
        AND (source_run_id IS NULL) = (source_turn_id IS NULL)
        AND (source_run_id IS NULL) = (source_tool_call_id IS NULL)
        AND (source_run_id IS NULL) = (capture_policy_json IS NULL)),
      CHECK((status IN ('held', 'offered')) = (settlement_client_id IS NULL AND settlement_decision IS NULL AND settled_at IS NULL)),
      CHECK(status = 'accepted' OR (item_id IS NULL AND settlement_task_json IS NULL)),
      CHECK(status != 'accepted' OR settlement_decision = 'accept'),
      CHECK(status != 'rejected' OR settlement_decision = 'reject')
    )`,
  `CREATE TABLE permission_rules (
      rule_id TEXT PRIMARY KEY CHECK(length(rule_id) > 0),
      list_kind TEXT NOT NULL CHECK(list_kind IN ('global', 'space', 'system')),
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      subject_kind TEXT NOT NULL
        CHECK(subject_kind IN ('tool', 'connector', 'command', 'host_commands', 'words', 'path', 'vault_key')),
      tool_name TEXT CHECK(tool_name IS NULL OR length(tool_name) BETWEEN 1 AND 256),
      server_name TEXT REFERENCES mcp_servers(name) ON DELETE CASCADE,
      executable_path TEXT CHECK(executable_path IS NULL OR length(executable_path) > 0),
      argument_prefix_json TEXT CHECK(argument_prefix_json IS NULL OR
        (json_valid(argument_prefix_json) AND json_type(argument_prefix_json) = 'array')),
      words TEXT CHECK(words IS NULL OR length(words) BETWEEN 1 AND 2000),
      origin TEXT CHECK(origin IS NULL OR length(origin) BETWEEN 1 AND 512),
      path TEXT CHECK(path IS NULL OR (length(path) BETWEEN 1 AND 1000 AND substr(path, 1, 1) = '/')),
      access TEXT CHECK(access IS NULL OR access IN ('read', 'change')),
      key_name TEXT CHECK(key_name IS NULL OR length(key_name) BETWEEN 1 AND 64),
      key_id TEXT CHECK(key_id IS NULL OR length(key_id) BETWEEN 1 AND 64),
      decision TEXT NOT NULL CHECK(decision IN ('allow', 'ask', 'never')),
      source_kind TEXT NOT NULL CHECK(source_kind IN ('card', 'offer', 'settings', 'migrated')),
      source_run_id TEXT,
      source_tool_call_id TEXT,
      source_question_id TEXT REFERENCES permission_offers(question_id) ON DELETE SET NULL,
      created_at TEXT, from_rule_id TEXT REFERENCES permission_rules(rule_id) ON DELETE CASCADE,
      CHECK((list_kind = 'space') = (space_id IS NOT NULL)),
      CHECK((subject_kind = 'tool') = (tool_name IS NOT NULL)),
      CHECK(subject_kind != 'connector' OR server_name IS NOT NULL),
      CHECK(subject_kind IN ('tool', 'connector') OR server_name IS NULL),
      CHECK((subject_kind = 'command') = (executable_path IS NOT NULL)),
      CHECK((subject_kind = 'command') = (argument_prefix_json IS NOT NULL)),
      CHECK((subject_kind = 'words') = (words IS NOT NULL)),
      CHECK((subject_kind = 'path') = (path IS NOT NULL)),
      CHECK((subject_kind = 'path') = (access IS NOT NULL)),
      CHECK(subject_kind != 'path' OR decision != 'ask'),
      CHECK((subject_kind = 'vault_key') = (key_name IS NOT NULL)),
      CHECK((subject_kind = 'vault_key') = (key_id IS NOT NULL)),
      CHECK(origin IS NULL OR subject_kind = 'tool'),
      CHECK(subject_kind != 'host_commands' OR decision = 'ask'),
      CHECK((source_run_id IS NULL) = (source_tool_call_id IS NULL)),
      CHECK(source_kind = 'card' OR source_run_id IS NULL),
      CHECK(source_kind = 'offer' OR source_question_id IS NULL)
    )`,
  "INSERT INTO browser_procedure_settings VALUES (1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
  "INSERT INTO communication_sequence_clock(singleton_id, current_sequence) VALUES (1, 0)",
  "INSERT INTO model_settings (singleton_id) VALUES (1)",
  "INSERT INTO permission_settings (singleton_id) VALUES (1)",
  "INSERT INTO row_counts(name, rows) VALUES ('chat_runs', 0)",
  `INSERT INTO storage_settings (
      singleton_id, max_space_gib,
      allow_archived_session_deletion, allow_inactive_session_deletion,
      inactive_session_days, minimum_current_sessions
    ) VALUES (1, NULL, 0, 0, 90, 100)`,
  "INSERT INTO transcript_search_clock (singleton_id, head_sequence) VALUES (1, 0)",
  "INSERT INTO transcript_search_source (singleton_id, source_id) VALUES (1, lower(hex(randomblob(16))))",
  "CREATE INDEX idx_session_messages_client ON session_messages(session_id, client_id)",
  "CREATE INDEX idx_session_turns_session_turn ON session_turns(session_id, turn_index)",
  "CREATE INDEX idx_chat_runs_session_status ON chat_runs(session_id, status)",
  "CREATE INDEX idx_chat_runs_session_latest ON chat_runs(session_id, updated_at DESC, started_at DESC, run_id DESC)",
  "CREATE INDEX idx_chat_runs_session_origin ON chat_runs(session_id, json_extract(metadata_json, '$.run_context.origin'), started_at DESC, run_id DESC)",
  "CREATE INDEX idx_chat_idempotency_run ON chat_idempotency_keys(run_id)",
  "CREATE INDEX idx_chat_idempotency_expires ON chat_idempotency_keys(expires_at)",
  "CREATE INDEX idx_session_queued_messages_session ON session_queued_messages(session_id, enqueued_at, client_id)",
  "CREATE INDEX idx_tool_calls_session_started ON tool_calls(session_id, started_at)",
  "CREATE INDEX idx_tool_approvals_run ON tool_approvals(run_id)",
  "CREATE INDEX idx_tool_approvals_session_status ON tool_approvals(session_id, status)",
  "CREATE INDEX idx_chat_runs_budget ON chat_runs(json_extract(metadata_json, '$.run_policy.budget_id'))",
  "CREATE INDEX idx_chat_runs_task_item ON chat_runs(json_extract(metadata_json, '$.run_context.task.item_id'))",
  "CREATE INDEX idx_chat_compactions_session_boundary ON chat_compactions(session_id, boundary_seq)",
  `CREATE UNIQUE INDEX idx_automation_deliveries_question
      ON automation_deliveries(json_extract(payload, '$.questionId'))
      WHERE json_extract(payload, '$.kind') = 'answer'`,
  `CREATE INDEX idx_automation_deliveries_task
      ON automation_deliveries(task_id, delivered_at DESC, delivery_id)`,
  `CREATE INDEX idx_automation_deliveries_pending
      ON automation_deliveries(status, next_attempt_at, created_at, delivery_id)`,
  `CREATE INDEX idx_delivery_incidents_created
      ON delivery_incidents(created_at DESC, incident_id)`,
  "CREATE INDEX idx_automation_event_dedupe_seen_at ON automation_event_dedupe(seen_at)",
  `CREATE INDEX idx_automation_event_queue_task_claimed_id
      ON automation_event_queue(task_id, claimed_at, id)`,
  "CREATE INDEX idx_automation_count_state_updated_at ON automation_count_state(updated_at)",
  "CREATE INDEX idx_run_questions_run ON run_questions(run_id, created_at)",
  `CREATE UNIQUE INDEX idx_automation_deliveries_communication_sequence
      ON automation_deliveries(communication_sequence)
      WHERE communication_sequence IS NOT NULL`,
  "CREATE INDEX relay_commands_created ON relay_commands(created_at)",
  `CREATE INDEX idx_journal_question_changes
      ON journal_records(stream_id, event_type, sequence)
      WHERE event_type = 'question_changed'`,
  `CREATE INDEX idx_tool_calls_session_unresolved
      ON tool_calls(session_id, status)
      WHERE status IN ('running', 'ready', 'paused', 'uncertain')`,
  `CREATE INDEX idx_code_mode_scripts_origin_session_status
      ON code_mode_scripts(origin_session_ref, status)`,
  "CREATE INDEX idx_deferred_tool_calls_status ON deferred_tool_calls(status, session_id)",
  `CREATE INDEX idx_connection_item_threads_thread
      ON connection_item_threads(source, account, thread_key)`,
  "CREATE INDEX idx_message_turns_turn ON message_turns(turn_id) WHERE turn_id IS NOT NULL",
  "CREATE INDEX idx_entity_events_run ON entity_events(run_id) WHERE run_id IS NOT NULL",
  `CREATE INDEX idx_automation_deliveries_answer
      ON automation_deliveries(destinations) WHERE json_extract(payload, '$.kind') = 'answer'`,
  "CREATE INDEX idx_run_question_timers_pending ON run_question_timers(expires_at) WHERE status = 'pending'",
  "CREATE INDEX idx_session_fork_requests_preparing_source ON session_fork_requests(source_session_id) WHERE state = 'preparing'",
  "CREATE INDEX idx_automation_instruction_revisions_task ON automation_instruction_revisions(task_id, revision_id)",
  "CREATE INDEX idx_session_membership_operation ON session_membership_changes(operation_id)",
  `CREATE INDEX idx_question_decisions_question
      ON question_decisions(question_id, decision_id)`,
  `CREATE INDEX idx_tool_approval_decisions_call
      ON tool_approval_decisions(run_id, tool_call_id, decision_id)`,
  "CREATE INDEX idx_task_proposal_mutation_links_call ON task_proposal_mutation_links(run_id, tool_call_id)",
  "CREATE INDEX idx_session_mutation_links_call ON session_mutation_links(run_id, tool_call_id)",
  "CREATE INDEX idx_automation_configuration_mutation_links_call ON automation_configuration_mutation_links(run_id, tool_call_id)",
  "CREATE INDEX idx_tool_call_targets_object ON tool_call_targets(source, object_id, at)",
  `CREATE INDEX idx_tool_approvals_pending_backfill
    ON tool_approvals(status) WHERE status = 'pending'`,
  `CREATE INDEX idx_deferred_tool_calls_pending_backfill
    ON deferred_tool_calls(status) WHERE status = 'pending'`,
  `CREATE INDEX idx_pending_decision_visibility_unresolved_run_fk
    ON pending_decision_visibility_unresolved(approval_run_id, approval_tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_unresolved_deferred_fk
    ON pending_decision_visibility_unresolved(deferred_run_id, deferred_tool_call_id)`,
  "CREATE INDEX idx_capability_offers_open ON capability_offers(offered_at) WHERE outcome IS NULL",
  `CREATE INDEX idx_pending_decision_visibility_source
    ON pending_decision_visibility(source_kind, run_id, tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_run_fk
    ON pending_decision_visibility(approval_run_id, approval_tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_deferred_fk
    ON pending_decision_visibility(deferred_run_id, deferred_tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_source_session
    ON pending_decision_visibility(source_session_id)`,
  "CREATE INDEX idx_browser_procedure_jobs_status ON browser_procedure_jobs(status, created_at)",
  "CREATE INDEX idx_browser_procedures_scope ON browser_procedures(origin, profile_ref, status)",
  `CREATE INDEX idx_permission_changes_permission
      ON permission_changes(permission_kind, permission_id, change_id)`,
  `CREATE INDEX idx_chat_runs_active
      ON chat_runs(status)
      WHERE status IN ('pending', 'running')`,
  "CREATE INDEX idx_spaces_archived_updated ON spaces(archived_at, updated_at DESC)",
  "CREATE UNIQUE INDEX idx_spaces_active_name_key ON spaces(name_key) WHERE archived_at IS NULL",
  "CREATE UNIQUE INDEX idx_spaces_page_path ON spaces(page_path) WHERE page_path IS NOT NULL",
  "CREATE UNIQUE INDEX idx_spaces_page_id ON spaces(page_id) WHERE page_id IS NOT NULL",
  "CREATE INDEX idx_sessions_activity ON sessions(last_activity)",
  "CREATE INDEX idx_sessions_space_activity ON sessions(space_id, last_activity DESC)",
  "CREATE INDEX idx_sessions_parent_activity ON sessions(parent_session_id, started_at)",
  `CREATE UNIQUE INDEX idx_sessions_agent_origin
      ON sessions(parent_run_id, parent_tool_call_id)
      WHERE session_type = 'agent'`,
  `CREATE INDEX idx_sessions_list
      ON sessions(archived_at, session_type, last_activity DESC, session_id DESC)`,
  `CREATE INDEX idx_space_task_sources_chat
      ON space_task_sources(json_extract(source, '$.session_id'), item_id)
      WHERE json_extract(source, '$.kind') = 'chat'`,
  `CREATE INDEX idx_automation_deliveries_communication_space
      ON automation_deliveries(
        json_extract(payload, '$.destinationSpaceId'), communication_sequence
      )
      WHERE json_extract(payload, '$.kind') = 'communication'`,
  `CREATE INDEX idx_focus_choices_space_status
      ON focus_choices(space_id, status, updated_at DESC, choice_id)`,
  "CREATE INDEX idx_automation_runs_task ON automation_runs(task_id, started_at)",
  "CREATE INDEX idx_automation_runs_ref ON automation_runs(automation_ref, started_at)",
  "CREATE INDEX idx_automation_runs_item ON automation_runs(item_id, id DESC)",
  `CREATE INDEX idx_automation_runs_result ON automation_runs(item_id, ended_at DESC, id DESC)
      WHERE ended_at IS NOT NULL AND length(trim(result)) > 0`,
  "CREATE UNIQUE INDEX idx_automation_runs_chat_run ON automation_runs(chat_run_id) WHERE chat_run_id IS NOT NULL",
  `CREATE INDEX idx_automation_runs_status_task
      ON automation_runs(status, task_id, started_at)`,
  `CREATE INDEX idx_sessions_context_unconverted
      ON sessions(session_id) WHERE context_from_seq IS NULL`,
  `CREATE INDEX idx_space_tasks_space_status
      ON space_tasks(space_id, status, updated_at DESC)`,
  `CREATE INDEX idx_space_tasks_follow_up
      ON space_tasks(next_attempt_at) WHERE next_attempt_at IS NOT NULL`,
  `CREATE UNIQUE INDEX idx_space_tasks_chat_key
      ON space_tasks(home_session_id, stable_key) WHERE space_id IS NULL AND home_session_id IS NOT NULL`,
  `CREATE UNIQUE INDEX idx_space_tasks_free_key
      ON space_tasks(stable_key) WHERE space_id IS NULL AND home_session_id IS NULL`,
  `CREATE INDEX idx_space_tasks_home
      ON space_tasks(home_session_id, status) WHERE home_session_id IS NOT NULL`,
  `CREATE INDEX idx_space_task_events_space_created
      ON space_task_events(space_id, created_at DESC)`,
  `CREATE INDEX idx_space_task_events_result ON space_task_events(item_id, created_at DESC, event_id DESC)
      WHERE content_kind = 'result'`,
  `CREATE INDEX idx_space_task_comments_space_created
      ON space_task_comments(space_id, created_at DESC)`,
  `CREATE INDEX idx_space_task_attachments_item
      ON space_task_attachments(item_id, created_at)`,
  "CREATE INDEX idx_scheduled_tasks_next_run ON scheduled_tasks(next_run_at)",
  "CREATE INDEX idx_scheduled_tasks_enabled ON scheduled_tasks(enabled)",
  `CREATE INDEX idx_scheduled_tasks_idempotency
      ON scheduled_tasks(idempotency_scope, idempotency_key)
      WHERE idempotency_key IS NOT NULL`,
  "CREATE UNIQUE INDEX idx_scheduled_tasks_automation_ref ON scheduled_tasks(automation_ref)",
  "CREATE UNIQUE INDEX idx_execution_budgets_task ON execution_budgets(task_item_id) WHERE task_item_id IS NOT NULL",
  `CREATE INDEX idx_connection_items_thread
      ON connection_items(source, account, thread_key)`,
  `CREATE INDEX idx_connection_items_owner
      ON connection_items(owner_space_id, routed_at)`,
  "CREATE INDEX idx_run_endings_undecided ON run_endings(run_id) WHERE decided = 0",
  `CREATE INDEX idx_sessions_fork_origin_backfill ON sessions(session_id)
      WHERE CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
        AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
        AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
        AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
        AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1
        ELSE 0 END`,
  "CREATE INDEX idx_space_task_mutation_links_call ON space_task_mutation_links(run_id, tool_call_id)",
  "CREATE INDEX idx_space_mutation_links_call ON space_mutation_links(run_id, tool_call_id)",
  `CREATE INDEX idx_task_contract_lines_item
      ON task_contract_lines(item_id, line_id) WHERE retired_at IS NULL`,
  `CREATE INDEX idx_task_contract_proposals_open
      ON task_contract_proposals(item_id) WHERE decision IS NULL`,
  "CREATE INDEX idx_automation_runs_chat_session ON automation_runs(chat_session_id)",
  `CREATE INDEX idx_permission_offers_session_tool
      ON permission_offers(session_id, tool_name)`,
  `CREATE UNIQUE INDEX idx_space_tasks_in_chat
      ON space_tasks(home_session_id)
      WHERE runs_in = 'chat' AND status IN ('open', 'deferred')`,
  "CREATE INDEX idx_chat_upload_refs_message ON chat_upload_refs(message_rowid)",
  "CREATE INDEX idx_browser_procedure_invocations_procedure_id_revision ON browser_procedure_invocations(procedure_id, revision)",
  "CREATE INDEX idx_browser_procedure_jobs_run_id ON browser_procedure_jobs(run_id)",
  "CREATE INDEX idx_connection_threads_owner_space_id ON connection_threads(owner_space_id)",
  "CREATE INDEX idx_execution_budgets_task_item_id ON execution_budgets(task_item_id)",
  "CREATE INDEX idx_focus_choices_result_session_id ON focus_choices(result_session_id)",
  "CREATE INDEX idx_focus_choices_source_session_id ON focus_choices(source_session_id)",
  "CREATE INDEX idx_focus_choices_target_session_id ON focus_choices(target_session_id)",
  "CREATE INDEX idx_journal_retention_held_stream_id ON journal_retention_held(stream_id)",
  "CREATE INDEX idx_journaled_decision_routes_viewer_session_id ON journaled_decision_routes(viewer_session_id)",
  "CREATE INDEX idx_shown_asks_viewer_session_id ON shown_asks(viewer_session_id)",
  "CREATE INDEX idx_space_chat_links_session_id ON space_chat_links(session_id)",
  "CREATE INDEX idx_space_review_checkpoints_run_id ON space_review_checkpoints(run_id)",
  "CREATE INDEX idx_space_task_attachments_space_id ON space_task_attachments(space_id)",
  "CREATE INDEX idx_space_task_comments_item_id ON space_task_comments(item_id)",
  "CREATE INDEX idx_space_task_events_item_id ON space_task_events(item_id)",
  "CREATE INDEX idx_space_task_holds_question_id ON space_task_holds(question_id)",
  "CREATE INDEX idx_space_tasks_home_session_id ON space_tasks(home_session_id)",
  "CREATE INDEX idx_task_contract_lines_item_id ON task_contract_lines(item_id)",
  "CREATE INDEX idx_task_contract_proposals_item_id ON task_contract_proposals(item_id)",
  "CREATE INDEX idx_run_sidecars_session ON run_sidecars(session_id)",
  "CREATE INDEX idx_sessions_origin_automation ON sessions(origin_automation_id) WHERE origin_automation_id IS NOT NULL",
  "CREATE INDEX idx_sessions_parent_run ON sessions(parent_run_id) WHERE parent_run_id IS NOT NULL",
  "CREATE INDEX idx_automation_runs_task_ended ON automation_runs(task_id, ended_at DESC) WHERE ended_at IS NOT NULL",
  "CREATE INDEX idx_chat_runs_origin ON chat_runs(json_extract(metadata_json, '$.run_context.origin'))",
  "CREATE INDEX idx_automation_deliveries_session ON automation_deliveries(json_extract(payload, '$.sessionId')) WHERE json_extract(payload, '$.sessionId') IS NOT NULL",
  "CREATE INDEX idx_tool_calls_browser ON tool_calls(run_id) WHERE tool_name IN ('browser_open', 'browser_snapshot', 'browser_act')",
  "CREATE INDEX idx_chat_runs_automation ON chat_runs(COALESCE(json_extract(metadata_json, '$.run_policy.automation_id'), json_extract(metadata_json, '$.automation.task_id')))",
  "CREATE INDEX idx_automation_deliveries_paused ON automation_deliveries(task_id) WHERE json_extract(payload, '$.kind') = 'automation_paused'",
  "CREATE INDEX idx_automation_deliveries_space_paused ON automation_deliveries(task_id) WHERE json_extract(payload, '$.kind') = 'automation_space_paused'",
  "CREATE INDEX idx_automation_delivery_runs_delivery ON automation_delivery_runs(delivery_id)",
  "CREATE INDEX idx_chat_runs_status ON chat_runs(status, updated_at)",
  "CREATE INDEX idx_chat_runs_result_at ON chat_runs(COALESCE(json_extract(metadata_json, '$.late_result_at'), ended_at))",
  "CREATE INDEX idx_space_task_events_created ON space_task_events(created_at DESC, event_id DESC)",
  "CREATE INDEX idx_chat_runs_started ON chat_runs(started_at)",
  "CREATE INDEX idx_automation_runs_no_outcome ON automation_runs(id) WHERE outcome IS NULL",
  "CREATE INDEX idx_automation_runs_started ON automation_runs(started_at)",
  "CREATE INDEX idx_automation_runs_occurrence ON automation_runs(json_extract(origin, '$.occurrence_id')) WHERE task_id IS NOT NULL",
  "CREATE INDEX idx_trace_trim_due_kind_ended ON trace_trim_due(kind, ended_at)",
  "CREATE INDEX idx_automation_runs_task_latest ON automation_runs(task_id, id DESC)",
  `CREATE INDEX idx_journal_question_latest
      ON journal_records(stream_id, json_extract(data_json, '$.question_id'), sequence)
      WHERE event_type = 'question_changed'`,
  "CREATE INDEX idx_run_questions_created ON run_questions(created_at DESC, question_id DESC)",
  `CREATE INDEX idx_run_questions_unsettled ON run_questions(created_at DESC, question_id DESC)
      WHERE resolution IS NULL AND closed_at IS NULL`,
  "CREATE INDEX idx_space_task_comments_created ON space_task_comments(created_at)",
  `CREATE INDEX idx_chat_runs_worker_result
      ON chat_runs(COALESCE(json_extract(metadata_json, '$.late_result_at'), ended_at))
      WHERE json_extract(metadata_json, '$.run_policy.execution.mode') = 'worker'`,
  `CREATE INDEX idx_automation_runs_status_started
      ON automation_runs(status, julianday(started_at))`,
  `CREATE INDEX idx_run_endings_status_at
      ON run_endings(status, decided, julianday(occurred_at))`,
  `CREATE INDEX idx_automation_runs_counted_completed
      ON automation_runs(task_id, julianday(started_at))
      WHERE status = 'completed' AND (CASE WHEN outcome IS NULL
        THEN skip_json IS NULL AND disposition IS NOT 'superseded'
        ELSE outcome <> 'superseded' AND outcome NOT GLOB 'skipped:*' END)`,
  `CREATE INDEX idx_space_tasks_stuck ON space_tasks(item_id)
      WHERE status = 'open' AND owner = 'worker' AND next_attempt_at IS NULL`,
  `CREATE INDEX idx_sessions_archived_activity
      ON sessions(archived_at, last_activity DESC, session_id DESC)`,
  `CREATE INDEX idx_sessions_archived_accessed
      ON sessions(archived_at, COALESCE(last_accessed_at, last_activity) DESC, session_id DESC)`,
  `CREATE INDEX idx_sessions_space_live
      ON sessions(space_id, archived_at, last_activity DESC, session_id DESC)`,
  `CREATE INDEX idx_sessions_parent_live
      ON sessions(parent_session_id, archived_at, last_activity DESC, session_id DESC)`,
  `CREATE INDEX idx_sessions_owner_chats ON sessions(last_activity DESC, session_id DESC)
      WHERE archived_at IS NULL AND session_type = 'chat'
        AND parent_session_id IS NULL AND parent_message_id IS NULL`,
  `CREATE INDEX idx_sessions_automation_channel
      ON sessions(origin_automation_id, started_at DESC)
      WHERE session_type = 'channel' AND archived_at IS NULL`,
  "CREATE INDEX idx_automation_runs_task_day ON automation_runs(task_id, date(started_at))",
  `CREATE UNIQUE INDEX idx_memory_capture_unread_position
      ON memory_capture_unread(session_id, read_seq, COALESCE(read_offset, 0))`,
  `CREATE UNIQUE INDEX idx_memory_capture_unread_open
      ON memory_capture_unread(session_id) WHERE through_seq IS NULL`,
  `CREATE INDEX idx_sessions_capture_owner ON sessions(session_id)
      WHERE session_type = 'chat' AND origin_automation_id IS NULL`,
  `CREATE INDEX idx_task_proposals_space_status
      ON task_proposals(space_id, status, updated_at DESC, proposal_id)`,
  `CREATE INDEX idx_task_proposals_place_status
      ON task_proposals(place, status, seq)`,
  `CREATE INDEX idx_task_proposals_chat_status
      ON task_proposals(chat_session_id, status)`,
  "CREATE INDEX idx_task_proposals_item_id ON task_proposals(item_id)",
  "CREATE INDEX idx_task_proposals_source_session_id ON task_proposals(source_session_id)",
  "CREATE INDEX idx_home_presence_lease ON home_presence(lease_until)",
  `CREATE UNIQUE INDEX idx_permission_rules_identity ON permission_rules(
      list_kind, COALESCE(space_id, ''), subject_kind, COALESCE(tool_name, ''),
      COALESCE(server_name, ''), COALESCE(executable_path, ''),
      COALESCE(argument_prefix_json, ''), COALESCE(words, ''), COALESCE(origin, ''),
      COALESCE(path, ''), COALESCE(access, ''), COALESCE(key_id, ''))`,
  "CREATE INDEX idx_permission_rules_from_rule_id ON permission_rules(from_rule_id)",
  "CREATE INDEX idx_permission_rules_server_name ON permission_rules(server_name)",
  "CREATE INDEX idx_permission_rules_source_question_id ON permission_rules(source_question_id)",
  "CREATE INDEX idx_permission_rules_space_id ON permission_rules(space_id)",
  `CREATE TRIGGER session_messages_search_ai
      AFTER INSERT ON session_messages BEGIN
        UPDATE transcript_search_clock SET head_sequence = head_sequence + 1 WHERE singleton_id = 1;
        INSERT INTO transcript_search_changes(sequence, message_rowid)
        SELECT head_sequence, new.message_rowid FROM transcript_search_clock WHERE singleton_id = 1;
      END`,
  `CREATE TRIGGER session_messages_search_ad
      AFTER DELETE ON session_messages BEGIN
        UPDATE transcript_search_clock SET head_sequence = head_sequence + 1 WHERE singleton_id = 1;
        INSERT INTO transcript_search_changes(sequence, message_rowid)
        SELECT head_sequence, old.message_rowid FROM transcript_search_clock WHERE singleton_id = 1;
      END`,
  `CREATE TRIGGER session_messages_search_au
      AFTER UPDATE OF search_text ON session_messages BEGIN
        UPDATE transcript_search_clock SET head_sequence = head_sequence + 1 WHERE singleton_id = 1;
        INSERT INTO transcript_search_changes(sequence, message_rowid)
        SELECT head_sequence, new.message_rowid FROM transcript_search_clock WHERE singleton_id = 1;
      END`,
  `CREATE TRIGGER space_conversation_binding BEFORE INSERT ON space_conversations
      WHEN NOT EXISTS (
        SELECT 1 FROM sessions WHERE session_id = NEW.session_id
          AND space_id = NEW.space_id AND session_type = 'chat'
          AND parent_session_id IS NULL AND parent_message_id IS NULL
          AND archived_at IS NULL
      ) BEGIN SELECT RAISE(ABORT, 'Space conversation must be an active ordinary chat in its Space'); END`,
  `CREATE TRIGGER session_messages_role_insert
      BEFORE INSERT ON session_messages
      WHEN NEW.role NOT IN ('system', 'developer', 'user', 'assistant', 'tool')
      BEGIN
        SELECT RAISE(ABORT, 'Unknown transcript message role');
      END`,
  `CREATE TRIGGER session_messages_role_update
      BEFORE UPDATE OF role ON session_messages
      WHEN NEW.role NOT IN ('system', 'developer', 'user', 'assistant', 'tool')
      BEGIN
        SELECT RAISE(ABORT, 'Unknown transcript message role');
      END`,
  `CREATE TRIGGER chat_runs_immutable_authority
      BEFORE UPDATE OF authority_json ON chat_runs
      WHEN OLD.authority_json IS NOT NULL AND NEW.authority_json IS NOT OLD.authority_json
      BEGIN
        SELECT RAISE(ABORT, 'Run authority is immutable');
      END`,
  `CREATE TRIGGER chat_runs_delete_budget AFTER DELETE ON chat_runs
      BEGIN
        DELETE FROM execution_budgets
        WHERE budget_id = json_extract(OLD.metadata_json, '$.run_policy.budget_id')
          AND task_item_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM chat_runs
            WHERE json_extract(metadata_json, '$.run_policy.budget_id') = execution_budgets.budget_id);
      END`,
  `CREATE TRIGGER message_turns_ai
      AFTER INSERT ON session_messages BEGIN
        INSERT OR REPLACE INTO message_turns(message_rowid, turn_id) VALUES (
          new.message_rowid,
          CASE WHEN json_valid(new.message_json) THEN json_extract(new.message_json, '$.turn_id') END
        );
      END`,
  `CREATE TRIGGER message_turns_au
      AFTER UPDATE OF message_json ON session_messages BEGIN
        INSERT OR REPLACE INTO message_turns(message_rowid, turn_id) VALUES (
          new.message_rowid,
          CASE WHEN json_valid(new.message_json) THEN json_extract(new.message_json, '$.turn_id') END
        );
      END`,
  `CREATE TRIGGER message_turns_ad
      AFTER DELETE ON session_messages BEGIN
        DELETE FROM message_turns WHERE message_rowid = old.message_rowid;
      END`,
  `CREATE TRIGGER session_file_cleanup_no_recreate
      BEFORE INSERT ON sessions
      WHEN EXISTS (SELECT 1 FROM session_file_cleanup WHERE session_id = new.session_id)
      BEGIN
        SELECT RAISE(ABORT, 'Session file cleanup is pending');
      END`,
  `CREATE TRIGGER automation_instruction_revisions_immutable_update
      BEFORE UPDATE ON automation_instruction_revisions
      BEGIN SELECT RAISE(ABORT, 'Automation instruction revisions are immutable'); END`,
  `CREATE TRIGGER automation_instruction_revisions_immutable_delete
      BEFORE DELETE ON automation_instruction_revisions
      BEGIN SELECT RAISE(ABORT, 'Automation instruction revisions are immutable'); END`,
  `CREATE TRIGGER space_task_events_state_version AFTER INSERT ON space_task_events
      BEGIN
        UPDATE space_task_events SET state_version = (SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id)
        WHERE event_id = NEW.event_id;
      END`,
  `CREATE TRIGGER space_task_revisions_immutable_update BEFORE UPDATE ON space_task_revisions
      BEGIN SELECT RAISE(ABORT, 'Work history versions are immutable'); END`,
  `CREATE TRIGGER task_proposal_revisions_immutable_update BEFORE UPDATE ON task_proposal_revisions
      BEGIN SELECT RAISE(ABORT, 'Work history versions are immutable'); END`,
  `CREATE TRIGGER space_revisions_immutable_update BEFORE UPDATE ON space_revisions
      BEGIN SELECT RAISE(ABORT, 'Context history versions are immutable'); END`,
  `CREATE TRIGGER session_revisions_immutable_update BEFORE UPDATE ON session_revisions
      BEGIN SELECT RAISE(ABORT, 'Context history versions are immutable'); END`,
  `CREATE TRIGGER automation_configuration_revisions_insert AFTER INSERT ON scheduled_tasks WHEN NEW.purpose = 'user_automation' AND NEW.builtin = 0
      BEGIN
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT NEW.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = NEW.task_id), 0) + 1, 'created', json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER automation_configuration_revisions_update BEFORE UPDATE OF name, description, description_source, enabled, auto_approve, tool_scope, purpose, owner_space_id, owner_task_id, instruction_revision_id ON scheduled_tasks
      WHEN (NEW.purpose = 'user_automation' AND NEW.builtin = 0) AND json_object('name', OLD.name, 'description', OLD.description, 'description_source', OLD.description_source, 'enabled', OLD.enabled, 'auto_approve', OLD.auto_approve, 'tool_scope', OLD.tool_scope, 'purpose', OLD.purpose, 'owner_space_id', OLD.owner_space_id, 'owner_task_id', OLD.owner_task_id, 'instruction_revision_id', OLD.instruction_revision_id) IS NOT json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id)
      BEGIN
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT OLD.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = OLD.task_id), 0) + 1, 'baseline', json_object('name', OLD.name, 'description', OLD.description, 'description_source', OLD.description_source, 'enabled', OLD.enabled, 'auto_approve', OLD.auto_approve, 'tool_scope', OLD.tool_scope, 'purpose', OLD.purpose, 'owner_space_id', OLD.owner_space_id, 'owner_task_id', OLD.owner_task_id, 'instruction_revision_id', OLD.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = OLD.task_id);
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT NEW.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = NEW.task_id), 0) + 1, 'changed', json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER automation_configuration_revisions_immutable_update BEFORE UPDATE ON automation_configuration_revisions
      BEGIN SELECT RAISE(ABORT, 'Context history versions are immutable'); END`,
  "CREATE TRIGGER session_membership_changes_immutable_update BEFORE UPDATE ON session_membership_changes BEGIN SELECT RAISE(ABORT, 'Membership links are immutable'); END",
  `CREATE TRIGGER question_answer_recorded AFTER UPDATE OF resolution ON run_questions
      WHEN OLD.resolution IS NULL AND NEW.resolution IS NOT NULL BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id,
        kind, answer_kind, choice_id, choice_ids_json, occurred_at, recorded_at)
      VALUES (NEW.question_id, (SELECT session_id FROM chat_runs WHERE run_id = NEW.run_id),
        NEW.run_id, NEW.tool_call_id, 'answered',
        json_extract(NEW.resolution, '$.answer.kind'),
        CASE WHEN json_extract(NEW.resolution, '$.answer.kind') = 'choice'
          THEN json_extract(NEW.resolution, '$.answer.choice_id') ELSE NULL END,
        CASE WHEN json_extract(NEW.resolution, '$.answer.kind') = 'choices'
            AND json_array_length(NEW.resolution, '$.answer.choice_ids') BETWEEN 1 AND 6
          THEN json_extract(NEW.resolution, '$.answer.choice_ids') ELSE NULL END,
        json_extract(NEW.resolution, '$.resolved_at'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER question_closure_recorded AFTER UPDATE OF closed_at ON run_questions
      WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id, kind, occurred_at, recorded_at)
      VALUES (NEW.question_id, (SELECT session_id FROM chat_runs WHERE run_id = NEW.run_id),
        NEW.run_id, NEW.tool_call_id, 'closed', NEW.closed_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER question_decision_before_delete BEFORE DELETE ON run_questions BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id,
        kind, answer_kind, choice_id, choice_ids_json, occurred_at, recorded_at)
      SELECT OLD.question_id, (SELECT session_id FROM chat_runs WHERE run_id = OLD.run_id),
        OLD.run_id, OLD.tool_call_id, 'baseline_answered',
        json_extract(OLD.resolution, '$.answer.kind'),
        CASE WHEN json_extract(OLD.resolution, '$.answer.kind') = 'choice'
          THEN json_extract(OLD.resolution, '$.answer.choice_id') ELSE NULL END,
        CASE WHEN json_extract(OLD.resolution, '$.answer.kind') = 'choices'
            AND json_array_length(OLD.resolution, '$.answer.choice_ids') BETWEEN 1 AND 6
          THEN json_extract(OLD.resolution, '$.answer.choice_ids') ELSE NULL END,
        json_extract(OLD.resolution, '$.resolved_at'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE OLD.resolution IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM question_decisions WHERE question_id = OLD.question_id
          AND kind IN ('answered', 'baseline_answered'));
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id, kind, occurred_at, recorded_at)
      SELECT OLD.question_id, (SELECT session_id FROM chat_runs WHERE run_id = OLD.run_id),
        OLD.run_id, OLD.tool_call_id, 'baseline_closed', OLD.closed_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE OLD.closed_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM question_decisions WHERE question_id = OLD.question_id
          AND kind IN ('closed', 'baseline_closed'));
    END`,
  `CREATE TRIGGER tool_approval_decision_recorded AFTER UPDATE OF status ON tool_approvals
      WHEN OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') AND NEW.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      VALUES (NEW.run_id, NEW.tool_call_id, NEW.session_id, NEW.tool_name, 'resolved',
        NEW.status, NEW.requested_at, NEW.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER tool_approval_decision_before_reuse BEFORE UPDATE OF status ON tool_approvals
      WHEN OLD.status IN ('approved', 'rejected') AND NEW.status = 'pending' AND OLD.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      SELECT OLD.run_id, OLD.tool_call_id, OLD.session_id, OLD.tool_name, 'baseline',
        OLD.status, OLD.requested_at, OLD.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE NOT EXISTS (SELECT 1 FROM tool_approval_decisions
        WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id);
    END`,
  `CREATE TRIGGER tool_approval_decision_before_delete BEFORE DELETE ON tool_approvals
      WHEN OLD.status IN ('approved', 'rejected') AND OLD.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      SELECT OLD.run_id, OLD.tool_call_id, OLD.session_id, OLD.tool_name, 'baseline',
        OLD.status, OLD.requested_at, OLD.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE NOT EXISTS (SELECT 1 FROM tool_approval_decisions
        WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id);
    END`,
  `CREATE TRIGGER question_decisions_immutable BEFORE UPDATE ON question_decisions
      BEGIN SELECT RAISE(ABORT, 'Question decision receipts are immutable'); END`,
  `CREATE TRIGGER tool_approval_decisions_immutable BEFORE UPDATE ON tool_approval_decisions
      BEGIN SELECT RAISE(ABORT, 'Approval decision receipts are immutable'); END`,
  "CREATE TRIGGER space_task_mutation_links_immutable BEFORE UPDATE ON space_task_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END",
  "CREATE TRIGGER task_proposal_mutation_links_immutable BEFORE UPDATE ON task_proposal_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END",
  "CREATE TRIGGER space_mutation_links_immutable BEFORE UPDATE ON space_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END",
  "CREATE TRIGGER session_mutation_links_immutable BEFORE UPDATE ON session_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END",
  "CREATE TRIGGER automation_configuration_mutation_links_immutable BEFORE UPDATE ON automation_configuration_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END",
  `CREATE TRIGGER pending_decision_visibility_immutable_agent_edge
    BEFORE UPDATE OF session_type, parent_session_id, parent_run_id,
      parent_tool_call_id ON sessions
    WHEN OLD.session_type IS NOT NEW.session_type OR
      (OLD.session_type = 'agent' AND (
        OLD.parent_session_id IS NOT NEW.parent_session_id OR
        OLD.parent_run_id IS NOT NEW.parent_run_id OR
        OLD.parent_tool_call_id IS NOT NEW.parent_tool_call_id))
    BEGIN SELECT RAISE(ABORT, 'Agent delegation is immutable'); END`,
  `CREATE TRIGGER pending_decision_visibility_run_immutable_identity
      BEFORE UPDATE OF run_id, tool_call_id ON tool_approvals
      WHEN OLD.run_id IS NOT NEW.run_id OR OLD.tool_call_id IS NOT NEW.tool_call_id
      BEGIN SELECT RAISE(ABORT, 'Decision source identity is immutable'); END`,
  `CREATE TRIGGER pending_decision_visibility_deferred_immutable_identity
      BEFORE UPDATE OF run_id, tool_call_id ON deferred_tool_calls
      WHEN OLD.run_id IS NOT NEW.run_id OR OLD.tool_call_id IS NOT NEW.tool_call_id
      BEGIN SELECT RAISE(ABORT, 'Decision source identity is immutable'); END`,
  `CREATE TRIGGER worker_attempt_state
      AFTER UPDATE OF status ON chat_runs
      BEGIN
        UPDATE automation_runs
        SET status = CASE WHEN NEW.status IN ('pending', 'running', 'backgrounded') THEN 'running'
            WHEN NEW.status IN ('completed', 'cancelled', 'interrupted') THEN NEW.status
            ELSE 'failed' END,
          ended_at = NEW.ended_at,
          disposition = CASE WHEN NEW.status IN ('pending', 'running', 'backgrounded') THEN NULL
            WHEN NEW.status = 'completed' THEN CASE
              WHEN EXISTS (SELECT 1 FROM run_questions WHERE run_id = NEW.run_id AND resolution IS NULL AND closed_at IS NULL)
                THEN 'needs_you'
              WHEN (
  json_extract(NEW.metadata_json, '$.no_change_reason') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM tool_calls AS call
    WHERE call.run_id = NEW.run_id AND CASE
  WHEN call.changes_state = 0 OR call.status IN ('ready', 'paused') THEN 'none'
  WHEN call.effect IN ('none', 'run_record') THEN 'none'
  WHEN COALESCE(json_extract(call.result_json, '$.host.mutation_receipt.outcome'), 'unknown') = 'no_op' THEN 'none'
  WHEN call.status = 'completed' AND json_extract(call.result_json, '$.is_error') = 0
    AND ((call.tool_name IN ('space_task_update', 'task_update')
        AND (json_type(call.arguments_json, '$.patch.next_attempt_at') IS NOT NULL
          OR json_type(call.arguments_json, '$.patch.continuation_context') IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM json_each(call.arguments_json, '$.patch')
          WHERE key NOT IN ('next_attempt_at', 'continuation_context')))
      OR (call.tool_name = 'task_wait'
        AND json_type(call.arguments_json, '$.next_attempt_at') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(call.arguments_json)
          WHERE key NOT IN ('space_id', 'key', 'expected_updated_at', 'next_attempt_at', 'continuation_context'))))
    AND EXISTS (SELECT 1 FROM automation_runs AS attempt
      JOIN space_tasks AS task ON task.item_id = attempt.item_id
      WHERE attempt.chat_run_id = call.run_id AND attempt.task_id IS NOT NULL
        AND attempt.purpose = 'task_execution'
        AND task.stable_key = json_extract(call.arguments_json, '$.key')) THEN 'none'
  WHEN call.effect = 'arden_db' THEN 'arden'
  WHEN json_extract(call.result_json, '$.host.mutation_receipt.outcome') = 'applied' THEN 'applied'
  ELSE 'uncertain'
END != 'none')
  AND NOT EXISTS (SELECT 1 FROM tool_calls AS news WHERE news.run_id = NEW.run_id
    AND news.effect = 'run_record'
    AND COALESCE(json_extract(news.result_json, '$.is_error'), 0) = 0
    AND json_extract(news.arguments_json, '$.event') = 'news'
    AND news.started_at >= COALESCE((SELECT MAX(declared.started_at) FROM tool_calls AS declared
      WHERE declared.run_id = NEW.run_id AND declared.effect = 'run_record'
        AND COALESCE(json_extract(declared.result_json, '$.is_error'), 0) = 0
        AND 'no_change' IN (json_extract(declared.arguments_json, '$.event'),
          json_extract(declared.arguments_json, '$.kind'))), ''))
  AND NOT EXISTS (SELECT 1 FROM tool_calls AS failed WHERE failed.run_id = NEW.run_id
    AND json_extract(failed.result_json, '$.is_error') = 1
    AND COALESCE(json_extract(failed.result_json, '$.data.outcome'), '') != 'invalid_arguments'
    AND COALESCE(failed.ended_at, '9') >= COALESCE((SELECT MAX(declared.started_at) FROM tool_calls AS declared
      WHERE declared.run_id = NEW.run_id AND declared.effect = 'run_record'
        AND COALESCE(json_extract(declared.result_json, '$.is_error'), 0) = 0
        AND 'no_change' IN (json_extract(declared.arguments_json, '$.event'),
          json_extract(declared.arguments_json, '$.kind'))), ''))
  AND NOT EXISTS (SELECT 1 FROM run_questions AS question WHERE question.run_id = NEW.run_id)
) THEN 'no_change'
              ELSE 'completed' END
            ELSE 'failed' END,
          result = CASE WHEN NEW.status = 'completed' THEN COALESCE(
            json_extract(NEW.metadata_json, '$.terminal_result.text'),
            (SELECT json_extract(message_json, '$.content') FROM session_messages
              WHERE session_id = NEW.session_id AND message_id = NEW.assistant_message_id)
          ) ELSE NULL END,
          error = NEW.error_message
        WHERE chat_run_id = NEW.run_id AND task_id IS NULL;
        UPDATE automation_runs
        SET outcome = CASE WHEN status = 'running' THEN NULL
            WHEN status IN ('failed', 'cancelled', 'interrupted') THEN status
            WHEN disposition = 'needs_you' THEN 'needs_you'
            WHEN EXISTS (SELECT 1 FROM run_sidecars AS sidecar WHERE sidecar.run_id = automation_runs.chat_run_id
              AND json_extract(sidecar.evidence_json, '$.automation_outcome') IS NOT NULL) THEN 'blocked'
            WHEN disposition = 'no_change' THEN 'no_change'
            ELSE 'finished' END
        WHERE chat_run_id = NEW.run_id AND task_id IS NULL;
      END`,
  `CREATE TRIGGER sessions_legacy_context_revision
      AFTER UPDATE OF messages ON sessions
      WHEN OLD.context_from_seq IS NULL AND NEW.context_from_seq IS NULL
        AND OLD.messages IS NOT NEW.messages
      BEGIN
        UPDATE sessions SET legacy_context_revision = legacy_context_revision + 1
        WHERE session_id = NEW.session_id;
      END`,
  `CREATE TRIGGER pending_decision_visibility_run_insert
      AFTER INSERT ON tool_approvals WHEN NEW.status = 'pending'
      BEGIN SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE nodes = 0 OR roots = 0 OR invalid_edges > 0; INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis, approval_run_id, approval_tool_call_id,
      deferred_run_id, deferred_tool_call_id)
    SELECT routes.viewer_session_id, 'run', NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis,
      NEW.run_id, NEW.tool_call_id, NULL, NULL
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      UNION ALL
      SELECT parent.session_id, 'side_outcome_recovery_v1'
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready'
        AND json_valid(fork.request_json)
        AND json_extract(fork.request_json, '$.disposition') = 'disposable'
      JOIN sessions AS parent ON parent.session_id = fork.source_session_id
        AND parent.session_type = 'chat'
      WHERE lineage.session_type = 'chat' AND NEW.kind = 'tool_outcome'
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id AND NEW.kind = 'tool_approval'
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending'; END`,
  `CREATE TRIGGER pending_decision_visibility_run_update
      AFTER UPDATE OF status, session_id, kind ON tool_approvals
      BEGIN
        DELETE FROM pending_decision_visibility
          WHERE source_kind = 'run' AND run_id = OLD.run_id
            AND tool_call_id = OLD.tool_call_id;
        DELETE FROM pending_decision_visibility_unresolved
          WHERE source_kind = 'run' AND run_id = OLD.run_id
            AND tool_call_id = OLD.tool_call_id;
        SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE NEW.status = 'pending' AND (nodes = 0 OR roots = 0 OR invalid_edges > 0);
        INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis, approval_run_id, approval_tool_call_id,
      deferred_run_id, deferred_tool_call_id)
    SELECT routes.viewer_session_id, 'run', NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis,
      NEW.run_id, NEW.tool_call_id, NULL, NULL
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      UNION ALL
      SELECT parent.session_id, 'side_outcome_recovery_v1'
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready'
        AND json_valid(fork.request_json)
        AND json_extract(fork.request_json, '$.disposition') = 'disposable'
      JOIN sessions AS parent ON parent.session_id = fork.source_session_id
        AND parent.session_type = 'chat'
      WHERE lineage.session_type = 'chat' AND NEW.kind = 'tool_outcome'
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id AND NEW.kind = 'tool_approval'
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending';
      END`,
  `CREATE TRIGGER pending_decision_visibility_deferred_insert
      AFTER INSERT ON deferred_tool_calls WHEN NEW.status = 'pending'
      BEGIN SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE nodes = 0 OR roots = 0 OR invalid_edges > 0; INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis, approval_run_id, approval_tool_call_id,
      deferred_run_id, deferred_tool_call_id)
    SELECT routes.viewer_session_id, 'deferred', NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis,
      NULL, NULL, NEW.run_id, NEW.tool_call_id
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending'; END`,
  `CREATE TRIGGER pending_decision_visibility_deferred_update
      AFTER UPDATE OF status, session_id ON deferred_tool_calls
      BEGIN
        DELETE FROM pending_decision_visibility
          WHERE source_kind = 'deferred' AND run_id = OLD.run_id
            AND tool_call_id = OLD.tool_call_id;
        DELETE FROM pending_decision_visibility_unresolved
          WHERE source_kind = 'deferred' AND run_id = OLD.run_id
            AND tool_call_id = OLD.tool_call_id;
        SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE NEW.status = 'pending' AND (nodes = 0 OR roots = 0 OR invalid_edges > 0);
        INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis, approval_run_id, approval_tool_call_id,
      deferred_run_id, deferred_tool_call_id)
    SELECT routes.viewer_session_id, 'deferred', NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis,
      NULL, NULL, NEW.run_id, NEW.tool_call_id
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending';
      END`,
  `CREATE TRIGGER sessions_archive_drops_pending
      AFTER UPDATE OF archived_at ON sessions
      WHEN NEW.archived_at IS NOT NULL
      BEGIN
        DELETE FROM session_pending_archives WHERE session_id = NEW.session_id;
      END`,
  `CREATE TRIGGER space_conversation_session_guard
      BEFORE UPDATE OF space_id, session_type, parent_session_id, parent_message_id, archived_at ON sessions
      WHEN EXISTS (SELECT 1 FROM space_conversations WHERE session_id = OLD.session_id
        AND (NEW.space_id IS NOT space_id OR NEW.session_type != 'chat'
          OR NEW.parent_session_id IS NOT NULL OR NEW.parent_message_id IS NOT NULL
          OR (NEW.archived_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM spaces
            WHERE spaces.space_id = space_conversations.space_id AND spaces.archived_at IS NOT NULL))))
      BEGIN SELECT RAISE(ABORT, 'Space conversation cannot be moved or archived separately'); END`,
  `CREATE TRIGGER chat_runs_immutable_context
      BEFORE UPDATE OF metadata_json ON chat_runs
      WHEN (json_extract(OLD.metadata_json, '$.run_context') IS NOT NULL
        AND (json_remove(json_extract(NEW.metadata_json, '$.run_context'), '$.belongs_to')
            IS NOT json_remove(json_extract(OLD.metadata_json, '$.run_context'), '$.belongs_to')
          OR (json_type(OLD.metadata_json, '$.run_context.belongs_to') IS NOT NULL
            AND json_extract(NEW.metadata_json, '$.run_context.belongs_to')
              IS NOT json_extract(OLD.metadata_json, '$.run_context.belongs_to'))))
        OR (json_extract(OLD.metadata_json, '$.run_policy') IS NOT NULL
        AND json_extract(NEW.metadata_json, '$.run_policy') IS NOT json_extract(OLD.metadata_json, '$.run_policy'))
      BEGIN
        SELECT RAISE(ABORT, 'Run origin and Task binding are immutable');
      END`,
  `CREATE TRIGGER browser_procedure_revision_immutable BEFORE UPDATE ON browser_procedure_revisions
      BEGIN SELECT RAISE(ABORT, 'Browser procedure revisions are immutable'); END`,
  `CREATE TRIGGER permission_changes_immutable BEFORE UPDATE ON permission_changes
      BEGIN SELECT RAISE(ABORT, 'Permission history is immutable'); END`,
  `CREATE TRIGGER space_archive_drops_rules AFTER UPDATE OF archived_at ON spaces
      WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL BEGIN
      DELETE FROM permission_rules WHERE list_kind = 'space' AND space_id = NEW.space_id;
    END`,
  `CREATE TRIGGER space_revisions_insert AFTER INSERT ON spaces WHEN 1
      BEGIN
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT NEW.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = NEW.space_id), 0) + 1, 'created', json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'archived_at', NEW.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER space_revisions_update BEFORE UPDATE OF name, instructions, instructions_source, page_path, page_id, inference_policy, archived_at ON spaces
      WHEN (1) AND json_object('name', OLD.name, 'instructions', OLD.instructions, 'instructions_source', OLD.instructions_source, 'page_path', OLD.page_path, 'page_id', OLD.page_id, 'inference_policy', OLD.inference_policy, 'archived_at', OLD.archived_at) IS NOT json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'archived_at', NEW.archived_at)
      BEGIN
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT OLD.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = OLD.space_id), 0) + 1, 'baseline', json_object('name', OLD.name, 'instructions', OLD.instructions, 'instructions_source', OLD.instructions_source, 'page_path', OLD.page_path, 'page_id', OLD.page_id, 'inference_policy', OLD.inference_policy, 'archived_at', OLD.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = OLD.space_id);
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT NEW.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = NEW.space_id), 0) + 1, 'changed', json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'archived_at', NEW.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER space_revoke_task_attempts AFTER UPDATE OF archived_at, inference_policy ON spaces
      WHEN (NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL)
        OR (json_extract(OLD.inference_policy, '$.enabled') = 1 AND json_extract(NEW.inference_policy, '$.enabled') = 0)
      BEGIN
        UPDATE spaces SET policy_generation = policy_generation + 1 WHERE space_id = NEW.space_id;
        UPDATE space_tasks SET generation = generation + 1 WHERE space_id = NEW.space_id;
        UPDATE automation_deliveries SET status = 'discarded',
          payload = json_set(payload, '$.withdrawal', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'reason', 'space_policy_changed'))
          WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'answer'
            AND json_extract(payload, '$.context.task.item_id') IN
              (SELECT item_id FROM space_tasks WHERE space_id = NEW.space_id);
      END`,
  `CREATE TRIGGER session_revisions_insert AFTER INSERT ON sessions WHEN 1
      BEGIN
        INSERT INTO session_revisions (session_id, version, kind, state_json, recorded_at) SELECT NEW.session_id, COALESCE((SELECT MAX(version) FROM session_revisions WHERE session_id = NEW.session_id), 0) + 1, 'created', json_object('name', NEW.name, 'archived_at', NEW.archived_at, 'session_type', NEW.session_type, 'origin_automation_id', NEW.origin_automation_id, 'parent_session_id', NEW.parent_session_id, 'parent_run_id', NEW.parent_run_id, 'parent_tool_call_id', NEW.parent_tool_call_id, 'parent_message_id', NEW.parent_message_id, 'space_id', NEW.space_id, 'chat_model', NEW.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (NEW.metadata IS NULL OR json_valid(NEW.metadata))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER session_revisions_update BEFORE UPDATE OF name, archived_at, session_type, origin_automation_id, parent_session_id, parent_run_id, parent_tool_call_id, parent_message_id, space_id, chat_model, metadata ON sessions
      WHEN (1) AND json_object('name', OLD.name, 'archived_at', OLD.archived_at, 'session_type', OLD.session_type, 'origin_automation_id', OLD.origin_automation_id, 'parent_session_id', OLD.parent_session_id, 'parent_run_id', OLD.parent_run_id, 'parent_tool_call_id', OLD.parent_tool_call_id, 'parent_message_id', OLD.parent_message_id, 'space_id', OLD.space_id, 'chat_model', OLD.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(OLD.metadata) THEN OLD.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (OLD.metadata IS NULL OR json_valid(OLD.metadata))) IS NOT json_object('name', NEW.name, 'archived_at', NEW.archived_at, 'session_type', NEW.session_type, 'origin_automation_id', NEW.origin_automation_id, 'parent_session_id', NEW.parent_session_id, 'parent_run_id', NEW.parent_run_id, 'parent_tool_call_id', NEW.parent_tool_call_id, 'parent_message_id', NEW.parent_message_id, 'space_id', NEW.space_id, 'chat_model', NEW.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (NEW.metadata IS NULL OR json_valid(NEW.metadata)))
      BEGIN
        INSERT INTO session_revisions (session_id, version, kind, state_json, recorded_at) SELECT OLD.session_id, COALESCE((SELECT MAX(version) FROM session_revisions WHERE session_id = OLD.session_id), 0) + 1, 'baseline', json_object('name', OLD.name, 'archived_at', OLD.archived_at, 'session_type', OLD.session_type, 'origin_automation_id', OLD.origin_automation_id, 'parent_session_id', OLD.parent_session_id, 'parent_run_id', OLD.parent_run_id, 'parent_tool_call_id', OLD.parent_tool_call_id, 'parent_message_id', OLD.parent_message_id, 'space_id', OLD.space_id, 'chat_model', OLD.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(OLD.metadata) THEN OLD.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (OLD.metadata IS NULL OR json_valid(OLD.metadata))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM session_revisions WHERE session_id = OLD.session_id);
        INSERT INTO session_revisions (session_id, version, kind, state_json, recorded_at) SELECT NEW.session_id, COALESCE((SELECT MAX(version) FROM session_revisions WHERE session_id = NEW.session_id), 0) + 1, 'changed', json_object('name', NEW.name, 'archived_at', NEW.archived_at, 'session_type', NEW.session_type, 'origin_automation_id', NEW.origin_automation_id, 'parent_session_id', NEW.parent_session_id, 'parent_run_id', NEW.parent_run_id, 'parent_tool_call_id', NEW.parent_tool_call_id, 'parent_message_id', NEW.parent_message_id, 'space_id', NEW.space_id, 'chat_model', NEW.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (NEW.metadata IS NULL OR json_valid(NEW.metadata))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER task_revoke_attempts AFTER UPDATE OF status, owner ON space_tasks
      WHEN (NEW.status <> OLD.status AND NEW.status <> 'open')
        OR NEW.owner <> OLD.owner
      BEGIN
        UPDATE space_tasks SET generation = OLD.generation + 1 WHERE item_id = NEW.item_id;
        UPDATE run_questions SET closed_at = NEW.updated_at
          WHERE resolution IS NULL AND closed_at IS NULL
            AND (NEW.status IN ('done', 'cancelled') OR NEW.owner <> OLD.owner)
            AND run_id IN (SELECT run_id FROM chat_runs
              WHERE json_extract(metadata_json, '$.run_context.task.item_id') = NEW.item_id);
        UPDATE deferred_tool_calls SET status = 'rejected', resolved_at = NEW.updated_at
          WHERE status = 'pending'
            AND (NEW.status IN ('done', 'cancelled') OR NEW.owner <> OLD.owner)
            AND run_id IN (SELECT run_id FROM chat_runs
              WHERE json_extract(metadata_json, '$.run_context.task.item_id') = NEW.item_id);
        UPDATE automation_deliveries SET status = 'discarded',
          payload = json_set(payload, '$.withdrawal', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'reason', 'task_changed'))
          WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'answer'
            AND json_extract(payload, '$.context.task.item_id') = NEW.item_id;
      END`,
  `CREATE TRIGGER task_clear_hold AFTER UPDATE OF blocked, waiting_on, generation, status ON space_tasks
      WHEN NEW.blocked = 0 OR NEW.waiting_on IS NOT OLD.waiting_on OR NEW.generation <> OLD.generation
        OR NEW.status <> 'open'
      BEGIN
        DELETE FROM space_task_holds WHERE item_id = NEW.item_id
          AND (NEW.blocked = 0 OR NEW.waiting_on IS NOT OLD.waiting_on
            OR NEW.status <> 'open');
        UPDATE space_task_holds SET task_generation = NEW.generation WHERE item_id = NEW.item_id;
      END`,
  `CREATE TRIGGER space_task_revisions_insert AFTER INSERT ON space_tasks
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'created', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER space_task_revisions_update BEFORE UPDATE OF space_id, home_session_id, stable_key, text, body, status, owner, runs_in, token_budget, blocked, waiting_on, due_at, next_attempt_at, completed_at, created_by, capture, continuation_context, origin_message_id, original_body ON space_tasks
      WHEN NEW.space_id IS NOT OLD.space_id OR NEW.home_session_id IS NOT OLD.home_session_id OR NEW.stable_key IS NOT OLD.stable_key OR NEW.text IS NOT OLD.text OR NEW.body IS NOT OLD.body OR NEW.status IS NOT OLD.status OR NEW.owner IS NOT OLD.owner OR NEW.runs_in IS NOT OLD.runs_in OR NEW.token_budget IS NOT OLD.token_budget OR NEW.blocked IS NOT OLD.blocked OR NEW.waiting_on IS NOT OLD.waiting_on OR NEW.due_at IS NOT OLD.due_at OR NEW.next_attempt_at IS NOT OLD.next_attempt_at OR NEW.completed_at IS NOT OLD.completed_at OR NEW.created_by IS NOT OLD.created_by OR NEW.capture IS NOT OLD.capture OR NEW.continuation_context IS NOT OLD.continuation_context OR NEW.origin_message_id IS NOT OLD.origin_message_id OR NEW.original_body IS NOT OLD.original_body
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT OLD.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = OLD.item_id), 0) + 1, 'baseline', json_object('space_id', OLD.space_id, 'home_session_id', OLD.home_session_id, 'stable_key', OLD.stable_key, 'text', OLD.text, 'body', OLD.body, 'status', OLD.status, 'owner', OLD.owner, 'runs_in', OLD.runs_in, 'token_budget', OLD.token_budget, 'blocked', OLD.blocked, 'waiting_on', OLD.waiting_on, 'due_at', OLD.due_at, 'next_attempt_at', OLD.next_attempt_at, 'completed_at', OLD.completed_at, 'created_by', OLD.created_by, 'capture', OLD.capture, 'continuation_context', OLD.continuation_context, 'origin_message_id', OLD.origin_message_id, 'original_body', OLD.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = OLD.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = OLD.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'changed', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER space_task_revisions_source_insert AFTER INSERT ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> NEW.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = NEW.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = NEW.item_id;
      END`,
  `CREATE TRIGGER space_task_revisions_source_delete BEFORE DELETE ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = OLD.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> OLD.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = OLD.item_id;
      END`,
  `CREATE TRIGGER chat_upload_unlisted_ai
      AFTER INSERT ON session_messages
      WHEN new.role = 'user' AND instr(new.message_json, '/uploads/') > 0 BEGIN
        INSERT OR IGNORE INTO chat_upload_unlisted(message_rowid) VALUES (new.message_rowid);
      END`,
  `CREATE TRIGGER chat_upload_unlisted_au
      AFTER UPDATE OF role, message_json ON session_messages
      WHEN instr(new.message_json, '/uploads/') > 0 OR instr(old.message_json, '/uploads/') > 0
      BEGIN
        INSERT OR IGNORE INTO chat_upload_unlisted(message_rowid) VALUES (new.message_rowid);
      END`,
  `CREATE TRIGGER chat_upload_unlisted_ad
      AFTER DELETE ON session_messages BEGIN
        DELETE FROM chat_upload_unlisted WHERE message_rowid = old.message_rowid;
        DELETE FROM chat_upload_refs WHERE message_rowid = old.message_rowid;
      END`,
  `CREATE TRIGGER automation_delivery_runs_ai
      AFTER INSERT ON automation_deliveries
      WHEN json_type(new.payload, '$.runIds') = 'array' BEGIN
        INSERT OR IGNORE INTO automation_delivery_runs(run_id, delivery_id)
          SELECT member.value, new.delivery_id FROM json_each(new.payload, '$.runIds') AS member
          WHERE member.type = 'text' AND length(member.value) > 0;
      END`,
  `CREATE TRIGGER automation_delivery_runs_au
      AFTER UPDATE OF payload ON automation_deliveries BEGIN
        DELETE FROM automation_delivery_runs WHERE delivery_id = new.delivery_id;
        INSERT OR IGNORE INTO automation_delivery_runs(run_id, delivery_id)
          SELECT member.value, new.delivery_id FROM json_each(new.payload, '$.runIds') AS member
          WHERE member.type = 'text' AND length(member.value) > 0;
      END`,
  `CREATE TRIGGER session_sizes_message_ai
      AFTER INSERT ON session_messages BEGIN
        INSERT INTO session_sizes(session_id, message_json_bytes, search_text_bytes)
          VALUES (new.session_id, octet_length(new.message_json), COALESCE(octet_length(new.search_text), 0))
          ON CONFLICT(session_id) DO UPDATE SET
            message_json_bytes = message_json_bytes + excluded.message_json_bytes,
            search_text_bytes = search_text_bytes + excluded.search_text_bytes;
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes + octet_length(new.message_json),
            search_text_bytes = search_text_bytes + COALESCE(octet_length(new.search_text), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = new.session_id);
      END`,
  `CREATE TRIGGER session_sizes_message_ad
      AFTER DELETE ON session_messages BEGIN
        UPDATE session_sizes SET
            message_json_bytes = message_json_bytes - octet_length(old.message_json),
            search_text_bytes = search_text_bytes - COALESCE(octet_length(old.search_text), 0)
          WHERE session_id = old.session_id;
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes - octet_length(old.message_json),
            search_text_bytes = search_text_bytes - COALESCE(octet_length(old.search_text), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = old.session_id);
      END`,
  `CREATE TRIGGER session_sizes_message_au
      AFTER UPDATE OF session_id, message_json, search_text ON session_messages BEGIN
        UPDATE session_sizes SET
            message_json_bytes = message_json_bytes - octet_length(old.message_json),
            search_text_bytes = search_text_bytes - COALESCE(octet_length(old.search_text), 0)
          WHERE session_id = old.session_id;
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes - octet_length(old.message_json),
            search_text_bytes = search_text_bytes - COALESCE(octet_length(old.search_text), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = old.session_id);
        INSERT INTO session_sizes(session_id, message_json_bytes, search_text_bytes)
          VALUES (new.session_id, octet_length(new.message_json), COALESCE(octet_length(new.search_text), 0))
          ON CONFLICT(session_id) DO UPDATE SET
            message_json_bytes = message_json_bytes + excluded.message_json_bytes,
            search_text_bytes = search_text_bytes + excluded.search_text_bytes;
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes + octet_length(new.message_json),
            search_text_bytes = search_text_bytes + COALESCE(octet_length(new.search_text), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = new.session_id);
      END`,
  `CREATE TRIGGER session_sizes_run_ai
      AFTER INSERT ON chat_runs BEGIN
        INSERT INTO session_sizes(session_id, run_bytes) VALUES (new.session_id, COALESCE(octet_length(new.metadata_json), 0) + COALESCE(octet_length(new.error_message), 0))
          ON CONFLICT(session_id) DO UPDATE SET run_bytes = run_bytes + excluded.run_bytes;
        UPDATE session_type_sizes SET run_bytes = run_bytes + COALESCE(octet_length(new.metadata_json), 0) + COALESCE(octet_length(new.error_message), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = new.session_id);
      END`,
  `CREATE TRIGGER session_sizes_run_ad
      AFTER DELETE ON chat_runs BEGIN
        UPDATE session_sizes SET run_bytes = run_bytes - (COALESCE(octet_length(old.metadata_json), 0) + COALESCE(octet_length(old.error_message), 0))
          WHERE session_id = old.session_id;
        UPDATE session_type_sizes SET run_bytes = run_bytes - (COALESCE(octet_length(old.metadata_json), 0) + COALESCE(octet_length(old.error_message), 0))
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = old.session_id);
      END`,
  `CREATE TRIGGER session_sizes_run_au
      AFTER UPDATE OF session_id, metadata_json, error_message ON chat_runs BEGIN
        UPDATE session_sizes SET run_bytes = run_bytes - (COALESCE(octet_length(old.metadata_json), 0) + COALESCE(octet_length(old.error_message), 0))
          WHERE session_id = old.session_id;
        UPDATE session_type_sizes SET run_bytes = run_bytes - (COALESCE(octet_length(old.metadata_json), 0) + COALESCE(octet_length(old.error_message), 0))
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = old.session_id);
        INSERT INTO session_sizes(session_id, run_bytes) VALUES (new.session_id, COALESCE(octet_length(new.metadata_json), 0) + COALESCE(octet_length(new.error_message), 0))
          ON CONFLICT(session_id) DO UPDATE SET run_bytes = run_bytes + excluded.run_bytes;
        UPDATE session_type_sizes SET run_bytes = run_bytes + COALESCE(octet_length(new.metadata_json), 0) + COALESCE(octet_length(new.error_message), 0)
          WHERE session_type = (SELECT session_type FROM sessions WHERE session_id = new.session_id);
      END`,
  `CREATE TRIGGER session_sizes_session_ai
      AFTER INSERT ON sessions BEGIN
        INSERT OR IGNORE INTO session_sizes(session_id) VALUES (new.session_id);
        INSERT INTO session_type_sizes(session_type, message_json_bytes, search_text_bytes,
            run_bytes, own_bytes, sessions, archived)
          VALUES (new.session_type, COALESCE((SELECT message_json_bytes FROM session_sizes WHERE session_id = new.session_id), 0), COALESCE((SELECT search_text_bytes FROM session_sizes WHERE session_id = new.session_id), 0),
            COALESCE((SELECT run_bytes FROM session_sizes WHERE session_id = new.session_id), 0), COALESCE(octet_length(new.messages), 0) + COALESCE(octet_length(new.metadata), 0) + COALESCE(octet_length(new.name), 0), 1, new.archived_at IS NOT NULL)
          ON CONFLICT(session_type) DO UPDATE SET
            message_json_bytes = message_json_bytes + excluded.message_json_bytes,
            search_text_bytes = search_text_bytes + excluded.search_text_bytes,
            run_bytes = run_bytes + excluded.run_bytes,
            own_bytes = own_bytes + excluded.own_bytes,
            sessions = sessions + 1,
            archived = archived + excluded.archived;
      END`,
  `CREATE TRIGGER session_sizes_session_ad
      AFTER DELETE ON sessions BEGIN
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes - COALESCE((SELECT message_json_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            search_text_bytes = search_text_bytes - COALESCE((SELECT search_text_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            run_bytes = run_bytes - COALESCE((SELECT run_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            own_bytes = own_bytes - (COALESCE(octet_length(old.messages), 0) + COALESCE(octet_length(old.metadata), 0) + COALESCE(octet_length(old.name), 0)),
            sessions = sessions - 1,
            archived = archived - (old.archived_at IS NOT NULL)
          WHERE session_type = old.session_type;
        DELETE FROM session_sizes WHERE session_id = old.session_id;
      END`,
  `CREATE TRIGGER session_sizes_session_au
      AFTER UPDATE OF session_type, archived_at, messages, metadata, name ON sessions BEGIN
        UPDATE session_type_sizes SET
            message_json_bytes = message_json_bytes - COALESCE((SELECT message_json_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            search_text_bytes = search_text_bytes - COALESCE((SELECT search_text_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            run_bytes = run_bytes - COALESCE((SELECT run_bytes FROM session_sizes WHERE session_id = old.session_id), 0),
            own_bytes = own_bytes - (COALESCE(octet_length(old.messages), 0) + COALESCE(octet_length(old.metadata), 0) + COALESCE(octet_length(old.name), 0)),
            sessions = sessions - 1,
            archived = archived - (old.archived_at IS NOT NULL)
          WHERE session_type = old.session_type;
        INSERT INTO session_type_sizes(session_type, message_json_bytes, search_text_bytes,
            run_bytes, own_bytes, sessions, archived)
          VALUES (new.session_type, COALESCE((SELECT message_json_bytes FROM session_sizes WHERE session_id = new.session_id), 0), COALESCE((SELECT search_text_bytes FROM session_sizes WHERE session_id = new.session_id), 0),
            COALESCE((SELECT run_bytes FROM session_sizes WHERE session_id = new.session_id), 0), COALESCE(octet_length(new.messages), 0) + COALESCE(octet_length(new.metadata), 0) + COALESCE(octet_length(new.name), 0), 1, new.archived_at IS NOT NULL)
          ON CONFLICT(session_type) DO UPDATE SET
            message_json_bytes = message_json_bytes + excluded.message_json_bytes,
            search_text_bytes = search_text_bytes + excluded.search_text_bytes,
            run_bytes = run_bytes + excluded.run_bytes,
            own_bytes = own_bytes + excluded.own_bytes,
            sessions = sessions + 1,
            archived = archived + excluded.archived;
      END`,
  `CREATE TRIGGER row_counts_chat_runs_ai
      AFTER INSERT ON chat_runs BEGIN
        UPDATE row_counts SET rows = rows + 1 WHERE name = 'chat_runs';
      END`,
  `CREATE TRIGGER row_counts_chat_runs_ad
      AFTER DELETE ON chat_runs BEGIN
        UPDATE row_counts SET rows = rows - 1 WHERE name = 'chat_runs';
      END`,
  `CREATE TRIGGER trace_trim_due_run_ai
      AFTER INSERT ON chat_runs BEGIN
        DELETE FROM trace_trim_due WHERE session_id = new.session_id;
        INSERT INTO trace_trim_due(session_id, kind, run_id, ended_at)
          SELECT s.session_id, CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND COALESCE(json_type(s.metadata, '$.fork_origin'), json_type(s.metadata, '$.fork_of')) IS NOT NULL
            THEN 'fork'
        END, new.run_id, new.ended_at
          FROM sessions AS s
          WHERE s.session_id = new.session_id AND new.ended_at IS NOT NULL
            AND CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND COALESCE(json_type(s.metadata, '$.fork_origin'), json_type(s.metadata, '$.fork_of')) IS NOT NULL
            THEN 'fork'
        END IS NOT NULL
            AND COALESCE(json_extract(s.metadata, '$.agent_trace_retained_run_id'), '') <> new.run_id;
      END`,
  `CREATE TRIGGER trace_trim_due_run_au
      AFTER UPDATE OF ended_at ON chat_runs WHEN old.ended_at IS NOT new.ended_at BEGIN
        DELETE FROM trace_trim_due WHERE session_id = new.session_id;
        INSERT INTO trace_trim_due(session_id, kind, run_id, ended_at)
          SELECT s.session_id, CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND COALESCE(json_type(s.metadata, '$.fork_origin'), json_type(s.metadata, '$.fork_of')) IS NOT NULL
            THEN 'fork'
        END, new.run_id, new.ended_at
          FROM sessions AS s
          WHERE s.session_id = new.session_id AND new.ended_at IS NOT NULL
            AND CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND COALESCE(json_type(s.metadata, '$.fork_origin'), json_type(s.metadata, '$.fork_of')) IS NOT NULL
            THEN 'fork'
        END IS NOT NULL
            AND COALESCE(json_extract(s.metadata, '$.agent_trace_retained_run_id'), '') <> new.run_id;
      END`,
  `CREATE TRIGGER browser_procedure_candidates_call_ai
      AFTER INSERT ON tool_calls WHEN new.tool_name IN ('browser_open', 'browser_snapshot', 'browser_act') BEGIN
        INSERT OR IGNORE INTO browser_procedure_candidates(run_id)
          SELECT run_id FROM chat_runs WHERE run_id = new.run_id;
      END`,
  `CREATE TRIGGER automation_job_closes_run_ad
      AFTER DELETE ON automation_event_queue
      WHEN json_extract(OLD.context, '$.automation_run_id') IS NOT NULL
      BEGIN
        UPDATE automation_runs
        SET status = 'interrupted', outcome = 'interrupted',
          ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          error = 'Its job ended before the run did'
        WHERE id = json_extract(OLD.context, '$.automation_run_id')
          AND task_id IS NOT NULL AND status = 'running';
        UPDATE scheduled_tasks SET job_held_since = NULL
        WHERE task_id = OLD.task_id AND job_held_since IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS queue
            WHERE queue.task_id = OLD.task_id AND queue.claimed_at IS NOT NULL);
      END`,
  `CREATE TRIGGER automation_job_closes_run_au
      AFTER UPDATE OF context ON automation_event_queue
      WHEN json_extract(OLD.context, '$.automation_run_id') IS NOT NULL
        AND json_extract(NEW.context, '$.automation_run_id')
          IS NOT json_extract(OLD.context, '$.automation_run_id')
      BEGIN
        UPDATE automation_runs
        SET status = 'interrupted', outcome = 'interrupted',
          ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          error = 'Its job ended before the run did'
        WHERE id = json_extract(OLD.context, '$.automation_run_id')
          AND task_id IS NOT NULL AND status = 'running';
        UPDATE scheduled_tasks SET job_held_since = NULL
        WHERE task_id = OLD.task_id AND job_held_since IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS queue
            WHERE queue.task_id = OLD.task_id AND queue.claimed_at IS NOT NULL);
      END`,
  `CREATE TRIGGER memory_capture_owner_chat_starts
      AFTER INSERT ON sessions
      WHEN NEW.session_type = 'chat' AND NEW.origin_automation_id IS NULL
      BEGIN
        INSERT INTO memory_capture_unread (session_id, read_seq, updated_at)
        VALUES (NEW.session_id, -1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END`,
  `CREATE TRIGGER memory_capture_owner_chat_starts_after_copies
      BEFORE UPDATE OF session_type, origin_automation_id ON sessions
      WHEN NEW.session_type = 'chat' AND NEW.origin_automation_id IS NULL
        AND NOT (OLD.session_type = 'chat' AND OLD.origin_automation_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM memory_capture_unread AS unread
          WHERE unread.session_id = NEW.session_id AND unread.through_seq IS NULL
            AND unread.read_seq >= COALESCE((SELECT MAX(seq) FROM session_messages
              WHERE session_id = NEW.session_id), -1))
      BEGIN
        SELECT RAISE(ABORT, 'A chat becomes an owner chat only once Memory Capture starts after the messages it holds');
      END`,
  `CREATE TRIGGER chat_positions_cut_at_removal
      AFTER DELETE ON session_messages
      WHEN EXISTS (SELECT 1 FROM memory_capture_unread WHERE session_id = OLD.session_id)
        OR EXISTS (SELECT 1 FROM chat_summaries WHERE session_id = OLD.session_id)
      BEGIN
        DELETE FROM memory_capture_unread
        WHERE session_id = OLD.session_id AND through_seq IS NOT NULL
          AND read_seq + (read_offset IS NULL) >= OLD.seq;
        UPDATE memory_capture_unread SET through_seq = OLD.seq - 1
        WHERE session_id = OLD.session_id AND through_seq >= OLD.seq;
        UPDATE memory_capture_unread
        SET read_seq = OLD.seq - 1, read_offset = NULL, prepared_json = NULL,
          prepared_cut_seq = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE session_id = OLD.session_id AND read_seq >= OLD.seq;
        UPDATE memory_capture_unread
        SET prepared_json = CASE WHEN OLD.seq <= read_seq + (read_offset IS NULL) THEN NULL ELSE prepared_json END,
          prepared_cut_seq = CASE WHEN OLD.seq <= read_seq + (read_offset IS NULL) THEN NULL
            ELSE MIN(COALESCE(prepared_cut_seq, OLD.seq), OLD.seq) END,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE session_id = OLD.session_id AND prepared_json IS NOT NULL
          AND COALESCE(json_extract(prepared_json, '$.end.sequence'),
            json_extract(prepared_json, '$.end.progress.sequence')) >= OLD.seq;
        DELETE FROM chat_summaries
        WHERE session_id = OLD.session_id AND through_sequence >= OLD.seq;
      END`,
  `CREATE TRIGGER task_proposal_revisions_insert AFTER INSERT ON task_proposals
      BEGIN
        INSERT INTO task_proposal_revisions (proposal_id, version, kind, state_json, recorded_at) SELECT NEW.proposal_id, COALESCE((SELECT MAX(version) FROM task_proposal_revisions WHERE proposal_id = NEW.proposal_id), 0) + 1, 'created', json_object('place', NEW.place, 'space_id', NEW.space_id, 'chat_session_id', NEW.chat_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'owner', NEW.owner, 'capture_json', NEW.capture_json, 'sources_json', NEW.sources_json, 'signal_json', NEW.signal_json, 'evidence_revision_key', NEW.evidence_revision_key, 'candidate_hash', NEW.candidate_hash, 'source_run_id', NEW.source_run_id, 'source_session_id', NEW.source_session_id, 'source_turn_id', NEW.source_turn_id, 'source_tool_call_id', NEW.source_tool_call_id, 'capture_policy_json', NEW.capture_policy_json, 'revision', NEW.revision, 'status', NEW.status, 'item_id', NEW.item_id, 'settlement_client_id', NEW.settlement_client_id, 'settlement_decision', NEW.settlement_decision, 'settlement_task_json', NEW.settlement_task_json, 'settled_at', NEW.settled_at, 'retirement_json', NEW.retirement_json), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER task_proposal_revisions_update BEFORE UPDATE OF place, space_id, chat_session_id, stable_key, text, body, owner, capture_json, sources_json, signal_json, evidence_revision_key, candidate_hash, source_run_id, source_session_id, source_turn_id, source_tool_call_id, capture_policy_json, revision, status, item_id, settlement_client_id, settlement_decision, settlement_task_json, settled_at, retirement_json ON task_proposals
      WHEN NEW.place IS NOT OLD.place OR NEW.space_id IS NOT OLD.space_id OR NEW.chat_session_id IS NOT OLD.chat_session_id OR NEW.stable_key IS NOT OLD.stable_key OR NEW.text IS NOT OLD.text OR NEW.body IS NOT OLD.body OR NEW.owner IS NOT OLD.owner OR NEW.capture_json IS NOT OLD.capture_json OR NEW.sources_json IS NOT OLD.sources_json OR NEW.signal_json IS NOT OLD.signal_json OR NEW.evidence_revision_key IS NOT OLD.evidence_revision_key OR NEW.candidate_hash IS NOT OLD.candidate_hash OR NEW.source_run_id IS NOT OLD.source_run_id OR NEW.source_session_id IS NOT OLD.source_session_id OR NEW.source_turn_id IS NOT OLD.source_turn_id OR NEW.source_tool_call_id IS NOT OLD.source_tool_call_id OR NEW.capture_policy_json IS NOT OLD.capture_policy_json OR NEW.revision IS NOT OLD.revision OR NEW.status IS NOT OLD.status OR NEW.item_id IS NOT OLD.item_id OR NEW.settlement_client_id IS NOT OLD.settlement_client_id OR NEW.settlement_decision IS NOT OLD.settlement_decision OR NEW.settlement_task_json IS NOT OLD.settlement_task_json OR NEW.settled_at IS NOT OLD.settled_at OR NEW.retirement_json IS NOT OLD.retirement_json
      BEGIN
        INSERT INTO task_proposal_revisions (proposal_id, version, kind, state_json, recorded_at) SELECT OLD.proposal_id, COALESCE((SELECT MAX(version) FROM task_proposal_revisions WHERE proposal_id = OLD.proposal_id), 0) + 1, 'baseline', json_object('place', OLD.place, 'space_id', OLD.space_id, 'chat_session_id', OLD.chat_session_id, 'stable_key', OLD.stable_key, 'text', OLD.text, 'body', OLD.body, 'owner', OLD.owner, 'capture_json', OLD.capture_json, 'sources_json', OLD.sources_json, 'signal_json', OLD.signal_json, 'evidence_revision_key', OLD.evidence_revision_key, 'candidate_hash', OLD.candidate_hash, 'source_run_id', OLD.source_run_id, 'source_session_id', OLD.source_session_id, 'source_turn_id', OLD.source_turn_id, 'source_tool_call_id', OLD.source_tool_call_id, 'capture_policy_json', OLD.capture_policy_json, 'revision', OLD.revision, 'status', OLD.status, 'item_id', OLD.item_id, 'settlement_client_id', OLD.settlement_client_id, 'settlement_decision', OLD.settlement_decision, 'settlement_task_json', OLD.settlement_task_json, 'settled_at', OLD.settled_at, 'retirement_json', OLD.retirement_json), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM task_proposal_revisions WHERE proposal_id = OLD.proposal_id);
        INSERT INTO task_proposal_revisions (proposal_id, version, kind, state_json, recorded_at) SELECT NEW.proposal_id, COALESCE((SELECT MAX(version) FROM task_proposal_revisions WHERE proposal_id = NEW.proposal_id), 0) + 1, 'changed', json_object('place', NEW.place, 'space_id', NEW.space_id, 'chat_session_id', NEW.chat_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'owner', NEW.owner, 'capture_json', NEW.capture_json, 'sources_json', NEW.sources_json, 'signal_json', NEW.signal_json, 'evidence_revision_key', NEW.evidence_revision_key, 'candidate_hash', NEW.candidate_hash, 'source_run_id', NEW.source_run_id, 'source_session_id', NEW.source_session_id, 'source_turn_id', NEW.source_turn_id, 'source_tool_call_id', NEW.source_tool_call_id, 'capture_policy_json', NEW.capture_policy_json, 'revision', NEW.revision, 'status', NEW.status, 'item_id', NEW.item_id, 'settlement_client_id', NEW.settlement_client_id, 'settlement_decision', NEW.settlement_decision, 'settlement_task_json', NEW.settlement_task_json, 'settled_at', NEW.settled_at, 'retirement_json', NEW.retirement_json), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER automation_runs_immutable_context
      BEFORE UPDATE OF origin, item_id, task_generation, purpose, handler, context_mode,
        trigger_json, input_json, instruction_revision_id ON automation_runs
      WHEN NEW.origin IS NOT OLD.origin OR NEW.item_id IS NOT OLD.item_id
        OR NEW.task_generation IS NOT OLD.task_generation
        OR NEW.purpose IS NOT OLD.purpose OR NEW.handler IS NOT OLD.handler
        OR NEW.context_mode IS NOT OLD.context_mode
        OR NEW.trigger_json IS NOT OLD.trigger_json
        OR NEW.instruction_revision_id IS NOT OLD.instruction_revision_id
        OR (OLD.input_json IS NOT NULL AND NEW.input_json IS NOT OLD.input_json)
      BEGIN
        SELECT RAISE(ABORT, 'Run origin and Task binding are immutable');
      END`,
  `CREATE TRIGGER permission_rule_saved AFTER INSERT ON permission_rules BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, next_mode, source_question_id, source_session_id, source_run_id,
        source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', NEW.rule_id, 'granted',
        CASE NEW.list_kind WHEN 'space' THEN 'space:' || NEW.space_id ELSE NEW.list_kind END,
        NEW.subject_kind, NEW.server_name, NEW.tool_name,
        json_array_length(NEW.argument_prefix_json), NEW.decision, NEW.source_question_id,
        COALESCE((SELECT session_id FROM permission_offers WHERE question_id = NEW.source_question_id),
          (SELECT session_id FROM chat_runs WHERE run_id = NEW.source_run_id)),
        NEW.source_run_id, NEW.source_tool_call_id, NEW.created_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`,
  `CREATE TRIGGER permission_rule_changed AFTER UPDATE OF decision ON permission_rules
      WHEN OLD.decision IS NOT NEW.decision BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, previous_mode, next_mode, source_question_id, source_session_id,
        source_run_id, source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', NEW.rule_id, 'changed',
        CASE NEW.list_kind WHEN 'space' THEN 'space:' || NEW.space_id ELSE NEW.list_kind END,
        NEW.subject_kind, NEW.server_name, NEW.tool_name,
        json_array_length(NEW.argument_prefix_json), OLD.decision, NEW.decision,
        NEW.source_question_id,
        COALESCE((SELECT session_id FROM permission_offers WHERE question_id = NEW.source_question_id),
          (SELECT session_id FROM chat_runs WHERE run_id = NEW.source_run_id)),
        NEW.source_run_id, NEW.source_tool_call_id, NEW.created_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`,
  `CREATE TRIGGER permission_rule_removed BEFORE DELETE ON permission_rules BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, previous_mode, source_question_id, source_session_id, source_run_id,
        source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', OLD.rule_id, 'revoked',
        CASE OLD.list_kind WHEN 'space' THEN 'space:' || OLD.space_id ELSE OLD.list_kind END,
        OLD.subject_kind, OLD.server_name, OLD.tool_name,
        json_array_length(OLD.argument_prefix_json), OLD.decision, OLD.source_question_id,
        (SELECT source_session_id FROM permission_changes
          WHERE permission_kind = 'rule' AND permission_id = OLD.rule_id
          ORDER BY change_id LIMIT 1),
        OLD.source_run_id, OLD.source_tool_call_id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`
]
