# Security Policy

## Scope & One-Page Threat Model

AgentCarry (`v1.6.1` / `v1.6.x` hardening series) is a **local-first governance guardrail**, not an OS-level sandbox and not a cryptographic non-repudiation or compliance audit system.

| Threat / Attack Vector | Untrusted Source | Deterministic Control Enforced by Code | Honest Boundary (Not Guaranteed) |
| :--- | :--- | :--- | :--- |
| **Cross-project / cross-worktree bleed** | Model tool call, reused directory path, branch switch | Hard scope binding on `(project_id, clone_instance_id, worktree_instance_id, worktree_path, git_ref)`; MCP forbids `project_id`/`scope_id`/`cwd`/`actor` (`FORBIDDEN_MCP_ARG_KEYS`); mid-session drift fails closed. | Same-UID processes with direct filesystem access to `~/.agentcarry/` can still read/modify SQLite outside `ac`. |
| **Fake "done" / post-verify tampering** | Agent claiming completion without running checks or editing code/tests after green run | `ac verify` hashes HEAD, ref, staged/unstaged diffs, untracked files, submodules, lockfiles, `.agentcarry/project.toml`, and command digest; any post-verify edit covered by that fingerprint/closure fails `ac task done` with `VERIFICATION_EVIDENCE_STALE`; protected test/config paths fail closed unless explicitly approved. | Does not prevent an agent from saying "done" in plain chat without calling `ac task done`, nor cover arbitrary gitignored files outside the verification closure, nor sandbox shell commands run outside `ac`. |
| **Silent privilege escalation (policy / L1 / global hosts / Skill / forced restore)** | Non-interactive Agent/CI call attempting self-approval, host/home writes, or live DB rollback | Non-TTY calls never silently pass interactive L3 gates: queueable policy/memory actions park a 5-minute TTL `action_hash`-bound pending ticket and exit non-zero; `ac setup --apply --global`, `ac setup --uninstall --global`, and `ac restore --force` fail closed without an interactive TTY; `ac setup --apply` fails closed on user-level Skill unless explicit `--with-skill` or interactive TTY `[Y/n]` is provided. | Interactive TTY `APPROVE` / `[y/N]` prevents silent non-interactive escalation, not a malicious same-UID process allocating a PTY or typing into a user terminal. |
| **Prompt injection / MemoryTrap persistence** | Third-party repo docs, issues, handoffs, low-trust proposals | Pre-write MemoryTrap pattern quarantine; agents may only propose (`proposed`), never self-promote to active L1 or scoped L2; `ac prime` isolates dynamic tail below `TRUST_BOUNDARY_NOTICE` and labels unverified handoff prose separately from provable Git state. | `TRUST_BOUNDARY_NOTICE` and `Memory Boundary` are prompt-level cues, not model-level immunity against all prompt injections. |
| **Secret exfiltration / error echo** | Untrusted CLI flags, handoffs, memory bodies, verify command output | Multi-view (raw + cleaned + separator-preserving/ANSI-space-replaced/prefix-boundary/string-body/control-stripped views covering ESC/C1 CSI/OSC/DCS/APC, ECMA-35 ESC sequences, and zero-width/Bidi chars) high-confidence secret scanning (PEM/PGP keys, AWS, GitHub, GitLab, OpenAI/Anthropic/Groq/xAI, Stripe, PyPI, Hugging Face, SendGrid, Slack/Discord/Telegram API URLs & tokens, Google, npm, JWT, credentialed DB URLs with full-authority host validation including short/long passwords and multi-host lists) runs before persistence and error echoes; default `ac verify` projection also redacts credentialed loopback tunnel URLs and fails closed on obfuscated partial-suffix splits. | Regex scanners cannot catch arbitrary custom/unstructured passwords or opaque internal tokens; explicit `ac verify --show-output` intentionally streams raw command output to the terminal. |
| **Symlink / TOCTOU path escape** | Malicious repo symlinks, swapped directories, FIFOs | Linux `/proc/self/fd/<dirFd>` pinned directory operations + `O_NOFOLLOW \| O_NONBLOCK` + `(dev, ino, sha256)` ownership verification (captured directly at exclusive publish) before replace/remove; non-Linux canonical `realpath` + `lstat` + inode/hash checks; cross-worktree `<commonGitDir>/.ac-local-only.lock` (reclaiming only dead-PID locks, never live holders, and re-verifying lock ownership before rollback) serializes all `ac init` (normal and `--local-only`) manifest/exclude creation and rollback. | Optimistic `(dev, ino, sha256)` checks narrow concurrent external-editor races rather than providing OS-level atomic compare-and-swap; does not protect against privileged root tampering. |
| **Corrupt or tampered DB restore** | Modified backup files, stale `-wal`/`-shm`, active concurrent writers, silent downgrade | `ac restore` validates SHA-256 manifest, canonical schema/index/trigger/FK/single-project integrity, acquires `.ac-restore.lock`, refuses overwrite without `--force` (`RESTORE_TARGET_EXISTS`), requires interactive TTY confirmation on `--force` (rejecting `--force --json`), creates a verified pre-backup (`consistent_snapshot` or `raw_quarantine`), guards against concurrent writes, and rolls back on verification failure. | Default local backups under `~/.agentcarry/backups/` do not protect against disk failure or laptop loss without off-device copies. |

