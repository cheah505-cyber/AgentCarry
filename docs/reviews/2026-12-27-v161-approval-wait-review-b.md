audited_range=0f18fda6d6366e702b7a8fbb835c697f04dad3fc..c84e6e79aa559afb43e927a3b6a1e19ee15205dc

# AgentCarry v1.6.1 APPROVAL-WAIT-01 独立双盲只读代码审计报告

- 日期：2026-12-27
- 审计范围：`0f18fda6d6366e702b7a8fbb835c697f04dad3fc..c84e6e79aa559afb43e927a3b6a1e19ee15205dc`
- 审计方式：只读审阅指定版本代码与测试；独立临时副本复跑；未修改项目、未修改真实用户配置、未修改任务状态、未执行 `ac verify`、未参考其他模型审计结论。

## 结论

**BLOCKED（不建议签收）**。

范围完整可得：`0f18fda` 是 `c84e6e7` 的祖先，包含 `047ff9f`（功能实现）和 `c84e6e7`（浅克隆测试修订）。核心主路径、只读等待、UI 待批计数、受保护路径、MCP CAS、旧版 SKILL 升级均通过独立复跑；但存在 2 项与任务卡明确契约不符的缺陷（F1 安全脱敏遗漏、F2 exit 1 JSON 契约缺失），需修复并增加回归后再复审。其余为测试证据和文档澄清项。

---

## 一、审阅范围与附带改动

审阅按 `c84e6e7` 版本的代码与测试执行，未修改项目文件、未执行 `ac verify`、未修改任务状态，未参考其他模型审计结论。

范围内变更分为三类：

1. **APPROVAL-WAIT-01 原始需求（模块 A–D）**
   - `src/cli/commands/approval-commands.ts`：`ac approvals wait`、`show --json execution`
   - `src/cli/pending-approval.ts`：入队回执补充 `request_id/action_hash`
   - `src/core/db/approval-repo.ts`、`state-store.ts`：`getConsumedApprovalExecution`
   - `src/ui/server.ts`、`html.ts`：`pendingApprovalCount` 与跨项目待批导航
   - `src/core/verify/policy.ts`：`PROTECTED_PATH_RES` 五类补盲
   - README、CAPABILITIES、SKILL、CLI 帮助等文档
2. **同提交附带改动**
   - `src/mcp/server.ts`：`carry_handoff_save` 增加可选 `expected_handoff_id`（C23）
   - `src/adapters/setup.ts`：官方旧版 SKILL 哈希识别与原地升级备份
   - `.cursor/rules/agentcarry.mdc`：同步 `AGENTS_MEMORY_BOUNDARY_RULE`
   - `test/adapters-mcp.test.ts`：严格锁定 MCP 7 工具
3. **发版/流程状态**
   - `TASKS.md` 标记 `[x]` 但注明待 PROC-01 签收；`package.json` 版本仍为 `1.5.0`。这些属于发版流程状态，不作为代码通过结论依据。

---

## 二、发现（按影响排序）

### F1｜高（P1）：`ac approvals wait --json` 绕过脱敏投影，可回显秘密模式

**位置**
- `src/cli/commands/approval-commands.ts:962-987`：`emitWaitResult` 直接输出 `args.record.action`、`args.record.actionHash`、`args.record.scopeId` 等字段。
- `src/core/db/approval-repo.ts:302-388`：`approvalRecordContainsSecret` 会扫描所有列，`redactApprovalRecordForRead` 用于 CLI/JSON 读取路径的防御性脱敏。
- `src/cli/commands/approval-commands.ts:765-768`：`show --json` 使用了 `publicView(record)`，因此经过脱敏；`wait --json` 未使用。
- 对照测试：`test/v161-approval-wait-and-policy.test.ts:926-957`（N09 只覆盖了 `show` 的 `summary` 篡改和 `wait` 的 `requestId` 错误回显，未覆盖 `wait` 成功/超时 JSON 中的其他字段）。

**预期**
任务卡 B3 与 N09 要求：含秘密模式的票据在 `ac approvals wait` / `show` 的错误与 JSON 输出中零明文回显，`--json` 输出与文本输出均应经过安全脱敏。

