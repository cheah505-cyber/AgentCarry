# AgentCarry `v1.5.0-rc.1` Upgrade & Dual-Path Regression Report (`UPGRADE-REGRESSION-01`)

- **Date**: 2026-12-22
- **Candidate Build**: `@agentcarry/cli@1.5.0-rc.1` (Git tag `v1.5.0-rc.1`, commit `bc53b49`, 3-OS CI Run `51042707943` 3/3 PASS)
- **Environment**: Linux, Node.js `v24.22.3`, isolated temporary repositories and isolated `AGENTCARRY_HOME` / `HOME` (`XDG_CONFIG_HOME` cleared; cleaned up automatically after execution; zero local machine paths or secrets retained)
- **Scope**: Covers `UPGRADE-REGRESSION-01` (synthetic `Schema v7 → v8` migration + rollback, brownfield onboarding + lossless merge + rollback, greenfield onboarding from empty Git repo) and satisfies the isolated brownfield verification evidence for `ONBOARD-BROWNFIELD-01`. *(Note: sibling external repository `oc-new` was intentionally not mutated in this run; external-repo verification remains user-controlled.)*

---

## 1. Path A — Synthetic `Schema v7 → v8` Migration & Rollback

| Check | Command / Action | Result |
| :--- | :--- | :---: |
| Seed legacy Schema v7 DB | `CORE_MIGRATIONS` (`<= 7`) + `projects`, `scopes`, `tasks` (`V7-TASK-1`), `handoffs` (`hoff_v7_legacy`), `memory_entries` (`mem_v7_rule`, `L1_HOT` `L4_HUMAN_VERIFIED`), `audit_events` (`evt_v7_seed`); pre-upgrade backup taken | **PASS** (`schema_migrations = 7`) |
| Strictly read-only legacy invariant | `ac doctor --json`, `ac prime --changed --json`, `ac stats --json`, `ac task list --all --json`, `ac handoff show --json`, `ac memory lint --json` | **PASS** (`schema_migrations` remained **`7`**; `v7Doctor.ok=true`, `v7LintFindings=0`, `v7Stats.tasks.total=1`, `Legacy v7 rule` present in `ac prime`) |
| Write-triggered migration `v7 → v8` | `ac handoff save --task V7-TASK-1 --done "Upgraded v7->v8 cleanly" --next "Verify v8 state"` | **PASS** (`schema_migrations` upgraded to **`8`**) |
| Post-upgrade data & trigger integrity | Verified `V7-TASK-1`, `mem_v7_rule`, `v8AuditEvents=3`, `DELETE FROM audit_events` rejected by append-only trigger, `ac backup` + `ac backup verify` (`boundState: "bound"`, `schemaVersion: 8`), `ac doctor --json` (`0/0/0 ok:true`) | **PASS** |
| Pre-upgrade backup rollback | Stopped writers, removed `-wal`/`-shm`, restored pre-upgrade v7 backup (`chmod 0600`), re-verified `schema_migrations` & `ac handoff show` | **PASS** (`schema_migrations = 7`, original `"Legacy v7 done"` restored) |

---

## 2. Path B — Brownfield Repository Onboarding, Lossless Merge & Rollback

Fixture: Pre-existing Git repository with committed custom `AGENTS.md`, pre-existing `.claude/settings.local.json` (`PostToolUse` hook), source files, and **uncommitted WIP edits**.

| Check | Command / Action | Result |
| :--- | :--- | :---: |
| Init with uncommitted WIP | `ac init --slug brownfield-demo --json` | **PASS** (WIP edits untouched) |
| Read-only preview + lossless apply | `ac setup --no-skill --json` → `ac setup --apply --no-skill --json` | **PASS** (custom `AGENTS.md` prose and custom `PostToolUse` hook preserved intact alongside AgentCarry bridge & `SessionStart` hook) |
| Core governance & backup cycle | `ac task add/claim`, `ac handoff save --lesson`, `ac export-index`, `ac backup` + `ac backup verify`, `ac doctor --json`, `ac memory lint --json`, `ac prime --changed` | **PASS** (`doctor: 0/0/0 ok:true`, `lintFindings: 0`, `backupVerify: bound`, handoff present in `ac prime`) |
| Clean uninstall / rollback | `ac setup --uninstall --no-skill --json` | **PASS** (`AGENTS.md` and `.claude/settings.local.json` reverted **byte-for-byte** to pre-AC contents) |

---

## 3. Path C — Greenfield Onboarding From Empty Directory

Fixture: Brand-new `git init -b main` directory with minimal `README.md` and `app.mjs`.

| Check | Command / Action | Result |
| :--- | :--- | :---: |
| Bootstrap & initial clean commit | `ac init --slug greenfield-demo --json` → `ac setup --apply --no-skill --json` (`1` applied) → initial `git commit` | **PASS** |
| First task, handoff, backup & hygiene | `ac task add/claim`, `ac handoff save`, `ac export-index`, `ac backup` + `ac backup verify`, `ac doctor --json`, `ac memory lint --json`, `ac prime --changed` | **PASS** (`doctor: 0/0/0 ok:true`, `lintFindings: 0`, `backupVerify: bound`, handoff present in `ac prime`) |
| Exit / uninstall path | `ac setup --uninstall --no-skill --json` | **PASS** (`repo-agents-bridge:removed`) |

---

## 4. Overall Conclusion

- **Verdict**: **PASS (3/3 paths)** against `v1.5.0-rc.1` (`bc53b49`).
- **Remaining Release-Line Items**:
  1. `npm publish --tag next` (requires interactive `npm login` / 2FA on this machine).
  2. Step 7 real-model S12–S15 `four-cell --strict` gate (requires external LLM API key & budget authorization) prior to promoting `v1.5.0` (`latest`).
  3. Optional user-controlled live run on external sibling repository `oc-new` if desired.
