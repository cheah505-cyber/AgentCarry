# AgentCarry v1.6.0 M3 Audit Signoff Card — Minimal Safe `ac restore` + `ac setup` Transparency & Shared Skill Boundary

- **Date**: 2026-12-23
- **Milestone**: v1.6.0 M3 (Decisions 3 & 5: Minimal Safe `ac restore` + `ac setup` `[git-tracked]` / `[local-only]` Path Transparency & Reversible Uninstall Notes + Shared Skill Interactive `[Y/n]` / Non-Interactive Fail-Closed)
- **Audited Range**: `e11fc47..HEAD` (Schema unchanged at v10; MCP unchanged at 7 tools; zero new production dependencies)
- **Implementation**: DeepSeek (initial M3) + Lead Brain (R1–R4b security, concurrency, canonical schema, rollback, and TTY closure)
- **Independent Blind Auditors**: Two independent red-team auditors across R1–R4b (**Unanimous PASS**: `GreyHeron-R4` PASS + `IbisR4` R4b PASS; 0 Blocker, 0 High, 0 new regressions)

## 1. Delivered Scope
- **Minimal Safe `ac restore` (`src/core/backup/restore.ts`, `src/core/backup/backup.ts`, `src/cli/commands/restore-command.ts`, `src/cli/index.ts`)**:
  - Top-level CLI `ac restore <backup-file> [--manifest <path>] [--force] [--cwd <path>] [--home <path>] [--json]` (CLI-only; MCP stays strictly at 7 tools per `DEC-06`).
  - Strict repository binding (`resolveGitContext` + `assertNoNestedManifestAmbiguity` + `.agentcarry/project.toml`) and paired-manifest SHA-256 verification (`verifyProjectBackup` with `expectedProjectId`, WAL header bytes 18–19 pre-check preventing sidecar creation in backup dirs, bounded streaming hashing/copying with `O_NOFOLLOW | O_NONBLOCK`, future schema rejection `RESTORE_SCHEMA_TOO_NEW`, and self-overwrite / symlink guards).
  - Canonical structural validation (`validateRestoreSnapshotStructure`) derived dynamically from `CORE_MIGRATIONS` up to `expectedSchemaVersion` in `:memory:`, checking exact tables (no missing or unexpected tables), views/virtual tables forbidden, canonical indexes and governance trigger definitions `(name, tbl_name, literal-preserving normalized SQL)`, `PRAGMA foreign_key_check`, and single-project ownership across every `project_id`-scoped table (including `audit_events`).
  - Default overwrite refusal (`RESTORE_TARGET_EXISTS`, zero writes/backups without `--force`), per-project restore lockfile (`.ac-restore.lock` via `O_CREAT | O_EXCL | O_NOFOLLOW`), mandatory pre-restore backup directly from the locked `targetDbPath` (self-verified with both `verifyProjectBackup` and `validateRestoreSnapshotStructure`, <=1 MiB manifest guard, strict source-error quarantine fallback `raw_quarantine` for 0-byte/corrupt/hot-journal/orphan-sidecar targets), pre-backup-to-exclusive-lock target fingerprint verification (handling cleanly-closed 0-byte `-wal` cleanly), kernel-atomic non-overwriting `linkSync` publish, and ownership-verified rollback isolating new-generation sidecars before restoring original state.
  - Supports Scenario A (same-scope auto-rebind) and Scenario B (fresh-clone cold restore without `--force`, reporting `scopeCurrentlyBound: false` and prompting `ac init`, including legacy path-only v1 compatibility), with explicit warnings stating SHA-256 verifies paired manifest integrity (not cryptographic origin) and advising restart of any running `ac mcp` / `ac ui` / host agent processes.
- **`ac setup` Path Transparency & Reversible Uninstall Notes (`src/adapters/setup.ts`, `src/adapters/index.ts`, `src/cli/commands/setup-command.ts`)**:
  - Added `pathVisibility: "git-tracked" | "local-only"` (read-only batched `git ls-files -z` + `git check-ignore -z --stdin` with `buildSanitizedGitEnv()`, conservative `"git-tracked"` fallback on failure) and status-aware `uninstallNote` (never advising deletion of existing custom/linked Skill files) across inspect, pre-apply full-path plan, apply summary, and `--json`.