**实测**
在独立临时沙箱中构造 pending 票据，将 `approval_requests.action_hash` 改为秘密模式值后执行：

```text
ac approvals wait <requestId> --timeout-sec 1 --interval-ms 100 --json
```

结果：exit `3`，stdout JSON 中 `actionHash` 原样包含伪造的秘密字符串（[合成样例已脱敏]）。这不是假设：`approvalRecordContainsSecret` 明确把 `actionHash`、`scopeId` 纳入秘密扫描范围，因此按仓库自身定义，该行就是“含秘密模式的票据”。

**修复建议**
- `wait` 的 JSON 输出改为基于 `redactApprovalRecordForRead(record)`/`publicView(record)` 构造，至少对 `action`、`actionHash`、`scopeId`、`requestId` 统一走秘密检测与终端安全处理；`execution` 继续保持现有校验。
- 增加 N09 回归：pending 超时、rejected、consumed 三种 JSON 路径分别篡改 `action_hash`/`scope_id`/`request_id`，断言 stdout/stderr 均无秘密明文。

---

### F2｜中（P2）：exit 1 的 `wait` 错误路径缺少 `--json` 结构化输出与 `waitOutcome:"error"`

**位置**
- `src/cli/commands/approval-commands.ts:91`：`type ApprovalWaitOutcome = "completed" | "timeout" | "rejected" | "expired";`，没有 `"error"`。
- `src/cli/commands/approval-commands.ts:1038, 1070-1102`：作用域漂移、票据不存在、哈希不匹配、消费证据缺失等错误仅写 stderr 后 `return 1`，没有调用 `emitWaitResult`。
- 任务卡 B3 的确定性退出码契约明确给出：`1 | "error" | 票据不存在、作用域/哈希不匹配、DB/绑定错误、或 consumed 状态下无法核验 execution 证据`。

**实测**
- `ac approvals wait apr_does_not_exist --json` → exit `1`，stdout 为空，stderr 仅有文本错误。
- `ac approvals wait <requestId> --action-hash <错误哈希> --json` → exit `1`，stdout 为空，stderr 为 `APPROVAL_HASH_MISMATCH: ...`。

**修复建议**
- 如按任务卡契约执行，需扩展 `ApprovalWaitOutcome` 增加 `"error"`，并在 `--json` 模式下对 exit 1 的错误路径输出统一的 `{ schemaVersion: 1, ..., waitOutcome: "error" }`（错误明细仍可保留在脱敏 stderr，注意不要回显秘密）。
- 若设计上错误路径只允许 stderr，应修改任务卡/B3 契约并同步 CLI 帮助，而不是让实现与契约表不一致。

---

### F3｜低（P3）：P02/P04 测试未提供“另一进程/新进程”证据，而是同进程模拟

**位置**
- `test/v161-approval-wait-and-policy.test.ts:168-199`：P02 在 `watchSleep` 回调中直接调用同进程 `runCli(["approve", ...])`，用 `io.isInteractiveTty: true` 注入模拟 TTY；不是另一进程。
- `test/v161-approval-wait-and-policy.test.ts:379-400`：P04 的“simulated restarted session”是在同一个测试进程循环调用两次 `runCli`（其注释也写明 simulated）；没有启动新进程。
- 对照任务卡 P02：“等待期间，另一进程以人类 TTY 批准”；P04：“中断前次等待后，新进程在原绑定工作树凭同一 `<requestId>` 调用”。

**独立实测**
我在独立副本中用真实子进程 + `script` 分配 PTY 验证过：后台 `wait` 真实轮询，另一进程 `approve` 在 TTY 中确认，结果 `wait` exit `0`、`waitOutcome="completed"`、`execution={"kind":"task","entityId":"T-XPROC","revision":1}`，且 `sleep` 不跨连接持有 DB。实现本身通过；缺口在仓库测试证据。

**修复建议**
- 新增真实的双进程测试：子进程 A 运行 `ac approvals wait`（真实时间或可注入时钟），子进程 B 通过 PTY 或 Web UI 完成批准；断言 A 的退出码与 execution。
- P04 至少用 `child_process.spawn` 启动新的 CLI 进程，避免只验证同一进程内的函数重复调用。

---

