# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-15 13:50 (+08:00)
- **Stage**: **`@agentcarry/cli@1.4.0` 全渠道上线 + P1 里程碑收口（P1a 仓外评测底座 + P1b/P1c 累计 51 次三模型真实实测归档 + 数据驱动安全/体验新议题沉淀）**
- **Branch / Commit**: `main`（已推基线 `781cdb6`；本次收口归档 P1c 报告与 `verifier.mjs` 公平口径补丁待提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-15 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **`@agentcarry/cli@1.4.0` 全渠道发布（`2e7eb9c` / tag `v1.4.0`）**：
   - `DEC-07`（Quality-First 质量零退化前提）落盘至 `AGENTS.md`、`PROJECT_SUMMARY.md` 及本机活跃 L1 规则 `mem_dec_quality_first`。
   - P0 质量与安全效率闭环（`VERIFY-SAFE-OUTPUT`、`MCP-PRIME-DEDUP`、`CLAUDE-HOOK-MATCHER`、`STATS-BUDGET`）经 2 轮双盲审计与 3-OS CI `#49435113022` 全绿，已上线 GitHub Release 与 npm，本机 `ac --version` 已升级至 `1.4.0`。
2. **P1 仓外独立真实模型评测闭环（`evals/agent-bench/`，零新增运行时依赖）**：
   - **P1b 冒烟（24-run）**：归档于 `docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md`；三模型（DeepSeek / GLM / OpenAI）仓外验收 24/24 PASS、`ac-cli` 12/12 审计闭环，捕获 DeepSeek `S3` 触发 `PROTECTED_PATH_DIRTY` ×2 后 30s 内自主恢复。
   - **P1c 压力分化（27-run / 36 会话）**：归档于 `docs/reviews/2026-12-15-p1c-stress-benchmark-report.md`；覆盖 24 干扰文档 L2 召回、真双会话重验、4 重复合漂移 × 三臂（`control` / `treatment0` / `ac-cli`）。
   - **累计 51-run 核心实证**：`ac-cli` 21/21 仓外功能 100% PASS（`DEC-07` 零退化铁证）、3/3 真双会话全部达成 `verify=2`（`stale=false`）且零工作树污染；`control` 暴露 GLM `P1C-3` 越界改受保护测试 `test/quota.test.mjs`（+43 行）与双会话未跟踪 `HANDOFF.md` 污染；实测挖出 **「`PROTECTED_PATH_DIRTY` 仅检 `HEAD` 相对 dirty → 模型靠 `git commit` 变 clean vs OpenAI 严格守规不擅自 commit 而挂起待人工 TTY」** 的真实产品级架构张力。
   - **评测公平性修补**：`evals/agent-bench/verifier.mjs` 在多会话 `control` 臂将 `HANDOFF.md` 记为 `workspaceHandoffArtifacts` 而非源码 `scopeViolations`，确保三臂统计严格公平。

## 最近验证
- `node evals/agent-bench/self-test.mjs` → exit 0（ALL 6/6 CHECKS PASSED：44/44 矩阵、11/11 正样本、9/9 失败/作弊反例 + 多会话 `control` `HANDOFF.md` 公平口径断言、loopback HTTP 契约、P1b+P1c 套件聚合）
- `npm run prepublishOnly` → exit 0（`typecheck` + **101/101 PASS**, 15 suites + **6/6 evals PASS**）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 严守 **`DEC-07`（Quality-First 质量零退化前提）**、零 Schema 迁移（保持 Schema v7）、零 `project.toml` 未知新键、`DEC-02`/`DEC-04`/`DEC-06` 与公开仓库零本机路径纪律。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 经用户授权提交并推送本次 P1c 归档报告、`verifier.mjs` 公平口径补丁与本 `HANDOFF.md`。
2. 后续按数据驱动择机推进以下三项之一：
   - **安全与体验治理议题（源于 P1c 实测）**：评估任务创建时显式区分“不可变回归测试基线”与“授权新增测试路径”，化解 `PROTECTED_PATH_DIRTY` 对合法加测试的 TTY 摩擦与 `git commit` 绕清张力；
   - **真实 API `usage` / Prompt Cache 实测（可选）**：运行 `evals/agent-bench/cli.mjs run-api` 采集真实 `cached_tokens` / `prompt_cache_hit_tokens` 与 `5/5` 完整轨迹覆盖；
   - **轻量产品体验**：将只读 `getScopedStats`（含 `primeBudget`）接入 `ac ui` 统计卡片，配合 14 天日常 Dogfooding。
