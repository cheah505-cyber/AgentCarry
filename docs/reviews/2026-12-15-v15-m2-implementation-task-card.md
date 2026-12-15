# Implementation Task Card：`[V15-M2-FIRST-EDIT-L2]` 首写前 L2 交付闭环（交 DeepSeek 实施）

> **来源依据**：经 DeepSeek / GLM-5.4 / OpenAI GPT-6.3 Astra 多轮共 12 份评审与 3:0 交叉裁决锁定（详见 `docs/reviews/2026-12-15-memory-architecture-research-report.md` §8.5 与 `docs/reviews/2026-12-15-sim-dogfood-14d-feasibility-review-card.md` §4.4）。
> **代码基线**：`main` @ `c150f56`（`v1.4.1`，Schema v8，120/120 单测，6/6 evals，`M1` `self-test` 11/11 全绿）。
> **执行边界**：仅在当前工作区（或独立分支/worktree）完成代码与测试落地并跑通全量验证；**严禁**修改 `package.json` 版本号、**严禁**覆盖本机全局 `ac@1.4.1`、**严禁**执行 `git commit`、`git push` 或 `npm publish`（完成后交由主脑逐行验收并按 `PROC-01` 组织外部独立审查）。

---

## 0. 绝对红线与本次明确不做清单（Out of Scope）

以下红线经三方裁决锁定，实现过程中**不可静默违反**：
1. **Schema v8 零迁移**：严禁修改 `src/core/db/migrations.ts`，严禁新增表、列或触发器；v4–v8 历史 DB 在所有只读入口（`primeScope`、`primeScopedL2RulesPage`、`compilePrimeWithDeltaFingerprint`）必须保持零迁移、零写入兼容。
2. **零 `project.toml` 新键**：严禁修改 `ALLOWED_MANIFEST_KEYS`（`src/core/scope/manifest.ts`）。
3. **静态前缀 100% 字节不变（`DEC-06`）**：
   - 严禁改动 `buildStaticPrefix()`、`CANDIDATE_STATIC_ROUTES`、`DEFAULT_GOVERNANCE_REDLINES` 与 L1 渲染格式（**严禁删减或压缩 L1 `origin_why`**）；
   - 同一静态输入在任意新参数组合（`--task`、`--path`、`--no-l2-hint`、动态预算裁剪）下，`staticPrefixSha256` 必须逐字节一致。
4. **严格只读与先扫密钥（`mem_dec_readonly_secret` / `DEC-04`）**：
   - `ac prime`、MCP `carry_prime`、`delta-reminder` 与 `SessionStart` 必须保持 `readOnly: true` + `BEGIN DEFERRED ... ROLLBACK`，零 SQLite 写入、零旁路状态文件；
   - 任何新增用户输入（`--task` / `focus_task_id`、`--rules-cursor` / `rules_cursor`）在格式校验与任何可能回显输入的报错前，**必须先执行高置信度密钥扫描**（`scanTextForSecrets`），命中立即阻断且绝不回显原文。
5. **保持 MCP 7 工具总数不变**：严禁新增第 8 个 MCP 工具；仅扩展 `carry_prime` 的可选入参与返回字段，并继续严格维护 `FORBIDDEN_MCP_ARG_KEYS` 与 `validateStrictArgs`。
6. **质量零退化硬前提（`DEC-07`）**：单页/单次 `scoped_l2` 仍死守 ≤600 tokens 硬上限；单条规则正文、`trigger_cond`、`origin_why`、作用路径必须逐字完整保留，绝不截断规则正文。
7. **明确不做（严禁顺手塞入）**：
   - 不做 `2B` 动态目录前缀索引、不做 `2C` `PreToolUse`/`PreCompact`/`Stop` Hook；
   - 不做 `M3`（`ac memory lint`/`revise`/`confirm`/`retire`、`distill-import.ts:508`、`handoff --lesson`）与 `M4`（`ac events`/`handoff list`/`task log`/`scope list`、修改 `claude-code.ts` 未绑定静默行为）；
   - 不修改既有公开文档（`README*.md`、`docs/CAPABILITIES*.md`）。

---

## WP-1：核心编译器重构（`src/core/prime/compiler.ts`）

