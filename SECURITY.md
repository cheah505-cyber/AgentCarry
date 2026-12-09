# Security Policy

## Scope & Honest Security Model

AgentCarry is a **local-first governance guardrail**, not an OS-level sandbox:
- It enforces deterministic checks across its controlled CLI (`ac`), stdio MCP (`ac mcp`), and local Web UI (`ac ui`) entrypoints (scope isolation, pre-write secret scanning, MemoryTrap quarantine, human terminal `APPROVE` gates, and snapshot-bound verification).
- It does **not** claim to sandbox arbitrary same-UID shell commands executed outside AgentCarry.
- All state is stored locally under `~/.agentcarry/`. AgentCarry itself collects zero telemetry and makes zero outbound network calls (user-approved acceptance commands executed via `ac verify` keep their own network behavior). `ac ui` binds strictly to `127.0.0.1` (reads are unauthenticated; write actions are opt-in via `--enable-approvals` and require a terminal-only startup secret plus `Host`/`Origin` and revision-lock checks).

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` | Yes |
| `< 1.0.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** on this repository (`Security` → `Advisories` → `Report a vulnerability`).

Please include:
- A clear description of the issue and affected command/entrypoint (`ac`, `ac mcp`, `ac ui`, etc.)
- Minimal reproduction steps (using synthetic/redacted fixtures—never include real secrets)
- Impact assessment and suggested fix if you have one

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
