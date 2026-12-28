audited_range=11f7c78c15b75f7c239f2213048ba20cae819011..76bc4070009914080f477cbf935da63e7550a3d3

# V161-HYGIENE-01 · R1–R9 整改 · PROC-01 定向增量签收复核报告（独立复核）

| 项目 | 内容 |
| :--- | :--- |
| 复核类型 | PROC-01 定向增量签收复核（非全量重审），独立、冷启动、严格只读 |
| 日期 | 2026-12-28 |
| 派单卡 | `docs/reviews/2026-12-28-v161-hygiene-01-r1-r9-reaudit-card.md`（提交 `93d4598`，不计入被审代码） |
| 被审对象 | 分支 `feat/v161-hygiene-01`，base `11f7c78` → head `76bc407` |
| 事实源 | 仅 `76bc407` 的磁盘代码（`/tmp` 隔离副本）与隔离实测；不以历史交接、测试总数或既有结论替代独立验证 |
| 最终建议 | **PASS**（R1–R9 全部关闭，未发现直接回归） |

---

## 0. 范围锁定与指纹核对

| 核对项 | 结果 |
| :--- | :--- |
| `git merge-base --is-ancestor 11f7c78 76bc407` | 通过 |
| 提交清单（3 个） | `8b02e21` docs(reviews)、`a580e8e` docs(reviews)、`76bc407` fix(hygiene) |
| 两个 docs 提交触及范围 | 仅 `docs/reviews/`（4 份评审文档） |
| `git diff --stat 11f7c78..76bc407 -- ':!docs/reviews/'` | 15 文件，+890 / −110 |
| `git diff --check 11f7c78..76bc407` | 干净（exit 0） |
| 13 个关键文件 Blob SHA-1（`git ls-tree 76bc407`） | **13 / 13 与派单卡一致** |
| 目标 worktree 磁盘内容（`git hash-object`，不 `-w`）vs 上述 blob | **13 / 13 一致** |
| `93d4598` 相对 `76bc407` 的差异 | 仅新增派单卡 62 行，被审代码零差异 |

指纹核对明细（均一致）：`src/mcp/server.ts`、`src/core/db/handoff-repo.ts`、`src/core/db/audit-repo.ts`、`src/core/db/store-helpers.ts`、`src/core/db/approval-repo.ts`、`src/cli/pending-approval.ts`、`src/cli/commands/workflow-commands.ts`、`src/cli/commands/memory-command.ts`、`src/cli/commands/history-command.ts`、`src/core/history/read-only.ts`、`SECURITY.md`、`test/v161-hygiene-wave-a.test.ts`、`test/v161-hygiene-wave-b.test.ts`。

结论：范围与指纹完全一致，进入实质复核。

---

## 1. 逐项判定

### R1 · 跨版本中文交接幂等重放 — **已关闭**

**代码锚点**

- `src/core/db/handoff-repo.ts` `HandoffRepository.saveHandoff`（约 L96–L139）：
  - `baseFingerprintFields` 绑定 `op / handoffId / workspaceId / projectId / scopeId / taskId / doneSummary / nextFirstAction / openQuestions / blockers / actor 指纹 / lessons（非空时）/ expectedHandoffId（定义时）`；
  - 主指纹 = `base + { declaredTokenCount: input.tokenCount ?? null }`，**仅绑定显式入参**，不含任何派生估算值；
  - 兼容集合 ≤ 2 项，均由**同一 base** 派生：`{ tokenCount: max(estimateLegacyBilingualTokensV15, declared) }`，以及当 legacy ≠ enforced 时的 `{ tokenCount: enforcedTokenCount }`。
- `src/core/db/audit-repo.ts` `StoreCore.findIdempotentEventWithPayload` / `findIdempotentEvent`（约 L133–L182）：新增可选 `compatibleFingerprints`；匹配 = 精确主指纹 ∨ 集合内精确命中，否则抛 `IdempotencyConflictError`。**仅 handoff-repo 传入第三参数**，其余 17 处调用方（task / memory / capsule / project / scope）保持 2 参数严格语义。
- `src/core/db/store-helpers.ts` `estimateLegacyBilingualTokensV15`：与 `v1.5.0` tag 的估算器逐字节同逻辑（ASCII 0.25 / 其余 1.8、浮点累加、`Math.ceil`）。
- 与 `v1.5.0` tag 对比：指纹字段集、`fullNormalizedText` 拼接、`normalizedLessons`、`actorFingerprint`、`normalizeIdempotencyKey` 全部一致；`v1.5.0` 无 `expectedHandoffId`，新代码在 undefined 时省略该键；`sha256Hex` 走 `stableJson` 键排序，键序无关。

