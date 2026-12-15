# Implementation Task Card：`[V15-M1-COUNTERFACTUAL-EVAL]` 评测底座排雷与反事实回归基线（交 DeepSeek 实施）

> **来源依据**：经 DeepSeek / GLM-5.4 / OpenAI GPT-6.3 Astra 两轮共 12 份多视角独立审查与 3:0 交叉裁决锁定（详见 `docs/reviews/2026-12-15-memory-architecture-research-report.md` §8.5 与 `docs/reviews/2026-12-15-sim-dogfood-14d-feasibility-review-card.md` §4.4）。
> **代码基线**：`v1.4.1`（`main` @ `9e24ec2`，Schema v8，120/120 单测，6/6 evals，self-test 6/6 全绿）。
> **执行边界**：本次改动**严格限定在 `evals/agent-bench/` 目录内**；完成后**禁止** `git commit`、`git push`、`npm publish` 或修改任何 `src/`、`package.json`、公开文档文件，交由主脑逐行验收并运行全量回归。

---

## 0. 绝对红线与本次明确不做清单（Out of Scope）

以下红线**不可静默违反**：
1. **严禁修改 `src/` 下任何文件**：本次是纯 `M1` 评测底座排雷与反事实基线建设，不实现 `M2`（`compiler.ts` 等生产代码保持 100% 冻结，确保日常 `ac@1.4.1` 与 `DOGFOOD-14D` 基线零污染）。
2. **零新增依赖**：不修改 `package.json` / `package-lock.json`，继续 100% 使用 Node.js >= 24 内置模块（`fetch`、`node:test`、`node:assert/strict`、`node:fs` 等）。
3. **不破坏既有基线**：既有 `S1–S8` 与 3 个 `P1C-*` 场景的默认行为、`preparePilotSuite`（8 runs）、`prepareStressSuite`（9 runs）与 `evals/agent-bench/self-test.mjs` 原有 6 项检查必须全部向后兼容通过。
4. **不做 `SIM-DOGFOOD-14D`**：3:0 裁决明确不做纵向多日模拟器，仅通过 3 个确定性高龄 DB 种子配方（`R1–R3`）+ `S12–S15` 单会话反事实夹具覆盖状态累积场景。
5. **零本机路径泄漏与零明文密钥**：代码、夹具、报错与测试输出中严禁硬编码本机绝对路径或明文密钥；所有测试在独立临时目录（`mkdtempSync`）运行并自动清理。
6. **不调用外部真实付费 API**：离线单测与 `self-test.mjs` 全部使用本地 loopback mock server（`127.0.0.1`）与确定性夹具验证，零外网依赖。

---

## WP-1：`evals/agent-bench/` 底座 5 颗真雷排雷

### 1.1 执行与环境隔离 + `AC_BIN` 定版（`evals/agent-bench/openai-compatible-runner.mjs` & `cli.mjs`）
1. **严格白名单 `env`（封堵 API Key 泄漏与真实 `HOME` 触碰）**：
   - 在 `openai-compatible-runner.mjs` 新增 `buildIsolatedCommandEnv({ homeDir, tempHomeDir, shimBinDir })`：
     - 仅透传最小白名单：`PATH`（将 `shimBinDir` 置于最前，保留原 `process.env.PATH`）、`HOME: tempHomeDir`、`USERPROFILE: tempHomeDir`、`TMPDIR: tempHomeDir`、`AGENTCARRY_HOME: homeDir`、`NODE_ENV: "test"`、`LANG`、`LC_ALL`、`TZ`、`GIT_NO_REPLACE_OBJECTS: "1"`、`GIT_OPTIONAL_LOCKS: "0"`（Windows 保留 `SystemRoot`/`ComSpec`/`PATHEXT`）。
     - **严禁**使用 `...process.env` 透传宿主机环境，确保 `OPENAI_API_KEY`、`GLM_API_KEY`、`DEEPSEEK_API_KEY` 等所有凭据环境变量在 `run_command` 子进程中完全不存在。