### 1.1 精确动态区选择次序与显式焦点保护
现有 `compilePrimeContext`（`src/core/prime/compiler.ts:628-705, 790-863`）按 `active_handoff → in_progress → ready → scoped_l2 → suspended` 贪心装入，总预算紧张时无关 `ready` 任务会先挤掉当前修改路径命中的 L4 `scoped_l2`。

改造后的**确定性候选装入优先级（高 → 低）**必须严格如下：
1. **硬项（不可裁）**：`staticPrefix` + `dynamicHeader`（含 `TRUST_BOUNDARY_NOTICE`）+ `pathDiagnostics`。超出 `tokenBudget` 时继续抛 `PrimeBudgetExceededError`。
2. **`active_handoff`**（0..1 条）。
3. **`in_progress_task`**（按 `sortTasksDeterministically` 排序）。
4. **显式焦点任务（`focus_task`）**：
   - 新增可选入参 `focusTaskId?: string`（`CompilePrimeInput` 与 `PrimeScopeOptions`）；
   - 焦点解析规则（严格绑定当前 `scope` 内已有任务，绝不跨 scope、绝不修改任务状态）：
     - 若显式传入 `focusTaskId`：先校验合法实体 ID（调用前已扫密钥）；在当前 `input.tasks` 中精确查找：
       - 找到且状态为 `in_progress`：已在第 3 步选入，去重且记录 `resolvedFocusTaskId`；
       - 找到且状态为 `ready` 或 `suspended`：提前至此第 4 步优先装入，去重，不再在后续第 7/8 步重复装入；
       - 未找到或状态为 `done`/`archived`：不崩溃、不切 scope，记录脱敏 `focusTaskWarning`（例如 `Requested focus task "<id>" not found or not open in current scope.`）并在动态区输出单行诊断（绝不回显未校验敏感字符串）。
     - 若未显式传入 `focusTaskId`，但 `activeHandoff?.taskId` 指向当前 `scope` 内某个 `ready` 或 `suspended` 任务：自动将其视为隐式显式焦点任务在第 4 步优先装入（同样去重）。
5. **无显式焦点时的 Top-1 Ready 保底**：
   - 仅当当前 scope 无 `in_progress` 任务、无第 4 步选出的 `focus_task`，且存在至少 1 条 `ready` 任务时，提前选入排序第一（最高优先级）的 `ready` 任务 1 条，防止 L2 规则把 Ready 区块完全清空。
6. **已匹配 L4 `scoped_l2_rule`**（按 `compareScopedL2Candidates` 排序，继续受 `scopedL2SubBudget <= DEFAULT_SCOPED_L2_PRIME_BUDGET (600)` 硬约束）。
7. **剩余 `ready_task`**（按 `sortTasksDeterministically` 排序，跳过已在第 4/5 步入选的 ID）。
8. **`suspended_task`**（按 `sortTasksDeterministically` 排序，跳过已在第 4 步入选的 ID）。

**渲染不变量**：
- 最终渲染分节顺序保持不变：`Verified Path-Scoped L2 Rules` 仍位于 `DYNAMIC_BOUNDARY_MARKER` 之后、`TRUST_BOUNDARY_NOTICE` 之前；
- 焦点任务无论原为 `ready` 还是 `suspended`，均渲染在其原状态分组下（严禁升格到信任边界之上），保持 `TRUST_BOUNDARY_NOTICE` 边界清晰。

### 1.2 剪枝通告披露被裁 L2 / Ready ID（可定位与可恢复）
改造 `assembleDynamicSuffix`（`src/core/prime/compiler.ts:440-530`）与贪心循环（`:790-903`）：
- **修复贪心循环中的一致估算**：循环内每次 `assembleDynamicSuffix` 试装时均须传入 `pathDiagnostics` 与准确的已裁/待裁信息，确保快慢路径估算一致且最终 `estimateBilingualTokens(finalDoc) <= tokenBudget` 严格成立。
- **`full` 剪枝通告**：
  - 保留原有总数与 `ACTIVE HANDOFF DROPPED` 警告；
  - 若 `prunedScopedL2Ids.length > 0`：明确列出最多 5 个被裁 L2 ID（超出折叠 `(+N more)`），并附补全提示：`Pruned scoped L2: <id1>, <id2>... -> run \`ac prime --path <file> --rules-page 1\` or \`ac memory show <id>\`.`
  - 若 `prunedReadyTaskIds.length > 0`：明确列出最多 5 个被裁 Ready Task ID（超出折叠 `(+N more)`），并附恢复提示：`Pruned ready tasks: <t1>, <t2>... -> run \`ac task show <id>\`.`