### F4｜低（P3）：P09 UI 仅验证服务端 JSON 与静态 HTML 字符串，没有真实交互证据

**位置**
- `test/v161-approval-wait-and-policy.test.ts:612-624`：断言 `/api/projects` 返回的计数，以及 `renderLocalUiHtml` 返回的字符串包含 `Total Pending Approvals:`、`Jump to Next Pending`、且不含 `approvalSecret`/`localStorage`。
- `test/v161-approval-wait-and-policy.test.ts:568-584`：两个项目中只有 `repo2` 有 pending（2 张），`repo1` 为 0；没有验证两个以上项目同时有 pending 时的跨项目汇总与切换。
- 前端实现位置：`src/ui/html.ts:223-249`（总徽标与跳转）、`261-279`（项目列表 pending 徽标）、`550-625`（详情标题与滚动）。

**判断**
服务端逻辑正确：`src/ui/server.ts:385` 以 `readOnly: true` 打开 DB，`407-409` 复用 `listApprovalRequests` 并过滤 `effectiveState === "pending"`；pre-v9 库由 `approval-repo.ts:1119-1121` 的 `hasApprovalRequestsTable()` 返回空数组，零迁移、零写入。前端代码静态审阅也未见 `innerHTML` 或持久化凭证；批准/拒绝后 `html.ts:387-388, 413-414` 会刷新项目列表与详情。但仓库没有真实 DOM/浏览器交互测试，无法证明点击按钮后的选中项目、滚动、刷新和总徽标更新。

**修复建议**
- 增加至少一个可执行的 DOM/浏览器测试或多项目计数汇总的纯函数测试；覆盖两个项目同时 pending、点击跳转后 `selectedProjectId`/详情刷新、批准后计数下降。
- 明确页面交互验证是在测试中执行还是列为宿主人工确认项。

---

### F5｜低（P3）：部分红队/复现测试覆盖边界不完整

**位置与缺口**
- `test/v161-approval-wait-and-policy.test.ts:735-741`（N11）：只比较 `prime1.staticPrefixSha256 === prime2.staticPrefixSha256`，没有与基线 `0f18fda` 比较。
  - 独立核对结果：在同一临时初始化项目上，基线 `0f18fda` 与 `c84e6e7` 的 `staticPrefixSha256` 均为 `d9173836401ddc29384381ab89b01bc6c958b7f0d5d4a9f983e210d7cc52c4a9`（tokens 223），实际稳定；但测试本身不足以防止未来前缀漂移。
- `test/v161-approval-wait-and-policy.test.ts:633-720`（P10/N08）：分类器单测覆盖全部五类根级/嵌套路径与 `scripts/` 放行；端到端 `verify` 仅对 `vite.config.ts` 验证了 dirty/committed，没有对 Go/pytest/turbo/nx 逐个走完整 verify 路径。
- `test/v161-approval-wait-and-policy.test.ts:959-1032`（N07/N12）：N12 未显式断言无新增常驻服务/监听端口/原生依赖（静态 diff 显示 `package.json`/`package-lock.json` 未改，无新增依赖）。
- `test/v161-approval-wait-and-policy.test.ts:1096-1150`（C23）：MCP 只直接测试 `"none"`、`none` 冲突、当前有效 ID；缺省 `expected_handoff_id` 与过期/归档 ID 语义由既有 `test/handoff-cas.test.ts:120-230` 在 CLI/core 层覆盖，MCP 层未直接覆盖。

**修复建议**
- N11 增加基线哈希常量校验（或从基线构建结果断言）而非仅自比。
- N08 至少对 Go/pytest/turbo/nx 各加一个完整 `ac verify` 失败用例，或说明分类器单测与统一调用链已覆盖。
- MCP C23 增加缺省参数和过期 ID 的直接 stdio 测试。

---

### F6｜低（P3）：`show --json` 在 consumed 但证据缺失时返回 exit 0 + `execution:null`，与 B2 “调用方 fail-closed 退出 1”存在契约歧义

**位置**
- `src/cli/commands/approval-commands.ts:198-218`：`show` 读取 consumed 票据时调用 `getConsumedApprovalExecution`，可能得到 `null`。
- `src/cli/commands/approval-commands.ts:765-768`：`show --json` 仍返回 exit `0`，输出 `execution:null`。
- `src/cli/commands/approval-commands.ts:1096-1102`：`wait` 对同一情况返回 exit `1`（`APPROVAL_EXECUTION_UNVERIFIED`）。

