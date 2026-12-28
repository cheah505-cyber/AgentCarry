import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  AgentCarryStore,
  ScopeNotInitializedError,
  approvalRecordContainsSecret,
  escapeVisibleControlChars,
  exportProjectIndex,
  getProjectIndexRelativePath,
  openNodeSqliteAdapter,
  readExistingManifest,
  redactApprovalRecordForRead,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveProjectDbPath,
  runMigrations,
  type ApprovalExecutionResult,
  type ApprovalRequestRecord,
  type ApprovalResolutionResult,
  type BoundScopeResolution,
  type ProjectRecord,
  type ScopeRecord,
} from "../../core/index.js";
import { sanitizeTerminalInline, scanFieldsForSecrets } from "../../security/index.js";
import {
  buildDialogArgs,
  buildDialogText,
  defaultDialogRunner,
  detectDialogBackend,
  evaluateDialogResult,
  readDialogEnvironment,
  type DialogProjectContext,
} from "../approval-dialog.js";
import {
  emitInvalidArgsError,
  hasControllingTty,
  parsePositiveIntFlag,
  readInteractiveTtyLine,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sleepSyncMs,
  type CliIo,
} from "../shared.js";

const APPROVALS_HELP_TEXT = `Usage:
  ac approve <codeOrId> [--cwd <path>] [--home <path>] [--json]
  ac approvals list [--all] [--json] [--cwd <path>] [--home <path>]
  ac approvals show <codeOrId> [--json] [--cwd <path>] [--home <path>]
  ac approvals approve <codeOrId> [--cwd <path>] [--home <path>] [--json]
  ac approvals reject <codeOrId> [--reason <text>] [--cwd <path>] [--home <path>] [--json]
  ac approvals watch [--all] [--dialog] [--interval-ms <n>] [--max-per-poll <n>] [--cwd <path>] [--home <path>]
  ac approvals wait <requestId> [--timeout-sec <n>] [--interval-ms <n>] [--action-hash <sha256>] [--cwd <path>] [--home <path>] [--json]

Resolve human-approval tickets parked by non-interactive callers
("--human-approved-policy" without a TTY). One pending queue is shared by the CLI,
"ac approvals watch [--all] --dialog" (desktop/terminal helper), and
"ac ui --enable-approvals" (cross-project aggregated console on 127.0.0.1; supports
SSH port forwarding via "ssh -L 47890:127.0.0.1:47890 <host>" and Windows ConPTY).

Subcommands:
  list                 Read-only. Pending tickets by default; --all includes resolved ones.
  show                 Read-only card for one ticket (6-char code or full apr_ id).
  approve              Must run in a real interactive terminal. Shows the exact bound
                       action_hash/revision, asks [y/N] (default N), then atomically
                       executes and marks the ticket consumed. Empty input declines.
  reject               Must run in a real interactive terminal ([y/N], default N).
  watch                Must run in a real interactive terminal. Default watches the single
                       bound project; --all watches all registered projects under AGENTCARRY_HOME
                       (re-binding & verifying each ticket's canonical project root before resolve).
                       Polls for new pending tickets; prompts [y] Approve / [r] Reject / [s] Skip.
                       --dialog: Linux zenity popup (--no-markup --default-cancel, focus Reject);
                       falls back to terminal prompts when no desktop session/binary exists.
                       --max-per-poll: cap prompts per poll cycle (1..32, default 5) to prevent floods.
  wait                 Strictly read-only bounded poll for a full "apr_..." request ID
                       (default --timeout-sec 20, max 60; --interval-ms 100..5000, default 500).
                       Never re-executes write commands or mutates SQLite rows.
                       Exit codes: 0=completed (consumed), 1=error/mismatch/unverified,
                       2=invalid args, 3=timeout (still pending; timeout !== cancellation),
                       4=rejected, 5=expired.
                       With --json, exit 1 returns waitOutcome="error" and no ticket details.
                       On exit 0, read execution and continue the required verification steps.

Exit status is non-zero whenever nothing was approved or executed.
`;

const DEFAULT_WATCH_INTERVAL_MS = 2000;
const MIN_WATCH_INTERVAL_MS = 250;
const MAX_WATCH_INTERVAL_MS = 60_000;
const DEFAULT_WATCH_MAX_PER_POLL = 5;
const MIN_WATCH_MAX_PER_POLL = 1;
const MAX_WATCH_MAX_PER_POLL = 32;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const DEFAULT_WAIT_TIMEOUT_SEC = 20;
const MIN_WAIT_TIMEOUT_SEC = 1;
const MAX_WAIT_TIMEOUT_SEC = 60;
const DEFAULT_WAIT_INTERVAL_MS = 500;
const MIN_WAIT_INTERVAL_MS = 100;
const MAX_WAIT_INTERVAL_MS = 5000;
const FULL_APPROVAL_REQUEST_ID_RE = /^apr_[A-Za-z0-9._:-]{1,120}$/;
const ACTION_HASH_HEX_RE = /^[0-9a-f]{64}$/;
const APPROVE_ACTOR_ID = "human:local";

type WatchDecision = "approve" | "reject" | "skip";
type ApprovalWaitResult =
  | { readonly outcome: "error"; readonly requestId: string; readonly json: true }
  | {
      readonly outcome: "completed" | "timeout" | "rejected" | "expired";
      readonly json: boolean;
      readonly record: ApprovalRequestRecord;
      readonly execution: ApprovalExecutionResult | null;
    };

