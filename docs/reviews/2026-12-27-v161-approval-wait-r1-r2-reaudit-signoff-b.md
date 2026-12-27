audited_range=c84e6e79aa559afb43e927a3b6a1e19ee15205dc..53f10e41539e84a2d799ca011a31f180c874f443

# AgentCarry v1.6.1 APPROVAL-WAIT-01 R1 / R2 正式签收复核（评审 B）

- 日期：2026-12-27
- 范围：`c84e6e79aa559afb43e927a3b6a1e19ee15205dc..53f10e41539e84a2d799ca011a31f180c874f443`
- 性质：正式定向增量复核与签收建议（非全量重审）
- 方式：只读审阅；独立临时副本来自 `53f10e4`，使用临时 HOME/TMPDIR/AGENTCARRY_HOME；未修改原仓、日用构建、用户配置或任务状态，未执行 `ac verify`

## 指纹与范围核对

**全部通过，正式提交与卡片及 PRECHECK 引用的文件指纹一致。**

- `base` / `head`：`c84e6e79aa559afb43e927a3b6a1e19ee15205dc` / `53f10e41539e84a2d799ca011a31f180c874f443`；`git merge-base --is-ancestor` 通过。
- `head:src/cli/commands/approval-commands.ts` blob = `d80523b7d739d97e80818833c5b5f6cea80ab084`，与任务卡和 PRECHECK 首行一致。
- `head:test/v161-approval-wait-and-policy.test.ts` blob = `6cb13a8d2e693c4d52ccee1bdbf099e7ebab3505`，与任务卡和 PRECHECK 首行一致。
- `git diff --name-only base..head` 精确为三项：`docs/reviews/2026-12-27-v161-approval-wait-audit-card.md`、`src/cli/commands/approval-commands.ts`、`test/v161-approval-wait-and-policy.test.ts`。
- `git diff --check base..head` 通过。
- 范围内提交为 `7da55a0`（仅首轮派单卡）与 `53f10e4`（R1/R2 修复及测试）。当前工作树的上述两文件 blob 仍等于 `53f10e4`，无代码漂移；本次结论只绑定上述正式范围。

## 结论

- **R1 · 输出脱敏：已关闭**
- **R2 · 机器可读错误：已关闭**
- **直接回归：未发现**
- **最终建议：PASS（正式签收建议，绑定 `c84e6e7..53f10e4`）**

本结论基于本轮对 `53f10e4` 的独立代码核对、隔离实测和基线对照，不是把 PRECHECK 意见自动转正。

---

## 一、R1 · 输出脱敏：已关闭

### 代码依据（静态核对）

- `src/cli/commands/approval-commands.ts:978-1018`：`emitWaitResult` 对全部非错误结果统一调用 `redactApprovalRecordForRead(args.record)`（`:981`），与既有读取脱敏投影同源（`src/core/db/approval-repo.ts:356-388`）；错误分支不引用任何票据记录，构造固定空字段视图（`:979-982`）。
- `src/cli/commands/approval-commands.ts:186-192,982-983`：`requestId` 经 `safeEchoUntrustedArg` 做秘密扫描与终端内联清理后再输出。
- `src/cli/commands/approval-commands.ts:983-999`：`--json` 仅输出 8 个契约字段（`schemaVersion`、`requestId`、`action`、`actionHash`、`scopeId`、`effectiveState`、`waitOutcome`、`execution`），不输出 `summary`、`details`、`payload`、`payloadJson`；错误结果的 `action/actionHash/scopeId/effectiveState` 固定为 `null`，`execution` 固定为 `null`。
- `src/cli/commands/approval-commands.ts:104-110,986-997`：`stringifySafeJson` 仅负责 Bidi/控制字符的 JSON 转义，内容脱敏由 `redactApprovalRecordForRead` 完成，两者职责分离。
- `src/cli/commands/approval-commands.ts:1001-1006`：文本完成输出对 `action` 与 `execution.entityId` 追加 `sanitizeTerminalInline`。
- `src/cli/commands/approval-commands.ts:1007-1017`：超时、拒绝、过期在文本模式仅向 stderr 输出经脱敏的安全 `requestId`。
- `src/cli/commands/approval-commands.ts:123-127,238-252,1077-1113`：DB/绑定等错误诊断经 `describeError` → `sanitizeCliErrorMessage`；无票、作用域不符、哈希不符、消费证据缺失/不匹配的 stderr 动态字段经 `safeEchoUntrustedArg`；无票信息中的项目 slug 本轮也已补做清理（`:1084`）。
- `src/core/db/approval-repo.ts:1176-1253`：`getConsumedApprovalExecution` 校验事件 `actionHash` 与票据一致，限定 `kind ∈ {task, task_policy, memory}`、合法正整数 `revision`、非空安全 `entityId` 并做终端与秘密扫描，异常一律返回 `null`。正常 `execution` 与动作哈希的保真性未被脱敏路径破坏。