**实测**
将 pending 票据直接置为 `state='consumed'` 且不写 `approval.consumed` 事件：
- `show --json` → exit `0`，`effectiveState:"consumed"`，`execution:null`。
- `wait --json` → exit `1`，`APPROVAL_EXECUTION_UNVERIFIED`。

**建议**
任务卡 B2 写明“由调用方 fail-closed 退出 `1`，绝不伪造成功”，但又要求 show 在 consumed 态附带 extraction。需明确 show 是否也必须 exit 1；若 show 保持只读展示语义，建议在任务卡注明“仅 wait fail-closed，show 以 `execution:null` 显示未核实”，并在测试中固定该语义。

---

### F7｜低（P3，文档澄清）：README/CAPABILITIES 称启动凭据为“startup token / 启动密钥”，实际 HTML 内嵌的是 CSRF `SESSION_TOKEN`

**位置**
- `README.md:290`、`README.zh-CN.md:290`：称 `ac ui --enable-approvals` 要求 “out-of-band startup token printed only to the terminal (never embedded in HTML) / 终端带外启动密钥（永不内嵌网页）”。
- 实际代码：`src/ui/html.ts:95` 嵌入的是 `const SESSION_TOKEN = ${safeToken};`；真正带外且不入 HTML 的是 `approvalSecret`（`src/cli/commands/ui-command.ts:95-97`、`src/ui/html.ts:4,111`）。

**建议**
统一改称 “out-of-band Approval Secret / 带外审批密钥”，避免读者误以为所有 token 都不在 HTML 中。现有测试 `test/v161-approval-wait-and-policy.test.ts:623-624` 只校验 `approvalSecret` 与 `localStorage`，未违背安全边界，但文档措辞不够准确。

---

## 三、逐项对照 P01–P12 / N01–N12