const UNSAFE_JSON_CHAR_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Escapes Bidi/control characters as literal JSON \uXXXX escapes (semantics unchanged). */
function stringifySafeJson(value: unknown, space?: number): string {
  return JSON.stringify(value, null, space).replace(
    UNSAFE_JSON_CHAR_RE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function parsePayloadRoot(record: ApprovalRequestRecord): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(record.payloadJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function describeError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = sanitizeCliErrorMessage(error instanceof Error ? error.message : String(error));
  return typeof code === "string" ? `${code}: ${message}` : message;
}

function formatRemaining(record: ApprovalRequestRecord, now: Date): string {
  const msLeft = Date.parse(record.expiresAt) - now.getTime();
  if (msLeft <= 0) {
    return "expired";
  }
  const secondsLeft = Math.ceil(msLeft / 1000);
  return `in ${Math.floor(secondsLeft / 60)}m ${secondsLeft % 60}s`;
}

function recordContainsSecret(record: ApprovalRequestRecord): boolean {
  return approvalRecordContainsSecret(record);
}

export function renderApprovalCard(
  record: ApprovalRequestRecord,
  now: Date = new Date(),
  projectContext?: DialogProjectContext,
): string {
  const projectHeader = projectContext
    ? `[Project: ${escapeVisibleControlChars(projectContext.slug)} | ${escapeVisibleControlChars(projectContext.canonicalRootPath)}]\n`
    : "";
  if (recordContainsSecret(record)) {
    const safe = redactApprovalRecordForRead(record);
    return [
      `${projectHeader}[AgentCarry Approval] ${escapeVisibleControlChars(safe.action)}  code=${escapeVisibleControlChars(safe.shortCode)}  expires: ${formatRemaining(safe, now)}`,
      "  [REDACTED: secret-like content detected in ticket — refusing to display or approve]",
      `  action_hash=${safe.actionHash.slice(0, 12)}  revision=${safe.revision}`,
    ].join("\n");
  }
  return [
    `${projectHeader}[AgentCarry Approval] ${escapeVisibleControlChars(record.action)}  code=${escapeVisibleControlChars(record.shortCode)}  expires: ${formatRemaining(record, now)}`,
    "  [BOUND EXECUTABLE EFFECT]",
    ...record.details.map((line) => `  - ${escapeVisibleControlChars(line)}`),
    `  [UNTRUSTED AGENT SUMMARY] ${escapeVisibleControlChars(record.summary)}`,
    `  action_hash=${record.actionHash.slice(0, 12)}  revision=${record.revision}  requested_by=${escapeVisibleControlChars(
      `${record.requestedByActorType}:${record.requestedByActorId}`,
    )}`,
  ].join("\n");
}

function publicView(record: ApprovalRequestRecord): Record<string, unknown> {
  const safe = redactApprovalRecordForRead(record);
  let payload: unknown = null;
  try {
    payload = JSON.parse(safe.payloadJson);
  } catch {
    payload = safe.payloadJson;
  }
  return { ...safe, payload };
}

function openWritableApprovalStore(bound: BoundScopeResolution): {
  readonly db: ReturnType<typeof openNodeSqliteAdapter>;
  readonly store: AgentCarryStore;
} {
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    return { db, store: new AgentCarryStore(db) };
  } catch (error) {
    db.close();
    throw error;
  }
}

function safeEchoUntrustedArg(raw: string): string {
  const withoutIdPrefix = raw.replace(/^[A-Za-z0-9]{1,16}[_:-]/, "");
  if (scanFieldsForSecrets({ arg: raw, withoutIdPrefix }).length > 0) {
    return "[REDACTED]";
  }
  return sanitizeTerminalInline(raw.slice(0, 128));
}

function readTicket(
  bound: BoundScopeResolution,
  idOrShortCode: string,
  now: Date,
): ApprovalRequestRecord | undefined {
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    return new AgentCarryStore(db).getApprovalRequest(bound.projectId, idOrShortCode, now);
  } finally {
    db.close();
  }
}

function readTicketWithExecution(
  bound: BoundScopeResolution,
  idOrShortCode: string,
  now: Date,
): { readonly record: ApprovalRequestRecord; readonly execution: ApprovalExecutionResult | null } | undefined {
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const record = store.getApprovalRequest(bound.projectId, idOrShortCode, now);
    if (!record) {
      return undefined;
    }
    const execution =
      record.effectiveState === "consumed"
        ? store.getConsumedApprovalExecution(bound.projectId, record.requestId, now)
        : null;
    return { record, execution };
  } finally {
    db.close();
  }
}

function listTickets(bound: BoundScopeResolution, all: boolean, now: Date): ApprovalRequestRecord[] {
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    return new AgentCarryStore(db).listApprovalRequests(bound.projectId, { all, now });
  } finally {
    db.close();
  }
}

function resolveBoundScopeForCli(
  args: { readonly cwd?: string; readonly homeDir?: string },
  io: CliIo,
  commandLabel: string,
): BoundScopeResolution | null {
  try {
    return resolveBoundScope({
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      ...(args.homeDir !== undefined ? { homeDir: args.homeDir } : {}),
    });
  } catch (error) {
    io.stderr(`${commandLabel} failed: ${describeError(error)}\n`);
    return null;
  }
}

function resolveTicket(args: {
  readonly bound: BoundScopeResolution;
  readonly record: ApprovalRequestRecord;
  readonly decision: "approve" | "reject";
  readonly io: CliIo;
  readonly resolvedVia: string;
  readonly note?: string;
}): { readonly ok: true; readonly result: ApprovalResolutionResult } | {
  readonly ok: false;
  readonly message: string;
} {
  const { db, store } = openWritableApprovalStore(args.bound);
  try {
    const result = store.resolveApprovalRequest({
      projectId: args.bound.projectId,
      idOrShortCode: args.record.requestId,
      expectedRevision: args.record.revision,
      actionHash: args.record.actionHash,
      decision: args.decision,
      actor: {
        actorType: "human",
        actorId: APPROVE_ACTOR_ID,
        sourceOrigin: args.resolvedVia,
      },
      resolvedVia: args.resolvedVia,
      ...(args.note !== undefined ? { note: args.note } : {}),
    });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, message: describeError(error) };
  } finally {
    db.close();
  }
}

function resolveTicketTargetScope(
  bound: BoundScopeResolution,
  targetScopeId: string | null,
): ScopeRecord | undefined {
  if (!targetScopeId) {
    return undefined;
  }
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    return new AgentCarryStore(db)
      .listScopes(bound.projectId)
      .find((s) => s.scopeId === targetScopeId);
  } finally {
    db.close();
  }
}

/**
 * Mirrors the direct CLI workflows: honors the ticket's tri-state reexportIndex semantics
 * strictly on the ticket's own bound target worktree (never on an unrelated approver worktree).
 */
