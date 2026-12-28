# PROC-01 双盲只读复核派单卡：V161-HYGIENE-01

audited_range=5d5cc216e7a74e68e84b8867d370f348edc4823e..11f7c78c15b75f7c239f2213048ba20cae819011

状态：**待负责人手动派单，未签收**。两名评审使用同一范围，包含 Wave A `377aed5`（A+B 中文 token 校准、交接分栏报错/错参安全透出、C08/C20/C24/C19）与 Wave B `11f7c78`（MCP C05/C06/C07、审批 C01/C02、C10/C21/C28 文档）。派单卡自身及后续提交不计入本次签收。

```sh
base=5d5cc216e7a74e68e84b8867d370f348edc4823e
head=11f7c78c15b75f7c239f2213048ba20cae819011
git merge-base --is-ancestor "$base" "$head" && git log --oneline "$base..$head"
git diff --stat "$base..$head"
```

关键文件指纹（`head=11f7c78`）：
- `src/mcp/server.ts`: `5b41ff53c2c893a69a17e25ce0cdf5ccd0a19d5f`
- `src/core/db/approval-repo.ts`: `79c876b71bb2246ae77e5e52ccd82ff3477822a4`
- `src/ui/html.ts`: `1c7c76a6196010829ae2c162bf520ecb0617b49c`
- `src/ui/server.ts`: `47b5c94a2b28d73e7635cc025e8939a6b85b4d42`
- `src/core/db/store-helpers.ts`: `11b626afd4c8e1e1f94694c2873b820fda4abb1f`
- `src/core/db/handoff-repo.ts`: `ffe42b06973403304a53ca09e9a8a5aa5ea0b4e6`
- `src/cli/commands/workflow-commands.ts`: `45684c6102a7a712508441db52cc99ac6e1982be`

## 派单方式

负责人将本卡分别交给两位独立、冷启动的评审，互不提供对方报告。按仓库规范加载上下文，核对两个提交与 `git diff --stat <base>..<head>`，只读审阅指定版本，不以当前工作树、历史交接或任务勾选代替代码证据。禁止修改项目、真实用户配置和任务状态；不执行 `ac verify`。如需复跑，用独立副本与临时用户目录，不覆盖日用构建。

需求依据：`PROJECT_SUMMARY.md` 的 DEC-03/04/06/07 与 PROC-01、`docs/reviews/2026-12-26-external-research-four-way-decision-card.md` §二–§四、`docs/reviews/2026-12-28-dogfood-7d-checkpoint.md`（7D 校准：C02 硬上限 32、MCP 目标 `<=5500B`）与 `TASKS.md` `[V161-HYGIENE-01]`。

## 复核内容

1. **MCP 边界与预算（`src/mcp/server.ts`：C05/C06/C07）**：
   - 核对工具总数严格 `=== 7`、`tools/list` 序列化字节数 `<= 5500B`（硬门 `< 6144B`），以及 `ToolAnnotations` 在只读/写工具上的真实语义声明是否误导宿主或绕过服务端校验。
   - 核对 `UNKNOWN_MCP_ARGUMENT` 在列出 `Allowed keys` 时绝不回显不可信参数键或密钥；核对 `carry_task_list` 剥离 `verificationEvidenceJson`、输出 `verificationSummary`、`limit (1..500)` 与 `totalCount`/`truncated` 的兼容性与边界。
2. **审批分层、复用与队列上限（`approval-repo.ts` / `pending-approval.ts` / `approval-commands.ts` / `approval-dialog.ts` / `html.ts`：C01/C02）**：
   - 核对 C01 仅改 CLI / Dialog / Web UI 展示层分离 `[BOUND EXECUTABLE EFFECT]` 与 `[UNTRUSTED AGENT SUMMARY]`，**未改动持久化 `details_json` 与 `buildCanonicalApprovalDetails()` 精确比对不变量**。
   - 核对 C02 按 `state = 'pending' AND expires_at > nowIso` 严格判断同 `(project, scope, action, action_hash)` 有效复用（含 `scope_id IS NULL` 分支）与每项目上限 `32`（`APPROVAL_QUEUE_FULL`），验证已过期/已消费/已拒绝票据不误占配额且拒后合法重提不被冷却阻断、仅输出只读提示。
3. **Token 估算校准与交接报错（`store-helpers.ts` / `handoff-repo.ts` / `workflow-commands.ts`：A+B）**：
   - 核对 `estimateBilingualTokens` 整数 1/20 定点算术与常用 CJK/标点 `1.2 tok/char` 区间边界（不含 Bidi/控制符、Emoji/生僻非 ASCII 维持 `1.8`），确认对 `ac prime` 预算、`memory`、`doctor`、`evals` 及 `staticPrefixSha256` 零破坏。
   - 核对 `handoff-repo.ts` 超 500-token 分栏报错零原文回显，以及 `ac handoff save` `parseArgs` 失败时严格小写白名单 + 密钥扫描防秘密回显。
4. **CLI/UI 只读净化、事件分页与稀疏检出（C08/C20/C24/C19/C10/C21/C28）**：
   - 核对 `ac handoff show`、`ac task show`、`ac memory list/show` 控制符/Bidi 净化与错误脱敏，及 UI `/api/projects/:id` 经 `sanitizeHistoryRecord` 对 `tasks`/`memories`/`capsules`/`auditEvents` 的只读脱敏是否破坏审批/晋升所需字段。
   - 核对 `audit-repo.ts` / `ac events` `--limit`/`--since-seq`/`--task` 边界校验与默认向后兼容、`ac verify` 文本失败诊断（不动 `src/core/verify/`）、以及 `anti-rot.ts` `S` 标记降为 `SPARSE_EXCLUDED` info（不动 `verifier.ts` fail-closed 门禁）。
5. **红线与零迁移回归**：
   - 核对 Schema 保持 v10 零迁移、零 `project.toml` 新键、`staticPrefixSha256` 逐字节稳定、`SECURITY.md` 与测试可重复性。

## 每位评审独立交付

- 首行原样回填 `audited_range`，给出 PASS / BLOCKED / UNVERIFIED 和依据。范围不可得时停止并报告，不改用其他提交。
- 按影响排序列出发现：指定版本的 `file:line`、预期与实测、最小复现或调用链、修复及回归建议。列出已执行的检查和未验证项，无发现也说明覆盖边界。
- 分列未决问题和新增建议。两份原文收齐后再脱敏归档，由负责人裁决。
