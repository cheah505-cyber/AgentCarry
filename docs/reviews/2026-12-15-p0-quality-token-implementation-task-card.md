# Implementation Task Card：P0 质量与安全效率闭环（`VERIFY-SAFE-OUTPUT` + `MCP-PRIME-DEDUP` + `CLAUDE-HOOK-MATCHER` + `STATS-BUDGET`）

> **来源依据**：经 Codex + GLM 开工前双盲评审与交叉裁决定稿（详见 `docs/reviews/2026-12-15-benchmark-token-compliance-review-card.md` §五），严格遵守 **`DEC-07`（Quality-First 质量零退化前提）**，并获项目维护者批准执行。
> **代码基线**：`v1.3.1`（`main` @ `dbc66e2`，Schema v7，93/93 单测，6/6 evals，3-OS CI 全绿）。
> **执行边界**：本次仅在工作区完成代码与测试落地并跑通全量验证；**禁止** `git commit`、`git push`、`npm publish` 或修改 `package.json` 版本号（完成后交由主脑验收并视需要进入收尾双盲代码审计）。

---

## 0. 绝对红线与本次明确不做清单（Out of Scope）

以下约束经双盲评审与维护者锁定，实现过程中**不可静默违反**：

1. **质量零退化前提（`DEC-07`）**：所有改动必须提升或保持正确性、安全边界、规则语义完整性与排错可读性；禁止以省 Token 为由削弱任何质量或安全保证。
2. **零 Schema 迁移（保持 Schema v7）**：禁止修改 `src/core/db/migrations.ts`、禁止新增表/列/触发器。
3. **零 `project.toml` 新键**：禁止修改 `ALLOWED_MANIFEST_KEYS`（`src/core/scope/manifest.ts`）。
4. **保护 Prompt Cache 静态前缀与只读不变量（`DEC-06`）**：
   - 禁止修改 `CANDIDATE_STATIC_ROUTES` 与 `buildStaticPrefix()` 输出内容，既有仓 `staticPrefixSha256` 必须 100% 字节不变；
   - `ac prime` / `carry_prime` / `ac stats` 必须保持严格只读（`readOnly: true`），零 SQLite 写入、零旁路状态文件。
5. **零本机路径泄漏**：代码、测试与报错文案中禁止写入任何本机绝对路径或外部私仓路径。
6. **明确不做（严禁顺手塞入）**：
   - 不做 `ac prime --compact` / `--render slim`；
   - 不做 `SessionStart(resume)` 指纹复用、不做 `PreToolUse` / `Stop` / `PreCompact` Hook；
   - 不做 `evals/agent-bench/` 真实模型 Runner（留待 P1 独立立项）；
   - 不改 `ac doctor` 的通过条件或新增易误报告警；
   - 不改动既有公开文档（`README*.md`、`docs/CAPABILITIES*.md`、`docs/reviews/2026-12-*` 历史归档）。

---

## WP-1（`VERIFY-SAFE-OUTPUT`）：验证输出安全投影 + CLI 失败尾部摘录与 `--json` 瘦身

### 背景与根因
1. **安全缺口（Codex B-02）**：现网 `src/core/verify/verifier.ts:597-603` 的 `buildOutputSnippet()` 直接截取验收命令原始输出前 1024 个 UTF-16 代码单元写入 `VerificationEvidence.outputSnippet`，再进入 `tasks.verification_evidence_json` 与 `audit_events` 快照，且未被密钥扫描覆盖；同时 `stdout` 在前可能挤掉 `stderr` 报错。
2. **体验缺口（Codex H-05 + GLM H-1）**：现网 `src/cli/commands/workflow-commands.ts:419-442` 人类可读输出在验证失败时不打印任何诊断片段，迫使 Agent 手动重跑测试；而 `--json` 直接序列化全量 `stdout` / `stderr`（最高各 4MB）。