### 本轮实测

隔离副本 `npm run typecheck` 通过；`node --test test/v161-approval-wait-and-policy.test.ts` **9/9 通过**。与 R1 直接相关的断言：

- `test/v161-approval-wait-and-policy.test.ts:788-837`（N09 投影）：对 `pending→timeout(3)`、`rejected(4)`、`expired(5)` 三态，把 `action_hash` 改为合成秘密夹具后，文本与 `--json` 的 stdout/stderr 均不含秘密明文；JSON 断言 `actionHash === "[REDACTED]"`、`waitOutcome`/`effectiveState` 精确、`execution:null`，且不存在 `payload`/`payloadJson`。
- `test/v161-approval-wait-and-policy.test.ts:1043-1111`（N09 扩展）：含秘密 `requestId` 的 `--json` 错误对象输出 `requestId === "[REDACTED]"` 且无秘密回显；篡改 `summary` 后 completed 的 JSON/文本均无秘密，JSON 中 `actionHash` 仍等于原回执且无 `summary`/`payloadJson`；消费事件哈希被篡改为秘密后 fail-closed 为 `APPROVAL_EXECUTION_UNVERIFIED`，stdout/stderr 无秘密。
- `test/v161-approval-wait-and-policy.test.ts:389-421`（P03/P04）：成功完成时 `execution` 精确为 `{kind, entityId, revision}`，且独立子进程恢复仍返回同一 `execution`，证明正常字段保真。
- `test/v161-approval-wait-and-policy.test.ts:747-786`（B3）：绑定失败、无票、DB 读取失败等错误路径的 JSON 与 stderr 诊断均通过安全断言。

### 未覆盖项（如实标注）

- 未在本轮执行真实长时等待；P07 等使用注入时钟/轮询上限，仅作为分支覆盖证据。
- “等待中绑定漂移”与“每轮重新解析绑定失败”未单独构造“含秘密票据”的失败样例；二者共用 `runWaitFlow` 的 exit 1 + 统一错误 JSON 出口（静态推断）。
- 跨进程长时间等待中的实时 UI 批准未在本轮重跑；新增子进程用例验证的是“已消费后用原回执在新进程恢复”，不是长时等待过程本身。

---

## 二、R2 · 机器可读错误：已关闭

### 代码依据（静态核对）

- `src/cli/commands/approval-commands.ts:93-100`：`ApprovalWaitResult` 增加 `error` 分支；`:953-969` 在 `runWaitFlow` 返回 `exit === 1 && json` 时统一调用 `emitWaitResult({ outcome: "error", requestId })` 并保留原退出码。
- `src/cli/commands/approval-commands.ts:1034-1152`：`runWaitFlow` 所有 `return 1` 路径（初始绑定失败 `:1034-1037`、每轮重解析失败/作用域漂移 `:1041-1052`、DB 读取失败 `:1077-1080`、无票 `:1082-1087`、作用域不符 `:1088-1096`、哈希不符 `:1097-1106`、消费证据缺失/不匹配 `:1108-1113`）只写 stderr，不提前调用 `emitWaitResult`；因此 `--json` 运行期 exit 1 的 stdout 恰好一个可解析对象。
- `src/cli/commands/approval-commands.ts:978-999`：错误对象固定为 `schemaVersion:1`、经安全处理的 `requestId`、`action/actionHash/scopeId/effectiveState:null`、`waitOutcome:"error"`、`execution:null`，不披露票据详情。
- `src/cli/commands/approval-commands.ts:983`：非 JSON 模式不写该 JSON，不新增 stdout；错误诊断仍写入脱敏 stderr。
- `src/cli/commands/approval-commands.ts:878-952`：参数解析、空 flag 拒绝、非 `apr_` ID、超时/间隔越界均在进入 `runWaitFlow` 前返回 exit 2；`emitInvalidArgsError` 仅写 stderr（`src/cli/shared.ts:47-50`）。
- `src/cli/commands/approval-commands.ts:67-74`：帮助文案同步说明 `--json` exit 1 返回 `waitOutcome="error"`、不带票据详情，以及 exit 0 后读取 `execution` 再继续验证。

### 本轮实测