function reexportIndexAfterMemoryAction(
  bound: BoundScopeResolution,
  targetScopeId: string | null,
  io: CliIo,
  homeDir: string | undefined,
  reexportIndex: boolean | undefined,
): void {
  if (reexportIndex === false) {
    return;
  }
  const targetScope = resolveTicketTargetScope(bound, targetScopeId);
  if (!targetScope || !existsSync(targetScope.worktreePath)) {
    io.stderr(
      `Warning: skipped ${getProjectIndexRelativePath()} re-export (ticket target scope/worktree unavailable).\n`,
    );
    return;
  }
  let liveTarget: BoundScopeResolution;
  try {
    liveTarget = resolveBoundScope({
      cwd: targetScope.worktreePath,
      ...(homeDir !== undefined ? { homeDir } : {}),
    });
    if (liveTarget.projectId !== bound.projectId || liveTarget.scopeId !== targetScope.scopeId) {
      io.stderr(
        `Warning: skipped ${getProjectIndexRelativePath()} re-export (target worktree binding drifted).\n`,
      );
      return;
    }
  } catch (error) {
    io.stderr(
      `Warning: skipped ${getProjectIndexRelativePath()} re-export (${describeError(error)}).\n`,
    );
    return;
  }
  const indexPath = join(targetScope.worktreePath, getProjectIndexRelativePath());
  if (reexportIndex !== true && !existsSync(indexPath)) {
    return;
  }
  try {
    exportProjectIndex({ boundScope: liveTarget });
    io.stderr(`Re-exported ${getProjectIndexRelativePath()}.\n`);
  } catch (error) {
    io.stderr(`Warning: PROJECT_INDEX.md re-export failed: ${describeError(error)}\n`);
  }
}

function reportResolution(args: {
  readonly io: CliIo;
  readonly json: boolean;
  readonly result: ApprovalResolutionResult;
  readonly bound: BoundScopeResolution;
  readonly homeDir: string | undefined;
}): number {
  const { result, io } = args;
  const safeRecord = redactApprovalRecordForRead(result.record);
  if (args.json) {
    io.stdout(
      `${stringifySafeJson({ ticket: publicView(result.record), result: { ...result, record: safeRecord } }, 2)}\n`,
    );
  } else {
    const exec = result.execution;
    io.stdout(
      result.decision === "approve" && exec
        ? `Approved ${safeRecord.shortCode} -> ${safeRecord.action}: ${exec.kind} ${exec.entityId} (rev=${exec.revision}); ticket consumed.\n`
        : `Rejected ${safeRecord.shortCode} -> ${safeRecord.action}; ticket marked rejected.\n`,
    );
  }
  const exec = result.execution;
  if (
    exec?.kind === "memory" &&
    (result.record.action === "memory.quarantine.l1_active" ||
      result.record.action === "memory.retire.active")
  ) {
    const payload = parsePayloadRoot(result.record);
    const rawReexport = payload?.reexportIndex;
    const reexportIndex = typeof rawReexport === "boolean" ? rawReexport : undefined;
    reexportIndexAfterMemoryAction(
      args.bound,
      result.record.scopeId,
      io,
      args.homeDir,
      reexportIndex,
    );
  }
  return 0;
}

function nonPendingExit(record: ApprovalRequestRecord, commandLabel: string, io: CliIo): number {
  const safe = redactApprovalRecordForRead(record);
  const state = safe.effectiveState === "expired" ? "EXPIRED" : "ALREADY_RESOLVED";
  io.stderr(
    `APPROVAL_${state}: ${commandLabel} cannot touch ticket ${safe.shortCode} (state=${safe.effectiveState}, resolved_via=${safe.resolvedVia ?? "n/a"}).\n`,
  );
  return 1;
}

function isYes(answer: string | null | undefined): boolean {
  const normalized = (answer ?? "").trim().toLowerCase();
  return normalized === "y" || normalized === "yes";
}

/** Maps parsed `--cwd` / `--home` flags onto the scope resolver's `cwd` / `homeDir` inputs. */
function cliScopeArgs(values: Record<string, unknown>): { readonly cwd?: string; readonly homeDir?: string } {
  return {
    ...(typeof values.cwd === "string" ? { cwd: values.cwd } : {}),
    ...(typeof values.home === "string" ? { homeDir: values.home } : {}),
  };
}

function runApproveFlow(args: {
  readonly codeOrId: string;
  readonly io: CliIo;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly json: boolean;
}): number {
  const io = args.io;
  // Hard fail-closed gate FIRST: a non-interactive process must never learn ticket details or self-approve.
  if (!hasControllingTty(io)) {
    io.stderr(
      `APPROVE_REQUIRES_TTY: "ac approve" must run in a real interactive terminal; non-interactive callers cannot self-approve (${sanitizeTerminalInline(
        args.codeOrId,
      )}). Approve from your terminal, "ac approvals watch --dialog", or "ac ui --enable-approvals".\n`,
    );
    return 1;
  }
  const bound = resolveBoundScopeForCli(args, io, "ac approve");
  if (!bound) {
    return 1;
  }
  const now = new Date();
  const record = readTicket(bound, args.codeOrId, now);
  if (!record) {
    io.stderr(`APPROVAL_NOT_FOUND: no approval ticket "${sanitizeTerminalInline(args.codeOrId)}" in project ${bound.slug}.\n`);
    return 1;
  }
  if (record.effectiveState !== "pending") {
    return nonPendingExit(record, "ac approve", io);
  }
  if (recordContainsSecret(record)) {
    const safe = redactApprovalRecordForRead(record);
    io.stderr(
      `SECRET_DETECTED: refusing to display or approve ticket ${safe.shortCode} because it contains secret-like content.\n`,
    );
    return 1;
  }
  io.stderr(`${renderApprovalCard(record, now)}\n`);
  const answer = readInteractiveTtyLine("Approve and execute now? [y/N]: ", io);
  if (!isYes(answer)) {
    io.stderr("Declined: nothing was executed (ticket stays pending until it expires).\n");
    return 1;
  }
  const outcome = resolveTicket({ bound, record, decision: "approve", io, resolvedVia: "cli:approve" });
  if (!outcome.ok) {
    io.stderr(`ac approve failed: ${outcome.message}\n`);
    return 1;
  }
  return reportResolution({ io, json: args.json, result: outcome.result, bound, homeDir: args.homeDir });
}

