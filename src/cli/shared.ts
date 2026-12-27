import { closeSync, openSync, readSync } from "node:fs";
import { isatty } from "node:tty";

import {
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  buildCanonicalApprovalDetails,
  escapeVisibleControlChars,
  isApprovalAction,
  scanRawPayloadForSecrets,
  type ActorContext,
  type BoundScopeResolution,
} from "../core/index.js";
import { sanitizeSafeErrorMessage, sanitizeTerminalInline } from "../security/index.js";

import { PACKAGE_VERSION } from "../version.js";
import { enqueuePendingApproval } from "./pending-approval.js";
import type { DialogEnvironment, DialogRunner } from "./approval-dialog.js";

export const CLI_VERSION = PACKAGE_VERSION;

export { sanitizeTerminalInline };

/**
 * Redacts high-confidence secret patterns and strips terminal/Bidi control
 * characters before writing any dynamic error text to stderr.
 */
export function sanitizeCliErrorMessage(text: string): string {
  return sanitizeSafeErrorMessage(text);
}

export function summarizeHistoryPayload(payload: unknown, maxLength = 240): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(payload) ?? "null";
  } catch {
    serialized = "[unserializable payload]";
  }
  const safe = sanitizeTerminalInline(serialized);
  return safe.length > maxLength ? `${safe.slice(0, maxLength)}...` : safe;
}

/**
 * Emits a fixed safe argument error without echoing raw unknown options or
 * untrusted flag values that might contain secrets or control sequences.
 */
export function emitInvalidArgsError(commandLabel: string, io: CliIo): 2 {
  io.stderr(`Invalid arguments for "${commandLabel}". Run with --help for usage.\n`);
  return 2;
}

export interface HumanApprovalRequest {
  readonly action:
    | "task.add.acceptance_command"
    | "task.set_policy.acceptance_command"
    | "task.verify.allow_dirty_protected_paths"
    | "memory.add.l1_active"
    | "memory.promote.l1_active"
    | "memory.promote.l2_scoped_active"
    | "memory.quarantine.l1_active"
    | "memory.revise.l1_active"
    | "memory.revise.l2_scoped_active"
    | "memory.confirm.review"
    | "memory.retire.active"
    | "setup.apply.global"
    | "setup.uninstall.global"
    | "restore.force";
  readonly summary: string;
  readonly details: readonly string[];
  /**
   * Structured execution parameters for queueable actions (M1). Present only when the
   * caller can re-execute the exact operation later; a non-TTY caller then parks a pending
   * ticket instead of being dropped. Never an assembled shell string.
   */
  readonly pendingPayload?: Readonly<Record<string, unknown>>;
}

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Optional stdin text injection for deterministic testing of stdin-reading subcommands. */
  readonly stdinText?: string;
  /**
   * Optional interactive human-approval callback (used for deterministic testing).
   * In real CLI execution, omitting this enforces live TTY confirmation (`APPROVE`).
   */
  readonly confirmHumanApproval?: (request: HumanApprovalRequest) => boolean;
  /** Optional interactive TTY flag override for deterministic setup wizard tests. */
  readonly isInteractiveTty?: boolean;
  /** Optional interactive line-reader callback for deterministic setup [y/N] tests. */
  readonly promptInteractiveLine?: (prompt: string) => string | null;
  /** Optional test double for the Linux desktop approval dialog (never uses a shell). */
  readonly dialogRunner?: DialogRunner;
  /** Optional test override for desktop session detection (platform/DISPLAY/WAYLAND_DISPLAY/PATH). */
  readonly dialogEnvironment?: DialogEnvironment;
  /** Optional test-only cap on `ac approvals watch` poll iterations (default: run until interrupted). */
  readonly watchPollLimit?: number;
  /** Optional test-only replacement for the synchronous sleep between watch polls. */
  readonly watchSleep?: (ms: number) => void;
  /** Optional deterministic clock override for read-only approval wait/expiry tests. */
  readonly now?: () => Date;
  /** Optional test-only sink for the out-of-band UI approval secret (never routed to stdout). */
  readonly writeApprovalSecret?: (secret: string) => void;
}

export const DEFAULT_IO: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

/**
 * Verifies a real controlling terminal exists. POSIX requires BOTH tty fds AND a readable
 * `/dev/tty`; a failed open never silently falls back to fd 0. Test-injected
 * `io.isInteractiveTty` always takes precedence for deterministic tests.
 */
