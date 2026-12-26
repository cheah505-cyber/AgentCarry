# Offline Backup & Manual Restore Runbook

> **Status**: Verified manual offline procedure for AgentCarry `v1.5.0` (`Schema v8`, Node.js `>= 24.0.0`). On `main` (`v1.6.0` M3, not yet published to npm), an automated locked `ac restore` CLI command is implemented for verified cold recovery and explicitly approved forced replacement; this manual runbook remains the supported path for `v1.5.0` and offline fallback.

AgentCarry stores all project state locally in `<AGENTCARRY_HOME>/projects/<project_id>/state.db` (default `~/.agentcarry/projects/<project_id>/state.db`). Because this database stays outside Git, **local backups in `~/.agentcarry/backups/<project_id>/` do not protect against hardware loss or disk failure**. Always copy verified backups to encrypted off-device storage.

---

## 1. Creating & Verifying a Consistent Backup

Never copy a live `state.db` directly with `cp` while SQLite WAL writers may be active (doing so can leave mismatched `-wal`/`-shm` sidecars). Use `ac backup`, which uses Node 24's native `node:sqlite` online backup API:

```bash
# Inside your bound Git repository:
ac backup

# Verify SHA-256 digest, file size, filename binding, SQLite PRAGMA integrity_check,
# schema version, and project_id binding against .agentcarry/project.toml:
ac backup verify ~/.agentcarry/backups/<project_id>/<backup-file>.db
```

### Off-Device Copy Checklist
1. Copy **both** `<backup-file>.db` and `<backup-file>.db.manifest.json` together to encrypted off-device storage.
2. **Keep the original `.db` filename unchanged**—`ac backup verify` checks `manifest.dbFileName` against the verified file's basename.
3. Never place backups inside any Git working tree (`ac backup` refuses Git-contained destinations and symlink path segments).
4. On POSIX systems, preserve restricted permissions (`0700` directories, `0600` files).

---

## 2. Pre-Restore Safety Rules (Both Scenarios)

1. **Stop all active AgentCarry writers** for the target project (`ac mcp` processes inside AI hosts, `ac ui`, and any running `ac` CLI commands) before touching `state.db`.
2. **Verify the backup first** using `ac backup verify <backup-file>.db` (abort immediately if digest, size, integrity, or `projectId` fails).
3. **Quarantine, never delete blindly**: If a damaged `state.db` exists, move it (along with `state.db-wal` and `state.db-shm`) to a temporary quarantine folder outside Git before copying the verified snapshot into place.
4. **Clear stale WAL/SHM sidecars**: Restoring a single-file backup next to leftover `state.db-wal` or `state.db-shm` files from an earlier database will corrupt the restored state. Always ensure no old `-wal`/`-shm` files remain alongside the restored `state.db`.

---

## 3. Scenario A: Same-Scope Restore (Original Clone / Worktree Path)

Use this procedure when recovering from local DB corruption or rolling back a failed migration on the **same machine and repository path**.

```bash
# 1. Confirm backup integrity against the bound repository
cd /path/to/your-repo
ac backup verify /path/to/backup/<backup-file>.db

# 2. Stop all running ac / ac mcp / ac ui processes for this project

# 3. Quarantine existing DB + WAL/SHM sidecars (outside Git)
PROJECT_ID="$(awk -F'"' '/^project_id/ {print $2}' .agentcarry/project.toml)"
AC_HOME="${AGENTCARRY_HOME:-$HOME/.agentcarry}"
DB_DIR="$AC_HOME/projects/$PROJECT_ID"
mkdir -p -m 0700 "$AC_HOME/quarantine"
mv "$DB_DIR/state.db" "$AC_HOME/quarantine/state.db.broken.$(date -u +%Y%m%dT%H%M%SZ)" 2>/dev/null || true
rm -f "$DB_DIR/state.db-wal" "$DB_DIR/state.db-shm"

# 4. Copy verified snapshot into place with strict permissions
mkdir -p -m 0700 "$DB_DIR"
cp /path/to/backup/<backup-file>.db "$DB_DIR/state.db"
chmod 0600 "$DB_DIR/state.db"

# 5. Post-restore verification checklist
ac doctor --json
ac task list --all
ac handoff show
ac memory lint
ac prime --changed
```

**Expected outcome**: Original `(clone, worktree, branch)` `scope_id` matches automatically; open tasks, active handoff, approved L1/L2 rules, audit events, and `staticPrefixSha256` are restored intact.

---

## 4. Scenario B: Fresh-Clone Verify & Rebuild (New Machine or New Clone Path)

