# HANDOFF — AgentCarry（智续）

## 续接入口（2026-12-27，`feat/v161-approval-wait-01`）

- 先跑 `ac prime --changed`、`ac handoff show`、`ac task list`。`main@0f18fda` 保持严格冻结，P0 仍是 `DOGFOOD-14D`（12 月 28 日是 7D 检查点，不等于通过 14 天验收；保持仓外钉住 `ac` 和观察基线不变）。
- **本分支已完成交付（待 `PROC-01` 双盲代码审计签收）**：在独立分支 `feat/v161-approval-wait-01` 完成 `APPROVAL-WAIT-01` 全量实现（只读有界等待 `ac approvals wait` 退出码 `0..5` + 第 122 秒长审批三路径恢复 + 入队机器回执 + `ac ui` 跨项目总待批计数与跳转 + `PROTECTED_PATH_RES` 5 类补盲 + `S0` 双语文档纠偏 + 历史官方 `SKILL.md` 原地备份升级与阶段性交接规范 + MCP `carry_handoff_save` `expected_handoff_id` 乐观锁 `C23` + `.cursor/rules/agentcarry.mdc` 自漂移守卫 `C25` + `C26` 7 工具断言）；Schema v10 零迁移、MCP `< 6144B`、`staticPrefixSha256` 逐字节不变，`259/259` 单测 + `6/6` evals + `13/13` eval-gates + `demo` 全绿。
- **待跟进（保留既有未决/后续事项）**：① 对 `feat/v161-approval-wait-01` 执行 `PROC-01` 独立双盲代码审计（含 `src/core/verify/`、`src/core/db/`、`src/ui/`、`src/mcp/`）；② 见 [决策接续迁移卡](docs/reviews/2026-12-26-decision-continuity-transfer-card.md)（`DOC-CONTINUITY-01`，P2）；③ `2026-12-28`（7D 检查点）/ `2027-01-04`（`d14.mjs` 结案）校准并发布 `v1.6.0` 后，再合入 `feat/v161-approval-wait-01` 并推进 `V161-HYGIENE-01` 剩余项与 `EVAL-HARDEN-01`。

> Keep main frozen & external pinned ac untouched. On 2026-12-28 (7D checkpoint) or 2027-01-04 (full d14.mjs gate), run DOGFOOD & SQLite calibration (C02 cap/reuse boundary, C09 trigger, C20 limit, MCP <6144B, host closure rate), release v1.6.0, then open v1.6.1 worktree for APPROVAL-WAIT-01 (+C01/C02/C24), V161-HYGIENE-01 (1x MCP PROC-01: C23/C05/C06/C07/C26 + C08/C12/C19/C20), and EVAL-HARDEN-01 (C15-C18/C21/C27).

## 历史发布基线（2026-12-22，以下非当前任务队列）
- **Stage**: **`v1.5.0` 正式发版全线收官（§7.4 步骤 1–8 全部完成）**；`DOGFOOD-14D` 持续观察中（`2026-12-21..2027-01-03`，due `2027-01-04`，全局 `ac` 已钉住至仓外固定目录）
- **Branch / Release**: `main` 已推送并打标 `v1.5.0`（`6f78323`），GitHub Release（`latest`）与 npm `@agentcarry/cli@1.5.0`（`latest`）均已发布；与已验收 `v1.5.0-rc.1` 保持零 `src/` 与 `test/` 差异
- **Runtime**: `package.json` `1.5.0`；Schema v8；Node ≥24 LTS

### 交接快照（2026-12-22）
> 以 `ac handoff show` 为准；本文件为阶段性人类可读快照，不替代 AC SQLite，亦不强制每次微调双写。

1. **§7.4 8 步终局清债与 `v1.5.0` 正式发版全部闭环**：
   - **Step 3–5**：验证底座修复、B3 3 轮双盲审计 PASS（`4647e64`）、R3 Low 清理、B4 安全文档与双场景离线恢复演练、B5 双语文档对齐全部落地。
   - **Step 6（`v1.5.0-rc.1`）**：3-OS CI Run `51042707943` 3/3 PASS，发布 GitHub Pre-release 与 npm `next`，完成 `UPGRADE-REGRESSION-01` 三路径实测（合成 `v7 → v8` 迁移/回滚 + brownfield 无损合入/字节级回滚 + greenfield，归档 `docs/reviews/2026-12-22-v150-rc1-upgrade-regression-report.md`）。
   - **Step 7（真模型反事实门禁）**：在 `deepseek-chat` 与 `deepseek-flash` 共 48 次真实模型执行中达成 **0/16 回归**；修复 `S15` 未绑定 worktree 提示后，`four-cell --strict --require-matrix v15` 获原生 **`PASS`（exit 0，0 警告）**，`S12` Token 降 50.2%（归档 `docs/reviews/2026-12-22-v150-rc1-step7-four-cell-report.md`）。
   - **Step 1/2/8（人工 TTY 收口 + 正式发版）**：完成 `mem_dec_readonly_secret` 确认（`ac memory lint` 0/0/0）、`DOGFOOD-14D` `maxVerifyAttempts=1`、全局 `ac` 仓外钉住与备份校验、以及 `DOC-ONBOARD-01` / `ONBOARD-BROWNFIELD-01` / `UPGRADE-REGRESSION-01` 三项 P2 版本绑定验收关闭（附 provenance trailers）；`v1.5.0`（`6f78323`）通过 3-OS CI Run `51059715892` 3/3 PASS 并完成 Git tag + GitHub Release + npm `latest` 发布。

### 发布时验证
- **3-OS GitHub Actions CI（`6f78323`，Run `51059715892`）**：`ubuntu-latest` / `macos-latest` / `windows-latest` **3/3 PASS**（`typecheck`, `test`, `evals` 6/6, `test:eval-gates` 11/11 + 10/10）。
- **本地发布前检查**：`npm run demo` PASS，`npm pack --dry-run`（210 files / 505.5 kB / shasum `81cf2df93e63...`），`staticPrefixSha256` 逐字节稳定（`9daa8535765dbbb78725f599a418f1695fc46a36fd01bb03eaea8ca13f3fd15e`），`ac doctor --strict` **0/0/0 OK**，`ac memory lint` **0/0/0 OK**。

### 当时的下一步（Post-`v1.5.0`）
1. 持续推进 `DOGFOOD-14D`（`2026-12-21..2027-01-03`），于 `2027-01-04` 验收后将全局 `ac` 切换至正式版 `1.5.0`。
2. 保留 `~/.agentcarry/backups/` 的离机备份副本；按后续实测数据推进 `ADOPTION-RISK-01` 剩余项（`B2` 跨进程维护锁 `ac restore`、P1–P3 风险收敛与热点模块拆分）。
3. `AC-014`（Pro E2EE 云同步）继续保持 `suspended`，待触发社区/自用唤醒条件后重启。
