import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SCHEMA_VERSION,
  initProject,
  openNodeSqliteAdapter,
  resolveBoundScope,
  saveScopedHandoff,
} from "../dist/core/index.js";
import { createAgentCarryPiExtension } from "../dist/pi/extension.js";
import {
  PI_DYNAMIC_MESSAGE_TYPE,
  PI_STATIC_SECTION_KEY,
  PI_UNBOUND_MESSAGE_TYPE,
  resolveCliInvocation,
  sanitizePiErrorMessage,
} from "../dist/pi/runtime.js";
import type {
  PiBeforeAgentStartEvent,
  PiBeforeAgentStartResult,
  PiCommandSpec,
  PiExtensionAPI,
  PiExtensionContext,
} from "../dist/pi/types.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRepo(prefix: string): { root: string; repo: string; home: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repo = join(root, "repo");
  const home = join(root, "ac-home");
  execFileSync("git", ["init", "-q", repo]);
  runGit(repo, ["config", "user.email", "test@example.com"]);
  runGit(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "app.ts"), "export const v = 1;\n", "utf8");
  runGit(repo, ["add", "app.ts"]);
  runGit(repo, ["commit", "-q", "-m", "init"]);
  return {
    root,
    repo,
    home,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

interface MockHarness {
  readonly api: PiExtensionAPI;
  readonly commands: Map<string, PiCommandSpec>;
  readonly notifications: Array<{ message: string; level: string | undefined }>;
  readonly statuses: Array<{ key: string; text: string | undefined }>;
  confirmResult: boolean;
  confirmCalls: number;
  makeContext(cwd: string, overrides?: Partial<PiExtensionContext>): PiExtensionContext;
  emitSessionStart(ctx: PiExtensionContext, reason?: string): Promise<void>;
  emitSessionCompact(ctx: PiExtensionContext, reason?: string): Promise<void>;
  emitSessionShutdown(ctx: PiExtensionContext, reason?: string): Promise<void>;
  emitBeforeAgentStart(
    ctx: PiExtensionContext,
    sections?: Record<string, string>,
  ): Promise<{ result: PiBeforeAgentStartResult | void; sections: Record<string, string> }>;
}

function createMockPiHarness(): MockHarness {
  const handlers: {
    session_start: Array<(event: { reason?: string }, ctx: PiExtensionContext) => Promise<void> | void>;
    session_compact: Array<(event: { reason?: string }, ctx: PiExtensionContext) => Promise<void> | void>;
    session_tree: Array<
      (
        event: {
          readonly newLeafId?: string | null;
          readonly oldLeafId?: string | null;
          readonly summaryEntry?: unknown;
          readonly fromExtension?: boolean;
        },
        ctx: PiExtensionContext,
      ) => Promise<void> | void
    >;
    session_shutdown: Array<(event: { reason?: string }, ctx: PiExtensionContext) => Promise<void> | void>;
    before_agent_start: Array<
      (
        event: PiBeforeAgentStartEvent,
        ctx: PiExtensionContext,
      ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void
    >;
  } = {
    session_start: [],
    session_compact: [],
    session_tree: [],
    session_shutdown: [],
    before_agent_start: [],
  };
  const commands = new Map<string, PiCommandSpec>();
  const notifications: Array<{ message: string; level: string | undefined }> = [];
  const statuses: Array<{ key: string; text: string | undefined }> = [];

  const harness: MockHarness = {
    commands,
    notifications,
    statuses,
    confirmResult: false,
    confirmCalls: 0,
    api: {
      on(event: string, handler: (...args: any[]) => any) {
        (handlers as Record<string, Array<(...args: any[]) => any>>)[event]!.push(handler);
      },
      registerCommand(name: string, spec: PiCommandSpec) {
        commands.set(name, spec);
      },
    } as PiExtensionAPI,
    makeContext(cwd: string, overrides: Partial<PiExtensionContext> = {}): PiExtensionContext {
      return {
        cwd,
        hasUI: true,
        ui: {
          notify(message, level) {
            notifications.push({ message, level });
          },
          setStatus(key, text) {
            statuses.push({ key, text });
          },
          async confirm() {
            harness.confirmCalls += 1;
            return harness.confirmResult;
          },
        },
        ...overrides,
      };
    },
    async emitSessionStart(ctx, reason = "startup") {
      for (const fn of handlers.session_start) {
        await fn({ reason }, ctx);
      }
    },
    async emitSessionCompact(ctx, reason = "threshold") {
      for (const fn of handlers.session_compact) {
        await fn({ reason }, ctx);
      }
    },
    async emitSessionShutdown(ctx, reason = "quit") {
      for (const fn of handlers.session_shutdown) {
        await fn({ reason }, ctx);
      }
    },
    async emitBeforeAgentStart(ctx, sections = {}) {
      let lastResult: PiBeforeAgentStartResult | void = undefined;
      for (const fn of handlers.before_agent_start) {
        const res = await fn(
          {
            messageType: "user",
            prompt: "hello",
            systemPrompt: "BASE_SYSTEM_PROMPT",
            systemPromptOptions: { cwd: ctx.cwd, sections },
          },
          ctx,
        );
        if (res !== undefined) {
          lastResult = res;
        }
      }
      return { result: lastResult, sections };
    },
  };

  return harness;
}

describe("PI-PACKAGE-01: Pi package manifest & cache-safe extension", () => {
  it("P01/P08: package.json declares valid pi-package manifest, optional peerDep, and zero schema drift", () => {
    assert.equal(SCHEMA_VERSION, 10);
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      keywords: string[];
      files: string[];
      pi?: {
        extensions?: string[];
        skills?: string[];
        changelogPath?: string;
        image?: string;
        video?: string;
      };
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };

    assert.ok(pkg.keywords.includes("pi-package"));
    assert.ok(pkg.keywords.includes("pi-extension"));
    assert.ok(pkg.files.includes("CHANGELOG.md"));
    assert.ok(pkg.files.includes("dist"));
    assert.ok(pkg.files.includes("skills"));

    assert.deepEqual(pkg.pi?.extensions, ["./dist/pi/extension.js"]);
    assert.deepEqual(pkg.pi?.skills, ["./skills"]);
    assert.equal(pkg.pi?.changelogPath, "./CHANGELOG.md");
    assert.equal(
      pkg.pi?.image,
      "https://raw.githubusercontent.com/cheah505-cyber/AgentCarry/main/assets/pi-preview.png",
    );
    assert.equal(
      pkg.pi?.video,
      "https://github.com/cheah505-cyber/AgentCarry/releases/download/v1.6.4/agentcarry-demo-v16-60s.mp4",
    );

    assert.ok(existsSync(join(REPO_ROOT, "dist/pi/extension.js")));
    assert.ok(existsSync(join(REPO_ROOT, "skills/agentcarry/SKILL.md")));
    assert.ok(existsSync(join(REPO_ROOT, "CHANGELOG.md")));
    const previewBytes = readFileSync(join(REPO_ROOT, "assets/pi-preview.png"));
    assert.deepEqual(
      [...previewBytes.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      "assets/pi-preview.png must be a valid PNG image",
    );

    assert.equal(pkg.peerDependencies?.["@earendil-works/pi-coding-agent"], "*");
    assert.equal(pkg.peerDependenciesMeta?.["@earendil-works/pi-coding-agent"]?.optional, true);
  });

  it("P02: fails open with zero injection and empty status on non-Git and uninitialized repos", async () => {
    const tmpNonGit = mkdtempSync(join(tmpdir(), "ac-pi-nongit-"));
    const gitFixture = createTempGitRepo("ac-pi-uninit-");
    try {
      const harness = createMockPiHarness();
      createAgentCarryPiExtension({ homeDir: gitFixture.home })(harness.api);

      for (const dir of [tmpNonGit, gitFixture.repo]) {
        const ctx = harness.makeContext(dir);
        await harness.emitSessionStart(ctx);
        const { result, sections } = await harness.emitBeforeAgentStart(ctx, {
          [PI_STATIC_SECTION_KEY]: "stale_should_be_removed",
        });
        assert.equal(result, undefined);
        assert.equal(sections[PI_STATIC_SECTION_KEY], undefined);
        assert.equal(harness.statuses.at(-1)?.text, undefined);
      }
      assert.equal(harness.notifications.length, 0);
    } finally {
      rmSync(tmpNonGit, { recursive: true, force: true });
      gitFixture.cleanup();
    }
  });

  it("P03: surfaces one-time unbound notice when .agentcarry/project.toml exists on an unbound branch", async () => {
    const fx = createTempGitRepo("ac-pi-unbound-");
    try {
      initProject({ cwd: fx.repo, homeDir: fx.home });
      runGit(fx.repo, ["add", ".agentcarry/project.toml"]);
      runGit(fx.repo, ["commit", "-q", "-m", "commit manifest"]);
      runGit(fx.repo, ["checkout", "-q", "-b", "feature/unbound"]);

      const harness = createMockPiHarness();
      createAgentCarryPiExtension({ homeDir: fx.home })(harness.api);
      const ctx = harness.makeContext(fx.repo);

      await harness.emitSessionStart(ctx);
      assert.match(harness.statuses.at(-1)?.text ?? "", /unbound \(\/ac init\)/);
      assert.equal(harness.notifications.length, 1);

      const turn1 = await harness.emitBeforeAgentStart(ctx);
      assert.equal(turn1.sections[PI_STATIC_SECTION_KEY], undefined);
      assert.equal(turn1.result?.message?.customType, PI_UNBOUND_MESSAGE_TYPE);
      assert.match(turn1.result?.message?.content ?? "", /\/ac init/);

      // Second turn must stay quiet (no repeated spam)
      const turn2 = await harness.emitBeforeAgentStart(ctx);
      assert.equal(turn2.result, undefined);
    } finally {
      fx.cleanup();
    }
  });

  it("P04/P05: keeps static section byte-identical across turns, emits dynamic only on Turn 1 / delta / compact, and skips subagents", async () => {
    const fx = createTempGitRepo("ac-pi-cache-");
    try {
      initProject({ cwd: fx.repo, homeDir: fx.home });
      saveScopedHandoff({
        cwd: fx.repo,
        homeDir: fx.home,
        doneSummary: "Initial handoff V1",
        nextFirstAction: "Continue step 1",
      });

      const harness = createMockPiHarness();
      createAgentCarryPiExtension({
        homeDir: fx.home,
        cliInvocation: { command: "ac", argsPrefix: [], display: "ac", bundledFallback: false },
      })(harness.api);
      const ctx = harness.makeContext(fx.repo);

      await harness.emitSessionStart(ctx);
      assert.match(harness.statuses.at(-1)?.text ?? "", /^AC:repo \| 0 ready$/);

      // Subagent must be skipped
      const subagentTurn = await harness.emitBeforeAgentStart(
        harness.makeContext(fx.repo, { agent: { kind: "subagent" } }),
      );
      assert.equal(subagentTurn.result, undefined);
      assert.equal(subagentTurn.sections[PI_STATIC_SECTION_KEY], undefined);

      // Turn 1: static section + dynamic tail message
      const t1 = await harness.emitBeforeAgentStart(ctx);
      const static1 = t1.sections[PI_STATIC_SECTION_KEY];
      assert.ok(static1 && static1.includes("## 1. Project Identity (Static Prefix)"));
      assert.equal(t1.result?.message?.customType, PI_DYNAMIC_MESSAGE_TYPE);
      assert.equal(t1.result?.message?.display, false);
      assert.match(t1.result?.message?.content ?? "", /Initial handoff V1/);
      assert.match(t1.result?.message?.content ?? "", /Trust Boundary:/);

      // Turn 2 (unchanged state): static byte-identical, zero dynamic injection
      const t2 = await harness.emitBeforeAgentStart(ctx);
      assert.equal(t2.sections[PI_STATIC_SECTION_KEY], static1);
      assert.equal(t2.result, undefined);

      // Mutate dynamic state (save new handoff) -> Turn 3: static STILL byte-identical, dynamic updated
      saveScopedHandoff({
        cwd: fx.repo,
        homeDir: fx.home,
        doneSummary: "Updated handoff V2",
        nextFirstAction: "Continue step 2",
      });
      const t3 = await harness.emitBeforeAgentStart(ctx);
      assert.equal(t3.sections[PI_STATIC_SECTION_KEY], static1);
      assert.equal(t3.result?.message?.customType, PI_DYNAMIC_MESSAGE_TYPE);
      assert.match(t3.result?.message?.content ?? "", /Updated handoff V2/);

      // Compaction forces dynamic refresh even with unchanged state
      await harness.emitSessionCompact(ctx);
      const t4 = await harness.emitBeforeAgentStart(ctx);
      assert.equal(t4.sections[PI_STATIC_SECTION_KEY], static1);
      assert.equal(t4.result?.message?.customType, PI_DYNAMIC_MESSAGE_TYPE);
      assert.match(t4.result?.message?.content ?? "", /Updated handoff V2/);

      // Shutdown clears status & resets state
      await harness.emitSessionShutdown(ctx);
      assert.equal(harness.statuses.at(-1)?.text, undefined);
    } finally {
      fx.cleanup();
    }
  });

  it("P06: /ac status|prime|handoff are strictly read-only and /ac init enforces interactive confirmation", async () => {
    const fx = createTempGitRepo("ac-pi-cmd-");
    try {
      const harness = createMockPiHarness();
      createAgentCarryPiExtension({
        homeDir: fx.home,
        cliInvocation: { command: "ac", argsPrefix: [], display: "ac", bundledFallback: false },
      })(harness.api);
      const acCmd = harness.commands.get("ac");
      assert.ok(acCmd);

      // Non-interactive /ac init must fail-closed without creating manifest
      const nonUiCtx = harness.makeContext(fx.repo, { hasUI: false });
      await acCmd.handler("init", nonUiCtx);
      assert.equal(existsSync(join(fx.repo, ".agentcarry", "project.toml")), false);
      assert.equal(harness.confirmCalls, 0);

      // Interactive /ac init cancelled -> still uninitialized
      const uiCtx = harness.makeContext(fx.repo, { hasUI: true });
      harness.confirmResult = false;
      await acCmd.handler("init", uiCtx);
      assert.equal(harness.confirmCalls, 1);
      assert.equal(existsSync(join(fx.repo, ".agentcarry", "project.toml")), false);

      // Interactive /ac init confirmed -> initializes scope
      harness.confirmResult = true;
      await acCmd.handler("init", uiCtx);
      assert.equal(harness.confirmCalls, 2);
      assert.equal(existsSync(join(fx.repo, ".agentcarry", "project.toml")), true);

      const bound = resolveBoundScope({ cwd: fx.repo, homeDir: fx.home });
      const countAuditEvents = (): number => {
        const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          const row = db.get<{ cnt: number }>(
            "SELECT COUNT(*) AS cnt FROM audit_events WHERE project_id = ?",
            [bound.projectId],
          );
          return Number(row?.cnt ?? 0);
        } finally {
          db.close();
        }
      };

      const beforeCount = countAuditEvents();
      await acCmd.handler("status", uiCtx);
      await acCmd.handler("handoff", uiCtx);
      await acCmd.handler("prime", uiCtx);
      const afterCount = countAuditEvents();
      assert.equal(afterCount, beforeCount, "read-only /ac subcommands must never write SQLite");

      assert.ok(harness.notifications.some((n) => n.message.includes("AgentCarry (repo)")));
      assert.ok(harness.notifications.some((n) => n.message.includes("AgentCarry prime queued")));
    } finally {
      fx.cleanup();
    }
  });

  it("P07: resolveCliInvocation falls back to bundled dist/cli/index.js when global ac is absent and redacts secrets on error", async () => {
    const fallback = resolveCliInvocation({
      env: { PATH: "" },
      packageRoot: REPO_ROOT,
      isExecutableFile: () => false,
    });
    assert.equal(fallback.bundledFallback, true);
    assert.equal(fallback.command, "node");
    assert.equal(fallback.argsPrefix[0], join(REPO_ROOT, "dist", "cli", "index.js"));
    assert.match(fallback.display, /^node /);

    const globalFound = resolveCliInvocation({
      env: { PATH: "/usr/local/bin" },
      platform: "linux",
      packageRoot: REPO_ROOT,
      isExecutableFile: (p) => p === "/usr/local/bin/ac",
    });
    assert.equal(globalFound.bundledFallback, false);
    assert.equal(globalFound.display, "ac");

    // Verify bundled fallback note is appended deterministically into staticSection
    const fx = createTempGitRepo("ac-pi-fallback-");
    try {
      initProject({ cwd: fx.repo, homeDir: fx.home });
      const harness = createMockPiHarness();
      createAgentCarryPiExtension({ homeDir: fx.home, cliInvocation: fallback })(harness.api);
      const ctx = harness.makeContext(fx.repo);
      const t1 = await harness.emitBeforeAgentStart(ctx);
      const t2 = await harness.emitBeforeAgentStart(ctx);
      assert.match(t1.sections[PI_STATIC_SECTION_KEY] ?? "", /Pi Package CLI Entrypoint/);
      assert.equal(t1.sections[PI_STATIC_SECTION_KEY], t2.sections[PI_STATIC_SECTION_KEY]);
    } finally {
      fx.cleanup();
    }

    // Secret redaction check
    const leaked = new Error("failed with token ghp_1234567890abcdefghijklmnopqrstuvwxyz1234");
    assert.equal(sanitizePiErrorMessage(leaked), "[REDACTED]");
  });
});
