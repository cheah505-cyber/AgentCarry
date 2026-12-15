# 阶段检测任务卡：P0 质量与安全效率闭环双盲代码审计（Codex / GLM 通用）

> **使用说明**：将「一、给评审模型的只读代码复核指令」连同「0. 本阶段检测范围」分别发给 **Codex** 与 **GLM** 执行**发版前双盲只读代码复核**；收回两份独立报告归档至二、三节并完成交叉裁决与收口后，再执行提交与发版。
> **纪律提示**：严格遵循零本机路径纪律与中性工程表述；审计阶段禁止修改仓库内任何文件。

---

## 0. 本阶段检测范围

- **阶段名称**：`P0 质量与安全效率闭环`（`VERIFY-SAFE-OUTPUT` + `MCP-PRIME-DEDUP` + `CLAUDE-HOOK-MATCHER` + `CLI-HELP-SYNC` + `STATS-BUDGET`）
- **依据规格**：`docs/reviews/2026-12-15-p0-quality-token-implementation-task-card.md`（承接 `docs/reviews/2026-12-15-benchmark-token-compliance-review-card.md` 交叉裁决与 `DEC-07` 质量零退化前提）
- **代码/提交范围**：`HEAD`（`dbc66e2`）之上的当前工作树全部改动（零提交、零 Schema 迁移、零 Manifest 新键、零版本号变更）：
  - `src/security/secret-scanner.ts`、`src/security/index.ts`
  - `src/core/verify/verifier.ts`、`src/core/index.ts`
  - `src/cli/commands/workflow-commands.ts`、`src/cli/index.ts`
  - `src/mcp/server.ts`
  - `src/adapters/claude-code.ts`
  - `src/core/stats/stats.ts`、`src/cli/commands/stats-command.ts`
  - `test/v141-p0-verify-mcp-stats.test.ts`
- **本阶段主脑已跑验证基线**：`npm run typecheck && npm run build`（exit 0）、`npm test`（`100/100 PASS`，15 suites，0 fail / 0 skipped）、`npm run evals`（`6/6 PASS`，`11/11` 静态前缀一致）、`npm run demo`（5/5 PASS）、`node dist/cli/index.js doctor`（0/0/0）、`git diff --check`（PASS）。
- **本阶段重点追问（5 条高风险核查点）**：
  1. **WP-1 密钥投影边界**：`projectSafeVerificationOutput()`、`buildOutputSnippet()` 与 `buildVerifyFailureDisplaySnippet()` 是否存在多字节 UTF-8 / 代理对切分错误、截断后字节超限（>1024 B / >4096 B）、行数超限（>60 行）、控制字符漏清、跨流/跨边界敏感字段漏检、或 `stdout`/`stderr` 配额边界异常（如极端短/长单行、空串、非零信号/超时）？
  2. **WP-1 CLI/JSON 兼容与输出边界**：`ac verify --json` 默认 `outputOmitted: true` 与 `--show-output` 是否破坏任何既有契约或遗漏其他验证入口（如 `ac task verify`、幂等重放 `replayed: true`）？人类可读失败输出是否存在缩进错乱或敏感信息泄露？
  3. **WP-2 MCP `carry_prime` 白名单投影**：显式投影是否遗漏了 `PrimeCompileResult` 中任何有效字段或诊断字段（`truncatedPathCount` / `skippedPathCount` / `changedPathsDegradedReason`），以及 `changed: false` 与既有测试/SDK 是否完全一致？
  4. **WP-4 `ac stats` 单快照只读预算体检**：在 `getScopedStats` 的 `BEGIN DEFERRED ... ROLLBACK` 只读事务内复用 `compilePrimeContext()`，核查 pre-v4 / pre-v6 旧库（含缺失 `memory_entries`、`path_globs_json`、`handoffs` 等表/列）、`bound.tokenBudget` 与 `project.tokenBudget` 差异、`over_budget` 下 `activeHandoffDropped` 语义、`--all-scopes`、以及只读文件权限（`0444`）下是否 100% 零写入、零异常崩溃？
  5. **测试真实性（Anti-Mock-Theater）**：`test/v141-p0-verify-mcp-stats.test.ts` 是否真正覆盖了关键失败路径与不变量，是否存在弱断言（如 `status === "ok" || status === "not_available"` 掩盖旧库真实分支）或漏测的高风险边界用例？

---

