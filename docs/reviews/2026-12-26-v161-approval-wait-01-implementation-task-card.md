# 实施任务卡：`v1.6.1` `APPROVAL-WAIT-01`（异步审批回执、只读等待、`ac ui` 多项目待批导航与 `PROTECTED_PATH_RES` 补盲）

- **日期**：2026-12-26
- **前置基线**：`main@c169635`（`v1.6.0` M1–M5 + `HANDOFF-CAS-01` + `BRIDGE-COMPACT-01` + `ADOPTION-RISK-01` 全绿；待 `DOGFOOD-14D` 于 `2027-01-04` 结案并打标发布 `v1.6.0` 后启动实施）
- **关联决策卡**：`docs/reviews/2026-12-26-tty-approval-friction-decision-card.md`
- **关联 AC 任务**：`APPROVAL-WAIT-01`（`ready` / `P2` / `v1.6.1`）
- **核心前提**：**严格零 Schema 迁移（保持 `SCHEMA_VERSION === 10`）**、零新增后台守护进程、零新增生产依赖、不松动 `task-repo.ts` 仓储层 `human` 门禁。

---

## 一、严禁事项（红线清单）

1. **严禁触发 Schema 迁移**：`SCHEMA_VERSION` 必须保持 `10`（确保 `v1.6.0` 二进制可执行 `ac restore` 往返无 `RESTORE_SCHEMA_TOO_NEW`）。
2. **严禁破坏 `DEC-06` 静态边界**：`ALLOWED_MANIFEST_KEYS` 保持 6 键不变；`ac prime` `staticPrefixSha256` 逐字节不变；MCP 严格保持 7 工具不变且永不新增审批/执行工具。
3. **严禁松动授权模型（`DEC-04` / `DEC-07`）**：
   - 不实现免审命令预设或近期命令召回（`S6-Recall` 仅留作 `v1.6.2` 数据门控备选，不在本卡范围）；
   - 不放开 4 类同步高危动作（`task.verify.allow_dirty_protected_paths`、`setup.apply.global`、`setup.uninstall.global`、`restore.force`）进入异步队列；
   - 不取消 `ac approvals watch` 或 `ac ui --enable-approvals` 的控制终端 TTY 启动门禁；
   - `ac approvals wait` 严禁重发原写命令、严禁持有写锁、严禁在只读查询路径改写 SQLite 逻辑行。
4. **严禁引入浏览器持久化凭证**：`ac ui` 保持进程级 out-of-band secret 轮换，严禁写入 `localStorage`、长效 Cookie 或放宽 5 层 POST 校验（`src/ui/server.ts:196-238`）。
5. **严禁粗暴封死 `scripts/**`**：`PROTECTED_PATH_RES` 补盲仅限高确定性测试/构建配置文件，避免误伤仓库正常业务脚本。
6. **严禁擅自提交、推送或升级全局 `ac`**：完成后须经 `PROC-01` 双盲只读代码复核。

---

## 二、精确架构与代码改动清单

### 模块 A：`S0` 文档与帮助文案纠偏（零代码风险）
- **涉及文件**：`README.md`、`README.zh-CN.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md`、`skills/agentcarry/SKILL.md`、`src/cli/commands/approval-commands.ts`（`APPROVALS_HELP_TEXT`）
- **改动要求**：
  1. 明示 `ac ui --enable-approvals` **已是跨项目聚合审批台**（`src/ui/server.ts:709,936-956`），补充 SSH 远端端口转发用法（`ssh -L 47890:127.0.0.1:47890`）与 Windows ConPTY 场景推荐走 `ac ui --enable-approvals`。
  2. 明示 `ac approvals watch [--dialog]` 绑定单项目且需要交互终端启动，属本机可选桌面增强，非唯一审批通道。
  3. 在 `SKILL.md` 与 CLI 帮助中写清非交互标准闭环：**提交挂起票据 → 取得 `requestId` → `ac approvals wait <requestId> --timeout-sec 20 --json` → 读取 `consumed` 实体结果后继续 `ac verify`**，并注明“等待超时（exit `3`）≠ 撤销票据，绝不盲目重发写命令”。

---

### 模块 B：`S6-Receipt` 结构化入队回执 + 独立只读等待 `ac approvals wait`

#### B1. 入队通知补充完整 `request_id`（兼容既有契约）
- **涉及文件**：`src/cli/pending-approval.ts:31-34`
- **改动要求**：
  - 保持所有队列化写命令的非交互退出码为非零（入队绝不等于批准）。
  - 在 `formatPendingApprovalNotice(record)` 中补充完整 `request_id` 与只读等待提示，例如：
    ```text
    PENDING_HUMAN_APPROVAL (code=<shortCode>, request_id=<requestId>, expires=<N>m): approve via "ac approve <shortCode>", "ac approvals watch --dialog", or "ac ui --enable-approvals"; wait read-only via "ac approvals wait <requestId> --timeout-sec 20 --json".
    ```
  - 现有正则匹配 `PENDING_HUMAN_APPROVAL (code=...)` 的既有测试必须 100% 兼容不破。