- **`compact` 剪枝通告**：
  - 在 `full` 超预算时降级为紧凑单行（附至多 3 个关键被裁 L2 ID 及总数）；若仍超预算再降级为纯计数 `compact` 或 `none`，绝不突破 `tokenBudget`。
- **结构化返回扩展（`PrimeCompileResult`，纯向后兼容增补字段）**：
  - `activeScopedL2Count: number`（当前项目全部活跃 L4 路径作用域 L2 总数）；
  - `unmatchedL2HintShown: boolean`；
  - `prunedScopedL2Ids: readonly string[]`；
  - `prunedReadyTaskIds: readonly string[]`；
  - `focusTaskId?: string`（成功解析到的显式焦点 ID）；
  - `focusTaskWarning?: string`（显式 `--task` 无效/非开放时的脱敏提示）。

### 1.3 `2A′` 有条件单行存在性提示（可开关、无 L2 严格 0 字节）
- `CompilePrimeInput` 与 `PrimeScopeOptions` 新增：
  - `activeScopedL2Count?: number`（在 `primeScope` 中由同一只读快照安全获取，v4–v5 缺表/缺列旧库安全回退 `0`，零迁移零报错）；
  - `includeL2DiscoveryHint?: boolean`（默认 `true`；允许 CLI `--no-l2-hint` / MCP `include_l2_hint: false` / 评测 `V1` 对照臂显式关闭）。
- **严格触发条件（全部满足才输出）**：
  1. `includeL2DiscoveryHint !== false`；
  2. `activeScopedL2Count > 0`；
  3. `targetPaths.length === 0`（无显式路径且 `--changed` 未命中任何路径）；
  4. `changedPathsDegradedReason === undefined`（降级诊断已有独立提示，不叠加）。
- **精确文案与位置**：
  - 位于 `DYNAMIC_BOUNDARY_MARKER` 之后、`TRUST_BOUNDARY_NOTICE` 之前，严格 1 行（绝不枚举目录前缀）：
    `> Path-Scoped L2 Notice: ${activeScopedL2Count} active path-scoped rule(s) exist in this project, but 0 were evaluated (no target paths supplied). Before first editing a target file, run \`ac prime --path <file>\` (or MCP \`carry_prime(paths)\`).`
  - **零字节与零挤占不变量**：
    - `activeScopedL2Count === 0` 或传入任意目标路径时，输出 **0 字节**；
    - 该提示绝不计入 `deliveredScopedL2`；
    - 若极紧预算下加入该提示会导致 `totalTokens > tokenBudget` 或挤掉 `active_handoff` / `in_progress` / `focus_task`，则自动省略该提示并置 `unmatchedL2HintShown = false`（先缩提示、不缩硬项与任务）。

---

## WP-2：单目标只读规则补全页（`compileScopedL2RulesPage` + `primeScopedL2RulesPage`）

### 2.1 设计目标与导出
在 `src/core/prime/compiler.ts`（并经 `src/core/index.ts` 导出）新增纯函数 `compileScopedL2RulesPage` 与只读运行时入口 `primeScopedL2RulesPage`，解决单目标路径命中 L2 总量 > 600 tokens 时无法完整取回的缺口，且**绝不突破单页 600-token 上限**。

### 2.2 精确错误码与快照绑定契约
新增专用错误类 `ScopedL2RulesPageError`（带稳定 `code`）：
- `RULES_PAGE_REQUIRES_SINGLE_PATH`：目标路径数量 !== 1 时直接拒绝；
- `RULES_PAGE_INVALID_PAGE`：`page` 非正安全整数（`< 1`）时拒绝；
- `RULES_PAGE_CURSOR_REQUIRED`：`page >= 2` 但未传 `rulesCursor` 时拒绝；
- `RULES_PAGE_SNAPSHOT_CHANGED`：传入 `rulesCursor` 与当前只读快照计算的 `snapshotDigest` 不一致时拒绝（明确提示“规则、作用域或预算已变化，请从第 1 页重新读取”）；
- `RULES_PAGE_OUT_OF_RANGE`：`totalMatched > 0` 且 `page > totalPages`（或 `totalMatched === 0 && page > 1`）时拒绝；
- `SINGLE_RULE_EXCEEDS_PAGE_BUDGET`：某条命中规则单条即超出该页可用 token 预算时显式报错（严禁截断规则正文或陷入零进度死循环）。

