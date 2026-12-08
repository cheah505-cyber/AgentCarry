# AgentCarry（智续）

> **Local-first, vendor-neutral, security-first AI Agent project continuity & governance engine.**  
> 本地优先、跨工具中立、安全优先的 AI Coding Agent 项目连续性与治理引擎（CLI `ac` + Scoped stdio MCP + Host Hooks + Local Governance UI）。

---

## Why AgentCarry?

AI coding agents (Claude Code, Codex CLI, Cursor, Antigravity, Gemini CLI) lose momentum across long sessions, model switches, and parallel repositories:

1. **Cross-Host Continuity Without Copy-Paste**: Structured `<=500`-token scoped handoffs + deterministic `ac prime` compilation keep the **static prefix byte-identical** (protecting Prompt Cache) while updating only the dynamic tail.
2. **Anti-Bloat L1 Governance**: Persistent L1 rules require structured evidence anchors (`task:`, `adr:`, `commit:`, `file:<path>:<line>`), enforce zero-sum slot/token replacement, and couple against `project.tokenBudget` so `ac prime` never self-locks.
3. **Multi-Project & Worktree Hard Isolation**: State lives in `~/.agentcarry/projects/<project_id>/state.db` (Node 24 built-in `node:sqlite`, WAL + append-only `audit_events`), strictly bound to `(clone, worktree, git_ref)`. `ac hibernate` / `ac wake` packs cold-start capsules with zero cross-project bleed.
4. **Deterministic Security Guardrails (Honest Boundary)**:
   - **Governance guardrail ≠ OS sandbox**: AgentCarry enforces code-level write gates (high-confidence secret blocking with zero-plaintext audit fallback, MemoryTrap poison quarantine, version-bound `ac verify` / `ac done`, no `project_id` parameter exposed to MCP models, read-only default `ac ui` with out-of-band approval secret). It does **not** claim to sandbox arbitrary same-UID shell commands.

---

## Requirements & Quick Start

- **Runtime**: Node.js `>= 24.0.0` (uses built-in `node:sqlite`, zero native C++ build dependencies)
- **Install / Build locally**:

```bash
npm install
npm run build
```

- **Initialize and run in any Git repository**:

```bash
# 1. Bind stable project UUID & active worktree/ref scope (never overwrites existing files)
ac init

# 2. Compile cache-friendly static prefix + dynamic scope tail
ac prime

# 3. Manage tasks with version-bound acceptance verification
ac task add "Implement parser" --id T1 --acceptance "node --test" --human-approved-policy
ac task claim T1
ac verify T1
ac task done T1

# 4. Save <=500-token handoff before switching hosts or pausing
ac handoff save --done "Completed T1" --next "Claim T2 and add round-trip tests"

# 5. Hibernate / wake across parallel projects
ac hibernate --reason "Switching to incident repo" --resume-condition "After postmortem"
ac wake

# 6. Run read-only hygiene & workspace guardrails (dirty tree, 0/0 remote sync, L0 bleed)
ac doctor --workspace ~/Projects

# 7. Launch read-only local governance console on 127.0.0.1
ac ui
# (Pass --enable-approvals to enable browser promote/quarantine with an out-of-band terminal secret)
```

---

## CLI Command Reference