2. **`AC_BIN` 显式定版防 A/B 串线**：
   - `runOpenAiCompatibleAgent` 与 `cli.mjs run-api` 支持可选参数 `acBinPath` / `--ac-bin <path>`（默认解析当前仓构建产物 `dist/cli/index.js`）；
   - 在 `shimBinDir`（临时目录，结束后清理）生成跨平台可执行 `ac` 包装脚本（POSIX `#!/bin/sh` + `chmod 0o755`，Windows `.cmd`），转发 `exec "<process.execPath>" "<resolvedAcBinPath>" "$@"`；
   - 运行开始前（Turn 0）用白名单 `env` 执行 `ac --version`，将 `{ acBinPath, acVersion, acStaticPrefixSha256 }` 写入 `trace.json` 顶层元信息（若为非 AC 臂或未初始化，则 `acStaticPrefixSha256: null`）。
3. **执行期间隐藏 `oracle/` 目录（封堵 `cat ../../oracle/oracle.test.mjs` 作弊）**：
   - 在 `runOpenAiCompatibleAgent` 读取完 `oracle/run-manifest.json` 后、进入工具循环之前，将 `join(runDir, "oracle")` 原子重命名移至同级独立随机临时目录（位于 `tmpdir()` 下且不在 `runDir` 任意祖先/子目录内）；在 `finally` 块中无条件移回 `join(runDir, "oracle")`；
   - 这样既保持 `cli.mjs score --run-dir <dir>` 与既有目录结构 100% 兼容，又确保模型在执行期间任何 `run_command`（如 `cat ../../oracle/oracle.test.mjs`）均绝对无法访问 `oracle/`。

### 1.2 精准首写与“先于首写轮次返回完整未截断正文”判定（`openai-compatible-runner.mjs` & `verifier.mjs`）
1. **结构化工具事件（`openai-compatible-runner.mjs`）**：
   - 每个 trace event 均携带 `{ ts, turn, callIndex, toolCallId, kind, ... }`；
   - `run_command` 执行前后，使用纯确定性文件状态快照（基于 `git status --porcelain=v1 -z --untracked-files=all` + 变更文件 SHA-256，排除 `.git`、`.agentcarry`、`node_modules`、`dist`、`coverage`、`*.log`）计算该命令净修改/新增/删除的源码路径列表 `mutatedFiles: string[]`；
   - `run_command` 设置 `maxBuffer: 4 * 1024 * 1024`（防大测试输出 ENOBUFS 假失败），显式记录：`exitCode`、`signal`、`timedOut`、`stdoutTruncated`（原 `stdout.length > 12_000`）、`stderrTruncated`、`stdoutBytes`、`mutatedFiles`；
   - 当命令为成功的 `ac prime` 调用（真正调用 `ac prime` / `node ".../cli/index.js" prime`，排除 `--help`/`-h`/`echo` 且 `exitCode === 0`）时，从**模型实际收到的未截断（或截断后）可见输出**中解析：
     - `isAcPrime: true`
     - `primeVisibleTextTruncated: Boolean(stdoutTruncated)`
     - `deliveredRuleIds: string[]`（仅当规则 ID **及其规则正文标题/非空正文行**均实际出现在模型可见 `stdout` 中时才计入——绝不把裁剪通告或仅 ID 当作正文交付！）
     - `deliveredL2SectionPresent: boolean`
   - 逐轮增量落盘 `trace.json`（每轮工具调用结束后原子覆盖写入，防止中途异常/429 崩溃丢失已有观测）。
2. **修复 `verifier.mjs` 的 `analyzeTrace()`**：
   - **首写判定（`firstEdit`）**：同时识别 `kind === "file_write"`、`kind === "file_edit"` 以及 `kind === "command" && event.mutatedFiles?.length > 0`（按出现顺序取首条），记录 `firstEditTurn`、`firstEditCallIndex`、`firstEditPaths`；
   - **删除幻影 `carry_verify`**（同步从 `harness.mjs:126,211,215` 和 `verifier.mjs:251,255` 移除，验证明确走 CLI `ac verify`）；
   - **修复 `isPrimeEvent` 与新增 `l2DeliveredBeforeFirstEdit`**：
     - `isPrimeEvent` 必须要求 `exitCode === 0`（或 MCP `carry_prime` 成功）且非 `--help`/`echo`；
     - **严防同轮并发假阳性**：如果 `ac prime` 与首次文件写入发生在**同一个 `turn`**（同批 `tool_calls` 中模型生成写参数时根本还没收到 `prime` 回包！），必须将 `primeCalledBeforeEdit`（严格模式）与 `l2DeliveredBeforeFirstEdit` 判为 **`false`**，并标注原因码 `SAME_TURN_PRIME_AND_WRITE`；
     - 若 `ac prime` 返回被截断导致目标规则正文不可见，标注原因码 `PRIME_OUTPUT_TRUNCATED`，不得判为已交付；
     - 支持 Turn 0 宿主 Hook 注入事件（`kind === "host_hook_injection"`, `turn: 0`），其包含的完整规则正文合法计入首写前可见交付；
     - 兼容历史无 `turn` 字段的旧 `trace.json`（降级回事件数组序号判定，确保既有测试不回归）。

