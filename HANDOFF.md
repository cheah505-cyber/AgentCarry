# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 01:36 (+08:00)
- **Stage**: **方案 B 阶段 M1（本仓 Dogfooding）完成 + Phase 3 `AC-013` 开源 v1.0 发布资产准备就绪**（**59/59 全绿 + `evals` 6/6 PASS + `npm pack --dry-run` 通过**）
- **Branch / Commit**: `main`（基于已推送的 `1e6969f`，当前工作树含 `.agentcarry/` 本仓 Dogfooding 与 `AC-013` 发布准备改动，待确认提交与推送）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已提交并推送 Phase 2 双盲复核全量收口（`1e6969f`，`0/0` 同步）。
2. 完成 **方案 B 阶段 M1（本仓 Dogfooding）**：在 `<repo-root>` 执行 `ac init --slug agentcarry` 与 `ac export-index`（项目 `ac_proj_000dee6c175949a88d86da166dae2432`），实测 `ac prime`、`ac import --dry-run`（提取 4 条规则）与 `ac doctor --workspace <workspace-root>`（`initialized=true, errors=0`）全通；外部兄弟仓与 `_control` 零触碰。
3. 完成 **Phase 3 `AC-013` 开源发布资产准备**：新增 MIT `LICENSE`、完善开源级 `README.md`（17 个 CLI 命令、诚实能力矩阵、实机签收证据与公平口径基准）、更新 `package.json`（`1.0.0-rc.1`、`files` 含 `LICENSE`/`evals/run-benchmarks.mjs`、`build` 自动 `chmod 0755 dist/cli/index.js`），并实测 `npm pack --dry-run`。

## 最近验证
- `npm run typecheck && npm test && npm run evals` → exit 0（**59/59 全绿**，11 suites，0 fail，`evals` 6/6 PASS）
- `npm pack --dry-run` → exit 0（包内含 `dist/`、`evals/run-benchmarks.mjs`、`LICENSE`、`README.md`，`dist/cli/index.js` 具可执行权限）
- `UNVERIFIED`：Cursor / Antigravity / Gemini CLI 实机二进制、真实 TTY 键入 `APPROVE`、Windows `cmd.exe` 分支、实际公网 `npm publish`。

## 当前约束与待确认项
- **待确认**：确认提交并推送本次 M1 Dogfooding + `AC-013` 发布准备改动；随后按需逐仓推进 **方案 B 阶段 M2（兄弟仓接入）** 或完成 `AC-013` 公开 Release / 启动 **`AC-014`（AgentCarry Pro E2EE Sync）**。

## 下一步第一动作（Next First Action）
用户确认提交/推送本次改动后，按需启动方案 B 阶段 M2、GitHub Release / `npm publish` 或 `AC-014`。
