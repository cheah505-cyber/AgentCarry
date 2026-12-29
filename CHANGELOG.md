# Changelog

All notable changes to `@agentcarry/cli` are documented in this file.

## [1.6.3] - 2026-12-29

- **150k+ Scale Capacity & Worktree Snapshot Integrity (`PERF-SCALE-01`)**:
  - Merged Git index flag and gitlink inspection into a single pure-Buffer `git ls-files -v --stage -z` scanner (`128 MiB`, zero O(N) string allocation on clean entries, rejects unmerged gitlinks, caps sample at 16 with exact `flaggedPathCount`); rewrote `parsePorcelainZ` on raw `Buffer` with strict UTF-8 & canonical path checks (`assertCanonicalSnapshotRelPath`) and raw-buffer symlink target hashing.
  - Added kernel-pinned streaming 64 KiB file hashing (`hashRegularFileUnderRoot`) with nanosecond `mtimeNs`/`ctimeNs` mutation detection (`fstatSync(fd, { bigint: true })`), raised clean/dirty lockfile single-file hash caps to `32 MiB`, enforced a shared `20s` snapshot deadline across Git commands, runtime probes, and file hashing with deterministic `SNAPSHOT_DEADLINE_EXCEEDED` vs `GIT_SNAPSHOT_TIMEOUT`/`RUNTIME_PROBE_TIMEOUT`/`RUNTIME_PROBE_SIGNALLED`/`GIT_SNAPSHOT_SIGNALLED`/`GIT_BUFFER_EXCEEDED` attribution, and rejected non-`ENOENT` runtime probe failures instead of misclassifying them as `ABSENT`.
  - Moved `probeWorktreeRecoveryFingerprint` outside SQLite `BEGIN DEFERRED` read transactions, deduplicated `ac prime --changed` `git status` sampling via a single-scan callback with an independent 5s / `32 MiB` fallback collector (sanitized structured failure reasons + `sanitizeTerminalInline` rendering), and gave reflog probing an independent `16 MiB / 350 ms` sub-budget.
