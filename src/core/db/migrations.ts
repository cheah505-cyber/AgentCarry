import type { DbAdapter } from "../index.js";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly upSql?: string;
  readonly up?: (db: DbAdapter) => void;
  /**
   * Required by SQLite's 12-step ALTER TABLE rebuild procedure when redefining
   * constraints on tables referenced by foreign keys. Foreign keys are re-enabled
   * immediately and verified via `PRAGMA foreign_key_check` before commit.
   */
  readonly requiresForeignKeysOff?: boolean;
}

export interface MigrationRunResult {
  readonly appliedVersions: readonly number[];
  readonly currentVersion: number;
}

export const SCHEMA_VERSION = 10;

function runV2Upgrade(db: DbAdapter): void {
  const scopeCols = db.all<{ name: string }>("PRAGMA table_info(scopes)");
  const colNames = new Set(scopeCols.map((c) => String(c.name)));
  const hasInstanceColumns =
    colNames.has("clone_instance_id") && colNames.has("worktree_instance_id");

  const copyScopesSql = hasInstanceColumns
    ? `
      INSERT INTO scopes_v2 (
        scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id,
        clone_root_path, worktree_path, git_ref,
        revision, schema_version, content_hash, created_at, updated_at
      )
      SELECT
        scope_id, workspace_id, project_id,
        clone_instance_id,
        worktree_instance_id,
        clone_root_path, worktree_path, git_ref,
        revision, 2, content_hash, created_at, updated_at
      FROM scopes;
    `
    : `
      INSERT INTO scopes_v2 (
        scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id,
        clone_root_path, worktree_path, git_ref,
        revision, schema_version, content_hash, created_at, updated_at
      )
      SELECT
        scope_id, workspace_id, project_id,
        'legacy_unbound_' || scope_id,
        'legacy_unbound_' || scope_id,
        clone_root_path, worktree_path, git_ref,
        revision, 2, content_hash, created_at, updated_at
      FROM scopes;
    `;

  db.exec(`
    CREATE TABLE scopes_v2 (
      scope_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
      clone_instance_id TEXT NOT NULL,
      worktree_instance_id TEXT NOT NULL,
      clone_root_path TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      git_ref TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      schema_version INTEGER NOT NULL DEFAULT 2,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, clone_instance_id, worktree_instance_id, worktree_path, git_ref)
    );

    ${copyScopesSql}

    DROP TABLE scopes;
    ALTER TABLE scopes_v2 RENAME TO scopes;

    CREATE INDEX IF NOT EXISTS idx_scopes_project
      ON scopes(project_id);

    DROP TRIGGER IF EXISTS trg_audit_events_no_update;
    DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

    CREATE TABLE audit_events_v2 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL,
      scope_id TEXT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff')),
      entity_id TEXT NOT NULL,
      entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook', 'cli_unverified')),
      actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      schema_version INTEGER NOT NULL DEFAULT 2,
      before_json TEXT,
      after_json TEXT,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT INTO audit_events_v2 (
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    )
    SELECT
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    FROM audit_events;

    DROP TABLE audit_events;
    ALTER TABLE audit_events_v2 RENAME TO audit_events;

    CREATE INDEX IF NOT EXISTS idx_audit_events_entity
      ON audit_events(project_id, entity_type, entity_id, seq);

    CREATE TRIGGER trg_audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TRIGGER trg_audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_handoffs_one_active_per_scope
      ON handoffs(project_id, scope_id)
      WHERE state = 'active';
  `);
}