---

## L0–L3 Tiered Release & Approval Matrix

| Tier | Action Class | Representative Entrypoints | Default Gate | Non-Interactive / Agent Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **L0 — Read-Only** | Inspect state, prime context, audit, verify backup | `ac prime`, `ac handoff show/list`, `ac task list/show/log`, `ac memory list/show/history/search/lint`, `ac scope list`, `ac events`, `ac stats`, `ac doctor`, `ac setup` (non-TTY, without `--apply`/`--uninstall`), `ac backup verify`, MCP read tools | Read-only SQLite access (`readOnly: true`), zero prompts, secret-redacted output | Allowed directly; writes zero logical DB rows and zero repository files (SQLite WAL readers may create/touch transient `-shm`/`-wal` sidecar files under `~/.agentcarry/` to observe concurrent writers safely). |
| **L1 — Scoped Working State** | Record working progress, proposals, checkpoints, local-only binding | `ac init [--local-only]`, `ac handoff save`, `ac task claim/suspend/resume/update/cancel`, `ac memory add --propose`, `ac distill`, `ac import`, Claude checkpoint hooks (`PreCompact`/`Stop`/`SessionEnd`) | Hard-bound `(clone, worktree, branch)` scope + multi-view secret scanner + MemoryTrap quarantine + append-only `audit_events` | Allowed within bound scope; proposals stay in `proposed` (never active L1/L2); `--local-only` fails closed if `.agentcarry/` is tracked/staged, overridden by `.gitignore`, backed by an unsafe `info/exclude`, or pointed at an unignored `--home` inside the Git worktree. |
| **L2 — Repo Config, Verified Completion & Cold Restore** | Manage repo bridges/hooks, run approved acceptance checks, snapshot DB, cold restore into empty target | `ac setup --apply [--profile minimal\|repo]`, `ac setup --uninstall`, `ac export-index`, `ac verify [--isolated-worktree]`, `ac task done` (and MCP `carry_task_done`), `ac backup`, `ac restore <file>` (empty target only, without `--force`) | `ac verify` is CLI-only (never exposed as MCP shell); pre-edit backups (`0700`/`0600`); non-overwrite conflict checks; snapshot-bound verification evidence | Allowed via CLI (and `carry_task_done` MCP for verified completion); `ac task done` fails closed on missing/stale verification; `ac setup --apply` never writes user-level Skill without explicit `--with-skill` or global host configs without interactive TTY `--global`; `ac restore` without `--force` refuses existing `state.db`/sidecars. |
| **L3 — High-Risk Governance, User-Home & Forced Restore** | Approve acceptance commands/protected paths, promote/revise/retire/quarantine memory, write global host MCP or overwrite active DB (plus non-destructive user Skill opt-in) | `ac task add/set-policy --human-approved-policy`, `ac memory promote/revise/confirm/retire/quarantine`, `ac approve <code>`, `ac approvals watch [--dialog]`, `ac ui --enable-approvals`, `ac setup --apply --global` / `--uninstall --global`, `ac restore --force`; explicit non-destructive opt-in: `ac setup --apply --with-skill` | Interactive TTY confirmation (`APPROVE` / `[Y/n]` / `[y/N]`), OR out-of-band Web UI secret (`127.0.0.1` + `Host`/`Origin`/CSRF + optimistic lock), OR explicit Linux desktop dialog (`zenity` with `--default-cancel`; `kdialog` is intentionally excluded) | Interactive L3 gates fail closed on non-TTY (non-zero exit): queueable policy/memory actions park a 5-minute TTL `action_hash`-bound pending ticket; `--apply --global`, `--uninstall --global`, and `ac restore --force` reject non-TTY and `--json` before mutating state. Only the non-destructive bundled Skill write (`ac setup --apply --with-skill`, which refuses overwriting custom files) allows explicit non-interactive opt-in. |

