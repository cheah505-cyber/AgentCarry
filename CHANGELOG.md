# Changelog

All notable changes to `@agentcarry/cli` are documented in this file.

## [1.6.8] - 2026-12-30

- **CLI Usability & Error-Recovery Fixes (`ac handoff save`, `ac verify`)**:
  - Normalized leading-dash prose values (e.g., bullet lists starting with `- `) for `ac handoff save` flags (`--done`, `--next`, `--questions`, `--blockers`, `--lesson`) while keeping missing-value and unknown-flag checks fail-closed.
  - Added a direct policy-command hint when `--allow-protected-path` is mistakenly passed to `ac verify`, pointing callers straight to `ac task set-policy` / `ac task add` to eliminate wasted help-lookup turns.
- **Official MCP Registry Packaging & Bilingual Quick-Start Refresh**:
  - Added `"mcpName": "io.github.cheah505-cyber/agentcarry"` in `package.json` and root `server.json` (`2025-12-11/server.schema.json`) for Official MCP Registry (`registry.modelcontextprotocol.io`) publishing and downstream PulseMCP sync.
  - Updated bilingual `README.md` / `README.zh-CN.md` to clear stale `v1.5.0` platform status labels, surface `Node.js >= 24.0.0` and non-TTY approval guidance up front, upgrade the 30-second Quick Start to demonstrate live post-verify stale blocking (`ac verify` -> edit -> `ac task done` blocked), and document honest simple-task & reasoning-model cost bounds from the 76-run cross-vendor `eslint` evaluation.

## [1.6.7] - 2026-12-30

- **Strictly Read-Only Backup Listing & Doctor State Health (`ac backup list`, `ac doctor --verbose`, `ac ui`, Zero Schema Migration)**:
  - Added read-only `listProjectBackups` and `ac backup list [--limit 1..200]` backed by pure filesystem/Git `resolveLocalProjectBinding` (never opens `state.db`, never creates/touches `-wal`/`-shm` sidecars, and works on `chmod 0555` read-only state directories), rejecting symlinked `backups/` or `backups/<projectId>/` fail-closed (`BACKUP_UNSAFE_PATH`), scanning at most 512 entries with explicit `truncated` disclosure, sorting newest-first, skipping orphan/symlink/control-char filenames, degrading corrupt/mismatched/control-char manifests (`acVersion`/`projectId`/`slug`/`createdAt`/`dbFileName` and nested `scopes[].scopeId`/`gitRef`) to `manifestValid: false` (and `BACKUP_MANIFEST_INVALID` in `ac backup verify`), and sanitizing terminal output via `sanitizeTerminalInline`.
  - Added symlink-safe, bounded `probeDoctorStateHealth` (`stateDbBytes`, `backupCount`, `latestBackupAt`, `backupScanTruncated`) to `ac doctor` (surfaced in `ac doctor --verbose` and XSS-safe `textContent`-only `ac ui` alongside `Runtime`, keeping default `ac doctor` compact), and preserved `initialized: true` + `stateHealth` with a `DOC-05` warning when a locally bound state DB cannot be opened (e.g. read-only state directory).
- **Web UI Early-Rejection Stability & HTTP Error-Body Stream Bounding**:
  - Fixed Windows `fetch ECONNRESET` on unread-body Web UI error rejections by sending `Connection: close` on early POST/non-GET rejections and rewriting `readJsonBody` to pause (instead of `req.destroy()`) when exceeding `64 KiB`, ensuring real `413 Payload Too Large` + `Connection: close` delivery across single-shot and slow chunked requests; removed the masking `.catch()` in `test/local-ui.test.ts` and added direct 413 regression assertions.
  - Closed `v1.6.6` Round-3 Nit-1 in `evals/agent-bench/openai-compatible-runner.mjs`: added `readBoundedResponseText` streaming reads capped at `Math.max(256 KiB, keyBytes * 4 + 8 KiB)` with unconditional `reader.cancel()` on every non-EOF exit (including exact `maxBytes`-aligned chunks) so oversized error streams abort early while preserving full pre-truncation secret redaction.
- **Dead-Code Hygiene, `noUnusedLocals` & Node 24 Native GitHub Actions**:
  - Removed all 11 unused imports/locals across `src/` and `test/` (including `src/adapters/setup.ts` `readSmallRegularFileUnderRoot` and `MAX_CONFIG_PROBE_BYTES`, while preserving `this.#core.requireProject(input.projectId)` validation) and enabled `"noUnusedLocals": true` in `tsconfig.json`.
  - Upgraded all 4 GitHub Actions workflows to Node 24 native `actions/checkout@v7`, `actions/setup-node@v7`, and `actions/upload-artifact@v7`, narrowed `.github/workflows/release.yml` permissions to `contents: read` + `id-token: write` with `persist-credentials: false`, added `docs/ac-adoption-risk-register.md` to `ci.yml` `paths-ignore`, and completed 3-round dual-blind `PROC-01` signoff (`b1d0522..a24223f`).

