# AgentCarry

<p>
  <strong>English</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.zh-CN.md">简体中文</a>
</p>

[![npm version](https://img.shields.io/npm/v/@agentcarry/cli)](https://www.npmjs.com/package/@agentcarry/cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://github.com/cheah505-cyber/AgentCarry/blob/main/package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)

**Pick up where your coding agent left off — even when you switch tools.**

Keep `CLAUDE.md` and `AGENTS.md` for standing project conventions; let AgentCarry track dynamic tasks, verification proof, and ≤500-token handoffs in a local SQLite database (`node:sqlite` WAL + append-only audit log) scoped to your active Git clone, worktree, and branch. Switch across **Claude Code**, **Codex CLI**, **Cursor**, and **Google Antigravity**—or resume after context compaction—without copy-pasting context or skipping test verification.

```mermaid
flowchart LR
    init["ac init<br/>bind Git worktree & branch"] --> prime["ac prime<br/>cache-friendly startup brief"]
    prime --> task["ac task claim → ac verify → ac task done<br/>snapshot-bound verification gate"]
    task --> handoff["ac handoff save<br/>≤500-token scoped handoff"]
    handoff -->|"switch tool or new session"| next["Next agent picks up<br/>no copy-paste"]
```

---

## What Problems Does It Solve?

1. **Tool switching & compaction amnesia**: Changing tools or starting a fresh session forces manual copy-paste and makes the next agent re-explore the repository.
2. **Ever-growing rule files & prefix churn**: Stuffing tasks, status, and ad-hoc notes into `CLAUDE.md` / `AGENTS.md` bloats context and mutates the top of your prompt prefix.
3. **Unverified "done" claims**: Agents mark work finished without running tests, or edit code after tests pass, leaving stale exit-0 output behind.
4. **Cross-branch / multi-repo bleed & memory poisoning**: Shared global memory leaks context across projects or lets secrets and untrusted text into persistent rules.

---

## Highlights

- **Cross-tool handoffs without copy-paste**: Scoped handoffs (up to 500 estimated tokens) and deterministic `ac prime` let Claude Code, Codex CLI, Cursor, and Antigravity resume where the last tool stopped.
- **Budgeted startup context, not a growing tax**: `ac prime` enforces a configurable token budget. In one synthetic Linux fixture, it used **835 estimated tokens** vs. **1,033** for a full-history text dump (**19.2% fewer**), produced the same static-prefix SHA-256 hash across **9/9** compilations, and `ac hook delta` emits **0 prompt tokens** when the caller passes back a matching `--last-fingerprint` (`--json` still returns status metadata).
- **Clear human/agent split**: Run `ac init` once per `(clone, worktree, branch)` scope (**re-run it when you create a new branch or worktree**; new scopes start empty by design—to carry context over, run `ac hibernate` on the old branch and `ac init && ac wake` on the new one). You do one high-leverage job: approve each verifiable task's test command (and any promoted L1 rule). Your agents handle `prime`, claiming, verifying, closing, handoffs, and rule proposals via the CLI (full surface) or MCP (7 core tools).
- **Verifiable task completion**: `ac verify` records the acceptance result against a Git worktree snapshot and a digest of the command and relevant configuration. Editing code or tests afterward invalidates the proof (`VERIFICATION_EVIDENCE_STALE`), blocking `ac task done`.
- **Anti-bloat rule governance**: Persistent `L1_HOT` rules require structured evidence anchors (`task:`, `adr:`, `commit:`, `file:<path>:<line>`), human approval, and zero-sum slot/token replacement so rule count cannot grow unbounded.
- **Local-first, zero infrastructure**: Single npm package on Node 24's built-in `node:sqlite` (no extra C++ build toolchain, no Docker, no vector DB, no cloud account, no background daemon). Core setup creates a ~200-byte `.agentcarry/project.toml`; dynamic state lives in `~/.agentcarry/`, and `ac adapter` never modifies global host configs.

---

## ⚡ Quick Start

### Requirements
- **Node.js `>= 24.0.0`** (uses built-in `node:sqlite`)
- **Git**

### Install

```bash
# Install from npm
npm install -g @agentcarry/cli
ac --version

# Or build from a source checkout
git clone https://github.com/cheah505-cyber/AgentCarry.git
cd AgentCarry
npm install && npm run build
npm link   # exposes `ac` and `agentcarry` on PATH (or run via `npm run ac -- --help`)
```

### 1. Initialize Your Current Branch Scope

Inside any existing Git repository:

```bash
ac init    # creates .agentcarry/project.toml and binds this (clone, worktree, branch) scope
ac prime   # prints the cache-friendly static prefix + dynamic scope tail
```

### 2. Connect Your AI Tool (Pick One)

```bash
# Claude Code: SessionStart hook only (merge into .claude/settings.local.json)
ac adapter claude-config
# Add Claude Code MCP separately:
claude mcp add --transport stdio agentcarry -- ac mcp

# Codex CLI / Cursor / Antigravity / others: append a ~1 KB standing bridge block to AGENTS.md
ac adapter agents-bridge >> AGENTS.md

# Commit the project manifest so collaborators and worktrees share the project UUID
git add .agentcarry/project.toml && git commit -m "chore: add agentcarry manifest"
```

### 3. Verifiable Task & Handoff Flow

```bash
# [Human in an interactive terminal] Register a task with a trusted acceptance command.
# AI agents cannot run this step on your behalf: it displays the command and requires typing APPROVE.
# (Assumes your repo has a working `npm test` script.)
ac task add "Implement parser" --id T1 --acceptance "npm test" --human-approved-policy

# [Agent or human] Claim, implement, verify (works on uncommitted source edits;
# commit changes to protected test/config files before verifying), and close:
ac task claim T1
ac verify T1
ac task done T1

# Save a ≤500-token handoff before switching tools or ending the session:
ac handoff save --done "Completed T1 parser" --next "Add round-trip tests"
```

### Optional: Multi-Repo Pause/Resume, Hygiene & Local UI

```bash
# Pause a repo and resume it later (or carry context into a newly initialized branch scope)
ac hibernate --reason "Switching to incident repo" --resume-condition "After postmortem"
# Run back in an initialized scope to restore context and inspect Git drift:
ac wake

# Read-only hygiene check (add --workspace /path/to/workspace for multi-repo checks)
ac doctor

# Local-only governance console on 127.0.0.1 (open the printed URL; Ctrl+C to stop)
# Default port 47890 with auto-fallback when --port is omitted; pass --port 0 for an ephemeral port
ac ui
```

---

## Host Integration & Tested Matrix

`ac adapter` only **prints** snippets to stdout and never writes to your host configs. Merge them into the corresponding file:

```bash
ac adapter matrix               # Inspect host capability matrix
ac adapter claude-config        # SessionStart hook only -> merge into .claude/settings.local.json
ac adapter codex-config         # stdio MCP entry -> merge into .codex/config.toml
ac adapter antigravity-config   # stdio MCP entry -> tested at .agents/plugins/<plugin>/mcp_config.json
ac adapter cursor-config        # stdio MCP entry -> merge into .cursor/mcp.json
ac adapter cursor-rules         # Cursor rule bridge -> .cursor/rules/agentcarry.mdc
ac adapter gemini-config        # stdio MCP entry (trust: false) -> merge into .gemini/settings.json
ac adapter agents-bridge        # Print a standing bridge block to add to AGENTS.md
```

| Host | Live Binary Status | Tested Binary / Version | Integration Surface |
| :--- | :--- | :--- | :--- |
| **Claude Code** | **Verified** (2026-12-09) | `claude 2.1.339` | `SessionStart` hook + stdio MCP (`ac mcp`) + CLI |
| **Codex CLI** | **Verified** (2026-12-09) | `codex-cli 0.174.0` | Explicit CLI + `AGENTS.md` bridge + stdio MCP (`ac mcp`) |
| **Google Antigravity** | **Verified** (2026-12-09) | `agy 1.5.26` | `mcp_config.json` + `AGENTS.md` bridge + stdio MCP (`7/7` tools) |
| **Cursor** | **Verified** (2026-12-09) | `cursor-agent 2026.12.04-3564be9` (Cursor CLI; desktop IDE untested) | `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP |
| **Generic CLI / IDE Agent** | **Fallback** | Vendor-neutral fallback (no host-wide certification) | `AGENTS.md` bridge + `ac` CLI + stdio MCP |
| **Gemini CLI** | **Unverified** | Config generator available; standalone CLI untested | `.gemini/settings.json` (`trust: false`) + `AGENTS.md` bridge |

**Live Cross-Host Signoff Reports:**
- **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`** ([signoff report (Chinese)](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md)): **3 switches**, **5/5 tasks `done`**, `26/26` sample-repo tests, **4/4 (100%) first-step accuracy**, **0 human corrections**, **0 manual copy-paste**.
- **Google Antigravity `agy 1.5.26` ↔ Cursor `cursor-agent 2026.12.04-3564be9`** ([signoff report (Chinese)](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ecosystem-live-signoff.md)): **1 switch**, **2/2 tasks `done`**, `5/5` sample-repo tests, `7/7` stdio MCP tools on Antigravity + `.cursor/mcp.json`/`.mdc` on Cursor (`cursor-agent -p --force --approve-mcps`), **2/2 (100%) first-step accuracy**, **0 manual copy-paste**, L1 proposal kept `proposed` (the initial fixture seed required one manual `acceptanceCommand` fix).

---

## CLI Command Reference

<details>
<summary><strong>Click to expand all 17 CLI commands</strong></summary>

| Group | Command | Purpose |
| :--- | :--- | :--- |
| **Continuity** | `ac init` | Create `.agentcarry/project.toml` and bind current Git clone/worktree/branch scope |
| | `ac prime` | Compile cache-friendly static prefix + dynamic scope tail within token budget |
| | `ac export-index` | Write a one-way snapshot to `.agentcarry/PROJECT_INDEX.md` without writing back to SQLite |
| | `ac handoff <save\|show>` | Save or inspect scoped ≤500-token handoffs |
| **Verification & Memory** | `ac task <add\|list\|show\|claim\|suspend\|resume\|verify\|done>` | Scoped task state machine with snapshot-bound verification gate |
| | `ac verify <taskId>` | Execute trusted acceptance command bound to current worktree snapshot & command digest |
| | `ac memory <add\|list\|show\|promote\|quarantine>` | L1/L2 memory governance with write-gate, evidence anchors, and zero-sum replacement |
| | `ac distill` / `ac import` | Distill verified history or import `CLAUDE.md`/`AGENTS.md` into the pending proposal queue (never auto-promotes) |
| **Multi-Project & Hygiene** | `ac hibernate` / `ac wake` | Project-level pause snapshots, Git drift detection, and cross-worktree export staleness check |
| | `ac doctor` | Read-only repo hygiene checks + optional multi-repo workspace checks |
| **Hosts & Console** | `ac mcp` | Strictly scope-bound stdio MCP server (`7` tools; callers cannot select `project_id`/`scope_id`) |
| | `ac hook <claude-session-start\|delta>` | Claude Code `SessionStart` injection + fingerprint-based delta reminder (`0` prompt tokens when unchanged) |
| | `ac adapter <subcommand>` | Capability matrix & stdout host config/rule snippets |
| | `ac ui` | Local-only `127.0.0.1` console (default port `47890`, auto-fallback when `--port` is omitted; read-only by default) |
| | `ac coldread <prompt\|score>` | 5-question cold-read handoff fidelity check & form scorer |

</details>

---

## Benchmarks & Verification

From a source checkout, install dependencies before running the full test suite and local anti-drift benchmarks (zero external API keys required):

```bash
npm install
npm run typecheck
npm test
npm run evals
```

Recorded local baseline (Node `v24.23.0`, Linux; **macOS and Windows untested**):

> In one synthetic Linux fixture, `ac prime` used **835 estimated tokens** vs. **1,033** for a full-history text dump (**19.2% fewer**; path lengths affect estimates). All **9/9** compilations produced the same static-prefix SHA-256 hash (`100%` prefix stability, not a provider cache-hit SLA); `ac hook delta` emitted **0 prompt tokens** when passed the matching `--last-fingerprint` (`--json` still returns status metadata). The full unit/integration suite (including live kernel PTY `APPROVE` regression) and all **6/6** local anti-drift & security probes passed.

---

## Security & Trust Model

- **Governance Guardrail ≠ OS Sandbox**: AgentCarry enforces deterministic checks on its controlled CLI/MCP/UI paths, and does **not** claim to sandbox arbitrary same-UID shell commands.
- **Scoped MCP Isolation**: MCP clients cannot select `project_id` or `scope_id`. Task and handoff state is scoped to the bound `(clone, worktree, git_ref)`; approved `L1_HOT` rules are shared within the project.
- **Write Gates**: Controlled write entrypoints scan persisted fields for known high-confidence secret patterns (rejected writes never store plaintext in audit logs) and quarantine MemoryTrap prompt-injection payloads from untrusted/low-trust inputs.
- **Local UI Boundary**: `ac ui` binds strictly to `127.0.0.1` and **does not authenticate reads**. Write actions (`promote` / `quarantine`) are opt-in via `--enable-approvals` and require a terminal-only startup secret, plus `Host`/`Origin` checks and revision-lock validation.

---

## License

[MIT](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
