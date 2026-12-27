PRECHECK base=c84e6e79aa559afb43e927a3b6a1e19ee15205dc cli_blob=d80523b7d739d97e80818833c5b5f6cea80ab084 suite_blob=6cb13a8d2e693c4d52ccee1bdbf099e7ebab3505

# APPROVAL-WAIT-01 R1 / R2 定向增量预审（首轮 B）

- 日期：2026-12-27
- 性质：**PRECHECK（工作区指纹预审，非正式签收）**；修复尚未提交，正式审计范围待提交后绑定 `<修复提交完整SHA>`。
- 范围锁定：按任务卡运行只读检查，全部通过：
  - `base=c84e6e79aa559afb43e927a3b6a1e19ee15205dc` 是 `HEAD=7da55a04e5f136e91ee5c0b7dff88c5c240f20dd` 的祖先；
  - 工作树两文件 blob 与卡头指纹一致（`src/cli/commands/approval-commands.ts` = `d80523b...`，`test/v161-approval-wait-and-policy.test.ts` = `6cb13a8...`）；
  - `git diff --name-only $base -- src test` 仅列上述两文件；`git diff --check` 通过。
- 方式：只读审阅；独立临时副本（复制工作区候选文件、临时 HOME/状态库）运行 `npm run typecheck` 与 `node --test test/v161-approval-wait-and-policy.test.ts`；未修改原仓、日用 `dist`、用户配置或任务状态，未执行 `ac verify`。报告内不含本机路径或敏感样例。

## 结论

- **R1：已关闭**
- **R2：已关闭**
- **直接回归：未发现**
- **最终建议：PASS（仅预审意见）；提交后按卡头绑定实际提交 SHA 完成正式复核，方可转为正式签收。**

---

## 一、R1 · 输出脱敏

**结论：已关闭。**

代码与实测依据：

1. **统一走既有脱敏投影**：`src/cli/commands/approval-commands.ts:978-1019` 的 `emitWaitResult` 对所有非错误结果先调用 `redactApprovalRecordForRead(args.record)`（`src/core/db/approval-repo.ts:356-372`），与 `show --json` 的 `publicView` 同源；错误分支不携带任何票据记录，构造固定空字段视图（`approval-commands.ts:979-982`）。`requestId` 再经 `safeEchoUntrustedArg` 秘密扫描与终端安全处理（`approval-commands.ts:186-192,983`）。
2. **JSON 仅含契约字段**：`approval-commands.ts:986-1001` 输出固定 8 个键（`schemaVersion/requestId/action/actionHash/scopeId/effectiveState/waitOutcome/execution`），无 `summary/details/payloadJson/payload`；`execution` 来自 `getConsumedApprovalExecution`（`approval-repo.ts:1176-1248`），仅返回 `{kind,entityId,revision}` 且对 `entityId` 做终端安全与秘密扫描。
3. **内容脱敏与 JSON 转义分离**：`stringifySafeJson`（`approval-commands.ts:106-111`）只把 Bidi/控制字符转义为 `\uXXXX`；内容脱敏由 `redactApprovalRecordForRead` 完成（命中秘密模式时自由文本置 `[REDACTED: ...]`，逐列标识符命中则置 `[REDACTED]`）。两者职责未混用。
4. **文本与 JSON、两个输出流**：
   - 文本完成输出对 `action` 与 `execution.entityId` 追加 `sanitizeTerminalInline`（`approval-commands.ts:1002-1007`）；
   - 超时/拒绝/过期写 stderr，使用脱敏后的安全 `requestId`（`approval-commands.ts:1008-1018`）；
   - 错误路径 stderr 中动态 ID 全部经 `safeEchoUntrustedArg`（`approval-commands.ts:1078,1084,1093,1103,1111`），DB/绑定错误经 `describeError`→`sanitizeCliErrorMessage`→`sanitizeSafeErrorMessage`（秘密模式整体替换）。
5. **正常保真性**：无秘密记录时 `redactApprovalRecordForRead` 原样返回，`actionHash`/`execution` 字段逐字保持；有秘密时 `actionHash` 若自身不含秘密仍保留原值（逐列红化），P02 与 N09 completed 断言 `actionHash === receipt.actionHash` 且 `execution` 精确。

本轮实测证据（候选实现，`node --test` 9/9 通过，含新增/修改用例）：

