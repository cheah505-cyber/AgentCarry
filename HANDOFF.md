# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 00:42 (+08:00)
- **Stage**: **Phase 2 起步完成 `AC-009`**（`ac hibernate / ac wake` 冷启动休眠胶囊 + 跨 worktree 陈旧导出检测 + 多项目零串味验证，**50/50 全绿**）
- **Branch / Commit**: `main`（本地领先 `origin/main` 2 个提交 `8c2e818`、`03669fe`；当前工作树含 `AC-009` 改动，待确认提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已本地提交 `03669fe`（`AC-008` Claude Code `2.1.339` ↔ Codex CLI `0.174.0` 实机跨宿主签收闭环，能力矩阵均置 `verified: true`）并清理临时沙箱。
2. 完成 **`AC-009` 项目级 `ac hibernate / ac wake` 冷启动休眠胶囊与跨 worktree 陈旧导出检测**：
   - **Migration v5（`SCHEMA_VERSION = 5`）**：扩展 `audit_events.entity_type` 支持 `'capsule'`，新建 `capsules` 表与 `idx_capsules_one_active_per_project` 唯一部分索引。
   - **仓储与安全（`src/core/db/capsule-repo.ts`）**：实现 `hibernateProject` / `wakeProject` / `getActiveCapsule` / `getLatestCapsule` / `listCapsules`；全字段写前密钥扫描零明文落盘、幂等重放、乐观锁、重复休眠旧胶囊标 `superseded`（不静默覆盖）。
   - **跨 Worktree 陈旧导出检测（`src/core/prime/export-index.ts`）**：新增只读 `inspectStaleProjectIndexExports`，遍历项目全量注册 worktree，检出 `SOURCE_REV_STALE` / `CONTENT_DRIFT` / `SCOPE_MISMATCH` / `manual_edit_conflict` 且绝不覆写磁盘文件。
   - **工作流与 CLI（`src/core/capsule/workflow.ts` + `src/cli/commands/capsule-commands.ts`）**：落地 `ac hibernate` / `ac wake`，采样 Git HEAD/分支/脏文件数，唤醒时输出漂移告警 + 跨 worktree 陈旧导出告警 + 自动编译最新 `ac prime` 上下文。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**50/50 全绿**，8 suites，0 fail，含 `AC-009` 3 组专项回归：v4→v5 升级与密钥拦截、双 worktree 陈旧导出与 Git 漂移、双项目 CLI 零串味）
- `UNVERIFIED`：真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 分支与非 Linux `/proc/self/fd` 回退路径。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：阶段体检仅出中性工程表述任务卡交用户手动派单 Codex/GLM。
- **待确认**：确认提交 `AC-009`（及是否一并推送 `main` 至 `origin/main`），随后启动 **`AC-011`（`ac doctor` / `distill` / `import`）**。

## 下一步第一动作（Next First Action）
用户确认提交后，启动 `AC-011`（`ac doctor` 吸收 ShiftGate `SG-DOC-01..06` 与 `_control` 3 项工作区护栏 + `ac distill` + `ac import`）。
