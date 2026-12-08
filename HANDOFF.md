# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 01:30 (+08:00)
- **Stage**: **Phase 2（`AC-009`~`AC-012`）双盲复核全部闭环完成**（Codex + GLM 全部 Blocker/High/Medium/Low 项已修复并补齐回归单测，**59/59 全绿 + `evals` 6/6 PASS**）
- **Branch / Commit**: `main`（基于已推送的 `7cc98ac`，当前工作树含 Phase 2 双盲复核全量修复与两份规划/审计归档文档，待确认提交与推送）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 已推送 `AC-009`~`AC-012` 至 `origin/main`（`7cc98ac`），并完成 Codex + GLM 双盲复核交叉裁决与 100% 闭环修复（归档 [docs/reviews/2026-12-09-phase2-audit.md](docs/reviews/2026-12-09-phase2-audit.md)）：
   - **v4 老库平滑升级 + 只读不改库**：只读入口全量 `{ readOnly: true }` + 缺表兼容（实测保留 `DELETE` journal）；写入口统一 `runMigrations(db)`。
   - **`ac ui` 默认只读 + 带外终端口令审批**：默认只读；`--enable-approvals` 使用绝不入 HTML 的 `approvalSecret`；加顶层 `try/catch`、`400`/`413`/`415`、软链隔离、预算一致、隔离自动安全重导出 `PROJECT_INDEX.md` 及优雅连接关闭。
   - **胶囊/导出/Prime/Doctor/Import/Evals 加固**：4 处乐观锁 `changes !== 1`、稳定幂等键、`git mv` 计数、长路径硬预算、同 worktree 切分支不误报 `stale`、围栏代码块剥离、出仓软链 `realpath` 检出、长中文预算裁剪、导入拒绝零密钥回显、`evals` 公平口径与精确错误码校验。
2. 已起草 `~/Projects/` 工作区接管与 `_control` 退役迁移方案卡（`docs/reviews/2026-12-09-workspace-migration-plan.md`），外部目录零触碰。

## 最近验证
- `npm run typecheck && npm test && npm run evals` → exit 0（**59/59 全绿**，11 suites，0 fail，`evals` 6/6 PASS）
- 长 `TMPDIR` 路径 `npm test` → exit 0（**59/59 全绿**）
- `UNVERIFIED`：Cursor / Antigravity / Gemini CLI 实机二进制、真实 TTY 键入 `APPROVE`、Windows `cmd.exe` 分支。

## 当前约束与待确认项
- **待确认**：提交并推送本次 Phase 2 双盲复核收口变更；随后启动 **方案 B 阶段 M1（本仓 `AgentCarry` 执行 `ac init` Dogfooding）** 与 **Phase 3（`AC-013` 开源 v1.0 发布准备）**。

## 下一步第一动作（Next First Action）
用户确认提交/推送本次 Phase 2 收口变更后，按需执行方案 B 阶段 M1 或启动 `AC-013`。
