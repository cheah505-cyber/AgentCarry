audited_range=11f7c78c15b75f7c239f2213048ba20cae819011..76bc4070009914080f477cbf935da63e7550a3d3

# V161-HYGIENE-01 · PROC-01 定向增量签收复核报告

**正式签收建议：BLOCKED**

R1–R9 中 8 项已关闭，1 项未关闭。4 组 Low/覆盖补强通过。唯一阻断项是 R1：历史中文交接重放时，部分显式 `tokenCount` 变化仍被当作相同请求。隔离探针已复现。

## 1. 范围与指纹

本次为独立、只读、定向增量复核，非全量重审。派单卡为 `docs/reviews/2026-12-28-v161-hygiene-01-r1-r9-reaudit-card.md`，提交 `93d4598` 的父提交为 `76bc407`，派单卡自身不计入被审代码。

| 检查 | 结果 |
|---|---|
| 目标分支 | `feat/v161-hygiene-01`，一致 |
| Base 是 Head 的祖先 | 通过 |
| 范围内提交 | 3 个，见下表 |
| 排除评审文档后的 diff | 15 个文件，+890 / -110 |
| `git diff --check` | 通过 |
| Head 关键文件 Blob SHA-1 | 13/13 与派单卡完全匹配 |
| `src/core/verify/` | 零改动 |

| 提交 | 内容 |
|---|---|
| `8b02e21` | 首轮双盲评审派单卡 |
| `a580e8e` | 双盲报告与交叉复核归档 |
| `76bc407` | R1–R9 整改与覆盖补强 |

范围和指纹校验通过后才开展代码复核与隔离实测。历史报告和交接不作为签收依据。

## 2. R1–R9 逐项判定

| 编号 | 状态 | 代码锚点与依据 |
|---|---|---|
| R1 | **未关闭** | `src/core/db/handoff-repo.ts:95–140`、`src/core/db/audit-repo.ts:135–180`。新主指纹绑定显式声明，但历史兼容指纹无法区分部分 `tokenCount` 变化。反例见第 3 节。 |
| R2 | 已关闭 | `src/core/db/approval-repo.ts:934–1073`、`src/core/db/node-sqlite-adapter.ts:143`、`src/core/db/types.ts:313–314`。取得 `BEGIN IMMEDIATE` 写锁后采样时钟，双连接跨 TTL 单票与 32 票竞争通过。 |
| R3 | 已关闭 | `src/mcp/server.ts:120–267,662–663`。绑定项目后通过 MCP 内存传输获取 7 个工具，数组 5158B，破坏性标注全部正确。 |
| R4 | 已关闭 | `SECURITY.md:74`、`test/v161-hygiene-wave-b.test.ts:570–581`。C28 已用 `deno` 替换 `pytest`，文档与运行时 14 项集合完全相等，排序后深比较契约测试通过。 |
| R5 | 已关闭 | `src/cli/commands/workflow-commands.ts:672–756`。核对异常传播路径，并向编译后的独立 catch 分支注入合成证据，五项诊断均可达。未执行真实验证命令。 |
| R6 | 已关闭 | `src/cli/commands/memory-command.ts:198–243`。解析异常统一走 `emitInvalidArgsError`，非法 `--tier`、`--state`、`--category` 使用固定文案。ANSI、Bidi、模拟密钥防回显测试通过。 |
| R7 | 已关闭 | `src/core/history/read-only.ts:228–266`。入口校验 `limit` 为 1–9999 的安全整数、`sinceSeq` 为非负安全整数。10,001 条专项测试返回 9999 + 2，首批 `hasMore=true`。 |
| R8 | 已关闭 | `src/cli/commands/history-command.ts:101–141`。普通任务续页保留 `--task`，按提示续页仍保持过滤。额外实测 65 字符任务 ID 正确提示保留原过滤参数。 |
| R9 | 已关闭 | `src/cli/commands/workflow-commands.ts:332–385,757–775`。仅允许符合字符限制、通过密钥扫描且属于常见别名或编辑距离不超过 2 的长选项回显。危险样本不回显，安全拼写提示保留。 |

## 3. 阻断发现：R1 历史兼容指纹丢失显式声明差异

**严重度：P1，阻断签收。**

`src/core/db/handoff-repo.ts:113–128` 中，新主指纹采用 `declaredTokenCount: input.tokenCount ?? null`，符合要求。历史兼容指纹仍使用 `Math.max(历史估算值, 显式声明值)`。`src/core/db/audit-repo.ts:147–154` 虽然只精确匹配主指纹或兼容集合，但在生成兼容指纹时已经丢失部分声明差异。

### 独立复现

采用 `test/v161-hygiene-wave-a.test.ts:185–263` 的中文样本与合成 v1.5.0 历史事件，模拟原请求未显式声明 `tokenCount`。历史估算为 28，当前估算为 19。保持幂等键及其余字段不变，分别重试：

| 重试变更 | 派单要求 | 实测 |
|---|---|---|
| 不声明 `tokenCount` | 正常重放 | 正常重放 |
| 显式声明 `1` | 冲突 | **错误重放** |
| 显式声明 `28` | 冲突 | **错误重放** |
| 显式声明 `99` | 冲突 | `IdempotencyConflictError` |
| 修改正文 | 冲突 | `IdempotencyConflictError` |
| 修改 actor ID | 冲突 | `IdempotencyConflictError` |
| 修改 CAS 参数 | 冲突 | `IdempotencyConflictError` |

对照探针确认，新主指纹下从未声明改为显式 `1` 会正确抛出冲突。历史审计事件在重放前后逐字段快照相同。现有 R1 测试使用 `99` 作为显式声明反例，未覆盖小于或等于历史估算值的情况。

### 裁定与复验条件

