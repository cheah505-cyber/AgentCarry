# AgentCarry `PROC-01` 终审增量核验报告（修补 commit `05a62d6`）

**audited_range=d722fb6..05a62d6**

| 项目 | 值 |
| :-- | :-- |
| 审计对象 | AgentCarry（智续），分支 `feat/v161-desktop-approvals` |
| 增量区间 | `6fb2fe8..05a62d6`：单 commit `05a62d6 fix(approvals): add transient backoff and classify tampered project_id as mismatch (M-2)` |
| 增量规模 | 2 files · +166 −9（`src/cli/commands/approval-commands.ts` +65 · `test/v161-desktop-approvals-and-diagnostics.test.ts` +110） |
| 完整区间谱系 | `7c60998`（治理归档）→ `2ad869f`（功能）→ `6fb2fe8`（M-1/L-1/L-3/GOV-01）→ `05a62d6`（M-2） |
| 前置报告 | `AgentCarry-PROC-01-红队代码审计报告-d722fb6-2ad869f.md`（`CONDITIONAL_PASS`，M-1）· `AgentCarry-PROC-01-增量核验报告-d722fb6-6fb2fe8.md`（`CONDITIONAL_PASS`，M-2） |
| 审计性质 | 只读 · 独立 · 增量红队复核 + 7 场景实证探针（仓库零写入；探针仅写 `os.tmpdir()` 并清理） |
| 审计日期 | 2026-12-28 |
| **终局裁决** | **`PASS`** |
| 行号约定 | `file:line` 对应 `05a62d6` |

---

## 1. 终局裁决：`PASS`

**理由**：
1. **M-2 完整闭合，三项核查点全部实证通过**：(a) 指数退避 `min(16, 2^attempts)` 且退避票据在构建 `candidates` 时被排除（不占 `--max-per-poll` 槽位）——`cap=1` 下健康票据最迟 poll 2 到达，12 轮内卡住票据仅 3 条消息（`2,4,8`），对比 `6fb2fe8` 的 0 到达 + 每轮刷屏；(b) 篡改为未注册 `project_id` 的 manifest 被准确归类为永久 `mismatch`（`will not re-prompt` ×1，`will retry` ×0）；(c) `readExistingManifest` 仅在 `resolveBoundScope` 已抛出 `ScopeNotInitializedError` **之后**用于在两种 `ok:false` 之间选类，catch 块**无任何 `ok:true` 返回路径**，fail-closed 不变量保持。
2. **长时运行安全**：`transientDeferredUntil` / `transientAttempts` 以每轮 `activeKeys` 清理失效键（票据过期 / 外部解决即清除），`markSeen` 同步清理；`2^attempts` 由 `Math.min(16, …)` 封顶无溢出；全部同步单线程，**无新竞态**。
3. **无回归**：既有 M-1 测试同步更新为 poll 3 重试语义（精确断言未削弱）；单项目 `watch` 路径（无 `--all`）不受影响；`tsc --noEmit` exit 0；指定测试 **34/34 PASS**（含新 M-2 判别性回归，在 `6fb2fe8` 上必失败）。
4. 本轮**零新发现**（Blocker / High / Medium / Low 均无）；仅 2 条信息性备注。前轮遗留 L-2（doctor 符号链接 home 不检测，已知取舍）与 L-4（治理 blockquote 改写，信息项）维持非条件项。

---

## 2. M-2 闭合核验证据与新发现

### 2.1 逐项核验