Use this procedure after hardware replacement or when cloning the repository into a **new path** on another machine.

```bash
# 1. Clone the repository (which contains committed .agentcarry/project.toml)
git clone <repo-url> /path/to/new-clone
cd /path/to/new-clone

# 2. Verify the off-device backup BEFORE running ac init
#    Expected boundState: "manifest_only_not_initialized" (proves projectId matches project.toml)
ac backup verify /path/to/off-device-backup/<backup-file>.db --json

# 3. Place the verified snapshot into the new AGENTCARRY_HOME
PROJECT_ID="$(awk -F'"' '/^project_id/ {print $2}' .agentcarry/project.toml)"
AC_HOME="${AGENTCARRY_HOME:-$HOME/.agentcarry}"
DB_DIR="$AC_HOME/projects/$PROJECT_ID"
mkdir -p -m 0700 "$DB_DIR"
rm -f "$DB_DIR/state.db-wal" "$DB_DIR/state.db-shm"
cp /path/to/off-device-backup/<backup-file>.db "$DB_DIR/state.db"
chmod 0600 "$DB_DIR/state.db"

# 4. Register the new clone/worktree scope (preserves project_id & shared memory/audit history)
ac init

# 5. Post-rebuild verification checklist
ac backup verify /path/to/off-device-backup/<backup-file>.db --json   # boundState: "bound"
ac doctor --json
ac scope list
ac memory list
ac memory lint
ac events --all-scopes --jsonl | wc -l
ac prime --changed
```

**Expected outcome & scope-isolation behavior**:
- Because `scope_id` is hard-bound to `(clone_root, worktree_path, git_ref)`, `ac init` registers a **new, distinct `scope_id`** for the fresh clone rather than impersonating the old machine's path.
- **Project-shared memory (`L1_HOT` / `L2_WARM`) and full historical audit events** remain intact (`ac memory lint` validates restored anchors against the fresh clone's disk files, and `ac prime --changed` reproduces the exact same `staticPrefixSha256`).
- Tasks and handoffs from the old machine remain preserved under the previous scope (visible via `ac scope list` and `ac events --all-scopes --jsonl`); if a hibernation capsule was created before migration, run `ac wake` to carry context into the new scope, or start fresh tasks cleanly.

---

## 5. Sanitized Live Drill Evidence (`2026-12-22`)

Executed in an isolated temporary sandbox (separate `origin.git`, `repo-a`, `repo-b`, and isolated `AGENTCARRY_HOME` directories, cleaned up immediately after verification) against the Step 5 candidate build (`Node.js v24.22.3`, `Schema v8`). All host-specific paths and ephemeral fixture IDs are redacted.

| Check | Scenario A (Same-Scope Restore) | Scenario B (Fresh-Clone Rebuild) | Result |
| :--- | :--- | :--- | :---: |
| **Backup creation & POSIX modes** | `ac backup --json` (`139,264 B`, `Schema v8`, dir `0700`, `.db` `0600`, `.manifest.json` `0600`) | Same verified off-device snapshot copy | **PASS** |
| **Pre-restore / Pre-init verify** | `ac backup verify --json` → `boundState: "bound"` | `ac backup verify --json` (before `ac init`) → `boundState: "manifest_only_not_initialized"` | **PASS** |
| **Scope binding after restore** | Original `scope_id` automatically re-bound | `ac init` reused `project_id`, created distinct new `scope_id`; `ac backup verify` → `boundState: "bound"` | **PASS** |
| **`ac doctor --json`** | `ok: true` (`0` errors / `0` warnings / `0` info) | `ok: true` (`0` errors / `0` warnings / `0` info) | **PASS** |
| **`ac task list --all` & `ac handoff show`** | `1/1` task (`DRILL-1`, `in_progress`) + active handoff exact match; `ac prime` contains handoff | Fresh scope starts clean (`0` tasks) by scope isolation; `ac scope list` shows `2` scopes (historical + current); `ac events --all-scopes --jsonl` preserves all `7` audit events | **PASS** |
| **`ac memory list` & `ac memory lint`** | `checkedEntries: 1`, `findings: 0` | `1` preserved rule; `checkedEntries: 1`, `findings: 0` against fresh clone files | **PASS** |
| **`ac prime --changed` static prefix** | Compiled cleanly with restored handoff | `staticPrefixSha256` byte-identical to Scenario A | **PASS** |
| **Negative tamper check** | Appending 6 bytes to backup `.db` → `ac backup verify` exited `1` (`Backup digest/size mismatch`) | Same fail-closed rejection | **PASS** |