## [1.6.6] - 2026-12-30

- **Setup Merge & Uninstall Boundary Hardening (`src/adapters/setup-merge.ts`, `src/adapters/host-native-mcp.ts`, `src/adapters/setup.ts`)**:
  - Enforced the `128 KiB` (`MAX_SETUP_MERGE_BYTES`) post-merge UTF-8 byte cap across all 4 automatic merge exits so borderline files never cross the read limit and lock out future `inspect`/`uninstall`, and failed closed (`manual_merge_required`) on malformed `agentcarry:bridge:start|end` marker lines outside fenced code blocks (closing `v1.6.5` audit Nit-1 & Nit-2).
  - Added `serializeJsonWithinSetupLimit` across `.claude/settings.local.json`, `mcpServers`, and OpenCode uninstall paths: keeps 2-space pretty-print for normal configs, automatically falls back to compact JSON (preserving BOM/EOL and user data) when pretty-printing would exceed `128 KiB`, fails closed when even compact JSON exceeds `128 KiB`, and aligned all 5 repo fail-closed refusal messages to report `(symlink, exceeds the read limit, or is unreadable)`.
- **Multi-Host Runtime Diagnostics & Actionable Setup Summaries (`ac doctor --verbose`, `ac setup`)**:
  - Added read-only, shell-free runtime probing (`probeDoctorRuntime` / `parseGitVersionString` with `sanitizeTerminalInline` ANSI/Bidi stripping / `isGitVersionSupported`) verifying Node `>=24` and Git `>=2.31` (emitting `DOC-01` `warn` on missing or `<2.31` Git without false warnings on modern Git).
  - Added `ac doctor --verbose` / `-v` to display `Runtime` and per-file sanitized `Rule Source Inventory` (keeping default `ac doctor` compact), upgraded `ac setup` preview with explicit status counts (`ready`, `configured`, `manual`, `blocked`), `Attention:` / `Next step: resolve ...` / pure `manual_only` notes, and itemized `ac setup --apply` failure/blocked/manual guidance.
- **Direct-API Prompt-Cache Telemetry & Large-Repo Cross-OS Benchmark Tiers (`evals/`)**:
  - Added zero-dependency provider cache telemetry parsing (`extractProviderUsage` supporting OpenAI, DeepSeek, Anthropic `input_tokens + cache_read + cache_creation` semantics, Gemini snake_case & REST camelCase, and honest `provider_omitted`) and the controlled `evals/agent-bench/cli.mjs cache-probe` CLI (comparing real `ac prime` static prefix against an equal-length volatile header, `--provider custom` via `API_KEY` / `CUSTOM_API_KEY`, full pre-truncation secret redaction preserving `[REDACTED]`, Markdown `## Infra Errors` disclosure, and non-zero exit code on infra failure).
  - Extended `evals/perf-benchmark.mjs` (streaming `git fast-import` + `--dirty`) and `.github/workflows/perf-cross-os.yml` (`50/10k/50k/100k` scales with validated `env:` inputs), backfilled 10k+15 (3-OS) and 100k+15 (Linux & Windows NTFS) baselines into `docs/ac-adoption-risk-register.md`, relaxed Windows-only timing budgets in two M4/M5 tests without weakening assertions, and completed dual-blind `PROC-01` signoff (`997358f..44ac1f4`).

## [1.6.5] - 2026-12-29

- **Reversible Pointer Bridges for Existing Secondary Host Rule Files (`ac setup` / `ac setup --uninstall` / `ac doctor`)**:
  - Automatically appends a compact, marker-bounded pointer bridge (pointing to `AGENTS.md` + `ac prime --changed`, using `@AGENTS.md` in `CLAUDE.md`) to pre-existing secondary host instruction files (`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules`) during `ac setup --apply` (default `repo` profile) while never creating absent host files, keeping `--profile minimal` strictly zero-host-write, honoring `--host <id>` symmetrically across apply and uninstall, safely skipping `.clinerules/` directories, failing closed on leaf/parent/directory symlinks and `>128 KiB` files, requiring manual handling for unclosed fences / malformed markers / custom blocks / missing trailing newlines, enforcing `approvedPlan` tamper & drift rejection (`APPROVED_PLAN_MISMATCH`), and restoring CRLF / BOM / mixed-EOL / empty files byte-for-byte on `ac setup --uninstall` (`removeFile: false`).
  - Updated `ac doctor` rule-source bridge detection to recognize managed pointer bridges consistently across secondary host entrypoints.
