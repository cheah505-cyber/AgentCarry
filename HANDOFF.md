# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-14 15:50 (+08:00)
- **Stage**: **`@agentcarry/cli@1.3.1` 双端正式发布（3-OS CI 全绿）；`[WS-MIGRATE-01]` 与 `V14-STATS-AUDIT` / `V14-L2-SCALE` / `ac task set-policy` 全量闭环**
- **Branch / Commit**: `main`（tag `v1.3.1` @ `9d457f4`，功能合入 `3429132`）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-14 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **`@agentcarry/cli@1.3.1` 功能闭环与 6 轮双盲审计终审 `PASS`（`docs/reviews/2026-12-14-v1.4.0-code-audit-card.md`）**：
   - **WP-1（`V14-STATS-AUDIT`）**：全路径 `VerificationGateError` 原子落盘脱敏 `task.complete_rejected` 审计事件；新增只读 `ac stats [--all-scopes] [--days <n>] [--json]`（单快照 `BEGIN DEFERRED ... ROLLBACK`、兼容 pre-v6/pre-v4 只读库、项目共享 `active` L4 L1/L2 对齐 `ac prime`、非 active 状态按 `scope_id` 隔离）；CLI 与 MCP 通过白名单 `extractControlledAuditDetails` 仅暴露受控 `auditRecorded` / `auditFailureReason`，`GIT_INDEX_FLAGGED_PATHS` 三渠道零路径泄露。
   - **WP-2（`V14-L2-SCALE`）**：`compareScopedL2Candidates` 改用纯语义码点排序替代随机 UUID tie-breaker，保持 `staticPrefixSha256` 字节零漂移并通过 64 槽缩放回归。
   - **WP-3（`ac task set-policy`）**：保持 `updateTask` 严格仅改元数据，新增独立人类 TTY 审批入口 `ac task set-policy`（审批前密钥/命令/scope 预检、审批后 5 项 scope 重验、仓储事务级 `approvalRevision` 锁且不破坏既有 `idempotencyKey` 重放、与 `task add` 共享 `parseRetryPolicyFlags`）。
   - **安全与卫生收口**：CLI 与 MCP 共享 `sanitizeSafeErrorMessage`，`parseVerificationEvidenceStrict` 强制 POSIX 信号白名单与非 NULL 证据优先校验，MCP 枚举收敛为单一事实来源常量。
2. **多平台巡检与工作区收编（`[WS-MIGRATE-01]`）**：
   - X 发布并置顶 `v1.3.0` 2 贴线程、完成 2 条无外链价值回复并将每日 X 引流并入 `docs/launch/monitor-targets.json`（按用户要求移除 Show HN 与 V2EX 发帖渠道）。
   - 完成兄弟仓 `shiftgate` 与 `网安` 解耦接入 `ac`，确认遗留控制仓远端 `0/0` 归档后移除本地控制目录，全工作区 3 仓由 `ac doctor --workspace` 统一巡检通过 `0/0/0`。
3. **`v1.3.1` 双端正式上线**：
   - `npm view @agentcarry/cli version` → `1.3.1`；本机全局 `ac --version` → `1.3.1`；
   - GitHub Release `v1.3.1`：`https://github.com/cheah505-cyber/AgentCarry/releases/tag/v1.3.1`；
   - **3-OS GitHub Actions CI（`3429132` `#49236602830` & `9d457f4` `#49237108429`）**：`ubuntu-latest` / `macos-latest` / `windows-latest`（Node 24）**全部 PASS**。

## 最近验证
- `npm view @agentcarry/cli version` → `1.3.1`；本机 `ac --version` → `1.3.1`
- **3-OS GitHub Actions CI（`#49236602830` / `#49237108429`）**：`ubuntu-latest` / `macos-latest` / `windows-latest` **全部 PASS**
- `npm run typecheck && npm run build` → exit 0
- `npm test` → exit 0（**93/93 PASS**，14 suites，0 fail / 0 skipped，含真实 stdio MCP 客户端与 `SELECT *` 全列审计扫描）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀哈希一致）
- `npm run demo` → exit 0（All 5 Scenes Verified Live）
- `ac doctor --workspace` → exit 0（全工作区 3 仓 `0 error / 0 warn / 0 info`）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 公开仓库提交严守零本机路径纪律（不写入用户主目录绝对路径或私有控制目录路径）。
- 零 Schema 迁移（保持 Schema v7）、零 `project.toml` 未知新键、严守 `DEC-02`/`DEC-04`/`DEC-06`。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 按 [monitor-targets.json](docs/launch/monitor-targets.json) 执行每日多平台巡检与 X 痛点帖 2–3 条无外链价值回复引流（2026-12-16 复查 Reddit `r/ClaudeAI` `1yh3fbt` 审核状态）。
2. 在三仓日常使用中继续推进 `[DOGFOOD-14D]`，定期用 `ac stats` 观察真实通过率与拒绝原因分布。
3. 下个可选功能切入点：将只读 `getScopedStats` 统计面板接入 `ac ui` 本地仪表盘（零 Schema 迁移）。
