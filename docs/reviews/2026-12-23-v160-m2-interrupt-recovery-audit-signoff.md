# AgentCarry v1.6.0 M2 Audit Signoff Card — Deterministic Interrupt Recovery

- **Date**: 2026-12-23
- **Milestone**: v1.6.0 M2 (Decision 4: Deterministic Interrupt Recovery + Read-Only Recovery Snapshot + `ac task list --all-refs` + Claude Code Auto-Checkpoint Hooks)
- **Audited Range**: `0922a79..HEAD` (Schema v9 -> v10)
- **Implementation**: DeepSeek (initial M2) + Lead Brain (R1–R4 security, lineage, deadline, and edge-case closure)
- **Independent Blind Auditors**: Two independent red-team auditors across 4 rounds (`R4 PASS` unanimous: 4/4 P0 closed, 0 new regressions)

## 1. Delivered Scope
- **Schema v10 (`src/core/db/migrations.ts`, `src/core/db/checkpoint-repo.ts`, `src/core/db/types.ts`)**:
  - Append-only v10 migration (`v16_recovery_checkpoints`) rebuilding `audit_events` to admit `'checkpoint'` entity type while preserving historical rows, index, and append-only triggers, plus dedicated single-slot-per-scope `recovery_checkpoints` table (`UNIQUE(project_id, scope_id)`).
  - Never touches `handoffs`, `capsules`, or `projects.state` (never overwrites active handoffs or auto-hibernates projects).
  - Strict legacy read-only compatibility (`sqlite_master` table guard in `CheckpointRepository` keeps `v3..v9` DBs zero-migration and byte-identical under `ac prime`).
- **Step 1 — Strictly Read-Only Recovery Snapshot & `--all-refs` (`src/core/prime/recovery.ts`, `src/core/prime/compiler.ts`, `src/adapters/delta-reminder.ts`, `src/core/stats/stats.ts`, `src/core/verify/workflow.ts`, `src/cli/commands/workflow-commands.ts`)**:
  - `### Recovery Snapshot (Read-Only)` rendered strictly below `<!-- agentcarry:prime:dynamic-boundary -->` and `TRUST_BOUNDARY_NOTICE`, keeping `staticPrefixSha256` 100% byte-identical (`DEC-06`).
  - Three structured lines (`previously_stated` / `currently_provable` / `unknown`) + deterministic freshness state machine (`FRESH` / `STALE` / `UNKNOWN`).
  - Content-level worktree fingerprint (HEAD + staged raw diff + per-file status, `stat.mode`, content SHA-256, raw-byte symlink target SHA-256, bounded by 256 files / 2 MiB per file / 16 MiB total) with honest `UNKNOWN` degradation on directories/submodules, oversized/non-regular files, non-lossless paths, or probe timeouts.
  - Same-name branch recreation detection combining `--date=unix` `%H|%gd|%gs` reflog entry timestamp with `assertNoSymlinkSegments`-verified nanosecond reflog file birth signature (`ino:birthtimeNs`, requiring `birthtimeNs > 0n`; degrades to `UNKNOWN (reflog_unavailable)` when unavailable).
  - Same-project, strictly read-only CLI `ac task list --all-refs [--all | --status <status>] [--json]` (`INNER JOIN scopes` on `project_id + scope_id`; CLI-only, MCP remains strictly 7 tools / single-scope per `NO-03`).