| 项 | 结果 | 代码/测试证据与说明 |
|---|---|---|
| P01 | 通过 | `src/cli/pending-approval.ts:31-34` 回执含 `code/request_id/action_hash`；非交互任务入队退出非零，业务记录未变；`test/v161...:132-150`；既有 v160 正则兼容测试通过。 |
| P02 | 实现通过；证据缺口 | `approval-commands.ts:1008-1141` 只读轮询；测试 `168-199` 为同进程 `watchSleep` 模拟 TTY，不是另一进程（F3）；我独立做了真实跨进程 + PTY 验证，结果 exit 0、execution 精确。 |
| P03 | 通过 | 测试 `348-400` 经真实 HTTP `/api/projects/:id/approvals/:requestId/approve` 后调用 wait，返回 exit 0 与同一 execution，消费事件仅 1 条。 |
| P04 | 实现通过；证据缺口 | wait 无跨进程状态，重复调用直接读取已消费结果；测试 `379-400` 是同进程两次调用，未启动新进程（F3）；独立重复调用可恢复结果。 |
| P05 | 通过 | 测试 `425-471` 拒绝后 wait exit 4、`waitOutcome:"rejected"`、`execution:null`，任务未创建。 |
| P06 | 通过 | 测试 `473-547` 受控时钟自然过期 exit 5，`effectiveState:"expired"`，原始 `state` 与 `audit_events` 行数零变化。 |
| P07 | 通过 | 测试 `295-346` 60s 超时 exit 3，票据仍 pending，不撤销；`approval-commands.ts:1127-1136`。 |
| P08 | 通过（有 F6 边界） | 测试 `152-166`（pending `execution:null`）、`221-235`（consumed 返回 execution）；`show --json` 走 `publicView` 脱敏；consumed 无事件时 exit 0 + null 的语义见 F6。 |
| P09 | 服务端/静态通过；交互未证 | `/api/projects` 计数与 pre-v9 返回 0 经测试 `612-619`；HTML 字符串断言 `620-624`；无真实 DOM/浏览器交互测试，且多项目同时 pending 的汇总未覆盖（F4）。代码路径只读、无迁移。 |
| P10 | 通过 | `policy.ts:531-540` 五类正则；`test/v161...:633-657` 覆盖根级/嵌套五类及普通 `scripts/` 放行；调用方分类链见下节。 |
| P11 | 通过 | 测试 `237-256`：批准并 wait 取 execution 后仍须 `claim` → 真实 `verify` → `done`，提前 done 失败，最终 done 成功。 |
| P12 | 部分实测 | 独立副本 `npm run build`、`tsc --noEmit` 通过；`npm test` 259/259 通过（28 suites）；`evals`、`test:eval-gates`、`ac doctor --strict` 未由本次审计复跑，标记为未验证项。 |
| N01 | 通过 | 6 位短码 wait 返回 exit 2；`approval-commands.ts:86, 906-911`；测试 `790-794`。 |
| N02 | 通过 | `timeout-sec` 0/61/-1/非数字、`interval-ms` 50/6000 均 exit 2；`parsePositiveIntFlag` 与范围检查 `approval-commands.ts:912-939`；测试 `796-813`。 |
| N03 | 通过 | 错误 `--action-hash` 返回 exit 1 `APPROVAL_HASH_MISMATCH`；代码 `1085-1094`；测试 `815-831`。注：非 64 位 hex 也按 mismatch exit 1（非 exit 2），任务卡未要求其归为参数错误。 |
| N04 | 通过 | 跨项目 wait 返回 `APPROVAL_NOT_FOUND` exit 1；跨 worktree/分支返回 `APPROVAL_SCOPE_MISMATCH` exit 1；代码 `1029-1040,1070-1084`；测试 `833-855`。 |
| N05 | 通过（wait） | consumed 无匹配事件时 wait exit 1 `APPROVAL_EXECUTION_UNVERIFIED`；代码 `1096-1102`；测试 `907-924`；show 行为见 F6。 |
| N06 | 通过 | 相同短码的两张票据，凭完整 `requestId` 不混淆；测试 `857-905`；`getApprovalRequest` 先按 request_id 精确查询。 |
| N07 | 通过 | 4 类同步高危动作非交互不入队；测试 `959-1018` 覆盖 setup apply/uninstall、restore force、verify allow-dirty；票据数量不变。 |
| N08 | 分类器通过；端到端部分 | 五类均由 `isProtectedTestOrConfigPath` 覆盖（测试 `633-657`）；完整 verify dirty/committed 仅实测 `vite.config.ts`（测试 `703-720`），其余四类缺 e2e（F5）。 |
| N09 | **不通过（F1）** | `requestId` 错误、`show` 的 `summary` 篡改测试通过（`926-957`）；但 `wait --json` 直接输出未脱敏的 `actionHash/scopeId`，篡改行可回显秘密明文（实测确认，F1）。 |
| N10 | 通过 | wait 每次轮询 `openNodeSqliteAdapter(..., {readOnly:true})` 并 `finally db.close()`（`1046-1064`），不跨休眠持有连接；测试 `473-547` 验证 `state` 与 `audit_events` 总行数不变。 |
| N11 | 约束通过；测试部分 | `SCHEMA_VERSION=10`、MCP `tools.length=7`、manifest 6 键无 diff；独立实测基线/头 `staticPrefixSha256` 均为 `d9173836...`；测试自身只做 prime 自比（F5）。 |
| N12 | 通过（测试缺显式断言） | 独立 `npm test` 包含 backup/restore v10 往返（测试 `977-1032`）；`package.json`/`package-lock` 无 diff，无新增依赖/服务；测试未显式断言无新增服务（F5）。 |

---

## 四、分模块核对

### 1. 审批回执与只读等待

