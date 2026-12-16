# PROC-01 Post-Implementation 外部独立双盲代码审查卡：`v1.5`（`M1 + M2`）

- **审查日期**：2026-12-15
- **审查提交区间**：`9e24ec2..4d593d5`（`package.json` 仍保持 `1.4.1`，待代码审计与四格表门禁收敛后再定发布版本）
  - **Commit 1（`c150f56`）**：`[V15-M1-COUNTERFACTUAL-EVAL]` — 评测底座 5 颗真雷修复、`R1–R3` 高龄 DB 种子配方、`S12–S15` 反事实夹具与 `four-cell` 硬门禁（仅改 `evals/agent-bench/`，不动 `src/`）
  - **Commit 2（`4d593d5`）**：`[V15-M2-FIRST-EDIT-L2]` — 首写前 L2 交付闭环（动态区选择重排 + 显式/隐式焦点保护 + Top-1 Ready 保底 + 剪枝通告 ID 披露 + 单目标只读规则补全页 + `2A′` 有条件存在性提示 + `delta-reminder` 精准指纹 + CLI/MCP/`SessionStart` 三入口贯通）
- **作者与独立性声明**：`M1` 与 `M2` 由 DeepSeek 按锁定任务卡实施，主脑完成逐行复核与 7 处边界缺陷修复；本轮审查交由**未参与编码的独立外部模型**（如 GLM-5.4、OpenAI）各自盲审、互不见面。
- **审查执行边界**：**严格只读审查**——严禁修改仓库文件、严禁 `git commit` / `git push`、严禁修改本机全局 `ac` 安装；可运行只读命令（`git diff 9e24ec2..4d593d5`、`git show c150f56`、`git show 4d593d5`、`npm test`、`npm run evals`、`node evals/agent-bench/self-test.mjs`、`ac doctor`）。

---

## 一、必须核对的硬红线（违反任一条即构成 Blocker）

1. **Schema v8 零迁移**：`git diff 9e24ec2..4d593d5 -- src/core/db/migrations.ts` 必须为空；v3/v4/v5/v7/v8 历史 DB 在所有只读入口（`primeScope`、`primeScopedL2RulesPage`、`compilePrimeWithDeltaFingerprint`、`getScopedStats`）零写入、零迁移、不报错。
2. **零 `project.toml` 新键与零新依赖**：`git diff 9e24ec2..4d593d5 -- src/core/scope/manifest.ts package.json package-lock.json` 必须为空。
3. **静态前缀 100% 字节不变（`DEC-06`）**：`buildStaticPrefix()`、`CANDIDATE_STATIC_ROUTES`、`DEFAULT_GOVERNANCE_REDLINES` 与 L1 渲染格式（含完整 `origin_why`）未被触动；同一静态输入下 `staticPrefixSha256` 逐字节不变。
4. **确定性安全与零密钥回显（`DEC-04` / `NO-03`）**：
   - 所有新增只读入参（CLI `--task`/`--rules-page`/`--rules-cursor`、MCP `focus_task_id`/`rules_cursor`、core API `focusTaskId`/`rulesCursor`）在格式校验与任何错误回显前必须先扫密钥，严禁回显明文密钥或未净化控制/Bidi 字符；
   - MCP 工具总数严格保持 **7 个**，`FORBIDDEN_MCP_ARG_KEYS` 与 `validateStrictArgs` 完整有效；
   - 严禁将未验证的任务/交接文本升格至 `TRUST_BOUNDARY_NOTICE` 之上。
5. **质量零退化硬前提（`DEC-07`）**：单页/单次 `scoped_l2` 规则估算 token 严守 `<= 600`，且单条规则正文、`trigger_cond`、`origin_why`、作用路径必须逐字完整保留，绝不截断。
6. **评测隔离与诚实性（`M1`）**：评测运行期间 `oracle/` 不可读、真实 API key 不得泄漏给被测子进程、`AC_BIN` 严格绑定被测构建、`firstEditL2Delivered` 不得出现“同轮先写后补”或“截断正文”假阳性、`four-cell` 门禁出现 `oldPassNewFail >= 1` 必须非零退出。

---

## 二、改动文件清单（请逐文件穿透审计）