export function hasControllingTty(io: Pick<CliIo, "isInteractiveTty"> = {}): boolean {
  if (io.isInteractiveTty !== undefined) {
    return io.isInteractiveTty;
  }
  if (!isatty(0) || !isatty(2)) {
    return false;
  }
  if (process.platform === "win32") {
    return true;
  }
  let fd: number | null = null;
  try {
    fd = openSync("/dev/tty", "r");
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors on controlling tty handle.
      }
    }
  }
}

export function defaultConfirmHumanApproval(request: HumanApprovalRequest, io: CliIo): boolean {
  // Use tty.isatty(fd) instead of process.stdin.isTTY so libuv does not switch fd 0 to O_NONBLOCK.
  if (!hasControllingTty(io)) {
    io.stderr(
      `HUMAN_APPROVAL_REQUIRES_TTY: --human-approved-policy requires an interactive TTY confirmation (${request.action}). Non-interactive callers cannot self-elevate to actorType="human".\n`,
    );
    return false;
  }

  // Pre-display secret scan (DEC-04 / DS L-6): never echo plaintext secrets in interactive prompts.
  const preFindings = [
    ...scanRawPayloadForSecrets(request.summary, "summary"),
    ...scanRawPayloadForSecrets(request.details, "details"),
    ...(request.pendingPayload ? scanRawPayloadForSecrets(request.pendingPayload, "payload") : []),
  ];
  if (preFindings.length > 0) {
    io.stderr(
      `SECRET_DETECTED: approval prompt blocked for ${request.action} (${preFindings
        .map((f) => `${f.ruleId}@${f.field}`)
        .join(", ")}). Plaintext secrets are never displayed or stored.\n`,
    );
    return false;
  }

  io.stderr(
    [
      "",
      `[AgentCarry RED APPROVAL] ${escapeVisibleControlChars(request.summary)}`,
      ...request.details.map((line) => `  - ${escapeVisibleControlChars(line)}`),
      'Type exact word "APPROVE" and press Enter to confirm (anything else cancels): ',
    ].join("\n"),
  );

  let readFd = 0;
  let openedControllingTty = false;
  if (process.platform !== "win32") {
    try {
      readFd = openSync("/dev/tty", "r");
      openedControllingTty = true;
    } catch {
      io.stderr(
        `Human policy approval aborted for ${request.action}: unable to open controlling terminal /dev/tty.\n`,
      );
      return false;
    }
  }

  const buf = Buffer.alloc(1);
  let text = "";
  let totalBytes = 0;
  let sawNewline = false;
  let truncated = false;
  try {
    while (totalBytes < 64) {
      let bytesRead = 0;
      try {
        bytesRead = readSync(readFd, buf, 0, 1, null);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
          sleepSyncMs(15);
          continue;
        }
        io.stderr(
          `Human policy approval aborted (${request.action}): ${err instanceof Error ? err.message : String(err)}\n`,
        );
        return false;
      }
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      const ch = buf.toString("utf8", 0, 1);
      if (ch === "\n") {
        sawNewline = true;
        break;
      }
      if (ch !== "\r") {
        text += ch;
      }
    }
    if (!sawNewline && totalBytes >= 64) {
      truncated = true;
      // Drain remainder of overlong line up to LF/EOF (64 KiB / 250ms bounded) so unconsumed tail
      // bytes can never leak into a subsequent TTY prompt (closes R3 H-03 / R4 C-05).
      let drained = 0;
      const drainDeadline = Date.now() + 250;
      while (drained < 65536 && Date.now() < drainDeadline) {
        let bytesRead = 0;
        try {
          bytesRead = readSync(readFd, buf, 0, 1, null);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
            sleepSyncMs(15);
            continue;
          }
          break;
        }
        if (bytesRead === 0) {
          break;
        }
        drained += bytesRead;
        if (buf[0] === 0x0a) {
          break;
        }
      }
    }
  } finally {
    if (openedControllingTty) {
      try {
        closeSync(readFd);
      } catch {
        // Ignore close errors on controlling tty handle.
      }
    }
  }

  const approved = !truncated && sawNewline && text.trim() === "APPROVE";
  if (!approved) {
    io.stderr(`Human policy approval declined for ${request.action}.\n`);
  }
  return approved;
}