### 1.1 安全多行投影辅助函数（`src/security/secret-scanner.ts` 与 `src/security/index.ts`）
- 新增并导出纯函数，例如：
  - `sanitizeMultilineControlChars(text: string): string`：规范化 `\r\n`/`\r` → `\n`，剥离 ANSI CSI/OSC 转义序列、C0/C1 控制字符（**保留 `\n`**，将 `\t` 转为单空格或保留）、Unicode 行分隔符（`\u2028`, `\u2029`）与 Bidi 覆盖/隔离控制符（与 `sanitizeTerminalInline` 保持同源控制字符集合，仅保留 `\n` 以维持测试堆栈可读性）。
  - `projectSafeVerificationOutput(text: string, redactedPlaceholder?: string): { readonly text: string; readonly secretRedacted: boolean }`：
    1. **先在完整原文上扫描并替换高置信度密钥（严禁先截断再扫描！）**：遍历 `SECRET_PATTERNS`，对非 `isObviouslyPlaceholderToken` 的匹配项统一替换为 `[REDACTED_SECRET]`（保留周围上下文便于排错），同时标记 `secretRedacted = true`；
    2. 清理 ANSI 与控制字符（`sanitizeMultilineControlChars`）；
    3. **Fail-closed 二次复扫**：对处理后的文本再跑一次 `scanTextForSecrets`；若仍存在任何高置信度密钥命中（防御嵌套/拼接变体），直接返回固定安全占位文本 `"[Output redacted: high-confidence secret detected]"` 与 `secretRedacted: true`。
- **UTF-8 字节安全截断工具**（可放在 `verifier.ts` 或 `security/`）：
  - 保证按 UTF-8 字节上限（`Buffer.byteLength(str, "utf8")`）切分且**不截断多字节 UTF-8 字符或 UTF-16 代理对**（逐码点 / `Array.from` 或安全步进检查 `Buffer.byteLength`）。

### 1.2 `src/core/verify/verifier.ts` 改造
- **保持原始流哈希与核心判定语义完全不变**：
  - `stdoutSha256 = sha256Text(stdout)`、`stderrSha256 = sha256Text(stderr)`、`passed`、`contentTreeDigest`、`commandVersionDigest`、`mutatedDuringVerify`、`parseVerificationEvidenceStrict` 契约**全部不变**。
- **改造 `buildOutputSnippet(stdout, stderr)`（持久化至 `VerificationEvidence.outputSnippet`）**：
  - 定义常量 `MAX_OUTPUT_SNIPPET_BYTES = 1024`（UTF-8 字节上限，含截断标记）。
  - 执行顺序严格为：
    1. 对完整 `stdout` 与完整 `stderr` 分别调用 `projectSafeVerificationOutput`；
    2. **优先保 `stderr`、尾部偏置选取**：
       - 若只有一方非空，取该方尾部窗口（保留末尾真实失败行），超限时加前缀 `...(truncated)\n` 且总 UTF-8 字节 `<= 1024`；
       - 若双方均非空，优先给 `stderr` 分配尾部配额（例如至少 60% 或实际所需字节），剩余配额给 `stdout` 尾部，以 `\n---\n` 连接，严格满足总 UTF-8 字节 `<= 1024`；
    3. 最终结果再次保证 `Buffer.byteLength(snippet, "utf8") <= 1024` 且 `scanTextForSecrets(snippet).length === 0`。
- **新增并导出 `buildVerifyFailureDisplaySnippet(stdout: string, stderr: string): string`**（供 CLI 失败展示使用，导出至 `src/core/index.ts`）：
  - 同样对完整 `stdout` / `stderr` 先执行 `projectSafeVerificationOutput`（零明文密钥、零控制字符）；
  - 尾部偏置摘录：总上限 **最多 60 行且 ≤ 4096 UTF-8 字节**（超长单行安全按字节截断，保留行尾或首尾）；
  - 优先展示 `[stderr]` 尾部，再按剩余配额展示 `[stdout]` 尾部；若均为空返回 `""`。

### 1.3 `src/cli/commands/workflow-commands.ts` 改造
- `handleTaskVerifySubcommand` 新增可选 boolean 参数：`--show-output`（默认 `false`），同步更新 `TASK_HELP_TEXT` 说明。
- **人类可读输出**：
  - `ev.passed === true` 时：保持现有输出不变（零多余噪音）。
  - `ev.passed === false` 时：在原有摘要行之后，调用 `buildVerifyFailureDisplaySnippet(result.stdout, result.stderr)`：
    - 若非空，输出 `  Output (tail, sanitized):` 及每行缩进 4 空格的摘录内容；
    - 若为空，输出 `  Output:  (no stdout/stderr captured)`。
- **`--json` 输出**：
  - **默认（`!parsed.values["show-output"]`）**：序列化 `{ record: result.record, evidence: result.evidence, eventId: result.eventId, replayed: result.replayed, outputOmitted: true }`（**不包含**原始 `stdout` / `stderr`，保留已脱敏的 `evidence.outputSnippet` 与 `stdoutSha256` / `stderrSha256`）；
  - **显式传 `--show-output`**：保留 `{ ...result, outputOmitted: false }`（含完整原始 `stdout` / `stderr`）。