## 一、给评审模型的只读代码复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统工程师 + 防御性工程评审 + 测试架构师**。请对本阶段工作树中的全部改动执行**严格只读**代码复核，专门排查隐藏 Bug、安全投影漏检、状态/快照一致性缺口、覆盖不足的测试与违背架构红线的实现。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push` 或写入仓内文件（如需临时只读探针仅可在 `/tmp` 隔离目录执行并用后清理，禁止写入 `dist/`）。
- **只看证据说话**：每条问题必须给出精确 `file:line`、触发条件、实际后果与最小修复方案；无法实测确认的结论须显式标 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出结论与证据。

### 2. 必读上下文（按此顺序，切勿加载 `docs/sessions/*.transcript.jsonl`）
1. `AGENTS.md`（全局红线，含 `DEC-07` 质量零退化前提）
2. `PROJECT_SUMMARY.md`（`DEC-01 ~ DEC-07` / `NO-01 ~ NO-03`）
3. `docs/reviews/2026-12-15-p0-quality-token-implementation-task-card.md`（本阶段规格）
4. `git diff -- src/` 与 `test/v141-p0-verify-mcp-stats.test.ts` 全量内容。

### 3. 五大必检维度

#### 维度 1：任务卡规格与架构红线合规性
- 逐项核对 WP-1 ~ WP-4 是否完全落实且未越界；核查是否严格满足 `DEC-02`/`DEC-04`/`DEC-06`/`DEC-07`（零 Schema 迁移、零 Manifest 新键、静态前缀零漂移、只读路径零写入）。

#### 维度 2：代码正确性、边界条件与资源/失败模式
- 逐行审查 `sanitizeMultilineControlChars`、`projectSafeVerificationOutput`、`tailByUtf8Bytes`、`buildOutputSnippet`、`extractTailWithinQuota`、`buildVerifyFailureDisplaySnippet`、`buildPrimeBudgetStats` 及 CLI/MCP 参数处理：
  - 核查整数边界、空输入、超长单行、多字节 UTF-8 / 代理对、控制字符/ANSI 序列变体、`replayed: true` 验证回放、以及 Windows/POSIX 跨平台行为差异。

#### 维度 3：边界防护与脱敏一致性核验
- 核查验证输出经持久化（`tasks.verification_evidence_json` 与 `audit_events`）、CLI 人类失败摘录、CLI 默认 `--json` 输出时，各类高置信度敏感模式与控制字符是否一致拦截/脱敏，且 `stdoutSha256`/`stderrSha256` 仍精确绑定原始流。
- 核查 MCP `carry_prime` 白名单投影与既有作用域隔离、错误脱敏边界无退化。

#### 维度 4：测试真实性审视（Anti-Mock-Theater）
- 审视 `test/v141-p0-verify-mcp-stats.test.ts` 的 7 项测试：是否存在过于宽松的断言（如旧库兼容用例的 `ok || not_available`）、是否覆盖 `replayed: true` / 负向边界 / 异常路径，并列出 **至少 3 个当前漏测但值得补入的高风险边界用例**。

#### 维度 5：反过度设计与发版就绪体检
- 检查是否有死代码、重复逻辑、不必要的新导出或影响外部兼容性的隐蔽变更（如 MCP `carry_prime` 字段移除与 `ac verify --json` 默认省略原始流的兼容性与发版说明要求）。

### 4. 互补侧重视角建议（派单时可选附）

> 两位评审仍须覆盖全部 5 个维度，以下侧重点用于最大化双盲视角互补：
> - **派给 Codex 时建议侧重**：维度 2 & 维度 3（逐行静态核查 `secret-scanner.ts` / `verifier.ts` 的脱敏、UTF-8 字节边界、行数配额、fail-closed 兜底与 `stats.ts` 单快照/旧库边界）。
> - **派给 GLM 时建议侧重**：维度 1、维度 4 & 维度 5（逐条对照任务卡 DoD、隔离探针实测极端输入与旧库分支、识别测试弱断言与发版/兼容性风险）。

### 5. 期望输出格式（中文，简洁犀利）

1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + ≤ 3 句话核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条必须包含 `位置(file:line)` → `触发场景与后果` → `最小修复方案`。
3. **WP-1 ~ WP-4 与红线逐项核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 依据。
4. **漏测高风险边界用例清单**（≥ 3 条，可直接补入 `test/`）。
5. **发版与兼容性注意事项**（≤ 3 条）。