function runV4Upgrade(db: DbAdapter): void {
  db.exec(`
    DROP TRIGGER IF EXISTS trg_audit_events_no_update;
    DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

    CREATE TABLE audit_events_v4 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL,
      scope_id TEXT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff', 'memory')),
      entity_id TEXT NOT NULL,
      entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook', 'cli_unverified')),
      actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      schema_version INTEGER NOT NULL DEFAULT 4,
      before_json TEXT,
      after_json TEXT,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT INTO audit_events_v4 (
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    )
    SELECT
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    FROM audit_events;

    DROP TABLE audit_events;
    ALTER TABLE audit_events_v4 RENAME TO audit_events;

    CREATE INDEX IF NOT EXISTS idx_audit_events_entity
      ON audit_events(project_id, entity_type, entity_id, seq);

    CREATE TRIGGER trg_audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TRIGGER trg_audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TABLE IF NOT EXISTS memory_entries (
      entry_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
      scope_id TEXT REFERENCES scopes(scope_id) ON DELETE RESTRICT,
      tier TEXT NOT NULL CHECK (tier IN ('L1_HOT', 'L2_WARM', 'L3_COLD')),
      category TEXT NOT NULL CHECK (category IN ('overview', 'convention', 'friction', 'module_map', 'decision')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      origin_why TEXT NOT NULL,
      evidence_anchors_json TEXT NOT NULL DEFAULT '[]',
      trigger_cond TEXT NOT NULL,
      trust_level TEXT NOT NULL CHECK (trust_level IN ('L4_HUMAN_VERIFIED', 'L3_VERIFIED_TOOL', 'L2_AGENT_DERIVED', 'L1_UNTRUSTED_EXTERNAL')),
      source_origin TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'proposed', 'quarantined', 'superseded', 'archived')),
      quarantine_reason TEXT,
      superseded_by_entry_id TEXT REFERENCES memory_entries(entry_id) ON DELETE SET NULL,
      token_count INTEGER NOT NULL CHECK (token_count >= 0),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      schema_version INTEGER NOT NULL DEFAULT 4,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memory_entries_project_tier_state
      ON memory_entries(project_id, tier, state);

    CREATE INDEX IF NOT EXISTS idx_memory_entries_project_scope_state
      ON memory_entries(project_id, scope_id, state);
  `);
}

function runV5Upgrade(db: DbAdapter): void {
  db.exec(`
    DROP TRIGGER IF EXISTS trg_audit_events_no_update;
    DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

    CREATE TABLE audit_events_v5 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL,
      scope_id TEXT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff', 'memory', 'capsule')),
      entity_id TEXT NOT NULL,
      entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook', 'cli_unverified')),
      actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      schema_version INTEGER NOT NULL DEFAULT 5,
      before_json TEXT,
      after_json TEXT,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT INTO audit_events_v5 (
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    )
    SELECT
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    FROM audit_events;

    DROP TABLE audit_events;
    ALTER TABLE audit_events_v5 RENAME TO audit_events;

    CREATE INDEX IF NOT EXISTS idx_audit_events_entity
      ON audit_events(project_id, entity_type, entity_id, seq);

    CREATE TRIGGER trg_audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TRIGGER trg_audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TABLE IF NOT EXISTS capsules (
      capsule_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
      scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'woken', 'superseded')),
      reason TEXT NOT NULL DEFAULT '',
      resume_condition TEXT NOT NULL DEFAULT '',
      git_ref TEXT NOT NULL,
      git_head_sha TEXT NOT NULL,
      git_dirty_count INTEGER NOT NULL DEFAULT 0 CHECK (git_dirty_count >= 0),
      in_progress_task_ids_json TEXT NOT NULL DEFAULT '[]',
      ready_task_ids_json TEXT NOT NULL DEFAULT '[]',
      suspended_task_ids_json TEXT NOT NULL DEFAULT '[]',
      active_handoff_id TEXT,
      l1_memory_ids_json TEXT NOT NULL DEFAULT '[]',
      summary_text TEXT NOT NULL,
      token_count INTEGER NOT NULL CHECK (token_count >= 0),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      schema_version INTEGER NOT NULL DEFAULT 5,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      woken_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_capsules_project_state
      ON capsules(project_id, state);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_capsules_one_active_per_project
      ON capsules(project_id)
      WHERE state = 'active';
  `);
}

