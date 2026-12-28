# 交叉裁决记录：AgentCarry 桌面弹窗审批、MCP/Skill/Bridge 收敛与文档防膨胀治理

- **日期**：2026-12-28
- **基线**：`main@d722fb6`（`v1.6.0`，Schema v10）
- **审查依据**：基于策划书 `docs/reviews/2026-12-28-v161-governance-ux-and-doc-hygiene-proposal.md` 与盲审任务卡 `docs/reviews/2026-12-28-v161-governance-ux-and-doc-hygiene-review-prompt.md`，由两方独立外部模型完成源码级只读双盲审查后汇总裁决（本记录已脱敏，不含本机路径或凭据）。

---

## 一、双盲一致裁决汇总

| 主题 | 最终裁决 | 采纳/否决要点 |
| :--- | :--- | :--- |
| **T1 桌面审批** | **否决**无 TTY 自启、`AC_APPROVAL_DIALOG=1`、4 类高危弹窗化；**有条件推进安全版跨项目桌面弹窗** | 仅允许在真实交互 TTY 下显式启动 `ac approvals watch --all --dialog`；逐票据按规范根重解析作用域并强断言 `record.projectId === bound.projectId`；单轮弹窗上限 + 首行置顶项目 slug/path；4 类高危动作维持同步 TTY 手敲 `APPROVE`。 |
| **T2 MCP 工具面** | **采纳 `T2-A`（严守 7 工具）** | 导出数组 `5,158 B <= 5500B`，否决第 8 工具，不改 MCP schema；审批待办可见性放 `ac prime` 动态尾（`T5-X`，为 0 不输出）。 |
| **T3 `SKILL.md`** | **采纳修订版 `T3-B` + `v1.6.0` 升级夹具** | 精简至 ~74 行，回填 1 行 SSH `-L 47890:127.0.0.1:47890` / Windows ConPTY / TTY 远程审批提示、恢复 `resolve with evidence` 与 CAS 冲突重读合并、将 `CLI & MCP Channels` 对齐 `DEC-01`；在 `src/adapters/setup.ts` 登记 `v1.6.0` 官方 Skill 哈希并补 `test/fixtures/agentcarry-skill-v160.md` 回归测试。 |
| **T4 Cursor Bridge** | **采纳 `T4-A`（不做）** | 实测仅省 ~66 tok，不值得新增 `setup.ts` 迁移兼容链。 |
| **T5.1 `HANDOFF.md`** | **采纳永久导航 stub（不删文件）** | 去掉阶段动态流水，仅保留永久导航与冷读边界；同步更新 `AGENTS.md`、`PROJECT_SUMMARY.md`、`INDEX.md` 措辞。 |
| **T5.2 `TASKS.md`** | **采纳逐字无损滚动归档** | 从 `main@d722fb6` 逐字无损迁出已结案条目与重建库历史边界至 `docs/archive/tasks-v0.1-v1.6.md`；主文件保留活跃/挂起项与里程碑表；`DOC-README-V160-01` 于 SQLite 诚实 cancel 归档（不补造假 `verify`）。 |
| **T5.3 日常推进分工** | **采纳 5 类唯一入口 + 团队 Git 依据补丁** | 团队长期规范须有 Git 可审阅依据（`PROJECT_SUMMARY.md` / `docs/`），AC 负责本地运行时治理；`PROJECT_SUMMARY.md` 保留作低频 `DEC/NO/PROC` 静态地图，并补录 `PROC-01` 审批写入面（`approval-commands.ts`、`cli/shared.ts`、`ui/server.ts`）。 |
| **T5.4 `doctor` 防膨胀** | **否决对 `TASKS.md` 加默认 WARN** | 绝不对外部仓自有 `TASKS.md` 加默认告警；仅在 `v1.6.1` 对全局 legacy Skill 与超长 `HANDOFF.md` 提供不阻断 `--strict` 的 `info` 级提示（尊重 `--skip-global-configs` 且跳过符号链接）。 |

---

## 二、两阶段执行计划

1. **阶段 1（立即提交到 `main`，纯治理维护与测试加固）**：落地上述文档无损归档、永久导航与 3 份文档措辞对齐、`PROC-01` 补录、`SKILL.md` 修订 + `v1.6.0` 升级回归夹具、`DOC-README-V160-01` 诚实结单及纯工程 `PROJECT_INDEX.md` 净化。
2. **阶段 2（独立分支 `feat/v161-desktop-approvals`，发版前走 `PROC-01` 双盲审计）**：实现安全版 `ac approvals watch --all --dialog`（强 TTY + 逐票据作用域重绑 + 单轮弹窗上限 + 首行项目标识）、`ac prime` 动态尾 `pending_approvals` 计数（`T5-X`）与 `ac doctor` `info` 级低噪自检（`T3-X` + `HANDOFF.md` >80 行提示）。