- **Read-Only Verification First-Pass Quality & Exhaustive Rejection Buckets (`ac stats` & `ac ui`, Zero Schema Migration)**:
  - Added `verification.firstPass` (`tasksWithVerify`, `firstPassCount`, `firstPassRate`, `retryPassCount`, `neverPassedCount`, `slowVerifyCount` >10s) and compile-time exhaustive `verification.rejectionCategories` (`failedVerification`, `staleAfterEdit`, `protectedPathBlocked`, `unverifiedCompletion`, `snapshotOrPolicyOther`) strictly partitioning all 21 `VerificationGateErrorCode`s + `CORRUPT_PAYLOAD`/`UNKNOWN` on `task.complete_rejected` (`sum === completeRejected`, decoupled from `verification.failed`), surfaced in `ac stats` (`Verify Qual: ... rej_buckets(...)`) and strictly read-only `ac ui`.
  - Added an XSS-safe (`textContent` / `createTextNode` only) Rule Sources & Hygiene panel to `ac ui` backed by `/api/doctor`.
- **Hardened `ac doctor` Truncation/Determinism, 6-Scene v1.6 Sandbox Demo & `PROC-01` Signoff**:
  - Closed `v1.6.4` and `v1.6.5` Round-1 audit findings: explicit `ruleSources.truncated = true` + `DOC-02` info disclosure when explicit or default global L0 configs exceed `512 KiB` (preserving segment-by-segment symlink rejection without false truncation), deterministic skipping & `DOC-02` disclosure when rule dirs exceed `512` entries (avoiding `readdir`-order-dependent partial samples, while deterministically code-unit sorting `65..512` entries to the top `64`), hardened `perf-cross-os.yml` `iterations` validation (`set -euo pipefail`, `^[1-9][0-9]?$` blocking leading-zero octal), upgraded `evals/demo-60s.mjs` to the 6-scene v1.6 isolated sandbox walkthrough (zero cleanup leftovers), and completed dual-blind `PROC-01` code audit signoff (`50b17ab..1c46ff1`).

## [1.6.4] - 2026-12-29

- **Multi-Host Rule-Source Governance & Hardened `ac doctor` Diagnostics (`DOC-02`, Zero Schema Migration)**:
  - Added read-only `ruleSources` inventory to `ac doctor` (`--json` & CLI summary) spanning `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.cursor/rules/*.mdc`, `.claude/rules/*.md`, and L0 global host configs (`~/.agents`, `~/.claude`, `~/.codex`, `~/.gemini`), with per-host always-loaded token budget checks (`>4000` tokens per host session, avoiding false `--strict` warnings across mutually exclusive hosts while honoring explicit `@AGENTS.md` imports), unbridged multi-host entrypoint warnings, and low-noise `info` detection of verbatim duplicated substantive rule lines (`>=3` lines `>=40` chars, ignoring managed bridge blocks and `.cursor/rules/agentcarry.mdc`).
  - Hardened rule-source scanning against malicious/untrusted repos: O(n) linear managed-bridge block stripping (anti-ReDoS), bounded `opendirSync` traversal (`<=512` entries / `<=64` files per rules dir) and shared `2 MiB` cross-source byte budget with explicit `truncated` + `DOC-02` info disclosure, segment-by-segment `lstat` parent/leaf symlink rejection on default L0 paths, `lstat` regular-file parent-dir upward-bleed checks (skipping `$HOME` under `--skip-global-configs`), C0/C1/Bidi filename filtering, and `sanitizeTerminalInline` output sanitization across `ac doctor` text lines.
- **Read-Only Verification Duration & Human Approval Observability (`ac stats` & `ac ui`, Zero Schema Migration)**:
  - Added `verification.durationStats` (`sampleCount`, `avgMs`, `p50Ms`, `p95Ms`, `maxMs` with 24h upper bound, Welford running mean, and resilient legacy JSON fallback) and `approvals` (`available`, `total`, `approved`, `rejected`, `expired`, `pending`, gracefully degrading to `available: false` on pre-v9 databases missing `approval_requests` or required columns) in strictly read-only `BEGIN DEFERRED` / `ROLLBACK` transactions and XSS-safe `ac ui` text-node rendering.
- **Verifier Exit-Code Tightening, Skill Hygiene & 3-OS Latency Baseline (`V164-HYGIENE-01`, `PROC-01` Signed Off)**:
  - Tightened `tryRunGitUtf8` in `src/core/verify/verifier.ts` so only clean detached-HEAD `exit 1` (`!killed && !signal && status === 1`) falls back to `detached:<sha>`, while `exit 128` / corrupt `HEAD` / spawn errors / `ENOBUFS` / signals / timeouts fail closed (`VERIFICATION_SNAPSHOT_REJECTED`).
  - Fixed `ac status` → `ac stats` in `skills/agentcarry/SKILL.md`, registered the frozen `v1.6.1`–`v1.6.3` official Skill SHA-256 (`7455a89b...36bb`) for clean in-place upgrades via `ac setup --apply --with-skill`, cleaned unused constants/imports in `src/cli/pending-approval.ts`, added a manual `workflow_dispatch` 3-OS latency benchmark workflow (`.github/workflows/perf-cross-os.yml`), backfilled real Linux/macOS/Windows latency baselines into `docs/ac-adoption-risk-register.md`, aligned bilingual `CAPABILITIES` docs, and completed dual-blind `PROC-01` code audit signoff (`58dfa83..66023be`).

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