/**
 * Reads a single confirmation line from an interactive TTY (returns null if non-TTY).
 * Uses `/dev/tty` on POSIX so fd 0 is never switched to non-blocking mode.
 */
export function readInteractiveTtyLine(prompt: string, io: CliIo): string | null {
  if (!hasControllingTty(io)) {
    return null;
  }
  if (io.promptInteractiveLine) {
    return io.promptInteractiveLine(prompt);
  }

  io.stderr(prompt);
  let readFd = 0;
  let openedControllingTty = false;
  if (process.platform !== "win32") {
    try {
      readFd = openSync("/dev/tty", "r");
      openedControllingTty = true;
    } catch {
      return null;
    }
  }

  const buf = Buffer.alloc(1);
  let text = "";
  let totalBytes = 0;
  let sawNewline = false;
  let truncated = false;
  try {
    while (totalBytes < 64) {
      let bytesRead = 0;
      try {
        bytesRead = readSync(readFd, buf, 0, 1, null);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
          sleepSyncMs(15);
          continue;
        }
        return null;
      }
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      const ch = buf.toString("utf8", 0, 1);
      if (ch === "\n") {
        sawNewline = true;
        break;
      }
      if (ch !== "\r") {
        text += ch;
      }
    }
    if (!sawNewline && totalBytes >= 64) {
      truncated = true;
      // Drain remainder of overlong line up to LF/EOF (64 KiB / 250ms bounded) so unconsumed tail
      // bytes can never leak into a subsequent prompt in interactive loops (closes R3 H-03 / R4 C-05).
      let drained = 0;
      const drainDeadline = Date.now() + 250;
      while (drained < 65536 && Date.now() < drainDeadline) {
        let bytesRead = 0;
        try {
          bytesRead = readSync(readFd, buf, 0, 1, null);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
            sleepSyncMs(15);
            continue;
          }
          break;
        }
        if (bytesRead === 0) {
          break;
        }
        drained += bytesRead;
        if (buf[0] === 0x0a) {
          break;
        }
      }
    }
  } finally {
    if (openedControllingTty) {
      try {
        closeSync(readFd);
      } catch {
        // Ignore close errors.
      }
    }
  }
  if (truncated || !sawNewline) {
    return null;
  }
  return text.trim();
}

export function parseBudgetFlag(raw: string, io: CliIo): number | null {
  if (!/^\d+$/.test(raw)) {
    io.stderr(`Invalid --budget value (must be a positive integer)\n`);
    return null;
  }
  const tokenBudget = Number(raw);
  if (
    !Number.isSafeInteger(tokenBudget) ||
    tokenBudget < MIN_TOKEN_BUDGET ||
    tokenBudget > MAX_TOKEN_BUDGET
  ) {
    io.stderr(
      `Invalid --budget value (must be an integer within ${MIN_TOKEN_BUDGET}..${MAX_TOKEN_BUDGET})\n`,
    );
    return null;
  }
  return tokenBudget;
}

export function parsePositiveIntFlag(raw: string, flagName: string, io: CliIo): number | null {
  if (!/^\d+$/.test(raw)) {
    io.stderr(`Invalid --${flagName} value (must be a positive safe integer)\n`);
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    io.stderr(`Invalid --${flagName} value (must be a positive safe integer)\n`);
    return null;
  }
  return value;
}

export function rejectEmptyStringFlags(
  values: Readonly<Record<string, unknown>>,
  flags: readonly string[],
  io: CliIo,
): boolean {
  for (const flag of flags) {
    const val = values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return true;
    }
  }
  return false;
}

