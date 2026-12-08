# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 00:52 (+08:00)
- **Stage**: **Phase 2 完成 `AC-009` + `AC-011`**（`ac doctor` 含 `SG-DOC-01..06` 与 `_control` 工作区 3 项护栏 + `ac distill` + `ac import`，**54/54 全绿**）
- **Branch / Commit**: `main`（`6a81d48` 已推送至 `origin/main` `0/0` 同步；当前工作树含 `AC-011` 改动，待确认提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已提交 `AC-009`（`6a81d48`）并推送至 `origin/main`（`5d7a467..6a81d48`）。
2. 完成 **`AC-011`（`ac doctor` / `ac distill` / `ac import`）**：
   - **`ac doctor`（`src/core/doctor/doctor.ts`）**：全只读体检，覆盖单仓 6 类规则 `DOC-01..06`（L0 专名串味、双入口/父目录上浮、多锁文件冲突且服从 `packageManager` 声明降噪、核心文档死链/越界链、跨 worktree 陈旧导出与隔离项、文档膨胀与静态密钥扫描），以及 `--workspace <dir>` 覆盖原 `~/Projects/_control` 的 3 项工作区护栏（`WS-01` 跨仓脏树、`WS-02` 远端 `0/0` 同步、`WS-03` L0 兄弟仓专名串味）。
   - **`ac distill` & `ac import`（`src/core/memory/distill-import.ts`）**：从不可变已验证任务/胶囊提炼或从 `CLAUDE.md`/`AGENTS.md` 按节提取规则，附带 `task:`/`commit:`/`file:<path>:<line>` 结构化锚点，**强制 `proposeOnly: true` 落入 `proposed` 候选收件箱**（支持 `--dry-run` 与标题去重，全量过写前密钥拦截与 MemoryTrap 隔离）。
   - **CLI 接入（`src/cli/commands/governance-commands.ts` & `src/cli/index.ts`）**：落地 `ac doctor` / `ac distill` / `ac import`。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**54/54 全绿**，9 suites，0 fail）
- `UNVERIFIED`：真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 分支与非 Linux `/proc/self/fd` 回退路径。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：阶段体检仅出中性工程表述任务卡交用户手动派单 Codex/GLM。
- **待确认**：确认提交/推送 `AC-011`；以及下一步优先启动 **`AC-010`（轻量本地 Web 控制台 `ac ui`）**、**`AC-012`（Cursor/Antigravity/Gemini CLI 适配 + `evals/`）**，还是先对 `~/Projects/` 出正式迁移接管任务卡（现已零退化覆盖 `_control` 3 项护栏）。

## 下一步第一动作（Next First Action）
用户确认提交/推送 `AC-011` 后，按优先级启动 `AC-010`（`ac ui`）或 `~/Projects/` 工作区接管。