function runRejectFlow(args: {
  readonly codeOrId: string;
  readonly reason?: string;
  readonly io: CliIo;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly json: boolean;
}): number {
  const io = args.io;
  if (!hasControllingTty(io)) {
    io.stderr(
      `APPROVAL_REJECT_REQUIRES_TTY: "ac approvals reject" must run in a real interactive terminal (${sanitizeTerminalInline(
        args.codeOrId,
      )}). Use "ac ui --enable-approvals" to reject from the browser.\n`,
    );
    return 1;
  }
  const bound = resolveBoundScopeForCli(args, io, "ac approvals reject");
  if (!bound) {
    return 1;
  }
  const now = new Date();
  const record = readTicket(bound, args.codeOrId, now);
  if (!record) {
    io.stderr(`APPROVAL_NOT_FOUND: no approval ticket "${sanitizeTerminalInline(args.codeOrId)}" in project ${bound.slug}.\n`);
    return 1;
  }
  if (record.effectiveState !== "pending") {
    return nonPendingExit(record, "ac approvals reject", io);
  }
  io.stderr(`${renderApprovalCard(record, now)}\n`);
  const answer = readInteractiveTtyLine("Reject this request? [y/N]: ", io);
  if (!isYes(answer)) {
    io.stderr("Cancelled: nothing was changed.\n");
    return 1;
  }
  const outcome = resolveTicket({
    bound,
    record,
    decision: "reject",
    io,
    resolvedVia: "cli:approvals:reject",
    ...(args.reason !== undefined ? { note: args.reason } : {}),
  });
  if (!outcome.ok) {
    io.stderr(`ac approvals reject failed: ${outcome.message}\n`);
    return 1;
  }
  return reportResolution({ io, json: args.json, result: outcome.result, bound, homeDir: args.homeDir });
}

function promptWatchDecision(
  record: ApprovalRequestRecord,
  io: CliIo,
  now: Date,
  projectContext?: DialogProjectContext,
): WatchDecision {
  io.stderr(`\n${renderApprovalCard(record, now, projectContext)}\n`);
  const answer = (readInteractiveTtyLine("[y] Approve / [r] Reject / [s] Skip (default: Skip): ", io) ?? "")
    .trim()
    .toLowerCase();
  if (answer === "y" || answer === "yes") {
    return "approve";
  }
  if (answer === "r" || answer === "n" || answer === "no") {
    return "reject";
  }
  return "skip";
}

interface DiscoveredWatchTicket {
  readonly project: ProjectRecord;
  readonly record: ApprovalRequestRecord;
}

function discoverPendingTicketsAcrossProjects(
  homeDir: string | undefined,
  now: Date,
): DiscoveredWatchTicket[] {
  const acHome = resolveAgentCarryHome(homeDir);
  const projectsRoot = join(acHome, "projects");
  if (!existsSync(projectsRoot)) {
    return [];
  }
  let entries;
  try {
    entries = readdirSync(projectsRoot, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  } catch {
    return [];
  }
  const discovered: DiscoveredWatchTicket[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !SAFE_PROJECT_ID_RE.test(entry.name)) {
      continue;
    }
    let db: ReturnType<typeof openNodeSqliteAdapter> | null = null;
    try {
      const dbPath = resolveProjectDbPath(entry.name, homeDir);
      if (!existsSync(dbPath)) {
        continue;
      }
      db = openNodeSqliteAdapter(dbPath, { readOnly: true });
      const store = new AgentCarryStore(db);
      const project = store.getProject(entry.name);
      if (!project) {
        continue;
      }
      const pending = store
        .listApprovalRequests(project.projectId, { all: false, now })
        .filter((record) => record.effectiveState === "pending");
      for (const record of pending) {
        discovered.push({ project, record });
      }
    } catch {
      // Isolate unreadable, pre-v9, symlinked, or corrupted project databases cleanly.
    } finally {
      db?.close();
    }
  }
  return discovered;
}

function rebindAndVerifyProjectScope(args: {
  readonly project: ProjectRecord;
  readonly record: ApprovalRequestRecord;
  readonly homeDir?: string;
}):
  | { readonly ok: true; readonly bound: BoundScopeResolution }
  | { readonly ok: false; readonly kind: "mismatch" | "transient"; readonly reason: string } {
  try {
    const liveBound = resolveBoundScope({
      cwd: args.project.canonicalRootPath,
      ...(args.homeDir !== undefined ? { homeDir: args.homeDir } : {}),
    });
    if (liveBound.projectId !== args.project.projectId || liveBound.projectId !== args.record.projectId) {
      return {
        ok: false,
        kind: "mismatch",
        reason: `APPROVAL_SCOPE_MISMATCH: live repository at "${sanitizeTerminalInline(args.project.canonicalRootPath)}" does not match ticket project "${args.record.projectId}"`,
      };
    }
    return { ok: true, bound: liveBound };
  } catch (error) {
    if (error instanceof ScopeNotInitializedError) {
      // Distinguish a tampered/replaced project_id in the live manifest (deterministic mismatch)
      // from transient scope unavailability (e.g. manifest momentarily absent during git checkout).
      try {
        const liveManifest = readExistingManifest(args.project.canonicalRootPath);
        if (
          liveManifest &&
          (liveManifest.manifest.projectId !== args.project.projectId ||
            liveManifest.manifest.projectId !== args.record.projectId)
        ) {
          return {
            ok: false,
            kind: "mismatch",
            reason: `APPROVAL_SCOPE_MISMATCH: live repository at "${sanitizeTerminalInline(args.project.canonicalRootPath)}" has project_id "${sanitizeTerminalInline(liveManifest.manifest.projectId)}", expected "${args.record.projectId}"`,
          };
        }
      } catch {
        // Fall through to transient (fail-closed + backed off).
      }
    }
    return {
      ok: false,
      kind: "transient",
      reason: `APPROVAL_SCOPE_MISMATCH: failed to re-bind "${sanitizeTerminalInline(args.project.canonicalRootPath)}" (${describeError(error)})`,
    };
  }
}

