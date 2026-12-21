# 实施任务卡：v1.5.0 B3 审计 Round-1 缺陷清零（B3-F1 至 B3-F5）

> **角色分工**：本任务卡由主脑（Antigravity）依据 B3 定向双盲审计（GLM + OpenAI，归档于 `docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md` §7）签发，交由 **DeepSeek（DS）** 在独立 git worktree 内完成全部 5 项精准修复；完成后停在未提交状态，由主脑逐行复核并重跑全量验证，再发起 Round-2 定向增量复审。
> **基线提交**：`main@46e073c`
> **范围边界**：仅修复 **B3-F1 至 B3-F5** 及对应回归测试；严禁顺手重构无关代码，严禁触碰 Schema 迁移、`project.toml` 键或 MCP 7 工具上限。

---

## 0. 不可违反的工程红线

1. **隔离开发**：全部修改、build、typecheck、test、evals 与自检必须在独立 git worktree（如 `../AgentCarry-b3-fix`）中执行，**严禁在主工作树运行会覆盖主工作树 `dist/` 的命令**。
2. **不变量红线**：Schema 保持 **v8 零迁移**；`ALLOWED_MANIFEST_KEYS` 零新键；MCP 保持 **7 工具上限** 与 `FORBIDDEN_MCP_ARG_KEYS` 零放松；`ac prime` / `ac memory lint` / 历史 CLI 严格只读零写库；严禁削弱任何既有安全断言。
3. **禁止越权写操作**：禁止 `git commit` / `git push` / `npm publish` / `ac task set-policy` / 修改全局宿主配置或全局 `ac` 安装；代码中严禁出现本机用户名、绝对路径或凭据。

---

## 一、DS 精准修复清单（5 项）

### B3-F1：`ac handoff save --lesson` 原子事务 + 全请求幂等 + 数量/总预算上限
- **对应审计项**：GLM `B-M1` / `B-L1`；OpenAI `B-B01` / `B-H01` / `B-M01`
- **涉及文件**：`src/core/db/memory-repo.ts`、`src/core/db/handoff-repo.ts`、`src/core/db/state-store.ts`、`src/core/db/types.ts`、`src/core/handoff/`（或共享 workflow 入口）、`src/cli/commands/workflow-commands.ts`、`test/v160-m3-memory-antirot.test.ts`
- **精确要求**：
  1. 定义共享常量：`MAX_HANDOFF_LESSONS = 8` 与合理组合总预算上限（如 `MAX_HANDOFF_LESSONS_TOTAL_TOKENS = 1200`，复用现有 `estimateTextTokens` 与单条 `MAX_SINGLE_L1_MEMORY_TOKENS`）；同时在 CLI 与核心共享层强制执行，超限时直接拒绝且零数据库写入。
  2. 提供核心原子入口（例如 `saveScopedHandoffWithLessons` 或在 `saveScopedHandoff` 中支持可选 `lessons`），在**同一 `db.transaction` 事务**内依次完成：
     - 所有 lesson 预检（非空、单条/总量限制、核心写前密钥扫描与 MemoryTrap 检查——确保 CLI 与核心扫描逻辑一致，**不允许第 1 条成功、第 2 条失败导致 handoff 与前几条 lesson 滞留落库**）；
     - 写入 handoff 并写入全部 `proposed` lesson 提案及对应审计事件；任意环节失败则整笔事务回滚（原活动 handoff 不变、零新 handoff、零部分 lesson）。
  3. **请求级幂等语义**：
     - 当提供 `--idempotency-key` 时，将规范化后的完整 `lessons` 数组（含数量、内容、顺序）纳入组合请求指纹；
     - 同一 `--idempotency-key` + 完全相同（handoff + lessons）重试 → 幂等重放并返回原 handoff 与原 lesson 列表（不产生第二份 handoff 或重复 lesson）；
     - 同一 `--idempotency-key` + lessons 内容/数量/顺序变化 → 确定性拒绝冲突（零写入）。
  4. **新增回归单测**（`test/v160-m3-memory-antirot.test.ts`）：
     - 超过 8 条 `--lesson` 或超出组合总 Token 预算 → 拒绝且数据库零变更；
     - 第 2 条 lesson 触发写门禁/存储失败 → 事务整体回滚（无新 handoff、原活动 handoff 未变、第 1 条 lesson 未落盘）；
     - 同一 `--idempotency-key` 下：一致重放返回原结果；改内容/增删条数/调换顺序均报幂等冲突且零写入。