旧指纹将显式声明与派生估算值合并，单凭旧指纹无法恢复原始声明。不能把兼容哈希精确匹配等同于严格冲突保真。建议先明确历史请求不可区分时的处理政策，再增加以下回归用例：

1. 历史未声明 → 显式声明低于历史估算值。
2. 历史未声明 → 显式声明等于历史估算值。
3. 历史显式声明发生变化，但最终估算值相同。
4. 兼容重放与冲突均不得改写历史审计事件。

若接受历史信息不可恢复带来的兼容例外，应由负责人明确调整验收契约。在此之前按现有派单要求判定未关闭。

## 4. 关键专项实测

### R2：跨 TTL 写锁竞争

除 Wave B 单票真实写锁竞争及 32 票注入时钟测试外，另以第二个 SQLite 连接实际持有写锁，让 32 张活跃票据在等待期间跨过 TTL。

| 观测项 | 实测 |
|---|---|
| 竞争前第 33 张申请 | `APPROVAL_QUEUE_FULL` |
| 进入竞争时最早票据剩余 TTL | 608ms |
| 写锁等待 | 908ms |
| 获锁后新申请 | 成功，非重放，状态 `pending` |
| 新票据剩余 TTL | 649ms，配置值 650ms |

未误复用过期票据，也未在旧队列到期后错误拒绝新申请。

### R3：MCP 工具语义及体积

通过 MCP SDK Client 与 InMemoryTransport 获取已绑定项目的 `tools/list`。工具数组为 **5158B**，含 `tools` 外层对象为 **5168B**，均低于 5500B 门禁。

| 工具 | destructiveHint |
|---|---|
| `carry_prime` | false |
| `carry_handoff_show` | false |
| `carry_handoff_save` | true |
| `carry_task_list` | false |
| `carry_task_claim` | true |
| `carry_task_done` | true |
| `carry_memory_propose` | false |

### R5：C08 诊断可达性

核对 `src/core/verify/workflow.ts:720–749` 中异常构造及证据传递路径。单独提取编译产物中的 catch 分支及格式化函数，注入合成 `VerificationGateError`。返回码为 1，`Reason`、`Dirty Protected Paths`、`Committed Protected Paths`、`Output (sanitized)` 与 `--json --show-output` 提示均可达。未执行 `ac verify`。

### R9：未知选项安全回显

以下均为合成输入，返回码均为 2。

| 输入 | 原选项回显 |
|---|---|
| `--deadbeef` | 否 |
| `--token-alpha` | 否 |
| `--sk-abcdef` | 否 |
| `-Z` | 否 |
| `--dnoe` | 是，允许的拼写提示 |
| `--open-questions` | 是，允许的混淆别名 |

## 5. Low 与覆盖补强

| 检查组 | 结论 | 依据 |
|---|---|---|
| 审批剩余时间提示 | 通过 | `src/cli/pending-approval.ts:31–44`。临近到期 `expires=10s` 断言通过。 |
| 历史拒绝查询 | 通过 | `src/core/db/approval-repo.ts:1170–1192`。使用只读 `COUNT(*)`，按项目、动作哈希、拒绝状态及排除请求 ID 过滤。 |
| Unicode 估算边界 | 通过 | `src/core/db/store-helpers.ts:54–87`。U+3030、U+303D 排除在 1.2 权重之外；额外混合八字符估算为 15，符合 1.8 向上取整。 |
| UI 与持久化覆盖 | 通过 | `test/v161-hygiene-wave-a.test.ts:648–734`、`test/v161-hygiene-wave-b.test.ts:319–334`。任务、记忆、胶囊、审计事件四实体脱敏通过；记忆内容哈希、审批动作哈希及详情字段保留；解析后的 `details_json` 与 canonical 结果直接深比较相等。 |

除 R1 所述缺口外，锁定增量内未发现其他直接回归。

## 6. 已执行验证与覆盖边界

### 已执行

- Git 祖先关系、提交清单、增量统计、空白检查及 13 个关键文件 Blob SHA-1 比对。
- 锁定提交独立副本 TypeScript 编译，通过。
- Wave A/B 中不调用 `ac verify` 的 8 个定向测试：A+B、R1、C20、C24、C19、C01/C02、R2、R4，**8 通过、0 失败**。独立反例另行判定，不以测试通过数替代验收。
- R1 历史指纹兼容、显式声明边界、新主指纹对照及历史审计事件不变性探针。
- R2 单票及满队列真实 SQLite 双连接锁竞争。
- R3 MCP SDK 实际工具列表及字节数，R5 合成异常诊断分支，R8 长任务 ID 续页降级，R9 未知参数回显边界。

### 未验证及限制

- 未执行 `ac verify`，未运行包含该命令的完整 C08 与 MCP 综合测试。分别用异常分支探针及真实 MCP 列表探针覆盖对应整改；R5 不属于端到端验收实测。
- 未运行全量测试套件，未做超出派单范围的长期竞争压力测试、跨平台矩阵及外部宿主集成验收。
- R1 使用合成历史审计事件，未操作真实历史数据库，未运行旧版本二进制。

### 只读合规

编译及运行时探针均在 `/tmp` 下通过 `git clone -q --no-hardlinks` 创建的独立副本中完成，锁定 `76bc407`，使用独立 `HOME`、`TMPDIR`、`AGENTCARRY_HOME` 与 `AC_DOGFOOD=0`。未修改原仓、既有工作树、日用构建、真实任务状态或全局用户配置。临时副本及测试数据已清理。

## 7. 最终签收建议

**BLOCKED — 暂不正式签收 V161-HYGIENE-01。**

保留 R2–R9 和 Low 补强的关闭结论。R1 完成整改或正式验收契约裁定后，针对历史声明歧义和相关回归用例进行增量复核，无需重新开展全量重审。