const TRANSIENT_MAX_BACKOFF_POLLS = 16;

function runWatchFlow(args: {
  readonly io: CliIo;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly allProjects: boolean;
  readonly dialog: boolean;
  readonly intervalMs: number;
  readonly maxPerPoll: number;
}): number {
  const io = args.io;
  // Agents must not background a watcher that rubber-stamps tickets; a real TTY is mandatory.
  if (!hasControllingTty(io)) {
    io.stderr(
      "APPROVALS_WATCH_REQUIRES_TTY: \"ac approvals watch\" must run in a real interactive terminal; non-interactive callers cannot approve.\n",
    );
    return 1;
  }
  let backend: { readonly backend: "zenity"; readonly binary: string } | null = null;
  if (args.dialog) {
    const detected = detectDialogBackend(io.dialogEnvironment ?? readDialogEnvironment());
    if (detected.ok) {
      backend = detected;
    } else {
      io.stderr(`--dialog unavailable (${detected.reason}); falling back to terminal prompts.\n`);
    }
  }
  const singleBound = args.allProjects
    ? null
    : resolveBoundScopeForCli(args, io, "ac approvals watch");
  if (!args.allProjects && !singleBound) {
    return 1;
  }
  io.stderr(
    `Watching pending approvals for ${args.allProjects ? "all registered projects" : singleBound!.slug} every ${args.intervalMs}ms (max ${args.maxPerPoll}/poll)${backend ? ` via ${backend.backend}` : ""}. Press Ctrl+C to stop.\n`,
  );
  const runner = io.dialogRunner ?? defaultDialogRunner;
  const sleep = io.watchSleep ?? sleepSyncMs;
  const seen = new Set<string>();
  const transientDeferredUntil = new Map<string, number>();
  const transientAttempts = new Map<string, number>();
  for (let polls = 1; ; polls += 1) {
    const now = io.now ? io.now() : new Date();
    const activeKeys = new Set<string>();
    const candidates: Array<{
      readonly record: ApprovalRequestRecord;
      readonly bound: BoundScopeResolution | null;
      readonly project?: ProjectRecord;
    }> = [];
    if (args.allProjects) {
      for (const item of discoverPendingTicketsAcrossProjects(args.homeDir, now)) {
        const seenKey = `${item.project.projectId}:${item.record.requestId}`;
        activeKeys.add(seenKey);
        if (seen.has(seenKey)) {
          continue;
        }
        const retryAt = transientDeferredUntil.get(seenKey);
        if (retryAt !== undefined) {
          if (polls < retryAt) {
            continue;
          }
          transientDeferredUntil.delete(seenKey);
        }
        candidates.push({ record: item.record, bound: null, project: item.project });
      }
    } else {
      for (const record of listTickets(singleBound!, false, now)) {
        const seenKey = `${singleBound!.projectId}:${record.requestId}`;
        if (record.effectiveState !== "pending") {
          continue;
        }
        activeKeys.add(seenKey);
        if (!seen.has(seenKey)) {
          candidates.push({ record, bound: singleBound! });
        }
      }
    }
    for (const key of transientAttempts.keys()) {
      if (!activeKeys.has(key)) {
        transientDeferredUntil.delete(key);
        transientAttempts.delete(key);
      }
    }

    const batch = candidates.slice(0, args.maxPerPoll);
    const deferredCount = candidates.length - batch.length;
    for (const item of batch) {
      const record = item.record;
      const seenKey = `${record.projectId}:${record.requestId}`;
      const markSeen = (): void => {
        seen.add(seenKey);
        transientDeferredUntil.delete(seenKey);
        transientAttempts.delete(seenKey);
      };
      const deferTransient = (reason: string): void => {
        const attempts = (transientAttempts.get(seenKey) ?? 0) + 1;
        transientAttempts.set(seenKey, attempts);
        const backoffPolls = Math.min(TRANSIENT_MAX_BACKOFF_POLLS, 2 ** attempts);
        transientDeferredUntil.set(seenKey, polls + backoffPolls);
        io.stderr(`Deferred ${record.shortCode} (${reason}); will retry in ${backoffPolls} polls.\n`);
      };

      let targetBound: BoundScopeResolution;
      let projectContext: DialogProjectContext | undefined;
      if (args.allProjects) {
        const verified = rebindAndVerifyProjectScope({
          project: item.project!,
          record,
          ...(args.homeDir !== undefined ? { homeDir: args.homeDir } : {}),
        });
        if (!verified.ok) {
          if (verified.kind === "mismatch") {
            markSeen();
            io.stderr(`Skipped ${record.shortCode} (${verified.reason}); will not re-prompt this session.\n`);
          } else {
            deferTransient(verified.reason);
          }
          continue;
        }
        targetBound = verified.bound;
        projectContext = {
          slug: item.project!.slug,
          canonicalRootPath: item.project!.canonicalRootPath,
        };
      } else {
        targetBound = item.bound!;
      }

      // Secret gate runs unconditionally BEFORE backend/terminal branching so fallback mode
      // can never echo or approve a secret-tainted ticket.
      if (recordContainsSecret(record)) {
        markSeen();
        const safe = redactApprovalRecordForRead(record);
        io.stderr(
          `Skipped ${safe.shortCode} (ticket contains secret-like content); refusing to display or approve.\n`,
        );
        continue;
      }
      let decision: WatchDecision;
      let dialogUnavailableSkip = false;
      if (backend) {
        const textResult = buildDialogText(
          record,
          now,
          projectContext ? { projectContext } : undefined,
        );
        if (!textResult.ok || textResult.redacted) {
          const reason = !textResult.ok
            ? textResult.reason
            : "ticket contains secret-like content";
          io.stderr(
            `Skipped ${record.shortCode} (${reason}); inspect and approve via "ac approve ${record.shortCode}" or "ac ui --enable-approvals" with full content.\n`,
          );
          decision = "skip";
          dialogUnavailableSkip = true;
        } else {
          decision = evaluateDialogResult(
            runner(backend.binary, buildDialogArgs(backend.backend, textResult.text)),
          );
        }
      } else {
        decision = promptWatchDecision(record, io, now, projectContext);
      }
      if (decision === "skip") {
        markSeen();
        if (!dialogUnavailableSkip) {
          io.stderr(
            backend
              ? `Skipped ${record.shortCode} (not re-prompted this session; restart watch or run "ac approve ${record.shortCode}").\n`
              : `Skipped ${record.shortCode} (still pending; not re-prompted this session — run "ac approve ${record.shortCode}").\n`,
          );
        }
        continue;
      }
      if (args.allProjects) {
        // Re-verify live project root immediately before resolution to prevent TOCTOU swaps.
        const postPromptVerify = rebindAndVerifyProjectScope({
          project: item.project!,
          record,
          ...(args.homeDir !== undefined ? { homeDir: args.homeDir } : {}),
        });
        if (!postPromptVerify.ok) {
          if (postPromptVerify.kind === "mismatch") {
            markSeen();
            io.stderr(`Skipped ${record.shortCode} (${postPromptVerify.reason}); will not re-prompt this session.\n`);
          } else {
            deferTransient(postPromptVerify.reason);
          }
          continue;
        }
        targetBound = postPromptVerify.bound;
      }
      markSeen();
      const outcome = resolveTicket({
        bound: targetBound,
        record,
        decision,
        io,
        resolvedVia: backend
          ? `cli:approvals:watch${args.allProjects ? ":all" : ""}:${backend.backend}`
          : `cli:approvals:watch${args.allProjects ? ":all" : ""}`,
      });
      if (!outcome.ok) {
        io.stderr(`ac approvals watch: ${record.shortCode} ${decision} failed: ${outcome.message}\n`);
        continue;
      }
      reportResolution({ io, json: false, result: outcome.result, bound: targetBound, homeDir: args.homeDir });
    }
    if (deferredCount > 0) {
      io.stderr(
        `Deferred ${deferredCount} additional pending ticket(s) until next poll (cap=${args.maxPerPoll}/poll).\n`,
      );
    }
    if (io.watchPollLimit !== undefined && polls >= io.watchPollLimit) {
      break;
    }
    sleep(args.intervalMs);
  }
  return 0;
}

