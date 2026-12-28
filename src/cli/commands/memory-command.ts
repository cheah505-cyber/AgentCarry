import { parseArgs } from "node:util";

import {
  addScopedMemory,
  confirmScopedMemory,
  estimateReservedPrimeBaseTokens,
  getScopedMemoryHistory,
  lintScopedMemories,
  listScopedMemories,
  reviseScopedMemory,
  searchScopedMemories,
  promoteScopedMemory,
  quarantineScopedMemory,
  resolveBoundScope,
  retireScopedMemory,
  sha256Hex,
  showScopedMemory,
  type BoundScopeResolution,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryState,
  type MemoryTier,
} from "../../core/index.js";
import {
  buildCliActor,
  emitInvalidArgsError,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  summarizeHistoryPayload,
  type CliIo,
} from "../shared.js";

const MEMORY_HELP_TEXT = `Usage:
  ac memory add --title <text> --body <text> --origin-why <text> --trigger-cond <text> [options]
  ac memory list [--tier L1_HOT|L2_WARM|L3_COLD] [--state active|proposed|quarantined|superseded|archived] [--category <cat>] [common]
  ac memory search <query> [--tier <tier>] [--state <state>] [--category <cat>] [--limit <n>] [common]
  ac memory show <entryId> [common]
  ac memory history <entryId> [--json] [common]
  ac memory promote <entryId> --human-approved-policy [--origin-why <text>] [--trigger-cond <text>] [--anchor <kind:ref>] [--replace <entryId>] [--allow-from-quarantine] [common]
  ac memory quarantine <entryId> --reason <text> [--human-approved-policy] [--reexport | --no-reexport] [common]
  ac memory revise <entryId> [--title <text>] [--body <text>] [--origin-why <text>] [--trigger-cond <text>] [--category <cat>] [--anchor <kind:ref>] [--path-glob <pattern>] [--propose | --human-approved-policy] [common]
  ac memory confirm <entryId> [--note <text>] --human-approved-policy [common]
  ac memory retire <entryId> --reason <text> [--human-approved-policy] [--reexport | --no-reexport] [common]
  ac memory lint [--state active|proposed|quarantined|superseded|archived] [common]

Manage project memory entries with deterministic write-gate security invariants:
- High-confidence secrets are hard-blocked across all tiers (zero plaintext persistence).
- L1_HOT requires parseable structured evidence anchors in origin_why, concrete trigger_cond,
  L4_HUMAN_VERIFIED approval (--human-approved-policy with interactive TTY confirmation),
  and transactional zero-sum replacement (--replace) once L1 slots or tokens reach ceiling.
- Quarantined or superseded entries are never injected into "ac prime" or PROJECT_INDEX.md.
- Search matches literal text in title, body, origin_why, and trigger_cond (SQLite LIKE is ASCII case-insensitive); default states are active and superseded. Use "-- <query>" for queries starting with "-".

Add Options:
  --id <entryId>           Optional custom entry ID
  --tier <tier>            L1_HOT | L2_WARM | L3_COLD (default: L2_WARM)
  --category <cat>         overview | convention | friction | module_map | decision (default: convention)
  --title <text>           Concise memory title (required)
  --body <text>            Memory body content (required)
  --origin-why <text>      Reason + structured evidence anchor for L1 (e.g. task:AC-007, adr:DEC-06, commit:484c5c4, file:src/a.ts:10)
  --anchor <kind:ref>      Additional structured evidence anchor (repeatable)
  --path-glob <pattern>    POSIX relative glob for path-scoped L2_WARM rules (repeatable; e.g. src/security/**)
  --trigger-cond <text>    Concrete scenario/path/command when this memory applies (required)
  --propose                Stage L1 entry as proposed instead of direct activation
  --replace <entryId>      Active same-tier entry ID to supersede atomically (repeatable)
  --source-origin <origin> Provenance tag (e.g. external:pr_comment forces untrusted classification)
  --human-approved-policy  Confirm via interactive TTY to authorize L4_HUMAN_VERIFIED L1 write/promotion

Revise / Confirm / Retire / Lint Notes:
  - revise stages a new proposal by default (old active rule stays active); with
    --human-approved-policy (interactive TTY) it atomically activates the revised rule and
    supersedes the old entry. Approval-time anchor snapshots live only in append-only audit_events.
  - confirm records a human review event and refreshes the anchor baseline snapshot without
    mutating evidence_anchors_json or the entry content.
  - retire transitions an entry to terminal state "archived"; archived/superseded entries can
    never be quarantined or revived.
  - lint is strictly read-only and reports stale/drifted anchors and orphaned path globs.

Common Options:
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --actor-id <id>          Actor identifier (default: cli:local)
  --idempotency-key <key>  Optional idempotency key for mutating operations
  --json                   Emit machine-readable JSON output
  -h, --help               Show memory help
`;