---

## 二、Codex 审计报告摘要归档（双盲 · 严格只读 + `/tmp` 隔离实测）

- **放行结论**：`BLOCK`（1 Blocker / 4 High / 6 Medium / 4 Low）。WP-2 / WP-3 代码契约通过，WP-1 与 WP-4 存在必须修复的质量与边界缺陷。
- **核心发现（全部带源码行号与隔离复现）**：
  - **B-01（Blocker · 违背 `DEC-07`）**：纯尾部裁剪在首行输出 `AssertionError` 后跟 500 行普通成功日志时，持久化证据与失败展示均丢失旧版能保留的唯一失败根因；应改为首尾平衡窗口（保留首部诊断 + 尾部摘要）。
  - **H-01（High · 缺表先炸）**：`stats.ts:293-301,383-391` 在进入 `buildPrimeBudgetStats` 前无条件查询 `tasks` / `handoffs`，缺 `handoffs` 表时当前 scope 与 `--all-scopes` 均直接抛 SQL 错误。
  - **H-02（High · 既有幂等语义）**：`verifyScopedTask` 先执行命令生成新时间戳证据再查幂等指纹，属既有行为，须与仓储精确回放区分说明。
  - **H-03（High · 弱断言）**：旧库测试 `status === "ok" || status === "not_available"` 容许正常 v3/v5 能力静默退化，应锁死精确 `ok` 与计数并补非空 v5 L1 用例。
  - **H-04（High · `over_budget` 误导文案）**：整份简报无法编译时打印 `ACTIVE HANDOFF DROPPED` 易误读为其余内容已交付，应明示 `PRIME COULD NOT BE COMPILED; ACTIVE HANDOFF NOT DELIVERED`。
  - **M-01 ~ M-06 / L-01 ~ L-04**：极小剩余字节配额（4061–4076 B）会切碎固定截断标记或留空 `[stdout]` 标签；超时/信号终止缺少 `ev.signal` 展示；默认 `--json` 静默移除了 `scope`；`stats.ts` 重复加载活跃 L2 且异常分类过宽；清理未使用测试导入与明确 `--show-output` 仅对 `--json` 生效。

---

## 三、GLM 审计报告摘要归档（双盲 · 只读 + 16 组 `/tmp` 隔离探针实测）

- **放行结论**：`BLOCK`（1 Blocker / 2 High / 5 Medium / 6 Low）。WP-2 / WP-3 / WP-4 与全部架构红线（零迁移、零 Manifest 键、11/11 静态前缀稳定、只读零写入、零本机路径）通过；WP-1 存在 1 个 Blocker 与 2 个 High。
- **核心发现（全部带源码行号与 16 组隔离实测）**：
  - **B-1（Blocker · PEM 私钥体完整落盘）**：`PRIVATE_KEY_HEADER` 仅匹配头行，导致 `projectSafeVerificationOutput` 只替换头行而将完整 base64 私钥体与 `-----END ... PRIVATE KEY-----` 落盘 `tasks.verification_evidence_json`、`audit_events` 与 CLI 展示（实测 P2）。
  - **H-1（High · 二次复扫死代码 + ANSI 拆分密钥绕过）**：`sanitizeMultilineControlChars` 将 ANSI/Bidi 替换为空格，导致 `ghp_AbcdE\x1b[0mfGh...` 两遍均漏检，且 `OUTPUT_REDACTED_FALLBACK` 数学上不可达（实测 P3/P15/P16）。
  - **H-2（High · stderr 独占 60 行配额饿死 stdout，违背 `DEC-07`）**：实测 80 行 stderr 告警 + stdout 尾部 `FAIL` 时 `[stdout]` 整体消失、字节预算仅用 27%（实测 P1）。
  - **M-1 ~ M-5 / L-1 ~ L-6**：默认 `ac verify --json` 静默丢 `scope` 与 `--show-output` 形状不一致；v3/v5 测试断言过宽；MCP `carry_prime` 带 `paths` 命中 L2 零覆盖；门禁抛错路径（如 `VERIFICATION_ATTEMPTS_EXCEEDED`）未打印已有 `evidence.outputSnippet`；DCS/APC/PM/SOS 逃逸未清理；help 未提示 `--show-output` 为原始未脱敏输出。

---

## 四、交叉裁决与修复关闭记录