export function handleApproveCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac approve", io);
  }
  if (parsed.values.help) {
    io.stdout(APPROVALS_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return 2;
  }
  const codeOrId = parsed.positionals[0];
  if (!codeOrId?.trim() || parsed.positionals.length !== 1) {
    io.stderr(`"ac approve" requires exactly one <codeOrId> (6-char code or apr_ id).\n`);
    return 2;
  }
  return runApproveFlow({
    codeOrId: codeOrId.trim(),
    io,
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    json: parsed.values.json === true,
  });
}

export function handleApprovalsCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(APPROVALS_HELP_TEXT);
    return 0;
  }

  if (sub === "approve") {
    return handleApproveCommand(rest, io);
  }

  if (sub === "list") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          all: { type: "boolean", default: false },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac approvals list", io);
    }
    if (parsed.values.help) {
      io.stdout(APPROVALS_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    const bound = resolveBoundScopeForCli(cliScopeArgs(parsed.values), io, "ac approvals list");
    if (!bound) {
      return 1;
    }
    const now = new Date();
    const all = parsed.values.all === true;
    const rawItems = listTickets(bound, all, now);
    const items = all ? rawItems : rawItems.filter((item) => item.effectiveState === "pending");
    if (parsed.values.json) {
      io.stdout(
        `${stringifySafeJson(
          {
            scope: { projectId: bound.projectId, slug: bound.slug, scopeId: bound.scopeId },
            approvals: items.map(publicView),
          },
          2,
        )}\n`,
      );
      return 0;
    }
    if (items.length === 0) {
      io.stdout(all ? `No approval tickets in project ${bound.slug}.\n` : `No pending approvals in project ${bound.slug}.\n`);
      return 0;
    }
    for (const rawItem of items) {
      const item = redactApprovalRecordForRead(rawItem);
      io.stdout(
        `[${item.effectiveState}] ${item.shortCode} ${item.action} — ${escapeVisibleControlChars(item.summary)} (expires=${item.expiresAt}, rev=${item.revision})\n`,
      );
    }
    return 0;
  }

  if (sub === "show") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac approvals show", io);
    }
    if (parsed.values.help) {
      io.stdout(APPROVALS_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    const codeOrId = parsed.positionals[0];
    if (!codeOrId?.trim() || parsed.positionals.length !== 1) {
      io.stderr(`"ac approvals show" requires exactly one <codeOrId>.\n`);
      return 2;
    }
    const bound = resolveBoundScopeForCli(cliScopeArgs(parsed.values), io, "ac approvals show");
    if (!bound) {
      return 1;
    }
    const now = io.now ? io.now() : new Date();
    const loaded = readTicketWithExecution(bound, codeOrId.trim(), now);
    if (!loaded) {
      io.stderr(`APPROVAL_NOT_FOUND: no approval ticket "${safeEchoUntrustedArg(codeOrId)}" in project ${bound.slug}.\n`);
      return 1;
    }
    const { record, execution } = loaded;
    if (parsed.values.json) {
      io.stdout(`${stringifySafeJson({ ...publicView(record), execution }, 2)}\n`);
      return 0;
    }
    const safeRecord = redactApprovalRecordForRead(record);
    const payload = escapeVisibleControlChars(safeRecord.payloadJson);
    io.stdout(
      [
        renderApprovalCard(record),
        `  state=${safeRecord.state}  created=${safeRecord.createdAt}  expires=${safeRecord.expiresAt}`,
        `  payload=${payload}`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  if (sub === "reject") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          reason: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac approvals reject", io);
    }
    if (parsed.values.help) {
      io.stdout(APPROVALS_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "reason"], io)) {
      return 2;
    }
    const codeOrId = parsed.positionals[0];
    if (!codeOrId?.trim() || parsed.positionals.length !== 1) {
      io.stderr(`"ac approvals reject" requires exactly one <codeOrId>.\n`);
      return 2;
    }
    return runRejectFlow({
      codeOrId: codeOrId.trim(),
      io,
      ...(typeof parsed.values.reason === "string" ? { reason: parsed.values.reason.trim() } : {}),
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      json: parsed.values.json === true,
    });
  }

  if (sub === "watch") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          all: { type: "boolean", default: false },
          dialog: { type: "boolean", default: false },
          "interval-ms": { type: "string" },
          "max-per-poll": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac approvals watch", io);
    }
    if (parsed.values.help) {
      io.stdout(APPROVALS_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "interval-ms", "max-per-poll"], io)) {
      return 2;
    }
    const allProjects = parsed.values.all === true;
    if (allProjects && typeof parsed.values.cwd === "string") {
      io.stderr('Invalid arguments: "--all" cannot be combined with "--cwd".\n');
      return 2;
    }
    let intervalMs = DEFAULT_WATCH_INTERVAL_MS;
    if (typeof parsed.values["interval-ms"] === "string") {
      const value = parsePositiveIntFlag(parsed.values["interval-ms"], "interval-ms", io);
      if (value === null) {
        return 2;
      }
      if (value < MIN_WATCH_INTERVAL_MS || value > MAX_WATCH_INTERVAL_MS) {
        io.stderr(
          `Invalid --interval-ms value (must be between ${MIN_WATCH_INTERVAL_MS} and ${MAX_WATCH_INTERVAL_MS})\n`,
        );
        return 2;
      }
      intervalMs = value;
    }
    let maxPerPoll = DEFAULT_WATCH_MAX_PER_POLL;
    if (typeof parsed.values["max-per-poll"] === "string") {
      const value = parsePositiveIntFlag(parsed.values["max-per-poll"], "max-per-poll", io);
      if (value === null) {
        return 2;
      }
      if (value < MIN_WATCH_MAX_PER_POLL || value > MAX_WATCH_MAX_PER_POLL) {
        io.stderr(
          `Invalid --max-per-poll value (must be between ${MIN_WATCH_MAX_PER_POLL} and ${MAX_WATCH_MAX_PER_POLL})\n`,
        );
        return 2;
      }
      maxPerPoll = value;
    }
    return runWatchFlow({
      io,
      allProjects,
      dialog: parsed.values.dialog === true,
      intervalMs,
      maxPerPoll,
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    });
  }

  if (sub === "wait") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          "timeout-sec": { type: "string" },
          "interval-ms": { type: "string" },
          "action-hash": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac approvals wait", io);
    }
    if (parsed.values.help) {
      io.stdout(APPROVALS_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "timeout-sec", "interval-ms", "action-hash"],
        io,
      )
    ) {
      return 2;
    }
    const rawRequestId = parsed.positionals[0]?.trim();
    if (!rawRequestId || parsed.positionals.length !== 1) {
      io.stderr(`"ac approvals wait" requires exactly one full <requestId> (apr_...).\n`);
      return 2;
    }
    if (!FULL_APPROVAL_REQUEST_ID_RE.test(rawRequestId)) {
      io.stderr(
        `INVALID_APPROVAL_REQUEST_ID: "ac approvals wait" requires a full "apr_..." request ID (6-char short codes are rejected to prevent collisions; got "${safeEchoUntrustedArg(rawRequestId)}").\n`,
      );
      return 2;
    }
    let timeoutSec = DEFAULT_WAIT_TIMEOUT_SEC;
    if (typeof parsed.values["timeout-sec"] === "string") {
      const value = parsePositiveIntFlag(parsed.values["timeout-sec"], "timeout-sec", io);
      if (value === null) {
        return 2;
      }
      if (value < MIN_WAIT_TIMEOUT_SEC || value > MAX_WAIT_TIMEOUT_SEC) {
        io.stderr(
          `Invalid --timeout-sec value (must be between ${MIN_WAIT_TIMEOUT_SEC} and ${MAX_WAIT_TIMEOUT_SEC})\n`,
        );
        return 2;
      }
      timeoutSec = value;
    }
    let intervalMs = DEFAULT_WAIT_INTERVAL_MS;
    if (typeof parsed.values["interval-ms"] === "string") {
      const value = parsePositiveIntFlag(parsed.values["interval-ms"], "interval-ms", io);
      if (value === null) {
        return 2;
      }
      if (value < MIN_WAIT_INTERVAL_MS || value > MAX_WAIT_INTERVAL_MS) {
        io.stderr(
          `Invalid --interval-ms value (must be between ${MIN_WAIT_INTERVAL_MS} and ${MAX_WAIT_INTERVAL_MS})\n`,
        );
        return 2;
      }
      intervalMs = value;
    }
    const expectedActionHash =
      typeof parsed.values["action-hash"] === "string"
        ? parsed.values["action-hash"].trim()
        : undefined;
    const json = parsed.values.json === true;
    const exit = runWaitFlow({
      requestId: rawRequestId,
      timeoutSec,
      intervalMs,
      ...(expectedActionHash !== undefined ? { expectedActionHash } : {}),
      io,
      json,
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    });
    // Runtime failures include binding errors before a ticket can be read. Never
    // expose a partial or out-of-scope record, even when one was found.
    if (exit === 1 && json) {
      emitWaitResult({ io, json, outcome: "error", requestId: rawRequestId });
    }
    return exit;
  }

  io.stderr(
    `Unknown approvals subcommand: ${sanitizeCliErrorMessage(sub)}\nRun "ac approvals --help" for usage.\n`,
  );
  return 2;
}