---

## Process, Network & Platform Boundaries

| Component | Execution & Network Behavior |
| :--- | :--- |
| **AgentCarry Core** (`ac`, `ac mcp`, `ac ui`, `ac backup`, `ac restore`) | Zero telemetry and zero outbound network calls. Runs locally on **Node.js `>= 24.0.0`** (`node:sqlite`). SQLite state and backups live under `~/.agentcarry/` (or `AGENTCARRY_HOME`), while repo binding metadata lives in `.agentcarry/project.toml`, `.git/` instance identity files, and optional `<commonGitDir>/info/exclude`. |
| **User-Approved Acceptance Subprocesses** (`ac verify`) | Executes human-approved `acceptanceCommand` locally; child processes retain their own OS permissions and network behavior. Default projected output is secret-redacted (including loopback tunnel DB URLs) and bounded before persistence; `--json` omits raw `stdout`/`stderr` unless `--show-output` is explicitly passed. |
| **Native Host CLI Invocations** (`ac setup`) | Probing (`--global` preview) and opt-in global MCP registration invoke installed host binaries directly via `spawnSync(..., { shell: false })` with a **10-second timeout** (`NATIVE_CLI_TIMEOUT_MS = 10_000`); executable identity (`dev`/`ino`/`size`/`mtime`, no symlink escape) is captured before and verified after probing, and re-verified before executing any global write. |
| **Linux Desktop Approval Dialog** (`ac approvals watch [--all] --dialog`) | Invokes resolved `zenity` directly via `spawnSync(..., { shell: false })` with `--no-markup --default-cancel` (**default focus on `[Reject]`** to prevent accidental Enter approval; `kdialog` is intentionally excluded because it lacks a guaranteed default-cancel flag and parses Qt rich text). Cross-project `--all` mode re-verifies live repository scope before and after every prompt and requires a real controlling TTY. macOS and Windows fall back to CLI (`ac approve <code>` / `ac approvals watch`) or local Web UI (`ac ui --enable-approvals`). |
| **Optional Evaluation Harness** (`evals/agent-bench/`) | Out-of-repo benchmark tooling only; sends external LLM HTTP requests solely when explicitly invoked by the user with configured provider credentials. |

### Platform & Windows ConPTY Boundaries

