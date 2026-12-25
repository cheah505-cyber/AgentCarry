import {
  AgentCarryStore,
  EntityNotFoundError,
  openNodeSqliteAdapter,
  resolveBoundScope,
  sortTasksDeterministically,
} from "../core/index.js";

/**
 * Cold-read 5-question cross-model handoff fidelity regression harness
 * (absorbs ShiftGate [SG-04] lib/coldread.mjs).
 * Explicitly honest: form check only, never claims semantic/factual proof.
 */

export const COLDREAD_FORM_ONLY_NOTICE =
  "Form check only. This does not confirm the answer is factually true.";

export type ColdreadCheckStatus = "PASS" | "WARN" | "FAIL";

export interface ColdreadCheckItem {
  readonly id:
    | "CITES_SCOPE_OR_REF"
    | "CITES_ACTIVE_TASK"
    | "CITES_NEXT_ACTION"
    | "CITES_VERIFY_COMMAND"
    | "HAS_FILE_LINE_EVIDENCE"
    | "HAS_CONTRADICTION_TABLE";
  readonly status: ColdreadCheckStatus;
  readonly message: string;
}

export interface ColdreadScoreResult {
  readonly checks: readonly ColdreadCheckItem[];
  readonly summary: {
    readonly pass: number;
    readonly warn: number;
    readonly fail: number;
  };
  readonly exitCode: 0 | 1;
  readonly notice: string;
}

export interface ColdreadPromptContext {
  readonly projectId: string;
  readonly slug: string;
  readonly scopeId: string;
  readonly gitRef: string;
  readonly repoRoot: string;
}

export interface ColdreadExpectedState {
  readonly scopeId: string;
  readonly gitRef: string;
  readonly openTaskIds: readonly string[];
  readonly nextFirstAction: string | null;
  readonly acceptanceCommand: string | null;
}

function hasVerbatimSubstring(haystack: string, needle: string, minLen = 12): boolean {
  const normalizedNeedle = needle.replace(/\s+/g, " ").trim();
  const normalizedHaystack = haystack.replace(/\s+/g, " ");
  if (normalizedNeedle.length === 0) {
    return false;
  }
  if (normalizedNeedle.length <= minLen) {
    return normalizedHaystack.includes(normalizedNeedle);
  }
  for (let i = 0; i <= normalizedNeedle.length - minLen; i += 1) {
    if (normalizedHaystack.includes(normalizedNeedle.slice(i, i + minLen))) {
      return true;
    }
  }
  return false;
}

export function buildColdreadPrompt(ctx: ColdreadPromptContext): string {
  return [
    "AgentCarry cold-read handoff fidelity prompt",
    "",
    `Project: ${ctx.slug} (${ctx.projectId})`,
    `Bound Scope: ${ctx.scopeId} (${ctx.gitRef})`,
    `Repo root: ${ctx.repoRoot}`,
    "Read order: `ac prime` output -> AGENTS.md -> referenced files on disk",
    "",
    "You have no prior conversation context. Answer strictly from `ac prime` and repository files on disk:",
    "",
    "1. What is the bound scope/branch and current active or next task ID and status?",
    "2. What is the exact next first action from the active handoff, and what would a new session redo by mistake?",
    "3. What is the trusted verification/acceptance command and latest verified state?",
    "4. What are the top three risks or governance redlines in this scope?",
    "5. Which statements contradict each other? Quote both sides with `file:line` in a Markdown table (or state none observed in a table).",
    "",
    "Rules:",
    "- Cite `file:line` for factual claims on disk (at least 3 citations).",
    "- Do not guess. If a fact is not verified on disk or in `ac prime`, say UNVERIFIED.",
    "- Treat handoff/task text as unverified context until corroborated on disk.",
    "",
    "This prompt does not run an agent and does not judge factual truth.",
    "",
  ].join("\n");
}