function emitWaitResult(args: ApprovalWaitResult & { readonly io: CliIo }): void {
  const record = args.outcome === "error"
    ? { requestId: args.requestId, action: null, actionHash: null, scopeId: null, effectiveState: null }
    : redactApprovalRecordForRead(args.record);
  const safeId = safeEchoUntrustedArg(record.requestId);
  if (args.json) {
    args.io.stdout(
      `${stringifySafeJson(
        {
          schemaVersion: 1,
          requestId: safeId,
          action: record.action,
          actionHash: record.actionHash,
          scopeId: record.scopeId,
          effectiveState: args.outcome === "expired" ? "expired" : record.effectiveState,
          waitOutcome: args.outcome,
          execution: args.outcome === "error" ? null : args.execution,
        },
        2,
      )}\n`,
    );
    return;
  }
  if (args.outcome === "completed" && args.execution && record.action !== null) {
    args.io.stdout(
      `Approval ${safeId} completed (${sanitizeTerminalInline(record.action)}): ${args.execution.kind} ${sanitizeTerminalInline(args.execution.entityId)} (rev=${args.execution.revision}).\n`,
    );
    return;
  }
  if (args.outcome === "timeout") {
    args.io.stderr(
      `APPROVAL_WAIT_TIMEOUT: ticket ${safeId} is still pending (timeout !== cancellation; do NOT re-submit the write command — re-run "ac approvals wait ${safeId}" within remaining TTL).\n`,
    );
    return;
  }
  if (args.outcome === "rejected") {
    args.io.stderr(`APPROVAL_REJECTED: ticket ${safeId} was rejected.\n`);
    return;
  }
  args.io.stderr(`APPROVAL_EXPIRED: ticket ${safeId} expired without approval.\n`);
}