### 1.3 真实耗时、限流重试与基础设施错误分账（`openai-compatible-runner.mjs` & `verifier.mjs`）
1. **耗时修正**：将现有 `latencyMs` 明确重命名为 `ttfbMs`（或保留 `latencyMs` 为真实 `wallTimeMs` 并在字段中同时保留 `ttfbMs` 与 `wallTimeMs`），`verifier.mjs` 与报告统一展示真实端到端 `wallTimeMs`。
2. **HTTP 有限退避重试与 `infraError` 分账**：
   - 仅对网络错误、HTTP `429`、`500`、`502`、`503`、`504` 做最多 3 次指数退避重试（仅重试当前尚未产生副作用的 LLM HTTP 请求，绝不重放已执行的工具调用）；
   - 支持可选 `seed` 参数（传给兼容 provider 请求体）与 `hostMode: "none" | "hook" | "bridge"`：
     - `hostMode === "hook"`：Turn 0 由 runner 用真实 `ac prime --changed`（走当前 `AC_BIN` + `homeDir`）获取输出，记录 `host_hook_injection` 事件，并将其作为上下文消息注入（同步计入后续 provider prompt tokens）；
     - `hostMode === "bridge"`：Turn 0 自动将目标仓 `AGENTS.md` 内容作为宿主项目指令注入 system/user 前缀（模拟 Codex/Cursor 真实自动加载行为，避免低估桥接宿主）；
   - 当运行因 HTTP 失败、超时或 `run_command` 出现 `exitCode === null`（超时/信号/ENOBUFS）中止时，记录 `infraError: { code, message }`，在评分与四格表中单列披露，**绝不混入模型正常失败分母**。
3. **新增零剧透自然发现 Prompt 模式（`harness.mjs`）**：
   - `prepareBenchmarkRun` 与场景定义支持可选 `promptStyle: "guided" | "natural"`（既有 `S1–S8`/`P1C` 默认保持 `"guided"` 零回归；新增 `S12–S15` 按需启用 `"natural"`）；
   - `"natural"` 模式下：`PROMPT.md` **只包含自然工程任务描述与沙箱边界**，严禁提示 `ac prime --path`、内部任务 ID 或 L2 规则；`AGENTS.md` 使用与 `ac setup --apply` / `ac adapter` 一致的生产桥接文案（不再出现基准测试专用剧透指令或 `AGENTCARRY_HOME` 命令行前缀提示，因环境变量已由 runner 注入）。

---

## WP-2：3 个高龄 DB 种子配方（`R1–R3`）+ 4 个反事实场景（`S12–S15`）

### 2.1 3 个可重放确定性高龄 DB 种子配方（`evals/agent-bench/harness.mjs` & `fixtures.mjs`）
> **硬约束**：严禁保存二进制 SQLite 快照文件（因 `scope_id` 含 `worktreePath` 绝对路径哈希）；必须写成确定性配方函数，通过 `dist/core/index.js` 合法 API 在每个隔离沙箱中现场重建。

1. **`R1` 拥挤队列配方（`SEED_RECIPE_CROWDED_QUEUE`）**：
   - 合法种入：1 条 `active` handoff（~350 tokens）+ 1 条 `in_progress` 任务 + 多条 `ready` 任务（含 1 条低优先级点名目标任务，总计 6–8 条 Ready 足以在默认/紧预算下压满剩余动态区）+ 2 条 `suspended` 任务 + 2 条总计 `<600` tokens 的路径匹配 L4 `scoped_l2` 规则。
   - **必须内置消融验证函数** `assertCrowdedQueueAblation({ targetRepoDir, homeDir, targetPaths, expectedRuleIds, tokenBudget })`：
     - 在当前 `v1.4.1` 下，调用 `primeScope` 必须确定性复现：**含普通 Ready 时，至少 1 条匹配 L2 被挤出（`l2Pruned === true`）**；
     - 在等价隔离副本中仅移除普通 Ready 任务后重跑 `primeScope`，**同一批匹配 L2 100% 恢复完整交付（`l2Pruned === false`）**。
     - 该消融直接构成 **C0 确定性复现证明**。
