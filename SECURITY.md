# Security Policy

## Scope & Honest Threat Model

AgentCarry is a **local-first governance guardrail**, not an OS-level sandbox and not a cryptographic non-repudiation or compliance audit system:

- **What AgentCarry enforces**: Deterministic checks across its controlled CLI (`ac`), stdio MCP (`ac mcp`), local Web UI (`ac ui`), and backup/setup entrypoints—including `(clone, worktree, branch)` scope isolation, pre-write secret scanning, MemoryTrap prompt-injection quarantine, snapshot- and baseline-bound verification (`ac verify` / `ac task done`), and interactive terminal `APPROVE` / `[y/N]` confirmation gates.
- **What AgentCarry does NOT guarantee**:
  - It does **not** sandbox arbitrary same-UID shell commands executed outside AgentCarry, nor prevent an agent from claiming completion in plain chat without calling `ac task done`.
  - **Interactive TTY confirmation is NOT strong identity authentication**: `APPROVE` gates (`--human-approved-policy`, `ac task set-policy`, `ac memory promote/revise/confirm/retire`, `ac setup --apply --global`) prevent silent non-interactive agent self-escalation, but cannot cryptographically prove who sat at the keyboard or stop a malicious same-UID process from allocating a PTY or modifying `~/.agentcarry/.../state.db` directly.
  - **Append-only SQLite audit logs are local integrity aids, not external tamper-proof anchors**: Same-UID processes have filesystem access to `~/.agentcarry/`. High-compliance workflows require external review/CI/signing systems.
  - **Repository files and handoffs are untrusted inputs**: Dynamic handoffs, tasks, and third-party repo docs (`AGENTS.md`, `README.md`, issues) may contain prompt injection. `TRUST_BOUNDARY_NOTICE` and `Memory Boundary` clauses are prompt-level guidance, not model-level immunity.

## Process & Network Boundaries

| Component | Execution & Network Behavior |
| :--- | :--- |
| **AgentCarry Core** (`ac`, `ac mcp`, `ac ui`, `ac backup`) | Zero telemetry and zero outbound network calls. Runs locally on **Node.js `>= 24.0.0`** (`node:sqlite`). All state lives under `~/.agentcarry/` (or `AGENTCARRY_HOME`). |
| **User-Approved Acceptance Subprocesses** (`ac verify`) | Executes human-approved `acceptanceCommand` locally; child processes retain their own OS permissions and network behavior. Verification output is sanitized and bounded before persistence; `--json` omits raw `stdout`/`stderr` unless `--show-output` is explicitly passed. |
| **Native Host CLI Invocations** (`ac setup`) | Probing and opt-in global MCP registration invoke installed host binaries directly via `spawnSync(..., { shell: false })` with a **10-second timeout** (`NATIVE_CLI_TIMEOUT_MS = 10_000`) and pre/post binary identity checks (`dev`/`ino`/`size`/`mtime`, no symlink escape). Host binaries retain their own local behavior. |
| **Optional Evaluation Harness** (`evals/agent-bench/`) | Out-of-repo benchmark tooling only; sends external LLM HTTP requests solely when explicitly invoked by the user with configured provider credentials. |

## Host Setup & Global Configuration Boundaries (`ac setup`)

- **Read-only by default**: `ac setup` only inspects the repository, installed hosts, and shared `SKILL.md` status.
- **Repository-scoped apply (`ac setup --apply`)**: Creates missing repository configs or merges managed AgentCarry blocks without overwriting existing user files, and optionally installs user-level `~/.agents/skills/agentcarry/SKILL.md` (`--no-skill` skips Skill installation).
- **Opt-in global MCP configuration (`ac setup --apply --global` / `--uninstall --global`)**:
  - Automatic global MCP writes are restricted to **7 audited hosts**: `codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, and `github-copilot`.
  - **`grok-build` is probe-only (`manual_only`)**: `ac setup` inspects it read-only and prints manual commands without modifying `~/.grok/config.toml`.
  - Requires an interactive TTY `[y/N]` confirmation showing the exact global action preview; non-TTY invocations fail closed and refuse global mutations.
  - Before modifying any existing user-level host config file, AgentCarry creates a restricted out-of-Git backup under `<AGENTCARRY_HOME>/backups/setup/<runId>/` (`0700` newly created directories, `0600` backup files on POSIX).
- **`XDG_CONFIG_HOME` & Config Redirection Fail-Closed**: If host-specific redirection environment variables (`CODEX_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `GEMINI_CLI_HOME`, `PI_CODING_AGENT_DIR`, `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, `GROK_HOME`) or a non-default / whitespace-only `XDG_CONFIG_HOME` redirect host config outside the expected home directory, `ac setup` fails closed and refuses unbacked automatic modification.

## MCP & Local Web UI Boundaries

- **Strictly Scope-Bound MCP (`ac mcp`)**: Exposes 7 focused tools (`additionalProperties: false`), rejects `project_id`, `scope_id`, `cwd`, `actor`, and policy-override arguments (`FORBIDDEN_MCP_ARG_KEYS`), and fails closed on mid-session Git ref/worktree drift. When launched outside an initialized Git scope, `ac mcp` enters explicit read-only **Standby mode (`SCOPE_UNINITIALIZED`)** and surfaces clear errors on tool calls without silently swallowing failures or mutating state.
- **Local-Only Web UI (`ac ui`)**: Binds strictly to `127.0.0.1` (default port `47890` with auto-fallback). Read endpoints are unauthenticated and strictly read-only. Write approvals are opt-in via `--enable-approvals`, requiring a startup-only terminal token (never served in HTML/JS), strict `Host`/`Origin` validation (DNS rebinding / CSRF protection), and optimistic `revision` + `content_hash` locks.

## Local State Backup & Offline Restore Boundaries

- **Consistent Snapshots (`ac backup` / `ac backup verify`)**: Uses Node 24 native `node:sqlite` online backup (`WAL`-consistent single-file snapshot) paired with a `<backup>.manifest.json` SHA-256 manifest. Refuses to write backups inside any Git working tree or across symlink path segments. Newly created backup directories use `0700` and backup files/manifests use `0600` on POSIX (Windows relies on NTFS user-profile ACLs).
- **Same-Machine Threat Boundary**: Default backups in `~/.agentcarry/backups/<project_id>/` protect against accidental corruption or failed migrations, **not** against laptop loss, disk failure, or same-UID compromise. Regularly copy verified backup + manifest pairs to encrypted off-device storage, keeping original filenames intact.
- **Manual Offline Restore**: An automated `ac restore` CLI is deferred to post-v1.5; restoration uses a verified offline manual procedure after stopping all live `ac` / `ac mcp` / `ac ui` writers (never copy live `state.db` over stale `-wal`/`-shm` sidecars). See [docs/offline-backup-restore.md](docs/offline-backup-restore.md) for step-by-step instructions and live drill evidence.

## Supported Versions

| Version | Runtime Requirement | Supported |
| :--- | :--- | :--- |
| `1.x` (`v1.5.0-rc.1` / `1.4.x`) | Node.js `>= 24.0.0` (`node:sqlite`) | Yes |
| `< 1.0.0` | — | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** on this repository (`Security` → `Advisories` → `Report a vulnerability`).

Please include:
- A clear description of the issue and affected command/entrypoint (`ac`, `ac mcp`, `ac ui`, `ac setup`, `ac backup`, etc.)
- Minimal reproduction steps (using synthetic/redacted fixtures—never include real secrets)
- Impact assessment and suggested fix if you have one

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
