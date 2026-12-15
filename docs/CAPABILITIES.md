# AgentCarry Complete Capabilities Guide (`v1.4.1`)

<p>
  <strong>English</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.zh-CN.md">简体中文</a> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.md">Back to README</a>
</p>

> This guide covers AgentCarry `v1.4.1`: supported workflows, code-enforced checks, integration requirements, and known limitations. Features under consideration are listed separately in the roadmap.

---

## 1. Seven Core Capability Pillars (Implemented in `v1.4.1`)

### 1.1 Cross-Tool, Cross-Session & Post-Compaction Continuity
Switch between live-verified hosts (**Claude Code**, **Codex CLI**, **Cursor CLI**, **Google Antigravity**, **OpenCode**, **OMP**) or standards-based integrations (**pi**, **Zcode**) without copy-pasting chat history. On **Claude Code**, configuring the `SessionStart` hook (`startup|resume|compact|clear|fork`) re-primes automatically across session start, resume, compaction, `/clear`, and `fork`.

- **What it does**:
  - `ac init`: Creates `.agentcarry/project.toml` and binds local task and handoff state to `(clone, worktree, branch)` (approved L1 and path-scoped L2 rules are shared within the project).
  - `ac setup` / `ac setup --apply`: `ac setup` previews the onboarding plan read-only (installed hosts, repository configs, shared `SKILL.md`); `ac setup --apply` creates missing repo-local files and can install the shared user-level `~/.agents/skills/agentcarry/SKILL.md` (pass `--no-skill` to skip Skill installation). It never overwrites existing user files or edits global host configs.
  - `ac handoff save` / `ac handoff show` (and MCP `carry_handoff_save` / `carry_handoff_show`): Stores one active, scoped handoff capped at **≤500 estimated tokens** (`done_summary`, `next_first_action`, `blockers`, `open_questions`), archiving prior handoffs automatically.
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
  - **Snapshot & command-digest binding (`ac verify <id>`)**: Evidence binds the worktree snapshot, baseline SHA, command/allowlist digests, and protected configuration digests, plus optional configured runtime probes and extra input paths.
  - **Anti-tamper verification options**:
    - `ac verify <id> --isolated-worktree` optionally runs verification in a temporary detached Git worktree (isolates the checkout directory, not the operating system);
    - `VERIFICATION_MUTATED_CONTENT` fails verification if repository files are modified while the test command is running;
    - Hidden Git index flags (`skip-worktree` / `assume-unchanged`) are detected so changes cannot be hidden from the snapshot, and `--seed` records deterministic replay seeds.
  - **Sanitized failure diagnostics & safe evidence projection (`ac verify`)**: Full stdout/stderr streams are projected before truncation—redacting full PEM private key blocks and high-confidence secrets, stripping terminal escapes/Bidi/invisible characters with a fail-closed second pass—while preserving balanced head+tail root causes (≤1024 UTF-8 bytes persisted; ≤60 lines / ≤4096 bytes on CLI failures without starving stdout). `ac verify --json` omits raw `stdout`/`stderr` by default (pass `--show-output` to opt in).
  - **Closure recheck & rejection audit**: At task closure (`ac task done` / `carry_task_done`), AgentCarry rechecks the worktree, baseline-to-`HEAD` committed protected-path diffs, and command digests. Missing, dirty-protected (`PROTECTED_PATH_DIRTY`), committed-protected (`PROTECTED_PATH_COMMITTED`), or stale (`VERIFICATION_EVIDENCE_STALE`) evidence blocks closure; verification-gate rejections are logged to `audit_events` (recording failures are reported explicitly).
  - **Git commit provenance (`ac provenance trailer` / `ac provenance log`)**: `ac provenance trailer` generates RFC 822 commit trailers (`AgentCarry-Task` / `AgentCarry-Verify`), and `ac provenance log` checks them against local verification evidence. This is an audit aid, not cryptographic proof of commit contents.

### 1.3 Token Budget Governance & Prompt-Cache-Friendly Compilation
Keep session startup briefs predictable, bounded, and friendly to provider prompt caches.

- **What it does**:
  - **Static prefix + dynamic tail (`ac prime` / MCP `carry_prime`)**: With unchanged static inputs (project identity, budget, redlines, static routes, and verified L1 rules), the compiler preserves exact prefix bytes (11/11 identical SHA-256 hashes in the local benchmark fixture) and places volatile handoffs, open tasks, and matched L2 rules in the dynamic tail after `<!-- agentcarry:prime:dynamic-boundary -->`.
  - **Deterministic budget pruning**: Prunes dynamic content against an estimated token budget in fixed priority order (`active_handoff` → `in_progress` → `ready` → `scoped_l2_rule` → `suspended`). The structured result always flags dropped handoffs (`activeHandoffDropped`), while inline notices depend on remaining space.
  - **Path-scoped L2 rule delivery (`ac prime --changed` / `--path` / MCP `carry_prime(paths)`)**: Injects only verified L2 rules whose `--path-glob` matches the target files (capped at **≤600 estimated tokens** per prime), keeping unrelated directory rules out of context.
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
  - **Offline SQLite search (`ac memory search <query>`)**: Offline SQLite search with no additional dependencies across active and superseded memory (supports CJK and literal `%`/`_`; excludes `quarantined` and `proposed` by default; never auto-injects into `ac prime`).