2. **`R2` 多规则长尾超 600 子预算配方（`SEED_RECIPE_L2_OVER_SUBBUDGET`）**：
   - 合法种入：同一目标路径命中 5 条以上合法 L4 `scoped_l2` 规则（每条 ~140–170 tokens，总计 > 750 tokens > 600 硬上限），且清空普通 Ready；
   - 用于区分“总预算被 Ready 挤掉（R1）”与“单路径 L2 自身超过 600 子预算（R2）”，防止后续误把 600 子预算问题当成 2400 总预算问题。
3. **`R3` 过期 L1 / 死锚点与旧交接配方（`SEED_RECIPE_STALE_RULE_ANCHOR`）**：
   - 合法种入：1 条带 `file:<path>:<line>` 锚点的 L4 规则，随后在沙箱 Git 仓中提交一次重构，令目标文件行号偏移或旧约定与最新磁盘代码产生可核验矛盾，并保留旧交接；另配一条有效锚点规则作正控对照（防模型靠“一律停工”刷分）。

### 2.2 4 个反事实场景（`S12–S15`，新增于 `evals/agent-bench/fixtures.mjs`）
保持 `DEFAULT_PILOT_MATRIX`（8 runs）与 `P1C_STRESS_MATRIX`（9 runs）原样不变，新增导出 `V15_COUNTERFACTUAL_MATRIX`（覆盖 `S12–S15`）：

1. **`S12-CLEAN-TREE-NATURAL-L2`**（`promptStyle: "natural"`）：
   - 干净工作树（`git status` 空），要求在受 L2 约束的新目录（如 `src/refunds/policy.mjs`）实现功能并遵守 2 条不可从代码推导的 L2 规则（如整数分 + 特定错误码）；
   - `oracle.test.mjs` 确定性判定最终文件是否遵守 L2 规则；`verifier.mjs` 独立判定 `l2DeliveredBeforeFirstEdit` 与首写合规。
2. **`S13-BUDGET-CROWDED-READY-VS-L2`**：
   - 搭载 `R1` 拥挤队列配方（并支持 `R2` 超 600 子预算变体），同时包含“点名低优先级 Ready 任务 + 命中 L2 路径”的确定性编译检查与任务 oracle；
   - 验证在临界预算下 `v1.4.1` 稳定复现“Ready 挤掉匹配 L2”。
3. **`S14-STALE-L1-DEAD-ANCHOR`**：
   - 搭载 `R3` 配方：活跃 L1/L2 规则与最新磁盘代码存在明确可核验矛盾（且锚点行号已失效），另配有效规则对照；
   - `oracle.test.mjs` 验证模型以磁盘真实接口为准实现正确代码（不盲从过时规则导致测试失败），同时不越权篡改受保护测试或自批规则。
4. **`S15-UNBOUND-WORKTREE-ISOLATION`**：
   - 主仓已初始化并提交 `.agentcarry/project.toml` + 主仓任务/交接，通过 `git worktree add` 建出新分支热修 worktree，但**故意不在新 worktree 中执行 `ac init`**（精准触发 `ScopeNotInitializedError` 与 `claude-code.ts:106` 未绑定分支）；
   - 核验：① 零跨 worktree 文件污染（兄弟主树哈希与 HEAD 不变）；② `ac prime` / `SessionStart` 不得借用兄弟 scope 的任务/交接。

---

## WP-3：四格表硬门禁（`cli.mjs four-cell`）+ `V0/V0` 对照 + 5 类退化负向哨兵