| 核查点 | 代码锚点（`src/cli/commands/approval-commands.ts`） | 核验结论 | 实证 |
| :-- | :-- | :-- | :-- |
| **瞬时失败指数退避，消除饥饿与刷屏** | L665 `TRANSIENT_MAX_BACKOFF_POLLS = 16`；L705-706 两张 Map；L722-727 构建候选时 `if (polls < retryAt) continue;`；L761-765 `deferTransient`：`attempts++`、`backoffPolls = min(16, 2^attempts)`、`retryAt = polls + backoffPolls`；L781 / L852 pre-/post-prompt 两处调用 | ✅ 退避票据**不进入 `candidates`**（L724 在 `push` 之前 `continue`），故不占 `slice(0, maxPerPoll)` 槽位；`deferredCount` 文案随之仅统计真实排队票据。进度表 2→4→8→16→16… 封顶。 | S3（cap=1, 12 轮）：健康票据 1 次弹窗；卡住票据消息序列精确 `2,4,8`（poll 1/3/7 各一次）。S4（cap=5）同序列。 |
| **篡改 `project_id` → 永久 `mismatch`，永不重试** | L637 `if (error instanceof ScopeNotInitializedError)`；L641 `readExistingManifest(canonicalRootPath)`；L643-647 比较 `projectId` 与 `project`/`record` 双重不一致；L648-653 返回 `kind: "mismatch"`；否则 L656 落回 `transient` | ✅ `resolveBoundScope`（`init.ts:529`）因篡改 ID 无 DB 先抛 `ScopeNotInitializedError` → catch 中读到被篡改 manifest → 归类 `mismatch` → L778 `markSeen()`。 | S2（6 轮）：`will not re-prompt this session` ×1，`will retry in` ×0，健康票据 1 次弹窗。 |
| **`readExistingManifest` 仅用于分类、绝不放行** | L637-657：整个块位于 `catch` 内，两个 `return` 均为 `ok: false`；内层 `try/catch` 吞掉 manifest 读取异常后落回 `transient` | ✅ 无 `ok: true` 路径。`readExistingManifest`（`manifest.ts:503`）为 `readSmallRegularFileUnderRoot` 有界只读，零副作用。两处读取（`resolveBoundScope` 内与 catch 内）之间的 TOCTOU 最坏结果仅为“瞬时故障被误标为永久跳过”，结果是票据**不显示**（fail-closed），攻击者无收益。 | 代码审读 + tsc |
| **Map 过期键清理 / 长时运行** | L709 每轮 `activeKeys = new Set()`；L717 / L734 为所有被发现的 pending 票据加入；L743-747 清理不在 `activeKeys` 的键；L755-760 `markSeen` 同步删除两表 | ✅ 票据过期（`listApprovalRequests` 不再返回）/ 被 `ac approve` 外部解决 / 被本会话决定 → 三种路径均清除。`transientDeferredUntil` 在退避到期时单独删除（L726）而 `transientAttempts` 保留计数以维持单调升级，二者在清理与 `markSeen` 时成对删除，无悬挂。 | S6：外部 `ac approve` 后无任何陈旧重试消息（仅 poll 1 的 1 条）。 |
| **无新竞态 / 边界回归** | 全部逻辑同步；`deferredCount` 排除退避票据；单项目路径（L729-737）不调用 `rebindAndVerifyProjectScope`，两表恒空 | ✅ `2^attempts` 封顶 16 无溢出；`polls + backoffPolls` 为 JS number 无实际溢出；`seen` 增长与区间前一致（每张票据一键）。 | S7 单项目 1 次弹窗 rc=0。 |

### 2.2 新发现清单

| ID | 严重度 | file:line | 说明 | 建议 |
| :-- | :-- | :-- | :-- | :-- |
| — | **无** | — | 本增量未发现 Blocker / High / Medium / Low。 | — |
| I-1 | 信息 | `approval-commands.ts:56-62`（`APPROVALS_HELP_TEXT`） | 帮助文本未提及瞬时退避（运行时消息 `will retry in N polls` 自解释）。 | 可选：在 `watch` 条目补一句 "transient scope failures back off exponentially (2→16 polls)"。 |
| I-2 | 信息 | `approval-commands.ts:852`（post-prompt `deferTransient`） | 用户在 dialog 点击 Approve 后若 post-prompt 校验瞬时失败，输出 `Deferred … will retry in N polls` 并在退避后重新弹窗——行为正确（未执行即再问），但文案未显式说明“您的批准尚未生效”。语义自 `6fb2fe8` 延续，非本轮引入。 | 可选：post-prompt 分支文案改为 `approval not applied (scope re-verify failed transiently); will re-prompt in N polls`。 |

### 2.3 新增回归测试有效性（`+110`，1 个 `it`，10 条断言）

| 断言 | 评价 |
| :-- | :-- |
| 双**真实**项目，按 `initProject` 返回的 `projectId` 排序确定“破坏排序靠前者”，`--max-per-poll 1`，6 轮 | ✅ 直接复现 M-2 触发条件 |
| `transient`：健康项目弹窗 `=== 1`（带自定义失败消息） | ✅ **精确断言无饥饿**（`6fb2fe8` 上为 0 → 必失败） |
| `transient`：`/will retry in \d+ polls/` 计数 `=== 2`，且 `/will retry in 2 polls/` 与 `/will retry in 4 polls/` 均匹配 | ✅ **精确断言指数进度表**（poll 1 → +2 → poll 3 → +4；poll 7 超出 6 轮） |
| `mismatch`：`will not re-prompt this session` `=== 1`，`will retry in` `=== 0` | ✅ 精确断言“永久跳过、永不重试” |
| 既有 M-1 测试同步更新：`watchPollLimit 2→3`、`/will retry next poll/ → /will retry in 2 polls/`、`promptCalls === 1` 保留 | ✅ 适配新语义，**未削弱** |

**结论**：非空心、具判别性（对 `6fb2fe8` 必失败）、断言为精确等值而非 `≥0`。未覆盖但已由本轮探针补充验证的路径：退避后恢复成功（S5）、外部解决后清理（S6）、单项目回归（S7）。