**实测依据（独立探针）**

| 检查 | 结果 |
| :--- | :--- |
| 合成 v1.5.0 格式事件（中文，legacy=44 vs calibrated=30）同 key 重放 | `replayed=true`，handoffId 一致 |
| 重放前后 `audit_events` 行数 / 历史行 `request_fingerprint`+`after_json` | 4→4，逐字节不变（不改写历史审计事件） |
| 重放前后 `handoffs` 行数 | 不变 |
| 改正文 / 显式 `tokenCount` / actor / `expectedHandoffId` / taskId（5 种） | 均抛 `IdempotencyConflictError`，零写入 |
| 11f7c78 格式事件（calibrated `tokenCount`） | 可重放 |
| v1.5.0 事件带声明 `tokenCount=120` → 重放 / 改 121 | 重放成功 / 冲突 |
| 纯 ASCII（legacy == calibrated）v1.5.0 事件 | 可重放 |
| `createMemoryEntry` 同 key 异正文 / 同 key 同正文 | 冲突 `IDEMPOTENCY_CONFLICT` / 重放（无扩散放宽） |

---

### R2 · 审批创建写锁内时钟 — **已关闭**

**代码锚点**

- `src/core/db/approval-repo.ts` `ApprovalRepository.createApprovalRequest`（约 L934–L939）：`now = input.now ?? input.clock?.() ?? new Date()`、`nowIso`、`expiresAtIso` 已移入 `db.transaction()` 回调首行。
- `src/core/db/node-sqlite-adapter.ts`（本范围未改，前提成立）：顶层事务固定 `BEGIN IMMEDIATE;`，写锁先于回调体获取。
- `src/core/db/types.ts` `CreateApprovalRequestInput.clock`：可选动态时钟。
- C02 复用查询与队列上限 `COUNT(*)` 均带 `state = 'pending' AND expires_at > nowIso`，过期票既不复用也不计数。

**实测依据（独立探针，真实双连接竞争）**

| 检查 | 结果 |
| :--- | :--- |
| 子进程持 `BEGIN IMMEDIATE` 700ms，首票 TTL 300ms，第二次调用 | 阻塞 **709ms** |
| 新票 `createdAt − 锁获取时刻` | **707ms**（时钟在锁释放后采样，而非调用时刻） |
| 过期票跨 TTL 锁等待 | `replayed=false`，新 `requestId`，TTL 精确 5000ms |
| 32 张票在等锁期间到期 | 正常创建，不报 `APPROVAL_QUEUE_FULL` |
| 反向对照：32 张仍存活 | 正确抛 `APPROVAL_QUEUE_FULL` |

---

### R3 · MCP 工具 `destructiveHint` 与体积门禁 — **已关闭**

**代码锚点**：`src/mcp/server.ts`

| 工具 | readOnlyHint | destructiveHint | idempotentHint | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| `carry_handoff_save`（L190–195） | false | **true**（已改） | false | 归档既有 active 交接 → 破坏性更新 |
| `carry_task_claim`（L244–249） | false | **true**（已改） | false | revision 锁覆盖任务状态 |
| `carry_task_done`（L265–270） | false | **true**（已改） | false | 关闭任务并写证据 |
| `carry_memory_propose` | false | false | false | handler 仅 `createMemoryEntry`，服务端强制 propose-only，`replaceEntryIds`/`actor`/`projectId` 等在 `FORBIDDEN_MCP_ARG_KEYS` → 纯追加 |
| `carry_prime` / `carry_handoff_show` / `carry_task_list` | true | false | true | 只读 |

