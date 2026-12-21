# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-21 (+08:00)
- **Stage**: 两轮四方全周期独立审计与交叉复核（DeepSeek / GLM / OpenAI / Claude）已归档并由项目负责人**终局锁定**，进入**发版前清债与功能冻结期**（目标版本 `v1.5.0-rc.1 → v1.5.0`）；`DOGFOOD-14D` 运行中（`2026-12-21..2027-01-03`，due `2027-01-04`）
- **Branch / Commit**: `main`（最新提交见 `git log -1`，本地领先 `origin/main`，尚未 `git push`；核心代码自 `5297029` 未改动）
- **Runtime**: `package.json` `1.4.1`（含未发布内部 V15/V15.1/V16 增量，目标切分 `v1.5.0-rc.1 → v1.5.0`）；Schema v8；Node ≥24 LTS（CI 为 Node 24）

## 本次交接快照（2026-12-21）
> 以 `ac handoff show` 为准；本文件为阶段性人类可读快照，不替代 AC SQLite，亦不强制每次微调双写。

1. **新机状态重建与运营动作（前序会话，历史交接声明）**：
   - 旧机遗失后，已在新机重建 AgentCarry（3 条 L1 经人工 TTY 晋升 `active`，6 项任务且 `done=0`）与 3 个兄弟仓 AC 状态及本地 `ac backup` 快照（兄弟仓与历史备份体积在本会话未跨仓复核，标 `UNVERIFIED`；待完成一次离机备份拷贝）。
   - 重置 `DOGFOOD-14D`（`in_progress`，rev=3，`2026-12-21..2027-01-03`，due `2027-01-04`，仓外 `d14.mjs` SHA-256 前缀 `b636d90eafd76fc0`，当前 `baselineGitHeadSha=null`、`maxVerifyAttempts=null`）。
2. **两轮四方审计归档与终局锁定（本会话）**：
   - 首轮四方原文归档：[docs/reviews/2026-12-20-full-history-audit-review-card.md](docs/reviews/2026-12-20-full-history-audit-review-card.md)；第二轮四方交叉复核原文归档与终局锁定：[docs/reviews/2026-12-21-full-history-audit-cross-review-card.md](docs/reviews/2026-12-21-full-history-audit-cross-review-card.md)（§7）。
   - **终局锁定核心条款**：
     - **版本号**：`v1.5.0-rc.1 → v1.5.0`（V15/V15.1/V16 内部里程碑统一合入）。
     - **双通道门禁**：`v1.5.0-rc.1` 须过全量确定性门禁 + 3-OS CI + B3 定向 `PROC-01` 审计 + B4 `SECURITY.md` 与**实跑离线恢复演练**；晋升 `v1.5.0`（`latest`）须过 **S12–S15 最小真模型 `four-cell --strict`（补 X-01 `PASS/FAIL/INCONCLUSIVE` 完整性检查）**，预算短期确缺仅允许一次性书面例外、不永久降级。
     - **V16 与 8 宿主**：前向追认保留 V16-M3/M4（不伪造 12-20 历史授权）；保留 8 宿主实现并纳入 B3 审计，未过审的单个宿主降级为“仅探测 + 提示”，冻结新增宿主。
     - **Dogfood 隔离**：Phase B 任何构建前，必须先将当前等价构建与采集器钉住至仓外固定目录（解除 `npm link` 与工作树 `evals/dogfood.mjs` 实时耦合），保住 `12-21..01-03` 基线不断档，Phase B 在独立 git worktree 开发。
   - 已同步更新 `PROJECT_SUMMARY.md`（`PROC-01` 必审高风险路径清单 + V16 追认 `origin_why`）、`TASKS.md` 与 `.agentcarry/PROJECT_INDEX.md`；**AC SQLite 侧的 Phase B 任务与 4 项 P2 验收命令（当前为 `null`）待人工 TTY 配置**。
3. **未改动**：未授权 `git push`；`AC-014` 保持 `suspended`；未修改 `src/` / `test/` / `evals/` 代码。

## 最近验证
- **本会话新机实测（2026-12-21）**：
  - `ac doctor --json` → **PASS**（0 errors / 0 warnings / 0 info）
  - `ac memory lint` → **PASS**（checked=3, findings=0）
  - `node --test evals/dogfood-self-test.mjs` → 本机 **8/8 PASS**（洁净克隆缺被忽略的 `.omp/extensions/dogfood.js`，经独立复核确认 7/8 失败）
  - `node evals/agent-bench/self-test.mjs` → **FAIL（exit 1）**（命中 `self-test.mjs:1277` S15 断言冲突）
  - 经独立复核实测：`XDG_CONFIG_HOME=<仓外目录>` 下 `test/v151-setup-auto-native.test.ts` 为 **16/19 FAIL**；`four-cell.mjs` 在旧版全败/缺构建摘要时可返回 exit 0（X-01）
- **历史复核基线（`5297029`，新机完整复跑 `UNVERIFIED`）**：`npm run typecheck`、`npm test`（默认环境 168/168）、`npm run evals`（6/6）在 `5297029` 由前序/独立只读审查通过；远端 3-OS CI `UNVERIFIED`。

## 当前约束与未决项
- 严守 `DEC-07`、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限、公开仓库零本机路径与 `PROC-01` 高风险路径必审纪律。
- 未授权 `git push`；`AC-014` 保持 `suspended`。
- `DOGFOOD-14D` 在 `2027-01-04` 前不要提前运行 `ac verify`（避免写入无效失败验证事件）；开工前须完成仓外二进制+采集器钉住与一次 `~/.agentcarry/backups/` 离机备份。
- 新库 4 项 P2 任务当前 `acceptanceCommand=null`、标题未更新，且 `AUDIT-2026-12-20-PRE-RELEASE` 尚未建入 AC，须在步骤 1 由人工 TTY 补齐。

## 下一步第一动作（按终局 8 步序列）
1. **步骤 1–2（任何构建之前）**：人工 TTY 补齐 AC Phase B 任务与 P2/`DOGFOOD-14D` 策略；将当前等价构建与 Dogfood 采集器钉住到仓外固定目录（解除 `npm link`），并完成一次 `~/.agentcarry/backups/` 离机拷贝。
2. **步骤 3（独立 git worktree）**：修复 `self-test.mjs:1277`、跟踪 `.omp` 扩展解耦洁净克隆、清理 `XDG_CONFIG_HOME`、补 `four-cell.mjs` X-01 完整性检查、补受保护路径覆盖，并将两项自检（带 Windows 守卫）接入 CI 与 `prepublishOnly`。
3. **步骤 4–8**：推进 B3 定向 `PROC-01` 双盲审计 → B4/B5（`SECURITY.md`、实跑离线恢复演练、修正 `README.md:106` 与专题文档）→ `v1.5.0-rc.1` 与 3-OS CI → S12–S15 真模型门禁 → 授权发布 `v1.5.0`。
