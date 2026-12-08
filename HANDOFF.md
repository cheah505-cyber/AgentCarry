# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-08 22:35 (+08:00)
- **Stage**: `v0.1b` 复审 R1–R6 全部闭环 + Phase 2 前置模块拆分与架构加固完成（未提交，**47/47 全绿**）
- **Branch / Commit**: `main`（基于已推送的 `5d7a467`，工作树含 Phase 2 前置拆分 + R1–R6 闭环修复，待用户确认提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已将 `v0.1a` + `v0.1b`（`484c5c4`, `5d7a467`）推送至 `origin/main`，并更新 `docs/reviews/TEMPLATE-stage-audit-card.md` 固化 `cyber_policy` 中性工程表述纪律。
2. 完成 **Phase 2 前置模块拆分与 2 项审计预警架构加固**（零公开 API 破坏）：
   - **DB 领域拆分**：`src/core/db/state-store.ts`（3,647 → 189 行门面）拆为 `errors/types/store-helpers/audit-repo/project-repo/task-repo/handoff-repo/memory-repo`。
   - **CLI 命令拆分**：`src/cli/index.ts`（2,331 → 138 行路由）拆为 `shared.ts` + `commands/{core,workflow,memory,adapter}-command(s).ts`。
   - **L1 项目预算联动防自锁**（`L1_PROJECT_BUDGET_EXCEEDED`）+ **冻结 `BoundScopeResolution` 句柄透传**（消除 MCP 二次解析窗口）。
3. 完成 **双盲复审（`gpt-6.1` `BLOCK` + `GLM` `PASS WITH MINOR FIXES`）全部残余项 R1–R6 & G1–G3 闭环修复**（归档至 `docs/reviews/2026-12-08-v01b-audit.md` 第五节）：
   - **R1/R2**：`StoreCore.appendEvent` 全列零明文密钥兜底 + `sanitizeBlockedEntityId` + `promoteMemoryEntry` 扫描前置 + 补齐 `entryId`/`taskId`/`acceptanceCommand`/`claimTask`/`handoffId` 密钥扫描。
   - **R3/R4/R5 + G2/G3**：`write-gate.ts` 补齐 NFKC + `\p{Cf}`/`U+00AD`/Bidi 剥离 + CJK 紧缩视图 + 中文 16 字修饰区间 + 动名词变位 + 双重否定拦截 + 紧缩引用引入 + 全角来源冒号降级 + 引号内紧邻否定词放行正常防御文档。
   - **R6 + G1**：CLI `memory add` 展示 `content_hash`，`memory quarantine` 展示 `origin_why`/`anchors`/`trigger_cond`；`ac adapter codex-config`/`claude-config` 补 `try/catch` 统一返回退出码 `2`。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**47/47 全绿**，7 suites，0 fail，含 R1–R6 全部反例、L1 预算联动、不可变句柄透传）
- 全部 10 组 CLI `--help` 探针 → exit 0
- `UNVERIFIED`：`AC-008` 真实 Claude Code + Codex 实机跨宿主 5 任务签收（本机未装 `claude`，能力矩阵 `verified: false`）；真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 分支。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：阶段体检仅出中性工程表述任务卡交用户手动派单 Codex/GLM。
- **待确认**：确认提交并推送本次合包改动（Phase 2 前置拆分 + `v0.1b` 复审 R1–R6 闭环），并确认下一任务优先启动 `AC-009`（`ac hibernate/wake`）还是 `AC-011`（`ac doctor`）。

## 下一步第一动作（Next First Action）
用户确认后提交/推送本次收口变更，随后按优先级启动 `AC-009` 休眠唤醒胶囊或 `AC-011` `ac doctor`。