- **Monorepo `M5 + L1/L4 + SP1` Closure Guards & `ac restore` Table Structure Verification (Zero Schema Migration / Zero New Manifest Keys / 7-Tool MCP Preserved)**:
  - Expanded cross-ecosystem protected lockfile and workspace manifest coverage (`Cargo.lock`, `uv.lock`, `poetry.lock`, `go.sum`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`, `flake.lock`, `pnpm-workspace.yaml`, `go.work`), raised `MAX_ALLOWED_PROTECTED_PATHS` from `32` to `128` (aligned with `MAX_DETAIL_LINES = 160` and `48 KiB` approval payload budget), decoupled `ac prime --changed` L2 candidate recall to `512` paths with byte-identical `staticPrefixSha256`, and blocked `--isolated-worktree` when `verify_input_paths` is non-empty.
  - Hardened `verify_input_paths` to reject glob characters (`*?[]{}`), control/Bidi characters, and symlinks inside declared input directories (`SYMLINK_NOT_ALLOWED`); reported sanitized `absentInputPaths` on `ac verify`.
  - Added zero-migration human closure policy anchoring (`policyClosureAnchorVersion: 1` + `policyManifestClosureDigest` in immutable `audit_events`) across synchronous TTY prompts (anti-TOCTOU freeze) and asynchronous approval tickets (`task.add.acceptance_command` / `task.set_policy.acceptance_command`, rejecting unanchored/drifted tickets with HTTP `409` on Web UI), with monotonic non-downgrade protection and legacy unanchored task compatibility.
  - Strengthened `ac restore` with canonical table DDL, `PRAGMA table_info`, inline `UNIQUE`, `PRAGMA foreign_key_list`, and contiguous `schema_migrations` (`1..10`) verification; wrapped corrupted/symlinked manifest checks to record `task.complete_rejected` audits and return `unverified` provenance trailers.
- **Diagnostics & Error Surface Notice**:
  - **Public type & exit-code change (`ac doctor --workspace`)**: `WorkspaceRepoStatus.dirtyCount` is now `number | null` (returning `null` and `branch: "UNKNOWN"` when Git probing fails instead of misreporting `0` / `"DETACHED"`), and probe failures now emit `WS-01` with `severity: "error"` so non-strict `ac doctor` exits `1` on broken/unreadable workspace repos (ordinary dirty trees remain `warn`).
  - Normalized snapshot exceptions to `VERIFICATION_SNAPSHOT_REJECTED` and routed provenance/governance CLI stderr paths through `sanitizeCliErrorMessage`.
  - Documented `Git >= 2.31` requirement, sparse-checkout and non-UTF-8/backslash dirty filename fail-closed boundaries, and completed 5-round `PROC-01` dual-blind code audit signoff (`9e41803..606cdd7`).

## [1.6.2] - 2026-12-29

- **MCP Standby/Active Metadata Parity (`src/mcp/server.ts`)**: Standby mode in non-Git or uninitialized directories now advertises the same 7 static tool schemas and shared workspace-neutral `MCP_SERVER_INSTRUCTIONS` as active mode while keeping every `tools/call` strictly fail-closed (`isError: true`, `SCOPE_UNINITIALIZED`, zero SQLite/disk access). Prevents MCP clients with shared per-server schema caches or background refreshes without workspace `cwd` from wiping cached tool JSONs, and allows sandboxed MCP inspectors (e.g. Glama) to inspect tool definitions without `ac init`.
- **CI & OIDC Release Hygiene**: Added non-runtime doc/index `paths-ignore`, `workflow_dispatch`, and PR-only `concurrency` to `.github/workflows/ci.yml`; switched `.github/workflows/release.yml` to native npm OIDC Trusted Publishing (`id-token: write` without empty `_authToken` interference); added `glama.json` maintainer manifest and live Glama score badges in bilingual READMEs.

## [1.6.1] - 2026-12-28

- **Cross-Project TTY-Gated Desktop Approvals (`ac approvals watch --all --dialog`)**: Added safe cross-project pending ticket discovery across `~/.agentcarry/projects/` with mandatory controlling-TTY enforcement, `--max-per-poll` (`1..32`, default `5`), `Project: <slug> (<canonicalRootPath>)` first-line dialog/terminal context, full newline/Bidi/secret fail-closed guards, pre- and post-prompt live scope re-binding (`rebindAndVerifyProjectScope`) to block TOCTOU manifest swaps, permanent `mismatch` classification for tampered `project_id`, and exponential backoff (`2→16` polls) for transient scope errors to prevent multi-project starvation.
- **Read-Only Pending Approval Hint in `ac prime` Dynamic Tail**: Surfaces `pending_approvals: <N>` strictly after `DYNAMIC_BOUNDARY_MARKER` when pending tickets exist (`0` bytes when `0`, zero `staticPrefixSha256` drift, drops cleanly under tight `tokenBudget` without evicting `active_handoff`).
- **Low-Noise `ac doctor` Diagnostics & Official `SKILL.md` Upgrade Path**: Added `info`-only checks for long `HANDOFF.md` (`>80` lines) and outdated official `~/.agents/skills/agentcarry/SKILL.md` (with symlink skipping, `--skip-global-configs` respect, unreadable-file error isolation, and zero false positives on user-customized skills), shared `skill-digests.ts` registry covering the `v1.6.0` bundled Skill fixture for clean in-place upgrades via `ac setup --apply --with-skill`.
- **Governance & Anti-Bloat Hygiene**: Losslessly archived closed `v0.1–v1.6` tasks to `docs/archive/tasks-v0.1-v1.6.md`, converged `HANDOFF.md` to a permanent navigation stub, updated `PROC-01` allowlist with approval write-surface files, and refreshed `skills/agentcarry/SKILL.md`.

## [1.6.0] - 2026-12-28

- **Async Human Approvals & Cross-Project Console (`M1`, `APPROVAL-WAIT-01`)**: Added 5-minute approval ticket queue (`ac approve <code>`, `ac approvals`), Linux `zenity` desktop dialog (`ac approvals watch --dialog`), cross-project browser console (`ac ui --enable-approvals`), read-only bounded polling (`ac approvals wait <requestId>`), active pending cap (`32`) with `action_hash` reuse, and separated bound-effect rendering.
- **Interrupt Recovery, Cross-Branch Visibility & Zero-Noise Tryout (`M2`, `M4`)**: Added deterministic recovery checkpoints (`ac hook claude-checkpoint` for `PreCompact`/`Stop`/`SessionEnd`), read-only `ac task list --all-refs`, `ac init --local-only`, and `ac setup --profile minimal|repo`.
- **Locked Atomic Restore & Security Hardening (`M3`, `M5`)**: Added `.ac-restore.lock` protected `ac restore <backup-file> [--force]` with mandatory pre-restore backup and interactive TTY confirmation, expanded secret scanning, reverse mutation negative tests, and tightened `PROTECTED_PATH_RES`.
- **Governance & UX Hygiene (`BRIDGE-COMPACT-01`, `HANDOFF-CAS-01`, `V161-HYGIENE-01`)**: Compacted `AGENTS.md` bridge template, added `--expected-handoff-id` CAS guard to CLI & MCP `handoff save`, bounded `ac events` pagination (`--limit`/`--since-seq`/`--task`), calibrated CJK token estimation (`1.2` tok/char) with overflow field breakdown and sanitized flag errors, tightened MCP 7 annotated tools (`<=5500 B`), and added sparse-checkout handling in `ac memory lint`.
- **Pi Coding Agent Package (`PI-PACKAGE-01`)**: Packaged cache-safe Pi extension (`dist/pi/extension.js`), `/ac` commands, and Pi package gallery metadata.
- **Evaluation Hardening & Documentation (`EVAL-HARDEN-01`, `DOC-README-V160-01`)**: Added `pass@k`/`pass^k` harness metrics, `evals/perf-benchmark.mjs`, refreshed bilingual README workflows and 26-command CLI reference, aligned `ac --help` `hook` subcommands, and added `docs/launch/v1.6-launch-kit.md`.

## [1.5.0] - 2026-12-22

- Added first-edit path-scoped L2 rule delivery priority (`ac prime --changed` / `--path` / `--rules-page`) and conditional 1-line L2 existence hint (`--no-l2-hint`).
- Added event-based memory anti-rot commands (`ac memory lint` / `revise` / `confirm` / `retire` / `history`) and `ac handoff save --lesson`.
- Added read-only sanitized history inspection (`ac handoff list --all`, `ac task log`, `ac scope list`, `ac events --jsonl`) and MCP Standby mode for uninitialized repositories.
- Added 1-command safe multi-host onboarding (`ac setup --apply [--global]`) across 7 audited hosts plus verified local SQLite backups (`ac backup` / `ac backup verify`).
- Added Schema v8 baseline anchor and committed protected-path verification (`PROTECTED_PATH_COMMITTED`).

## [1.3.1] - 2026-12-14

- Added read-only governance stats (`ac stats` and `ac ui` dashboard stats), semantic path-scoped L2 ordering, and interactive human-approved task policy updates (`ac task set-policy`).

## [1.3.0] - 2026-12-11

- Added offline SQLite memory search (`ac memory search`), task update/cancel lifecycle hardening, and `PROJECT_SUMMARY.md` hygiene checks.

## [1.2.0] - 2026-12-10

- Added `ac setup` onboarding wizard, 60-second isolated sandbox demo (`npm run demo`), and live cross-host signoff for Pi Coding Agent and OpenClaw.

## [1.1.0] - 2026-12-09

- Added path-scoped L2 rules (`--path-glob`) and Git commit provenance trailers (`ac provenance trailer` / `ac provenance log`).

## [1.0.1] - 2026-12-09

- Initial public open-source release with local SQLite WAL state, `ac prime`, `ac handoff`, version-bound `ac verify`, 7-tool stdio MCP server, `ac doctor`, `ac hibernate` / `ac wake`, and read-only `ac ui`.