### B3-F2：历史只读输出全字段统一净化（含 Bidi/控制符与键名）+ `entityType` 谓词限定
- **对应审计项**：GLM `C-L1` / `C-I1`；OpenAI `C-H01` / `C-M02`
- **涉及文件**：`src/core/history/read-only.ts`、`src/core/db/audit-repo.ts`（如 `listAuditEvents` 需支持可选 `entityType` 过滤）、`test/v160-m4-history-worktree.test.ts`
- **精确要求**：
  1. 升级 `src/core/history/read-only.ts` 的 `redactHistoryString` 与 `sanitizeHistoryValue`：
     - 保留现有密钥遮罩（命中高置信密钥仍整体替换为 `REDACTED_SECRET_PLACEHOLDER`）；
     - 对所有返回字符串（覆盖文本、JSON、JSONL 所有出口，以及对象 **key** 与 `ac scope list` 顶层 `worktreePath` / `gitRef`）剥除 ANSI 转义、Bidi 双向控制符（`U+202A–U+202E`、`U+2066–U+2069`、`U+200E`/`U+200F`/`U+061C`）及不安全 C0/C1 控制符，**保留多行正文的合法 `\n`（与 `\t`）**；
     - 可直接复用或扩展 `src/security/secret-scanner.ts` 既有净化逻辑，避免重复造正则。
  2. 在 `listTaskHistory` / `listMemoryHistory` 查询审计事件时显式限定 `entityType: "task"` / `entityType: "memory"`（在 SQL 查询或仓储层传入 `entityType` 谓词）。
  3. **新增回归单测**（`test/v160-m4-history-worktree.test.ts`）：
     - 写入含 `U+202E`（RLO）与控制符的记忆/交接/事件元数据，验证 `ac events --jsonl`、`ac memory history --json`、`ac task log --json`、`ac handoff list --all --json`、`ac scope list --json` 全部出口均不含裸 Bidi 控制符，且对象键名与密钥同样受净化；
     - 构造同 `entity_id` 不同 `entity_type` 的审计记录，验证 `task log` 只返回 `task` 事件、`memory history` 只返回 `memory` 事件。