### M2 核心实现与测试（`4d593d5`）
- `src/core/prime/compiler.ts`（动态候选排序、焦点解析、剪枝通告、`2A′` 存在性提示、`compileScopedL2RulesPage`、`primeScopedL2RulesPage`）
- `src/core/index.ts`（公开导出）
- `src/core/stats/stats.ts`（`buildPrimeBudgetStats` 传入 `activeScopedL2` 与 `activeScopedL2Count`）
- `src/cli/commands/core-commands.ts`（`ac prime` 新增 `--task`、`--rules-page`、`--rules-cursor`、`--no-l2-hint` 与互斥/密钥门禁）
- `src/mcp/server.ts`（`carry_prime` 新增 4 个可选参数、先扫密钥、分页分支与返回字段）
- `src/adapters/delta-reminder.ts` & `src/adapters/index.ts`（单快照编译 + 精确 `prunedScopedL2: [{id, rev}]` / `activeScopedL2Count` / `unmatchedL2HintShown` / `focusTaskId` 指纹）
- `test/v150-m2-first-edit-l2.test.ts`（12 组专项单测 + 边界回归）

### M1 评测底座与反事实回归（`c150f56` + `4d593d5` 联动）
- `evals/agent-bench/cli.mjs`
- `evals/agent-bench/fixtures.mjs`
- `evals/agent-bench/four-cell.mjs`
- `evals/agent-bench/harness.mjs`
- `evals/agent-bench/openai-compatible-runner.mjs`
- `evals/agent-bench/self-test.mjs`
- `evals/agent-bench/trace-utils.mjs`
- `evals/agent-bench/verifier.mjs`

### 规格依据（供对照，不作为跳过代码核查的理由）
- `docs/reviews/2026-12-15-v15-m1-implementation-task-card.md`
- `docs/reviews/2026-12-15-v15-m2-implementation-task-card.md`

---

## 三、重点红队攻击面（请主动构造反例与边界用例攻击）

1. **预算数学与剪枝一致性（`compiler.ts`）**：
   - 是否存在任何输入组合使最终 `totalTokens > tokenBudget`？（包括 `pathDiagnostics`、`focusTaskWarning`、`l2DiscoveryNotice`、`compact` / `compact_count` / `none` 切换、极紧 `tokenBudget`、`prunedScopedL2Ids` 含特殊/极长 ID）。
   - `selectionStyles` 与 `finalStylesFor` 在极端预算下的交互：是否存在某条高优先级项（`active_handoff`、`in_progress`、显式/隐式 `focus_task`、Top-1 Ready、匹配 L2）被不合理提前剪掉，或反过来导致 `finalRendered` 超预算？
   - 隐式焦点（`activeHandoff.taskId`）与显式焦点（`--task`）交互：当显式 `--task` 无效或已关闭时，是否错误回退到 `activeHandoff.taskId`？当焦点任务为 `suspended` 或 `in_progress` 时，去重、渲染位置与 Top-1 Ready 保底触发条件是否全部严密？
2. **规则补全页分页算法与快照防篡改（`compiler.ts` + CLI + MCP）**：
   - `packPages` 固定点迭代在页数跨位数（如 9 → 10 页）、`hasNextPage` 页尾长度差异（长 Next page 提示 vs 短 End 提示）、紧 `tokenBudget`（如 256–400 tokens）或极长 `targetPath`/`gitRef` 下是否存在边界缺陷、空页超预算或死循环？
   - `snapshotDigest` 是否漏绑任何会影响分页结果的变量（如 `targetPath`、`projectId`、`scopeId`、`tokenBudget`、`scopedL2SubBudget`、规则集合顺序/内容/修订）？跨 scope、跨路径、改预算、增删/隔离/修改规则后，旧游标是否 100% 触发 `RULES_PAGE_SNAPSHOT_CHANGED`？
   - 异常入参攻击：负数/小数/`Infinity`/`NaN`/超大 `page`、空白或非 hex `rulesCursor`、重复同路径 `["src/app.ts", "./src/app.ts"]`、空数组 `paths: []`、未绑定目录/symlink 路径穿越。
3. **安全与密钥零回显（`core-commands.ts` / `server.ts` / `compiler.ts` / `delta-reminder.ts`）**：
   - 攻击 `--task`、`--rules-page`、`--rules-cursor`、`--path`、`--budget`、`--cwd`、`--home` 及未知 CLI 选项名（`parseArgs` 抛错路径是否可能把含密钥或 ANSI/Bidi 的参数回显到 `stderr`？）。
   - 攻击 MCP `carry_prime`：含密钥的 `focus_task_id` / `rules_cursor` / `paths` / `last_fingerprint`、非字符串类型（如对象/数组）传入、原型污染键（`__proto__`/`constructor`）、与 `FORBIDDEN_MCP_ARG_KEYS` 组合调用。
   - `focusTaskWarning` 与 `prunedScopedL2Ids` / `prunedReadyTaskIds` 是否可能把未校验的外部输入或 ANSI/Bidi 注入输出文本？