- **保持核心 SDK 不变**：`verifyScopedTask()`（`src/core/verify/workflow.ts`）返回值继续包含 `stdout` / `stderr`，不破坏现有编程调用方。

---

## WP-2（`MCP-PRIME-DEDUP`）：消除 MCP `carry_prime` 响应双份正文冗余

### 背景与根因
现网 `src/mcp/server.ts:561-566` 在 `changed: true` 时执行 `...result.compiled`，同时将 `staticPrefix`、`dynamicSuffix` 与 `fullText`（前两者拼接）一起序列化返回，造成正文双份传输（实测占响应字节 41%–94%）。

### 实现要求（`src/mcp/server.ts`）
- 保持 `compilePrimeContext()`、`primeScope()`、`compilePrimeWithDeltaFingerprint()` 及 `ac prime --json` 的返回结构**完全不变**（不破坏既有单测与 SDK 契约）。
- 仅在 `src/mcp/server.ts` `carry_prime` `changed: true` 分支中，改用**显式字段白名单**构建 MCP 响应，**剔除 `staticPrefix` 与 `dynamicSuffix`**，保留：
  - `changed: true`
  - `currentFingerprint: result.currentFingerprint`
  - `projectId`, `slug`, `scopeId`, `gitRef`, `tokenBudget`
  - `staticPrefixSha256`, `staticPrefixTokens`, `dynamicSuffixTokens`, `totalTokens`
  - `fullText`
  - `activeHandoffDropped`, `includedItems`, `prunedItems`, `pruningNoticeStyle`, `deliveredScopedL2`
  - 条件可选诊断字段：`truncatedPathCount`, `skippedPathCount`, `changedPathsDegradedReason`（仅在 `!== undefined` 时保留）
  - `securityBoundary: SECURITY_BOUNDARY_NOTICE`
- `changed: false` 分支保持不变。

---

## WP-3（`CLAUDE-HOOK-MATCHER` + `CLI-HELP-SYNC`）：两处确定性质量补齐

1. **`src/adapters/claude-code.ts:126`**：
   - 将 `renderClaudeCodeHookConfig()` 中的 `matcher` 从 `"startup|resume|compact"` 更新为 `"startup|resume|compact|clear|fork"`，覆盖 Claude Code `/clear` 与 `fork` 场景。
   - 保持 `handleClaudeSessionStartHook` 对所有 `source` 无状态全量交付不变（不引入任何指纹缓存或本地状态文件）。
2. **`src/cli/index.ts:67`**：
   - 将顶层 `HELP_TEXT` 中 `memory` 命令摘要更新为 `(add | list | show | search | promote | quarantine)`，与 `memory-command.ts` 保持一致。

---

## WP-4（`STATS-BUDGET`）：`ac stats` 单快照只读预算体检

### 背景与约束
承接双盲交叉裁决（Codex H-06 / M-03 / M-07 + GLM M-4）：在 `ac stats` 内部复用意图明确的**同只读事务单快照**预算编译，不另开连接、不做 `--all-scopes` N 次虚拟编译、不破坏 pre-v4/pre-v6 旧库只读兼容、不写 SQLite 或旁路文件。