### 1. 共识与独立关键缺陷（100% 立即修复关闭）
1. **关闭 GLM B-1（PEM 整块脱敏）与 H-1（ANSI/Bidi 拆分 fail-closed 复扫 + DCS 清理）**：
   - `src/security/secret-scanner.ts`：`projectSafeVerificationOutput` 先整块替换 `-----BEGIN ... PRIVATE KEY-----` 至 `-----END ... PRIVATE KEY-----`（或 EOF）；新增 `stripControlsWithoutSpaces`（移除 CSI/OSC/DCS/APC/PM/SOS/C0-C1/Bidi）与孤立 `-----END ... PRIVATE KEY-----` 复扫，任一命中即 fail-closed 返回 `OUTPUT_REDACTED_FALLBACK`。
2. **关闭 Codex B-01（首尾平衡防丢首行根因）、GLM H-2（防 stderr 饿死 stdout）与 Codex M-01（禁止残缺标记与空标签）**：
   - `src/core/verify/verifier.ts`：`buildOutputSnippet`（≤1024 B）与 `buildVerifyFailureDisplaySnippet`（≤60 行 / ≤4096 B）均升级为**首尾平衡窗口（Head + Tail）**，保留首部诊断与尾部摘要；双流非空时为 `stdout` 预留公平保底行/字节配额（`stderr` 优先但不饿死 `stdout`）；极小剩余配额绝不切碎截断标记或输出空标签。
3. **关闭 Codex M-02 / M-05 & GLM M-1 / M-4 / L-2（CLI 验证输出与 JSON 契约收口）**：
   - `src/cli/commands/workflow-commands.ts`：默认 `ac verify --json` 保留 `scope`（仅剔除 `stdout`/`stderr`，与 `--show-output` 形状一致）；help 明示 `--show-output` 为原始未脱敏输出且仅配合 `--json`；人类失败摘要在 `ev.signal !== null` 时展示 `signal=...`；`catch` 分支对 `VerificationGateError.details.evidence.outputSnippet` 安全投影后输出。
4. **关闭 Codex H-01 / H-04 / M-06 & GLM L-4 / L-5（`ac stats` 表能力守卫与 `over_budget` 精确文案）**：
   - `src/core/stats/stats.ts`：在 `BEGIN DEFERRED` 后统一查询一次 `sqlite_master`，对 `tasks` / `handoffs` / `audit_events` 安全守卫（缺 `handoffs` 在当前 scope 与 `--all-scopes` 均优雅降级不崩）；复用已算 `l2ScopedActive` 不重复加载 L2 行；区分 `LEGACY_SCHEMA_INCOMPATIBLE` 与 `PRIME_SNAPSHOT_READ_FAILED`。
   - `src/cli/commands/stats-command.ts`：`over_budget` 告警改为 `WARNING: PRIME COULD NOT BE COMPILED; ACTIVE HANDOFF NOT DELIVERED`（无交接时为 `WARNING: PRIME COULD NOT BE COMPILED`）。
5. **关闭 Codex H-03 / L-02 & GLM M-2 / M-3 / M-5（测试收紧与全量补盲）**：
   - `test/v141-p0-verify-mcp-stats.test.ts`：新增 PEM 整块脱敏、ANSI/Bidi 拆分 fail-closed、首行根因 + 500 尾行对照、65 行 stderr 告警 + stdout 失败防饿死、4061–4076B 残缺标记边界、4096B Emoji 边界、超时 signal、MCP `paths` 命中 L2、Claude `clear`/`fork` 处理器、`over_budget` 有/无交接对照、v3/含活跃 L1 的 v5 精确 `ok` 断言及缺 `handoffs` 表降级用例，并清理未用导入。

### 2. 说明与延后项（附 `origin_why`）
- **Codex H-02（`verifyScopedTask` 既有幂等指纹语义）**：两家核实 `task-repo.ts:742-749` 幂等指纹包含带时间戳的 `evidenceJson` 属既有架构设计，放宽指纹会破坏内容绑定语义，维持现状不改动。
- **Codex M-03 / GLM L-3（`bound.tokenBudget` 对齐 manifest）**：两家一致确认使用 `bound.tokenBudget` 与 `ac prime`/`carry_prime` 一致更准确，保留现有实现。