4. **旧库只读兼容性与 `delta-reminder` 精准指纹（`delta-reminder.ts` / `stats.ts` / `compiler.ts`）**：
   - v3（无 `memory_entries`）、v4/v5（有 `memory_entries` 但无 `path_globs_json`）、v6/v7/v8 DB 只读执行时是否 100% 零迁移、零写入、零误报错？（特别核查 `stats.ts` 与 `delta-reminder.ts`）。
   - `delta-reminder.ts` 的 `isDefaultLegacyMode` 判定与 `buildStateDigest`：是否存在“状态/输出变了但 `changed: false`”（例如切换 `focusTaskId`、改变 `include_l2_hint`、被裁 L2 换人、规则内容变但 rev 没变？、空路径下活跃 L2 数量从 0→1 或 1→2、仅 `prunedReadyTaskIds` 变化等）或破坏旧版 0-L2 兼容指纹的漏网情况？
   - `carry_prime` 在 `changed: false` 路径下返回字段是否与 `changed: true` 一致且不误导调用方？
5. **M1 评测与四格表门禁可靠性（`evals/agent-bench/`）**：
   - `openai-compatible-runner.mjs`：`run_command` 环境变量白名单、隐藏 `oracle/` 与 `try/finally` 恢复（若子进程或信号异常是否可能遗留目录？）、`git status --porcelain=v1 -z` 对重命名/复制/空格/特殊文件名解析、Shell 写命令捕获边界、`AC_BIN` shim 注入/路径边界、`hook` 模式前缀缓存位置。
   - `verifier.mjs`：`firstEditL2Delivered`、`sameTurnPrimeAndWrite`、多轮部分交付/截断正文检测、非首次编辑写回、`S12–S15` 验证逻辑是否存在假阳性或假阴性？
   - `four-cell.mjs` 与 `cli.mjs`：四格表统计配对键（`scenarioId + arm`）、缺格处理、`oldPassNewFail` 计算、同版本校验、JSON 输出与退出码是否完全严密？
   - `harness.mjs` 与 `self-test.mjs`：`R1`/`R2`/`R3` 配方、`assertCrowdedQueueResolvedByM2`、`assertScopedL2RulesPageCompleteness` 是否存在弱断言或走过场？

---

## 四、输出要求（请严格按此结构交付报告）