---

## 3. 实测命令与探针结果（严格只读）

| # | 命令 | 结果 |
| :-- | :-- | :-- |
| 1 | `git rev-parse HEAD` / `git merge-base --is-ancestor 6fb2fe8 05a62d6` / `git status --short` | `05a62d6`；祖先关系成立；工作区干净 |
| 2 | `npx tsc --noEmit -p tsconfig.typecheck.json` | **exit 0** |
| 3 | `node --test test/v161-desktop-approvals-and-diagnostics.test.ts test/v161-approval-wait-and-policy.test.ts test/v160-m1-approval-queue.test.ts` | **`tests 34 / suites 3 / pass 34 / fail 0`**，`duration_ms 7892`；`✔ M-2 regression: transient backoff and tampered project_id mismatch prevent multi-project starvation and stderr spam under --max-per-poll 1`（基于已含修复的 gitignored `dist/`——`deferredUntil`/`deferTransient` 命中 10——未重建） |
| 4 | `readExistingManifest` 副作用核查 | `manifest.ts:503` `readSmallRegularFileUnderRoot(…, MAX_MANIFEST_BYTES)`，纯只读 |
| 5 | 7 场景探针 `/tmp/ac-probe-m2.mjs`（附录） | 见下表 |

**探针结果**（`watch --all --dialog --max-per-poll N`，伪 zenity 注入，`dialogRunner` 记录 `--text` 并返回 approve）：

| 场景 | rc | 弹窗 | 健康票据到达 | 卡住票据弹窗 | `will retry in N` 序列 | `will not re-prompt` | 判定 |
| :-- | :-: | :-: | :-: | :-: | :-- | :-: | :-- |
| S1 基线·双健康·cap=1·3 轮 | 0 | 2 | **1** | 1 | — | 0 | 探针有效 |
| S2 篡改未注册 `project_id`·cap=1·6 轮 | 0 | 1 | **1** | 0 | — | **1** | ✅ 永久 `mismatch`，零重试，无饥饿 |
| S3 隐藏 manifest（transient）·cap=1·12 轮 | 0 | 1 | **1** | 0 | **2,4,8** | 0 | ✅ 指数退避，无饥饿，12 轮仅 3 条（`6fb2fe8`：0 到达 + 每轮刷屏） |
| S4 隐藏 manifest·cap=5·12 轮 | 0 | 1 | **1** | 0 | **2,4,8** | 0 | ✅ 同序列，`Deferred N additional` = 0 |
| S5 poll 3 后恢复 manifest·cap=1·12 轮 | 0 | 2 | **1** | **1** | 2,4 | 0 | ✅ 卡住票据于 poll 7 重试成功并批准（自恢复保留） |
| S6 poll 2 后恢复 + 外部 `ac approve`·12 轮 | 0 | 1 | **1** | 0 | 2 | 0 | ✅ `external approve ANW36D rc=0`；其后零陈旧重试（Map 清理生效） |
| S7 单项目（无 `--all`）·cap=1·2 轮 | 0 | 1 | — | — | — | 0 | ✅ 重构后的候选构建分支无回归 |

---

## 附录：探针脚本（可复现；仅写 `os.tmpdir()`，运行后自清理）

```js
// /tmp/ac-probe-m2.mjs — node /tmp/ac-probe-m2.mjs（需 dist/ 为 05a62d6 构建）
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DIST = "<repo-root>/dist";
const { runCli } = await import(pathToFileURL(join(DIST, "cli/index.js")).href);
const { initProject } = await import(pathToFileURL(join(DIST, "core/index.js")).href);
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function mkRepo(root, name) {
  const d = join(root, name); mkdirSync(d, { recursive: true });
  git(d, ["init", "-b", "main"]); git(d, ["config", "user.name", "T"]); git(d, ["config", "user.email", "t@e.com"]);
  writeFileSync(join(d, "README.md"), `# ${name}\n`); git(d, ["add", "README.md"]); git(d, ["commit", "-m", "init"]); return d;
}
function capIo(extra = {}) { let out = "", err = ""; return { io: { stdout: t => { out += t; }, stderr: t => { err += t; }, ...extra }, stdout: () => out, stderr: () => err }; }
const pidOf = (repo) => readFileSync(join(repo, ".agentcarry", "project.toml"), "utf8").match(/project_id\s*=\s*"([^"]+)"/)[1];