- **File Permissions**: Newly created backup/state directories under `~/.agentcarry/` use `0700` and backup/DB/backup-manifest files use `0600` on POSIX (Linux/macOS); repository `.agentcarry/project.toml` manifests use `0644`; Windows relies on NTFS user-profile ACLs.
- **Directory Pinning**: Linux uses `/proc/self/fd/<dirFd>` kernel-pinned directory descriptors for path-safe reads, exclusive publishes, optimistic-checked replacements, and removals; macOS and Windows use canonical `realpath` + `lstat` + `(dev, ino, sha256)` verification fallback.
- **Windows ConPTY & Terminal Input**:
  - POSIX-specific `/dev/tty` and `script`/PTY tests are POSIX-only; on Windows ConPTY, terminal line-editing, TTY detection (`isatty`), and `cmd.exe /d /s /c` acceptance-command quoting differ from POSIX `/bin/sh -c`.
  - Non-TTY / piped invocations fail closed uniformly across Linux, macOS, and Windows.
  - When a Windows environment lacks a clean interactive console for `ac approve` or `ac task set-policy`, use the local-only Web console (`ac ui --enable-approvals` with its terminal-printed out-of-band secret).

---

## Host Setup, Zero-Pollution Local Mode & Global Boundaries

- **Preview-first & non-TTY read-only**: In non-interactive or `--json` mode (without `--apply`/`--uninstall`), `ac setup` is read-only and prints full target paths tagged `[git-tracked]` or `[local-only]` along with reversible uninstall notes and the resolved state home directory. Bare interactive TTY `ac setup` previews the plan and applies only after explicit `[y/N]` confirmation (default `N`).
- **Zero-pollution local mode (`ac init --local-only` / `ac setup --apply --profile minimal`)**:
  - Serializes all `ac init` runs (both normal and `--local-only`) via `<commonGitDir>/.ac-local-only.lock` (with dead-PID stale-lock recovery) and writes a managed `/.agentcarry/` block into `<commonGitDir>/info/exclude` (supporting main repos and linked `git worktree`s) so `git status --porcelain` stays empty while all core flows (including `ac verify` manifest tamper detection via `manifestDigest`) stay active.
  - Pre-validates `<commonGitDir>/info/exclude` before every `git check-ignore` path (rejecting symlinks, FIFOs, NUL/non-UTF-8, and oversized files before spawning Git), rejects tracked/staged `.agentcarry/` (`LOCAL_ONLY_TRACKED_CONFLICT`), rejects `.gitignore` negation overrides (`LOCAL_ONLY_EXCLUDE_OVERRIDDEN`, rolling back under the shared lock with direct publish-identity checks), and rejects `--home` inside any Git worktree (including a linked worktree pointing at the main worktree) unless the full state directory (real `state.db`, `-wal`/`-shm`/`-journal` sidecars, and backups) is ignored and untracked (`LOCAL_ONLY_HOME_IN_WORKTREE`).
  - `--profile minimal` skips `AGENTS.md` and all repo-local host configs (enforced in both planning and `applySetup` execution); `--profile repo` (default) applies full repository bridges/configs.
- **Shared Skill boundary (`~/.agents/skills/agentcarry/SKILL.md`)**: Interactive TTY previews the `[local-only]` path and asks `[Y/n]` (stopping without writing if new non-skill repo actions appear during confirmation); non-interactive / `--json` / SDK calls skip writing user-home files (`manual_required`) unless `--with-skill` (`skillWriteApproved: true`) is explicitly passed.
- **Opt-in global MCP configuration (`ac setup --apply --global` / `--uninstall --global`)**:
  - Automatic global MCP writes are restricted to **7 audited hosts**: `codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, and `github-copilot` (`grok-build` remains probe-only `manual_only`).
  - Requires interactive TTY confirmation bound to the exact inspected plan (`approvedPlan` binding intent, profile, explicit hosts, options, full action signature including write-content SHA-256 / expected snapshots / binary identity, live Git state, and live re-derivation parity for file writes); non-TTY `--apply --global` and `--uninstall --global` fail closed before probing external host CLIs (read-only `--global` preview may probe installed host CLIs).
  - Refuses unbacked automatic modification if host config redirection env vars (`CODEX_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `GEMINI_CLI_HOME`, `PI_CODING_AGENT_DIR`, `CLAUDE_CONFIG_DIR`, `COPILOT_HOME`, `GROK_HOME`, or non-default `XDG_CONFIG_HOME`) redirect outside expected home directories.

