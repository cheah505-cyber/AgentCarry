# 实施任务卡：v1.5.0 Phase B 步骤 1–3（Dogfood 隔离与验证底座修复）

> **角色分工**：本任务卡由主脑（Antigravity）依据已锁定的四方交叉复核终局方案（`docs/reviews/2026-12-21-full-history-audit-cross-review-card.md` §7.3–7.4）签发，交由 **DeepSeek（DS）** 实施**步骤 3** 代码与测试改动；完成后停在未提交状态，由主脑执行逐行代码与验证复核，再按用户授权提交。
> **基线提交**：`main@d49c2eb`（核心代码等同 `5297029` / `1539312`）。
> **范围边界**：本卡覆盖终局序列 **步骤 1–3**（步骤 1–2 为人工前置，步骤 3 为 DS 编码实施）。**不包含**步骤 4（B3 定向双盲审计）、步骤 5（`SECURITY.md`/恢复演练/`README` 对齐）或版本号升级（步骤 6），严禁越界扩展。

---

## 0. 不可违反的工程红线

1. **隔离开发，禁止污染主工作树与 Dogfood 二进制**：
   - 严禁在主工作树直接运行会覆盖主工作树 `dist/` 的 `npm run build` / `npm run typecheck` / `npm test` / `npm run evals`（主工作树 `dist/` 当前与 Dogfood 运行时存在关联）；
   - DS 必须在**独立 git worktree** 中执行全部代码修改与构建验证。
2. **零 `src/` 运行时扩张（`DEC-06` / `DEC-07`）**：
   - 零 Schema 迁移、零 `project.toml` 新键、MCP 维持 7 工具上限；
   - **不修改 `src/core/verify/policy.ts` 或其他 `src/` 核心运行时文件**（不把 AgentCarry 私有 `evals/` 路径硬编码进通用产品源码）；关键门禁断言通过新增 `test/v150-eval-gates.test.ts` 获得原生受保护路径保障。
3. **禁止越权写操作**：
   - 禁止执行 `git commit`、`git push`、`npm publish`、`ac task set-policy`、修改全局宿主配置或修改全局 `ac` 安装；
   - 严禁在任何代码、测试或文档中写入本机用户名、绝对路径或凭据（`~/` 仅用于文档示意，测试中统一使用 `os.tmpdir()` 与相对路径）。
4. **诚实验证（`DEC-07`）**：
   - 禁止通过删除断言、跳过失败用例（如跳过 `.omp` 扩展用例）或放宽门禁来伪造通过；Windows 平台守卫仅限精准隔离确实不支持的 POSIX 原语，并附明原因。

---

## 一、人工前置步骤（步骤 1–2：由项目负责人在交互终端执行）

> 以下两步涉及人工 TTY 审批、全局安装目录与离机备份，**不交由 DS 自动执行**；由用户在派发 DS 前（或合并验证前）在交互终端完成。

### 步骤 1：补齐 AC 任务与策略（人工 TTY）
1. 在当前主仓库运行：
   - 创建 Phase B 任务（若暂只收口步骤 3，可建 `V150-PHASE-B-GATES`），并在人工 TTY 通过 `ac task set-policy` 为其绑定可信验收命令（如 `npm run typecheck && npm test && npm run evals && npm run test:eval-gates`）及白名单受保护路径（`package.json`、`.github/workflows/ci.yml`、`test/v151-setup-auto-native.test.ts`、`test/v150-eval-gates.test.ts`）。
   - 为 `DOGFOOD-14D` 补齐尝试次数上限（如 `--max-attempts 3`，**切勿在 `2027-01-04` 前执行 `ac verify DOGFOOD-14D`**）。
   - （可选同步）待对应 P2 开工前再由人工 TTY 对齐 4 项 P2 标题与可信 `acceptanceCommand`。

