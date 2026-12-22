# 实施任务卡（派单 DeepSeek）：v1.6.0 M1 审批体验重做（B2 异步票据队列 + Web 全量审批 + Linux 弹窗）

- **日期**：2026-12-23
- **前置基线**：`M0` 已完工验证（`180/180` 单测、`6/6` evals、`11/11 + 10/10` eval-gates、CodeQL + `npm audit` + `release.yml` 已落地）。
- **关联决策卡**：`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（决策 2：方案 B2 + 暂缓命令白名单预设）。
- **执行角色分工**：DeepSeek 负责按本卡完成代码实现、单测补齐与本地全量验证；完成后交回主脑做 diff 复核，并按 `PROC-01` 触发 2 份非作者模型只读双盲代码复核。
- **严禁事项**：
  - 严禁执行 `git commit` / `git push` 或修改全局宿主配置 / 升级本机全局 `ac`；
  - 严禁引入新生产依赖（保持仅 `@modelcontextprotocol/sdk`）；
  - 严禁破坏 `staticPrefixSha256` 静态前缀、严禁在 `ac prime` / `ac ui` GET 路径写入 SQLite（恪守 `mem_dec_readonly_secret`）；
  - 严禁把 `--global` 宿主写入纳入异步票据队列（`--global` 维持同步交互 TTY `[y/N]`）；
  - 严禁实现验收命令白名单预设（已拍板暂缓）；
  - 严禁任何子进程调用使用 `shell: true` 或拼接 Shell 命令字符串。

---

## 一、目标与核心痛点

彻底解决 **“Agent 在非 TTY 工具中调用 `--human-approved-policy` 直接报错中断，逼用户复制整条长命令切回终端重跑并手打 7 字母 `APPROVE`”** 的体验割裂：
1. **发起与批准解耦**：非 TTY 调用不再丢弃请求，而是写入一条 **5 分钟过期、绑定 `action_hash` 的 `pending` 审批票据**（退出码仍非 0，绝不静默生效），打印短码提示；
2. **三端共享同一待审队列**：
   - CLI：`ac approve <code>` / `ac approvals list|show|approve|reject|watch`（控制终端 `[y/N]`，默认拒绝）；
   - 本地 Web UI：`ac ui --enable-approvals` 废弃浏览器原生 `prompt("APPROVE")`，全量支持 **Task 策略（`task.add` / `task.set_policy`）+ Memory 审批**（差异对比卡 + 显式 **[Approve]/[Reject]** 按钮）；
   - Linux 桌面弹窗：用户端显式启动 `ac approvals watch --dialog`（`zenity` → `kdialog` 回退，无桌面/macOS/Win 自动回退终端 `[y/N]`，**默认焦点在 [拒绝]** 防回车误触）。

---

## 二、精确架构与代码改动清单

### 1. Schema v9 迁移与审批仓储（`src/core/db/`）
- **`src/core/db/migrations.ts`**：将 `SCHEMA_VERSION` 从 `8` 升级到 `9`，新增 `v9` 迁移（`v16_approval_requests_queue`）：
  - 新建 `approval_requests` 表，遵守 `DEC-03` 全部 Day 1 字段：
    - `request_id TEXT PRIMARY KEY`（如 `apr_<uuid>`）
    - `short_code TEXT NOT NULL`（6 位大写去混淆码，如 `7F3A9C`；仅需保证同项目 `pending` 态不冲突）
    - `workspace_id TEXT NOT NULL DEFAULT 'local-default'`
    - `project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT`
    - `scope_id TEXT`（项目级记忆可空，任务级必填）
    - `action TEXT NOT NULL`（严格白名单：`task.add.acceptance_command`、`task.set_policy.acceptance_command`、`memory.add.l1_active`、`memory.promote.l1_active`、`memory.promote.l2_scoped_active`、`memory.quarantine.l1_active`、`memory.revise.l1_active`、`memory.revise.l2_scoped_active`、`memory.confirm.review`、`memory.retire.active`）
    - `summary TEXT NOT NULL`
    - `details_json TEXT NOT NULL`（脱敏后的展示行数组）
    - `payload_json TEXT NOT NULL`（结构化执行参数，绝不存任意 Shell 拼串）
    - `action_hash TEXT NOT NULL`（对规范化 `{ projectId, scopeId, action, payloadJson }` 求 SHA-256）
    - `state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'consumed'))`
    - `revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)`
    - `schema_version INTEGER NOT NULL DEFAULT 9`
    - `content_hash TEXT NOT NULL`
    - `requested_by_actor_type TEXT NOT NULL`、`requested_by_actor_id TEXT NOT NULL`、`source_origin TEXT NOT NULL`
    - `resolved_by_actor_type TEXT`、`resolved_by_actor_id TEXT`、`resolved_via TEXT`、`resolution_note TEXT`
    - `created_at TEXT NOT NULL`、`expires_at TEXT NOT NULL`、`resolved_at TEXT`、`updated_at TEXT NOT NULL`
  - 索引：`idx_approval_requests_project_state ON approval_requests(project_id, state, expires_at)`。
  - **注意 `audit_events.entity_type` 约束**：参考 Schema v5 扩展 `'capsule'` 的做法，在 v9 同步将 `'approval'` 加入 `audit_events.entity_type` 的 `CHECK` 约束，并保留 `trg_audit_events_no_update` 与 `trg_audit_events_no_delete` 不可变触发器（若使用 12 步建表须设 `requiresForeignKeysOff: true` 并跑 `PRAGMA foreign_key_check`）。
  - **旧库兼容**：确保读取 v8 只读库（如 `ac ui` GET / `ac prime`）不会在只读路径触发写入或崩溃（不存在 `approval_requests` 表时返回空队列）。

- **新增 `src/core/db/approval-repo.ts` 并在 `src/core/db/state-store.ts` 暴露方法**：
  - `createApprovalRequest(...)`：
    - 写前强制执行 `secret-scanner`（严禁明文密钥落库或回显）；
    - 默认 TTL `300_000` ms（5 分钟，测试可覆盖但硬上限 ≤ 15 分钟）；
    - 同事务写入 `approval_requests` + `audit_events`（`approval.requested`）。
  - `listApprovalRequests(projectId, opts)` / `getApprovalRequest(projectId, idOrShortCode)`：
    - **严格只读**！不在读路径修改 `state = 'expired'`，仅在返回对象上计算 `effectiveState`（当 `state === 'pending' && now >= expires_at` 时返回 `'expired'`）。
  - `resolveApprovalRequest(...)`（支持批准并原子执行 / 拒绝）：
    - 在同一事务内执行 CAS 更新：`WHERE request_id = ? AND state = 'pending' AND revision = ? AND action_hash = ? AND expires_at > ?`；
    - 变更行数 !== 1 时按原因抛出明确错误（过期 `APPROVAL_EXPIRED`、已处理/并发竞争 `RevisionConflictError`、哈希不匹配 `APPROVAL_HASH_MISMATCH`）；
    - **并发双批保证**：两个进程/请求同时批准同一票据，最多 1 次成功，另 1 次必须失败且不产生二次副作用；
    - 批准执行时构造 `actor = { actorType: "human", actorId: "human:local" | "human:local-ui", sourceOrigin: ... }`，按 `action` 分发调用既有 `store` 方法（`createTask`、`updateTaskPolicy`、`addMemoryEntry`、`promoteMemoryEntry`、`quarantineMemoryEntry`、`reviseMemoryEntry`、`confirmMemoryEntry`、`retireMemoryEntry`），全部成功后同事务标记 `consumed` 并写 `audit_events`（`approval.approved` / `approval.consumed`）；若底层业务方法抛错（如任务 revision 漂移或 L1 满槽），整个事务回滚，不留半状态。

### 2. CLI 非 TTY 入队与 `ac approve` / `ac approvals` 命令（`src/cli/`）
- **改造非 TTY 路径**（`src/cli/shared.ts`、`src/cli/commands/workflow-commands.ts`、`src/cli/commands/memory-command.ts`）：
  - 当命令携带 `--human-approved-policy`、没有注入测试 `io.confirmHumanApproval` 且 `!isatty(0) || !isatty(2)` 时：
    - 调用 `createApprovalRequest(...)` 落盘 `pending` 票据；
    - 返回非 0 退出码（沿用既有非 0 约定，绝不静默成功）；
    - 输出脱敏后的明确提示：`PENDING_HUMAN_APPROVAL (code=<SHORT_CODE>, expires=5m): run "ac approve <SHORT_CODE>" in your terminal, "ac approvals watch --dialog", or approve in "ac ui --enable-approvals".`
  - 当处于真实交互 TTY 时，保留既有即时确认（并支持在 `ac approve` 中使用清晰的差异展示 + `[y/N]` 默认拒绝）。
- **新增命令模块 `src/cli/commands/approval-commands.ts` 并在 `src/cli/index.ts` 注册**：
  - `ac approve <codeOrId>`（`ac approvals approve <codeOrId>` 别名）：
    - **硬门槛**：必须运行在真实控制终端（`isatty(0) && isatty(2)`，POSIX 读 `/dev/tty`、Win 读 `fd 0`；测试可通过 `io.promptInteractiveLine` / `io.isInteractiveTty` 注入），非 TTY 必须 fail-closed 拒绝，绝不允许非交互进程自批；
    - 展示脱敏后的 `action`、`summary`、`details`、`action_hash` 前 12 位、剩余有效期，提示 `[y/N]`（空回车或非 `y`/`yes` 一律取消）；
    - 确认后原子执行并输出结果（含新建任务 ID / 新 revision）。
  - `ac approvals list [--all] [--json]`（严格只读）
  - `ac approvals show <codeOrId> [--json]`（严格只读）
  - `ac approvals reject <codeOrId> [--reason <text>]`（需交互 TTY 或显式确认，标记 `rejected`）
  - `ac approvals watch [--dialog] [--interval-ms <n>]`：
    - 必须运行在交互 TTY（非 TTY 立即拒绝退出，防 Agent 后台拉起）；
    - 轮询只读查询新 `pending` 票据（维护本会话已跳过集合避免死循环刷屏）；
    - 默认模式：终端展示卡片并问 `[y] Approve / [r] Reject / [s] Skip (default: Skip)`；
    - `--dialog` 模式（**Linux 优先：`zenity` → `kdialog`**；无 `DISPLAY`/`WAYLAND_DISPLAY`、找不到弹窗二进制或处于 macOS/Windows 时，打印单行回退提示并优雅降级到终端模式）：
      - **严守命令注入红线**：调用 `spawnSync("zenity", ["--question", "--no-markup", "--default-cancel", "--title", "AgentCarry Approval", "--text", sanitizedText, "--ok-label", "Approve", "--cancel-label", "Reject"], { shell: false, timeout: 60_000 })`（`kdialog` 同理，绝不拼接 shell 字符串）；
      - 退出码 `0` 才算批准，其他退出码/超时/信号一律视为取消/不批准。

### 3. 本地 Web UI 全量审批升级（`src/ui/server.ts` & `src/ui/html.ts`）
- **`src/ui/server.ts`**：
  - `GET /api/projects/:id` 在既有单一只读事务中顺带返回 `pendingApprovals`（计算有效状态，零写入；兼容旧 v8 库无表时返回 `[]`）。
  - 新增 opt-in 写路由（全部复用既有 `--enable-approvals`、`X-AgentCarry-Session`、带外 `X-AgentCarry-Approval-Secret`、严格 `Host`/`Origin` 校验）：
    - `POST /api/projects/:id/approvals/:requestId/approve`（校验 body `expectedRevision`、`actionHash`、`confirmed === true`；调用原子批准执行；过期/已处理/冲突返 `409`，校验失败返 `403`）；
    - `POST /api/projects/:id/approvals/:requestId/reject`（校验 `expectedRevision`、`actionHash`、可选 `reason`）。
  - 既有 `POST /api/projects/:id/memory/(promote|quarantine)`：接受 `body.confirmed === true` **或**兼容旧单测的 `body.confirmPhrase === "APPROVE"`，两者皆不满足时返 `403`。
- **`src/ui/html.ts`**：
  - **彻底删除所有 `prompt(...)` 调用**（原 L114 / L190 / L215 / L217 全部移除）；
  - 审批密钥输入改为顶部内联密码框 + 「Unlock Session」按钮（绝不由服务端注入 HTML，仅存页面内存）；
  - 新增 **Pending Approvals Queue** 区块（显示待审 Task 策略与 Memory 票据，展示 `short_code`、`action`、`summary`、`details`、`action_hash`、过期倒计时，提供 **[Approve & Execute]** 与 **[Reject]** 按钮，点击后弹出页面内联确认模态框且**默认焦点落在 [Cancel / Reject]**）；
  - 同步把现有 Memory 区块的 Promote / Quarantine 确认改为同样的页面内联确认模态框（支持输入拒绝/隔离原因，零原生 `prompt()`）。

---

## 三、必补测试与 DoD（验收门槛）

新增 `test/v160-m1-approval-queue.test.ts` 并保持全仓既有测试 0 回归，必须覆盖以下全部场景：
1. **Schema v8 → v9 迁移与旧库只读兼容**：v8 旧库升级至 v9 无损保留数据；`ac ui` GET / `ac prime` 在只读 v8 库上零报错、零写盘；`audit_events` 不可变触发器依然生效。
2. **非 TTY 入队与防自提权**：非交互调用 `ac task add --acceptance "npm test" --human-approved-policy` 与 `ac task set-policy`、L1 `memory promote` 均返回非 0 退出码、写入 `pending` 票据、业务表未生效；非交互调用 `ac approve <code>` 必须被拒绝（0 提权）。
3. **原子执行与防并发双批 / 过期 / 篡改**：
   - 交互 `ac approve <code>` 默认空回车拒绝；输入 `y` 后任务/记忆真正生效且票据变 `consumed`；
   - 过期票据批准返错且不生效；
   - 错误 `actionHash` / 过期 `expectedRevision` 批准被拒；
   - 并发双次批准最多 1 次成功，第 2 次返冲突且无二次副作用。
4. **写前密钥拦截**：含密钥的 `--acceptance` 或 `--body` 触发 `SECRET_DETECTED`，**绝不写入 `approval_requests`**。
5. **Web UI 安全回归（更新/扩展 `test/local-ui.test.ts` + 新测试）**：
   - `src/ui/html.ts` 渲染结果不含 `prompt(`；
   - `POST /api/projects/:id/approvals/:id/(approve|reject)` 在无令牌、错 `Host`/`Origin`、缺 `confirmed: true`、错 `actionHash`、过期、重放时 100% 拒绝；合法请求成功创建带 `acceptance_command` 的 Task 并更新策略；
   - `GET /api/projects/:id` 严格零写入。
6. **Linux `--dialog` 安全与降级测试**：通过可注入测试替身验证弹窗调用参数含 `--no-markup` 与 `--default-cancel`、`shell: false`、非 `0` 退出码绝不批准，以及无 GUI 环境变量时自动回退终端模式。
7. **全量本地验证必须全绿**：
   ```bash
   npm run typecheck && npm test && npm run evals && npm run test:eval-gates
   ```
   （特别确认 `staticPrefixSha256` 100% 稳定、`ac prime` 零写盘、`release-hygiene.test.ts` 全绿）。

---

## 四、交回主脑复核时的交付物
完成后请输出：
1. 修改/新增文件清单与关键设计说明；
2. 上述全量验证命令的实测通过结果（脱敏）；
3. 已知边界或未决疑点（如有），由主脑复核 diff 后再安排双盲代码审计。
