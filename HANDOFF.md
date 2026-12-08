# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 01:02 (+08:00)
- **Stage**: **Phase 2 完成 `AC-009` + `AC-010` + `AC-011`**（休眠唤醒 + 轻量本地 Web 控制台 `ac ui` + `ac doctor`/`distill`/`import`，**55/55 全绿**）
- **Branch / Commit**: `main`（`0f544a4` 已推送至 `origin/main` `0/0` 同步；当前工作树含 `AC-010` 改动，待确认提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已提交 `AC-011`（`0f544a4`）并推送至 `origin/main`（`6a81d48..0f544a4`）。
2. 完成 **`AC-010` 轻量本地 Web 控制台（`ac ui`）**（零额外前端依赖，基于 Node 24 原生 `node:http`）：
   - **服务端与安全防线（`src/ui/server.ts`）**：强制仅监听 `127.0.0.1`、严格校验 `Host` 头防 DNS Rebinding、256-bit 每会话随机 `X-AgentCarry-Token` 常量时间比对 + `Origin` 校验防 CSRF、64 KiB JSON 请求体上限、`projectId` 路径穿越拦截。
   - **内联仪表盘（`src/ui/html.ts`）**：多项目总控列表、单仓 `ac doctor` 健康快照、L1 提案收件箱与隔离区、休眠胶囊与最近 50 条只追加审计事件视图，全程使用 DOM `textContent` 防 XSS。
   - **通道无关审批与回滚**：`POST /api/projects/:id/memory/{promote,quarantine}` 强制精确 `confirmPhrase === "APPROVE"` + `expectedRevision` + `expectedContentHash` 快照锁，以 `human:web-ui` 身份落盘并留只追加审计记录。
   - **CLI 入口（`src/cli/commands/ui-command.ts` & `src/cli/index.ts`）**：落地 `ac ui [--port <n>] [--home <path>] [--cwd <path>]`。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**55/55 全绿**，10 suites，0 fail，含 `AC-010` 全量 HTTP 安全边界、快照锁晋升与隔离回滚集成测试）
- `UNVERIFIED`：真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 分支与非 Linux `/proc/self/fd` 回退路径。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：阶段体检仅出中性工程表述任务卡交用户手动派单 Codex/GLM。
- **待确认**：确认提交/推送 `AC-010`；以及下一步优先启动 **`AC-012`（Cursor / Antigravity / Gemini CLI 适配 + `evals/` 基准）** 还是先对 **Phase 2（`AC-009` + `AC-010` + `AC-011`）出中性表述双盲复核任务卡**。

## 下一步第一动作（Next First Action）
用户确认提交/推送 `AC-010` 后，按优先级推进 `AC-012` 或生成 Phase 2 双盲复核任务卡。
