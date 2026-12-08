# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 03:11 (+08:00)
- **Stage**: **`AC-013` 结案：`v1.0.1` 定版、GitHub Release 与 About/Topics/Homepage 同步完成（61/61 全绿，`evals` 6/6 PASS，真实内核 PTY `APPROVE` 已验证）**
- **Branch / Commit**: `main`（`v1.0.1`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. `@agentcarry/cli@1.0.0` 已上线 npmjs 官方源（`bin: ac, agentcarry`）。
2. 完成两轮 Codex + GLM 双盲文档与实跑复核并 100% 收口：
   - 根治 `src/cli/shared.ts` 真实终端 `APPROVE` 交互审批 `EAGAIN` 静默失败缺陷（改用 `tty.isatty` + 独立阻塞 `/dev/tty` + `EAGAIN` 安全等待），新增真实内核 PTY 延迟键入自动化回归测试（`61/61 PASS`）。
   - 新增单一版本源 `src/version.ts`（`ac --version` / `MCP_SERVER_VERSION` / `AGENTCARRY_VERSION` 统一读取 `package.json`）。
   - 定稿独立双语 `README.md` 与 `README.zh-CN.md`、脱敏两份外链签收报告、同步 `package.json` keywords 与 `src/adapters/index.ts`。
3. 升版 **`1.0.1`**、推送 `main` 与 `v1.0.1` tag、发布 GitHub Release `v1.0.1`，并同步 GitHub About（75 chars）、npm Homepage 与 12 个 Topics。

## 最近验证
- `npm run typecheck && npm test && npm run evals` → exit 0（**61/61 全绿**，11 suites，含真实 PTY 回归，`evals` 6/6 PASS）
- `node ./dist/cli/index.js --version` → `1.0.1`
- 公开文档与外链签收报告隐私复扫 → `CLEAN: zero private or temp paths`
- `UNVERIFIED`：独立开源 `@google/gemini-cli` 二进制、macOS / Windows 平台。

## 当前约束与待确认项
- **待用户操作**：在终端运行 `npm publish` 将 `@agentcarry/cli@1.0.1` 推至 npmjs（同步 H1 修复、`1.0.1` 版本输出与新版中英 README）；在仓库切 `PUBLIC` 前确认是否保留或清理历史提交中的 `<local-home>` 路径。

## 下一步第一动作（Next First Action）
用户完成 `npm publish`（`1.0.1`）后按需将仓库切换为 `PUBLIC`，随后按方案 A 启动 v1.1（`[ECO-01]`）或 `AC-014`。