### 2.3 快照摘要、分页算法与渲染格式
1. **快照绑定摘要（`snapshotDigest`）**：
   - 在同一只读 SQLite `BEGIN DEFERRED ... ROLLBACK` 事务内执行；
   - `snapshotDigest = sha256(stableJson({ v: 1, projectId, scopeId, targetPath, tokenBudget, scopedL2SubBudget, matched: matchedEntries.map((m) => ({ entryId: m.entryId, revision: m.revision, contentHash: m.contentHash })) }))`（64 位小写 hex）。
2. **连续贪心分页**：
   - 复用 `filterVerifiedActiveScopedL2Memories`（与 `compilePrimeContext` 100% 同源匹配与确定性排序）和 `renderScopedL2Line`；
   - 每页受 `effectivePageBudget = Math.min(scopedL2SubBudget, tokenBudget)` 约束，计算该页页头+页尾固定开销后，按顺序尽可能装入最多连续完整规则行，使整页渲染 `estimateBilingualTokens(pageText) <= tokenBudget` 且页内规则总估算 token `<= scopedL2SubBudget (600)`；
   - 逐页切分出全部页面 `pages[]`，由此确定性得出 `totalPages = pages.length`、`hasNextPage = page < totalPages`、`nextCursor = hasNextPage ? snapshotDigest : null`；
   - 当 `matchedEntries.length === 0 && page === 1` 时，合法返回空页（`totalMatched: 0, totalPages: 0, deliveredScopedL2: [], hasNextPage: false, nextCursor: null`）。
3. **只读补充页渲染**：
   - 仅输出受信任 L4 路径规则补充视图（含 `project_id`、`scope_id`、`git_ref`、`target_path`、`page`/`totalPages`、`snapshot_digest`、完整规则行及下一页调用提示），**绝不混入未验证的 handoff/task 文本，绝不触碰或替换 `ac prime` 静态前缀**。

---

## WP-3：三入口等价贯通（CLI + MCP + `delta-reminder` + `SessionStart`）

### 3.1 CLI `ac prime`（`src/cli/commands/core-commands.ts`）
- 新增可选参数并更新 `PRIME_HELP_TEXT`：
  - `--task <taskId>`：指定只读焦点任务（先调用 `scanTextForSecrets` 拦截疑似密钥、不回显原文，再校验非空字符串）；
  - `--rules-page <n>`：启用单目标 L2 补全页（正整数）；
  - `--rules-cursor <digest>`：续页快照摘要（先密钥扫描再校验 64 位 hex）；
  - `--no-l2-hint`：关闭 `2A′` 单行存在性提示。
- **严格参数互斥校验**（返回 exit code 2）：
  - `--rules-cursor` 不能脱离 `--rules-page` 单独使用；
  - `--rules-page` 严禁与 `--changed`、`--export-index`、`--task`、`--no-l2-hint` 组合；
  - `--rules-page` 必须恰好配合 1 个 `--path <rel-path>`。

### 3.2 MCP `carry_prime`（`src/mcp/server.ts`）
- 保持 `AGENTCARRY_MCP_TOOLS` 严格 **7 个工具不变**；
- 在 `carry_prime` inputSchema 新增可选属性：
  - `focus_task_id`（string）
  - `rules_page`（integer, minimum: 1）
  - `rules_cursor`（string）
  - `include_l2_hint`（boolean）