### B3-F3：原生全局 MCP 安全收口（Grok 单宿主降级 + 卸载计划绑定 + OpenCode 回读 + Antigravity 守卫）
- **对应审计项**：GLM `A-L1` / `A-L2`；OpenAI `A-H02` / `A-M02` / Grok `DOWNGRADE_TO_PROBE_ONLY`
- **涉及文件**：`src/adapters/host-native-mcp.ts`、`src/adapters/setup.ts`、`src/cli/commands/setup-command.ts`、`test/v151-setup-auto-native.test.ts`
- **精确要求**：
  1. **`grok-build` 单宿主降级为“仅探测 + 手动提示”**：
     - 在 `NATIVE_GLOBAL_MCP_HOSTS` / 写入资格判定中禁止 `grok-build` 执行自动全局 `add` 与 `remove`（保持对 `grok` 的只读检测与 `manual_only` / `manual_required` 明确手动配置/卸载命令提示，不误导用户自动写入）；
     - 同步更新 `test/v151-setup-auto-native.test.ts` 中涉及 `grok-build` 的测试断言：验证 `grok-build` 即使传入 `--apply --global` 或 `--uninstall --global` 也**绝不执行自动修改**并返回清晰手动提示，且其余 7 个宿主（`codex-cli`、`opencode`、`antigravity`、`pi`、`claude-code`、`gemini-cli`、`github-copilot`）全量保持自动能力与全部既有测试通过。
  2. **`ac setup --uninstall --global` 补齐 `approvedPlan` 绑定（对称 `applySetup`）**：
     - 在 `src/cli/commands/setup-command.ts` 中，执行 `--uninstall --global` 确认前先执行只读探测，向用户清晰展示待卸载的精确全局宿主列表与配置路径，经 `confirmHumanApproval` 后将该快照作为 `approvedPlan` 传给 `uninstallSetup`；
     - 在 `src/adapters/setup.ts` 的 `uninstallSetup` 中支持 `approvedPlan`（绑定批准时的全局宿主集合、配置目标路径与二进制身份）：若批准后目标漂移或出现未在批准计划内的新宿主，Fail-Closed 拒绝扩大卸载范围或修改漂移目标。
  3. **OpenCode 直接卸载写后语义回读（`A-M02`）**：
     - 在 `src/adapters/host-native-mcp.ts:1265-1280` `replaceFileSafelyWithBackup` 成功后，重新通过 `readRegularFileSnapshotUnderRoot` + `parseStrictJsonObjectNoDuplicates` 回读 `opencode.json`，确认 `agentcarry` 条目确已移除且 JSON 结构合法、其余条目完整后方返回 `ok: true`；否则返回 `execution_failed`。
  4. **`antigravity` 重定向环境变量守卫（`A-L1`）**：
     - 在 `buildVerifiedHostChildEnv` 中为 `antigravity` 增加显式守卫：检查 `GEMINI_CLI_HOME` 与 `XDG_CONFIG_HOME`（若指向非默认 `~/.config` 或非期望 home 时 fail-closed，逻辑复用 `opencode`/`gemini-cli` 既有守卫模式），补齐对应负向单测。
  5. **新增回归单测**（`test/v151-setup-auto-native.test.ts`）：
     - `grok-build` 降级仅探测/手动提示（绝不触发 `grok mcp add/remove`）；
     - `uninstallSetup` 传入 `approvedPlan` 后，若批准后目标路径漂移或新增未批准宿主 → 拒绝修改并保留原文件；
     - `antigravity` 外部重定向环境变量 fail-closed 负向测试；
     - OpenCode 直接卸载写后回读成功与回读异常路径验证。

### B3-F4：`evals/agent-bench/four-cell.mjs` 补齐严格模式同质性、摘要格式、评分类型与数据质量门禁
- **对应审计项**：GLM `D-L1`；OpenAI `D-B01` / `D-M02`
- **涉及文件**：`evals/agent-bench/four-cell.mjs`、`evals/agent-bench/self-test.mjs`、`test/v150-eval-gates.test.ts`
- **精确要求**：
  1. **构建摘要格式与单臂同质性**：
     - 新增 `HEX64_RE = /^[0-9a-f]{64}$/i`，`hasComparableKnownScheme` 必须校验 `acBinSha256A` 与 `acBinSha256B` 均匹配 `HEX64_RE`（非合法 64 位 hex 不可判为有效构建摘要）；
     - 在 `strict` 模式下（且 `!allowSameBinary`），校验 Arm A 内所有配对的 `acBinSha256A` 为单一值（`Set.size === 1`）且 Arm B 内所有配对的 `acBinSha256B` 为单一值（`Set.size === 1`）；否则追加 `incompleteReasons.push("MIXED_BUILD_WITHIN_ARM")` 并判 `INCONCLUSIVE` / `exitCode = 1`。
  2. **严格评分类型校验（拒绝畸形 `outcome.passed` 布尔强转）**：
     - 读取 `score.json` 时，若 `typeof score?.outcome?.passed !== "boolean"`（如缺失、`null`、字符串 `"false"`），不将其 `Boolean(...)` 强转为有效通过/失败，记入 `invalidScores` 并在 `strict` 模式下追加 `INVALID_SCORE_SCHEMA` → `INCONCLUSIVE` / `exitCode = 1`。
  3. **数据质量违规与 `--strict` 联动**：
     - 若存在 `directDbReadDetected` 或 `hostMode` 冲突（已在 `dataQualityWarnings` 中检出），在 `strict` 模式下追加 `DATA_QUALITY_VIOLATION` → `INCONCLUSIVE` / `exitCode = 1`（非 strict 模式保持原有告警行为）。
  4. **新增回归单测**（`test/v150-eval-gates.test.ts` 与 `evals/agent-bench/self-test.mjs`）：
     - Arm A 混用两个不同 64 位 hex `acBinSha256` → `--strict` 判 `INCONCLUSIVE` + `MIXED_BUILD_WITHIN_ARM`；
     - 非 64 位 hex 伪摘要（如 `"short-hash"`）→ `--strict` 判 `INCONCLUSIVE` + `UNPROVEN_DISTINCT_BUILD_DIGESTS`；
     - `score.outcome.passed = "false"`（非 boolean）→ `--strict` 判 `INCONCLUSIVE` + `INVALID_SCORE_SCHEMA`；
     - `traceAnalysis.directDbReadDetected = true` → `--strict` 判 `INCONCLUSIVE` + `DATA_QUALITY_VIOLATION`。