- **入队回执**：`formatPendingApprovalNotice` 在保留原前缀和句号的基础上追加 `[request_id=... action_hash=...; wait read-only via ...]`。`test/v160-m1-approval-queue.test.ts:401-404` 旧正则与全套 259 项测试均通过。
- **参数与范围**：`wait` 仅接受 `apr_` 完整 ID，拒绝短码；timeout 默认 20、范围 1..60；interval 默认 500、范围 100..5000；`--action-hash` 校验 64 位小写 hex 且与 record 匹配；错误路径退出码符合 N01–N04。唯一契约偏差是 F2 的 exit 1 JSON 输出。
- **只读性**：每轮轮询先 `resolveBoundScope`，校验 `projectId/scopeId/dbPath` 未漂移；随后打开只读 DB，查询 `getApprovalRequest` 与（仅 consumed 时）`getConsumedApprovalExecution`，立即关闭，之后才 sleep。无写语句、无跨休眠连接、无迁移。
- **消费证据**：`getConsumedApprovalExecution` 按 `(project_id, entity_type='approval', entity_id=requestId, event_type='approval.consumed')` 取最新事件（`ORDER BY seq DESC`），校验 `effectiveState==='consumed'`、事件 `actionHash` 与票据一致、`kind/entityId/revision` 结构合法，并对 `entityId` 做终端安全与秘密扫描；缺失或异常返回 null，wait 以 exit 1 fail-closed。
- **超时语义**：exit 3 明确输出“仍 pending，timeout 不等于撤销，不重发写入”，并且下一次相同 `requestId` 调用从原票据继续；P07/P03 测试覆盖超时后由 UI 批准并恢复。

### 2. 本地 UI

- `UiProjectSummary` 增加 `pendingApprovalCount`；`listAllRegisteredProjects` 以只读连接打开每个项目，`listApprovalRequests` 默认只查 pending，再按 `effectiveState === "pending"` 过滤；pre-v9 缺表时返回 0，零迁移零写入。
- 顶部总待批徽标与 `Jump to Next Pending` 按钮全部使用 `textContent`/`el(text:)`，未使用 `innerHTML`；未触碰 `sessionToken`/`approvalSecret` 的持久化机制。
- 批准/拒绝后调用 `loadProjects()` + `loadProjectDetail()` 刷新列表、计数和详情；跳转逻辑设置 `selectedProjectId` 后先刷新项目列表再加载详情并滚动到 `pendingApprovalsHeading`。
- 缺口：无真实浏览器/DOM 交互测试；`jumpToNextPendingProject` 在当前项目本身在待批列表中且多于一个待批项目时会跳到“下一个”而非字面“首个”，与按钮 `Next` 语义一致，建议确认任务卡意图。
- 证据类型区分：
  - 服务端断言：`/api/projects` 计数、pre-v9=0（实测通过）。
  - 静态 HTML 断言：包含文案、无 `approvalSecret`/`localStorage`（实测通过）。
  - 真实交互证据：仓库测试未提供；本次仅做了静态 JS 逻辑审阅。

### 3. 验证策略（受保护路径）

`src/core/verify/policy.ts:527-557` 新增并覆盖五类高确定性路径：

| 类别 | 正则 | 预期分类 |
|---|---|---|
| Go 测试 | `/(?:^|\/)[^/]+_test\.go$/i` | 根级/嵌套均受保护 |
| pytest 夹具 | `/(?:^|\/)conftest\.py$/i` | 根级/嵌套均受保护 |
| Vite 配置 | `/(?:^|\/)vite\.config\.[^/]+$/i` | 根级/嵌套均受保护 |
| Turbo/Nx | `/(?:^|\/)(?:turbo|nx)\.json$/i` | 根级/嵌套均受保护 |
| 普通脚本 | 无新增 `scripts/**` 规则 | `scripts/helper.mjs`、`scripts/build.sh` 放行 |

调用方：
- `findUnexpectedDirtyProtectedPaths`（`policy.ts:559-577`）用于工作区 dirty 快照与提交 diff；
- `findUnexpectedCommittedProtectedPaths` 在基线到 HEAD 的提交差异中复用同一分类；
- `validateAllowedProtectedPaths`（`policy.ts:682`）要求被豁免路径必须是受保护路径，拒绝普通脚本错误加入 allowlist；
- `executeAcceptanceVerification`（`verifier.ts:1125-1150`）在验收前分别触发 `PROTECTED_PATH_DIRTY` / `PROTECTED_PATH_COMMITTED`，验后快照还会再次检查 dirty 路径。

测试覆盖：分类器对五类根级/嵌套与普通脚本有单元测试；完整 verify 端到端仅验证 `vite.config.ts` 的 dirty/committed，其余四类为分类器层覆盖（F5）。