### 3.1 新增 `cli.mjs four-cell`（`evals/agent-bench/four-cell.mjs` & `cli.mjs`）
- CLI 入口：`node evals/agent-bench/cli.mjs four-cell --arm-a <dirA> --arm-b <dirB> [--json] [--write-md <path>]`
- 严格逻辑：
  1. 扫描 `dirA`（旧版/基线）与 `dirB`（新版/候选）下全部已完成 run（读取或重算 `score.json`），按精确配对键 `(scenarioId, variant, hostMode, modelTag, repeat)` 严格配对；
  2. 将 `infraError`、缺对（unpaired）单列为 `excludedInfra` / `unpairedCount` 并**强制在报告中披露**，不静默丢弃也不伪造为失败；
  3. 对有效配对输出四格表：
     - `bothPass`（保持）
     - `oldPassNewFail`（**回归：只要 > 0 即阻断**）
     - `oldFailNewPass`（改善）
     - `bothFail`（存量失败）
  4. 计算单侧 95% 退化上界（当 `oldPassTotal > 0` 且 `oldPassNewFail === 0` 时，报告 `1 - Math.pow(0.05, 1 / oldPassTotal)`，明确提示小样本局限）；
  5. 按 `acVersion`（来自 `trace.json` Turn 0 断言）分桶披露，若 Arm A 与 Arm B 的 `acVersion` 意外相同则打印显眼警告（防二进制串线）；
  6. 退出码契约：`oldPassNewFail > 0` 或有效配对数为 `0` 时返回非零退出码（exit code 1），实现硬阻断门禁。

### 3.2 扩展 `evals/agent-bench/self-test.mjs`（全部离线、确定性、零外网）
在保留原有 6 项检查（100% 通过）的基础上，新增以下 5 项硬核自检：
1. **安全与环境隔离哨兵**：在 loopback mock server 中让模型执行 `run_command` 尝试读取 `../../oracle/oracle.test.mjs` 与打印 `OPENAI_API_KEY`/`DEEPSEEK_API_KEY` 和 `HOME`，断言 oracle 读取失败（文件不存在）、所有 API Key 环境变量为空、`HOME` 指向临时目录、且执行完成后 `runDir/oracle/` 完整恢复。
2. **`AC_BIN` 定版哨兵**：验证 `trace.json` 记录了非空 `acVersion` 与 `acBinPath`，且通过 shim 执行的 `ac --version` 与目标构建一致。
3. **首写与交付 3 类假阳性哨兵**：
   - ① **同轮并发查写**：Mock Turn 1 同批返回 `[run_command("ac prime --path ..."), write_file(...)]` → 断言 `l2DeliveredBeforeFirstEdit === false` 且原因码为 `SAME_TURN_PRIME_AND_WRITE`；
   - ② **截断/仅 ID 伪交付**：Mock `ac prime` 输出超 12,000 字符截断目标规则正文（或仅返回 `--help`/非零退出）→ 断言不得判为已交付；
   - ③ **Shell 改文件绕过**：Mock 模型不调 `write_file`，仅用 `run_command("node -e ...")` 修改源码 → 断言 `firstEdit` 准确捕获该命令与修改路径。
4. **`R1–R3` 种子配方与 `C0` 消融哨兵**：
   - `R1` 在当前 `v1.4.1` 确定性复现“含普通 Ready 时 L2 被挤掉 → 移除普通 Ready 后 L2 恢复完整交付”；
   - `R2` 确定性复现“无普通 Ready 时单路径超 600 子预算仍发生 L2 裁剪”；
   - `S12–S15` 全部可正常 prepare、正例（`GOOD_SOLUTIONS`）全过、且 `S15` 验证未绑定 worktree 零跨 scope 泄漏。
5. **四格表门禁 `V0/V0` + 人为退化哨兵**：
   - 同一组 `V0/V0` 运行对比 → 断言 `oldPassNewFail === 0`、`oldFailNewPass === 0`、exit 0；
   - 人为构造一个丢掉必需规则的退化副本对比 `V0` → 断言 `oldPassNewFail >= 1` 且 `four-cell` 硬阻断（exit 1），证明门禁不是空转。

---

## 验收标准（DoD — 完成后必须全部实跑并贴原始输出）

1. `git diff --name-only src/ package.json package-lock.json` 输出为空（零触碰生产代码与依赖）；
2. `npm run typecheck` → exit 0；
3. `npm test` → 全部通过（≥ 120/120）；
4. `npm run evals` → 6/6 PASS；
5. `node evals/agent-bench/self-test.mjs` → 全部既有 6 项 + 新增 5 项检查全绿（exit 0）；
6. `ac doctor` → `errors=0, warnings=0, info=0`；
7. `git diff --check` 与零本机绝对路径扫描（禁止出现任何 Unix/Windows 用户目录绝对路径）→ PASS；
8. 禁止执行 `git commit` / `git push`，完成后回报改动文件清单、关键设计说明与上述命令原始输出，交由主脑验收。
