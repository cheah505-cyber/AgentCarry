# PROC-01 定向增量签收复核派单卡：V161-HYGIENE-01（R1–R9 整改）

audited_range=11f7c78c15b75f7c239f2213048ba20cae819011..76bc4070009914080f477cbf935da63e7550a3d3

状态：**待负责人派单（推荐交给首轮提出阻断项的评审 B），未签收**。本次为定向增量签收复核（非全量重审），针对首轮交叉复核卡 `docs/reviews/2026-12-28-v161-hygiene-01-cross-review.md` 裁定的全部阻断项与 P2 项（R1–R9）及同步清理的 Low/覆盖缺口。本派单卡自身及后续提交不计入被审范围。

```sh
base=11f7c78c15b75f7c239f2213048ba20cae819011
head=76bc4070009914080f477cbf935da63e7550a3d3
git merge-base --is-ancestor "$base" "$head" && git log --oneline "$base..$head"
git diff --stat "$base..$head" -- ':!docs/reviews/'
git diff --check "$base..$head"
```

关键文件 Blob 指纹（`head=76bc407`）：
- `src/mcp/server.ts`: `2e001f9b1144431d4efb92edb96c40c8526c7b79`
- `src/core/db/handoff-repo.ts`: `3e0839c0d23332aed36bf574cf46af915603a3d0`
- `src/core/db/audit-repo.ts`: `ae973e60ab770b5fa364d7910e60ad15ceacf50b`
- `src/core/db/store-helpers.ts`: `23b5a8cbd368a068090bc5db489f74b05d4b6270`
- `src/core/db/approval-repo.ts`: `7af48b4a7daa1091fd4866e448adb8d98bebd461`
- `src/cli/pending-approval.ts`: `5bcbecb3b60fcda89f365abd26a7b5c127a07794`
- `src/cli/commands/workflow-commands.ts`: `0d413fe3f091be9c8524139171824ce88e573b52`
- `src/cli/commands/memory-command.ts`: `3c58648c75850e72951e226c6487392d8ee26118`
- `src/cli/commands/history-command.ts`: `a1d9d971669a6b887add30052817dabd0140ce54`
- `src/core/history/read-only.ts`: `6881f14cf5f7c735680caa2eabbf97a1765880ba`
- `SECURITY.md`: `ab38293bd3c96331b49c0fa2652f658720b59356`
- `test/v161-hygiene-wave-a.test.ts`: `fcb454df76ebff6f12b53f2e14b0c0f1009954a6`
- `test/v161-hygiene-wave-b.test.ts`: `67bdf35f1584788f2140a69a2421aeafc46fe780`

## 只读约束

严格只读审阅 `11f7c78..76bc407`，禁止修改原仓、工作树、日用构建、真实任务状态或用户配置，不执行 `ac verify`。如需隔离编译/探针复跑，使用 `/tmp` 独立 `git clone --no-hardlinks` 副本 + 独立 `HOME`/`TMPDIR`/`AGENTCARRY_HOME` + `AC_DOGFOOD=0`，完成后清理临时目录。

## 定向复核清单（逐项判定 已关闭 / 未关闭）

1. **R1 · 跨版本中文交接幂等重放**（`handoff-repo.ts`、`audit-repo.ts`、`store-helpers.ts`）：
   - 核对新指纹仅绑定显式入参（`declaredTokenCount`，不含派生估算值）；
   - 核对 `findIdempotentEvent*` 仅精确匹配主指纹或兼容集合（含 v1.5.0 `1.8 tok/char` 历史指纹），修改正文/显式 `tokenCount`/actor/CAS 参数时仍严格抛 `IdempotencyConflictError`，且不改写历史审计事件。
2. **R2 · 审批创建写锁内时钟**（`approval-repo.ts`、`types.ts`）：
   - 核对 `now`/`nowIso`/`expiresAtIso` 已移入 `db.transaction()` 获取 `BEGIN IMMEDIATE` 写锁之后；
   - 核对双连接写锁竞争跨 TTL 不会误复用过期票据，也不会在 32 票到期后误报 `APPROVAL_QUEUE_FULL`。
3. **R3 · MCP 工具 `destructiveHint` 与体积门禁**（`src/mcp/server.ts`）：
   - 核对 `carry_handoff_save`、`carry_task_claim`、`carry_task_done` 为 `destructiveHint: true`，纯追加的 `carry_memory_propose` 与 3 个只读工具为 `destructiveHint: false`；
   - 核对工具数严格 `=== 7`，`tools/list` 序列化字节数 `<= 5500B`（实测 `5158B`）。
4. **R4 · `SECURITY.md` C28 白名单契约**（`SECURITY.md`）：
   - 核对 C28 列表已将 `pytest` 更正为 `deno`，与 `ALLOWED_VERIFY_RUNTIME_PROBES` 14 工具集合完全相等，并有自动化契约测试防护漂移。
5. **R5 · C08 验证失败诊断可达性**（`workflow-commands.ts`）：
   - 核对 `src/core/verify/` 零改动；CLI `catch` 分支提取 `VerificationGateError.details.evidence` 输出 `Reason` / `Dirty Protected Paths` / `Committed Protected Paths` / `Output (sanitized)` 与 `--json --show-output` 提示。
6. **R6 · `ac memory list` 错误路径防回显**（`memory-command.ts`）：
   - 核对 `parseArgs` catch 统一走 `emitInvalidArgsError`，非法 `--tier`/`--state`/`--category` 零原文回显（无 ANSI/Bidi/密钥透出）。
7. **R7 & R8 · 事件分页 SDK 校验与文本 `--task` 续页**（`read-only.ts`、`history-command.ts`）：
   - 核对 `listScopedAuditEvents()` 入口强校验 `limit (1..9999)` 与 `sinceSeq >= 0`，10,001 条事件下 `limit=9999` 返回 `hasMore=true` 且续页完整；
   - 核对 `ac events --task <id> --limit <n>` 文本续页提示保留安全 `--task <id>`（非常规字符提示保留原过滤参数）。
8. **R9 · `ac handoff save` 未知选项防密钥回显**（`workflow-commands.ts`）：
   - 核对仅回显常见混淆别名或编辑距离 `<= 2` 的纯小写字母/连字符长选项（并过密钥扫描），拒绝 `--deadbeef...`、`--token-...`、`--sk-...` 与 `-Z`。
9. **Low 与回归质量**（`pending-approval.ts`、`approval-repo.ts`、`store-helpers.ts`、Wave A/B 测试）：
   - 核对剩余时间提示（`expires=10s`）、SQL `COUNT(*)` 历史拒绝查询、`U+3030`/`U+303D` 维持 `1.8`、四实体 UI 脱敏与晋升/审批字段完好、`details_json` canonical 直接等价断言及无直接回归。

## 交付要求

- 首行原样回填 `audited_range=11f7c78c15b75f7c239f2213048ba20cae819011..76bc4070009914080f477cbf935da63e7550a3d3`。
- 给出逐项状态（R1–R9 已关闭/未关闭）与最终签收建议（**PASS / BLOCKED**），列出已执行检查与未覆盖边界，严禁含本机路径或密钥。