#### B2. 只读提取 `approval.consumed` 最小业务结果（零 Schema 迁移）
- **涉及文件**：`src/core/db/approval-repo.ts`、`src/core/db/state-store.ts`、`src/core/db/types.ts`、`src/core/index.ts`
- **改动要求**：
  - 现有 `resolveApprovalRequest()` 已在消费事务中写入 `audit_events`（`entity_type='approval'`, `entity_id=<requestId>`, `event_type='approval.consumed'`, `payload_json` 含 `{ actionHash, resolvedVia, execution }`，锚点 `src/core/db/approval-repo.ts:1467-1485`）。
  - 在 `ApprovalRepository` 新增严格只读查询方法 `getConsumedApprovalExecution(projectId, requestId)`（并在 `AgentCarryStore` 暴露）：
    - 仅在 `audit_events` 上按 `(project_id, entity_type='approval', entity_id=requestId, event_type='approval.consumed')` 查询最新一条记录；
    - 严格运行时校验解析出的 `execution` 结构：`kind ∈ {"task", "task_policy", "memory"}`、`entityId` 为非空安全字符串、`revision` 为正安全整数，且校验事件中的 `actionHash` 与当前 `approval_requests.action_hash` 一致；
    - 若事件缺失、JSON 损坏、字段非法或 `actionHash` 不一致，返回 `null`（由调用方 fail-closed 退出 `1`，绝不伪造成功）。
  - 在 `ac approvals show <codeOrId> --json` 输出中，当 `effectiveState === "consumed"` 时附带只读提取的 `execution`（非 `consumed` 时为 `null`），并始终使用 `redactApprovalRecordForRead()` 脱敏。

#### B3. 新增独立只读子命令 `ac approvals wait`
- **涉及文件**：`src/cli/commands/approval-commands.ts`
- **命令签名**：
  ```bash
  ac approvals wait <requestId> [--timeout-sec <n>] [--interval-ms <n>] [--action-hash <sha256>] [--cwd <path>] [--home <path>] [--json]
  ```
- **严格参数与安全约束**：
  1. `<requestId>` 必须为单一位置参数且匹配完整请求 ID 格式（`^apr_[A-Za-z0-9._:-]{1,120}$`）；**拒绝仅传 6 位短码**（返回 exit `2` 并提示使用完整 `apr_...` ID，彻底杜绝历史短码碰撞混淆）。
  2. `--timeout-sec`：正整数，默认 `20`，硬上限 `60`（超出范围返回 exit `2`）。有效等待截止时间取 `min(startMs + timeoutSec * 1000, Date.parse(record.expiresAt))`（若已过期则立刻返回 exit `5`）。
  3. `--interval-ms`：正整数，默认 `500`，范围 `100..5000`（超出范围返回 exit `2`）。支持测试注入 `io.watchSleep` / 时钟避免慢测。
  4. `--action-hash`（可选）：64 位小写 hex SHA-256；若提供但与库中 `record.actionHash` 不一致，立即 fail-closed 返回 exit `1`（`APPROVAL_HASH_MISMATCH`）。
  5. **作用域强绑定（防跨项目/跨 worktree 串用）**：
     - 每次轮询先通过 `resolveBoundScope()`（或锁定初始绑定并复核当前工作树 `projectId`/`scopeId` 未漂移）；
     - 校验 `record.projectId === bound.projectId`；若 `record.scopeId !== null`，必须满足 `record.scopeId === bound.scopeId`，否则 fail-closed 返回 exit `1`（`APPROVAL_SCOPE_MISMATCH`）。
  6. **严格只读短轮询**：
     - 每次轮询打开只读连接 `openNodeSqliteAdapter(bound.dbPath, { readOnly: true })` 查询并立即 `db.close()`，绝不跨休眠持有连接、快照或写锁；
     - 严禁调用 `runMigrations()` 或执行任何写语句；
     - 对 `effectiveState` 进行统一判断（不得直接读裸 `state` 列绕过只读过期投影，`src/core/db/approval-repo.ts:180-197`）。
