import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

import {
  escapeVisibleControlChars,
  stripControlAndBidiChars,
  type ApprovalRequestRecord,
} from "../core/index.js";
import { scanTextForSecrets } from "../security/index.js";

/**
 * Linux desktop approval dialog (M1 / decision 2): `zenity` only.
 * Hard invariants:
 * - never a shell: the binary and every argument are passed as a fixed argv array (`shell: false`);
 * - exit status `0` with no error/signal is the ONLY approval signal; any error, signal,
 *   timeout, or other status is treated as "not approved";
 * - text is sanitized (control/Bidi chars stripped) and zenity runs with `--no-markup` so
 *   ticket text can never inject Pango markup;
 * - `kdialog` is intentionally NOT auto-selected: it lacks a guaranteed default-cancel flag
 *   and parses Qt rich text.
 */
export type DialogBackend = "zenity";

export interface DialogEnvironment {
  readonly platform: NodeJS.Platform;
  readonly display: string | undefined;
  readonly waylandDisplay: string | undefined;
  readonly path: string | undefined;
}

export interface DialogRunResult {
  readonly status: number | null;
  readonly signal?: string | null;
  readonly error?: string;
}

export type DialogRunner = (binary: string, args: readonly string[]) => DialogRunResult;

/** Frozen so tests can assert the exact spawn contract (`shell: false`). */
export const DIALOG_SPAWN_OPTIONS = Object.freeze({
  shell: false,
  timeout: 60_000,
  stdio: "ignore" as const,
});

export const DIALOG_TITLE = "AgentCarry Approval";
const MAX_DIALOG_TEXT_LENGTH = 2000;

export function readDialogEnvironment(env: NodeJS.ProcessEnv = process.env): DialogEnvironment {
  return {
    platform: process.platform,
    display: env.DISPLAY,
    waylandDisplay: env.WAYLAND_DISPLAY,
    path: env.PATH,
  };
}

function findExecutableOnPath(name: string, pathValue: string | undefined): string | null {
  if (!pathValue) {
    return null;
  }
  for (const dir of pathValue.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) {
      continue;
    }
    const candidate = join(trimmed, name);
    try {
      if (!statSync(candidate).isFile()) {
        continue;
      }
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next PATH entry.
    }
  }
  return null;
}

export function detectDialogBackend(
  env: DialogEnvironment,
): { readonly ok: true; readonly backend: DialogBackend; readonly binary: string } | {
  readonly ok: false;
  readonly reason: string;
} {
  if (env.platform !== "linux") {
    return { ok: false, reason: `desktop dialogs are Linux-only (platform=${env.platform})` };
  }
  if (!env.display && !env.waylandDisplay) {
    return { ok: false, reason: "no DISPLAY or WAYLAND_DISPLAY session" };
  }
  const binary = findExecutableOnPath("zenity", env.path);
  if (binary) {
    return { ok: true, backend: "zenity", binary };
  }
  return { ok: false, reason: "zenity not found on PATH" };
}

/** Builds the fixed argv for zenity. `--default-cancel` keeps Enter on [Reject]. */
export function buildDialogArgs(_backend: DialogBackend, text: string): readonly string[] {
  return [
    "--question",
    "--no-markup",
    "--default-cancel",
    "--title",
    DIALOG_TITLE,
    "--text",
    text,
    "--ok-label",
    "Approve",
    "--cancel-label",
    "Reject",
  ];
}

export interface DialogProjectContext {
  readonly slug: string;
  readonly canonicalRootPath: string;
}

export type DialogTextResult =
  | { readonly ok: true; readonly text: string; readonly redacted: boolean }
  | { readonly ok: false; readonly reason: "DIALOG_TEXT_TOO_LONG" };

export function buildDialogText(
  record: ApprovalRequestRecord,
  now: Date = new Date(),
  options?: { readonly projectContext?: DialogProjectContext },
): DialogTextResult {
  const msLeft = Date.parse(record.expiresAt) - now.getTime();
  const secondsLeft = msLeft > 0 ? Math.ceil(msLeft / 1000) : 0;
  const remaining = msLeft <= 0 ? "expired" : `in ${Math.floor(secondsLeft / 60)}m ${secondsLeft % 60}s`;
  const projectLine = options?.projectContext
    ? `Project: ${options.projectContext.slug} (${options.projectContext.canonicalRootPath})`
    : null;
  const lines = [
    ...(projectLine ? [projectLine] : []),
    `Action: ${record.action}`,
    `Code: ${record.shortCode}  (expires: ${remaining})`,
    "[BOUND EXECUTABLE EFFECT]",
    ...record.details.map((line) => `  - ${line}`),
    `[UNTRUSTED AGENT SUMMARY] ${record.summary}`,
    `action_hash: ${record.actionHash.slice(0, 12)}…  revision: ${record.revision}`,
    "",
    "Approve and execute now? (default: Reject)",
  ];
  // Scan the COMPLETE, untruncated text first (raw, escaped, and deobfuscated views) so a
  // token crossing the length boundary or split by control chars can never leak or be approved.
  const rawFullText = lines.join("\n");
  const fullText = lines.map((line) => escapeVisibleControlChars(line)).join("\n");
  const deobfuscated = lines.map((line) => stripControlAndBidiChars(line)).join("\n");
  if (
    scanTextForSecrets(rawFullText).length > 0 ||
    scanTextForSecrets(fullText).length > 0 ||
    scanTextForSecrets(deobfuscated).length > 0
  ) {
    const redacted = [
      ...(options?.projectContext
        ? [`Project: ${escapeVisibleControlChars(options.projectContext.slug)}`]
        : []),
      `Action: ${escapeVisibleControlChars(record.action)}`,
      `Code: ${escapeVisibleControlChars(record.shortCode)}  (expires: ${remaining})`,
      `action_hash: ${record.actionHash.slice(0, 12)}…  revision: ${record.revision}`,
      "[REDACTED: secret-like content detected — inspect safely via CLI]",
      "",
      "Approve and execute now? (default: Reject)",
    ].join("\n");
    return { ok: true, text: redacted, redacted: true };
  }
  if (fullText.length > MAX_DIALOG_TEXT_LENGTH) {
    return { ok: false, reason: "DIALOG_TEXT_TOO_LONG" };
  }
  return { ok: true, text: fullText, redacted: false };
}

export function defaultDialogRunner(binary: string, args: readonly string[]): DialogRunResult {
  const result = spawnSync(binary, [...args], DIALOG_SPAWN_OPTIONS);
  return {
    status: result.status,
    signal: result.signal ?? null,
    ...(result.error ? { error: result.error.message } : {}),
  };
}

/**
 * Single authoritative verdict mapper: any error (including empty error string or ETIMEDOUT)
 * or signal skips even when status is 0. Only clean exit 0 approves; clean exit 1 rejects.
 */
export function evaluateDialogResult(result: DialogRunResult): "approve" | "reject" | "skip" {
  if (result.error !== undefined || (result.signal !== null && result.signal !== undefined)) {
    return "skip";
  }
  if (result.status === 0) {
    return "approve";
  }
  if (result.status === 1) {
    return "reject";
  }
  return "skip";
}