| Command | Purpose |
| :--- | :--- |
| `ac init` | Create `.agentcarry/project.toml` and bind current Git clone/worktree/branch scope |
| `ac prime` | Compile Prompt-Cache-stable static prefix + dynamic scope tail within token budget |
| `ac export-index` | One-way read-only export of `.agentcarry/PROJECT_INDEX.md` (refuses manual-edit overwrite) |
| `ac handoff <save\|show>` | Save or inspect scoped `<=500`-token handoffs |
| `ac task <add\|list\|show\|claim\|suspend\|resume\|verify\|done>` | Scoped task state machine with version-bound verification gate |
| `ac verify <taskId>` | Alias for `ac task verify` |
| `ac memory <add\|list\|show\|promote\|quarantine>` | L1/L2 memory governance with write-gate, evidence anchors, and zero-sum replacement |
| `ac hibernate` / `ac wake` | Project-level cold-start capsules, Git drift detection, and cross-worktree staleness check |
| `ac doctor` | Read-only repo hygiene (`DOC-01..06`) + workspace guardrails (`WS-01..03`) |
| `ac distill` / `ac import` | Distill verified history or import `CLAUDE.md`/`AGENTS.md` into `proposed` inbox (never auto-promotes) |
| `ac ui` | Local-only `127.0.0.1` governance console (read-only by default; out-of-band secret for approvals) |
| `ac mcp` | Strictly scope-bound stdio MCP server (7 tools, `project_id` never exposed to models) |
| `ac hook <claude-session-start\|delta>` | Claude Code `SessionStart` injection + event-driven zero-token unchanged delta reminder |
| `ac adapter <matrix\|claude-config\|codex-config\|cursor-config\|cursor-rules\|antigravity-config\|gemini-config\|agents-bridge>` | Honest capability matrix & read-only host config/rule snippets |
| `ac coldread <prompt\|score>` | 5-question cold-read handoff fidelity prompt & form scorer |

---

## Host Capability Matrix (Honest Verification Status)

| Host | Live Binary Verified | Integration |
| :--- | :--- | :--- |
| **Claude Code (`>= 2.1.339`)** | **Verified** (2026-12-09) | `SessionStart` hook + stdio MCP (`ac mcp`) + CLI |
| **Codex CLI (`>= 0.174.0`)** | **Verified** (2026-12-09) | Explicit CLI + `AGENTS.md` bridge + stdio MCP (`ac mcp`) |
| **Google Antigravity (`>= 1.5.26`)** | **Verified** (2026-12-09) | `mcp_config.json` + `AGENTS.md` bridge + stdio MCP (7/7 tools) |
| **Cursor (`>= 2026.12.04`)** | **Verified** (2026-12-09) | `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP |
| **Generic CLI / IDE Agent** | **Verified** | `AGENTS.md` bridge + `ac` CLI + stdio MCP |
| **Gemini CLI** | Unverified (`protocolAdapterImplemented`) | Read-only `.gemini/settings.json` (`trust: false`) + `AGENTS.md` bridge |

- **Live Cross-Host Signoff Evidence**:
  - `docs/reviews/2026-12-09-ac008-live-signoff.md`: Claude Code `2.1.339` ↔ Codex CLI `0.174.0` completed **3 real switches** across **5 real tasks** (`26/26` sandbox tests passing, `4/4` = **100% first-step accuracy**, **0 human corrections**, **0 manual copy-paste**).
  - `docs/reviews/2026-12-09-ecosystem-live-signoff.md`: Google Antigravity `1.5.26` ↔ Cursor `cursor-agent 2026.12.04` completed zero-copy cold handoff across **2 real tasks** (`5/5` sandbox tests passing, `7/7` MCP tools on Antigravity + `.cursor/mcp.json`/`.mdc` on Cursor, **100% first-step accuracy**, **0 human corrections**).

---

## Reproducible Benchmarks & Verification

Run the full test suite and local anti-drift / token-savings benchmark (zero external APIs):

```bash
npm run typecheck
npm test
npm run evals
```

Latest verified local baseline (Node `v24.23.0`, Linux):
- **Unit & Integration Tests**: `60/60 PASS` (11 suites, including long `TMPDIR` budget guard, `ac ui` port auto-fallback, and dual-blind audit regressions)
- **Prompt Cache Static Prefix Stability**: `100%` (byte-identical across dynamic task/handoff mutations)
- **Fair-Baseline Token Savings**: `ac prime` saves `19.2%` vs raw SQLite task/handoff dump (`835` vs `1033` tokens); steady-turn `ac hook delta` emits **`0` tokens (`100%` saved)** when scope state is unchanged
- **Anti-Drift & Security Probes**: `6/6 PASS` (cache prefix stability, worktree zero-bleed, multi-project hibernate/wake zero-bleed, `VERIFICATION_REQUIRED` / `VERIFICATION_EVIDENCE_STALE`, MemoryTrap quarantine, `SECRET_DETECTED` with zero DB persistence)

---

## License

[MIT](LICENSE)