- **确定性退出码契约**：
  | Exit Code | `waitOutcome` | 含义与行为 |
  | :---: | :--- | :--- |
  | `0` | `"completed"` | 确认 `effectiveState === "consumed"` 且校验通过的 `execution` 已从 `approval.consumed` 事件提取 |
  | `1` | `"error"` | 票据不存在、作用域/哈希不匹配、DB/绑定错误、或 `consumed` 状态下无法核验 `execution` 证据 |
  | `2` | — | CLI 参数非法（非 `apr_` ID、越界超时/间隔、空值 flag 等） |
  | `3` | `"timeout"` | 到达 `--timeout-sec` 仍为 `pending`；明确提示票据仍在 TTL 内待批（超时 ≠ 撤销），绝不重发写入 |
  | `4` | `"rejected"` | `effectiveState === "rejected"` |
  | `5` | `"expired"` | `effectiveState === "expired"` |
- **`--json` 输出契约（脱敏、不回传原始 `payload_json`）**：
  ```json
  {
    "schemaVersion": 1,
    "requestId": "apr_...",
    "action": "task.set_policy.acceptance_command",
    "actionHash": "<64-hex>",
    "scopeId": "scope_...",
    "effectiveState": "consumed",
    "waitOutcome": "completed",
    "execution": {
      "kind": "task_policy",
      "entityId": "TASK-123",
      "revision": 4
    }
  }
  ```
  - 文本与 JSON 输出均经过 `sanitizeTerminalInline` / `stringifySafeJson`（转义控制符与 Bidi 字符），永不输出敏感载荷或凭据。

---

### 模块 C：`ac ui` 多项目待批导航微调（严格只读 GET + 零持久化凭证）
- **涉及文件**：`src/ui/server.ts`、`src/ui/html.ts`
- **改动要求**：
  1. `src/ui/server.ts`：
     - `UiProjectSummary`（`src/ui/server.ts:52-74`）新增 `readonly pendingApprovalCount: number`；
     - 在 `/api/projects` 只读聚合构建逻辑中，复用只读 `listApprovalRequests(projectId, { all: false, now })` 统计 `effectiveState === "pending"` 的条数；对 pre-v9 库安全返回 `0`（零写入、零迁移）。
  2. `src/ui/html.ts`：
     - 在顶部栏增加跨项目总待批计数徽标（`Total Pending Approvals: N`）与“跳转下一待批项目”快捷按钮（当 `N > 0` 时高亮，点击切换至首个 `pendingApprovalCount > 0` 的项目并滚动到审批队列区）；
     - 在左侧项目列表每个项目项上显示待批徽标（仅 `pendingApprovalCount > 0` 时展示）；
     - 所有动态文本继续严格通过 `textContent` 渲染（绝不使用 `innerHTML`）；绝不触碰 `sessionToken` / `approvalSecret` 内存态机制。

---

### 模块 D：`PROTECTED_PATH_RES` 精准补盲（纯收紧，防验收前配置稀释）
- **涉及文件**：`src/core/verify/policy.ts:507-552`
- **改动要求**：
  - 在 `PROTECTED_PATH_RES` 中新增高确定性测试/构建配置规则（支持根级与嵌套包目录）：
    - Go 测试文件：`/(?:^|\/)[^/]+_test\.go$/i`
    - Python pytest 根/子目录夹具：`/(?:^|\/)conftest\.py$/i`
    - Vite 配置（Vitest 无独立配置时直接读取）：`/(?:^|\/)vite\.config\.[^/]+$/i`
    - Monorepo 任务编排配置：`/(?:^|\/)(?:turbo|nx)\.json$/i`
  - **显式排除**：不加入 `scripts/**` 等宽泛目录规则，保证业务脚本改动不受误伤。
  - 验证：现有 252+ 单测、6/6 evals 及 `evals/agent-bench` 夹具全部零误报通过。

---

## 三、最小可复现验收标准（DoD）与测试矩阵

新增专项测试文件（如 `test/v161-approval-wait-and-policy.test.ts`），所有用例在隔离临时 Git 仓库与独立 `AGENTCARRY_HOME` 下执行：

