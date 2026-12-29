import {
  AgentCarryStore,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_APPROVAL_TTL_MS,
  buildCanonicalApprovalDetails,
  escapeVisibleControlChars,
  isApprovalAction,
  openNodeSqliteAdapter,
  resolveBoundScope,
  runMigrations,
  scanRawPayloadForSecrets,
  type ActorContext,
  type ApprovalRequestRecord,
  type BoundScopeResolution,
} from "../core/index.js";
import { sanitizeTerminalInline, scanFieldsForSecrets } from "../security/index.js";
import { sanitizeCliErrorMessage, type CliIo, type HumanApprovalRequest } from "./shared.js";

/** Ticket TTL for CLI-originated requests: 5 minutes (task card B2). */
export const PENDING_APPROVAL_TTL_MS = DEFAULT_APPROVAL_TTL_MS;

const MAX_DETAIL_LINES = 160;
const MAX_DETAIL_LINE_LENGTH = 4096;

function describeApprovalQueueError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = sanitizeCliErrorMessage(error instanceof Error ? error.message : String(error));
  return typeof code === "string" ? `${code}: ${message}` : message;
}

export function formatPendingApprovalNotice(
  record: ApprovalRequestRecord,
  now: Date = new Date(),
): string {
  const remainingMs = Math.max(0, Date.parse(record.expiresAt) - now.getTime());
  const expiryLabel =
    remainingMs === 0
      ? "0s"
      : remainingMs < 60_000
        ? `${Math.max(1, Math.ceil(remainingMs / 1000))}s`
        : `${Math.max(1, Math.round(remainingMs / 60_000))}m`;
  return `PENDING_HUMAN_APPROVAL (code=${record.shortCode}, expires=${expiryLabel}): run "ac approve ${record.shortCode}" in your terminal, "ac approvals watch --dialog", or approve in "ac ui --enable-approvals". [request_id=${record.requestId} action_hash=${record.actionHash}; wait read-only via "ac approvals wait ${record.requestId} --timeout-sec 20 --json"]`;
}

/**
 * Parks a non-interactive `--human-approved-policy` request as a pending ticket.
 * Returns the record on success; on failure prints a sanitized reason and returns null.
 * Either way the caller MUST exit non-zero: queueing never grants approval.
 */
export function enqueuePendingApproval(args: {
  readonly request: HumanApprovalRequest;
  readonly io: CliIo;
  readonly sourceOrigin: string;
  readonly requestedActorId?: string;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly ttlMs?: number;
}): ApprovalRequestRecord | null {
  const { request, io } = args;
  if (!request.pendingPayload || !isApprovalAction(request.action)) {
    return null;
  }
  const ttlMs = args.ttlMs ?? PENDING_APPROVAL_TTL_MS;
  if (ttlMs <= 0 || ttlMs > MAX_APPROVAL_TTL_MS) {
    io.stderr(`ac approval queue failed: ${sanitizeCliErrorMessage(`invalid TTL ${ttlMs}ms`)}\n`);
    return null;
  }
  let bound: BoundScopeResolution;
  try {
    bound = args.boundScope ?? resolveBoundScope({
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      ...(args.homeDir !== undefined ? { homeDir: args.homeDir } : {}),
    });
  } catch (error) {
    io.stderr(`ac approval queue failed: ${describeApprovalQueueError(error)}\n`);
    return null;
  }

  // Scan raw, pre-truncation values BEFORE any sanitizing/cropping so newline/Bidi-delimited
  // tokens cannot evade the queue secret gate. On a hit, hand the raw fields to the store so
  // its blocked-secret audit path records SECRET_DETECTED with zero persistence of the secret.
  const rawFindings = [
    ...scanRawPayloadForSecrets(request.summary, "summary"),
    ...request.details.flatMap((line, index) =>
      scanRawPayloadForSecrets(line, `details[${index}]`),
    ),
    ...scanRawPayloadForSecrets(request.pendingPayload, "payload"),
  ];
  const rawSecretMode = rawFindings.length > 0;

  const requester: ActorContext = {
    actorType: "cli_unverified",
    // Never persist a reserved "human:" identity for an unapproved request.
    actorId: "cli:local",
    sourceOrigin: args.sourceOrigin,
  };

  let summary: string;
  let details: readonly string[];
  if (rawSecretMode) {
    summary = request.summary;
    details = request.details;
  } else {
    // createApprovalRequest is the single authoritative generator and length-checker for
    // canonical display details (including target memory entry preview lines).
    details = [];
    summary = escapeVisibleControlChars(request.summary);
  }

  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const { record, replayed } = store.createApprovalRequest({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      action: request.action,
      summary,
      details,
      payload: request.pendingPayload,
      ttlMs,
      actor: requester,
    });
    const priorRejectedCount = store.countRejectedApprovalsByActionHash(
      bound.projectId,
      record.actionHash,
      record.requestId,
    );
    io.stderr(`${formatPendingApprovalNotice(record)}\n`);
    if (replayed) {
      io.stderr(
        `Note: reused existing active pending approval ticket ${record.shortCode} (${record.requestId}) with identical action_hash.\n`,
      );
    }
    if (priorRejectedCount > 0) {
      io.stderr(
        `Note: ${priorRejectedCount} prior request(s) with the same action_hash were rejected; verify preconditions changed before approving.\n`,
      );
    }
    return record;
  } catch (error) {
    io.stderr(`ac approval queue failed: ${describeApprovalQueueError(error)}\n`);
    return null;
  } finally {
    db.close();
  }
}