### 4. MCP、安装与文档

**MCP `carry_handoff_save`**
- Schema 增加可选 `expected_handoff_id`（`string`, minLength 1, maxLength 128），`TOOL_ALLOWED_KEYS` 同步；参数校验 `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$` 或 `"none"`，与 CLI/core `validateEntityId` 一致。
- 语义：
  - 缺省不传：保持既有行为，不做 CAS 条件检查（向后兼容）。
  - `"none"`：要求当前无 active handoff；已有 active 则 `HANDOFF_CONFLICT`。
  - 有效 active ID：与当前 active ID 相同才允许替换并归档旧记录。
  - 过期/归档/不匹配 ID：与当前 active 不同，返回 `HANDOFF_CONFLICT`，不覆盖旧记录。
  - 幂等：`fingerprint` 包含 `expectedHandoffId`，同 key 同参重放命中幂等事件，不同参数冲突；核心事务保证失败回滚。
- Schema 预算：实测 MCP `tools.length = 7`，`JSON.stringify(tools)` 字节数 `4703 < 6144`（余量 1441B）；`test/adapters-mcp.test.ts:140` 已从 `<=8` 收紧为严格 `7`。
- 测试：`test/v161...:1096-1150` 覆盖 `"none"`、冲突、有效 ID；既有 `test/handoff-cas.test.ts` 覆盖 CLI/core 缺省、过期 ID、秘密阻断和回滚；MCP 层缺省/过期 ID 直接测试缺（F5）。

**安装（旧版 SKILL 升级）**
- `setup.ts:711-716` 的 4 个旧版哈希经核对与 git 历史中的非空官方 `skills/agentcarry/SKILL.md` 内容一致（`0f18fda/de01bc9`、`35e024c`、`2a19fe8`、`e6b4e17`/`v1.2.0`，均按 `normalizeLineEndings` 即 CRLF→LF + trim 计算）。
- `test/fixtures/agentcarry-skill-0f18fda.md` 与 `0f18fda` 版本逐字节一致。
- `inspectSharedSkill` 对已有文件读取受限快照，匹配当前内置内容则 installed；命中旧版哈希则生成 `ready_to_apply` 动作并携带 `expectedSnapshot`；未命中旧版哈希的自定义内容保持 `manual_merge_required`，不自动覆盖。
- 升级路径使用 `replaceFileSafelyWithBackup`：先以 `O_CREAT|O_EXCL|O_NOFOLLOW` 在仓外备份原文件，再用 dev/ino/contentSha 快照 CAS 替换；测试断言了 backupDir 存在、升级后内容等于当前 SKILL、自定义内容保持 `manual_required`。
- 缺口：测试未断言备份文件内容与旧版 SKILL 逐字节一致（代码路径正确，但证据可加强）。

**文档、CLI 帮助、Cursor 规则一致性**
- `APPROVALS_HELP_TEXT`（`approval-commands.ts:41-75`）与顶层帮助（`src/cli/index.ts:85`）包含 `wait`、默认/上限、退出码和“timeout ≠ cancellation”。
- `SKILL.md:14-17` 与 `README.md:290`/`README.zh-CN.md:290`、`docs/CAPABILITIES*.md:73` 中英文均同步描述跨项目 `ac ui --enable-approvals`、SSH 转发、Windows ConPTY、`ac approvals wait` 与超时不重发；无互相矛盾的功能描述。
- `.cursor/rules/agentcarry.mdc` 与 `renderCursorRulesMdc()` 一致（C25 测试实测通过），`AGENTS.md` 包含 `renderAgentsRulesBridge()` 块。
- 文档措辞问题见 F7（“startup token”易与内嵌 CSRF `SESSION_TOKEN` 混淆）。

### 5. 验证可重复性、Schema 与静态前缀