/**
 * v9 (`v16_approval_requests_queue`): 12-step rebuild of `audit_events` to admit the
 * `approval` entity type, then creates the `approval_requests` ticket queue. Follows the
 * exact v5 pattern (triggers dropped/restored, FKs off + `foreign_key_check` by runner).
 */
function runV9Upgrade(db: DbAdapter): void {
  db.exec(`
    DROP TRIGGER IF EXISTS trg_audit_events_no_update;
    DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

    CREATE TABLE audit_events_v9 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL,
      scope_id TEXT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff', 'memory', 'capsule', 'approval')),
      entity_id TEXT NOT NULL,
      entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook', 'cli_unverified')),
      actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      schema_version INTEGER NOT NULL DEFAULT 9,
      before_json TEXT,
      after_json TEXT,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT INTO audit_events_v9 (
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    )
    SELECT
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    FROM audit_events;

    DROP TABLE audit_events;
    ALTER TABLE audit_events_v9 RENAME TO audit_events;

    CREATE INDEX idx_audit_events_entity
      ON audit_events(project_id, entity_type, entity_id, seq);

    CREATE TRIGGER trg_audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TRIGGER trg_audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TABLE IF NOT EXISTS approval_requests (
      request_id TEXT PRIMARY KEY,
      short_code TEXT NOT NULL,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
      scope_id TEXT,
      action TEXT NOT NULL CHECK (action IN (
        'task.add.acceptance_command',
        'task.set_policy.acceptance_command',
        'memory.add.l1_active',
        'memory.promote.l1_active',
        'memory.promote.l2_scoped_active',
        'memory.quarantine.l1_active',
        'memory.revise.l1_active',
        'memory.revise.l2_scoped_active',
        'memory.confirm.review',
        'memory.retire.active'
      )),
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      action_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'consumed')),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      schema_version INTEGER NOT NULL DEFAULT 9,
      content_hash TEXT NOT NULL,
      requested_by_actor_type TEXT NOT NULL,
      requested_by_actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      resolved_by_actor_type TEXT,
      resolved_by_actor_id TEXT,
      resolved_via TEXT,
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      resolved_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_approval_requests_project_state
      ON approval_requests(project_id, state, expires_at);
  `);
}

/**
 * v10 (`v16_recovery_checkpoints`): 12-step rebuild of `audit_events` to admit the
 * `checkpoint` entity type, then creates the `recovery_checkpoints` deterministic
 * interrupt-recovery slot (one per project+scope; never touches handoffs/capsules).
 * Follows the exact v5/v9 pattern (triggers dropped/restored, FKs off + `foreign_key_check` by runner).
 */
function runV10Upgrade(db: DbAdapter): void {
  db.exec(`
    DROP TRIGGER IF EXISTS trg_audit_events_no_update;
    DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

    CREATE TABLE audit_events_v10 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL,
      scope_id TEXT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff', 'memory', 'capsule', 'approval', 'checkpoint')),
      entity_id TEXT NOT NULL,
      entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook', 'cli_unverified')),
      actor_id TEXT NOT NULL,
      source_origin TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      schema_version INTEGER NOT NULL DEFAULT 10,
      before_json TEXT,
      after_json TEXT,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT INTO audit_events_v10 (
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    )
    SELECT
      seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
      entity_revision, event_type, actor_type, actor_id, source_origin,
      idempotency_key, request_fingerprint, schema_version,
      before_json, after_json, payload_json, content_hash, created_at
    FROM audit_events;

    DROP TABLE audit_events;
    ALTER TABLE audit_events_v10 RENAME TO audit_events;

    CREATE INDEX idx_audit_events_entity
      ON audit_events(project_id, entity_type, entity_id, seq);

    CREATE TRIGGER trg_audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TRIGGER trg_audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN
      SELECT RAISE(ABORT, 'audit_events is append-only');
    END;

    CREATE TABLE IF NOT EXISTS recovery_checkpoints (
      checkpoint_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'local-default',
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
      scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
      trigger_source TEXT NOT NULL CHECK (trigger_source IN (
        'task_claim',
        'task_verify',
        'claude_pre_compact',
        'claude_stop',
        'claude_session_end'
      )),
      git_ref TEXT NOT NULL,
      git_head_sha TEXT NOT NULL,
      branch_reflog_birth TEXT,
      branch_reflog_count INTEGER CHECK (branch_reflog_count IS NULL OR branch_reflog_count >= 0),
      dirty_count INTEGER NOT NULL DEFAULT 0 CHECK (dirty_count >= 0),
      worktree_fingerprint TEXT NOT NULL,
      staged_diff_digest TEXT NOT NULL,
      dirty_paths_json TEXT NOT NULL DEFAULT '[]',
      in_progress_task_ids_json TEXT NOT NULL DEFAULT '[]',
      last_verify_summary_json TEXT,
      active_handoff_id TEXT,
      partial INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0, 1)),
      degraded_reason TEXT,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      schema_version INTEGER NOT NULL DEFAULT 10,
      content_hash TEXT NOT NULL,
      last_hook_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, scope_id)
    );

    CREATE INDEX IF NOT EXISTS idx_recovery_checkpoints_project_scope
      ON recovery_checkpoints(project_id, scope_id);
  `);
}