const VALID_MEMORY_TIERS = new Set<MemoryTier>(["L1_HOT", "L2_WARM", "L3_COLD"]);
const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "overview",
  "convention",
  "friction",
  "module_map",
  "decision",
]);
const VALID_MEMORY_STATES = new Set<MemoryState>([
  "active",
  "proposed",
  "quarantined",
  "superseded",
  "archived",
]);

/**
 * Scope binding every memory ticket carries so the approver executes against the same
 * scope/worktree the requester saw. The prime-overhead reserve is only computed (read-only)
 * when a human-approved L1 activation actually needs it.
 */
function pendingMemoryScopeFields(args: {
  readonly boundScope: BoundScopeResolution;
  readonly needsReservedPrimeBaseTokens: boolean;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    scopeId: args.boundScope.scopeId,
    worktreePath: args.boundScope.worktreePath,
  };
  if (args.needsReservedPrimeBaseTokens) {
    const reserved = estimateReservedPrimeBaseTokens({ boundScope: args.boundScope });
    if (reserved !== undefined) {
      fields.reservedPrimeBaseTokens = reserved;
    }
  }
  return fields;
}

export function handleMemoryCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(MEMORY_HELP_TEXT);
    return 0;
  }

  if (sub === "search") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest], allowPositionals: true,
        options: {
          tier: { type: "string" }, state: { type: "string" }, category: { type: "string" },
          limit: { type: "string" }, cwd: { type: "string" }, home: { type: "string" },
          json: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory search": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) { io.stdout(MEMORY_HELP_TEXT); return 0; }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "tier", "state", "category", "limit"], io)) return 2;
    const query = parsed.positionals[0];
    if (parsed.positionals.length !== 1 || !query?.trim() || query.includes("\0") || [...query].length > 256) {
      io.stderr("Search requires one nonempty non-NUL query of at most 256 Unicode characters.\n");
      return 2;
    }
    const tier = parsed.values.tier as MemoryTier | undefined;
    const state = parsed.values.state as MemoryState | undefined;
    const category = parsed.values.category as MemoryCategory | undefined;
    if ((tier !== undefined && !VALID_MEMORY_TIERS.has(tier)) ||
        (state !== undefined && !VALID_MEMORY_STATES.has(state)) ||
        (category !== undefined && !VALID_MEMORY_CATEGORIES.has(category))) {
      io.stderr("Invalid memory search filter.\n");
      return 2;
    }
    let limit = 20;
    if (typeof parsed.values.limit === "string") {
      const value = parsePositiveIntFlag(parsed.values.limit, "limit", io);
      if (value === null || value > 100) {
        if (value !== null) io.stderr("--limit must not exceed 100.\n");
        return 2;
      }
      limit = value;
    }
    try {
      const result = searchScopedMemories({
        query, limit,
        ...(tier !== undefined ? { tier } : {}),
        ...(state !== undefined ? { state } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      if (parsed.values.json) io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      else if (!result.count) io.stdout("No memory entries matched.\n");
      else {
        for (const entry of result.entries) {
          io.stdout(`[${sanitizeTerminalInline(entry.tier)}][${sanitizeTerminalInline(entry.state)}][${sanitizeTerminalInline(entry.category)}] ${sanitizeTerminalInline(entry.entryId)} (rev=${entry.revision}) ${sanitizeTerminalInline(entry.title)} — ${sanitizeTerminalInline(entry.body).slice(0, 200)}\n`);
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory search failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "list") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          tier: { type: "string" },
          state: { type: "string" },
          category: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory list": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }

    const tier = typeof parsed.values.tier === "string" ? parsed.values.tier : undefined;
    if (tier !== undefined && !VALID_MEMORY_TIERS.has(tier as MemoryTier)) {
      io.stderr(`Invalid --tier "${tier}" (expected L1_HOT, L2_WARM, or L3_COLD)\n`);
      return 2;
    }
    const state = typeof parsed.values.state === "string" ? parsed.values.state : undefined;
    if (state !== undefined && !VALID_MEMORY_STATES.has(state as MemoryState)) {
      io.stderr(
        `Invalid --state "${state}" (expected active, proposed, quarantined, superseded, or archived)\n`,
      );
      return 2;
    }
    const category = typeof parsed.values.category === "string" ? parsed.values.category : undefined;
    if (category !== undefined && !VALID_MEMORY_CATEGORIES.has(category as MemoryCategory)) {
      io.stderr(
        `Invalid --category "${category}" (expected overview, convention, friction, module_map, or decision)\n`,
      );
      return 2;
    }

    try {
      const result = listScopedMemories({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        filter: {
          ...(tier !== undefined ? { tier: tier as MemoryTier } : {}),
          ...(state !== undefined ? { state: state as MemoryState } : {}),
          ...(category !== undefined ? { category: category as MemoryCategory } : {}),
        },
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.entries.length === 0) {
        io.stdout(`No memory entries matched in project ${result.projectId}.\n`);
      } else {
        for (const entry of result.entries) {
          io.stdout(
            `[${sanitizeTerminalInline(entry.tier)}][${sanitizeTerminalInline(entry.state)}][${sanitizeTerminalInline(entry.category)}] ${sanitizeTerminalInline(entry.entryId)} (rev=${entry.revision}, trust=${sanitizeTerminalInline(entry.trustLevel)}, tokens=${entry.tokenCount}): ${sanitizeTerminalInline(entry.title)}\n`,
          );
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory list failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
      return 1;
    }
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
      return emitInvalidArgsError("ac memory show", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory show" requires exactly one <entryId>\n`);
      return 2;
    }
    try {
      const result = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      if (parsed.values.json) {
        // Project only public fields; never leak internal boundScope (local DB path / instance IDs).
        io.stdout(
          `${JSON.stringify(
            {
              projectId: result.projectId,
              scopeId: result.scopeId,
              entry: result.entry,
            },
            null,
            2,
          )}\n`,
        );
      } else {
        const e = result.entry;
        io.stdout(
          [
            `Memory ${sanitizeTerminalInline(e.entryId)} [${sanitizeTerminalInline(e.tier)}/${sanitizeTerminalInline(e.state)}/${sanitizeTerminalInline(e.category)}] (rev=${e.revision}, tokens=${e.tokenCount})`,
            `  Title:       ${sanitizeTerminalInline(e.title)}`,
            `  Trust:       ${sanitizeTerminalInline(e.trustLevel)} (source=${sanitizeTerminalInline(e.sourceOrigin)})`,
            `  Trigger:     ${sanitizeTerminalInline(e.triggerCond)}`,
            `  Origin Why:  ${sanitizeTerminalInline(e.originWhy)}`,
            `  Anchors:     ${e.evidenceAnchors.map((a) => sanitizeTerminalInline(a.raw)).join(", ") || "(none)"}`,
            ...(e.quarantineReason ? [`  Quarantine:  ${sanitizeTerminalInline(e.quarantineReason)}`] : []),
            ...(e.supersededByEntryId ? [`  Superseded:  ${sanitizeTerminalInline(e.supersededByEntryId)}`] : []),
            `  Body:        ${sanitizeTerminalInline(e.body)}`,
            "",
          ].join("\n"),
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory show failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
      return 1;
    }
  }

  if (sub === "history") {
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
      return emitInvalidArgsError("ac memory history", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory history" requires exactly one <entryId>\n`);
      return 2;
    }
    try {
      const result = getScopedMemoryHistory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const entry = result.entry;
        io.stdout(
          `Memory ${sanitizeTerminalInline(entry.entryId)} [${sanitizeTerminalInline(entry.tier)}/${sanitizeTerminalInline(entry.state)}] (rev=${entry.revision}) ${sanitizeTerminalInline(entry.title)} — ${result.events.length} event(s)\n`,
        );
        for (const event of result.events) {
          io.stdout(
            `  #${event.seq} ${sanitizeTerminalInline(event.createdAt)} ${sanitizeTerminalInline(event.eventType)} rev=${event.entityRevision} actor=${sanitizeTerminalInline(event.actorType)}:${sanitizeTerminalInline(event.actorId)} payload=${summarizeHistoryPayload(event.payload)}\n`,
          );
        }
      }
      return 0;
    } catch (error) {
      io.stderr(
        `ac memory history failed: ${sanitizeTerminalInline((error as Error).message)}\n`,
      );
      return 1;
    }
  }

  if (sub === "lint") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          state: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac memory lint", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "state"], io)) {
      return 2;
    }
    const stateRaw = typeof parsed.values.state === "string" ? parsed.values.state : undefined;
    if (stateRaw !== undefined && !VALID_MEMORY_STATES.has(stateRaw as MemoryState)) {
      io.stderr(
        `Invalid --state "${stateRaw}" (expected active, proposed, quarantined, superseded, or archived)\n`,
      );
      return 2;
    }
    try {
      const result = lintScopedMemories({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(stateRaw !== undefined ? { state: stateRaw as MemoryState } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Memory lint (${sanitizeTerminalInline(result.state)}): checked=${result.checkedEntries}, findings=${result.findings.length} (error=${result.summary.error}, warn=${result.summary.warn}, info=${result.summary.info})\n`,
        );
        for (const finding of result.findings) {
          io.stdout(
            `[${finding.severity}] ${finding.code} ${sanitizeTerminalInline(finding.entryId)} (${sanitizeTerminalInline(finding.title)}): ${sanitizeTerminalInline(finding.message)}${finding.suggestion ? `\n  -> ${sanitizeTerminalInline(finding.suggestion)}` : ""}\n`,
          );
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory lint failed: ${sanitizeTerminalInline((error as Error).message)}\n`);
      return 1;
    }
  }

  if (sub === "revise") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          title: { type: "string" },
          body: { type: "string" },
          "origin-why": { type: "string" },
          anchor: { type: "string", multiple: true },
          "trigger-cond": { type: "string" },
          category: { type: "string" },
          "path-glob": { type: "string", multiple: true },
          "expected-revision": { type: "string" },
          propose: { type: "boolean", default: false },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac memory revise", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        [
          "cwd",
          "home",
          "actor-id",
          "idempotency-key",
          "title",
          "body",
          "origin-why",
          "trigger-cond",
          "category",
          "expected-revision",
        ],
        io,
      )
    ) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory revise" requires exactly one <entryId>\n`);
      return 2;
    }
    if (parsed.values.propose === true && parsed.values["human-approved-policy"] === true) {
      io.stderr(`Cannot pass both --propose and --human-approved-policy\n`);
      return 2;
    }
    const categoryRaw = typeof parsed.values.category === "string" ? parsed.values.category : undefined;
    if (categoryRaw !== undefined && !VALID_MEMORY_CATEGORIES.has(categoryRaw as MemoryCategory)) {
      io.stderr(
        `Invalid --category "${categoryRaw}" (expected overview, convention, friction, module_map, or decision)\n`,
      );
      return 2;
    }
    const anchors = Array.isArray(parsed.values.anchor)
      ? parsed.values.anchor.filter((v): v is string => typeof v === "string")
      : [];
    const pathGlobs = Array.isArray(parsed.values["path-glob"])
      ? parsed.values["path-glob"].filter((v): v is string => typeof v === "string")
      : [];
    if (
      parsed.values.title === undefined &&
      parsed.values.body === undefined &&
      parsed.values["origin-why"] === undefined &&
      parsed.values["trigger-cond"] === undefined &&
      categoryRaw === undefined &&
      parsed.values.anchor === undefined &&
      parsed.values["path-glob"] === undefined
    ) {
      io.stderr(
        `"ac memory revise" requires at least one field flag (--title, --body, --origin-why, --trigger-cond, --category, --anchor, or --path-glob)\n`,
      );
      return 2;
    }
    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }

    let preloadedEntry: MemoryEntryRecord;
    let preloadedScope: BoundScopeResolution;
    try {
      const preloaded = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      preloadedEntry = preloaded.entry;
      preloadedScope = preloaded.boundScope;
    } catch (error) {
      io.stderr(`ac memory revise failed: ${(error as Error).message}\n`);
      return 1;
    }
    if (preloadedEntry.state !== "active" && preloadedEntry.state !== "proposed") {
      io.stderr(
        `Cannot revise memory entry "${entryId}" from state "${preloadedEntry.state}"\n`,
      );
      return 1;
    }
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;
    const activateReplacement = parsed.values["human-approved-policy"] === true;

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: activateReplacement,
      approvalRequest: {
        action:
          preloadedEntry.pathGlobs.length > 0
            ? "memory.revise.l2_scoped_active"
            : "memory.revise.l1_active",
        summary: `${activateReplacement ? "Atomically replace" : "Stage proposal revision for"} memory entry "${entryId}" (rev=${lockedRevision})`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `mode=${activateReplacement ? "activate_replacement" : "propose_only"}`,
          `tier=${preloadedEntry.tier}`,
          `old_title=${preloadedEntry.title}`,
          `old_body=${preloadedEntry.body}`,
          `old_origin_why=${preloadedEntry.originWhy}`,
          `old_trigger_cond=${preloadedEntry.triggerCond}`,
          `old_path_globs=${preloadedEntry.pathGlobs.join(", ") || "(none)"}`,
          ...(typeof parsed.values.title === "string" ? [`new_title=${parsed.values.title}`] : []),
          ...(typeof parsed.values.body === "string" ? [`new_body=${parsed.values.body}`] : []),
          ...(typeof parsed.values["origin-why"] === "string"
            ? [`new_origin_why=${parsed.values["origin-why"]}`]
            : []),
          ...(typeof parsed.values["trigger-cond"] === "string"
            ? [`new_trigger_cond=${parsed.values["trigger-cond"]}`]
            : []),
          ...(categoryRaw !== undefined ? [`new_category=${categoryRaw}`] : []),
          ...(anchors.length > 0 ? [`new_anchors=${anchors.join(", ")}`] : []),
          ...(pathGlobs.length > 0 ? [`new_path_globs=${pathGlobs.join(", ")}`] : []),
        ],
        pendingPayload: {
          ...pendingMemoryScopeFields({
            boundScope: preloadedScope,
            needsReservedPrimeBaseTokens:
              activateReplacement &&
              preloadedEntry.tier === "L1_HOT" &&
              preloadedEntry.pathGlobs.length === 0,
          }),
          entryId,
          expectedRevision: lockedRevision,
          expectedContentHash: lockedContentHash,
          ...(typeof parsed.values.title === "string" ? { title: parsed.values.title } : {}),
          ...(typeof parsed.values.body === "string" ? { body: parsed.values.body } : {}),
          ...(typeof parsed.values["origin-why"] === "string"
            ? { originWhy: parsed.values["origin-why"] }
            : {}),
          ...(parsed.values.anchor !== undefined ? { extraAnchors: anchors } : {}),
          ...(typeof parsed.values["trigger-cond"] === "string"
            ? { triggerCond: parsed.values["trigger-cond"] }
            : {}),
          ...(categoryRaw !== undefined ? { category: categoryRaw } : {}),
          ...(parsed.values["path-glob"] !== undefined ? { pathGlobs } : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:revise",
      pendingBoundScope: preloadedScope,
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = reviseScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        ...(typeof parsed.values.title === "string" ? { title: parsed.values.title } : {}),
        ...(typeof parsed.values.body === "string" ? { body: parsed.values.body } : {}),
        ...(typeof parsed.values["origin-why"] === "string"
          ? { originWhy: parsed.values["origin-why"] }
          : {}),
        ...(parsed.values.anchor !== undefined ? { extraAnchors: anchors } : {}),
        ...(typeof parsed.values["trigger-cond"] === "string"
          ? { triggerCond: parsed.values["trigger-cond"] }
          : {}),
        ...(categoryRaw !== undefined ? { category: categoryRaw as MemoryCategory } : {}),
        ...(parsed.values["path-glob"] !== undefined ? { pathGlobs } : {}),
        activateReplacement,
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const rec = result.record;
        io.stdout(
          `Revised memory ${result.revisedFromEntryId} -> ${rec.entryId} [${rec.tier}/${rec.state}] (tokens=${rec.tokenCount}, rev=${rec.revision}, replayed=${result.replayed}, supersededOld=${result.supersededOldEntry})\n`,
        );
        if (rec.state === "proposed") {
          const replacePart =
            !result.supersededOldEntry && preloadedEntry.state === "active"
              ? ` --replace ${result.revisedFromEntryId}`
              : "";
          io.stdout(
            `Review the proposal, then promote with "ac memory promote ${rec.entryId}${replacePart} --human-approved-policy"\n`,
          );
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory revise failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "confirm") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          note: { type: "string" },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac memory confirm", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "actor-id", "idempotency-key", "note", "expected-revision"],
        io,
      )
    ) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory confirm" requires exactly one <entryId>\n`);
      return 2;
    }
    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }
    let preloadedEntry: MemoryEntryRecord;
    let preloadedScope: BoundScopeResolution;
    try {
      const preloaded = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      preloadedEntry = preloaded.entry;
      preloadedScope = preloaded.boundScope;
    } catch (error) {
      io.stderr(`ac memory confirm failed: ${(error as Error).message}\n`);
      return 1;
    }
    if (preloadedEntry.state !== "active") {
      io.stderr(
        `Cannot confirm memory entry "${entryId}" in state "${preloadedEntry.state}"; only active entries can be confirmed\n`,
      );
      return 1;
    }
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;
    const note = typeof parsed.values.note === "string" ? parsed.values.note.trim() : undefined;
    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.confirm.review",
        summary: `Record human review and refresh anchor baseline for "${entryId}" (rev=${lockedRevision})`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `tier=${preloadedEntry.tier}`,
          `title=${preloadedEntry.title}`,
          `anchors=${preloadedEntry.evidenceAnchors.map((a) => a.raw).join(", ") || "(none)"}`,
          ...(note ? [`note=${note}`] : []),
        ],
        pendingPayload: {
          ...pendingMemoryScopeFields({
            boundScope: preloadedScope,
            needsReservedPrimeBaseTokens: false,
          }),
          entryId,
          expectedRevision: lockedRevision,
          expectedContentHash: lockedContentHash,
          ...(note ? { note } : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:confirm",
      pendingBoundScope: preloadedScope,
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }
    try {
      const result = confirmScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        ...(note ? { note } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Confirmed memory ${result.record.entryId} (rev=${result.record.revision}, replayed=${result.replayed}); anchor baseline snapshot refreshed.\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory confirm failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "retire") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          reason: { type: "string" },
          reexport: { type: "boolean", default: false },
          "no-reexport": { type: "boolean", default: false },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac memory retire", io);
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "actor-id", "idempotency-key", "expected-revision"],
        io,
      )
    ) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory retire" requires exactly one <entryId>\n`);
      return 2;
    }
    const reason = typeof parsed.values.reason === "string" ? parsed.values.reason.trim() : "";
    if (!reason) {
      io.stderr(`"ac memory retire" requires non-empty --reason <text>\n`);
      return 2;
    }
    if (parsed.values.reexport === true && parsed.values["no-reexport"] === true) {
      io.stderr(`Cannot pass both --reexport and --no-reexport\n`);
      return 2;
    }
    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }
    let preloadedEntry: MemoryEntryRecord;
    let preloadedScope: BoundScopeResolution;
    try {
      const preloaded = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      preloadedEntry = preloaded.entry;
      preloadedScope = preloaded.boundScope;
    } catch (error) {
      io.stderr(`ac memory retire failed: ${(error as Error).message}\n`);
      return 1;
    }
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;
    const reexportIndex =
      parsed.values["no-reexport"] === true
        ? false
        : parsed.values.reexport === true
          ? true
          : undefined;
    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.retire.active",
        summary: `Retire (archive) memory entry "${entryId}" [${preloadedEntry.tier}/${preloadedEntry.state}] (rev=${lockedRevision})`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `tier=${preloadedEntry.tier}`,
          `state=${preloadedEntry.state}`,
          `title=${preloadedEntry.title}`,
          `anchors=${preloadedEntry.evidenceAnchors.map((a) => a.raw).join(", ") || "(none)"}`,
          `reason=${reason}`,
        ],
        pendingPayload: {
          ...pendingMemoryScopeFields({
            boundScope: preloadedScope,
            needsReservedPrimeBaseTokens: false,
          }),
          entryId,
          expectedRevision: lockedRevision,
          expectedContentHash: lockedContentHash,
          reason,
          ...(reexportIndex !== undefined ? { reexportIndex } : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:retire",
      pendingBoundScope: preloadedScope,
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }
    try {
      const result = retireScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        reason,
        ...(reexportIndex !== undefined ? { reexportIndex } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Retired memory ${result.record.entryId} (state=${result.record.state}, rev=${result.record.revision}, reexport=${result.reexportStatus})\n`,
        );
      }
      if (result.reexportStatus === "conflict") {
        io.stderr(
          `Retire committed in SQLite, but PROJECT_INDEX.md re-export conflicted:\n${result.reexportConflictMessage ?? ""}\n`,
        );
        return 1;
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory retire failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "add") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          id: { type: "string" },
          tier: { type: "string" },
          category: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          "origin-why": { type: "string" },
          anchor: { type: "string", multiple: true },
          "path-glob": { type: "string", multiple: true },
          "trigger-cond": { type: "string" },
          propose: { type: "boolean", default: false },
          replace: { type: "string", multiple: true },
          "source-origin": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory add": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }

    const tierRaw = typeof parsed.values.tier === "string" ? parsed.values.tier : "L2_WARM";
    if (!VALID_MEMORY_TIERS.has(tierRaw as MemoryTier)) {
      io.stderr(`Invalid --tier "${tierRaw}" (expected L1_HOT, L2_WARM, or L3_COLD)\n`);
      return 2;
    }
    const categoryRaw =
      typeof parsed.values.category === "string" ? parsed.values.category : "convention";
    if (!VALID_MEMORY_CATEGORIES.has(categoryRaw as MemoryCategory)) {
      io.stderr(
        `Invalid --category "${categoryRaw}" (expected overview, convention, friction, module_map, or decision)\n`,
      );
      return 2;
    }

    const title = typeof parsed.values.title === "string" ? parsed.values.title.trim() : "";
    const body = typeof parsed.values.body === "string" ? parsed.values.body.trim() : "";
    const originWhy =
      typeof parsed.values["origin-why"] === "string" ? parsed.values["origin-why"].trim() : "";
    const triggerCond =
      typeof parsed.values["trigger-cond"] === "string" ? parsed.values["trigger-cond"].trim() : "";
    if (!title || !body || !originWhy || !triggerCond) {
      io.stderr(
        `"ac memory add" requires non-empty --title, --body, --origin-why, and --trigger-cond\n`,
      );
      return 2;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "id", "actor-id", "idempotency-key", "source-origin"],
        io,
      )
    ) {
      return 2;
    }

    const anchors = Array.isArray(parsed.values.anchor)
      ? parsed.values.anchor.filter((v): v is string => typeof v === "string")
      : [];
    const pathGlobs = Array.isArray(parsed.values["path-glob"])
      ? parsed.values["path-glob"].filter((v): v is string => typeof v === "string")
      : [];
    const replaceIds = Array.isArray(parsed.values.replace)
      ? parsed.values.replace.filter((v): v is string => typeof v === "string")
      : [];
    const sourceOrigin =
      typeof parsed.values["source-origin"] === "string" && parsed.values["source-origin"].trim()
        ? parsed.values["source-origin"].trim()
        : "cli:memory:add";

    const candidateContentHash = sha256Hex({
      entryId: typeof parsed.values.id === "string" ? parsed.values.id : null,
      tier: tierRaw,
      category: categoryRaw,
      title,
      body,
      originWhy,
      anchors,
      ...(pathGlobs.length > 0 ? { pathGlobs } : {}),
      triggerCond,
      replaceIds,
    });

    let pendingScope: BoundScopeResolution | undefined;
    if (parsed.values["human-approved-policy"] === true) {
      try {
        const bound = resolveBoundScope({
          ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
          ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        });
        pendingScope = bound;
      } catch (error) {
        io.stderr(`ac memory add failed: ${(error as Error).message}\n`);
        return 1;
      }
    }

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.add.l1_active",
        summary: `Approve L4_HUMAN_VERIFIED memory write "${title}" (tier=${tierRaw})`,
        details: [
          `tier=${tierRaw}`,
          `category=${categoryRaw}`,
          `content_hash=${candidateContentHash}`,
          `title=${title}`,
          `body=${body}`,
          `origin_why=${originWhy}`,
          ...(anchors.length > 0 ? [`anchors=${anchors.join(", ")}`] : []),
          ...(pathGlobs.length > 0 ? [`path_globs=${pathGlobs.join(", ")}`] : []),
          `trigger_cond=${triggerCond}`,
          ...(replaceIds.length > 0 ? [`replace=${replaceIds.join(", ")}`] : []),
        ],
        pendingPayload: {
          ...(pendingScope
            ? pendingMemoryScopeFields({
                boundScope: pendingScope,
                needsReservedPrimeBaseTokens: tierRaw === "L1_HOT",
              })
            : {}),
          ...(typeof parsed.values.id === "string" ? { entryId: parsed.values.id } : {}),
          tier: tierRaw,
          category: categoryRaw,
          title,
          body,
          originWhy,
          ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
          ...(pathGlobs.length > 0 ? { pathGlobs } : {}),
          triggerCond,
          ...(parsed.values.propose === true ? { proposeOnly: true } : {}),
          ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin,
      ...(pendingScope !== undefined ? { pendingBoundScope: pendingScope } : {}),
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = addScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values.id === "string" ? { entryId: parsed.values.id } : {}),
        tier: tierRaw as MemoryTier,
        category: categoryRaw as MemoryCategory,
        title,
        body,
        originWhy,
        ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
        ...(pathGlobs.length > 0 ? { pathGlobs } : {}),
        triggerCond,
        ...(parsed.values.propose === true ? { proposeOnly: true } : {}),
        ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.quarantined) {
        io.stderr(
          `Blocked & quarantined memory ${result.record.entryId} (event=${result.eventId}): ${result.quarantineReason}\n`,
        );
      } else {
        const replacedNote =
          result.supersededEntryIds.length > 0
            ? `, superseded=[${result.supersededEntryIds.join(", ")}]`
            : "";
        io.stdout(
          `Saved memory ${result.record.entryId} [${result.record.tier}/${result.record.state}] (tokens=${result.record.tokenCount}, rev=${result.record.revision}${replacedNote}, replayed=${result.replayed})\n`,
        );
      }
      return result.quarantined ? 1 : 0;
    } catch (error) {
      io.stderr(`ac memory add failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "promote") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          "origin-why": { type: "string" },
          anchor: { type: "string", multiple: true },
          "trigger-cond": { type: "string" },
          replace: { type: "string", multiple: true },
          "allow-from-quarantine": { type: "boolean", default: false },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory promote": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "actor-id", "idempotency-key", "origin-why", "trigger-cond"],
        io,
      )
    ) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory promote" requires exactly one <entryId>\n`);
      return 2;
    }

    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }
    const anchors = Array.isArray(parsed.values.anchor)
      ? parsed.values.anchor.filter((v): v is string => typeof v === "string")
      : [];
    const replaceIds = Array.isArray(parsed.values.replace)
      ? parsed.values.replace.filter((v): v is string => typeof v === "string")
      : [];

    // Preload exact target snapshot BEFORE human approval so approval displays actual content
    // and binds revision + content_hash against TOCTOU mutation during review (Codex H5).
    let preloadedEntry: MemoryEntryRecord;
    let preloadedScope: BoundScopeResolution;
    try {
      const preloaded = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      preloadedEntry = preloaded.entry;
      preloadedScope = preloaded.boundScope;
    } catch (error) {
      io.stderr(`ac memory promote failed: ${(error as Error).message}\n`);
      return 1;
    }
    const effectiveOriginWhy =
      typeof parsed.values["origin-why"] === "string"
        ? parsed.values["origin-why"]
        : preloadedEntry.originWhy;
    const effectiveTriggerCond =
      typeof parsed.values["trigger-cond"] === "string"
        ? parsed.values["trigger-cond"]
        : preloadedEntry.triggerCond;
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;

    const targetTier = preloadedEntry.pathGlobs.length > 0 ? "L2_WARM" : "L1_HOT";
    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: targetTier === "L2_WARM" ? "memory.promote.l2_scoped_active" : "memory.promote.l1_active",
        summary: `Promote memory entry "${entryId}" (rev=${lockedRevision}, ${preloadedEntry.tier} -> ${targetTier}) to active ${targetTier}`,
        details: [
          `entryId=${entryId}`,
          `tier_transition=${preloadedEntry.tier} -> ${targetTier}`,
          ...(preloadedEntry.pathGlobs.length > 0
            ? [`path_globs=${preloadedEntry.pathGlobs.join(", ")}`]
            : ["path_globs=(global L1_HOT)"]),
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `title=${preloadedEntry.title}`,
          `body=${preloadedEntry.body}`,
          `origin_why=${effectiveOriginWhy}`,
          ...(anchors.length > 0 ? [`extra_anchors=${anchors.join(", ")}`] : []),
          `trigger_cond=${effectiveTriggerCond}`,
          ...(parsed.values["allow-from-quarantine"] === true
            ? ["allow_from_quarantine=true"]
            : []),
          ...(replaceIds.length > 0 ? [`replace=${replaceIds.join(", ")}`] : []),
        ],
        pendingPayload: {
          ...pendingMemoryScopeFields({
            boundScope: preloadedScope,
            needsReservedPrimeBaseTokens: preloadedEntry.pathGlobs.length === 0,
          }),
          entryId,
          expectedRevision: lockedRevision,
          expectedContentHash: lockedContentHash,
          ...(typeof parsed.values["origin-why"] === "string"
            ? { originWhy: parsed.values["origin-why"] }
            : {}),
          ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
          ...(typeof parsed.values["trigger-cond"] === "string"
            ? { triggerCond: parsed.values["trigger-cond"] }
            : {}),
          ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
          ...(parsed.values["allow-from-quarantine"] === true
            ? { allowFromQuarantine: true }
            : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:promote",
      pendingBoundScope: preloadedScope,
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = promoteScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        ...(typeof parsed.values["origin-why"] === "string"
          ? { originWhy: parsed.values["origin-why"] }
          : {}),
        ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
        ...(typeof parsed.values["trigger-cond"] === "string"
          ? { triggerCond: parsed.values["trigger-cond"] }
          : {}),
        ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
        ...(parsed.values["allow-from-quarantine"] === true ? { allowFromQuarantine: true } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Promoted memory ${result.record.entryId} -> ${result.record.tier}/active (rev=${result.record.revision}, superseded=[${result.supersededEntryIds.join(", ")}])\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory promote failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "quarantine") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          reason: { type: "string" },
          reexport: { type: "boolean", default: false },
          "no-reexport": { type: "boolean", default: false },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory quarantine": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id", "idempotency-key"], io)) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory quarantine" requires exactly one <entryId>\n`);
      return 2;
    }
    const reason = typeof parsed.values.reason === "string" ? parsed.values.reason.trim() : "";
    if (!reason) {
      io.stderr(`"ac memory quarantine" requires non-empty --reason <text>\n`);
      return 2;
    }
    if (parsed.values.reexport === true && parsed.values["no-reexport"] === true) {
      io.stderr(`Cannot pass both --reexport and --no-reexport\n`);
      return 2;
    }

    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }

    let preloadedEntry: MemoryEntryRecord;
    let preloadedScope: BoundScopeResolution;
    try {
      const preloaded = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      preloadedEntry = preloaded.entry;
      preloadedScope = preloaded.boundScope;
    } catch (error) {
      io.stderr(`ac memory quarantine failed: ${(error as Error).message}\n`);
      return 1;
    }
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;
    const reexportIndex =
      parsed.values["no-reexport"] === true
        ? false
        : parsed.values.reexport === true
          ? true
          : undefined;

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.quarantine.l1_active",
        summary: `Quarantine memory entry "${entryId}" [${preloadedEntry.tier}/${preloadedEntry.trustLevel}] (rev=${lockedRevision})`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `title=${preloadedEntry.title}`,
          `body=${preloadedEntry.body}`,
          `origin_why=${preloadedEntry.originWhy}`,
          `anchors=${preloadedEntry.evidenceAnchors.map((a) => a.raw).join(", ") || "(none)"}`,
          `trigger_cond=${preloadedEntry.triggerCond}`,
          `reason=${reason}`,
        ],
        pendingPayload: {
          ...pendingMemoryScopeFields({
            boundScope: preloadedScope,
            needsReservedPrimeBaseTokens: false,
          }),
          entryId,
          expectedRevision: lockedRevision,
          expectedContentHash: lockedContentHash,
          reason,
          ...(reexportIndex !== undefined ? { reexportIndex } : {}),
          ...(typeof parsed.values["idempotency-key"] === "string"
            ? { idempotencyKey: parsed.values["idempotency-key"] }
            : {}),
        },
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:quarantine",
      pendingBoundScope: preloadedScope,
      ...(typeof parsed.values.cwd === "string" ? { pendingCwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { pendingHomeDir: parsed.values.home } : {}),
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = quarantineScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        reason,
        ...(reexportIndex !== undefined ? { reexportIndex } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Quarantined memory ${result.record.entryId} (rev=${result.record.revision}, reexport=${result.reexportStatus})\n`,
        );
      }
      if (result.reexportStatus === "conflict") {
        io.stderr(
          `Quarantine committed in SQLite, but PROJECT_INDEX.md re-export conflicted:\n${result.reexportConflictMessage ?? ""}\n`,
        );
        return 1;
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory quarantine failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown memory subcommand: ${sub}\nRun "ac memory --help" for usage.\n`);
  return 2;
}