### 4.1 核心聚合层（`src/core/stats/stats.ts`）
- 新增明确判别联合类型 `ScopedPrimeBudgetStats`（导出于 `src/core/index.ts`），挂到 `ScopedStatsSummary.primeBudget`：
  1. **当 `allScopes === true`**：
     ```ts
     {
       readonly status: "not_applicable";
       readonly reason: "ALL_SCOPES_AGGREGATION";
     }
     ```
     （严禁对多分支做虚拟全项目合并编译。）
  2. **当 `allScopes === false`（默认当前 scope）**：
     - **在同一个 `BEGIN DEFERRED ... ROLLBACK` 只读事务内**直接读取组装 `compilePrimeContext` 所需的快照数据（严禁在 `getScopedStats` 内调用 `primeScope()` 另开 DB 连接！）：
       - `project`（`projects` 表）、`scope`（`scopes` 表）、当前 scope 的 `tasks`（`tasks` 表）、当前 scope 活跃 `handoff`（`handoffs` 表，若存在）、项目共享 `active` + `L4_HUMAN_VERIFIED` 无路径 L1 规则（兼容 pre-v4 无 `memory_entries` 表及 pre-v6 无 `path_globs_json` 列）。
       - 若任一必需表/行缺失导致无法在只读模式下安全构造 `CompilePrimeInput`，返回：
         ```ts
         {
           readonly status: "not_available";
           readonly reason: string; // 受控固定原因码，如 "LEGACY_SCHEMA_INCOMPATIBLE" / "SCOPE_RECORD_MISSING"
         }
         ```
     - 调用 `discoverStaticRoutePointers(bound.worktreePath)`（只读路径存在性探测，不采集 `--changed` 动态 git 路径，保持 L2 评估边界清晰明确）。
     - 调用纯函数 `compilePrimeContext({ project, scope, tasks, activeHandoff, l1Memories, staticRoutes, tokenBudget: project.tokenBudget })`：
       - **若正常返回 `compiled`**：
         ```ts
         {
           readonly status: "ok";
           readonly tokenBudget: number;
           readonly estimatedTotalTokens: number;
           readonly budgetUsagePct: number; // 保留 1 位小数
           readonly estimatedStaticPrefixTokens: number;
           readonly staticPrefixSha256: string;
           readonly estimatedDynamicSuffixTokens: number;
           readonly l1ActiveSlots: number;
           readonly l1MaxSlots: number; // DEFAULT_MAX_L1_MEMORY_SLOTS (12)
           readonly l1EstimatedTokens: number; // 活跃 L1 规则的 tokenCount 之和（与准入容量口径一致）
           readonly l1MaxTokens: number; // DEFAULT_MAX_L1_MEMORY_TOKENS (800)
           readonly l2ScopedActiveSlots: number;
           readonly l2MaxSlots: number; // DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS (64)
           readonly l2PerPrimeBudget: number; // DEFAULT_SCOPED_L2_PRIME_BUDGET (600)
           readonly scopedL2Evaluated: false;
           readonly activeHandoffDropped: boolean;
           readonly prunedItemCount: number;
           readonly pruningNoticeStyle: "full" | "compact" | "none";
         }
         ```
       - **若抛出 `PrimeBudgetExceededError`**：捕获并返回（绝不让 `ac stats` 崩溃）：
         ```ts
         {
           readonly status: "over_budget";
           readonly tokenBudget: number;
           readonly requiredTokens: number;
           readonly estimatedStaticPrefixTokens: number;
           readonly l1ActiveSlots: number;
           readonly l1MaxSlots: number;
           readonly l1EstimatedTokens: number;
           readonly l1MaxTokens: number;
           readonly l2ScopedActiveSlots: number;
           readonly l2MaxSlots: number;
           readonly l2PerPrimeBudget: number;
           readonly scopedL2Evaluated: false;
           readonly activeHandoffDropped: boolean;
         }
         ```
- **严格区分口径**：所有 Token 数字字段均以 `estimated*` 命名或在输出注明估算；不推算 prime 调用次数、实际节省或 provider 缓存命中率。

### 4.2 CLI 渲染层（`src/cli/commands/stats-command.ts`）
- 人类可读输出中，在 `Audit Events:` 之前新增简洁的 `Prime Budget:` 行：
  - `status === "ok"`：
    `  Prime Budget: estimated=${pb.estimatedTotalTokens}/${pb.tokenBudget} (${pb.budgetUsagePct}%), static_prefix=${pb.estimatedStaticPrefixTokens}, L1=${pb.l1ActiveSlots}/${pb.l1MaxSlots} (${pb.l1EstimatedTokens}/${pb.l1MaxTokens} est. tok), L2_stored=${pb.l2ScopedActiveSlots}/${pb.l2MaxSlots} (prime_cap=${pb.l2PerPrimeBudget}, paths_not_evaluated), pruned=${pb.prunedItemCount}`
    若 `pb.activeHandoffDropped === true`，追加 ` [WARNING: ACTIVE HANDOFF DROPPED]`。
  - `status === "over_budget"`：
    `  Prime Budget: OVER BUDGET (required=${pb.requiredTokens} > budget=${pb.tokenBudget}, static_prefix=${pb.estimatedStaticPrefixTokens}, L1=${pb.l1ActiveSlots}/${pb.l1MaxSlots})`
  - `status === "not_applicable"`：
    `  Prime Budget: n/a (--all-scopes)`
  - `status === "not_available"`：
    `  Prime Budget: not_available (${pb.reason})`
- `--json` 自动包含 `primeBudget`。

---

## WP-5：必补回归测试与全量验证清单