**实测依据**：经 MCP SDK `Client.listTools()` 独立测量——工具数 **7**，序列化 **5158 B**（≤ 5500 B，与派单卡实测一致），全部 `openWorldHint:false`，描述非空。

---

### R4 · `SECURITY.md` C28 白名单契约 — **已关闭**

- 锚点：`SECURITY.md` L74 vs `src/core/scope/manifest.ts` L23–38 `ALLOWED_VERIFY_RUNTIME_PROBES`。
- 实测：14 vs 14，排序后集合相等；`pytest` 已移除、`deno` 已加入。
- 防漂移：`test/v161-hygiene-wave-b.test.ts` "R4" 解析 C28 行并与代码集合 `deepEqual`。

---

### R5 · C08 验证失败诊断可达性 — **已关闭**

- `src/core/verify/` 在范围内 diff **0 字节**。
- 锚点：`src/cli/commands/workflow-commands.ts` 新增 `formatVerifyFailureDiagnostics`（约 L704–L757）；`catch (VerificationGateError && error.details)` 分支（约 L688–L698）提取 `details.evidence` 输出 Reason / Dirty Protected Paths / Committed Protected Paths / Output (sanitized) + `--json --show-output` 提示。`src/core/verify/workflow.ts` 所有门错误均携带 `evidence`。

**实测依据（沙箱仓库，`ac init` 后提交 manifest）**

| 用例 | stderr |
| :--- | :--- |
| 验证命令变更工作树（exit 0） | `Repository content mutated during verification … / Reason: working tree mutated during verification … / Output (sanitized): probe mutated ok / Tip: Run with "--json --show-output" …` |
| 验证命令弄脏受保护路径 | `Verification command dirtied protected test/config path(s): .agentcarry/project.toml / Reason … / Dirty Protected Paths: .agentcarry/project.toml / Output (sanitized): touched manifest / Tip …` |

---

### R6 · `ac memory list` 错误路径防回显 — **已关闭**

- 锚点：`src/cli/commands/memory-command.ts` `parseArgs` catch → `emitInvalidArgsError`（`src/cli/shared.ts` L47，固定文案）；`--tier / --state / --category` 非法值提示去掉插值。
- 实测：未知 flag、ANSI+Bidi+密钥污染的 `--tier / --state / --category / --limit`、位置参数、非法枚举值共 10 例，全部 exit 2，stderr 零回显（无 ESC / Bidi / 密钥 / 原值）；合法过滤 exit 0。

---

### R7 · 事件分页 SDK 校验与 10,001 条防漏页 — **已关闭**

- 锚点：`src/core/history/read-only.ts`（L230–L244）入口校验 `limit ∈ [1, 9999]` 安全整数、`sinceSeq ≥ 0` 安全整数，否则 `StoreError("INVALID_AUDIT_QUERY")`；`queryLimit = limit + 1`（≤ 10000，恰在 `MAX_AUDIT_EVENT_QUERY_LIMIT` 内），`hasMore = raw.length > limit`。
- 旧实现 `min(limit + 1, 10000)` 在 `limit = 10000` 时恰好无法探测 `hasMore`（漏页根因），该路径已被入口校验封死；CLI 侧 `src/cli/commands/history-command.ts` 早已限制 1..9999。

**实测依据**

| 检查 | 结果 |
| :--- | :--- |
| 10,001 条事件 `limit=9999` | 第 1 页 9999 / `hasMore=true`；第 2 页 2 / `hasMore=false` |
| 两页 seq | 严格递增、不重复、合计 10001 = DB 计数 |
| `limit=1500` 游走 | 7 页无损，10001 条 |
| `limit ∈ {0, −1, 1.5, 10000, 10001, ∞, NaN}` | 全部 `INVALID_AUDIT_QUERY` |
| `sinceSeq ∈ {−1, 1.5, NaN, ∞}` | 全部 `INVALID_AUDIT_QUERY` |
| `limit=1` / `sinceSeq=0` | 接受 |

---

### R8 · `ac events` 文本续页 `--task` — **已关闭**