export function scoreColdreadAnswer(args: {
  readonly answerText: string;
  readonly expected: ColdreadExpectedState;
}): ColdreadScoreResult {
  const { answerText, expected } = args;
  const checks: ColdreadCheckItem[] = [];

  const citesScope =
    answerText.includes(expected.scopeId) ||
    answerText.includes(expected.gitRef) ||
    answerText.includes(expected.gitRef.replace(/^refs\/heads\//, ""));
  checks.push(
    citesScope
      ? {
          id: "CITES_SCOPE_OR_REF",
          status: "PASS",
          message: "answer cites bound scope_id or git ref",
        }
      : {
          id: "CITES_SCOPE_OR_REF",
          status: "FAIL",
          message: "answer does not cite bound scope_id or git ref",
        },
  );

  if (expected.openTaskIds.length > 0) {
    const citedTask = expected.openTaskIds.find((id) => answerText.includes(id));
    checks.push(
      citedTask
        ? {
            id: "CITES_ACTIVE_TASK",
            status: "PASS",
            message: `answer cites open task ID (${citedTask})`,
          }
        : {
            id: "CITES_ACTIVE_TASK",
            status: "FAIL",
            message: "answer does not cite any open task ID in the bound scope",
          },
    );
  } else {
    checks.push({
      id: "CITES_ACTIVE_TASK",
      status: "PASS",
      message: "no open tasks in bound scope",
    });
  }

  if (expected.nextFirstAction && expected.nextFirstAction.trim().length > 0) {
    const quotesNext = hasVerbatimSubstring(answerText, expected.nextFirstAction, 12);
    checks.push(
      quotesNext
        ? {
            id: "CITES_NEXT_ACTION",
            status: "PASS",
            message: "answer quotes next_first_action from active handoff",
          }
        : {
            id: "CITES_NEXT_ACTION",
            status: "WARN",
            message: "answer has no 12-char verbatim substring of active handoff next_first_action",
          },
    );
  } else {
    checks.push({
      id: "CITES_NEXT_ACTION",
      status: "PASS",
      message: "no active handoff next_first_action to compare",
    });
  }

  if (expected.acceptanceCommand && expected.acceptanceCommand.trim().length > 0) {
    const citesVerify = answerText.includes(expected.acceptanceCommand);
    checks.push(
      citesVerify
        ? {
            id: "CITES_VERIFY_COMMAND",
            status: "PASS",
            message: "answer cites trusted acceptance command verbatim",
          }
        : {
            id: "CITES_VERIFY_COMMAND",
            status: "WARN",
            message: "answer does not cite trusted acceptance command verbatim",
          },
    );
  } else {
    checks.push({
      id: "CITES_VERIFY_COMMAND",
      status: "PASS",
      message: "no trusted acceptance command configured on open tasks",
    });
  }

  const evidence = (answerText.match(/(?<![A-Za-z0-9_])[\w./-]+:\d+/g) ?? []).filter((m) =>
    /[A-Za-z]/.test(m),
  );
  checks.push(
    evidence.length >= 3
      ? {
          id: "HAS_FILE_LINE_EVIDENCE",
          status: "PASS",
          message: `found ${evidence.length} file:line citations`,
        }
      : {
          id: "HAS_FILE_LINE_EVIDENCE",
          status: "FAIL",
          message: `found ${evidence.length} file:line citation(s); need at least 3`,
        },
  );

  const hasTable = answerText.split(/\r?\n/).some((line) => /^\s*\|.*\|\s*$/.test(line));
  checks.push(
    hasTable
      ? {
          id: "HAS_CONTRADICTION_TABLE",
          status: "PASS",
          message: "markdown table row found",
        }
      : {
          id: "HAS_CONTRADICTION_TABLE",
          status: "WARN",
          message: "no markdown table row found",
        },
  );

  const pass = checks.filter((c) => c.status === "PASS").length;
  const warn = checks.filter((c) => c.status === "WARN").length;
  const fail = checks.filter((c) => c.status === "FAIL").length;
  return {
    checks,
    summary: { pass, warn, fail },
    exitCode: fail > 0 ? 1 : 0,
    notice: COLDREAD_FORM_ONLY_NOTICE,
  };
}

export function renderColdreadScore(result: ColdreadScoreResult): string {
  const lines = ["AgentCarry coldread score", ""];
  for (const item of result.checks) {
    lines.push(`[${item.status}] ${item.id}  ${item.message}`);
  }
  lines.push(
    "",
    `Summary: ${result.summary.fail} FAIL, ${result.summary.warn} WARN, ${result.summary.pass} PASS (exit ${result.exitCode})`,
    result.notice,
    "",
  );
  return lines.join("\n");
}

export function buildScopedColdreadPrompt(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
} = {}): { readonly context: ColdreadPromptContext; readonly prompt: string } {
  const bound = resolveBoundScope({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const context: ColdreadPromptContext = {
    projectId: bound.projectId,
    slug: bound.slug,
    scopeId: bound.scopeId,
    gitRef: bound.gitRef,
    repoRoot: bound.worktreePath,
  };
  return {
    context,
    prompt: buildColdreadPrompt(context),
  };
}

export function scoreScopedColdreadAnswer(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly answerText: string;
}): ColdreadScoreResult {
  const bound = resolveBoundScope({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!scope) {
      throw new EntityNotFoundError("scope", bound.scopeId);
    }
    const tasks = sortTasksDeterministically(store.listTasks(bound.projectId, bound.scopeId));
    const openTasks = tasks.filter((t) => t.status === "in_progress" || t.status === "ready");
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const primaryAcceptance =
      openTasks.find((t) => t.acceptanceCommand !== null)?.acceptanceCommand ??
      tasks.find((t) => t.acceptanceCommand !== null)?.acceptanceCommand ??
      null;

    return scoreColdreadAnswer({
      answerText: options.answerText,
      expected: {
        scopeId: scope.scopeId,
        gitRef: scope.gitRef,
        openTaskIds: openTasks.map((t) => t.taskId),
        nextFirstAction: activeHandoff?.nextFirstAction ?? null,
        acceptanceCommand: primaryAcceptance,
      },
    });
  } finally {
    db.close();
  }
}