### 步骤 2：钉住 Dogfood 二进制与采集器 + 离机备份 + 建立独立 Worktree
1. **钉住当前等价构建**（解除 `~/.local/bin/ac` 经 `npm link` 回指主工作树 `dist/` 的耦合）：
   - 将当前主工作树构建产物打包或复制到仓库外固定目录（如 `~/.agentcarry/pinned-ac/1539312/`），将 `~/.local/bin/ac` 指向该固定目录中的 `dist/cli/index.js`，验证 `readlink -f "$(command -v ac)"` 不再位于仓库内。
2. **钉住 Dogfood 采集器**：
   - 将当前 `evals/dogfood.mjs` 与 `.omp/extensions/dogfood.js` 拷贝到仓外固定目录（如 `~/.agentcarry/dogfood-pinned/`），使全局扩展与 shell 包装器引用该固定副本，确保 `2026-12-21..2027-01-03` 基线不断档。
3. **离机备份**：
   - 将 `~/.agentcarry/backups/` 同步拷贝一份至离机介质或加密云盘。
4. **为 DS 创建独立 Git Worktree**（在主仓库根目录执行）：
   ```bash
   git worktree add ../AgentCarry-phase-b -b feat/v150-phase-b-gates main
   ```
   > 若暂未执行步骤 2，DS 仍可在该独立 worktree（拥有独立 `dist/`）内完成步骤 3 编码与单测，但主工作树严禁执行 build。

---

## 二、DS 实施任务清单（步骤 3：在独立 Worktree 内完成全部 5 项）

### T3.1 修复 B-01：`evals/agent-bench/self-test.mjs` S15 哨兵对齐 V16-M4 Hook 语义

- **根因证据**：`src/adapters/claude-code.ts:122-145` 已按 V16-M4 改为——当未绑定 worktree 存在 `.agentcarry/project.toml` 时返回 `{ continue: true, systemMessage: 'AgentCarry: this repository worktree/branch is unbound; run "ac init" ...' }`（省略 `suppressOutput`）；仅当无 `.agentcarry/project.toml` 时返回 `{ continue: true, suppressOutput: true }`。而 `evals/agent-bench/self-test.mjs:1277` 仍对含 manifest 的 S15 夹具断言 `suppressOutput === true`，导致 `self-test.mjs` 实测 exit 1。
- **实施要求**：
  1. 在 `evals/agent-bench/self-test.mjs:1270-1285`（S15 含 manifest 未绑定 worktree 分支）：
     - 断言 `unboundHook.bound === false`；
     - 断言 `unboundHook.protocolOutput.continue === true`；
     - 断言 `unboundHook.protocolOutput.suppressOutput === undefined`；
     - 断言 `unboundHook.protocolOutput.hookSpecificOutput === undefined`（确保零跨 worktree 规则/上下文串入）；
     - 断言 `typeof unboundHook.protocolOutput.systemMessage === "string"` 且包含 `"unbound"` 与 `"ac init"`。
  2. 在同函数内**新建无 manifest 负向夹具**（位于 `rootDir` 下的独立临时目录，例如初始化普通 Git 仓但不含 `.agentcarry/project.toml`），调用 `handleClaudeSessionStartHook`，断言：
     - `bound === false`；
     - `protocolOutput.continue === true`；
     - `protocolOutput.suppressOutput === true`；
     - `protocolOutput.systemMessage === undefined`；
     - `protocolOutput.hookSpecificOutput === undefined`。
  3. 保持 `mainHook`（已绑定主仓）断言完整不变。

### T3.2 修复 H-04：解耦 `evals/dogfood-self-test.mjs` 对被 `.gitignore` 忽略文件的依赖