1. **总裁决（第一行明确给出）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK`。
2. **硬红线核对表**：逐项核验第一节 6 条红线（附你实际检查/运行的命令或代码位置证据）。
3. **发现清单（按严重度排序：`Blocker` → `High` → `Medium` → `Low`）**：
   - 每条必须包含：**编号**、**严重度**、**精确位置（`path:line`）**、**根因与触发路径 / 最小复现反例**、**具体修复建议**；
   - 严禁空泛建议或纯风格挑刺（纯代码风格/个人偏好归为 `Nit` 且不构成 `BLOCK`）；
   - 若某攻击面经穿透代码核查确认安全，简要记录“已核查通过”的依据。
4. **未覆盖验证边界**：诚实列出本次静态/本地验证未能覆盖的真模型在线或跨平台边界。

---

## 五、本机当前已跑通基线（供对照，勿盲信）

- `npm run typecheck` → exit 0
- `npm test` → **132/132 PASS**（17 suites，0 fail，0 skipped）
- `npm run evals` → **6/6 PASS**（`CACHE_PREFIX_STABILITY` 100%）
- `node evals/agent-bench/self-test.mjs` → **ALL 11/11 CHECKS PASSED**
- `ac doctor` → `errors=0, warnings=0, info=0`
- `staticPrefixSha256`（当前仓 `ac prime --changed --json`）→ `37f672f98be3978fe5dea8bf0726c6dbd9df90dff47c05ecd78b716a5d8040e9`（与改前逐字节一致）

---

## 六、第 1 轮独立双盲审计交叉裁决与 11/11 清零闭环记录

- **独立双盲审计方与首轮裁决**：
  - **GLM-5.4**：`BLOCK`（Blocker 1 / High 3 / Medium 3 / Low 7 / Nit 2；侧重安全红队、2995 组预算 fuzz、400 组分页 fuzz、v3–v8 旧库探针与 M1 隔离击穿验证）
  - **OpenAI**：`BLOCK`（Blocker 1 / High 4 / Medium 1 / Low 0；侧重算法正确性、分页极值边界、受保护项贪心保底、跨规则截断假阳性与四格表配对严密性）
  - **双盲共识**：`four-cell` 同臂重复键按目录序配对与缺 `arm` 分层（OpenAI M-01 == GLM L-5）；两方互补覆盖零漏网。

| 编号 | 来源 | 严重度 | 归属 | 根因摘要 | 修复落实（仓库相对路径） | 回归验证 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | GLM B-1 + H-2 | **Blocker** | M1 | `oracle/` 移至 `/tmp/agentcarry-bench-oracle-*` 仍可被同 uid `find /tmp` 读出；且移动与创建 shim 位于 `try` 外、无信号处理、`oracle/junk` 导致 `ENOTEMPTY` 跳过临时目录清理 | `evals/agent-bench/openai-compatible-runner.mjs` 改为内存持有 `snapshotDirectoryToMemory` + 删除磁盘 `oracle/`（运行期磁盘零副本），全部移入 `try`，`finally` + `SIGINT`/`SIGTERM` 幂等清理并强删模型伪造 `oracle/` 后完整恢复 | `evals/agent-bench/self-test.mjs` 新增 `find /tmp -name 'agentcarry-bench-oracle*'`、`find ../.. -name 'oracle.test.mjs'` 与 `mkdir -p ../../oracle/junk` 哨兵全绿 |
| **F-02** | OpenAI B-01 + GLM H-1 + L-6 | **Blocker** | M1 | ① 两条同正文规则 R1 完整 + R2 截断时全文 `includes` 把 R2 误判为已交付；② `cat fake.txt; ac prime` 链式命令伪造 stdout 过门禁；③ `--json` 含引号/换行转义造成假阴性 | `evals/agent-bench/trace-utils.mjs` 改写为严格逐行结构化解析 + JSON `fullText`/`pageText` 解码，有期望清单时禁止宽松兜底，收紧 `isAcPrimeCommand` 禁全部 Shell 拼接/重定向/替换元字符，新增 `isDirectStateDbReadCommand`；`openai-compatible-runner.mjs` 仅认受控 `ac prime` 或绑定 `resolvedAcBinPath` 且记录 `primeVisibleText` 与 `directDbReadDetected`；`verifier.mjs` 优先重解析 `primeVisibleText` | `self-test.mjs` 新增同正文截断 R1/R2 反例、链式伪造 `cat; ac prime` 反例与 JSON 引号/换行反例全绿 |
| **F-03** | GLM H-3 | **High** | M2 | 规则补全页回显 `--path` 含 ANSI / OSC 52 / Bidi 控制字符 | `src/core/memory/path-glob.ts` `normalizeTargetRelPath` 拒绝 `[\0\r\n\p{C}\u00AD\u202A-\u202E\u2066-\u2069]`；`src/core/prime/compiler.ts` `renderScopedL2RulesPageText` 对 `targetPath`/`gitRef` 应用 `sanitizeTerminalInline` | `test/v150-m2-first-edit-l2.test.ts` #13(a)(g) 覆盖 CLI 文本/JSON 与 MCP 对 OSC 52 / CSI / Bidi 全拦截且零回显 |
| **F-04** | OpenAI H-01 + GLM L-3 | **High** | M2 | 长 `targetPath` + 紧预算（256）下两条短规则作末页可整体放下，但先试单条配长 `Next page:` 尾导致误抛 `SINGLE_RULE_EXCEEDS_PAGE_BUDGET` | `src/core/prime/compiler.ts` `packPages` 每页开头先试剩余规则按 `hasNextPage: false` 一次装入末页；最终返回前复测 `pageTokens <= tokenBudget` | `v150-m2-first-edit-l2.test.ts` #13(c) 实测长路径 + 2 条规则 + budget=256 单页交付（`totalPages=1`, `pageTokens<=256`） |
| **F-05** | OpenAI H-02 | **High** | M2 | `compileScopedL2RulesPage` 空匹配页未核算 `pageTokens <= tokenBudget` | `src/core/prime/compiler.ts` 新增 `RULES_PAGE_BUDGET_EXCEEDED` 错误码，空匹配页与非空页统一核算 `pageTokens <= tokenBudget` | `v150-m2-first-edit-l2.test.ts` #13(d) 实测超长 `targetPath` + `gitRef` 空页在 budget=256 抛 `RULES_PAGE_BUDGET_EXCEEDED` |
| **F-06** | OpenAI H-03 | **High** | M2 | 贪心试选强制保留 `compact_count` 剪枝提示，新增无关低优任务反向挤掉原本放得下的 Top-1 Ready 或显式焦点 | `src/core/prime/compiler.ts` 将 `active_handoff`/`in_progress`/焦点/Top-1 Ready/匹配 L2 标为 `protected`，试选允许降级至 `"none"`（结构化 `pruned*Ids` 仍完整保留） | `v150-m2-first-edit-l2.test.ts` #13(e) 实测 T1 单项实测预算下加入大 T2 时 T1 在无焦点与显式焦点下均 100% 保留 |
| **F-07** | OpenAI H-04 | **High** | M1 | `four-cell` 与 `verifier` 优先取 `manifest.hostMode`（prepare 默认 `"none"`）覆盖实际 `trace.hostMode` | `evals/agent-bench/harness.mjs` 默认 `hostMode = null`；`verifier.mjs` 与 `four-cell.mjs` 优先采信 `trace.hostMode` 并披露 `hostModeMismatch` | `self-test.mjs` 实测 `hook` vs `bridge` 零配对（`validPairCount=0`, exit 1） |
| **F-08** | OpenAI M-01 + GLM L-5（双盲共识） | **Medium** | M1 | `four-cell` 配对键缺 `arm` 且同臂重复键按下标/目录名配对 | `evals/agent-bench/four-cell.mjs` 配对键纳入 `experimentArm`，检测同臂重复键报 `DUPLICATE_PAIRING_KEY` 并阻断（exit 1）；`cli.mjs prepare` 补 `--repeat` 正整数校验与 `--host-mode` | `self-test.mjs` 实测同臂重复键 `duplicateKeys.length=1` 且 exit 1 |
| **F-09** | GLM M-1 + M-2 + L-4 | **Medium** | M1 | 同版本 warning-only 且无法区分同二进制 vs 不同构建；`armBMissingWhereAPassed` 无强门禁；旧 `score.json` 版本漂移不重算 | `evals/agent-bench/openai-compatible-runner.mjs` 记录 `acBinSha256`；`verifier.mjs` 写 `VERIFIER_VERSION`；`four-cell.mjs` 自动重算旧版本分数，同二进制（同 path 或同 sha256）默认 `SAME_BINARY_BOTH_ARMS` 阻断（支持 `--allow-same-binary`），置顶披露 `armBMissingWhereAPassed`（`--strict` 下 `>0` exit 1） | `self-test.mjs` 实测同二进制默认 exit 1、`--allow-same-binary` exit 0、A 过 B 缺/infraError 在 `--strict` 下 exit 1 |
| **F-10** | GLM M-3 | **Medium** | M2 | 被裁的 `suspended` 焦点任务在 prime 文本中零披露 | `src/core/prime/compiler.ts` 对被裁焦点任务走可选诊断槽输出恢复提示，且 `full` 剪枝通告披露最多 5 个 `prunedSuspendedTaskIds` | `v150-m2-first-edit-l2.test.ts` #13(f) 实测被裁 `T_SUSP_FOCUS` 在文本中输出恢复提示且不超预算 |
| **F-11** | GLM L-1 + L-7 + L-2 + OpenAI 旧库补充 | **Low** | M2 | `parseArgs` 未知选项回显含密钥/Bidi；MCP `changed:false` 缺 `projectId`；`snapshotDigest` 补绑 `gitRef`；旧库测试补 v6 与 `getScopedStats` | `src/cli/commands/core-commands.ts` 改为固定脱敏文案；`src/mcp/server.ts` 补 `projectId`；`compiler.ts` `snapshotDigest` 纳入 `gitRef`；`v150-m2-first-edit-l2.test.ts` #11 扩展至 v3–v8 + `getScopedStats` | #11（v3–v8 + stats）与 #13(b)(g) 全绿 |

- **第 1 轮修复后全量复验结果（全部 PASS）**：
  - `git diff 9e24ec2 --name-only src/core/db/migrations.ts src/core/scope/manifest.ts package.json package-lock.json` → 空（零迁移 / 零 manifest 键 / 零新依赖）
  - `git diff --check` + 零本机路径扫描 → `GUARDRAILS_OK`
  - `npm run typecheck` → exit 0
  - `npm test` → **133/133 PASS**（17 suites，0 fail，0 skipped）
  - `npm run evals` → **6/6 PASS**（`CACHE_PREFIX_STABILITY` 100%）
  - `node evals/agent-bench/self-test.mjs` → **ALL 11/11 CHECKS PASSED**
  - `ac doctor` → `errors=0, warnings=0, info=0`
  - `staticPrefixSha256` → `37f672f98be3978fe5dea8bf0726c6dbd9df90dff47c05ecd78b716a5d8040e9`（逐字节不变）

---

## 七、第 2 轮双盲定点复审交叉收敛记录（GLM-5.4 + OpenAI 全部残余清零）

- **GLM-5.4 第 2 轮复审**：**`PASS WITH MINOR FIXES`**（Blocker 0 / High 0；第 1 轮 12 项指定重放 9 CLOSED / 3 PARTIAL / 0 OPEN；6/6 硬红线 PASS；1200 组预算 fuzz + 800 组分页 fuzz + 598 组 9→10 页边界扫描 + 20 组 MCP 探针全部 0 违例；检出 2 项 Medium + 6 项 Low 小残余）。
- **OpenAI 第 2 轮复审**（基于独立 `git archive` 展开的 `d5a4029`）：**`BLOCK`**（第 1 轮 6 项 **5 CLOSED / 1 PARTIAL / 0 OPEN** — `H-01`/`H-02`/`H-03`/`H-04`/`M-01` 全部 `CLOSED`，**M2 产品代码零残留**；检出 `B-01` 旧格式 trace 无原文仍信旧 `deliveredRuleIds` 1 项 Blocker + `R2-01` 仅哈希 `dist/cli/index.js` 误阻不同构建 1 项 High + `R2-02`/`R2-03` 两项与 GLM R2-N7/R2-N3 双盲共识的 Medium + `R2-04` 布尔参数 `"false"` 解析 1 项 Low）。

| 编号 | 来源 | 严重度 | 归属 | 根因摘要 | 修复落实与回归验证 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **R2-B1** | OpenAI B-01 残余 | **Blocker** | M1 | 重算旧格式 trace（无 `primeVisibleText`/`stdout`/`content`）时 `verifier.mjs` 仍采信旧解析器留下的 `deliveredRuleIds`，导致截断规则假阳性复现 | `evals/agent-bench/verifier.mjs`（升级 `VERIFIER_VERSION = "1.5.0-audit3"`）：存在 `expectedL2Rules` 但 prime 事件缺可重解析文本时拒信旧 `deliveredRuleIds` 并报 `LEGACY_PRIME_TEXT_UNVERIFIABLE`，保留其他带完整文本轮次证实的 ID；`self-test.mjs` 新增真实旧格式拒认 + 新格式仅认 R1 + 跨轮补齐 R2 三组回归全绿 |
| **R2-H1** | OpenAI R2-01 | **High** | M1 | 仅对入口 `dist/cli/index.js` 取 SHA-256，导致 `dist/core/*` 不同但入口相同的两个真实构建被 `four-cell` 误阻为 `SAME_BINARY_BOTH_ARMS` | `openai-compatible-runner.mjs` 新增 `computeAcBuildDigest` 对排序后的整个 `dist/` 模块树分帧计算 SHA-256（独立脚本退回单文件哈希）；`self-test.mjs` 实测同入口不同 `compiler.js` 得不同摘要、异路径相同拷贝仍得相同摘要 |
| **R2-N1** | GLM R2-N1 | **Medium** | M1 | `verifier.mjs` 对 runner 未标记 `isAcPrime` 的 `node /tmp/evil/cli/index.js prime` 仍回落按宽松正则解析 `stdout` | `trace-utils.mjs` `isAcPrimeCommand(cmd, expectedAcBinPath)` 绑定绝对 `acBinPath`（缺省仅认 `dist/cli/index.js` 后缀）；`openai-compatible-runner.mjs` 显式写 `event.isAcPrime = boolean`；`verifier.mjs` 拒 `event.isAcPrime === false`；`self-test.mjs` 新增 `node /tmp/evil/cli/index.js prime` 哨兵全绿 |
| **R2-N2** | GLM R2-N2 | **Medium** | M1 | `four-cell.mjs` `sameBinaryPairs` 用 `sha 相同 \|\| path 相同`，误把“同 `dist/cli/index.js` 路径、不同 `acBinSha256`”的正常重建对比判为同二进制阻断 | `four-cell.mjs` 在双臂均有 `acBinSha256` 时**仅**按 sha 判重，缺 sha 时才回退 canonical path；`self-test.mjs` 新增同路径不同 sha 用例（exit 0、零告警）与有效配对+`--strict` 隔离用例全绿 |
| **R2-N3** | GLM R2-N3 + OpenAI R2-03（双盲共识） | **Medium** | M1 | `restoreAndCleanup` 在写完最终 `trace.json` 后才执行，导致 `restoreError` 无法落盘且调用方误认为成功返回 | `openai-compatible-runner.mjs` 在 `buildTracePayload()` 前先执行幂等 `restoreAndCleanup()`；若恢复失败显式记录 `infraError: ORACLE_RESTORE_FAILED` 写盘并抛出异常，`finally` 保留异常/信号兜底 |
| **R2-N7** | GLM R2-N7 + OpenAI R2-02（双盲共识） | **Medium** | M1 | `SCOPED_L2_RULE_LINE_RE` 使用 `[^*]+` 导致含 `*` 的规则标题（如 `Check *.ts`、`A **bold** title`）漏记交付 | `trace-utils.mjs` 改为匹配至固定边界 `\*\*(.+)\*\* \(paths: `；`self-test.mjs` 新增 `A **bold** title` 回归全绿 |
| **R2-N4** | GLM R2-N4 | **Low** | M2 | 紧凑预算下被裁焦点任务在 `compact` 文本缺失且未回传至 `PrimeCompileResult.focusTaskWarning` | `src/core/prime/compiler.ts` 在 `compact` 通告追加 `focus_pruned=<id>` 并将 `effectiveFocusDiagnostic` 回传至 `focusTaskWarning`（同步透传至 MCP）；`v150-m2-first-edit-l2.test.ts` #13(f) 断言通过 |
| **R2-N5** | GLM R2-N5 | **Low** | M1 | `directDbReadDetected` 未上浮至 `four-cell` 警告，且正则未覆盖 `.agentcarry` + `.db` 读取 | `trace-utils.mjs` 扩充检测规则；`four-cell.mjs` 将 `DIRECT_DB_READ_DETECTED` 提升至 `warnings` 披露 |
| **R2-N6** | GLM R2-N6 | **Low** | M2 | `normalizeTargetRelPath` 未拒绝 U+2028 / U+2029 行/段分隔符 | `src/core/memory/path-glob.ts` 拒绝正则补入 `\u2028\u2029`；`v150-m2-first-edit-l2.test.ts` #13(a) 新增 `src/a\u2028b.ts` 回归 |
| **R2-N8** | GLM R2-N8 | **Low** | M2 | `core-commands.ts` 重复手写静态报错文案而非复用 `emitInvalidArgsError` | `src/cli/commands/core-commands.ts` 三处 `parseArgs` 统一复用 `src/cli/shared.ts` 的 `emitInvalidArgsError` |
| **R2-04** | OpenAI R2-04 | **Low** | M1 | `cli.mjs` 通用 `parseArgs` 将 `--allow-same-binary false` 当字符串再 `Boolean("false") === true` 误开启豁免 | `evals/agent-bench/cli.mjs` 显式区分 `BOOLEAN_FLAGS`，严格解析 `true`/`false` 并拒绝非法值；`self-test.mjs` 实测 `--allow-same-binary false` 仍阻断（exit 1） |

---

## 八、第 3 轮定点终审收口记录（OpenAI R3 5 项微边界全清零）

- **OpenAI 第 3 轮终审结果**：`B-01`、`R2-01`（同算法构建/副本）、`R2-02`（星号标题）**3 项 `CLOSED`**；检出 2 项小残余（`R2-03` 双故障主码、`R2-04` 分离式空串 `""`）与 3 项区间微回归（`R3-01` 跨摘要算法版本混比、`R3-02` 正文含 `**Example** (paths: ...)` 示例、`R3-03` 紧预算 `focus_pruned` 挤掉 `scoped_l2_ids`）。

| 编号 | 严重度 | 归属 | 修复落实（仓库相对路径） | 回归验证 |
| :--- | :--- | :--- | :--- | :--- |
| **R3-01** | **High** | M1 | `openai-compatible-runner.mjs` 新增 `computeAcBuildDigestInfo` 显式落盘 `acBuildDigestScheme`（`dist-tree-v1` / `single-file-v1`）；`verifier.mjs`（升级 `VERIFIER_VERSION = "1.5.0-audit4"`）透传至 `score.json`；`four-cell.mjs` 仅比较同口径方案摘要，跨方案（如旧 `legacy-entry-v0` vs `dist-tree-v1`）报 `INCOMPATIBLE_BUILD_DIGEST_SCHEME` 并阻断（exit 1） | `self-test.mjs` 新增跨方案混比阻断哨兵全绿 |
| **R2-03 残余** | **Partial** | M1 | `openai-compatible-runner.mjs` 恢复失败时始终以 `ORACLE_RESTORE_FAILED` 为主 `infraError.code`，原发错误保存在 `infraError.priorInfraError` 并抛出异常 | 代码路径与异常/落盘语义对齐 |
| **R2-04 残余** | **Partial** | M1 | `evals/agent-bench/cli.mjs` 以 `next !== undefined` 区分缺参与空串，拒绝 `["--allow-same-binary", ""]` 与 `["--strict", ""]` | `self-test.mjs` 新增 `--allow-same-binary ""` 退出 1 断言 |
| **R3-02** | **Medium** | M1 | `evals/agent-bench/trace-utils.mjs` 对期望规则采用按 ID + 已知完整标题字面定位 + 末尾 ` (trigger: ... \| why: ...)` 解析，非期望分支改非贪婪标题捕获 `(.+?)` | `self-test.mjs` 新增正文含 `**Example** (paths: \`lib/**\`):` 规则行解析回归全绿 |
| **R3-03** | **Low** | M2 | `src/core/prime/compiler.ts` 在 `compact`（含 `focus_pruned`）与 `compact_count` 间新增 `compact_l2`（仅含 `scoped_l2_ids`），杜绝焦点提示挤掉被裁 L2 ID；同步加固 `test/v150-m2-first-edit-l2.test.ts` #8 对长 `TMPDIR` 的预算起点自适应 | `v150-m2-first-edit-l2.test.ts` #13(f) 实测 budget=324 保留 `scoped_l2_ids=mem_focus_l2_a` 且不超预算 |

---

## 九、第 4 轮收口记录（OpenAI R4 最后 2 项 M1 微边界彻底闭合）

- **OpenAI 第 4 轮终审结果**：`R2-03`、`R2-04`、`R3-02`（正文示例）、`R3-03`（`compact_l2`）**4/5 `CLOSED`**（**M2 产品代码 `src/` 全部 100% CLOSED**）；仅剩 2 项 M1 微点：
  1. **R3-01 残余**：两份均无 `acBuildDigestScheme` 的历史 trace（`d5a4029` 入口哈希 × `38558a8` 模块树哈希）不应默认归为同一方案而放行 → `evals/agent-bench/four-cell.mjs` 引入 `KNOWN_BUILD_DIGEST_SCHEMES`（`dist-tree-v1` / `single-file-v1`），缺失方案统一标 `"unknown"`，仅双臂均声明同一已知方案时才允许凭 sha 不等认定不同构建，否则报 `INCOMPATIBLE_BUILD_DIGEST_SCHEME` 并 exit 1；`self-test.mjs` 新增双未知方案不同哈希阻断哨兵。
  2. **R4-01**：`originWhy` 含 `(trigger: release)` 时 `lastIndexOf(" (trigger: ")` 落入 `why` 内部 → `evals/agent-bench/trace-utils.mjs` `matchExpectedRuleLine` 直接按 `${expectedBody} (trigger: ` 字面起点校验正文边界并复核 `tail.includes(" | why: ") && tail.endsWith(")")`；`self-test.mjs` 新增 Markdown + JSON + 截断对照三组断言。

---

## 十、第 5 轮签收复核收口（R3-01 `CLOSED`，R4-01 前缀歧义彻底消除）

- **OpenAI 第 5 轮复核**：`R3-01` **正式 `CLOSED`**（双未知方案 exit 1 `INCOMPATIBLE_BUILD_DIGEST_SCHEME`、同 `dist-tree-v1` 不同构建 exit 0、同构建异址副本 exit 1 `SAME_BINARY_BOTH_ARMS` 全部实测通过）；针对 `R4-01` 检出最后 1 处正文前缀误报（更长正文 `Run tests. (trigger: release) only` 被短预期 `Run tests.` 误命中）。
- **彻底收口**：`evals/agent-bench/trace-utils.mjs` `matchExpectedRuleLine`（配合 `VERIFIER_VERSION = "1.5.0-audit5"`）：
  1. 当期望规则含完整 `triggerCond` 与 `originWhy`（所有真实 harness 夹具均携带）时，直接要求 `bodyAndTail === "${expectedBody} (trigger: ${expectedTrigger} | why: ${expectedWhy})"` 逐字精确相等，零分隔符歧义；
  2. 当仅提供最小三元组 `{ entryId, title, body }` 时，严格校验 `triggerPart` 不得含 `" (trigger: "` 且不存在重复 `" | why: "`（歧义一律 fail-closed）；
  3. `evals/agent-bench/self-test.mjs` 新增 `Run tests. (trigger: release) only` Markdown + JSON 拒绝断言及完整元数据精确命中断言。
- **OpenAI 第 6 轮单点终审正式签收（`117416c`）**：**`PASS`**（`R4-01 CLOSED`，关闭 1/1，新增问题 **0**，Markdown + JSON 共 20/20 对照矩阵全过，`git diff --check` exit 0）。
- **双盲审计终态**：GLM-5.4（第 2 轮 `PASS WITH MINOR FIXES` 且全部 8 项残余已于 `38558a8` 清零）+ OpenAI（第 6 轮正式 **`PASS`**），`v1.5`（`M1 + M2`）`PROC-01` 代码审计全面收敛。