- **Shared Skill Boundary (`src/adapters/setup.ts`, `src/cli/commands/setup-command.ts`, `src/cli/shared.ts`)**:
  - SDK `applySetup` defaults to `skillWriteApproved: false` (fail-closed) and enforces five-way destination checks (including canonicalized absolute target path) against mutated `approvedPlan` objects; `planBinding` locks `effectiveAgentCarryHome`, `canonicalRepoRoot`, `gitRef`, `manifestExists`, and `manifestProjectId` across both `applySetup` and `uninstallSetup`.
  - CLI adds `--with-skill` (mutually exclusive with `--no-skill`, exit 2): non-interactive / CI / `--json` `ac setup --apply` never writes `~/.agents/skills/agentcarry/SKILL.md`; non-interactive `--apply/--uninstall --global` fails closed BEFORE probing external host CLIs; interactive TTY previews the `[local-only]` Skill path and prompts `[Y/n]`.
  - `readInteractiveTtyLine` and `defaultConfirmHumanApproval` enforce strict controlling-TTY complete-line reading (requiring real LF, bounded 64 KiB / 250ms tail drain on >64B truncation, fail-closed `null`/`false` on PTY+EOF or read error).

## 2. Key Hardening Closed Across R1–R4b Audits
1. **PTY+EOF & Truncated-Line Fail-Closed (`shared.ts`)**: Eliminated fail-open empty-string folding on PTY EOF / read errors and drained >64B truncated tails up to LF/EOF (64 KiB / 250ms cap) so leftover bytes cannot leak into subsequent prompts.
2. **Cold & Forced Restore Atomicity, Locking, and Rollback (`restore.ts`)**: Added `.ac-restore.lock` (with init-failure cleanup), kernel-exclusive `linkSync` publish for both cold and `--force` emptied slots, pre-backup core-fingerprint sampling re-checked inside `BEGIN EXCLUSIVE` (with 0-byte `-wal` equivalence for cleanly-closed WAL DBs), new-generation sidecar isolation on rollback, and strict `(dev, ino)` ownership checks on all rollback/cleanup unlinks.
3. **Canonical Schema/Trigger/Index Enforcement (`restore.ts`)**: Replaced name-only trigger checks with `:memory:` migration-derived DDL comparison preserving exact byte case inside single-quoted SQL literals (`'L4_HUMAN_VERIFIED'`), plus canonical index and table allowlists and full `project_id` checks on `audit_events`.
4. **Source vs Staging Quarantine Separation & Env Hygiene (`restore.ts`, `backup.ts`, `setup-command.ts`, `restore-command.ts`)**: Narrowed `PreBackupSourceError` strictly to source DB reads/validation (never degrading staging write/verify errors to quarantine), switched all Git boundary probes to `buildSanitizedGitEnv()`, rejected non-TTY `--global` before spawning host CLIs, and enforced secret/Bidi redaction across restore JSON/text and setup uninstall/JSON outputs.

## 3. Verification Evidence (Pre-Commit)
- `npm run typecheck`: **PASS**
- `npm test`: **231 / 231 PASS** (26 suites, 0 fail, 0 skipped; `test/v160-m3-restore-and-setup-transparency.test.ts` + `test/setup.test.ts` 15/15 PASS)
- `npm run evals`: **6 / 6 PASS** (`staticPrefixSha256` 100% stable, 925 tokens, 10.5% saved, steady-turn delta 0 tokens)
- `npm run test:eval-gates`: **11 / 11 + 10 / 10 PASS** (`agent-bench` + `dogfood`)
- `git diff --check`: **PASS**

## 4. Documented Non-Goals / Deferred Boundaries (Tracked in M5 Threat Model & Risk Register)
- Offline backup SHA-256 manifests verify paired integrity, not cryptographic origin authentication across machines; backups must come from trusted storage (explicitly surfaced in CLI help, stdout, and JSON `warnings`).
- Active idle connections (`ac mcp` / `ac ui`) are not drained via cross-process OS maintenance locks; CLI help and restore `warnings` explicitly instruct restarting running host processes.

## 5. Next Milestone
- **M4**: `ac init --local-only` (`.git/info/exclude`) + `ac setup --apply --profile minimal|repo`.