- `test/v161-approval-wait-and-policy.test.ts:788-838`（N09 新增）：对 `timeout(3)/rejected(4)/expired(5)` 三态，向 `action_hash` 写入合成秘密模式（不在本报告复述），文本与 `--json` 两模式均断言 stdout/stderr 不含秘密明文；JSON 断言 `actionHash === "[REDACTED]"`、`waitOutcome`/`effectiveState` 精确、`execution:null`、无 `payload/payloadJson`。
- `test/v161-approval-wait-and-policy.test.ts:1042-1110`（N09 扩展）：`requestId` 含秘密模式时 `--json` 错误对象 `requestId` 为 `[REDACTED]`；`summary` 篡改后 completed 的 JSON/文本均无秘密且 `actionHash` 保真；消费事件 `actionHash` 被篡改为秘密后 fail-closed（`APPROVAL_EXECUTION_UNVERIFIED`，stderr 与 stdout 均无秘密）。
- `test/v161-approval-wait-and-policy.test.ts:105-117`（`assertWaitErrorJson`）：`deepEqual` 精确锁定错误对象键集合，防止未来夹带票据字段。

未覆盖项（如实标注）：

- 长等待/真实时钟未经本轮真实耗时复跑；现有 P03/P07 使用注入时钟，N09/B3 使用 `watchPollLimit` 与临时库直改；本轮将其视为分支覆盖，不当作真实等待证据。
- “等待中作用域漂移”错误分支未单独构造“含秘密票据”的失败样例；该路径与其他 exit 1 共用 `emitWaitResult` 的固定错误投影（静态推断），不单独声称已实测。

---

## 二、R2 · 机器可读错误契约

**结论：已关闭。**

代码与实测依据：

1. **契约分支完整**：`ApprovalWaitResult` 增加 `error` 分支（`src/cli/commands/approval-commands.ts:93-101`）；`handleApprovalsCommand` 在 `exit === 1 && json` 时统一调用 `emitWaitResult({ outcome:"error", requestId })`（`approval-commands.ts:954-968`）。`runWaitFlow` 所有 `return 1` 路径均只写 stderr、不调用 `emitWaitResult`（`approval-commands.ts:1020-1153`：绑定失败 `1043-1046`、每轮重解析失败 `1051-1054`、作用域漂移 `1055-1065`、DB 读取异常 `1074-1080`、无票 `1082-1088`、作用域不符 `1089-1096`、哈希不符 `1097-1105`、消费证据缺失/不匹配 `1106-1113`），故 `--json` exit 1 时 stdout 恰好一个可解析对象，不重复输出。
2. **错误对象内容**：`emitWaitResult` 错误分支固定输出 `schemaVersion:1`、安全的 `requestId`、`action/actionHash/scopeId/effectiveState: null`、`waitOutcome:"error"`、`execution:null`（`approval-commands.ts:978-1001`），不披露任何票据详情。
3. **stderr 保留脱敏诊断**：各失败分支保留 `APPROVAL_NOT_FOUND` / `APPROVAL_SCOPE_MISMATCH` / `APPROVAL_HASH_MISMATCH` / `APPROVAL_EXECUTION_UNVERIFIED` / `ac approvals wait failed: ...`，动态字段与错误文本均经秘密与终端安全处理。参数错误（`approval-commands.ts:886-945` 等）在进入 `runWaitFlow` 前返回 exit 2，不输出 JSON/stdout。
4. **非 JSON 模式不新增 stdout**：错误 JSON 发射被 `json` 门控（`approval-commands.ts:966`）；文本 completed 输出路径未变（仅脱敏），文本错误只写 stderr。

本轮实测证据：

- `test/v161-approval-wait-and-policy.test.ts:747-786`（B3 新增）：
  - 未绑定仓库（绑定失败）→ exit 1、stderr 含 `ac approvals wait failed`、stdout 为精确错误 JSON；
  - 已绑定但无票 → exit 1、stderr `APPROVAL_NOT_FOUND`、stdout 为精确错误 JSON；
  - `--timeout-sec 0` 参数错误 → exit 2、stdout 为空；
  - 非 JSON 无票 → exit 1、stdout 为空、stderr `APPROVAL_NOT_FOUND`；
  - 临时库重命名列模拟读取失败 → exit 1、stderr `ac approvals wait failed: ...request_id`、stdout 为精确错误 JSON。