- `test/v161-approval-wait-and-policy.test.ts:747-786`（B3）：未绑定仓库绑定失败 → exit 1、stderr 含 `ac approvals wait failed`、stdout 为精确错误 JSON；已绑定但无票 → exit 1、stderr `APPROVAL_NOT_FOUND`、stdout 为精确错误 JSON；`--timeout-sec 0` 参数错误 → exit 2、stdout 为空；非 JSON 无票 → exit 1、stdout 为空且 stderr 为诊断；重命名列模拟 DB 读取失败 → exit 1、stderr 含脱敏后的读取错误、stdout 为精确错误 JSON。
- `test/v161-approval-wait-and-policy.test.ts:105-116`：`assertWaitErrorJson` 用 `deepEqual` 精确锁定错误对象的 8 个键与值，防止未来夹带票据字段。
- `test/v161-approval-wait-and-policy.test.ts:928-946`（N03 哈希不符）、`:965-971`（跨 worktree 作用域不符）、`:1023-1041`（consumed 但缺少审计证据）、`:1094-1111`（消费事件哈希不匹配）均断言 exit 1 且 stdout 为精确错误 JSON。
- `test/v161-approval-wait-and-policy.test.ts:1043-1055`：含秘密 `requestId` 的错误 JSON 使用 `[REDACTED]`，stderr/stdout 均无秘密。
- 基线对照（本轮实测）：在同一候选测试文件下运行 `c84e6e7` 基线 CLI 源码，结果为 **6 pass / 3 fail**，失败用例正是 B3、N09 投影、N01..N07/N09/N11/N12 扩展；表明新增断言确实命中修复分支而非空转。

### 未覆盖项（如实标注）

- “等待中绑定漂移”和“poll 中间绑定失败”未单独做 JSON 断言；代码路径与无票/DB 错误共用 `handleApprovalsCommand` 的统一 exit 1 出口（静态推断）。
- 非 `apr_` 短码在 `--json` 下的 exit 2 无 stdout 未单独设用例；已静态核对参数校验位于 `runWaitFlow` 之前。
- 跨项目等待的 N04 仅断言 stderr `APPROVAL_NOT_FOUND`（文本路径）；其 JSON 行为与 B3 无票分支共用同一路径与断言类型。

---

## 三、直接回归核对

**未发现本次修复引入直接回归。**

| 核对项 | 结论与依据（本轮实测/静态） |
|---|---|
| 退出码 0/3/4/5 语义 | 保持：`runWaitFlow` 的 completed/rejected/expired/timeout 返回 0/4/5/3 未改（`src/cli/commands/approval-commands.ts:1108-1148`）；9/9 专项测试通过。 |
| 超时不重发、不撤销 | 保持：`runWaitFlow` 仍只读轮询，无写路径；P07/P03 超时后票据仍 pending 并在后续批准完成（`test/v161-approval-wait-and-policy.test.ts:305-410` 本轮通过）。 |
| 只读连接生命周期 | 保持：每轮 `openNodeSqliteAdapter(..., { readOnly: true })`，`finally db.close()` 后才 `sleep`（`src/cli/commands/approval-commands.ts:1057-1076,1150-1151`）；P05/P06/N10 断言零逻辑写入（`:440-575` 本轮通过）。 |
| 新进程凭原回执恢复且不重复执行 | 保持并新增证据：`:412-421` 用 `execFileSync` 启动独立 CLI 进程 `approvals wait <原requestId> --json`，断言 `completed` 与精确 `execution`；`:423-433` 断言 `approval.consumed` 事件恰好 1 条（本轮通过）。 |
| 文本与既有无秘密 JSON 字段 | 正常无秘密记录仍原样保留 `actionHash`、`execution` 等字段；文本 completed 仅增加 `sanitizeTerminalInline`（`src/cli/commands/approval-commands.ts:1001-1006`）。P02/P03/P05/P08 等用例本轮通过。 |
| 错误路径新增输出范围 | 仅 `--json` + 运行期 exit 1 新增一个 stdout JSON；非 JSON 与 exit 2 不新增 stdout（B3 本轮通过）；既有 stderr 诊断与退出码保持不变。 |
| 参数与帮助 | `wait` 参数范围、`apr_` 完整 ID 约束、exit 2 行为未改；帮助新增说明（`src/cli/commands/approval-commands.ts:67-74`）。 |

未在本次定向复核中复跑：`npm test` 全量、`npm run evals`、`npm run test:eval-gates`、`ac doctor --strict`。这些不在任务卡要求的定向复跑范围内；此前全量/评测记录仅作为历史结果引用，不构成本轮独立实测。首轮无关建议未重开。

---

## 四、最终建议

**PASS（正式签收建议）**

R1、R2 均已关闭，本轮未发现直接回归。正式签收依据绑定：

- 范围：`c84e6e79aa559afb43e927a3b6a1e19ee15205dc..53f10e41539e84a2d799ca011a31f180c874f443`
- 代码与测试指纹：`d80523b7d739d97e80818833c5b5f6cea80ab084` / `6cb13a8d2e693c4d52ccee1bdbf099e7ebab3505`
- 本轮隔离实测：`npm run typecheck` 通过；专项测试 9/9 通过；基线对照 6 pass / 3 fail
