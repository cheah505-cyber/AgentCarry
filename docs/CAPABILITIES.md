# AgentCarry Complete Capabilities Guide (`v1.6.3`)

<p>
  <strong>English</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.zh-CN.md">简体中文</a> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.md">Back to README</a>
</p>

> This guide covers AgentCarry `v1.6.3` (`Schema v10`, Node.js `>= 24.0.0`), building on the `v1.5.0`–`v1.6.2` releases. Features still under consideration are listed separately in the roadmap.

---

## 1. Seven Core Capability Pillars (Implemented through `v1.6.3`)

### 1.1 Cross-Tool, Cross-Session & Post-Compaction Continuity
Switch between Tier 1 live-signed-off hosts (**Claude Code**, **Codex CLI**, **Cursor CLI**, **Google Antigravity**, **OpenCode**, **OMP**, **Pi**, **Hermes Agent**, **OpenClaw**), Tier 2 isolated-binary-verified hosts (**Gemini CLI**, **GitHub Copilot CLI**), or Tier 3 probe-only/standards integrations (**Grok Build**, **Zcode**) without copy-pasting chat history. On **Claude Code**, configuring the `SessionStart` hook (`startup|resume|compact|clear|fork`) re-primes automatically across session start, resume, compaction, `/clear`, and `fork`—and surfaces a single-line reminder when an unbound worktree contains `.agentcarry/project.toml` while staying silent (`suppressOutput: true`) where no manifest exists.