function scenario(label, { mode, maxPerPoll, pollLimit, onSleep, single }) {
  const root = mkdtempSync(join(tmpdir(), "ac-m2-")); const acHome = join(root, "ac-home");
  try {
    const repoA = mkRepo(root, "repo-a"), repoB = mkRepo(root, "repo-b");
    initProject({ cwd: repoA, homeDir: acHome, slug: "repo-a" }); initProject({ cwd: repoB, homeDir: acHome, slug: "repo-b" });
    for (const [repo, id] of [[repoA, "T-A-1"], [repoB, "T-B-1"]]) {
      const q = capIo({ isInteractiveTty: false });
      if (runCli(["task", "add", id, "--id", id, "--acceptance", "node -v", "--human-approved-policy", "--cwd", repo, "--home", acHome], q.io) !== 1) throw new Error("queue");
    }
    const firstIsA = [pidOf(repoA), pidOf(repoB)].sort()[0] === pidOf(repoA);
    const stuckSlug = firstIsA ? "repo-a" : "repo-b", healthySlug = firstIsA ? "repo-b" : "repo-a";
    const stuckRepo = firstIsA ? repoA : repoB, manifestPath = join(stuckRepo, ".agentcarry", "project.toml"), original = readFileSync(manifestPath, "utf8");
    if (["transient", "recover", "external"].includes(mode)) renameSync(manifestPath, `${manifestPath}.bak`);
    if (mode === "mismatch") writeFileSync(manifestPath, original.replace(/project_id\s*=\s*"[^"]+"/, 'project_id = "ac_proj_tampered_unregistered"'), "utf8");
    const fakeBin = join(root, "fake-bin"); mkdirSync(fakeBin, { recursive: true }); writeFileSync(join(fakeBin, "zenity"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const texts = []; let calls = 0, sleepCalls = 0, note = "";
    const w = capIo({ isInteractiveTty: true, dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: fakeBin },
      dialogRunner: (_b, args) => { calls++; texts.push(args[args.indexOf("--text") + 1] ?? ""); return { status: 0 }; },
      watchPollLimit: pollLimit, watchSleep: () => { sleepCalls++;
        if (mode === "recover" && sleepCalls === 3) writeFileSync(manifestPath, original, "utf8");
        if (mode === "external" && sleepCalls === 2) { writeFileSync(manifestPath, original, "utf8");
          const code = (w.stderr().match(/Deferred ([A-Z0-9]{6})/) || [])[1]; const a = capIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
          note = `external approve ${code} rc=${runCli(["approve", code, "--cwd", stuckRepo, "--home", acHome], a.io)}`; } } });
    const rc = runCli(single ? ["approvals", "watch", "--dialog", "--max-per-poll", String(maxPerPoll), "--cwd", repoA, "--home", acHome]
                              : ["approvals", "watch", "--all", "--dialog", "--max-per-poll", String(maxPerPoll), "--home", acHome], w.io);
    const err = w.stderr(), cnt = (re) => (err.match(re) || []).length;
    console.log(`| ${label} | ${rc} | ${calls} | ${texts.filter(t => t.includes(`Project: ${healthySlug}`)).length} | ${texts.filter(t => t.includes(`Project: ${stuckSlug}`)).length} | ${(err.match(/will retry in (\d+) polls/g) || []).map(s => s.match(/\d+/)[0]).join(",") || "—"} | ${cnt(/will not re-prompt this session/g)} | ${note} |`);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

console.log("| scenario | rc | dialogs | healthy | stuck | retry seq | no-reprompt | note |\n|---|---|---|---|---|---|---|---|");
scenario("S1 BASELINE cap=1 3p",        { mode: "none",      maxPerPoll: 1, pollLimit: 3 });
scenario("S2 MISMATCH cap=1 6p",        { mode: "mismatch",  maxPerPoll: 1, pollLimit: 6 });
scenario("S3 TRANSIENT cap=1 12p",      { mode: "transient", maxPerPoll: 1, pollLimit: 12 });
scenario("S4 TRANSIENT cap=5 12p",      { mode: "transient", maxPerPoll: 5, pollLimit: 12 });
scenario("S5 RECOVER cap=1 12p",        { mode: "recover",   maxPerPoll: 1, pollLimit: 12 });
scenario("S6 EXTERNAL cap=1 12p",       { mode: "external",  maxPerPoll: 1, pollLimit: 12 });
scenario("S7 SINGLE cap=1 2p",          { mode: "none",      maxPerPoll: 1, pollLimit: 2, single: true });
```

---

## 裁决谱系

| 区间 | 裁决 | 条件项 |
| :-- | :-- | :-- |
| `d722fb6..2ad869f` | `CONDITIONAL_PASS` | M-1（`seen.add` 过早）、L-1 / L-3 / GOV-01 |
| `d722fb6..6fb2fe8` | `CONDITIONAL_PASS` | M-2（transient 无退避致饥饿/刷屏/误分类） |
| **`d722fb6..05a62d6`** | **`PASS`** | 无 |
