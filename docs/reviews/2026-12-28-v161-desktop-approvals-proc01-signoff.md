# v1.6.1 Desktop Approvals & Diagnostics · PROC-01 正式签收决议

audited_range=d722fb6..05a62d6

**正式签收状态：PASS（已签收，锁定高风险代码提交 `05a62d6ce11331c16f831f14352e22a0c8401c33`）**

负责人于 2026-12-28 完成对 `feat/v161-desktop-approvals`（`d722fb6..05a62d6`）的多轮独立红队代码审计与验证，全部 `PROC-01` 高风险变更均达到 **0 Blocker / 0 High / 0 Medium** 标准并获正式签收。

## 完整审计链

1. **治理与架构双盲前置评审（2026-12-28）**：
   - [中立策划书](2026-12-28-v161-governance-ux-and-doc-hygiene-proposal.md)
   - [盲审提示词](2026-12-28-v161-governance-ux-and-doc-hygiene-review-prompt.md)
   - [双盲收敛裁决卡](2026-12-28-v161-governance-ux-and-doc-hygiene-decision-card.md)（锁定 TTY 门禁桌面审批、MCP 7 工具红线、无损历史归档与 `HANDOFF.md` 导航桩方案）
2. **代码与红队独立审计（`d722fb6..05a62d6`）**：
   - 区间演进：`7c60998`（治理归档、`PROC-01` 补录审批写入面、`SKILL.md` 与 `v1.6.0` 夹具）→ `2ad869f`（`watch --all --dialog`、`prime` `pending_approvals` 动态尾、`doctor` 低噪声 info 检查）→ `6fb2fe8`（闭合首轮 `M-1`/`L-1`/`L-3`/`GOV-01` 与红队回归）→ `05a62d6`（闭合 `M-2` 瞬时退避防饥饿与篡改 `project_id` 永久 `mismatch` 分类）。
   - [独立红队终审报告 1（脱敏原文）](2026-12-28-v161-desktop-approvals-review-1-final.md)：**`PASS`**（`0 Blocker / 0 High / 0 Medium / 0 Low`；7/7 实证探针、`34/34` 测试、`tsc --noEmit` 全过）。
   - [独立红队终审报告 2（脱敏原文）](2026-12-28-v161-desktop-approvals-review-2-final.md)：**`CONDITIONAL_PASS`**（`0 Blocker / 0 High / 0 Medium / 3 Low`；完整逐行审阅 9 个核心文件，**H1–H6 全部 PASS**，`38/38` 测试、MCP `7` 工具 / `5,158 B`、Schema v10 / `project.toml` 零漂移、归档 `45/45` `[x]` 全量核验通过）。

## Low 级备注处置记录

| 编号 | 来源 | 级别 | 处置结论 |
| :--- | :--- | :--- | :--- |
| Low #1 | 报告 2 | Low | **已于合流前顺手修复**：在只读诊断模块 `src/core/doctor/doctor.ts` 为 `readSmallRegularFileNoFollow` 增加 `try/catch` 隔离（并补充 POSIX `chmod 000` 回归测试）。该文件不属 `PROC-01` 高风险写入面清单，未触碰任何已签收高风险文件。 |
| Low #2 | 报告 2 | Low | **登记留档**：极端构造 `≥17` 个（`--max-per-poll 1`）或 `≥81` 个（默认 `cap=5`）排序靠前的永久异常项目时可能占满退避槽位；全程 fail-closed，无安全风险，后续视真实需求再引入轮转游标。 |
| Low #3 | 报告 2 | Low | **无须改动**：`docs/archive/tasks-v0.1-v1.6.md` 中 1 行相对链接由 `docs/reviews/` 适配为 `../reviews/` 以保持归档后可解析，正文与 45/45 旧 `[x]` 项完全无损且已在归档头部显式说明。 |

## 签收不变量快照（`05a62d6`）

- 非 TTY 绕过：全路径强制 `hasControllingTty`（POSIX `/dev/tty` + `isatty(0/2)`），零环境变量或后台绕过。
- 跨项目安全：`--all` 跳过 symlink、坏库与旧库，弹窗前后双重 `rebindAndVerifyProjectScope` 防 TOCTOU，篡改 `project_id` 永久 `mismatch` 跳过，瞬时故障指数退避（2→4→8→16 polls）。
- 弹窗与密钥：全字段转义换行与 Bidi，raw/escaped/deobfuscated 三重密钥扫描，`>2000` 字符 fail-closed 拒截断。
- 缓存与兼容（`DEC-06`/`DEC-07`）：`pending_approvals` 严格位于 `DYNAMIC_BOUNDARY_MARKER` 后、0 时零字节、低 `tokenBudget` 不挤占 `active_handoff`；`staticPrefixSha256` 逐字节稳定；MCP 严格 `7` 工具 / `5,158 B`（`<= 5500 B`）；Schema v10 与 `.agentcarry/project.toml` 零破坏性变更。
- 后续若再修改 `PROC-01` 高风险写入面文件，不得继承本签收。
