# V161-HYGIENE-01 双盲交叉复核：暂缓签收

audited_range=5d5cc216e7a74e68e84b8867d370f348edc4823e..11f7c78c15b75f7c239f2213048ba20cae819011

**裁决：BLOCKED（待整改与增量复核）。** 两份独立冷启动报告均准确核验锁定范围与 7 个关键文件 Blob 指纹，且在隔离环境只读执行，未发现 P0 越权或安全门禁绕过。报告 A 判 PASS（附 1 项 P1 文档缺陷），报告 B 判 BLOCKED（3 项 P1、5 项 P2）。经逐条对照 `11f7c78` 源码及已安装 MCP SDK 规范原文复核，B 的 3 项 P1 与双方发现的全部 P2 均为代码事实确认，不能由单方 PASS 或测试总数抵消。本文不是签收记录。

- [派单卡](2026-12-28-v161-hygiene-01-audit-card.md)
- [A 归档原文](2026-12-28-v161-hygiene-01-review-a.md)：结论见第 13 行（PASS，附 P1-1）。
- [B 归档原文](2026-12-28-v161-hygiene-01-review-b.md)：结论见第 5 行（BLOCKED）。

下文锚点均以 `11f7c78` 为准。

## 阻断项（P1，发版前必修）

| 编号 | 报告来源 | 核对结果与最低验收条件 |
| :--- | :--- | :--- |
| R1 | B P1-01 | **确认属实。** `src/core/db/handoff-repo.ts:76-77,95-110` 将派生值 `enforcedTokenCount` 纳入幂等请求指纹，导致旧版（1.8 tok/char）与新版（1.2 tok/char）对同一中文交接与 `idempotencyKey` 跨版本重试抛出 `IdempotencyConflictError`。**验收**：新指纹绑定稳定显式输入（不含派生估算值），并在查重时严格兼容匹配旧版 1.8 算法指纹；不得放松冲突校验或重写历史审计事件；补跨版本中文/混合/显式 `tokenCount`/CAS/冲突回归。 |
| R2 | B P1-02 | **确认属实。** `src/core/db/approval-repo.ts:928-937` 在 `db.transaction()` 获取 `BEGIN IMMEDIATE` 写锁前采集 `now`/`nowIso`/`expiresAtIso`（对照同文件 `:1338-1342` 审批解决路径）。等锁跨 TTL 时会误复用已过期票据或误判 `APPROVAL_QUEUE_FULL`。**验收**：将时间采集移入写锁内事务回调，保留测试时钟/clock 注入能力；补双连接锁竞争跨 TTL 回归。 |
| R3 | B P1-03 | **确认属实。** 核对仓库 MCP SDK `spec.types.d.ts:1122-1128`，`destructiveHint: false` 严格语义为 *"performs only additive updates"*（默认 `true`）。`carry_handoff_save`（归档既有 active 交接）、`carry_task_claim`、`carry_task_done`（修改既有任务状态与 `revision`）均非纯追加；仅 `carry_memory_propose` 属纯追加。**验收**：前三者改为 `destructiveHint: true`，`carry_memory_propose` 保持 `false`；`tools/list` 仍满足 `<= 5500B` 与 7 工具上限；测试按逐工具真实副作用断言。 |
| R4 | A P1-1 · B P2-05 | **双方共识，确认属实。** `SECURITY.md:74` 列出 `pytest` 而漏列 `deno`；代码 `src/core/scope/manifest.ts:23-38` `ALLOWED_VERIFY_RUNTIME_PROBES` 实际含 `deno` 不含 `pytest`（同为 14 项）。**验收**：将 `SECURITY.md` 更正为与代码完全一致，并新增集合相等契约测试防止再次漂移。 |

## 本轮一并清零的 P2 项