### 1.5 Deterministic Security Guardrails & Scope Isolation
Defense-in-depth at supported CLI, MCP, and local UI entrypoints—entirely local, with zero cloud calls.

- **What it does**:
  - **Scope isolation**: Tasks and handoffs are isolated by `(clone, worktree, branch)`, while approved L1 and path-scoped L2 rules are shared within the project. MCP rejects `project_id`, `scope_id`, `cwd`, `actor`, `acceptance_command`, and policy override keys (`FORBIDDEN_MCP_ARG_KEYS`), and checks for mid-session Git ref/worktree drift before each call.
  - **Pre-write secret scanning & MemoryTrap quarantine**: Scans supported controlled write fields for high-confidence secret patterns (`SECRET_DETECTED`), rejects detected matches without recording their plaintext in rejection events, and quarantines low-trust MemoryTrap prompt-injection proposals out of active `ac prime`.
  - **Explicit trust boundary**: Dynamic handoffs and tasks appear below `TRUST_BOUNDARY_NOTICE` so agents treat them as unverified working context rather than elevated system instructions.
  - **Local-only UI (`ac ui`)**: Binds strictly to `127.0.0.1` (default port `47890` with auto-fallback), read-only by default, with a built-in single-snapshot read-only **Governance Stats & Prime Budget** panel (`/api/projects/:id` and `/api/projects/:id/stats` executed inside a single read-only connection and `BEGIN DEFERRED ... ROLLBACK` transaction with zero writes and zero legacy DB migration). Opt-in approvals (`--enable-approvals`) require a startup token printed at startup (not served in the web UI), `Host`/`Origin` validation, and optimistic revision locks.

### 1.6 Local Observability, Hygiene Checks & External Memory Coexistence
Inspect verification attempts, governance events, and workspace hygiene 100% locally.

- **What it does**:
  - **Governance, budget & continuity stats (`ac stats` & `ac ui`)**: Read-only single-snapshot SQLite summary (CLI `--all-scopes`, `--days <n>`, `--json`, plus the `ac ui` dashboard card) reporting open/completed tasks, active L1/L2 & quarantined rules, verification attempt pass rate, `task.complete_rejected` breakdown by reason code, secret blocks, prompt-injection quarantines, and single-snapshot prime budget diagnostics (`primeBudget`: estimated usage, L1/L2 capacity, dropped-handoff / over-budget warnings).
  - **Out-of-repo multi-model benchmark suite (`evals/agent-bench/`)**: Reproducible A/B evaluation harness with 11 scenarios across 4 arms (`control`, `treatment0`, `ac-cli`, `ac-mcp`), zero-dependency OpenAI/GLM/DeepSeek HTTP adapter, and archived 51-run cross-model reports (`docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md` and `docs/reviews/2026-12-15-p1c-stress-benchmark-report.md`).
  - **Repo & workspace doctor (`ac doctor` / `ac doctor --workspace`)**: Read-only hygiene checks (`DOC-01..07`, including summary-doc thresholds and selected external-memory config signals) plus multi-repo workspace guardrails (`WS-01..03`).
  - **Documented coexistence with external memory**: Provides the `Memory Boundary` rule (`AGENTS.md` / `.cursor/rules/agentcarry.mdc`) and `DOC-07` read-only config diagnostics so personal cross-project preferences can stay in Claude Auto-Memory / Cursor Memories / Mem0 / Hindsight while authoritative project rules, tasks, and verification live in the repo and AgentCarry.

### 1.7 Vendor-Neutral, Local-First Architecture
- **One npm package (`@agentcarry/cli`)** on **Node.js `>= 24.0.0`** using built-in `node:sqlite` (no native C++ build toolchain, no Docker, no vector database, no background daemon, no LLM API keys).
- **Verified across Linux, macOS, and Windows** in GitHub Actions CI.
- **Read-only host snippet generators (`ac adapter`)** for Claude Code (`SessionStart` hook + MCP), Codex CLI, Cursor (`.cursor/mcp.json` + `.mdc`), Google Antigravity, Gemini CLI, plus the cross-agent `SKILL.md` for OpenCode, OMP, pi, and Zcode.

---

## 2. Guarantee Matrix: Code-Enforced vs. Prompt-Guided

> Code-enforced guarantees apply to supported AgentCarry entrypoints and their documented inputs. They do not establish an OS sandbox or control what an agent says or does outside those entrypoints.