---

## MCP, Local Web UI & Backup/Restore Boundaries

- **Strictly Scope-Bound MCP (`ac mcp`)**: Exposes 7 focused tools (`additionalProperties: false`), rejects `FORBIDDEN_MCP_ARG_KEYS`, fails closed on mid-session Git ref/worktree drift, and enters explicit read-only **Standby mode (`SCOPE_UNINITIALIZED`)** outside an initialized repo.
- **Local-Only Web UI (`ac ui`)**: Binds strictly to `127.0.0.1` (default port `47890`). Read endpoints are strictly read-only. Opt-in `--enable-approvals` covers both Task policies and Memory approvals via diff cards + buttons (no browser `prompt()`), enforcing an out-of-band terminal secret (never embedded in HTML/JS), strict `Host`/`Origin`/CSRF checks, and optimistic `revision` + `content_hash` / `action_hash` locks.
- **Consistent Backup & Safe Restore (`ac backup` / `ac restore`)**:
  - `ac backup` uses Node 24 `node:sqlite` online backup + SHA-256 manifest, refusing paths inside any Git working tree or across symlinks.
  - `ac restore` verifies manifest SHA-256 + canonical `CORE_MIGRATIONS` table/index/trigger/FK/single-project integrity, acquires `.ac-restore.lock`, refuses overwriting existing `state.db`/sidecars without `--force` (`RESTORE_TARGET_EXISTS`), requires interactive TTY confirmation on `--force` (and `forceApproved: true` in SDK; `--force --json` rejected), creates a verified pre-backup (`consistent_snapshot` or `raw_quarantine`) before atomic replacement, and performs ownership-verified rollback on post-swap verification failure. See [docs/offline-backup-restore.md](docs/offline-backup-restore.md) for manual recovery procedures.
- **OS Sandbox Boundary & Read-Only Repo Compatibility (C21)**: AgentCarry is a deterministic continuity and governance guardrail, **not** an OS-level process sandbox. It is compatible with running inside an external sandbox (such as a container or Linux `bwrap`) where the repository checkout is mounted read-only and `AGENTCARRY_HOME` points to a separate writable directory (read-only commands such as `ac prime`, `ac events`, `ac stats`, and `ac doctor` never write into the repository tree).
- **Runtime Probe Allowlist & Shared Snapshot Digest (C28)**: Optional `verify_runtime_probes` in `.agentcarry/project.toml` is restricted to a fixed 14-tool allowlist executed with `shell: false` (`node`, `npm`, `pnpm`, `yarn`, `bun`, `deno`, `python`, `python3`, `uv`, `go`, `rustc`, `cargo`, `ruby`, `java`). Both `ac task done` and `ac provenance trailer` call `computeWorktreeContentSnapshot()`—including those allowlisted runtime probes—because `runtimeDigests` participate in `contentTreeDigest` verification parity; splitting them would cause version-bound completion checks to fail closed.

---

## Supported Versions

| Version | Runtime Requirement | Supported |
| :--- | :--- | :--- |
| `1.x` (`v1.5.0` / `v1.6.x`) | Node.js `>= 24.0.0` (`node:sqlite`) | Yes |
| `< 1.0.0` | — | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** on this repository (`Security` → `Advisories` → `Report a vulnerability`).

Please include:
- A clear description of the issue and affected command/entrypoint (`ac`, `ac mcp`, `ac ui`, `ac setup`, `ac backup`, `ac restore`, etc.)
- Minimal reproduction steps (using synthetic/redacted fixtures—never include real secrets)
- Impact assessment and suggested fix if you have one

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
