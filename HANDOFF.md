# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 00:18 (+08:00)
- **Stage**: **Phase 1（`AC-001`~`AC-008`）全部正式结案** — `AC-008` Claude Code `2.1.339` ↔ Codex CLI `0.174.0` 实机跨宿主签收全绿（**47/47 单测全绿**）
- **Branch / Commit**: `main`（本地领先 `origin/main` 1 个提交 `8c2e818`；当前工作树含 `AC-008` 实机签收收口改动，待用户确认提交与推送）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已本地提交 `8c2e818`（Phase 2 前置模块拆分 `state-store.ts`/`cli/index.ts` + L1 项目预算防自锁 + 冻结 `boundScope` 透传 + `v0.1b` 双盲复审 R1–R6/G1–G3 全量闭环）。
2. 完成 **`AC-008` 实机跨宿主签收**（完全隔离沙箱仓 `ledger-kit` + 独立 `AGENTCARRY_HOME`，零污染 `~/.claude`/`~/.codex`/`~/.agentcarry`）：
   - **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`** 完成 **3 次真实跨宿主往返切换**、**5/5 真实开发任务（`T1–T5` 全部 `rev=4 done`、26/26 单测全绿）**，零手工复制粘贴上下文。
   - 实测指标：**首步正确率 4/4（100%）**、**人工纠错 0 次**；Claude `SessionStart` Hook 实测触发 2/2（`2488B`/`2518B`）；双宿主均实测连接并调用 `ac mcp`（Claude 6 工具、Codex 4 工具，含 `T4` L1 规则提案精准落入 `proposed`/`L2_AGENT_DERIVED`）。
   - 已归档 `docs/reviews/2026-12-09-ac008-live-signoff.md`，更新 `src/adapters/index.ts`（`claude-code`/`codex-cli` 均置 `verified: true`）并关闭 `TASKS.md` 中 `AC-008` `[x]`。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**47/47 全绿**，7 suites，0 fail）
- 实机跨宿主签收（`Claude Code 2.1.339` ↔ `Codex CLI 0.174.0`）：5/5 任务 `done`，26/26 沙箱单测全绿，34 条只追加审计事件完整落盘
- `UNVERIFIED`：真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 分支与非 Linux `/proc/self/fd` 回退路径。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：阶段体检仅出中性工程表述任务卡交用户手动派单 Codex/GLM。
- **待确认**：确认提交本次 `AC-008` 签收收口改动并推送 `main` 至 `origin/main`；确认 Phase 2 优先启动 **`AC-009`（`ac hibernate/wake`）** 还是 **`AC-011`（`ac doctor`/`distill`/`import`）**。

## 下一步第一动作（Next First Action）
用户确认后提交/推送 `AC-008` 实机签收收口变更，随后启动 Phase 2（`AC-009` 或 `AC-011`）。