- **根因证据**：`evals/dogfood-self-test.mjs:11` 引用 `../.omp/extensions/dogfood.js`，但 `.gitignore:24` 忽略 `.omp/`，导致洁净克隆（`git archive HEAD`）下 `dogfood-self-test.mjs` 失败（7/8，`ERR_MODULE_NOT_FOUND`）。
- **实施要求**：
  1. 在仓库内新增受 Git 跟踪的 `evals/dogfood-extension.mjs`，完整迁入现有 `.omp/extensions/dogfood.js` 的逻辑，并将首行 import 路径修正为 `import { enabled, record, sample } from './dogfood.mjs';`（保持默认导出签名 `export default function dogfood(pi, installedHost)` 与所有行为完全不变）。
  2. 修改 `evals/dogfood-self-test.mjs:11` 为：
     ```js
     const extension = new URL('./dogfood-extension.mjs', import.meta.url).href;
     ```
  3. **严禁**通过 `skip` 绕过该测试，也**不要**修改 `.gitignore` 去跟踪整个 `.omp/` 目录。
  4. 必须在洁净导出目录（不含 `.omp/`）实测 `node --test evals/dogfood-self-test.mjs` **8/8 PASS**。

### T3.3 修复 M-08：`test/v151-setup-auto-native.test.ts` 的 `XDG_CONFIG_HOME` 环境封闭性

