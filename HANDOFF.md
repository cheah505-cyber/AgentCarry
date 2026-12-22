# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-22 (+08:00)
- **Stage**: Phase B Step 3（验证底座修复）、Step 4（B3 3 轮双盲代码审计 `4647e64` 签收 PASS）与 **Step 5（3 项 R3 Low 收尾 + B4 安全威胁模型与双场景离线恢复实跑演练 + B5 双语文档/三档宿主矩阵/三份专题文档 `superseded` 标注收口）**已在独立工作树完成；准备进入 **Step 6（`v1.5.0-rc.1` 定版、授权合入推送与 3-OS CI）**；`DOGFOOD-14D` 运行中（`2026-12-21..2027-01-03`，due `2027-01-04`）
- **Branch / Commit**: 主工作树 `main` 位于 `b457e6d`（干净、主仓 `dist/cli/index.js` 维持 `2026-12-21 07:31:06` 不动，本地领先 `origin/main` 8 提交未推送）；Step 5 改动位于独立 worktree 分支 `feat/v150-phase-b-step5`（待审阅与授权提交/合入）
- **Runtime**: `package.json` `1.4.1`（Step 6 切分 `1.5.0-rc.1`）；Schema v8；Node ≥24 LTS（Linux 本机 `v24.22.3`）

## 本次交接快照（2026-12-22）
> 以 `ac handoff show` 为准；本文件为阶段性人类可读快照，不替代 AC SQLite，亦不强制每次微调双写。

1. **Step 3 & Step 4（B3 3 轮双盲代码审计）已完成并签收（`4647e64` / `b457e6d`）**：
   - 完成 `9fc129f..4647e64` 3 轮独立双盲代码审计（GLM `PASS` + OpenAI `PASS WITH MINOR FIXES`，0B/0H/0M），归档于 [docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md](docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md)。
   - 8 宿主放行矩阵锁定：7 宿主保留自动全局 MCP（`codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, `github-copilot`），`grok-build` 降级为仅探测与手动指引（`DOWNGRADE_TO_PROBE_ONLY`）。
2. **Step 5（独立 worktree `feat/v150-phase-b-step5`）全部收口**：
   - **3 项 R3 非阻断 Low 清理**：① `R3-NEW-L01`（`--lesson` 密钥阻断在 CLI 与核心层均落盘零明文 `handoff.write_blocked_secret` 审计事件）；② `R3-L01`（公开 `saveHandoff` 拒绝任意显式 `lessons !== undefined` 含空数组 `[]`）；③ `R3-L02`（`four-cell.mjs` Markdown 明细表对非法非布尔侧渲染 `INVALID`）。
   - **B4 安全文档与双场景离线恢复实跑演练**：更新 [SECURITY.md](SECURITY.md) 威胁模型（进程/网络边界、7+1 宿主 `--global` 与 `spawnSync` 10s 超时、`XDG_CONFIG_HOME` fail-closed、MCP Standby、同机备份边界、TTY `APPROVE` ≠ 强身份认证、Node ≥24）；新增 [docs/offline-backup-restore.md](docs/offline-backup-restore.md) 并于隔离沙箱实跑原作用域恢复 + 新 clone 校验重建 + 篡改字节负向校验，脱敏结果入档。
   - **B5 双语文档与专题文档对齐**：修正 `README.md:106` 及中文版，更新双语 `README` 与 `docs/CAPABILITIES*.md`（三档分级宿主矩阵、23 CLI 命令、`177/177` 实测基线、`XDG_CONFIG_HOME` 与备份恢复 FAQ）；为三份专题文档（`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md`）补标 2026-12-16 裁决 `superseded`；更新 `INDEX.md`、`HANDOFF.md`、`TASKS.md`（`.agentcarry/PROJECT_INDEX.md` 禁止手改，待合入 `main` 后由 `ac export-index` 单向刷新）。
3. **未改动**：未修改主工作树与主仓 `dist/cli/index.js`；未执行 `git commit` / `git push`；`AC-014` 保持 `suspended`；`package.json` 版本号留在 Step 6 统一升级。

## 最近验证
- **独立 worktree（`feat/v150-phase-b-step5`，Node `v24.22.3`，2026-12-22）**：
  - `npm run typecheck` + `npm run build` → **PASS**
  - `npm test` → **177/177 PASS**（0 fail，含 R3-NEW-L01 / R3-L01 / R3-L02 新增回归断言）
  - `npm run evals` → **6/6 PASS**（`ac prime` 835 tokens / -19.2%，11/11 静态前缀一致）
  - `npm run test:eval-gates` → **11/11** `agent-bench` self-test + **10/10** `dogfood-self-test` **PASS**
  - 双场景离线备份恢复演练（隔离 `origin.git` / `repo-a` / `repo-b` / `AGENTCARRY_HOME`）→ **PASS**（Scenario A/B `ac doctor --json` 均 `0/0/0 ok:true`，`ac memory lint` `checked=1, findings=0`，`staticPrefixSha256` 跨 clone 字节一致，6 字节篡改被 `ac backup verify` 拒绝 exit 1）
- **未验证（`UNVERIFIED`）**：Windows `[win32-skip]` 与 macOS 3-OS CI 待 Step 6 授权推送后执行；S12–S15 真模型 `four-cell --strict` 留待 Step 7。

## 当前约束与未决项
- 严守 `DEC-07`、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限、公开仓库零本机路径与 `PROC-01` 高风险路径必审纪律。
- 保住主工作区 `dist/` 不动（`DOGFOOD-14D` 周期 `2026-12-21..2027-01-03`，`2027-01-04` 前勿提前跑 `ac verify`）；提醒用户将全局 `ac` 二进制永久钉住至仓外固定目录（当前位于 `/tmp/` 临时路径）并保留 `~/.agentcarry/backups/` 离机副本。
- 新库 4 项 P2 任务与 `DOGFOOD-14D` 的 `acceptanceCommand` / `maxVerifyAttempts` 及 `AUDIT-2026-12-20-PRE-RELEASE` 待人工 TTY 同步。

## 下一步第一动作（Step 6）
1. 审阅并授权提交/合入 Step 5 改动至 `main`，随后在 `main` 保存新交接并运行 `ac export-index` 刷新 `.agentcarry/PROJECT_INDEX.md`（不碰主仓 `dist/`）。
2. 启动 **Step 6（独立 worktree）**：同步 `package.json` / `package-lock.json` 为 `1.5.0-rc.1`，重取并归档 `staticPrefixSha256`，验证 `npm pack` 产物清单，授权推送并跑通 **3-OS CI**（含 Windows），再推进 `UPGRADE-REGRESSION-01` 与 Step 7 真模型门禁。
