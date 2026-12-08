# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 02:06 (+08:00)
- **Stage**: **方案 A Step 1–2 完成：Antigravity (`agy 1.5.26`) & Cursor (`cursor-agent 2026.12.04`) 实机跨宿主签收通过 + 4 宿主 `verified: true`（60/60 全绿）**
- **Branch / Commit**: `main`（基于已推送的 `f740ebb`，当前工作树含生态实机签收报告、能力矩阵更新、单测与文档同步，待确认提交与推进 v1.0 发布）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已完成 M1（AgentCarry Dogfooding）、M2（`网安`、`shiftgate` 接入并推送，`~/Projects/_control` 保持观察期不动）及 `ac ui` 默认端口改 `47890` + 自动 `EADDRINUSE` 回退（`f740ebb`）。
2. 完成 **方案 A Step 1（生态宿主实机签收）**：在隔离沙箱完成 **Google Antigravity (`agy 1.5.26`) ↔ Cursor (`cursor-agent 2026.12.04-3564be9`)** 零手工粘贴跨宿主接班（2/2 任务 `done`、5/5 单测通过、16 条只追加审计事件、Antigravity 7/7 MCP 工具全部实机调用成功、Cursor `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` 自动生效、L1 提案保持 `proposed` 未自提权），归档于 `docs/reviews/2026-12-09-ecosystem-live-signoff.md`，临时沙箱已清理。
3. 完成 **方案 A Step 2（能力矩阵与文档同步）**：`src/adapters/index.ts` 将 `antigravity` 与 `cursor` 升级为 `verified: true`（`gemini-cli` 诚实保持 `verified: false`），同步 `test/ecosystem-adapters-evals.test.ts`、`README.md`、`项目摘要.md` 与 `HANDOFF.md`。

## 最近验证
- `npm run typecheck && npm test && npm run evals` → exit 0（**60/60 全绿**，11 suites，0 fail，`evals` 6/6 PASS）
- `ac doctor --workspace <workspace-root>` → `errors=0, warnings=0`
- `UNVERIFIED`：独立开源 `@google/gemini-cli` 二进制（本机未安装）、真实 TTY 键入 `APPROVE`、Windows `cmd.exe` 分支、实际公网 `npm publish`。

## 当前约束与待确认项
- **待确认**：确认提交并推送本次生态签收与文档同步改动，随后决定是否直接将版本从 `1.0.0-rc.1` 升至 `1.0.0` 并创建 GitHub Release（以及是否执行 `npm publish`）。

## 下一步第一动作（Next First Action）
用户确认后提交/推送本次改动，随即执行方案 A Step 3（`AC-013` v1.0 正式发布）。