- 在 `case "carry_prime"` 中：
  - 对 `focus_task_id`、`rules_cursor` 先执行 `scanTextForSecrets` 阻断，不回显原文；
  - `rules_cursor` 不能脱离 `rules_page`；`rules_page` 禁止与 `focus_task_id`、`last_fingerprint`、`include_l2_hint` 混用，且要求 `paths` 恰好含 1 条规范化路径；
  - `rules_page !== undefined` 时调用 `primeScopedL2RulesPage`，直接返回结构化分页结果 + `securityBoundary`；
  - 普通 `carry_prime` 调用 `compilePrimeWithDeltaFingerprint`（透传 `focusTaskId` 与 `includeL2DiscoveryHint`），并在响应中透传 `prunedScopedL2Ids`、`prunedReadyTaskIds`、`activeScopedL2Count`、`unmatchedL2HintShown`、`focusTaskId`、`focusTaskWarning`。

### 3.3 `delta-reminder.ts` 精准指纹扩展（`src/adapters/delta-reminder.ts`）
- `PrimeWithFingerprintOptions` 新增可选 `focusTaskId?: string` 与 `includeL2DiscoveryHint?: boolean`；
- 在同一只读 `BEGIN DEFERRED ... ROLLBACK` 事务中加载 `activeScopedL2 = store.listActiveScopedL2Memories(bound.projectId)`（兼容 v4–v5 缺表/缺列旧库安全回退 `[]`），将其数量与匹配列表传入 `compilePrimeContext`；
- **指纹精准度加固（`buildStateDigest`）**：
  - 计算 `prunedScopedL2 = compiled.prunedItems.filter(i => i.section === "scoped_l2_rule")` 并映射为 `[{ id, rev }]`（从 `activeScopedL2` 查找对应 `revision`）；
  - 当 `!isDefaultLegacyMode`（即传入了 `paths`、`tokenBudget`、`focusTaskId`、`includeL2DiscoveryHint === false` 或 `activeScopedL2.length > 0`）时，扩展指纹字段包含：
    - `pathsProvided`
    - `deliveredScopedL2: [{ id, rev }]`
    - `prunedScopedL2: [{ id, rev }]`（精确到 ID 与 rev，解决“被裁规则 A 换 B 但数量不变”漏触发！）
    - `activeScopedL2Count`
    - `unmatchedL2HintShown`
    - `focusTaskId`（若传入）
    - `pruningNoticeStyle`、`effectiveTokenBudget`
  - 当无路径、默认预算、无焦点、默认 hint 且 `activeScopedL2.length === 0` 时，**保持既有 legacy 指纹算法逐字节兼容**。

### 3.4 `SessionStart` Hook（`src/adapters/claude-code.ts`）
- 保持 `handleClaudeSessionStartHook` 调用 `primeScope({ ..., changedPaths: true })` 的只读与未绑定 fail-open 行为不变，自然继承 `M2` 预算重排与 `2A′` 提示（无 L2 仓 0 字节增量，静态前缀 SHA-256 逐字节不变）。

---

## WP-4：全边界确定性单测、旧库回归与 `M1` 联动更新

