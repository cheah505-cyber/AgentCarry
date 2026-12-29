#!/usr/bin/env node
/**
 * C18: Zero-LLM local cold/warm latency benchmark (p50/p95) with overhead breakdown
 * (Git baseline vs verify subprocess vs AgentCarry engine) and `--compare <base.json>`.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "..");
const CLI_DIST = join(REPO_ROOT, "dist", "cli", "index.js");
const MAX_CMD_BUFFER = 32 * 1024 * 1024;
const FILES_PER_PACKAGE = 100;

function parseArgs(argv) {
  const opts = { iterations: 15, files: 50, dirty: 0, json: false, outPath: null, comparePath: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") {
      opts.json = true;
    } else if (a === "--iterations" && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isSafeInteger(n) || n < 1 || n > 200) {
        throw new Error(`Invalid --iterations "${n}" (expected integer 1..200)`);
      }
      opts.iterations = n;
    } else if (a === "--files" && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isSafeInteger(n) || n < 50 || n > 150_000) {
        throw new Error(`Invalid --files "${n}" (expected integer 50..150000)`);
      }
      opts.files = n;
    } else if (a === "--dirty" && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isSafeInteger(n) || n < 0 || n > 2000) {
        throw new Error(`Invalid --dirty "${n}" (expected integer 0..2000)`);
      }
      opts.dirty = n;
    } else if (a === "--out" && i + 1 < argv.length) {
      opts.outPath = resolve(argv[++i]);
    } else if (a === "--compare" && i + 1 < argv.length) {
      opts.comparePath = resolve(argv[++i]);
    } else if (a === "-h" || a === "--help") {
      process.stdout.write(
        "Usage: node evals/perf-benchmark.mjs [--iterations <1..200>] [--files <50..150000>] [--dirty <0..2000>] [--json] [--out <file>] [--compare <base.json>]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (opts.dirty > opts.files) {
    throw new Error(`Invalid --dirty (${opts.dirty}) > --files (${opts.files})`);
  }
  return opts;
}

function fixtureRelPath(index, totalFiles) {
  if (totalFiles <= 50) {
    return `src/mod-${String(index).padStart(2, "0")}.mjs`;
  }
  if (index === 0) {
    return "src/mod-00.mjs";
  }
  const pkgIdx = Math.floor((index - 1) / FILES_PER_PACKAGE);
  const fileIdx = (index - 1) % FILES_PER_PACKAGE;
  return `packages/pkg-${String(pkgIdx).padStart(4, "0")}/src/mod-${String(fileIdx).padStart(2, "0")}.mjs`;
}

async function seedFixtureViaFastImport(repoDir, totalFiles, env) {
  await new Promise((resolveDone, rejectDone) => {
    const child = spawn("git", ["fast-import", "--quiet"], {
      cwd: repoDir,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", rejectDone);
    child.on("close", (code) => {
      if (code === 0) {
        resolveDone();
      } else {
        rejectDone(new Error(`git fast-import exited with code ${code}: ${stderr.trim()}`));
      }
    });

    const header = [
      "commit refs/heads/main",
      "committer Perf Bench <perf@example.com> 1700000000 +0000",
      "data 18",
      "fixture repo files",
      "",
    ].join("\n");

    let nextIndex = 0;
    const CHUNK_FILES = 250;
    const writeChunk = () => {
      let ok = true;
      while (ok && nextIndex < totalFiles) {
        const parts = nextIndex === 0 ? [header] : [];
        const end = Math.min(totalFiles, nextIndex + CHUNK_FILES);
        for (let i = nextIndex; i < end; i += 1) {
          const rel = fixtureRelPath(i, totalFiles);
          const body = `export const v${i} = ${i};\n`;
          parts.push(`M 100644 inline ${rel}\ndata ${Buffer.byteLength(body, "utf8")}\n${body}`);
        }
        nextIndex = end;
        ok = child.stdin.write(parts.join(""));
      }
      if (nextIndex >= totalFiles) {
        child.stdin.end("done\n");
      } else {
        child.stdin.once("drain", writeChunk);
      }
    };
    writeChunk();
  });

  execFileSync("git", ["checkout", "-q", "-f", "main"], { cwd: repoDir, env, maxBuffer: MAX_CMD_BUFFER });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeSamples(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    samples: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    meanMs: Number((sorted.length > 0 ? sum / sorted.length : 0).toFixed(2)),
  };
}

function measureCmd(cmd, args, cwd, env) {
  const t0 = performance.now();
  execFileSync(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: MAX_CMD_BUFFER });
  return performance.now() - t0;
}

function buildComparison(currentMetrics, baselineMetrics) {
  const diff = {};
  for (const [key, cur] of Object.entries(currentMetrics)) {
    const base = baselineMetrics?.[key];
    if (!base || typeof base.p50Ms !== "number" || typeof base.p95Ms !== "number") continue;
    const deltaP50Ms = Number((cur.p50Ms - base.p50Ms).toFixed(2));
    const deltaP95Ms = Number((cur.p95Ms - base.p95Ms).toFixed(2));
    const deltaP50Pct = base.p50Ms > 0 ? Number(((deltaP50Ms / base.p50Ms) * 100).toFixed(1)) : 0;
    const deltaP95Pct = base.p95Ms > 0 ? Number(((deltaP95Ms / base.p95Ms) * 100).toFixed(1)) : 0;
    diff[key] = { deltaP50Ms, deltaP50Pct, deltaP95Ms, deltaP95Pct };
  }
  return diff;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = mkdtempSync(join(tmpdir(), "ac-perf-bench-"));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "ac-home");
  const env = { ...process.env, AGENTCARRY_HOME: homeDir, AC_DOGFOOD: "0" };

  try {
    const fixtureStart = performance.now();
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir, env, maxBuffer: MAX_CMD_BUFFER });
    execFileSync("git", ["config", "user.email", "perf@example.com"], { cwd: repoDir, env });
    execFileSync("git", ["config", "user.name", "Perf Bench"], { cwd: repoDir, env });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: repoDir, env });
    execFileSync("git", ["config", "core.longpaths", "true"], { cwd: repoDir, env });
    if (opts.files <= 50) {
      mkdirSync(join(repoDir, "src"), { recursive: true });
      for (let i = 0; i < opts.files; i += 1) {
        writeFileSync(join(repoDir, fixtureRelPath(i, opts.files)), `export const v${i} = ${i};\n`);
      }
      execFileSync("git", ["add", "."], { cwd: repoDir, env, maxBuffer: MAX_CMD_BUFFER });
      execFileSync("git", ["commit", "-q", "-m", `fixture ${opts.files} files`], { cwd: repoDir, env });
    } else {
      await seedFixtureViaFastImport(repoDir, opts.files, env);
    }
    const fixtureBuildMs = Number((performance.now() - fixtureStart).toFixed(2));

    execFileSync(process.execPath, [CLI_DIST, "init", "--cwd", repoDir, "--home", homeDir], {
      env,
      maxBuffer: MAX_CMD_BUFFER,
    });
    execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: repoDir, env });
    execFileSync("git", ["commit", "-q", "-m", "commit manifest"], { cwd: repoDir, env });

    // Seed 1 active scoped L2 rule and 1 verifiable task directly in isolated DB.
    const core = await import(pathToFileURL(join(REPO_ROOT, "dist", "core", "index.js")).href);
    const bound = core.resolveBoundScope({ cwd: repoDir, homeDir });
    const db = core.openNodeSqliteAdapter(bound.dbPath);
    try {
      core.runMigrations(db);
      const store = new core.AgentCarryStore(db);
      const human = {
        actorId: "human:perf",
        actorType: "human",
        sourceOrigin: "human:local",
        trustLevel: "L4_HUMAN_APPROVED",
      };
      const mem = store.createMemoryEntry({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        worktreePath: bound.worktreePath,
        tier: "L2_WARM",
        category: "convention",
        title: "Keep src modules pure",
        body: "Modules under src/** must stay side-effect free.",
        originWhy: "Prevent import-time side effects (file:src/mod-00.mjs:1)",
        triggerCond: "Editing src/**",
        pathGlobs: ["src/**"],
        proposeOnly: true,
        actor: human,
      });
      store.promoteMemoryEntry({
        projectId: bound.projectId,
        entryId: mem.record.entryId,
        expectedRevision: mem.record.revision,
        expectedContentHash: mem.record.contentHash,
        actor: human,
      });
      store.createTask({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: "T-PERF",
        title: "Perf verify task",
        priority: "P2",
        acceptanceCommand: "node -e 'process.stdout.write(\"ok\")'",
        humanApprovedPolicy: true,
        actor: human,
      });
      store.claimTask({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: "T-PERF",
        expectedRevision: 1,
        actor: human,
      });
    } finally {
      db.close();
    }

    if (opts.dirty > 0) {
      for (let i = 0; i < opts.dirty; i += 1) {
        appendFileSync(join(repoDir, fixtureRelPath(i, opts.files)), "// dirty\n", "utf8");
      }
    }

    const primeColdMs = measureCmd(process.execPath, [CLI_DIST, "prime", "--changed", "--cwd", repoDir, "--home", homeDir], repoDir, env);

    const gitSamples = [];
    const primeWarmSamples = [];
    const primeChangedWarmSamples = [];
    const doctorSamples = [];
    const verifySubprocSamples = [];
    const verifyEndToEndSamples = [];

    for (let i = 0; i < opts.iterations; i += 1) {
      gitSamples.push(measureCmd("git", ["-c", "core.fsmonitor=false", "status", "--porcelain=v1"], repoDir, env));
      primeWarmSamples.push(
        measureCmd(process.execPath, [CLI_DIST, "prime", "--path", "src/mod-00.mjs", "--cwd", repoDir, "--home", homeDir], repoDir, env),
      );
      primeChangedWarmSamples.push(
        measureCmd(process.execPath, [CLI_DIST, "prime", "--changed", "--cwd", repoDir, "--home", homeDir], repoDir, env),
      );
      doctorSamples.push(
        measureCmd(process.execPath, [CLI_DIST, "doctor", "--json", "--cwd", repoDir, "--home", homeDir], repoDir, env),
      );
      verifySubprocSamples.push(measureCmd(process.execPath, ["-e", 'process.stdout.write("ok")'], repoDir, env));
      verifyEndToEndSamples.push(
        measureCmd(process.execPath, [CLI_DIST, "verify", "T-PERF", "--cwd", repoDir, "--home", homeDir], repoDir, env),
      );
    }

    const gitSummary = summarizeSamples(gitSamples);
    const primeWarmSummary = summarizeSamples(primeWarmSamples);
    const primeChangedWarmSummary = summarizeSamples(primeChangedWarmSamples);
    const doctorSummary = summarizeSamples(doctorSamples);
    const verifySubprocSummary = summarizeSamples(verifySubprocSamples);
    const verifyE2eSummary = summarizeSamples(verifyEndToEndSamples);

    const metrics = {
      git_status_baseline: gitSummary,
      prime_cold: summarizeSamples([primeColdMs]),
      prime_warm: primeWarmSummary,
      prime_changed_warm: primeChangedWarmSummary,
      prime_ac_overhead_est: {
        p50Ms: Number(Math.max(0, primeWarmSummary.p50Ms - gitSummary.p50Ms).toFixed(2)),
        p95Ms: Number(Math.max(0, primeWarmSummary.p95Ms - gitSummary.p95Ms).toFixed(2)),
      },
      doctor_warm: doctorSummary,
      verify_subprocess_only: verifySubprocSummary,
      verify_end_to_end: verifyE2eSummary,
      verify_ac_overhead_est: {
        p50Ms: Number(Math.max(0, verifyE2eSummary.p50Ms - verifySubprocSummary.p50Ms).toFixed(2)),
        p95Ms: Number(Math.max(0, verifyE2eSummary.p95Ms - verifySubprocSummary.p95Ms).toFixed(2)),
      },
    };

    let comparison = null;
    if (opts.comparePath) {
      const base = JSON.parse(readFileSync(opts.comparePath, "utf8"));
      comparison = buildComparison(metrics, base.metrics);
    }

    const output = {
      schemaVersion: 1,
      benchmark: "ac-local-perf-c18",
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        iterations: opts.iterations,
        fixtureFiles: opts.files,
        dirtyFiles: opts.dirty,
        fixtureBuildMs,
        measuredAt: new Date().toISOString(),
      },
      metrics,
      ...(comparison ? { comparison } : {}),
    };

    if (opts.outPath) {
      writeFileSync(opts.outPath, `${JSON.stringify(output, null, 2)}\n`, "utf8");
    }

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    } else {
      const rows = [
        "# AgentCarry Local Latency Benchmark (C18, Zero-LLM)",
        "",
        `Node ${output.environment.nodeVersion} (${output.environment.platform}/${output.environment.arch}) | iterations=${opts.iterations} | fixture=${opts.files} files (dirty=${opts.dirty}, build=${fixtureBuildMs}ms)`,
        "",
        "| Operation | p50 (ms) | p95 (ms) |",
        "| :--- | :---: | :---: |",
        ...Object.entries(metrics).map(([k, v]) => `| \`${k}\` | ${v.p50Ms} | ${v.p95Ms} |`),
        "",
      ];
      if (comparison) {
        rows.push("## Delta vs Baseline", "", "| Operation | Δp50 (ms / %) | Δp95 (ms / %) |", "| :--- | :---: | :---: |");
        for (const [k, d] of Object.entries(comparison)) {
          rows.push(`| \`${k}\` | ${d.deltaP50Ms} (${d.deltaP50Pct}%) | ${d.deltaP95Ms} (${d.deltaP95Pct}%) |`);
        }
        rows.push("");
      }
      process.stdout.write(rows.join("\n"));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(`perf-benchmark failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
