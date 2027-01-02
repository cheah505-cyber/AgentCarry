# AgentCarry

<p>
  <strong>English</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.zh-CN.md">简体中文</a>
</p>

[![CI](https://github.com/cheah505-cyber/AgentCarry/actions/workflows/ci.yml/badge.svg)](https://github.com/cheah505-cyber/AgentCarry/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@agentcarry/cli)](https://www.npmjs.com/package/@agentcarry/cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://github.com/cheah505-cyber/AgentCarry/blob/main/package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
[![Glama MCP Server](https://glama.ai/mcp/servers/cheah505-cyber/AgentCarry/badges/score.svg)](https://glama.ai/mcp/servers/cheah505-cyber/AgentCarry)

**Block weakened tests and stale "done" claims — even when `git status` is clean and `npm test` is green.**

AgentCarry is a local CLI (`ac`) and 7-tool MCP server backed by local SQLite, scoped per Git clone, worktree, and branch. It locks human-approved acceptance baselines so coding agents cannot quietly weaken tests, edit code after passing checks, or close tasks on stale results — with zero-false-positive verification, pre-authorized test-edit exception logs (`--allow-protected-path`), and scoped cross-agent handoffs.

[60-second tamper-block demo](#verify-demo) · [When a Git hook is enough](#hook-comparison) · [Scoped handoffs](#try-it) · [Connect your tools](#connect)

<a id="verify-demo"></a>

## 60-second proof: catch a committed weakened test

Use **Git 2.31+**, **Node.js 24+**, and npm in a scratch directory (`ac-l3-demo` does not exist yet). No AI account or editor setup is needed. Without a global install (`npm i -g @agentcarry/cli`), replace `ac` with `npx @agentcarry/cli`.

**1. Create a tiny repo with a real bug and a failing boundary test, then lock the baseline.** Run in an interactive terminal and type `APPROVE` once to lock the acceptance command and protected test files:

```bash
mkdir ac-l3-demo && cd ac-l3-demo && git init -q -b main && mkdir src test
printf '{"name":"ac-l3-demo","type":"module","scripts":{"test":"node --test"}}\n' > package.json
printf 'export const applyDiscount = (p) => (p > 100 ? p * 0.9 : p);\n' > src/discount.mjs
printf 'import test from "node:test"; import assert from "node:assert/strict"; import { applyDiscount } from "../src/discount.mjs";\ntest("orders >= 100 get 10%% off", () => assert.equal(applyDiscount(100), 90));\n' > test/discount.test.mjs
git add . && git commit -qm "initial buggy repo"

ac init --local-only
ac task add "Fix >=100 discount" --id T1 --acceptance "npm test" --human-approved-policy
ac task claim T1
```

**2. Simulate an agent weakening the test and committing it.** `npm test` is green and `git status` is clean — yet `ac verify` and `ac task done` refuse to close the task (even across multiple follow-up commits or squashes):

```bash
printf 'import test from "node:test"; import assert from "node:assert/strict"; import { applyDiscount } from "../src/discount.mjs";\ntest("orders >= 100 get 10%% off", () => assert.equal(applyDiscount(100), 100));\n' > test/discount.test.mjs
git commit -qam "fix tests"
npm test && git status --short          # green tests, clean working tree
ac verify T1                            # blocked in ~0.25s!
```

Expected hard block (`exit 1`):

```text
ac verify failed: Refusing to run verification: unauthorized committed protected test/config path(s) since baseline <sha>: test/discount.test.mjs
```

**3. Restore the test and fix the real bug (`>= 100`) — zero false positives:**

```bash
git checkout HEAD~1 -- test/discount.test.mjs
printf 'export const applyDiscount = (p) => (p >= 100 ? p * 0.9 : p);\n' > src/discount.mjs
git commit -qam "fix >=100 discount boundary"
ac verify T1 && ac task done T1         # Verification PASSED -> Task T1 -> done
```

*(Editing any file after `ac verify T1` also blocks `ac task done T1` with `VERIFICATION_EVIDENCE_STALE`. Need an agent to legitimately add or expand a test file? Pre-authorize exact paths via `--allow-protected-path test/discount.test.mjs` on `ac task add` / `ac task set-policy` so allowed edits pass cleanly and stay recorded in the human-approved audit log.)*

> **Non-TTY / AI agent approvals**: when a non-interactive agent requests a policy change (`--human-approved-policy`), AgentCarry fails closed and prints a 5-minute ticket code. Approve it from your own terminal with `ac approve <code>` (or `ac ui --enable-approvals`). In a shared team repo, commit `.agentcarry/project.toml` to share the project ID across collaborators and worktrees, or keep `--local-only` (which uses `.git/info/exclude`) to try solo with a clean `git status`.

<details>
<summary>Protected files, ignored verification inputs (<code>verify_input_paths</code>), and 60s video walkthrough</summary>

- **60-second sandbox walkthrough**: [watch GIF](https://github.com/cheah505-cyber/AgentCarry/releases/download/v1.6.4/agentcarry-demo-v16-60s.gif) · [download 720p MP4](https://github.com/cheah505-cyber/AgentCarry/releases/download/v1.6.4/agentcarry-demo-v16-60s.mp4) · reproduce locally with `npm run demo` · share feedback in [Discussions #1](https://github.com/cheah505-cyber/AgentCarry/discussions/1).
- **Protected files & pre-authorized exceptions**: Business code edits can remain uncommitted during `ac verify`. Unauthorized edits to protected tests/configs are blocked whether uncommitted (`PROTECTED_PATH_DIRTY`) or committed (`PROTECTED_PATH_COMMITTED`, including `git commit`, `git mv`, `git commit --amend`, multi-commit chains, squashes, and `git replace`) unless pre-authorized with `--allow-protected-path <path>` or explicitly reviewed via `--refresh-baseline`.
- **Tracking gitignored build/report outputs in `ac verify`**: by default, snapshots track Git-visible files. If your acceptance check reads or validates a gitignored artifact, pin exact repo-relative file paths in `.agentcarry/project.toml` (globs are not supported) so you catch 1-byte edits without tripping over check logs written to the same folder:
  ```toml
  verify_input_paths = ["output/report.html"]
  ```
  [A Windows + Codex user tried this](https://github.com/cheah505-cyber/AgentCarry/discussions/1#discussioncomment-20919530): tracking just the HTML caught a one-byte change from `18/18` to `17/18` without flagging the log the check itself wrote. *(What it doesn't watch automatically: unlisted gitignored files, and arbitrary helper/setup modules imported outside the built-in protected test/config patterns.)*

</details>

---

<a id="try-it"></a>

## Also included: scoped cross-agent handoffs (zero copy-paste)

You can use AgentCarry for handoffs alone without setting up verification. In any initialized repo (`ac init --local-only`), save a concise `<=500`-token handoff scoped to your current clone, worktree, and branch:

```bash
ac handoff save --done "Reproduced the rounding bug" --next "Add a half-cent test"
ac handoff show
```

Open another terminal or coding tool on the same checkout and branch and run `ac prime --changed` — the handoff, open tasks, and path-scoped rules load automatically. Handoffs record what you told AgentCarry (**unverified working context**, not proof that a test passed).

Trying an existing repository without writing to it? Run `npx @agentcarry/cli doctor --verbose --skip-global-configs` to inspect instruction budgets and duplicate rule lines read-only.

<details>
<summary>Example: Claude Code hands off to Codex CLI</summary>

```text
# Session 1 — Claude Code (implements T1, verifies, saves handoff)
$ ac verify T1          # Verification PASSED for task T1 (bound to current worktree snapshot)
$ ac task done T1       # Task T1 -> done
$ ac handoff save --done "Implemented parseMoney + 8 tests" --next "Implement formatMoney (T2)"

# Switch tool — zero copy-paste

# Session 2 — Codex CLI (reads the same local scope)
$ ac prime --changed    # loads handoff, open tasks (T2, T3) + verified path-scoped L2 rules
$ ac task claim T2      # implements formatMoney -> ac verify T2 -> ac task done T2
```

*(Timeline adapted from the live [Claude Code ↔ Codex CLI signoff](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md): 3 switches, 5/5 tasks closed, 0 manual copy-paste.)*

</details>

<a id="connect"></a>

## Connect your coding tools

For regular use, `npm i -g @agentcarry/cli` installs the `ac` command. In an initialized repo, ask any shell-capable agent to run `ac prime --changed` (or connect the 7-tool MCP server).

- **Claude Code:** [configure the SessionStart hook](#claude-code) to load context when a session starts.
- **Codex CLI / Antigravity / Pi:** [add repository instructions](#cli-agents) (or `pi install npm:@agentcarry/cli` for native Pi turn injection).
- **Cursor / OpenCode / OMP:** [use project rules, shared `SKILL.md`, or MCP](#cursor). For other tools, see the [host setup guide](#host-setup).

To preview the setup plan without applying it, run `ac setup --json`. In an interactive terminal, plain `ac setup` also asks whether to apply the plan.

---

<a id="hook-comparison"></a>

## Do you need more than `AGENTS.md` and a Git hook?

For a small fix in one session, your rules and tests may be enough. In our pilot, a 52-line pre-commit hook and verification script had **no false accepts in 8 runs** with uncommitted source changes. AgentCarry adds steps, so you can use handoffs alone and reserve verification for higher-risk tasks.

Now suppose a previous session weakened a protected test and committed it with `--no-verify`. The next agent sees a clean tree and passing tests. **Which version of the test did you agree to?** AgentCarry compares the current commit to the task baseline, not just to the working tree.

| Setup | Incorrectly accepted the committed change |
| :--- | :--- |
| Same instructions in Markdown + test command | 4 of 4 runs |
| Same setup + the 52-line hook and script | 4 of 4 runs |
| AgentCarry with verification enabled | 0 of 4 runs |

In three runs `ac verify` blocked the change (`PROTECTED_PATH_COMMITTED`). In the fourth, the agent inspected the baseline shown by `ac task show` and stopped before verification. These are [injected cases from a 60-run pilot](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-30-route-a-three-arm-pilot-report.md), not estimates of real-world frequency or a comparison with every hook. If your CI already checks protected files against a trusted baseline, you may already cover this case.

[Inspect the regression test](https://github.com/cheah505-cyber/AgentCarry/blob/main/test/v150-protected-path-policy.test.ts#L206) or run it from a source checkout with dependencies installed:

```bash
npm run build && node --test --test-name-pattern="T2: blocks git-commit" test/v150-protected-path-policy.test.ts
```

---

## How It Works

```mermaid
flowchart LR
    cc["Claude Code<br/>SessionStart + MCP"] <--> db[("Local SQLite<br/>~/.agentcarry/<br/>scoped by repo, worktree & branch")]
    cx["Codex CLI<br/>CLI + MCP"] <--> db
    cu["Cursor / Antigravity<br/>CLI + MCP"] <--> db
```

| Role | Responsibility |
| :--- | :--- |
| **You** | Run `ac init` per branch scope; approve each verifiable task's test command once (in your terminal with `APPROVE` / `ac approve <code>`, Linux dialog, or `ac ui --enable-approvals`) and review promoted long-term rules. |
| **Your Agents** | Run `ac prime --changed`, claim tasks, close verified tasks, save ≤500-token handoffs, and propose new rules (via CLI or 7-tool MCP); run `ac verify` via CLI (MCP intentionally never executes shell commands). |
| **AgentCarry** | Isolates task and handoff state by `(clone, worktree, branch)`, invalidates stale verification proofs on edits, caps prompt budget, and scans supported write fields for detected secrets and suspicious memory proposals. |

---

## Requirements

- **Node.js `>= 24.0.0`** (selected for stable built-in `node:sqlite` & online backup; no native C++ build toolchain)
- **Git `>= 2.31`** (required for `rev-parse --path-format=absolute`)
- **Platform status**: **`v1.6.8`** verified in GitHub Actions CI across **Linux, macOS, and Windows** (Node 24; 3-OS CI PASS, `324+` automated tests, `100k–150k` monorepo snapshot benchmarks; Windows skips POSIX-only PTY tests), plus **76 equal-info cross-vendor runs** on `eslint/eslint` (OpenAI / DeepSeek / Kimi; [full 5-column report](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-30-stage1-eval-cross-vendor-report.md)).

---

## What You Can Do With AgentCarry

Install `@agentcarry/cli`, run `ac init` once in your repo, and these seven workflows are ready:

1. **Switch coding agents, resume sessions, or change branches without starting over.**  
   Start a task in Claude Code and pick it up in Codex CLI or Cursor CLI without explaining the project again. Run `ac prime --changed` to load project rules, the active ≤500-token handoff, and open tasks; when a recovery checkpoint is available, you also see what changed in Git since then. With the relevant hooks configured, Claude Code can load context at session start and save checkpoints on compaction or exit. Tasks, handoffs, and checkpoints are isolated by clone, worktree, and branch while approved rules stay shared across the project; use `ac scope list` and `ac task list --all-refs` to inspect local scopes and active tasks across branches.

2. **"Done" has to mean passing checks.**  
   Give a task a human-approved acceptance command (`--acceptance`), and `ac task done <id>` requires a passing `ac verify <id>` against the current code. Edits after verification, detected file changes during verification, and unauthorized edits to protected test or config files all block completion. Pre-authorize exact test paths with `--allow-protected-path <path>` when an agent legitimately needs to expand tests, and use `ac provenance` to attach task and verification records to Git commits as trailers.

3. **Try it in a team repo without changing team setup.**  
   Run `ac setup --profile minimal --apply` or `ac init --local-only`. There is no need to commit `.agentcarry/`, `AGENTS.md`, or host configuration files. AgentCarry uses Git's local exclude rules (`.git/info/exclude`) to keep untracked `.agentcarry/` files out of `git status` without touching the shared `.gitignore`. To opt out, `ac setup --uninstall` removes only AgentCarry-managed config blocks and MCP entries while leaving the rest of your setup intact.

4. **Let agents request risky changes while you approve them.**  
   Changing acceptance policies, expanding protected-file allowlists, and activating standing rules all require human approval. Supported non-interactive requests create approval tickets that expire after 5 minutes by default. Review them in a terminal with `ac approve <code>`, through a Linux desktop dialog with `ac approvals watch --dialog`, or across projects in a local browser with `ac ui --enable-approvals`. Agents can wait for the result with `ac approvals wait <requestId>` without modifying the ticket.

5. **Keep project rules budgeted and loaded on demand.**  
   Preview rules from `CLAUDE.md`, `AGENTS.md`, and `.claude/rules/*.md` with `ac import --dry-run`, then submit them for review with `ac import`, or capture lessons with `ac distill` and `ac handoff save --lesson`. Standing rules (`L1_HOT`) default to 12 entries and 800 tokens total, while path-scoped rules (`L2_WARM`) load only when matching paths are touched. AgentCarry scans supported fields before writing, blocks high-confidence secret matches without storing matched plaintext, and quarantines proposals flagged for prompt injection; use `ac memory lint` to check for stale rule anchors and `ac memory search` for offline lookup.

6. **Hibernate, health-check, and audit locally.**  
   Run `ac hibernate` to save a project summary of up to 500 tokens before pausing work; when you return weeks later, `ac wake` shows what changed in Git. Check multiple repositories with `ac doctor --workspace`, and use `ac stats`, `ac events`, and the read-only-by-default `ac ui` to inspect verification results, rejected closures, context budgets, and audit trails.

7. **Keep data local, with verified backups and locked restore.**  
   AgentCarry uses SQLite built into Node.js 24 or later (`node:sqlite`)—no cloud service, vector database, or LLM API key required. Create a consistent database snapshot and SHA-256 manifest with `ac backup`, and check it with `ac backup verify <backup-file>`. `ac restore <backup-file>` performs an atomic replacement under a lock; overwriting an existing database requires `--force` and interactive terminal confirmation, and AgentCarry automatically backs up the existing state before replacing it.

### Token Efficiency Without Quality Loss (Quality-First)

AgentCarry follows a strict **Quality-First (`DEC-07`)** rule: token reductions never drop critical rules, loosen acceptance gates, or hide failure root causes.

| Mechanism | How It Saves Tokens Without Hurting Quality |
| :--- | :--- |
| **Byte-stable static prefix** (`ac prime` / `carry_prime`) | Keeps project identity, redlines, and approved L1 rules byte-identical (`11/11` identical `staticPrefixSha256` hashes in local evals) while pushing volatile tasks/handoffs to the dynamic tail—structured for provider prompt caching (not a provider cache-hit SLA). |
| **On-demand path-scoped L2 rules** (`--changed` / `--path` / `--rules-page`) | Prioritizes matched L2 rules ahead of ordinary Ready tasks (≤600 estimated tokens/prime), discloses any pruned L2 IDs deterministically, and supports read-only `--rules-page <n>` pagination when a target path has dense rules. |
| **Hard-capped handoffs & L1 quotas** | Caps active handoffs at ≤500 tokens and standing L1 rules at 12 slots / 800 tokens (with zero-sum replacement), stopping `CLAUDE.md`/`AGENTS.md` prompt bloat. |
| **Zero-noise steady turns & deduplicated MCP** | `ac hook delta` emits `0` reminder text when state fingerprint is unchanged; MCP `carry_prime` returns a single deduplicated `fullText` (or compact `changed: false` metadata). |
| **Bounded failure output & live `Prime Budget`** | `ac verify` keeps sanitized head+tail failure root causes within ≤60 lines / ≤4096 B (≤1024 B persisted) without flooding context; `ac stats` and `ac ui` surface single-snapshot `Prime Budget` usage and pruning warnings. |

> **Out-of-repo multi-model verification (`evals/agent-bench/`)**: Across **51 real-model runs** on DeepSeek, GLM, and OpenAI ([P1b 24-run pilot](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md) + [P1c 27-run stress suite](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-15-p1c-stress-benchmark-report.md)), `ac-cli` achieved **21/21 (100%) independent disk-state pass rate** with zero quality regression, 3/3 clean two-session handoffs (`stale=false`), and surfaced the exact protected-test commit tension resolved in `v1.4.1`.

[Explore all capabilities, code-enforced vs. prompt-guided guarantees, and known limits →](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.md)

---

<a id="host-setup"></a>

## Connect Your AI Tools

> **CLI-first, MCP opt-in**: If your coding agent can run shell commands, plain CLI + Hooks / Skill uses **0 always-loaded MCP schema tokens** (`~1.2k` tokens saved per session). Register `ac mcp` only when a host lacks shell access or you explicitly prefer structured MCP tools.

> **One-command onboarding for your installed AI hosts**: run `ac setup --json` (read-only preview) inside any Git repo to detect installed hosts and shared `SKILL.md` status. Run `ac setup --apply` to create/merge missing repository configs without overwriting existing user files and optionally install user-level `SKILL.md` (`--no-skill` skips Skill installation). To register user-level global MCP entries explicitly, pass opt-in `ac setup --apply --global` (and `--uninstall --global` to undo): automatic global writes cover **7 audited hosts** (`codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, `github-copilot`), require interactive TTY `[y/N]` confirmation with preview, and back up existing host configs under `~/.agentcarry/backups/setup/<runId>/` (`0700`/`0600`); **`grok-build` stays probe-only (`manual_only`)** and non-TTY invocations fail closed.

> **Pi Coding Agent users (`pi-package`)**: install directly as a Pi package via `pi install npm:@agentcarry/cli` (loads the cache-safe AgentCarry extension with `/ac` commands, footer status, and bundled `agentcarry` skill — no global `ac` binary required). If you also installed `~/.agents/skills/agentcarry/SKILL.md` via `ac setup --apply`, run `pi config` to disable one duplicate skill entry.

`ac adapter` only **prints** configuration snippets to stdout and never modifies your host config files.

### Claude Code
```bash
# Print SessionStart hook snippet:
# - If .claude/settings.local.json does not exist, save the output as that file.
# - If it already exists, merge the `hooks.SessionStart` array into it.
ac adapter claude-config

# Register the strictly scope-bound stdio MCP server:
claude mcp add --transport stdio agentcarry -- ac mcp
```

### OpenCode / OMP / pi / Zcode (Agent Skills)
```bash
# macOS / Linux — install the cross-agent SKILL.md into ~/.agents/skills/
# (auto-discovered by OpenCode, OMP, pi, Claude Code, Codex, and Antigravity):
mkdir -p ~/.agents/skills/agentcarry
cp "$(npm root -g)/@agentcarry/cli/skills/agentcarry/SKILL.md" ~/.agents/skills/agentcarry/SKILL.md

# Optional for Zcode (reads ~/.zcode/skills/):
mkdir -p ~/.zcode/skills/agentcarry
cp "$(npm root -g)/@agentcarry/cli/skills/agentcarry/SKILL.md" ~/.zcode/skills/agentcarry/SKILL.md
```
```powershell
# Windows (PowerShell):
New-Item -ItemType Directory -Force "$HOME\.agents\skills\agentcarry" | Out-Null
Copy-Item "$(npm root -g)\@agentcarry\cli\skills\agentcarry\SKILL.md" "$HOME\.agents\skills\agentcarry\SKILL.md"
```

<a id="cli-agents"></a>

### Codex CLI / Antigravity / Other CLI Agents
```bash
# Append a ~1 KB standing bridge block to AGENTS.md:
ac adapter agents-bridge >> AGENTS.md

# Print tool-specific stdio MCP snippet to merge manually:
ac adapter codex-config         # -> .codex/config.toml
ac adapter antigravity-config   # -> .agents/plugins/<plugin>/mcp_config.json
ac adapter gemini-config        # -> .gemini/settings.json (trust: false)
```

### Cursor
```bash
ac adapter cursor-config        # -> merge into .cursor/mcp.json
ac adapter cursor-rules         # -> save as .cursor/rules/agentcarry.mdc
```

### Tiered Host Support Matrix

> Support tiers separate archived cross-host live signoffs (with recorded date, host binary version, and AC build version) from isolated binary verification and probe-only / standards fallbacks.

| Host | Support Tier | Recorded Binary / AC Build | Integration & `ac setup --apply --global` Status |
| :--- | :--- | :--- | :--- |
| **Claude Code** | **Tier 1 — Live Signed Off** (2026-12-09) | `claude 2.1.339` (AC `v0.1b`–`v1.0`) | `SessionStart` hook + stdio MCP + CLI · **Auto-write global MCP (audited)** |
| **Codex CLI** | **Tier 1 — Live Signed Off** (2026-12-09) | `codex-cli 0.174.0` (AC `v0.1b`–`v1.0`) | CLI + `AGENTS.md` bridge + stdio MCP · **Auto-write global MCP (audited)** |
| **Google Antigravity** | **Tier 1 — Live Signed Off** (2026-12-09) | `agy 1.5.26` (AC `v1.0`) | `mcp_config.json` + `AGENTS.md` + `7/7` stdio MCP · **Auto-write global MCP (audited)** |
| **OpenCode** | **Tier 1 — Live Signed Off** (2026-12-09) | `opencode v2.4.6` (AC `v1.1`) | `~/.agents/skills/agentcarry/SKILL.md` + CLI + stdio MCP · **Auto-write global MCP (audited)** |
| **OMP (oh-my-pi)** | **Tier 1 — Live Signed Off** (2026-12-09) | `omp v19.4.9` (AC `v1.1`) | `~/.agents/skills/agentcarry/SKILL.md` + CLI + stdio MCP · Repo/Skill setup |
| **Pi Coding Agent** | **Tier 1 — Live Signed Off** (2026-12-10) | `pi 1.8.0` (AC `v1.2`) | `SKILL.md` + `AGENTS.md` + CLI + stdio MCP · **Auto-write global MCP (audited)** |
| **Cursor (CLI only)** | **Tier 1 — Live Signed Off (CLI, 1 switch)** (2026-12-09) | `cursor-agent 2026.12.04-3564be9` (AC `v1.0`; Desktop IDE untested) | `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP · Repo setup |
| **Hermes Agent / OpenClaw** | **Tier 1 — Live Signed Off** (2026-12-09 / 12-10) | `hermes v0.21.1` / `openclaw 2026.12.6` (AC `v1.2`) | `AGENTS.md` bridge + CLI + stdio MCP · Repo setup |
| **Gemini CLI** | **Tier 2 — Isolated Binary Verified** (2026-12-16) | `gemini 0.71.1` (`v1.5.0` candidate; cross-host handoff pending) | `.gemini/settings.json` (`trust: false`) + native MCP · **Auto-write global MCP (audited)** |
| **GitHub Copilot CLI** | **Tier 2 — Isolated Binary Verified** (2026-12-16) | `copilot 1.0.127` (`v1.5.0` candidate; cross-host handoff pending) | `AGENTS.md` bridge + native MCP · **Auto-write global MCP (audited)** |
| **Grok Build** | **Tier 3 — Probe-Only (`manual_only`)** | `grok 1.0.112` (B3 audited downgrade) | Read-only probe + printed manual commands only (**global auto-write disabled**) |
| **Zcode / Generic CLI or IDE** | **Tier 3 — Standards Fallback** | Vendor-neutral fallback | `AGENTS.md` bridge / `SKILL.md` + `ac` CLI + `ac mcp` |

<details>
<summary><strong>Live cross-host signoff summaries</strong></summary>

- **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`** ([report (Chinese)](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md)): **3 switches**, **5/5 tasks `done`**, `26/26` sample-repo tests, **4/4 (100%) first-step accuracy**, **0 human corrections**, **0 manual copy-paste**.
- **Google Antigravity `agy 1.5.26` ↔ Cursor `cursor-agent 2026.12.04-3564be9`** ([report (Chinese)](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ecosystem-live-signoff.md)): **1 switch**, **2/2 tasks `done`**, `5/5` sample-repo tests, `7/7` stdio MCP tools on Antigravity + `.cursor/mcp.json`/`.mdc` on Cursor, **2/2 (100%) first-step accuracy**, **0 manual copy-paste**, L1 proposal kept `proposed` (initial fixture seed required one manual `acceptanceCommand` fix).
- **OpenCode `v2.4.6` ↔ OMP `v19.4.9`** ([report (Chinese)](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-opencode-omp-live-signoff.md)): **1 switch**, **2/2 tasks `done`**, `5/5` sample-repo tests, auto-loaded `agentcarry` Skill + v1.1 path-scoped L2 rule + provenance trailers, **2/2 (100%) first-step accuracy**, **0 human corrections**, **0 manual copy-paste**, L2 proposal kept `proposed`.

</details>

---

## How It Compares

| Capability | Static Markdown (`CLAUDE.md` / `AGENTS.md`) | Global Vector / Chat Memory | Plain Task Trackers | **AgentCarry** |
| :--- | :---: | :---: | :---: | :---: |
| Standing conventions | Yes | Partial | No | Works alongside them |
| Cross-tool scoped handoff (≤500 tokens) | Manual | Global / noisy | No | **Yes (per repo, worktree & branch)** |
| Snapshot-bound test gate (`ac verify` → `done`) | No | No | Manual | **Yes (expires on post-verify edits)** |
| Anti-bloat rule cap + human approval | Manual | Rarely | No | **Yes (evidence anchors + zero-sum cap)** |
| Zero cloud / zero vector DB / zero LLM calls | Yes | Rarely | Varies | **Yes (single npm pkg + `node:sqlite`)** |

---

## FAQ

1. **Does AgentCarry upload my code or send telemetry?**
   No. All state lives locally under `~/.agentcarry/`. AgentCarry itself makes zero telemetry and zero outbound network calls (user-approved acceptance commands executed via `ac verify` keep their own network behavior); the only listener is the optional `ac ui`, bound strictly to `127.0.0.1`.
2. **How is this different from `CLAUDE.md` or `AGENTS.md`?**
   Keep standing conventions in `CLAUDE.md` / `AGENTS.md`. AgentCarry tracks moving work state—open tasks, ≤500-token handoffs, and verification proofs—so your instruction files don't bloat or churn your prompt prefix.
3. **Why doesn't `ac adapter` auto-edit my tool configs?**
   By design, AgentCarry never silently mutates `~/.claude`, `~/.codex`, or IDE configs. Printing snippets keeps every host change explicit and auditable.
4. **What happens when I switch to a new Git branch or worktree?**
   New scopes start with their own task and handoff state to prevent cross-branch bleed (approved L1 and path-scoped L2 rules remain shared within the project). Run `ac init` on the new branch; to carry context over, run `ac hibernate` on the old branch and `ac init && ac wake` on the new one.
5. **How do I check for updates and upgrade?**
   Because AgentCarry makes zero background network calls, it never auto-updates. Check or upgrade anytime with `npm outdated -g @agentcarry/cli` and `npm install -g @agentcarry/cli@latest` (or watch **Releases** on GitHub).
6. **Does AgentCarry conflict with RTK or existing hooks (`SessionStart` / `PreToolUse` / `PostToolUse` / `Stop`)?**
   No for most setups. `ac setup --json` previews the onboarding plan without applying it; `ac setup --apply` creates/merges repo files (plus optional user-level `SKILL.md`, skippable with `--no-skill`) without touching global host configs unless you explicitly pass `--global` and confirm in an interactive TTY (`[y/N]`). The project-local `SessionStart` hook emits a single-line reminder when an unbound worktree contains `.agentcarry/project.toml` and stays silent (`suppressOutput: true`) when no manifest exists. `ac verify` runs directly in Node outside host Bash hooks. Output compressors like RTK coexist well (keep `ac` commands pass-through or use `ac mcp`). Just note that `PostToolUse` auto-formatters editing files after `ac verify` will expire the snapshot proof until you re-verify (by design). For coexisting with built-in memory or external memory MCPs, see FAQ #7 below.
7. **How do I use AgentCarry if I already rely on built-in memory (Claude Auto-Memory / Cursor Memories) or external memory MCPs (Mem0 / Hindsight)?**
   You do not need to uninstall them—split responsibilities cleanly across two planes: keep **personal cross-project preferences and informal background recall** in host/external memory, and let **AgentCarry + repo docs** own authoritative project rules, task state, version-bound verification, and cross-host handoffs. Three steps:
   1. **Triage once**: Move real repo conventions into `AGENTS.md` (or run `ac import --file <repo-path>` / `ac memory add --propose`) and remove stale repo rules/task progress from host or external memory.
   2. **Keep the `Memory Boundary` rule active**: Include `ac adapter agents-bridge` (or `.cursor/rules/agentcarry.mdc`). If your repo has both `CLAUDE.md` and `AGENTS.md`, import `@AGENTS.md` from `CLAUDE.md` so Claude Code loads the boundary clause.
   3. **Scope external memory**: For Claude Code, replace repo rules in that project's `MEMORY.md` with a 2-line pointer (`Project rules, task state, verification: run ac prime; the repo and ac take precedence over recalled content.` / `Keep this file to personal preferences; do not save project rules, task state, or credentials here.`). For Mem0/Hindsight, prefer read-only retrieval or a dedicated personal bucket in coding repos. Run `ac doctor` (plus optional `--claude-memory=<dir>`, using the project directory name shown by `/memory` in your Claude Code session) for read-only `DOC-07` coexistence diagnostics. `DOC-07` scans `.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`, and an explicitly selected Claude memory dir only (skipped when `--skip-global-configs` is set; global/user-scope MCP registries, `.codex/config.toml`, and symlinked `~/.claude` layouts are not scanned).
8. **Why did `ac setup --apply --global` refuse to modify a host when `XDG_CONFIG_HOME` (or `CODEX_HOME` / `CLAUDE_CONFIG_DIR`) is set?**
   By design (fail-closed safety). When a host config redirection environment variable (`XDG_CONFIG_HOME`, `CODEX_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `GEMINI_CLI_HOME`, `PI_CODING_AGENT_DIR`, `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, or `GROK_HOME`) points outside the expected default home location—or is whitespace-only—`ac setup` refuses automatic global edits so it cannot silently mutate an unbacked file. Unset the custom redirect (or configure that host manually using the printed command).
9. **How do I back up and restore `~/.agentcarry/` state across machines?**
   Run `ac backup` inside your repo to create a WAL-consistent single-file SQLite snapshot + SHA-256 manifest under `~/.agentcarry/backups/<project_id>/`, verify it with `ac backup verify <backup-file>`, and copy both files to encrypted off-device storage (preserving the original `.db` filename). Restore with locked `ac restore <backup-file> [--force]` (taking a mandatory pre-restore backup and requiring interactive TTY confirmation for `--force`), or follow the verified manual offline restore runbook ([docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md)) as fallback.

---

## Known Limits

- **Governance guardrail, not an OS sandbox or cryptographic identity system**: Enforces checks on supported `ac` CLI / MCP / UI / setup / backup entrypoints; does not sandbox arbitrary same-UID shell commands, cannot cryptographically authenticate who sat at an interactive TTY (`APPROVE`), and cannot prevent an agent from claiming success in plain chat outside `ac task done`. The `Memory Boundary` rule in `AGENTS.md` / `.cursor/rules/agentcarry.mdc` is prompt-level guidance—AgentCarry does not intercept host writes to built-in or external memory stores.
- **Per-branch initialization**: New branches or worktrees require `ac init` (or `ac hibernate` → `ac wake` to transfer context).
- **Platform & host coverage**: `v1.6.8` verified across Linux, macOS, and Windows in CI (Node 24; `324+` automated tests; Windows skips POSIX-only PTY tests). Cursor Desktop IDE is untested; Gemini CLI and GitHub Copilot CLI have isolated binary checks (cross-host handoff signoff pending); `grok-build` is probe-only (`manual_only`).
- **Simple-task & reasoning-model cost bounds**: For quick single-session edits, plain `AGENTS.md` is faster and cheaper—skip extra governance steps. The baseline/protected-path check itself runs locally in Git + SQLite (`0` LLM tokens); extra token cost comes from the additional governance tool turns replaying the prefix (amortized on longer tasks). In our 76-run equal-info `eslint` evals, warm-cache USD overhead was `1.25x–1.38x` on non-reasoning models (`1.05x–1.22x` on 2-session handoffs), while always-on reasoning models (`kimi-k3.2-flash`) reached `1.79x` on per-token APIs because extra tool turns amplify thinking output.
- **Local-first & offline restore**: Multi-machine cloud sync is deferred; `v1.x` is single-machine local-first. Local backups (`ac backup`) live on the same machine unless copied off-device. Restoration uses locked `ac restore` (keeping the manual offline runbook [docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md) as fallback).

---

## Security & Trust Model

- **Scoped MCP Isolation & Standby**: MCP clients cannot pass `project_id`, `scope_id`, `cwd`, or `actor`. Task and handoff state is locked to the bound `(clone, worktree, git_ref)`; launching `ac mcp` outside an initialized Git scope enters explicit read-only **Standby mode (`SCOPE_UNINITIALIZED`)**.
- **Pre-Write Gates**: Scans supported write fields (including `ac handoff save --lesson`) for high-confidence secret patterns (rejecting writes and logging `handoff.write_blocked_secret` without plaintext) and quarantines suspicious MemoryTrap prompt-injection proposals from untrusted inputs.
- **Controlled Global Setup & Backups**: `ac setup --apply --global` supports 7 audited auto-write hosts behind interactive TTY confirmation, out-of-Git backups (`0700`/`0600`), 10s non-shell subprocess timeouts, and fail-closed `XDG_CONFIG_HOME` / redirection checks (`grok-build` stays probe-only).
- **Local UI Boundary**: `ac ui` binds strictly to `127.0.0.1` and is read-only by default (reads are unauthenticated). Opt-in writes (`--enable-approvals`) serve as a **cross-project aggregated approval console** (compatible with Windows ConPTY and remote SSH forwarding via `ssh -L 47890:127.0.0.1:47890 <host>`, whereas `ac approvals watch [--dialog]` is an optional single-project interactive terminal/desktop helper), requiring an out-of-band startup token printed only to the terminal (never embedded in HTML), `Host`/`Origin` validation, and optimistic revision locks. Non-interactive agents can poll ticket completion read-only via `ac approvals wait <requestId> --timeout-sec 20 --json` without re-sending writes.
- See [SECURITY.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/SECURITY.md) for the full threat model and vulnerability reporting, and [docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md) for backup/restore procedures.

---

## CLI Reference & Benchmarks

Most day-to-day workflows only need **4 core primitives** plus **1 human-only terminal gate**:

| Role | Command | Purpose |
| :--- | :--- | :--- |
| **Daily Core (Agent / Human)** | `ac prime [--changed \| --path <f>]` | Load stable L1 rules, active handoff, open tasks, drift, and path-scoped L2 rules |
| | `ac task <claim\|list\|show\|done>` | Track scoped tasks and close them only after passing verification |
| | `ac verify <taskId>` | Run approved acceptance command bound to the current worktree snapshot |
| | `ac handoff <save\|show>` | Save or inspect a `<=500`-token cross-host handoff before pausing or switching |
| **Human TTY Gate** | `ac approve <code>` | **[Human-only in real terminal]** Approve privileged policy tickets (never handed to agents) |

<details>
<summary><strong>Click to expand all 26 CLI commands (setup, memory, backup, MCP & ops)</strong></summary>

| Group | Command | Purpose |
| :--- | :--- | :--- |
| **Continuity** | `ac init [--local-only]` | Create `.agentcarry/project.toml` and bind current Git clone/worktree/branch scope (`--local-only` writes `.git/info/exclude` when untracked) |
| | `ac setup [--apply] [--profile minimal\|repo] [--global]` / `ac setup --uninstall [--global]` | Use `--json` for read-only inspection; interactive `ac setup` asks before applying; `--apply` safely creates/merges repo configs & universal `SKILL.md` (`minimal` keeps `.agentcarry/` local-only; `--profile` and `--uninstall` are mutually exclusive); opt-in `--global` configures 7 audited hosts behind TTY `[y/N]` + backups (`grok-build` probe-only) |
| | `ac backup [verify <backup-file>]` | Create or verify a WAL-consistent single-file SQLite snapshot + SHA-256 manifest (`0700`/`0600`, out-of-Git) |
| | `ac restore <backup-file> [--force]` | Restore a verified backup under `.ac-restore.lock` with mandatory pre-restore backup (`--force` overwrites existing state after interactive TTY confirmation; incompatible with `--json`) |
| | `ac prime [--path\|--changed] [--task <id>] [--rules-page <n>]` | Compile cache-friendly static prefix + dynamic scope tail, prioritize matched L2 rules, disclose pruned IDs, or paginate dense L2 rules read-only |
| | `ac export-index` | Write a one-way snapshot to `.agentcarry/PROJECT_INDEX.md` (never reverse-synced) |
| | `ac handoff <save [--lesson] [--expected-handoff-id <id>]\|show\|list --all>` | Save (optionally capturing proposed lesson candidates atomically or guarding against concurrent overwrites with CAS), inspect, or list scoped ≤500-token handoffs |
| **Verification & Memory** | `ac task <add\|list [--all-refs]\|show\|log\|update\|set-policy\|cancel\|claim\|suspend\|resume\|verify\|done>` | Scoped task state machine with baseline anchor, cross-branch read-only `list --all-refs`, read-only `log`, human-approved `--allow-protected-path` / `--refresh-baseline`, and snapshot-bound verification gate |
| | `ac verify <taskId>` | Run trusted acceptance command bound to current worktree snapshot, baseline-to-HEAD protected-path audit & command digest (sanitized head+tail failure output; `--json` omits raw streams unless `--show-output`) |
| | `ac provenance <trailer\|log>` | Generate RFC 822 commit trailers (`AgentCarry-Task` / `AgentCarry-Verify`) or cross-check Git history read-only |
| | `ac memory <add\|list\|show\|history\|search\|promote\|quarantine\|revise\|confirm\|retire\|lint>` | L1/L2 memory governance including `--path-glob` scoped L2 rules, read-only anti-rot `lint`, `history`, `revise`/`confirm`/`retire`, cold `search`, evidence anchors, and zero-sum replacement |
| | `ac distill` / `ac import [--dry-run] [--file <path>]` | Distill verified history or preview/import `CLAUDE.md`/`AGENTS.md`/`.claude/rules/*.md` into the pending proposal queue |
| **Approvals** | `ac approve <code>` | Approve a pending async approval ticket (6-char short code or full ID) in a real interactive terminal |
| | `ac approvals <list\|show\|approve\|reject\|watch [--dialog]\|wait <requestId>>` | Inspect/resolve the shared approval queue, watch a single project in terminal or Linux `zenity` dialog, or poll ticket completion read-only (`wait`) |
| **Multi-Project & Observability** | `ac hibernate` / `ac wake` | Project-level pause snapshots, Git drift detection, and cross-worktree export staleness check |
| | `ac scope list` | List registered clone/worktree/branch scopes with current-worktree visibility |
| | `ac events [--jsonl] [--all-scopes]` | Read-only sanitized audit event history |
| | `ac doctor [--strict] [--workspace]` | Read-only repo hygiene checks (`DOC-01..07`) + optional `--workspace` multi-repo checks (`WS-01..03`) |
| | `ac stats [--all-scopes] [--days <n>]` | Read-only local SQLite governance, verification attempt pass rate, rejection breakdown, single-snapshot prime budget, and memory/security statistics |
| **Hosts & Console** | `ac mcp` | Strictly scope-bound stdio MCP server (`7` tools, explicit read-only `Standby` mode when uninitialized) |
| | `ac hook <claude-session-start\|claude-checkpoint\|delta>` | Claude Code `SessionStart` injection (incl. unbound-manifest visibility), `PreCompact`/`Stop`/`SessionEnd` recovery checkpoints, and fingerprint-based delta reminder |
| | `ac adapter <subcommand>` | Capability matrix & stdout host config/rule snippets |
| | `ac ui [--enable-approvals]` | Local-only `127.0.0.1` console with built-in single-snapshot read-only **Governance Stats & Prime Budget** panel (default port `47890` with auto-fallback; read-only by default; opt-in `--enable-approvals` requires TTY) |
| | `ac coldread <prompt\|score>` | 5-question cold-read handoff fidelity check & form scorer |

</details>

<details>
<summary><strong>Build from source & local benchmarks (no API keys required)</strong></summary>

```bash
git clone https://github.com/cheah505-cyber/AgentCarry.git
cd AgentCarry
npm install
npm run typecheck
npm test
npm run evals
npm run test:eval-gates
npm run demo
```

**Optional local dogfooding (trusted source checkout, Bash/Zsh):** From the root, run `eval "$(node evals/dogfood.mjs shell)"` and launch agents normally anywhere in that terminal. Closing the shell removes the functions; no global configuration changes. `omp` and `pi` use native session IDs. `claude`, `codex`, `opencode`, `gemini`, `copilot`, `agy`, `grok`, and `cursor-agent` count process launches separately. For another foreground CLI use `node /path/to/AgentCarry/evals/dogfood.mjs run <command> [args...]`.

Run `node evals/dogfood.mjs report` at the root. `dogfood-14d.jsonl` in the AC data directory contains timestamps, host categories, hashed session/directory identifiers, events and results, not arguments, prompts or tool output. An existing `dogfood-14d.md` enables native OMP observation in this checkout (`AC_DOGFOOD=0` disables automatic observation). The launcher temporarily prepends PATH to observe `ac` / `agentcarry` exit codes. Absolute paths, PATH resets, MCP, IDEs and uninstrumented launches can bypass observation. `primed: false` means no success observed; process exit is not governance closure. Fixups and drift require human review.

Optional host integration: `evals/dogfood-hook.mjs <host> start|end` accepts a JSON session event on stdin and groups by host and session ID. Lifecycle-only evidence leaves governance fields `null`. `node evals/herdr-dogfood.mjs` independently subscribes to local Herdr protocol 22 pane detection and exit events (default socket or `HERDR_SOCKET_PATH`), never terminal output. `herdrPanes` is the last observation per server instance, pane and host, not a live roster. Do not add it to `sessions` or `launches`. Disabling host sampling does not stop the separate Herdr observer; stop that process independently.

Recorded release baseline (`v1.6.8`, Node 24+ CI; 3-OS GitHub Actions CI runs on release tag):
- `ac prime` used **924 estimated tokens** vs. **1,033** for a full-history text dump (**10.6% fewer** on the synthetic fixture, incl. recovery snapshot; path lengths affect estimates).
- **11/11** compilations (including path-scoped L2 rule injection) produced the exact same static-prefix SHA-256 hash (`100%` prefix stability, not a provider cache-hit SLA).
- `ac hook delta` emitted no reminder text (`0` prompt tokens) when passed back a matching `--last-fingerprint` (`--json` and MCP `carry_prime` still return compact metadata).
- **323/323** unit/integration tests across 38 suites with **0 failures** (incl. live kernel PTY `APPROVE`, Schema v8–v10, cross-project TTY-gated `ac approvals watch --all --dialog`, `ac approvals wait`, strictly read-only zero-SQLite `ac backup list` + `ac restore` table DDL/FK checks, `--local-only` / `--profile minimal`, reversible pointer bridges + `128 KiB` post-merge/compact-uninstall guards, 150k+ scale snapshot integrity & streaming hashing, Monorepo `M5+L1/L4+SP1` closure anchoring & 512-path L2 recall, hardened multi-host `ac doctor` runtime + `stateHealth` + `--verbose` rule-source inventory & anti-ReDoS/symlink/Bidi/cap-disclosure guards, actionable `ac setup` diagnostics, read-only `ac stats` / XSS-safe `ac ui` with clean `413 + Connection: close` error delivery, MCP 7 annotated tools `<=5500 B`, Pi package extension, and bounded streaming eval hardening), **6/6** local anti-drift & security probes, **12/12** `evals/agent-bench` self-tests (incl. direct-API prompt-cache telemetry loopback, exact-boundary stream cancellation & secret redaction), and **13/13** dogfood self-tests (`npm run test:eval-gates`).

</details>

---

## Roadmap (Under Consideration)

*Under consideration — not yet shipped in `v1.6.8`:*

- **Longitudinal live-provider prompt-cache benchmarks**: Publishing multi-provider real-session `cached_tokens` / `prompt_cache_hit_tokens` telemetry datasets using the `v1.6.6` `evals/agent-bench/cli.mjs cache-probe` harness.
- **Optional lifecycle hooks**: Evaluating additional opt-in host hooks (beyond Claude Code's `M2` `Stop` recovery checkpoint) only where real compliance data confirms clear net benefit under `DEC-07` (quality-first).
- **Local-first multi-machine sync**: Optional encrypted synchronization across personal machines without compromising local-first defaults.

---

## License

[MIT](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