- 锚点：`src/cli/commands/history-command.ts` L101 提取 `taskId`；L133–L142 仅当匹配 `^[A-Za-z0-9._:-]{1,64}$` 追加 ` --task <id>`，否则追加 `(keep your original --task filter)`。
- 实测：`--task P8 --limit 1` 提示 `ac events --since-seq N --limit 1 --task P8`，按提示续页仍限定 P8；直接插入 `entity_id="odd;id"` 的审计行后，提示为 `… --limit 1 (keep your original --task filter)`，原值未出现；CLI 拒绝 `--limit 10000` / `--since-seq -1` 且不回显原值。

---

### R9 · `ac handoff save` 未知选项防密钥回显 — **已关闭**

- 锚点：`src/cli/commands/workflow-commands.ts`（L333–L373）正则收窄为 `'(--[a-z][a-z-]{1,23})'`（仅小写字母/连字符、≤ 24 字符、排除短 flag / 数字 / 下划线）；回显条件 = 已知混淆别名 ∨ 与允许项 `boundedEditDistance ≤ 2`（L759–L774），再过 `scanFieldsForSecrets`；`Allowed options` 文案与旧版逐字相同。

**实测依据（20 例）**

| 类别 | flag | 回显 |
| :--- | :--- | :--- |
| 密钥 / 令牌形态 | `--ghp_…`、`--deadbeef…`（40 字符）、`--deadbeef`（8 字符纯字母）、`--token-…`、`--sk-abc123…`、`--ghp` | 否 |
| 短 flag / 大小写 | `-Z`、`--DONE` | 否 |
| 控制字符污染 | `--bad<ESC>[31mflag`、`--bad<RLO>flag` | 否 |
| 非近似 | `--skx`、`--sk-`、24 字母长串、含密钥的近似拼写错误 | 否 |
| 允许回显 | `--don`、`--nextt`、`--taskk`、`--open-questions`、`--force` | 是（按策略） |

- 观察（非阻断）：裸 `--sk` 被回显，因其与 `--task` Levenshtein 距离恰为 2，**符合派单卡所述策略**；泄露上界为 2 个 `[a-z-]` 字符，不含密钥材质。可选加固：长度 < 4 的候选不回显。

---

### Low 与回归质量 — **已关闭**

- `formatPendingApprovalNotice(record, now?)`（`src/cli/pending-approval.ts` L31–L44）：10 s → `expires=10s`、过期 → `0s`、59.5 s → `60s`、61 s → `1m`、90 s → `2m`；唯一调用方兼容。
- `countRejectedApprovalsByActionHash`（`src/core/db/approval-repo.ts`，经 `src/core/db/state-store.ts` 暴露）：SQL `COUNT(*)`，pre-v9 无表返回 0，与原内存过滤等价（`action_hash` 本身含 scope，无跨作用域误差）；实测 1 / 0 / 0。
- `U+3030` / `U+303D` 维持 1.8（`estimateBilingualTokens` = 2），`U+3000` / `U+303F` 仍为 1.2 档。
- 四实体 UI 脱敏与晋升/审批字段（`contentHash` / `actionHash` / `details`）由 `test/v161-hygiene-wave-a.test.ts` C24 增补断言覆盖并通过。
- `details_json` 与 `buildCanonicalApprovalDetails` 直接等价断言（wave-b C01/C02）通过。

---

## 2. 最终签收建议

**PASS**

R1–R9 全部关闭，4 项 Low / 覆盖补强落地，隔离全量回归 271/271，未发现直接回归。

---

## 3. 已执行验证