/**
 * Append-only versioned migrations (never mutate an already-issued migration version):
 * - v1: initial v0.1a core tables
 * - v2: upgrades both path-only v1 DBs (marking legacy scopes `legacy_unbound_<id>` so
 *       replacement repos never inherit them) and instance-aware v1 DBs (preserving their
 *       verified `clone_instance_id` / `worktree_instance_id` columns intact), adds
 *       `cli_unverified` actor_type, and enforces single-active handoff partial unique index.
 */
function runV6Upgrade(db: DbAdapter): void {
  const cols = db.all<{ name: string }>("PRAGMA table_info(memory_entries)");
  const colNames = new Set(cols.map((c) => String(c.name)));
  if (!colNames.has("path_globs_json")) {
    db.exec("ALTER TABLE memory_entries ADD COLUMN path_globs_json TEXT NOT NULL DEFAULT '[]';");
  }
  if (!colNames.has("human_seal")) {
    db.exec("ALTER TABLE memory_entries ADD COLUMN human_seal TEXT NULL;");
  }

  // Backfill human_seal on any existing L4 scoped L2 rows so legacy clients cannot quarantine them.
  db.exec(`
    UPDATE memory_entries
    SET human_seal = 'v6-seal-rev-' || revision || '-' || state
    WHERE path_globs_json <> '[]'
      AND trust_level = 'L4_HUMAN_VERIFIED'
      AND human_seal IS NULL;
  `);

  db.exec(`
    DROP TRIGGER IF EXISTS trg_memory_entries_scoped_must_be_l2;
    DROP TRIGGER IF EXISTS trg_memory_entries_no_legacy_quarantine_l4_scoped;

    CREATE TRIGGER trg_memory_entries_scoped_must_be_l2
    BEFORE UPDATE ON memory_entries
    WHEN NEW.path_globs_json <> '[]' AND NEW.tier <> 'L2_WARM'
    BEGIN
      SELECT RAISE(ABORT, 'scoped memory rules must remain L2_WARM');
    END;

    CREATE TRIGGER trg_memory_entries_no_legacy_quarantine_l4_scoped
    BEFORE UPDATE OF state ON memory_entries
    WHEN OLD.path_globs_json <> '[]'
      AND OLD.trust_level = 'L4_HUMAN_VERIFIED'
      AND OLD.human_seal IS NOT NULL
      AND NEW.state = 'quarantined'
      AND NEW.human_seal IS OLD.human_seal
    BEGIN
      SELECT RAISE(ABORT, 'legacy client cannot quarantine L4 scoped L2 rule');
    END;
  `);
}