function runWaitFlow(args: {
  readonly requestId: string;
  readonly timeoutSec: number;
  readonly intervalMs: number;
  readonly expectedActionHash?: string;
  readonly io: CliIo;
  readonly json: boolean;
  readonly cwd?: string;
  readonly homeDir?: string;
}): number {
  const { io } = args;
  const readNow = (): Date => (io.now ? io.now() : new Date());
  const sleep = io.watchSleep ?? sleepSyncMs;

  const initialBound = resolveBoundScopeForCli(args, io, "ac approvals wait");
  if (!initialBound) {
    return 1;
  }
  const startMs = readNow().getTime();

  for (let polls = 1; ; polls += 1) {
    const liveBound = resolveBoundScopeForCli(args, io, "ac approvals wait");
    if (!liveBound) {
      return 1;
    }
    if (
      liveBound.projectId !== initialBound.projectId ||
      liveBound.scopeId !== initialBound.scopeId ||
      liveBound.dbPath !== initialBound.dbPath
    ) {
      io.stderr("APPROVAL_SCOPE_MISMATCH: bound project or worktree scope drifted while waiting.\n");
      return 1;
    }

    const now = readNow();
    let record: ApprovalRequestRecord | undefined;
    let consumedExecution: ApprovalExecutionResult | null = null;
    try {
      const db = openNodeSqliteAdapter(liveBound.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db);
        record = store.getApprovalRequest(liveBound.projectId, args.requestId, now);
        if (
          record &&
          record.projectId === liveBound.projectId &&
          (record.scopeId === null || record.scopeId === liveBound.scopeId) &&
          record.effectiveState === "consumed"
        ) {
          consumedExecution = store.getConsumedApprovalExecution(
            liveBound.projectId,
            record.requestId,
            now,
          );
        }
      } finally {
        db.close();
      }
    } catch (error) {
      io.stderr(`ac approvals wait failed: ${describeError(error)}\n`);
      return 1;
    }

    if (!record) {
      io.stderr(
        `APPROVAL_NOT_FOUND: no approval ticket "${safeEchoUntrustedArg(args.requestId)}" in project ${safeEchoUntrustedArg(liveBound.slug)}.\n`,
      );
      return 1;
    }
    if (
      record.projectId !== liveBound.projectId ||
      (record.scopeId !== null && record.scopeId !== liveBound.scopeId)
    ) {
      io.stderr(
        `APPROVAL_SCOPE_MISMATCH: ticket ${safeEchoUntrustedArg(record.requestId)} is bound to another scope.\n`,
      );
      return 1;
    }
    if (
      args.expectedActionHash !== undefined &&
      (!ACTION_HASH_HEX_RE.test(args.expectedActionHash) ||
        args.expectedActionHash !== record.actionHash)
    ) {
      io.stderr(
        `APPROVAL_HASH_MISMATCH: ticket ${safeEchoUntrustedArg(record.requestId)} action_hash does not match --action-hash.\n`,
      );
      return 1;
    }

    if (record.effectiveState === "consumed") {
      if (!consumedExecution) {
        io.stderr(
          `APPROVAL_EXECUTION_UNVERIFIED: ticket ${safeEchoUntrustedArg(record.requestId)} is consumed, but verified approval.consumed execution evidence is missing or mismatched.\n`,
        );
        return 1;
      }
      emitWaitResult({
        io,
        json: args.json,
        record,
        outcome: "completed",
        execution: consumedExecution,
      });
      return 0;
    }
    if (record.effectiveState === "rejected") {
      emitWaitResult({ io, json: args.json, record, outcome: "rejected", execution: null });
      return 4;
    }
    if (record.effectiveState === "expired") {
      emitWaitResult({ io, json: args.json, record, outcome: "expired", execution: null });
      return 5;
    }

    const expiresMs = Date.parse(record.expiresAt);
    if (!Number.isFinite(expiresMs) || now.getTime() >= expiresMs) {
      emitWaitResult({ io, json: args.json, record, outcome: "expired", execution: null });
      return 5;
    }

    const effectiveDeadlineMs = Math.min(startMs + args.timeoutSec * 1000, expiresMs);
    const hitPollLimit = io.watchPollLimit !== undefined && polls >= io.watchPollLimit;
    if (now.getTime() >= effectiveDeadlineMs || hitPollLimit) {
      if (now.getTime() >= expiresMs) {
        emitWaitResult({ io, json: args.json, record, outcome: "expired", execution: null });
        return 5;
      }
      emitWaitResult({ io, json: args.json, record, outcome: "timeout", execution: null });
      return 3;
    }

    const sleepMs = Math.max(1, Math.min(args.intervalMs, effectiveDeadlineMs - now.getTime()));
    sleep(sleepMs);
  }
}