1. 范围 / 祖先 / 提交清单 / diff stat / `diff --check` / 13 文件 blob 指纹 + 磁盘 hash 核对（只读 git 命令）。
2. `/tmp` 隔离副本：`git clone -q --no-hardlinks` + `checkout --detach 76bc407`，验证对象 0 硬链接；独立 `HOME` / `TMPDIR` / `AGENTCARRY_HOME`、`AC_DOGFOOD=0`、独立 npm cache；结束后已删除临时目录。
3. `npm ci`（98 包）→ `npm run build` 通过 → `tsc --noEmit -p tsconfig.typecheck.json`（src + test）通过（Node v26.13.1，满足 `engines >= 24`）。
4. Wave A / B 专项：**10 / 10** 通过（含 R1、R2、R4 新增用例及 C05/C06/C07、C08、C20、C24 增补断言）。
5. 全量回归：`node --test "test/**/*.test.ts"` **271 / 271**，0 fail / cancelled / skipped（约 41 s）。
6. 独立探针（不依赖被审测试断言；自建 v1.5.0 格式事件、双进程锁竞争、SDK `listTools`、10,001 条分页、CLI 20+ 例 flag 注入）：114 项检查 113 PASS；唯一 FAIL 为探针自身期望错误（catch 分支按设计只写 stderr、stdout 为空），非缺陷。
7. 静态比对 `v1.5.0` tag 与 `76bc407` 的指纹字段 / 估算器 / 归一化 / `actorFingerprint` / `stableJson`。
8. 合规自检：原仓索引、worktree 索引与 `.agentcarry/*` 的 mtime 均早于本会话；全程未运行 `ac`、未对原仓或任何 worktree 执行 `ac verify`（沙箱内 `verify` 仅作用于 `/tmp` 临时仓库）。

---

## 4. 未验证 / 覆盖边界

- **降级方向**：旧客户端（v1.5.0 / 11f7c78）重试由 `76bc407` 写入的事件，会因指纹格式不同 fail-closed 抛 `IDEMPOTENCY_CONFLICT`（无数据损坏）；不在派单范围，未纳入判定。
- `11f7c78` 为未发布的中间提交；若其 dogfood 库中存在含 `U+3030` / `U+303D` 的交接事件，升级后同 key 重放会冲突（估算器差异），v1.5.0 基线不受影响。
- R2 锁竞争测试依赖墙钟（350 ms / 650 ms）；本次实测阻塞 709 ms 成立，但未在 CPU 高负载下复跑；建议后续可选加 `createdAt ≥ 锁释放时刻` 的确定性断言（本次探针已验证该性质）。
- `destructiveHint` 语义基于代码路径判定，未在具体 MCP 客户端上观察提示呈现。
- UI 四实体脱敏仅通过测试断言，未另行独立探针。
- 未在 Node 24 / 25、Windows / macOS 上复跑；未执行 `npm run evals` / `test:eval-gates`（与 R1–R9 无关）。
- `docs/reviews/` 下两份 docs 提交仅确认触及范围，内容未审。
- SDK `INVALID_AUDIT_QUERY` 错误文案回显数值型 `limit` / `sinceSeq`（CLI 已前置校验、MCP 不暴露该函数），仅作记录。
- R5 在 `PROTECTED_PATH_DIRTY` 场景下 Reason 行同时显示 "working tree mutated"（evidence 中两标志均为 true），信息准确但略冗余，属外观层面。

---

## 附录 · 独立探针检查索引（节选）

| 项 | 检查 ID | 结果 |
| :--- | :--- | :--- |
| R1 | R1.1–R1.12（重放 / 不改写 / 5 类冲突 / 两代格式 / 声明 tokenCount / ASCII / 其他调用方严格） | 全 PASS |
| R2 | R2.1–R2.6（阻塞 709 ms / createdAt−锁获取 707 ms / 不复用过期票 / 32 到期不误报 / 反向对照） | 全 PASS |
| R3 | R3.1–R3.8（7 工具 / 5158 B / 注解矩阵 / openWorldHint / 描述非空） | 全 PASS |
| R4 | R4.1–R4.3（集合相等 / pytest 移除 / 14 项） | 全 PASS |
| R5 | R5.1–R5.7（两种失败场景 stderr 诊断完整） | PASS（R5.5 探针期望错误，非缺陷） |
| R6 | 11 例（exit 2、零回显；合法过滤 exit 0） | 全 PASS |
| R7 | R7.1–R7.8（10001 分页无损 / 11 例非法边界拒绝 / 边界接受 / 7 页游走） | 全 PASS |
| R8 | R8.0–R8.4（提示保留 `--task` / 续页限定 / 奇异 id 不回显 / CLI 拒绝） | 全 PASS |
| R9 | 21 例（16 不回显 / 5 按策略回显） | 全 PASS |
| Low | Low.1–Low.12（TTL 文案 5 档 / 码位 4 例 / COUNT 等价 3 例） | 全 PASS |