| 编号 | 报告来源 | 核对结果与最低验收条件 |
| :--- | :--- | :--- |
| R5 | B P2-02 | **确认属实。** `src/core/verify/workflow.ts:720-749` 对 `unexpectedDirtyProtectedPaths`、`unexpectedCommittedProtectedPaths`、`mutatedDuringVerify` 直接抛出 `VerificationGateError`，导致 `src/cli/commands/workflow-commands.ts:610-623` 正常返回分支的新增 C08 诊断不可达。**验收**：不动 `src/core/verify/`，在 CLI `catch` 分支提取 `error.details.evidence` 复用统一安全诊断输出与 `--json --show-output` 提示；补真实可达回归。 |
| R6 | B P2-01 | **确认属实。** `src/cli/commands/memory-command.ts:214-242` `ac memory list` 的 `parseArgs` catch 与 `--tier`/`--state`/`--category` 非法枚举仍明文回显不可信参数。**验收**：解析异常走 `emitInvalidArgsError`，枚举报错仅输出参数名与允许值，零原文回显；补 ANSI/Bidi/合成秘密回归。 |
| R7 | B P2-03 | **确认属实。** `src/core/history/read-only.ts:233-249` `listScopedAuditEvents()` 未校验 `limit` 直接 `Math.min(limit + 1, 10_000)`，导致 SDK 传 `0`/`10000`/`10001`/`Infinity` 时出现 `hasMore=false` 静默漏页或无效游标。**验收**：入口严格校验 `limit` 为 `1..9999` 安全整数、`sinceSeq` 为非负安全整数，非法抛 `StoreError`；补 10001 条与边界回归。 |
| R8 | A P2-1 · B P2-04 | **双方共识，确认属实。** `src/cli/commands/history-command.ts:131-135` 文本续页提示遗漏 `--task`。**验收**：保留任务过滤条件（安全标识直接输出 `--task <id>`，非常规字符给出保持原过滤参数说明）；补两任务交错文本续页回归。 |
| R9 | A P2-2 · B Low-02 | **双方触及，确认属实。** `src/cli/commands/workflow-commands.ts:336-340` 正则放行 32 字符小写 hex/token 样式旗标及大写短选项。**验收**：仅当未知长选项与允许列表编辑距离 `<= 2`（且通过密钥扫描）时回显纠错提示，其余未知旗标一律泛化为 `unknown option`；补 `--deadbeef...`/`--token-...`/`-Z` 回归。 |

## 同步清理的 Low 项与测试补强

- **Low-A（A L-1 · B Low-01）**：`src/cli/pending-approval.ts:31-33` 复用票据提示改按剩余时间 `expiresAt - now` 计算（临近过期按秒/分显示），替代固定 `expiresAt - createdAt`。
- **Low-B（A L-6 · B Low-04）**：`src/cli/pending-approval.ts:116-123` `priorRejectedCount` 改为 DB `COUNT(*)` 轻量只读查询，消除 `{ all: true }` 全表加载。
- **Low-C（B Low-03）**：`src/core/db/store-helpers.ts:49-59` 为 CJK 标点区具 Unicode Emoji 属性的 `U+3030`、`U+303D` 增加例外，维持 `1.8`。
- **Low-D（A L-2 · B §7-1）**：`src/core/db/approval-repo.ts:1032-1038` 为 `scope_id IS NULL` 补注释标明项目级预留，不放宽作用域门禁；`TASKS.md:123` 旧 `1.8 tokens/字` 措辞于合流时同步。
- **测试覆盖补强**：UI `/api/projects/:id` 补齐 `capsules`/`auditEvents` 脱敏与晋升字段完整断言；`carry_task_list` 补损坏 JSON `verificationSummary` 与 `status + limit` 组合断言；C01 补 `details_json` 与 `buildCanonicalApprovalDetails()` 持久化直接等价断言。

## 下一步

1. 在隔离 worktree `feat/v161-hygiene-01` 完成 R1–R9 与上述 Low/测试补强，并通过全量隔离验证（`typecheck`、`test`、`evals`、`test:eval-gates`、`demo`）。
2. 获授权提交后，以 `11f7c78..<修复提交>` 发起 `PROC-01` 增量独立复核（含 `src/mcp/server.ts` 变更，不得继承旧 PASS）。