### 4.1 新增专项测试 `test/v150-m2-first-edit-l2.test.ts`（必须全覆盖以下 12 组断言）
1. **拥挤队列重排（`R1` 根因修复）**：active handoff + in_progress + 多条 Ready + 匹配 L2 在临界预算下，匹配 L2 优先于普通 Ready 完整交付，同时 `totalTokens <= tokenBudget`；
2. **显式焦点保护（`--task` 与 `handoff.taskId`）**：点名低优先级 P3 Ready 任务时，该焦点任务不被 L2 挤掉；无效/已关闭 `--task` 给出脱敏 `focusTaskWarning` 且不崩溃；含高置信度密钥的 `--task` 先被阻断且报错不回显原文；
3. **Top-1 Ready 保底**：无 `in_progress` 且无显式焦点时，即使 L2 占满，排序第一的 Ready 任务仍被保底保留；
4. **剪枝通告 ID 披露与临界预算（±1 token 边界）**：验证 `full` / `compact` / `none` 降级链路中 `prunedScopedL2Ids` 与 `prunedReadyTaskIds` 准确，且绝不突破 `tokenBudget`；
5. **单目标规则补全页全生命周期**：覆盖空匹配（page 1 空页）、超 600 tokens 多页（逐页合并并集 === 全量匹配集合，零丢失零重复）、单页内规则估算 <= 600、越界页 `RULES_PAGE_OUT_OF_RANGE`、多路径/零路径 `RULES_PAGE_REQUIRES_SINGLE_PATH`、单条超大 `SINGLE_RULE_EXCEEDS_PAGE_BUDGET`；
6. **续页快照绑定防篡改**：第 2 页缺游标抛 `RULES_PAGE_CURSOR_REQUIRED`；两页之间更新/新增/隔离规则或改预算后，旧游标抛 `RULES_PAGE_SNAPSHOT_CHANGED`；含密钥的 `--rules-cursor` 先拦截不回显原文；
7. **`2A′` 存在性提示精确边界**：`activeScopedL2Count === 0` 输出 0 字节；`activeScopedL2Count > 0` 且空目标路径输出 1 行提示且**不计入 `deliveredScopedL2`**；`--no-l2-hint` 恢复 0 字节；极紧预算下提示被自动省略且不挤掉交接/任务；
8. **`delta-reminder` 指纹全情景**：同裁剪数但被裁 L2 从 A 换 B → `changed: true`；空路径下项目从 0 条 L2 增至 1 条 L2 → `changed: true`；切换 `focusTaskId` → `changed: true`；状态未变 → `changed: false`；零 L2 兼容模式指纹与旧版一致；
9. **三入口等价（CLI + MCP `carry_prime` + `SessionStart`）**：CLI 与 MCP 的 `focus_task_id`、`rules_page`、`rules_cursor`、`include_l2_hint` 与互斥报错契约一致；MCP 工具总数仍为 7；`FORBIDDEN_MCP_ARG_KEYS` 仍全阻断；
10. **静态前缀 100% 字节不变**：跨 `--task`、`--path`、`--no-l2-hint`、动态裁剪变化，`staticPrefixSha256` 逐字节一致；
11. **旧库 v4–v8 只读零迁移兼容**：构造 v4/v5/v7/v8 历史 DB，执行 `primeScope`、`primeScopedL2RulesPage`、`compilePrimeWithDeltaFingerprint`，断言 DB 文件字节/版本零变化、无报错；
12. **边界安全回归**：`ac prime --rules-page` 与 `--changed` / `--export-index` / `--task` 互斥返回 exit 2。

### 4.2 联动更新 `evals/agent-bench/self-test.mjs` 与 `harness.mjs`
- `M2` 落地后，`R1` 拥挤队列的 `C0` 挤占缺陷已被根治：
  - 将 `evals/agent-bench/self-test.mjs` 第 10 项（`runRecipesAndScenariosSentinel`）对 `R1` 的断言升级为验证 **`M2` 修复态**：在 `R1` 拥挤队列下，`S13` 全部 2 条匹配 L2 完整交付（`l2Pruned === false`, `deliveredL2Count === 2`）**且**显式焦点任务 `BENCH-S13`（来自 `handoff.taskId`）仍保留在 `includedItems` 中；
  - 对 `R2`（超 600 子预算）保持 `l2Pruned === true`，并新增断言验证 `primeScopedL2RulesPage` 逐页取回 **100% 匹配 L2 规则（零缺漏、零重复、校验 `nextCursor`）**；
  - 保留 `assertCrowdedQueueAblation` 导出兼容（或新增 `assertCrowdedQueueResolvedByM2` 清晰命名，不影响既有导入）。

---

## 验收标准（DoD — 完成后必须全部实跑并贴出原始输出）

1. `git diff --name-only src/core/db/migrations.ts src/core/scope/manifest.ts package.json package-lock.json` 输出为空（零 Schema 迁移、零 manifest 新键、零新依赖）；
2. `npm run typecheck` → exit 0；
3. `npm test` → 全部既有 120 条 + 新增 `v150-m2-first-edit-l2.test.ts` 全绿（0 fail, 0 skipped）；
4. `npm run evals` → 6/6 PASS（`CACHE_PREFIX_STABILITY` 100%）；
5. `node evals/agent-bench/self-test.mjs` → ALL 11/11 CHECKS PASSED；
6. `ac doctor` → `errors=0, warnings=0, info=0`；
7. `git diff --check` 与零本机绝对路径扫描（禁止任何 Unix/Windows 用户目录绝对路径）→ PASS；
8. 严禁执行 `git commit` / `git push` / `npm publish`，完成后回报改动文件清单、关键实现要点与上述 7 项命令原始输出，交由主脑逐行验收并组织外部审查。