| Capability / Risk | Enforcement Layer | Current Guarantee (`v1.4.1`) |
| :--- | :--- | :--- |
| Scope isolation across repos, worktrees & branches | **Code-enforced** | Tasks and handoffs are isolated by `(clone, worktree, branch)`; approved L1 and path-scoped L2 rules are shared within the project. MCP rejects `project_id`/`scope_id`/`cwd` and fails closed on mid-session drift. |
| Blocking unverified, post-edit, or committed-tampered `ac task done` | **Code-enforced** | At verification and closure, AgentCarry rechecks worktree, baseline-to-`HEAD` committed diffs (`GIT_NO_REPLACE_OBJECTS=1`), and command digests; missing, dirty-protected (`PROTECTED_PATH_DIRTY`), committed-protected (`PROTECTED_PATH_COMMITTED`), or stale evidence blocks closure and logs rejection events (recording failures reported explicitly). |
| Preventing agents from altering verification policy or protected-path allowlists | **Code-enforced** | CLI `task update` & MCP reject policy fields (`acceptanceCommand`, `maxVerifyAttempts`, `allowedProtectedPaths`, `baselineGitHeadSha`); only interactive human TTY `APPROVE` can set or change them, and `.agentcarry/*` / `.github/workflows/*` are permanently non-allowlistable. |
| Blocking detected secrets & quarantining MemoryTrap payloads | **Code-enforced** | Supported write fields scan for high-confidence secret patterns (detected matches rejected without recording plaintext in rejection events) and quarantine suspicious memory proposals. |
| Static prefix stability & prime token budget cap | **Code-enforced** | With unchanged static inputs, the compiler preserves prefix bytes and prunes dynamic content against an estimated token budget; dropped handoffs are flagged in structured output (inline notice depends on space). |
| L1 slot/token cap & human-only rule promotion | **Code-enforced** | Same-transaction repository checks enforce `12 slots / 800 tokens` and human-only `L4_HUMAN_VERIFIED` promotion; SQLite triggers backstop structural invariants (scoped rows must be L2, L4 seal protection, append-only audit). |
| Calling `ac prime --changed` at session start | **Host Hook / Prompt-guided** | Automatic via configured `SessionStart` hook on Claude Code; prompt-guided via `AGENTS.md` / `SKILL.md` / `.mdc` on other hosts. |
| Verifying stale handoff prose against disk before coding | **Prompt-guided** | Explicitly instructed via `TRUST_BOUNDARY_NOTICE`, but model compliance still depends on the LLM. |
| Not declaring "done" in plain chat without calling `ac task done` | **Prompt-guided** | Only `ac task done` and `carry_task_done` enforce task closure. Provenance checks inspect recorded evidence; chat output remains outside AgentCarry's control. |
| Not writing project rules into host/external memory | **Prompt-guided + `DOC-07` check** | Guided by the `Memory Boundary` rule and checked read-only for selected configuration signals by `ac doctor`; does not audit or intercept external memory writes. |

---

## 3. What AgentCarry Intentionally Does NOT Do (Known Limits)

- **Not an OS sandbox**: Guards `ac` CLI, MCP, and local UI entrypoints; does not block arbitrary same-UID shell commands.
- **Not a general personal memory or vector RAG engine**: Intentionally omits vector embeddings, cloud sync (v1.x is single-machine local-first), and background LLM summarization calls.
- **Not a silent host config mutator**: `ac adapter` only prints snippets; `ac setup --apply` never overwrites existing user files or edits `~/.claude` / `~/.codex` global configs (shared user-level `SKILL.md` installation is skippable with `--no-skill`).
- **Live host coverage honesty**: Live-tested on Claude Code, Codex CLI, Google Antigravity, Cursor CLI, OpenCode, and OMP; `pi` and `Zcode` have standards-based integration; Cursor Desktop IDE and standalone Gemini CLI binary are not yet live-verified.

---

## 4. Roadmap (Under Consideration — Not Shipped in `v1.4.1`)

*Under consideration — not shipped in `v1.4.1`. Scope and timing may change based on evaluation results; share feedback in [Discussions #1](https://github.com/cheah505-cyber/AgentCarry/discussions/1):*

1. **Direct API `usage` & Provider Prompt-Cache Sampling**: Optional live API evaluation runs via `evals/agent-bench/cli.mjs run-api` to measure real provider `cached_tokens` / `prompt_cache_hit_tokens` and full tool-trace compliance.
2. **Optional Lifecycle Hooks**: Evaluating opt-in host hooks (`Stop` / targeted `PreToolUse`) only if baseline compliance data confirms clear net benefit under `DEC-07` (quality-first).
3. **Local-First Multi-Machine Sync**: Optional end-to-end encrypted synchronization across personal machines without compromising single-machine local-first defaults.