- **What it does**:
  - `ac init`: Creates `.agentcarry/project.toml` and binds local task and handoff state to `(clone, worktree, branch)` (approved L1 and path-scoped L2 rules are shared within the project).
  - `ac setup [--apply] [--global] [--uninstall]`: Strictly read-only preview by default. `--apply` creates/merges repo configs without overwriting existing user files and optionally installs user-level `~/.agents/skills/agentcarry/SKILL.md` (`--no-skill` skips Skill installation). Opt-in `--apply --global` (and `--uninstall --global`) configures user-level MCP for **7 audited auto-write hosts** (`codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, `github-copilot`) behind interactive TTY `[y/N]` confirmation and out-of-Git config backups (`~/.agentcarry/backups/setup/<runId>/`, `0700`/`0600`), with `XDG_CONFIG_HOME` / redirection fail-closed checks. **`grok-build` stays probe-only (`manual_only`)**.
  - `ac handoff save [--lesson <text>]` / `show` / `list --all` (and MCP `carry_handoff_save` / `carry_handoff_show`): Stores one active, scoped handoff capped at **≤500 estimated tokens**, archiving prior handoffs automatically; optional `--lesson` atomically captures proposed friction rules (never auto-activating) with pre-write secret/MemoryTrap scanning and secret-blocked audit logging.
  - `ac backup` / `ac backup verify <file>`: Creates a WAL-consistent single-file SQLite snapshot (`node:sqlite` online backup) + SHA-256 manifest (`0700`/`0600`, out-of-Git, no symlinks) for verified offline recovery (see [docs/offline-backup-restore.md](offline-backup-restore.md)).
  - `ac hibernate` / `ac wake`: Pauses a project into a cold-start capsule (with a summary capped at **≤500 estimated tokens**) and restores it later with Git drift detection and cross-worktree stale export checks.
  - `ac coldread prompt` / `ac coldread score`: Runs a 5-question blind handoff form check so you can inspect whether a fresh session picked up the baton.
  - `ac export-index`: Exports a one-way, read-only Markdown view to `.agentcarry/PROJECT_INDEX.md` (never reverse-synced into SQLite).
- **Why this structure helps**: Dynamic work state lives in local SQLite instead of churning `CLAUDE.md` / `AGENTS.md`, while tasks and handoffs remain length-capped and isolated by worktree and branch.

### 1.2 Version-Bound Verification Gate & Commit Provenance
AgentCarry rejects task closure when verification evidence is missing, failed, or stale. It cannot prevent an agent from claiming success in plain chat, but it turns controlled task closure into a deterministic disk-state check.

- **What it does**:
  - `ac task <add|list|show|update|set-policy|cancel|claim|suspend|resume|verify|done>`: Scoped task state machine with optimistic revision locking (`--expected-revision`) and idempotency keys (`--idempotency-key`).
  - **Human-approved acceptance commands & protected-path allowlists**: Setting or changing `acceptance_command`, `max_verify_attempts`, `allowed_protected_paths` (`--allow-protected-path <path>` / `--clear-allowed-protected-paths`), or refreshing a task's baseline (`--refresh-baseline`) requires interactive human `APPROVE` confirmation in a real terminal (`ac task add ... --human-approved-policy` or `ac task set-policy`). Agents cannot modify verification policy via CLI `task update` or MCP; `.agentcarry/*` and `.github/workflows/*` are permanently non-allowlistable.
  - **Task baseline anchor & committed protected-path audit (`PROTECTED_PATH_COMMITTED`)**: Schema v8 anchors `baseline_git_head_sha` when a trusted acceptance policy is created (or first set on a `ready` task) and audits net tree diffs between baseline and `HEAD` across `ac verify`, `ac task done`, and `ac provenance trailer`. Unauthorized edits to protected tests/configs are rejected even if committed via `git commit`, `git mv`, `git commit --amend`, `--isolated-worktree` self-commits, or spoofed via `git replace` (`GIT_NO_REPLACE_OBJECTS=1`). One-shot `--allow-dirty-path` never exempts committed protected paths.
  - **Snapshot & command-digest binding (`ac verify <id>`)**: Evidence binds the worktree snapshot, baseline SHA, command/allowlist digests, and protected configuration digests, plus optional configured runtime probes and extra input paths. *(Coverage boundary: `ac verify` proves the approved command exited `0` on the exact bound snapshot without tampering; test sufficiency, determinism, and coverage of requirements remain a human policy-review responsibility.)*
  - **Anti-tamper verification options**:
    - `ac verify <id> --isolated-worktree` optionally runs verification in a temporary detached Git worktree (isolates the checkout directory, not the operating system);
    - `VERIFICATION_MUTATED_CONTENT` fails verification if repository files are modified while the test command is running;
    - Hidden Git index flags (`skip-worktree` / `assume-unchanged`), unmerged gitlink conflicts, and non-UTF-8 / backslash / Windows-drive-prefixed dirty filenames are rejected fail-closed so changes cannot be hidden from or mis-parsed by the snapshot (sparse-checkout trees with `skip-worktree` flags are currently fail-closed for `ac verify` — run formal verification on a full non-sparse worktree/clone), and `--seed` records deterministic replay seeds.
    - **Monorepo workflow & boundaries (`M5` + `L1`/`L4` + `SP1`)**: Each `(clone, worktree, gitRef)` keeps a single authoritative `scope_id` and whole-worktree `contentTreeDigest` (tests may run package-scoped commands, but verification evidence never goes blind to cross-package or root config edits). Use `ac prime --path` / `--changed` (up to 512 candidate paths for L2 rule recall) for cross-package context, use separate `git worktree` checkouts (with committed `.agentcarry/project.toml` and `ac init` per worktree) for parallel agents, and declare gitignored inputs via exact repo-relative paths in `verify_input_paths` (glob patterns `*?[]{}` are rejected; `--isolated-worktree` rejects non-empty `verify_input_paths`). Cross-ecosystem lockfiles (`Cargo.lock`, `uv.lock`, `poetry.lock`, `go.sum`, `pnpm-workspace.yaml`, `go.work`, etc.) are protected at both root and nested package paths.
  - **Sanitized failure diagnostics & safe evidence projection (`ac verify`)**: Full stdout/stderr streams are projected before truncation—redacting full PEM private key blocks and high-confidence secrets, stripping terminal escapes/Bidi/invisible characters with a fail-closed second pass—while preserving balanced head+tail root causes (≤1024 UTF-8 bytes persisted; ≤60 lines / ≤4096 bytes on CLI failures without starving stdout). `ac verify --json` omits raw `stdout`/`stderr` by default (pass `--show-output` to opt in).
  - **Closure recheck & rejection audit**: At task closure (`ac task done` / `carry_task_done`), AgentCarry rechecks the worktree, baseline-to-`HEAD` committed protected-path diffs, and command digests. Missing, dirty-protected (`PROTECTED_PATH_DIRTY`), committed-protected (`PROTECTED_PATH_COMMITTED`), or stale (`VERIFICATION_EVIDENCE_STALE`) evidence blocks closure; verification-gate rejections are logged to `audit_events` (recording failures are reported explicitly).
  - **Git commit provenance (`ac provenance trailer` / `ac provenance log`)**: `ac provenance trailer` generates RFC 822 commit trailers (`AgentCarry-Task` / `AgentCarry-Verify`), and `ac provenance log` checks them against local verification evidence. This is an audit aid, not cryptographic proof of commit contents.

### 1.3 Token Budget Governance & Prompt-Cache-Friendly Compilation
Keep session startup briefs predictable, bounded, and friendly to provider prompt caches.

- **What it does**:
  - **Static prefix + dynamic tail (`ac prime` / MCP `carry_prime`)**: With unchanged static inputs (project identity, budget, redlines, static routes, and verified L1 rules), the compiler preserves exact prefix bytes (11/11 identical SHA-256 hashes in the local benchmark fixture) and places volatile handoffs, open tasks, and matched L2 rules in the dynamic tail after `<!-- agentcarry:prime:dynamic-boundary -->`.
  - **Deterministic budget pruning & first-edit L2 priority**: Prunes dynamic content against an estimated token budget in fixed priority order protecting `active_handoff`, `in_progress`, explicit focus task (`--task` / `handoff.taskId`), and Top-1 Ready, while placing matched path-scoped L2 rules **ahead of ordinary Ready tasks** and disclosing pruned L2/Ready IDs deterministically. The structured result always flags dropped handoffs (`activeHandoffDropped`), while inline notices degrade gracefully (`full`/`compact`/`none`).
  - **Path-scoped L2 rule delivery & read-only pagination (`ac prime --changed` / `--path` / `--rules-page <n>` / MCP `carry_prime`)**: Injects verified L2 rules whose `--path-glob` matches the target files (≤600 estimated tokens/prime), emits a conditional 1-line L2 existence hint when no paths are passed (`--no-l2-hint` / `include_l2_hint: false` suppresses it, 0 bytes when no L2 rules exist), and supports deterministic single-target pagination (`--path <file> --rules-page <n> [--rules-cursor <digest>]`) for dense rule sets.
  - **Change-aware delta (`ac hook delta` / `carry_prime(last_fingerprint)`)**: When the fingerprint matches, `ac hook delta` emits no reminder text; MCP `carry_prime` (compiled inside a single read-only SQLite snapshot) returns a compact `changed: false` metadata response instead of repeating the full brief.
  - **Compact deduplicated MCP toolset**: The stdio MCP server exposes **7 focused tools** (`carry_prime`, `carry_handoff_show`, `carry_handoff_save`, `carry_task_list`, `carry_task_claim`, `carry_task_done`, `carry_memory_propose`), and `carry_prime` returns a single deduplicated `fullText` body (omitting duplicate `staticPrefix`/`dynamicSuffix` text while preserving `staticPrefixSha256` and budget metadata).

### 1.4 Anti-Bloat Memory Governance & Offline Cold Search
Keep standing project rules bounded, evidence-backed, and human-approved.

- **What it does**:
  - **Tiered quotas (enforced in repository-layer checks)**:
    - `L1_HOT` (always in static prefix): capped at **12 slots / 800 estimated tokens total** (**≤200 tokens** per rule).
    - `L2_WARM` with `--path-glob` (loaded on path match): up to **64 slots** (**≤200 tokens** per rule, **≤600 tokens** per prime), ranked by glob specificity, category, and rule content, with deterministic fallback tie-breakers.
    - `L3_COLD` / `superseded`: zero standing token cost, preserved for audit and on-demand lookup.
  - **Evidence anchors, human approval & zero-sum replacement**: Activating L1 or path-scoped L2 rules requires human approval (`ac memory promote`) and validated evidence anchors (`task:`, `adr:`, `commit:`, `file:<path>:<line>`) plus concrete `trigger_cond`. Once L1 capacity is reached, promoting a new rule requires superseding an existing one. Agents may also record ordinary unscoped L2 notes directly.
  - **Distillation & previewable rule import (`ac distill` / `ac import`)**: Distills verified history or imports existing `CLAUDE.md`, `AGENTS.md`, and `.claude/rules/*.md` into the pending proposal queue (never auto-activating). Preview migration first with `ac import --dry-run` before writing any proposals.
  - **Event-based anti-rot & lifecycle (`ac memory lint` / `revise` / `confirm` / `retire` / `history`)**: Read-only `ac memory lint` detects missing/drifted file anchors and orphaned path globs without mutating SQLite; `revise` stages replacement proposals for atomic human promotion, `confirm` refreshes approval anchor baselines after human review, `retire` moves active rules to `archived` (closing quarantine resurrection bypasses), and `history` inspects sanitized audit transitions read-only.
  - **Offline SQLite search (`ac memory search <query>`)**: Offline SQLite search with no additional dependencies across active and superseded memory (supports CJK and literal `%`/`_`; excludes `quarantined` and `proposed` by default; never auto-injects into `ac prime`).

### 1.5 Deterministic Security Guardrails & Scope Isolation
Defense-in-depth at supported CLI, MCP, setup, backup, and local UI entrypoints—entirely local, with zero cloud calls.

- **What it does**:
  - **Scope isolation & MCP Standby**: Tasks and handoffs are isolated by `(clone, worktree, branch)`, while approved L1 and path-scoped L2 rules are shared within the project. MCP rejects `project_id`, `scope_id`, `cwd`, `actor`, `acceptance_command`, and policy override keys (`FORBIDDEN_MCP_ARG_KEYS`), checks for mid-session Git ref/worktree drift before each call, and enters explicit read-only **Standby mode (`SCOPE_UNINITIALIZED`)** when started outside an initialized Git scope.
  - **Pre-write secret scanning & MemoryTrap quarantine**: Scans supported controlled write fields (including `ac handoff save --lesson`) for high-confidence secret patterns (`SECRET_DETECTED`), rejects detected matches while logging zero-plaintext audit events (`handoff.write_blocked_secret`), and quarantines low-trust MemoryTrap prompt-injection proposals out of active `ac prime`.
  - **Explicit trust boundary**: Dynamic handoffs and tasks appear below `TRUST_BOUNDARY_NOTICE` so agents treat them as unverified working context rather than elevated system instructions.
  - **Controlled host CLI execution & config redirection fail-closed**: `ac setup` executes native host CLIs via `spawnSync(..., { shell: false })` with a 10-second timeout and binary identity binding, backs up modified global configs (`0700`/`0600`) outside Git, and fails closed when `XDG_CONFIG_HOME` or host redirection env vars point outside expected home directories.
  - **Local-only UI (`ac ui`)**: Binds strictly to `127.0.0.1` (default port `47890` with auto-fallback), read-only by default, with a built-in single-snapshot read-only **Governance Stats & Prime Budget** panel (`/api/projects/:id` and `/api/projects/:id/stats` executed inside a single read-only connection and `BEGIN DEFERRED ... ROLLBACK` transaction with zero writes and zero legacy DB migration). Opt-in approvals (`--enable-approvals`) act as a **cross-project aggregated approval console** (with global pending-approval navigation, SSH port-forwarding support `ssh -L 47890:127.0.0.1:47890 <host>`, and Windows ConPTY support; `ac approvals watch [--dialog]` is single-project), requiring an out-of-band startup token printed at startup (not served in the web UI), `Host`/`Origin` validation, and optimistic revision locks. Non-interactive agents wait read-only via `ac approvals wait <requestId> --timeout-sec 20 --json` (`exit 0..5`; timeout `3` keeps the ticket pending without re-executing writes).

### 1.6 Local Observability, Hygiene Checks & External Memory Coexistence
Inspect verification attempts, read-only history, governance events, and workspace hygiene 100% locally.

- **What it does**:
  - **Read-only sanitized history & multi-worktree visibility**: `ac handoff list --all`, `ac task log <id>`, `ac memory history <id>`, `ac scope list`, and `ac events [--jsonl] [--all-scopes]` inspect local history strictly read-only with bidirectional secret redaction and ANSI/Bidi/control-character sanitization.
  - **Governance, budget & continuity stats (`ac stats` & `ac ui`)**: Read-only single-snapshot SQLite summary (CLI `--all-scopes`, `--days <n>`, `--json`, plus the `ac ui` dashboard card) reporting open/completed tasks, active L1/L2 & quarantined rules, verification attempt pass rate, verification duration distribution (`avg`/`p50`/`p95`/`max` ms), human approval intervention counts (`approved`/`rejected`/`expired`/`pending`), `task.complete_rejected` breakdown by reason code, secret blocks, prompt-injection quarantines, and single-snapshot prime budget diagnostics (`primeBudget`: estimated usage, L1/L2 capacity, dropped-handoff / over-budget warnings).
  - **Out-of-repo multi-model benchmark suite (`evals/agent-bench/`)**: Reproducible A/B evaluation harness with 15 scenarios (`S1–S15`, incl. counterfactual L2/stale-handoff fixtures and `four-cell --strict` completeness gates with `PASS`/`FAIL`/`INCONCLUSIVE`), zero-dependency OpenAI/GLM/DeepSeek HTTP adapter, and archived 51-run cross-model reports (`docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md` and `docs/reviews/2026-12-15-p1c-stress-benchmark-report.md`).
  - **Repo & workspace doctor (`ac doctor` / `ac doctor --workspace`)**: Read-only hygiene checks (`DOC-01..07`, including multi-host rule source inventory/budget & duplicate-rule diagnostics, summary-doc thresholds, and selected external-memory config signals) plus multi-repo workspace guardrails (`WS-01..03`).
  - **Documented coexistence with external memory**: Provides the `Memory Boundary` rule (`AGENTS.md` / `.cursor/rules/agentcarry.mdc`) and `DOC-07` read-only config diagnostics so personal cross-project preferences can stay in Claude Auto-Memory / Cursor Memories / Mem0 / Hindsight while authoritative project rules, tasks, and verification live in the repo and AgentCarry.

### 1.7 Vendor-Neutral, Local-First Architecture
- **One npm package (`@agentcarry/cli`)** on **Node.js `>= 24.0.0`** using built-in `node:sqlite` (no native C++ build toolchain, no Docker, no vector database, no background daemon, no LLM API keys).
- **Platform verification**: `v1.5.0`–`v1.6.3` verified across Linux, macOS, and Windows in GitHub Actions CI (Node 24; 3-OS PASS) and Step 7 real-model `four-cell --strict` PASS (48 runs, 0/16 regressions).
- **Tiered host integration (`ac setup` + `ac adapter`)**: Read-only stdout snippet generators (`ac adapter`), `SKILL.md` for Agent Skills hosts, and audited opt-in `ac setup --apply --global` across 7 auto-write hosts (`grok-build` intentionally probe-only).

---

## 2. Guarantee Matrix: Code-Enforced vs. Prompt-Guided

> Code-enforced guarantees apply to supported AgentCarry entrypoints and their documented inputs. They do not establish an OS sandbox, cryptographic human authentication, or control over what an agent says or does outside those entrypoints.

| Capability / Risk | Enforcement Layer | Current Guarantee (`v1.6.3`) |
| :--- | :--- | :--- |
| Scope isolation across repos, worktrees & branches | **Code-enforced** | Tasks and handoffs are isolated by `(clone, worktree, branch)`; approved L1 and path-scoped L2 rules are shared within the project. MCP rejects `project_id`/`scope_id`/`cwd`, fails closed on mid-session drift, and enters explicit read-only Standby when uninitialized. |
| Blocking unverified, post-edit, or committed-tampered `ac task done` | **Code-enforced** | At verification and closure, AgentCarry rechecks worktree, baseline-to-`HEAD` committed diffs (`GIT_NO_REPLACE_OBJECTS=1`), and command digests; missing, dirty-protected (`PROTECTED_PATH_DIRTY`), committed-protected (`PROTECTED_PATH_COMMITTED`), or stale evidence blocks closure and logs rejection events (recording failures reported explicitly). |
| Preventing agents from altering verification policy or protected-path allowlists | **Code-enforced** | CLI `task update` & MCP reject policy fields (`acceptanceCommand`, `maxVerifyAttempts`, `allowedProtectedPaths`, `baselineGitHeadSha`); only interactive human TTY `APPROVE` can set or change them, and `.agentcarry/*` / `.github/workflows/*` are permanently non-allowlistable. *(Note: TTY confirmation is not cryptographic human identity.)* |
| Blocking detected secrets & quarantining MemoryTrap payloads | **Code-enforced** | Supported write fields (incl. `handoff save --lesson`) scan for high-confidence secret patterns (detected matches rejected with zero-plaintext audit logs) and quarantine suspicious memory proposals. |
| Static prefix stability & prime token budget cap | **Code-enforced** | With unchanged static inputs, the compiler preserves prefix bytes, prioritizes matched L2 rules ahead of ordinary Ready tasks, discloses pruned IDs, and flags dropped handoffs in structured output. |
| L1 slot/token cap & human-only rule promotion/revision | **Code-enforced** | Same-transaction repository checks enforce `12 slots / 800 tokens`, human-only `L4_HUMAN_VERIFIED` promotion/revision/retirement, and non-resurrectable archived/superseded quarantine guards; SQLite triggers backstop structural invariants. |
| Safe host setup & consistent local SQLite backups | **Code-enforced** | `ac setup` is read-only by default, gates 7-host `--global` writes behind TTY `[y/N]`, backups (`0700`/`0600`), 10s non-shell timeouts, and `XDG_CONFIG_HOME` fail-closed checks (`grok-build` probe-only); `ac backup` / `verify` enforces SHA-256 + integrity + out-of-Git + no-symlink checks. |
| Calling `ac prime --changed` at session start | **Host Hook / Prompt-guided** | Automatic via configured `SessionStart` hook on Claude Code; prompt-guided via `AGENTS.md` / `SKILL.md` / `.mdc` on other hosts. |
| Verifying stale handoff prose against disk before coding | **Prompt-guided** | Explicitly instructed via `TRUST_BOUNDARY_NOTICE`, but model compliance still depends on the LLM. |
| Not declaring "done" in plain chat without calling `ac task done` | **Prompt-guided** | Only `ac task done` and `carry_task_done` enforce task closure. Provenance checks inspect recorded evidence; chat output remains outside AgentCarry's control. |
| Not writing project rules into host/external memory | **Prompt-guided + `DOC-07` check** | Guided by the `Memory Boundary` rule and checked read-only for selected configuration signals by `ac doctor`; does not audit or intercept external memory writes. |

---

## 3. What AgentCarry Intentionally Does NOT Do (Known Limits)

- **Not an OS sandbox or cryptographic identity system**: Guards `ac` CLI, MCP, setup, backup, and local UI entrypoints; does not block arbitrary same-UID shell commands or cryptographically prove who typed `APPROVE` in a TTY. See [SECURITY.md](../SECURITY.md).
- **Not a general personal memory or vector RAG engine**: Intentionally omits vector embeddings, cloud sync (`v1.x` is single-machine local-first), and background LLM summarization calls.
- **Not a silent global host mutator**: `ac adapter` only prints snippets; `ac setup` is read-only by default; `ac setup --apply` never overwrites existing user files; global host MCP mutations require explicit `--apply --global`, interactive TTY `[y/N]` confirmation, and backups (limited to 7 audited hosts; `grok-build` is probe-only).
- **Same-machine backup boundary & safe restore**: Local backups under `~/.agentcarry/backups/` must be copied to off-device encrypted storage for hardware-loss resilience. Since `v1.6.0` (`M3`), `ac restore` provides a locked, SHA-256-verified restore wrapper (requiring interactive `--force` TTY confirmation and a pre-restore backup when replacing an existing target; manual procedure remains documented in [docs/offline-backup-restore.md](offline-backup-restore.md)).
- **Tiered host coverage honesty**: Live cross-host signoffs cover Claude Code, Codex CLI, Google Antigravity, Cursor CLI, OpenCode, OMP, Pi, Hermes Agent, and OpenClaw; Gemini CLI and GitHub Copilot CLI have isolated binary verification (cross-host handoff pending); Cursor Desktop IDE is untested; `grok-build` is probe-only (`manual_only`).

---

## 4. Roadmap (Under Consideration)

*Shipped in `v1.6.0`–`v1.6.3`:* `Schema v9` async approval ticket queue, cross-project TTY-gated `ac approvals watch --all --dialog`, `ac approvals wait`, & local Web UI approvals (`M1`), `Schema v10` deterministic interrupt recovery snapshot & Claude checkpoint hooks (`M2`), minimal safe `ac restore` with `.ac-restore.lock` and canonical table DDL/FK verification (`M3`), `ac init --local-only` & `ac setup --profile minimal|repo` (`M4`), 6/6 reverse mutation negative tests & expanded secret scanner (`M5`), CLI/MCP `handoff save` CAS guard (`HANDOFF-CAS-01`), Pi package extension (`PI-PACKAGE-01`), `ac prime` dynamic-tail `pending_approvals` + low-noise `ac doctor` info checks (`v1.6.1`), MCP standby/active 7-tool metadata parity (`v1.6.2`), and 150k+ scale snapshot hardening + Monorepo `M5+L1/L4+SP1` closure policy anchoring (`v1.6.3`).

*Still under consideration — not yet implemented on `main`:*

1. **Direct API Cache Sampling**: Real provider `cached_tokens` / `prompt_cache_hit_tokens` measurements across live coding sessions.
2. **Optional Lifecycle Hooks**: Evaluating additional opt-in host hooks (beyond Claude Code's `M2` `Stop` recovery checkpoint) only if baseline compliance data confirms clear net benefit under `DEC-07` (quality-first).
3. **Local-First Multi-Machine Sync**: Optional end-to-end encrypted synchronization across personal machines without compromising single-machine local-first defaults.