function runV7Upgrade(db: DbAdapter): void {
  const cols = db.all<{ name: string }>("PRAGMA table_info(tasks)");
  const colNames = new Set(cols.map((c) => String(c.name)));
  if (!colNames.has("max_verify_attempts")) {
    db.exec(
      "ALTER TABLE tasks ADD COLUMN max_verify_attempts INTEGER NULL CHECK (max_verify_attempts IS NULL OR max_verify_attempts >= 1);",
    );
  }
}

function runV8Upgrade(db: DbAdapter): void {
  const cols = db.all<{ name: string }>("PRAGMA table_info(tasks)");
  const colNames = new Set(cols.map((c) => String(c.name)));
  if (!colNames.has("baseline_git_head_sha")) {
    db.exec("ALTER TABLE tasks ADD COLUMN baseline_git_head_sha TEXT NULL;");
  }
  if (!colNames.has("allowed_protected_paths_json")) {
    db.exec(
      "ALTER TABLE tasks ADD COLUMN allowed_protected_paths_json TEXT NOT NULL DEFAULT '[]';",
    );
  }
}

export const CORE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "v01a_core_schema",
    upSql: `
      CREATE TABLE IF NOT EXISTS projects (
        project_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'local-default',
        slug TEXT NOT NULL,
        canonical_root_path TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'HIBERNATED', 'ARCHIVED')),
        token_budget INTEGER NOT NULL DEFAULT 2400 CHECK (token_budget > 0),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scopes (
        scope_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'local-default',
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
        clone_root_path TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        git_ref TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, worktree_path, git_ref)
      );

      CREATE TABLE IF NOT EXISTS tasks (
        task_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'local-default',
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
        scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'in_progress', 'suspended', 'done', 'archived')),
        priority TEXT NOT NULL DEFAULT 'P1' CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
        claimed_by_actor_id TEXT,
        claimed_at TEXT,
        acceptance_command TEXT,
        verification_evidence_json TEXT,
        resume_trigger TEXT,
        discovered_from_task_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS handoffs (
        handoff_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'local-default',
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
        scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
        task_id TEXT REFERENCES tasks(task_id) ON DELETE SET NULL,
        from_actor_id TEXT NOT NULL,
        done_summary TEXT NOT NULL,
        next_first_action TEXT NOT NULL,
        open_questions TEXT NOT NULL DEFAULT '',
        blockers TEXT NOT NULL DEFAULT '',
        token_count INTEGER NOT NULL CHECK (token_count >= 0 AND token_count <= 500),
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'consumed', 'archived')),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        workspace_id TEXT NOT NULL DEFAULT 'local-default',
        project_id TEXT NOT NULL,
        scope_id TEXT,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'scope', 'task', 'handoff')),
        entity_id TEXT NOT NULL,
        entity_revision INTEGER NOT NULL CHECK (entity_revision >= 1),
        event_type TEXT NOT NULL,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system_hook')),
        actor_id TEXT NOT NULL,
        source_origin TEXT NOT NULL,
        idempotency_key TEXT UNIQUE,
        request_fingerprint TEXT,
        schema_version INTEGER NOT NULL DEFAULT 1,
        before_json TEXT,
        after_json TEXT,
        payload_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_scopes_project
        ON scopes(project_id);

      CREATE INDEX IF NOT EXISTS idx_tasks_project_scope_status
        ON tasks(project_id, scope_id, status);

      CREATE INDEX IF NOT EXISTS idx_handoffs_scope_state
        ON handoffs(project_id, scope_id, state);

      CREATE INDEX IF NOT EXISTS idx_audit_events_entity
        ON audit_events(project_id, entity_type, entity_id, seq);

      CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
      BEFORE UPDATE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_events is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
      BEFORE DELETE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_events is append-only');
      END;
    `,
  },
  {
    version: 2,
    name: "v01a_instance_binding_and_handoff_guard",
    requiresForeignKeysOff: true,
    up: runV2Upgrade,
  },
  {
    version: 3,
    name: "v01a_task_adr_ref",
    up: (db: DbAdapter) => {
      const taskCols = db.all<{ name: string }>("PRAGMA table_info(tasks)");
      const colNames = new Set(taskCols.map((c) => String(c.name)));
      if (!colNames.has("adr_ref")) {
        db.exec("ALTER TABLE tasks ADD COLUMN adr_ref TEXT;");
      }
    },
  },
  {
    version: 4,
    name: "v01b_memory_entries_and_audit_entity",
    requiresForeignKeysOff: true,
    up: runV4Upgrade,
  },
  {
    version: 5,
    name: "v02_capsules_and_audit_entity",
    requiresForeignKeysOff: true,
    up: runV5Upgrade,
  },
  {
    version: 6,
    name: "v11_memory_path_globs",
    up: runV6Upgrade,
  },
  {
    version: 7,
    name: "v121_task_verify_attempts_policy",
    up: runV7Upgrade,
  },
  {
    version: 8,
    name: "v15_task_protected_path_policy",
    up: runV8Upgrade,
  },
  {
    version: 9,
    name: "v16_approval_requests_queue",
    requiresForeignKeysOff: true,
    up: runV9Upgrade,
  },
  {
    version: 10,
    name: "v16_recovery_checkpoints",
    requiresForeignKeysOff: true,
    up: runV10Upgrade,
  },
];