- 既有红队用例补 `--json` 后分别验证：哈希不符（`:930-947`）、跨工作树作用域不符（`:959-971`）、消费证据缺失（`:1019-1037`）、消费哈希不匹配（`:1094-1110`）、含秘密 `requestId`（`:1042-1054`）均返回精确错误对象，且退出码仍为 1。
- 候选实现本轮 9/9 通过；将同一测试文件对基线 `c84e6e7` CLI 实现运行则 B3 与 N09 相关 3 个用例失败（6 pass / 3 fail），证明新增断言确实命中修复分支而非空转（本轮实测）。

未覆盖项（如实标注）：

- “等待中绑定漂移”与“poll 中间绑定失败”未单独断言错误 JSON；二者走同一 `return 1` → `966-968` 统一出口（静态推断）。
- 短码等非 `apr_` 参数在 `--json` 下的 exit 2 无 stdout 未单独用例覆盖；代码在 `runWaitFlow` 之前返回 2（静态核对）。

---

## 三、直接回归核对

**结论：未发现直接回归。**

| 核对项 | 结论与证据 |
|---|---|
| 退出码 0/3/4/5 既有语义 | 保持：`runWaitFlow` 成功路径退出码与 `emitWaitResult` 调用点未改（`approval-commands.ts:1115-1147`）；P01/P02/P08/P11、P03/P04/P07、P05/P06 用例全部通过（本轮实测 9/9）。 |
| 超时不重发/不撤销 | 保持：P03/P04/P07 连续两次 exit 3 后票据仍在 UI 待批列表并被批准；完成后再查 `approval.consumed` 事件恰好 1 条（`test/v161-approval-wait-and-policy.test.ts:249-433` 本轮通过）。 |
| 只读连接生命周期 | 保持：每轮轮询 `openNodeSqliteAdapter(..., { readOnly:true })` 并在 `finally db.close()` 后才 `sleep`（`approval-commands.ts:1058-1076,1149-1152`）；P05/P06/N10 断言零逻辑写入（本轮通过）。 |
| 新进程凭原回执恢复且不重复执行 | 新增真实子进程断言：`test/v161-approval-wait-and-policy.test.ts:412-421` 以 `execFileSync` 启动独立 `dist/cli/index.js` 调用 `approvals wait <原requestId> --json`，断言 `completed` 与精确 `execution`；随后断言消费事件仅 1 条（本轮通过）。 |
| 既有 JSON 正常字段 | 无秘密记录下 `redactApprovalRecordForRead` 返回原记录，输出与改前一致；P02 仍断言 `schemaVersion/requestId/actionHash/effectiveState/waitOutcome/execution`（本轮通过）。 |
| 文本完成输出 | 仅新增 `sanitizeTerminalInline`（`approval-commands.ts:1004`），正常动作名无变化；`record.action !== null` 守卫对非错误路径恒真，无行为收缩。 |
| 错误路径新增输出 | 仅限 `--json` + exit 1；非 JSON 现有 stderr 与退出码不变（B3 文本子断言本轮通过）。 |

---

## 四、复跑与校验记录（本轮实测）

1. 指纹与范围：`git merge-base --is-ancestor`、两文件 `git hash-object --no-filters`、`git diff --name-only $base -- src test`、`git diff --check $base -- <两文件>` 全部通过（见首行指纹）。
2. 独立临时副本（复制工作区候选两文件，核对副本内 blob 同为 `d80523b...` / `6cb13a8...`）：
   - `npm run typecheck`（含 build）：通过；
   - `node --test test/v161-approval-wait-and-policy.test.ts`：9 tests / 9 pass / 0 fail。
3. 基线对照：同一候选测试文件 + 基线 `c84e6e7` 的 `approval-commands.ts`（临时副本构建）：6 pass / 3 fail（B3、N09 新增、N01..N07/N09 扩展），确认新断言有效。
4. 未复跑：`npm test` 全量、`npm run evals`、`npm run test:eval-gates`、`ac doctor --strict`（超出定向增量范围；且本轮未改其他模块）。首轮报告中 F3（P02 双进程等待）/F4（浏览器交互）/F5/F6/F7 属无关建议，按任务卡不重开。

## 五、最终建议

**PASS（仅预审）**：R1、R2 均已关闭，未发现本次修复引入直接回归；按任务卡在提交后绑定实际完整提交 SHA 与 `c84e6e7..<SHA>` 范围做正式复核与签收；在正式绑定前不将本预审意见自动转为正式 PASS。