export function buildCliActor(args: {
  readonly humanApprovedPolicy?: boolean;
  readonly approvalRequest?: HumanApprovalRequest;
  readonly io: CliIo;
  readonly actorId?: string;
  readonly sourceOrigin: string;
  /** Scope resolution inputs for parking a pending ticket on non-TTY callers. */
  readonly pendingCwd?: string;
  readonly pendingHomeDir?: string;
  /** Preloaded bound scope reused by the queue to avoid cwd drift/TOCTOU re-resolution. */
  readonly pendingBoundScope?: BoundScopeResolution;
}): ActorContext | null {
  const requestedId = args.actorId?.trim();
  if (!args.humanApprovedPolicy) {
    if (requestedId && /^human:/i.test(requestedId)) {
      args.io.stderr(
        `Invalid --actor-id: reserved prefix "human:" is forbidden for unverified CLI callers\n`,
      );
      return null;
    }
    return {
      actorType: "cli_unverified",
      actorId: requestedId || "cli:local",
      sourceOrigin: args.sourceOrigin,
    };
  }

  let request: HumanApprovalRequest = args.approvalRequest ?? {
    action: "task.add.acceptance_command",
    summary: "Approve privileged local policy change",
    details: [`source=${args.sourceOrigin}`],
  };
  if (
    request.pendingPayload &&
    args.pendingBoundScope !== undefined &&
    isApprovalAction(request.action)
  ) {
    const canonical = buildCanonicalApprovalDetails(
      request.action,
      {
        scopeId: args.pendingBoundScope.scopeId,
        worktreePath: args.pendingBoundScope.worktreePath,
      },
      request.pendingPayload,
    );
    const extra = request.details.filter(
      (line) => !canonical.includes(sanitizeTerminalInline(line)),
    );
    request = { ...request, details: [...canonical, ...extra] };
  }
  let approved: boolean;
  if (args.io.confirmHumanApproval) {
    approved = args.io.confirmHumanApproval(request);
    if (!approved) {
      args.io.stderr(`Human policy approval declined for ${request.action}.\n`);
    }
  } else if (!hasControllingTty(args.io)) {
    // Non-interactive callers can never self-elevate (DEC-04). Whitelisted actions are parked
    // as a short-code ticket for a human to approve elsewhere; anything else fails closed.
    if (request.pendingPayload && isApprovalAction(request.action)) {
      enqueuePendingApproval({
        request,
        io: args.io,
        sourceOrigin: args.sourceOrigin,
        ...(requestedId ? { requestedActorId: requestedId } : {}),
        ...(args.pendingBoundScope !== undefined ? { boundScope: args.pendingBoundScope } : {}),
        ...(args.pendingCwd !== undefined ? { cwd: args.pendingCwd } : {}),
        ...(args.pendingHomeDir !== undefined ? { homeDir: args.pendingHomeDir } : {}),
      });
      return null;
    }
    approved = defaultConfirmHumanApproval(request, args.io);
  } else {
    approved = defaultConfirmHumanApproval(request, args.io);
  }
  if (!approved) {
    return null;
  }

  return {
    actorType: "human",
    actorId: requestedId || "human:local",
    sourceOrigin: `${args.sourceOrigin}:human_tty_approved`,
  };
}

const SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

export function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_SAB, 0, 0, ms);
}

/**
 * Truly bounded chunked stdin reader (closing Codex M1 & GLM H-2):
 * stops immediately once `maxBytes + 1` bytes are observed without waiting for EOF
 * or buffering unbounded payloads, and handles non-blocking pipe EAGAIN cleanly.
 */
export function readStdinUtf8Bounded(io: CliIo, maxBytes = 256 * 1024): string {
  if (io.stdinText !== undefined) {
    if (Buffer.byteLength(io.stdinText, "utf8") > maxBytes) {
      throw new Error(`STDIN_TOO_LARGE: stdin input exceeds maximum allowed ${maxBytes} bytes`);
    }
    return io.stdinText;
  }

  const chunkSize = 16 * 1024;
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let eagainRetries = 0;
  const maxEagainRetries = 200; // ~1s max wait on stalled non-blocking fd 0

  while (true) {
    const remainingBudget = maxBytes + 1 - totalBytes;
    const toRead = Math.min(chunkSize, remainingBudget);
    const buf = Buffer.allocUnsafe(toRead);
    let bytesRead: number;
    try {
      bytesRead = readSync(0, buf, 0, toRead, null);
      eagainRetries = 0;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "EINTR") {
        continue;
      }
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        eagainRetries += 1;
        if (eagainRetries > maxEagainRetries) {
          throw new Error("STDIN_READ_TIMEOUT: timed out waiting for non-blocking stdin");
        }
        sleepSyncMs(5);
        continue;
      }
      throw error;
    }

    if (bytesRead === 0) {
      break;
    }
    totalBytes += bytesRead;
    if (totalBytes > maxBytes) {
      throw new Error(`STDIN_TOO_LARGE: stdin input exceeds maximum allowed ${maxBytes} bytes`);
    }
    chunks.push(buf.subarray(0, bytesRead));
  }

  return Buffer.concat(chunks, totalBytes).toString("utf8");
}