### B3-F5：`evals/dogfood.mjs` 遥测故障与宿主退出码隔离
- **对应审计项**：OpenAI `D-M01`
- **涉及文件**：`evals/dogfood.mjs`、`evals/dogfood-self-test.mjs`
- **精确要求**：
  1. 在 `evals/dogfood.mjs` 的 `launch` / `finish` 退出路径中，将结束态 `record(...)` 与临时目录清理分别包裹独立 `try/catch`（出错时仅向 `process.stderr` 输出一行脱敏诊断告警），确保遥测或清理异常**绝不覆盖被包装宿主的真实退出码或信号终止行为**。
  2. 在 `evals/dogfood-self-test.mjs` 中新增一条回归测试：模拟子进程退出码 0（或非零退出码如 42）时 journal 不可写/触发记录异常，断言 wrapper 仍准确返回子进程原始退出码（0 或 42）。

---

## 二、强制验收清单（DS 必须在独立 Worktree 内全部实跑通过）

| 序号 | 命令 / 检查项 | 预期结果 |
| :--- | :--- | :--- |
| 1 | `npm run typecheck` | exit 0，0 TS 错误 |
| 2 | `XDG_CONFIG_HOME=/tmp/ac-external-xdg-test npm test` | 全绿（原 170 + 新增全部回归用例，0 fail，0 skipped） |
| 3 | `env -u XDG_CONFIG_HOME node --test test/v151-setup-auto-native.test.ts` | 全绿（0 fail） |
| 4 | `npm run evals` | 6/6 PASS（`CACHE_PREFIX_STABILITY` 100%） |
| 5 | `npm run test:eval-gates` | `ALL 11/11 CHECKS PASSED` + `dogfood-self-test` 全绿（≥9/9 PASS） |
| 6 | 洁净临时副本（无 `.omp/`）跑 `node --test evals/dogfood-self-test.mjs` | 全绿（0 fail，跑完清理临时目录） |
| 7 | 不变量核验：`SCHEMA_VERSION === 8`、MCP 7 工具、`git diff --name-only` 零越界、全改动 PII/路径扫描 0 命中 | 全部通过 |
| 8 | 主工作树检查：主工作树及 `dist/` 未变动，未 `git commit` / `git push` | 全部通过 |

---

## 三、DS 交付报告格式（交由主脑 Antigravity 复核）

1. Worktree 路径与分支信息（主目录用 `~/` 表示）
2. 变更文件清单（`git status --short` + `git diff --stat`）
3. B3-F1 至 B3-F5 逐项实现要点（附关键 `file:line`）
4. 强制验收清单（1–8）原始实测结果（逐条列命令、退出码与计数）
5. 纪律确认（未 commit/push、未触碰主工作树 `dist/`、未改 Schema/Manifest/MCP 工具数、零本机路径/凭据）。