建议新增独立测试文件 `test/v141-p0-verify-mcp-stats.test.ts`（或按模块清晰归入对应测试文件），**必须全部真实落盘/真实进程执行，禁止 Mock 糊弄**：

### 必补测试用例（最低要求）
1. **WP-1 验证输出安全投影与持久化**：
   - 合成高置信度密钥（如动态拼接的 `ghp_...`、`sk-...`、`AKIA...`）分别出现在长 `stdout` 头部、尾部、跨 1024 字节截断边界以及 `stderr` 中：验证落盘 `tasks.verification_evidence_json`、`audit_events` 全列扫描、CLI 失败人类可读输出与默认 `--json` 输出中**零明文密钥出现**，且 `stdoutSha256` / `stderrSha256` 仍精确等于原始流 SHA-256。
   - 长 `stdout`（如 500 行绿灯）+ 短 `stderr`（关键失败信息）：验证 `evidence.outputSnippet` 与 CLI 失败输出均保留 `stderr` 失败信息，不被长 `stdout` 挤掉。
   - 多字节 UTF-8（中文/Emoji）、超长单行（>2000 字节无换行）、ANSI 颜色码与 Bidi 控制符：验证 `Buffer.byteLength(evidence.outputSnippet, "utf8") <= 1024`、无乱码半字符（无非法 surrogate）、无 ANSI/Bidi 残留。
   - `ac verify` 失败人类可读路径输出脱敏尾部摘录；成功路径保持简洁不打印输出块。
   - `ac verify --json` 默认 `outputOmitted: true` 且不含 `stdout` / `stderr` 字段；加 `--show-output` 时 `outputOmitted: false` 且包含原始 `stdout` / `stderr`。
2. **WP-2 MCP `carry_prime` 去重**：
   - 真实 stdio MCP 客户端（或 `createAgentCarryMcpServer`）调用 `carry_prime`（`changed: true`）：验证响应不含 `staticPrefix` 与 `dynamicSuffix` 键，包含 `fullText`、`staticPrefixSha256`、`totalTokens`、`includedItems`、`prunedItems`、`deliveredScopedL2`、`securityBoundary`，且实测 JSON 字节数显著小于含双份正文的大小；`changed: false` 路径保持不变。
3. **WP-3 Hook Matcher 与 CLI Help**：
   - `renderClaudeCodeHookConfig()` 包含 `"startup|resume|compact|clear|fork"`；`ac --help` 的 `memory` 行包含 `search`。
4. **WP-4 `ac stats` 同快照只读预算体检**：
   - 正常 `current_scope`：验证 `primeBudget.status === "ok"`、所有估算字段与 `primeScope()` 一致、`l1ActiveSlots`/`l1EstimatedTokens`/`l2ScopedActiveSlots`/`scopedL2Evaluated === false` 精确无误，且 `ac stats` 对只读数据库零写入。
   - 低预算触发裁剪与 `activeHandoffDropped === true`：验证 `primeBudget.activeHandoffDropped === true`、`prunedItemCount > 0`，且 CLI 文本输出包含 `WARNING: ACTIVE HANDOFF DROPPED`。
   - 极低预算触发 `PrimeBudgetExceededError`：验证 `ac stats` 不崩溃并返回 `primeBudget.status === "over_budget"`。
   - `--all-scopes`：验证 `primeBudget.status === "not_applicable"` 且 `reason === "ALL_SCOPES_AGGREGATION"`。
   - pre-v4 / pre-v6 历史旧库只读打开：验证不抛错、不迁移、`ac stats` 优雅返回 `ok` 或 `not_available`。

### 交付前必跑全量验证（须逐条运行并贴出真实原始结果）
1. `npm run typecheck` → exit 0
2. `npm run build` → exit 0
3. `npm test` → 全部既有 93 项 + 新增用例 100% PASS（0 fail / 0 skipped）
4. `npm run evals` → 6/6 PASS，11/11 静态前缀哈希 100% 稳定
5. `npm run demo` → All 5 Scenes Verified Live（exit 0）
6. `node dist/cli/index.js doctor` → `errors=0, warnings=0, info=0`
7. `git diff --check` → exit 0
8. 零本机路径检查：确认所有改动/新增文件中零个人主目录绝对路径。

### 交付汇报要求
完成后请提供：
- 修改/新增文件清单（仓库相对路径）与每项 WP 实现摘要；
- 上述 8 项验证命令的真实输出摘要；
- 任何发现的边界细节或值得主脑重点复核的风险点。
- **重申：严禁执行 `git commit`、`git push`、`npm publish` 或修改版本号。**
