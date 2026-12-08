# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 03:28 (+08:00)
- **Stage**: **`AC-013` 全面收口：`v1.0.1` 已上线 npmjs + GitHub Release，全历史本机路径已清理并切换 `PUBLIC`（61/61 全绿，`evals` 6/6 PASS）**
- **Branch / Commit**: `main`（`4c020d9` / `v1.0.1`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **`v1.0.1` 正式发布与双端同步**：`@agentcarry/cli@1.0.1` 已上线 npmjs（`npm view @agentcarry/cli version` → `1.0.1`），GitHub Release `v1.0.1` / `v1.0.0` 与 About/Topics/Homepage 全部同步。
2. **公开前全历史隐私清理与切 `PUBLIC`**：通过 `git filter-branch` 脱敏全部 17 个提交及 `v1.0.0`/`v1.0.1` 标签中的本机路径，强推远端并清理本地遗留临时 worktree 与旧对象（`git rev-list --all` 382 个对象 0 残留）；`cheah505-cyber/AgentCarry` 已切换为 `PUBLIC`。
3. **两轮双盲复核收口**：根治 `src/cli/shared.ts` 真实内核 PTY `APPROVE` 的 `EAGAIN` 缺陷并补入 PTY 自动化回归、统一 `src/version.ts` 版本源、定稿双语 `README.md` / `README.zh-CN.md`。

## 最近验证
- `git rev-list --all --objects` 全历史扫描 → `CLEAN (--all): 0 leaks across 382 git objects`
- `npm run typecheck && npm test` → exit 0（**61/61 全绿**，11 suites，含真实 PTY 回归）
- `gh repo view cheah505-cyber/AgentCarry` → `visibility: "PUBLIC"`；`npm view @agentcarry/cli version` → `1.0.1`
- `UNVERIFIED`：独立开源 `@google/gemini-cli` 二进制、macOS / Windows 平台。

## 当前约束与待确认项
- 公开仓库后续提交须严守零本机路径纪律（不写入 `/home/...`、`file:///...` 或本地临时目录）。

## 下一步第一动作（Next First Action）
按方案 A 启动 **v1.1（`[ECO-01]` 路径作用域 L2 规则与 Commit 溯源）** 或按需启动 `AC-014`；约 1 周观察期后确认 `~/Projects/_control` 只读归档。