- **完整历史**：所有历史官方 SKILL 哈希可从 git 历史复算并全部落入 `LEGACY_BUNDLED_SKILL_SHA256S`；fixture 与 `0f18fda` 一致。
- **浅克隆**：在独立 `git fetch --depth 1`（仅 1 个提交、旧 `0f18fda` 对象不存在）副本中 `npm run build` 成功，`test/v161...` 7/7 通过，证明 `c84e6e7` 的 fixture 修订解决了浅克隆可重复性。
- **Schema/清单兼容性**：`SCHEMA_VERSION === 10`，无迁移文件改动；`ALLOWED_MANIFEST_KEYS` 仍为 6 键且无 diff；MCP 7 工具；`package.json`/`package-lock.json` 无 diff、无新增依赖。
- **静态前缀**：独立基线/头构建实测：`0f18fda` 与 `c84e6e7` 的 `staticPrefixSha256` 均为 `d9173836401ddc29384381ab89b01bc6c958b7f0d5d4a9f983e210d7cc52c4a9`，逐字节一致。
- **宿主行为待另行确认**：
  - Windows ConPTY / Windows TTY 实际行为（本次在 Linux 验证，文档声称支持 Windows ConPTY）；
  - 真实浏览器中的 UI 点击、滚动与刷新（本次仅静态审阅 JS + 服务端/HTML 断言）；
  - 真实桌面 `zenity`/对话框行为沿用既有测试，不属本次新增路径；
  - SQLite WAL 只读连接在宿主文件系统上的 transient `-shm/-wal` 行为（代码注释已说明，N10 仅验证逻辑行零变化）。

---

## 五、已执行检查与结果

以下均在独立临时副本和临时 `AGENTCARRY_HOME` 下执行，未修改原仓库：

1. `git merge-base --is-ancestor 0f18fda c84e6e7`：通过；范围提交为 `047ff9f`、`c84e6e7`。
2. 隔离副本 `npm run build`：通过。
3. `npx tsc --noEmit -p tsconfig.typecheck.json`：exit 0。
4. `node --test test/v161-approval-wait-and-policy.test.ts`：7/7 pass。
5. `node --test test/adapters-mcp.test.ts test/handoff-cas.test.ts test/memory-coexistence.test.ts`：13/13 pass。
6. `node --test test/v160-m1-approval-queue.test.ts`：20/20 pass。
7. `node --test test/handoff-verify.test.ts`：7/7 pass。
8. `npm test`：259 tests / 259 pass / 0 fail（28 suites，约 30.4s）。
9. 浅克隆（depth=1，旧提交不可得）`npm run build` + `test/v161...`：7/7 pass。
10. 基线/头 `staticPrefixSha256` 对比：均为 `d9173836...`。
11. MCP schema 预算：7 tools，4703 bytes < 6144 bytes。
12. 自定义探针：
    - 真实跨进程 `wait` + PTY `approve`：wait exit `0`，execution `{kind:"task",entityId:"T-XPROC",revision:1}`；
    - 篡改 `action_hash` 后 `wait --json`：exit `3`，stdout 回显秘密明文（F1）；
    - `wait --json` exit 1 错误：stdout 为空，无 `waitOutcome:"error"`（F2）；
    - `show --json` consumed 无事件：exit `0`、`execution:null`（F6）。

**未验证项**：`npm run evals`、`npm run test:eval-gates`、`ac doctor --strict` 未由本次审计复跑；Windows ConPTY/TTY、真实浏览器 UI 交互、宿主桌面对话框需另行确认。

---

## 六、未决问题与建议

1. **待负责人裁决**：F2 的 exit 1 JSON 契约是应补实现（输出 `waitOutcome:"error"`），还是任务卡应明确错误路径只用 stderr；建议前者，保持与 CLI 帮助的确定性契约一致。
2. **待确认**：F6 中 `show` 对 consumed 无证据的行为是保持只读展示（exit 0 + `execution:null`）还是也必须 fail-closed exit 1；建议在任务卡中显式区分 show 与 wait。
3. **测试补强**：将 F3（另一进程/新进程）、F4（真实 UI 交互与多项目同时 pending）、F5（N11 基线哈希、N08 五类完整 verify、N12 无新增服务/依赖、C23 MCP 缺省/过期 ID）作为复审回归项。
4. **文档措辞**：F7 统一“out-of-band Approval Secret / 带外审批密钥”，避免与 HTML 内嵌 CSRF token 混淆。

**最终结论：BLOCKED（不建议签收）**，需修复 F1 与 F2（并补充对应回归测试）后重新进行增量范围复核；其余低风险证据/文档项可一并收口。