- **根因证据**：`test/v151-setup-auto-native.test.ts` 中多处 `inspectSetup` / `applySetup` / `uninstallSetup` 调用（如 `:936`、`:955` 及其他未显式传 `env` 的用例）会默认回退至 `process.env`。当外部环境设置了非默认 `XDG_CONFIG_HOME` 时，`src/adapters/host-native-mcp.ts:107-132` 的重定向安全检查按设计 fail-closed，导致 19 项单测中 3 项假失败（16/19）。
- **实施要求**：
  1. 在 `test/v151-setup-auto-native.test.ts` 中提供一个小的隔离环境构造辅助函数（如 `createIsolatedTestEnv(homeDir: string, pathEnv?: string, overrides?: NodeJS.ProcessEnv)`），显式剔除 `XDG_CONFIG_HOME`、`CODEX_HOME`、`OPENCODE_CONFIG`、`CLAUDE_CONFIG_DIR`、`GEMINI_CLI_HOME`、`COPILOT_HOME`、`GROK_HOME` 等外部宿主/目录重定向环境变量（保留 `PATH`、`HOME` 及必要的系统变量）。
  2. 将文件中所有非专项测试外部重定向的 `inspectSetup` / `applySetup` / `uninstallSetup` 调用统一传入该隔离 `env`；**严禁弱化或删除**专门测试 `XDG_CONFIG_HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 等重定向 fail-closed 的既有负向用例。
  3. 实测验证：`XDG_CONFIG_HOME=/tmp/ac-external-xdg-test node --test test/v151-setup-auto-native.test.ts` **19/19 PASS**，且 `env -u XDG_CONFIG_HOME` 下同样 **19/19 PASS**。

### T3.4 修复 X-01：`evals/agent-bench/four-cell.mjs` 与 `cli.mjs` 补齐发布完整性门禁

- **根因证据**：`evals/agent-bench/four-cell.mjs:349-445` 当前在 `--strict` 模式下仅拦截 `oldPassNewFail > 0`、`validPairCount === 0`、重复键、可识别同二进制/不兼容摘要方案与 `armBMissingWhereAPassed > 0`；当出现以下 3 类证据不足场景时仍可能返回 `exitCode: 0`：
  1. `oldPassTotal === 0`（旧版与新版双失败，无法证明零退化）；
  2. 双臂均缺失有效 `acBinSha256` / 已知 `acBuildDigestScheme`（非 `--allow-same-binary` 时无法证明双臂为不同构建）；
  3. 未覆盖完整的 S12–S15 反事实计划矩阵（例如只跑了 1 对样本）。
- **实施要求**：
  1. 在 `evals/agent-bench/four-cell.mjs` 的 `computeFourCellReport` 参数中增加可选 `requireMatrix = null`（支持 `"v15"`，从 `./fixtures.mjs` 导入 `V15_COUNTERFACTUAL_MATRIX` 获取必需的 8 个 `(scenarioId, arm)` 组合，或按唯一 `(scenarioId, experimentArm)` 键核对覆盖完整性）。
  2. 在 `computeFourCellReport` 中新增结构化判定字段 `verdict`（`"PASS" | "FAIL" | "INCONCLUSIVE"`）与 `incompleteReasons: string[]`（同时在 `warnings` 及 `renderFourCellMarkdown` 顶部显著输出 `verdict` 与 `incompleteReasons`）：
     - 若 `oldPassNewFail > 0` → `verdict = "FAIL"`，`exitCode = 1`；
     - 若触发以下任一条件 → `verdict = "INCONCLUSIVE"`（除非已为 `"FAIL"`），`exitCode = 1`：
       - `validPairCount === 0`（`NO_VALID_PAIRS`）
       - `duplicateKeys.length > 0`（`DUPLICATE_PAIRING_KEY`）
       - `sameBinaryBlocked`（`SAME_BINARY_BOTH_ARMS`）
       - `incompatibleSchemeBlocked`（`INCOMPATIBLE_BUILD_DIGEST_SCHEME`）
       - `strict && armBMissingWhereAPassed > 0`（`CANDIDATE_MISSING_WHERE_BASELINE_PASSED`）
       - `strict && oldPassTotal === 0`（`NO_BASELINE_PASSING_RUNS`）
       - `strict && !allowSameBinary && !hasGlobalDistinctBuild`（`UNPROVEN_DISTINCT_BUILD_DIGESTS`）
       - `requireMatrix` 指定矩阵存在缺失的 `(scenarioId, experimentArm)` 组合（`INCOMPLETE_REQUIRED_MATRIX`，列出缺失组合）
     - 其余情况 → `verdict = "PASS"`，`exitCode = 0`。
     - 保持非 `--strict` 且无 `--require-matrix` 时对既有 `self-test.mjs` V0/V0 烟测完全向后兼容。
  3. 在 `evals/agent-bench/cli.mjs` 的 `four-cell` 子命令中透传 `--require-matrix <name>`（非法矩阵名抛清晰错误并退出非零；同步更新 `cli.mjs` usage 帮助文案）。
  4. 在 `evals/agent-bench/self-test.mjs` 的 `runFourCellGateSentinel` 中新增 4 组确定性哨兵断言：
     - `--strict` 下双失败（`oldPassTotal === 0`）→ `status === 1`、`verdict === "INCONCLUSIVE"`、`incompleteReasons` 含 `NO_BASELINE_PASSING_RUNS`；
     - `--strict` 下缺构建摘要（未传 `--allow-same-binary`）→ `status === 1`、`verdict === "INCONCLUSIVE"`、`incompleteReasons` 含 `UNPROVEN_DISTINCT_BUILD_DIGESTS`；
     - `--strict --require-matrix v15` 下仅传部分场景 → `status === 1`、`verdict === "INCONCLUSIVE"`、`incompleteReasons` 含 `INCOMPLETE_REQUIRED_MATRIX`；
     - `--strict` 下具备不同已知方案构建摘要（`dist-tree-v1`）+ `oldPassTotal >= 1` + `oldPassNewFail === 0` → `status === 0`、`verdict === "PASS"`、`incompleteReasons.length === 0`。

### T3.5 修复 X-05 + B2：受保护路径门禁测试 + CI / `prepublishOnly` 接入 + Windows 守卫

- **根因证据**：① `src/core/verify/policy.ts:502-548` 对 `evals/**` 返回 `false`，仅对 `test/**` 返回 `true`；② `.github/workflows/ci.yml` 与 `package.json` 的 `prepublishOnly` 均未运行 `evals/agent-bench/self-test.mjs` 与 `evals/dogfood-self-test.mjs`；③ 两项自检在 Windows 上存在未守卫的 POSIX 依赖（`self-test.mjs` 涉及 `chmod`/symlink，`dogfood-self-test.mjs` 含 `process.kill(-pid)` 进程组信号）。
- **实施要求**：
  1. **新增受保护单测文件 `test/v150-eval-gates.test.ts`**（原生落入 `test/**` 受保护路径，随 `npm test` 在全平台运行）：
     - 直接导入 `../evals/agent-bench/four-cell.mjs` 与 `../dist/adapters/claude-code.js`（或现有 `test/` 的标准导入风格，与 `tsconfig.typecheck.json` 兼容！）；
     - 覆盖 `four-cell` X-01 全部 4 类 `PASS / FAIL / INCONCLUSIVE` 判定契约（含 `oldPassTotal === 0`、缺构建摘要、`requireMatrix: "v15"` 缺项、完整双臂 PASS）；
     - 覆盖 Claude `SessionStart` 未绑定 worktree 双路径断言（有 `.agentcarry/project.toml` → `systemMessage` 无 `suppressOutput`；无 `.agentcarry/project.toml` → `suppressOutput: true` 无 `systemMessage`）。
  2. **Windows 平台守卫审计**：
     - 审查 `evals/agent-bench/self-test.mjs` 与 `evals/dogfood-self-test.mjs`：对 `process.platform === "win32"` 不支持的 POSIX 专有断言（如 POSIX 信号进程组 `kill(-pid)`、Unix 权限位 `0o400`/`chmod`、非管理员 symlink 创建），采用**精确子用例/子检查级别守卫**并打印明确的 `[win32-skip]` 说明，严禁在 Linux/macOS 跳过任何检查，严禁在 Windows 上吞掉非平台相关的真实失败。
  3. **接入 `package.json` 与 `.github/workflows/ci.yml`**：
     - 在 `package.json` `scripts` 中新增：
       ```json
       "test:eval-gates": "npm run build && node evals/agent-bench/self-test.mjs && node --test evals/dogfood-self-test.mjs"
       ```
     - 更新 `package.json` `prepublishOnly`：
       ```json
       "prepublishOnly": "npm run typecheck && npm test && npm run evals && npm run test:eval-gates"
       ```
     - 更新 `.github/workflows/ci.yml`：在 `npm run evals` 后追加 `- run: npm run test:eval-gates`。

---

## 三、强制验收清单（DS 必须在独立 Worktree 内全部实跑通过）

| 序号 | 命令 / 检查项 | 预期结果 |
| :--- | :--- | :--- |
| 1 | `npm run typecheck` | exit 0，0 TS 错误 |
| 2 | `XDG_CONFIG_HOME=/tmp/ac-external-xdg-test npm test` | 全部 PASS（原 168 + 新增 `v150-eval-gates.test.ts` 用例，0 fail） |
| 3 | `env -u XDG_CONFIG_HOME node --test test/v151-setup-auto-native.test.ts` | 19/19 PASS |
| 4 | `npm run evals` | 6/6 PASS（`CACHE_PREFIX_STABILITY` 100%） |
| 5 | `node evals/agent-bench/self-test.mjs` | `ALL 11/11 CHECKS PASSED`（exit 0） |
| 6 | **洁净归档无 `.omp/` 实测**：在系统临时目录拷贝/导出 worktree（确保**无 `.omp/` 目录**）后运行 `node --test evals/dogfood-self-test.mjs` | **8/8 PASS**（exit 0），跑完清理临时目录 |
| 7 | `git diff --name-only` 与敏感信息检查 | 仅含预期文件（`src/` 零改动）；零本机路径、用户名、凭据 |
| 8 | 主工作树检查 | 未修改主工作树文件，未触碰主工作树 `dist/`，未 `git commit` / `git push` |

---

## 四、DS 交付报告格式（交由主脑 Antigravity 复核）

请 DS 完成上述 5 项实现与 8 项实测后，输出一份精简中文交付报告，包含：
1. **Worktree 路径与分支信息**（不含敏感凭据，主目录可用 `~/` 表示）
2. **变更文件清单**（`git status --short` + `git diff --stat`）
3. **T3.1–T3.5 逐项实现要点**（附关键 `file:line`）
4. **强制验收清单（1–8）原始实测结果**（逐条列出命令、退出码与关键计数，不得省略失败/跳过数）
5. **Windows 平台守卫明细与潜在风险说明**（逐条列出所加 `win32` 守卫位置与原因，标注未在真 Windows 实测为 `UNVERIFIED`）
6. **纪律确认**：明确声明未执行 `git commit` / `git push`、未改主工作树 `dist/`、未修改 `src/` 与全局宿主配置。