### 1. 正面功能测试（P01–P12）
- **P01**：非交互提交合法验收政策 → 产生 1 条 `pending` 票据、非零退出、`stderr` 同时含 `code=` 与 `request_id=apr_...`，业务记录未变。
- **P02**：`ac approvals wait <requestId> --timeout-sec 10 --json` 等待期间，另一进程以人类 TTY 批准 → 等待进程返回 exit `0`、`waitOutcome="completed"`、`effectiveState="consumed"` 且 `execution` 返回精确 `{ kind, entityId, revision }`。
- **P03**：先通过 `ac ui --enable-approvals` 批准、再调用 `ac approvals wait <requestId> --json` → 立即返回 exit `0` 与同一 `execution`，零重复执行。
- **P04**：中断前次等待后，新进程在原绑定工作树凭同一 `<requestId>` 调用 `ac approvals wait` → 正确恢复同一 `consumed` 结果。
- **P05**：人类拒绝票据 → `ac approvals wait` 返回 exit `4`、`waitOutcome="rejected"`、业务状态未变。
- **P06**：票据自然过期（受控时钟或短 TTL 夹具）→ `ac approvals wait` 返回 exit `5`、`waitOutcome="expired"`，查询后 SQLite `state` 列与 `audit_events` 行数均零写入变化。
- **P07**：票据仍在 TTL 内但 `--timeout-sec` 到期 → 返回 exit `3`、`waitOutcome="timeout"`、`effectiveState="pending"`，票据未被撤销。
- **P08**：`ac approvals show <requestId> --json` 在 `consumed` 态返回脱敏 `execution`，未消费态返回 `execution: null`。
- **P09**：`ac ui` 只读 `/api/projects` 返回精确 `pendingApprovalCount`（含多项目并发 pending 及 pre-v9 旧库返回 `0`），HTML 渲染含跨项目总待批导航且零持久化凭证。
- **P10**：`PROTECTED_PATH_RES` 准确识别根级与嵌套路径下的 `foo_test.go`、`conftest.py`、`vite.config.ts`、`turbo.json`、`nx.json`，并放行普通 `scripts/helper.mjs` 与 `src/app.ts`。
- **P11**：政策批准并通过 `ac approvals wait` 拿到结果后，仍须运行真实 `ac verify` + `ac task done` 才能关闭任务。
- **P12**：全套回归通过：`npm run typecheck`、`npm test`、`npm run evals`、`npm run test:eval-gates`、`ac doctor --strict`。

### 2. 红队负面测试（N01–N12）
- **N01**：向 `ac approvals wait` 传入 6 位短码而非 `apr_...` → exit `2` 拒绝。
- **N02**：`--timeout-sec 61` / `0` / `-1` / 非数字或 `--interval-ms 50` / `6000` → exit `2` 拒绝。
- **N03**：传入错误 `--action-hash` → exit `1`（`APPROVAL_HASH_MISMATCH`）。
- **N04**：跨项目或跨 worktree/分支调用 `ac approvals wait <requestId>` → exit `1`（`APPROVAL_SCOPE_MISMATCH` / `APPROVAL_NOT_FOUND`），绝不跨作用域读取结果。
- **N05**：模拟 `approval_requests.state='consumed'` 但篡改/缺失 `approval.consumed` 审计事件或 `actionHash` 不一致 → `ac approvals wait` fail-closed 返回 exit `1`，绝不返回 exit `0`。
- **N06**：两张历史/新建票据使用相同短码时，凭完整 `requestId` 等待严格对应原始实例，不混淆。
- **N07**：4 类同步高危动作（`allow_dirty_protected_paths`、`setup.*.global`、`restore.force`）在非交互下继续全部拒绝且不入队。
- **N08**：被篡改的 `foo_test.go` / `conftest.py` / `vite.config.ts` / `turbo.json` / `nx.json`（脏改动或基线后提交）均触发 `PROTECTED_PATH_DIRTY` / `PROTECTED_PATH_COMMITTED` fail-closed。
- **N09**：含秘密模式的票据在 `ac approvals wait` / `show` 的错误与 JSON 输出中零明文回显。
- **N10**：只读等待验证前后比较 SQLite `audit_events` 总行数与 `approval_requests` 原始 `state` 列，确保零逻辑写入。
- **N11**：验证 `SCHEMA_VERSION === 10`、`ALLOWED_MANIFEST_KEYS` 集合不变、MCP 工具数 `=== 7`、`ac prime` `staticPrefixSha256` 与基线逐字节一致。
- **N12**：`ac backup` → `ac restore` 在 Schema v10 上往返正常，且无新增常驻服务/监听端口/原生依赖。

---

## 四、实施顺序与评审门槛

1. **Step 1（`2027-01-04` 发完 `v1.6.0` 后启动）**：先落地模块 D（`PROTECTED_PATH_RES` 补盲）与模块 B（`getConsumedApprovalExecution` + 回执增强 + `ac approvals wait`）及核心单测。
2. **Step 2**：落地模块 C（`ac ui` `pendingApprovalCount` + 多项目待批导航）与模块 A（`S0` 双语文档/Skill/Help 纠偏）。
3. **Step 3（`PROC-01` 必审门禁）**：全量验证通过后，触发 2 份独立只读代码复核（重点审计 `ac approvals wait` 只读性/退出码/作用域隔离、`approval.consumed` 证据校验与 `PROTECTED_PATH_RES` 零误伤），收口后提交并通过 `ac verify APPROVAL-WAIT-01` + `ac task done` 关单。