export function runMigrations(
  db: DbAdapter,
  migrations: readonly Migration[] = CORE_MIGRATIONS,
): MigrationRunResult {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const appliedVersions: number[] = [];

  // Only toggle PRAGMA foreign_keys when at least one pending migration actually requires it (GLM L-3).
  const hasMigrationsTable = db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  const preAppliedSet = hasMigrationsTable
    ? new Set(
        db
          .all<{ version: number }>("SELECT version FROM schema_migrations")
          .map((row) => Number(row.version)),
      )
    : new Set<number>();
  const maxSupportedVersion = sorted[sorted.length - 1]?.version ?? 0;
  const maxAppliedVersion =
    preAppliedSet.size > 0 ? Math.max(...preAppliedSet.values()) : 0;
  if (maxAppliedVersion > maxSupportedVersion) {
    throw new Error(
      `DB_SCHEMA_NEWER_THAN_CLIENT: Database schema version v${maxAppliedVersion} is newer than this client's supported v${maxSupportedVersion}. Upgrade AgentCarry before writing.`,
    );
  }
  const pendingMigrations = sorted.filter((m) => !preAppliedSet.has(m.version));
  const needsForeignKeysOff = pendingMigrations.some((m) => m.requiresForeignKeysOff === true);
  if (needsForeignKeysOff) {
    db.exec("PRAGMA foreign_keys = OFF;");
  }

  let currentVersion = 0;
  try {
    currentVersion = db.transaction((tx) => {
      tx.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);

      const appliedRows = tx.all<{ version: number }>(
        "SELECT version FROM schema_migrations ORDER BY version ASC",
      );
      const appliedSet = new Set(appliedRows.map((row) => Number(row.version)));

      for (const migration of sorted) {
        if (appliedSet.has(migration.version)) {
          continue;
        }
        if (migration.up) {
          migration.up(tx);
        } else if (migration.upSql) {
          tx.exec(migration.upSql);
        } else {
          throw new Error(`Migration v${migration.version} has neither up() nor upSql`);
        }
        tx.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          [migration.version, migration.name, new Date().toISOString()],
        );
        appliedVersions.push(migration.version);
      }

      if (appliedVersions.length > 0 && needsForeignKeysOff) {
        const fkViolations = tx.all("PRAGMA foreign_key_check;");
        if (fkViolations.length > 0) {
          throw new Error(
            `Migration failed foreign_key_check with ${fkViolations.length} violation(s)`,
          );
        }
      }

      const latest = tx.get<{ version: number | null }>(
        "SELECT MAX(version) AS version FROM schema_migrations",
      );
      return Number(latest?.version ?? 0);
    });
  } finally {
    if (needsForeignKeysOff) {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  return {
    appliedVersions,
    currentVersion,
  };
}