- **Step 2 — Deterministic Workflow & Claude Code Auto-Checkpoints (`src/core/capsule/checkpoint.ts`, `src/adapters/claude-code.ts`, `src/adapters/setup-merge.ts`, `src/adapters/setup.ts`, `src/cli/commands/adapter-commands.ts`)**:
  - Best-effort deterministic checkpoints after fresh `claimScopedTask` and committed `verifyScopedTask` (primary DB closed first; never rolls back or masks `VerificationGateError`).
  - Claude Code `PreCompact` / `Stop` / `SessionEnd` hook (`ac hook claude-checkpoint`) with 60s idempotent throttle, end-to-end monotonic deadline across scope resolution + git probes + content reads + dynamic SQLite `busyTimeoutMs`, zero silent legacy DB migration inside hooks, strict fail-open (`{"continue":true,"suppressOutput":true}`, exit 0, zero `decision: "block"`), and zero transcript/source dumps (`NO-04`).
  - 4-event Claude Code hook rendering, merge, legacy upgrade, and uninstall (`SessionStart` / `PreCompact` / `Stop` / `SessionEnd`) backed by a shared structured classifier (`inspectClaudeEventList`) that fails closed on customized flags, fields, mixed custom matchers, or mixed binary paths.

## 2. Key Hardening Closed Across R1–R4 Audits
1. **Same-Second Branch Rebuild & Reflog Lineage Honesty**: Switched reflog format from committer `%ct` to entry timestamp `--date=unix %gd`, added symlink-safe nanosecond file birth signature (`ino:birthtimeNs`, `birthtimeNs > 0n`), removed weak fallback to `FRESH` when birth signature or reflog is unavailable (`UNKNOWN (reflog_unavailable)`), and widened `REFLOG_LINE_RE` for `|` branch names.
2. **Pre/Post-Sample Scope TOCTOU & CAS Concurrency**: Added post-sample verification of live HEAD + symbolic ref (`worktree_mutated_during_probe` -> `scope_drifted`), strict `CHECKPOINT_PRECHECK_UNAVAILABLE` abort on pre-read failure (eliminating CAS bypass), `expectedRevision` CAS + `changes === 1` check, `workspaceId` binding from `requireScope`, and lossless ref parsing without `.trim()`.
3. **End-to-End Hook Deadline & Zero Silent Hook Migration**: Threaded monotonic `deadlineMs` through `resolveGitContext`, `resolveBoundScope` (post-git dynamic `busyTimeoutMs`), `probeWorktreeRecoveryFingerprint`, and `computeContentEntries`; blocked `<50ms` SQLite opens and refused running `runMigrations` inside host hooks when `schemaVersion !== SCHEMA_VERSION`.
4. **Content Fingerprint & Environment Hygiene**: Preserved `isRenameOrig` for clean `git mv` detection (non-degraded `STALE`), hashed raw `Buffer` symlink targets, included `stat.mode` (`chmod`), degraded directories/submodules and non-`ENOENT` `lstat` errors to `UNKNOWN`, stripped `GIT_TRACE*` (including `GIT_TRACE2*`), `GIT_NAMESPACE`, `GIT_GRAFT_FILE`, and `GIT_SHALLOW_FILE`, and included `recoveryContentDigest` in MCP delta digests.
5. **Symmetric Claude Hook Governance & Secret Redaction**: Unified merge/uninstall customization classifier (`manual_merge_required` / `manual_required`) for extra flags, mixed custom matchers, and mixed custom binary paths; fixed non-checkpoint event code (`ignored_non_checkpoint_event`, zero stdin echo) and full-message pre-truncation secret scanning across recovery, throttled snapshots, and hook errors.

## 3. Verification Evidence (Pre-Commit)
- `npm run typecheck`: **PASS**
- `npm test`: **220 / 220 PASS** (24 suites, 0 fail, 0 skipped; `test/v160-m2-interrupt-recovery.test.ts` 20/20 PASS)
- `npm run evals`: **6 / 6 PASS** (`staticPrefixSha256` 100% stable, 925 tokens, 10.5% saved, steady-turn delta 0 tokens)
- `npm run test:eval-gates`: **11 / 11 + 10 / 10 PASS** (`agent-bench` + `dogfood`)
- `git diff --check`: **PASS**

## 4. Next Milestone
- **M3**: Minimal safe `ac restore` (SHA-256 verification + auto-backup before overwrite + atomic replace) + `ac setup` path transparency (`[git-tracked]` / `[local-only]`) + shared Skill interactive `[Y/n]` / non-interactive fail-closed.