### 3. 复测证据（全量通过）
- `npm run typecheck && npm run build` → exit 0
- `node --test "test/**/*.test.ts"` → **101/101 PASS**（15 suites，0 fail / 0 skipped）
- `node evals/run-benchmarks.mjs` → **6/6 PASS**（`11/11` 静态前缀 100% 稳定）
- `node evals/demo-60s.mjs` → **PASS**（All 5 Scenes Verified Live）
- `node dist/cli/index.js doctor` → **PASS**（`errors=0, warnings=0, info=0`）
- `git diff --check` + 13 文件零本机路径检查 → **PASS**

---

## 五、Round-2 快速复审归档与终审收口记录

### 1. Round-2 双盲结论摘要
- **Codex（Round-2）**：确认 Round-1 绝大多数缺陷（PEM 整块脱敏、首尾根因、默认 JSON `scope`、旧库精确断言、超预算文案、`signal` 展示、MCP `paths`、门禁 catch 诊断）均 `CLOSED`，并独立挖出 1 个新回归 **N-B01（Blocker）**：`verifier.ts` `pushSection()` 的 `MIN_SECTION_BODY_BYTES = 16` 门槛会丢弃能够完整容纳的 1–15 B 短错误（如 `stdout="OK", stderr="FAIL"` 或 `stderr=4062..4076B, stdout="FAIL"`）；另提示补充只读逻辑状态断言（R-M02）与同 stdout 尾部/缺表回归（R-M03）。
- **GLM（Round-2）**：`PASS WITH MINOR FIXES`（Round-1 1 Blocker + 2 High + 5 Medium 全部 `CLOSED`，无新增 Blocker/High），额外实测挖出 2 个 Medium：
  - **M-1'**：`stripControlsWithoutSpaces` 漏了 6 个不可见格式字符（ZWSP `\u200b` / ZWNJ `\u200c` / ZWJ `\u200d` / WJ `\u2060` / ZWNBSP `\ufeff` / SHY `\u00ad`）及 `\t` 拆分；
  - **M-2'**：Round-1 新增的 DCS/APC/PM/SOS 正则使用 `[\s\S]*?(?:...|$)` 在未终止序列时会吞掉后续整条流尾部（含 `FAIL:` 摘要），违背 `DEC-07`。

### 2. Round-2 缺陷 100% 收口关闭
1. **关闭 Codex N-B01**：`src/core/verify/verifier.ts` `pushSection()` 改为先判 `fitsCompletely`（`countTextLines(body) <= bodyMaxLines && byteLength <= bodyMaxBytes`），能完整容纳的短流直接原样保留，仅在确需截断时应用 `MIN_SECTION_BODY_BYTES = 16` 门槛；新增 `("OK","FAIL")`、`("FAIL","OK")` 及 `errLen=4061..4076` 全区间回归锁死。
2. **关闭 GLM M-1' 与 M-2'**：`src/security/secret-scanner.ts` 将 DCS/APC/PM/SOS 限制为单行匹配（`[^\n]*?(?:\u001b\\|\u0007|$)/gm`），绝不吞掉后续行；同时将 `\u00ad\u200b-\u200d\u2060-\u2065\ufeff` 与 `\t` 纳入控制/零宽清理与 fail-closed 复扫，新增全部 11 种分隔符拆分与未终止 DCS/APC 保尾测试。
3. **关闭 Codex R-M02 / R-M03**：补充同 stdout 500 前置行+尾错、缺 `tasks`/`handoffs`/`audit_events` 三表双 scope、以及 `ac stats` 前后 `MAX(rowid)`、实体修订、`schema_migrations` 与非 SQLite 旁路文件集合断言。
4. **Codex R-M01 说明（`origin_why`）**：正常迁移库自 v1 起即建 `tasks`/`handoffs`/`audit_events`，在不破坏 `ScopedStatsSummary` 数值字段兼容契约的前提下保留防崩溃守卫并通过 `primeBudget.status === "not_available"` 明确标识缺失核心表的异常库。

### 3. 终审复测证据（全量通过）
- `npm run typecheck && npm run build` → exit 0
- `node --test "test/**/*.test.ts"` → **101/101 PASS**（15 suites，0 fail / 0 skipped）
- `node evals/run-benchmarks.mjs` → **6/6 PASS**（11/11 静态前缀 100% 稳定）
- `node evals/demo-60s.mjs` → **PASS**（All 5 Scenes Verified Live）
- `node dist/cli/index.js doctor` → **PASS**（`errors=0, warnings=0, info=0`）
- `git diff --check` + 13 文件零本机路径检查 → **PASS**
