# AgentCarry v1.6.0 M1 Audit Signoff Card — B2 Async Approval Ticket Queue

- **Date**: 2026-12-23
- **Milestone**: v1.6.0 M1 (Decision 2: B2 Async Approval Queue + CLI + Local Web UI + Linux `zenity` Dialog)
- **Audited Range**: `fb5677a..HEAD` (Schema v8 -> v9)
- **Implementation**: DeepSeek (initial M1 + R2 fixes) + Lead Brain (R2/R3 security & edge-case closure)
- **Independent Blind Auditors**: DeepSeek V4.1 Flash (`R3 PASS`, 8/8 closed, 0 regressions) + GPT-6.3 Astra (R1/R2/R3 closure verified across all ticket/DB/CLI/Web security items, 0 regressions)

## 1. Delivered Scope
- **Schema v9 (`src/core/db/migrations.ts`, `src/core/db/approval-repo.ts`)**:
  - 12-step `audit_events` table rebuild adding `'approval'` entity type with append-only triggers preserved, plus `approval_requests` table.
  - 5-minute default TTL (max 15m), unambiguous 6-char short code (`SHORT_CODE_RE` excluding `I/O/0/1`), canonical SHA-256 `action_hash` bound to `{ projectId, scopeId, action, payloadJson }`, CAS transitions (`pending -> approved -> consumed` / `pending -> rejected`), single-transaction business execution with full rollback on failure/quarantine.
- **CLI (`ac approve`, `ac approvals list|show|reject|watch [--dialog]`)**:
  - Non-interactive `--human-approved-policy` writes park a `pending` ticket and exit non-zero (fail-closed, never self-approving).
  - Real controlling TTY enforced (`hasControllingTty`, POSIX `/dev/tty` required) for `ac approve`, `ac approvals watch`, and `ac ui --enable-approvals`.
  - Optional Linux desktop confirmation via `zenity` only (`--no-markup --default-cancel`, `shell: false`, `statSync().isFile()` check, fail-closed on timeout/signal/error/overflow; `kdialog` intentionally excluded).
- **Local Web Governance Console (`src/ui/server.ts`, `src/ui/html.ts`)**:
  - Pending Approvals Queue rendered alongside Memory Proposals in the existing single read-only snapshot (`GET /api/projects/:id`), zero browser `prompt()`/`alert()` dialogs, inline confirmation modal with `confirmed: true`, exact `application/json`, strict same-origin `Origin === http://${Host}`, per-session CSRF token, and out-of-band `approvalSecret` written directly to `/dev/tty` on POSIX.

## 2. Key Security Hardening Closed Across R1–R3 Audits
1. **Single-Source Canonical Display & Strict Payload Whitelist**: `createApprovalRequest` derives `details_json` exclusively from validated payload + authoritative bound scope + target memory entry (`target_body`/`target_title`/`target_tier`/`target_origin_why`/`target_trigger_cond`/`target_path_glob`); `ALLOWED_PAYLOAD_KEYS` rejects extra unknown keys; `resolveApprovalRequest` verifies exact raw SQLite `details_json` string equality and recomputes `actionHash` inside `BEGIN IMMEDIATE`.
2. **Lossless Control/OSC Display**: Terminal & approval display uses `escapeVisibleControlChars` so OSC/ANSI sequences cannot hide or erase text while emitting zero raw ESC bytes.
3. **Compile-Time Exhaustive Secret Redaction & Fail-Closed Approve Gate**:
   - `approvalRecordContainsSecret` scans all columns + deobfuscated/escaped variants + recursive pre-truncation payload.
   - `redactApprovalRecordForRead` constructs all 26 fields explicitly (no `...record` spread), redacting all free-text/metadata columns unconditionally and every identifier/hash/state/timestamp column when tainted.
   - `resolveApprovalRequest` refuses `approve` on secret-tainted tickets (`SecurityGateError("SECRET_DETECTED")`, HTTP `403`), allowing only `reject` (with redacted audit snapshots and redacted CLI/HTTP responses); Web UI flags `secretRedacted` and hides/blocks the Approve button.
   - All approval error paths redact `shortCode`/`expiresAt`/`requestId`, and Web POST catch applies `scanTextForSecrets` defense-in-depth.
4. **Live Scope Binding & Zero TOCTOU Re-export**: Both CLI (`reexportIndexAfterMemoryAction`) and Web (`reexportProjectIndexForTarget`, required `expectedProjectId`) verify live `resolveBoundScope` on the ticket's target worktree, pass `boundScope: liveBound` directly into `exportProjectIndex` (eliminating duplicate resolution), and converge drifted/unregistered branch errors to `scope_binding_drifted`.
5. **MemoryTrap Rollback & Revision Fidelity**: `memory.add.l1_active` throws `SecurityGateError("MEMORY_TRAP_QUARANTINED")` on quarantined result so the ticket transaction rolls back cleanly; `task.set_policy` tracks `explicitExpectedRevision` so explicit conflicts are never masked by idempotency replay; `audit_events` `contentHash` aligns across `approved -> consumed` and `rejected`.

## 3. Verification Evidence (Pre-Commit)
- `npm run typecheck`: PASS
- `npm test`: **200 / 200 PASS** (0 fail, 0 skipped; `test/v160-m1-approval-queue.test.ts` 20/20 PASS)
- `npm run evals`: **6 / 6 PASS** (`staticPrefixSha256` 100% stable, 835 tokens, 19.2% saved)
- `npm run test:eval-gates`: **10 / 10 PASS** (`agent-bench` + `dogfood`)
- `git diff --check`: PASS

## 4. Next Milestone
- **M2**: Deterministic Interrupt Recovery (`ac prime` strictly read-only dynamic tail recovery block + content-fingerprint/recreated-branch `STALE` detection + `ac task list --all-refs` + deterministic checkpoints & Claude Code `PreCompact`/`Stop`/`SessionEnd` auto-hibernate).
