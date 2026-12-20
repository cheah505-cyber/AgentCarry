# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-20 (+08:00)
- **Stage**: v1.6 引擎演进两项完成（V16-M3 记忆防腐烂/修订复核退役/handoff lesson；V16-M4 只读历史 CLI/多 Worktree 可见性/MCP Standby）并通过验收；`DOGFOOD-14D` 进行中（验收命令已由人工 TTY 配置，等待 2027-01-03 到期后验收）
- **Branch / Commit**: `main`（`1539312982`；本地领先 `origin/main`，尚未 `git push`）；工作树干净
- **Runtime**: `ac` v1.4.1；Schema v8；Node v26.13.1

## 本次交接快照（2026-12-20）
> 以 `ac handoff show` 为准；本文件是便于阅读的快照，不能替代 AC。

1. **本会话完成**：
   - `V16-M3-ANTIROT-1A-PRIME`（提交 `35b283ea3b`）：修复 `distill-import` 休眠胶囊空心锚点；新增只读 `ac memory lint`（基于 `audit_events` 审批时 `anchorSnapshot` 与符号锚点，检测死锚点/漂移/孤儿 glob，不写库、不覆写 `evidence_anchors_json`、不回填历史伪快照）；新增 `ac memory revise / confirm / retire`（修订默认生成提案、人工批准后原子取代旧条目；confirm 记录 `memory.reviewed` 刷新基线；retire 写 `archived` + `memory.retired` 并封堵 `archived/superseded → quarantine → promote` 复活旁路）；新增 `ac handoff save --lesson`（幂等提案捕获，写前密钥/MemoryTrap/预算拦截）。`ac verify` PASSED（Attempts 1），`ac task done`（rev=6）。
   - `V16-M4-HISTORY-WORKTREE`（提交 `1539312982`）：新增只读脱敏 `ac handoff list --all` / `ac task log` / `ac memory history` / `ac events --jsonl [--all-scopes]`；新增 `ac scope list`（支持未绑定 worktree 可见性）；Claude SessionStart 对含 `.agentcarry/project.toml` 的未绑定 worktree 输出一行 `systemMessage` 提示；`ac mcp` 对非 Git/未 `ac init` 目录进入只读 Standby（正常握手、`tools: []`、`SCOPE_UNINITIALIZED`），保持 DB/路径逃逸 fail-closed 与 MCP 7 工具上限。`ac verify` PASSED（Attempts 1），`ac task done`（rev=7）。
2. **DOGFOOD-14D**：`in_progress`（rev=3）。采集链路已就绪（`~/.agentcarry/dogfood/` 与 `~/.agentcarry/dogfood-14d.md`）；本 OMP 会话已向 `~/.agentcarry/dogfood-14d.jsonl` 写入 `start`/`prime`；OpenCode 暂停（服务已停、插件保留）。验收命令已由人工 TTY 设为 `node ~/.agentcarry/d14.mjs`（校验本地日期 ≥ `2027-01-03` 且基线期 `2026-12-20..12-24`、复盘期 `2026-12-25..2027-01-02` 各有至少一条 journal 样本；当前按预期失败）。5 天基线 `2026-12-20→12-24`，9 天复盘 `2026-12-25→2027-01-02`。
3. **前序恢复状态（延续）**：8 个任务已迁入 AC；3 条 L1 已由人工 TTY promote 为 `active`（`L4_HUMAN_VERIFIED`）；4 仓 `ac backup` + `ac backup verify` 通过；3 仓 `.claude/settings.local.json` 已忽略、`.cursor` 配置已提交；全局 MCP 注册仅 `agy`/`pi`/`omp`；`oc-new` 既有未提交路径保持原样。
4. **未改动**：未授权 `git push`；`AC-014` 保持 `suspended`。

## 最近验证（全部 PASS）
- `npm run typecheck` → PASS
- `npm test` → **168/168 PASS**（20 suites；含 V16-M3 7/7、V16-M4 4/4）
- `ac verify V16-M3-ANTIROT-1A-PRIME` → PASSED（Attempts 1，Tree `50317b3d1e29d0c3`）
- `ac verify V16-M4-HISTORY-WORKTREE` → PASSED（Attempts 1，Tree `01eb97deec20ae2c`）
- `node --test evals/dogfood-self-test.mjs` → 8/8 PASS（前序会话）
- `ac backup verify` → 4/4 PASS；`ac doctor` 0 errors / 0 warnings（前序会话）
- `ac export-index` → 已同步 `.agentcarry/PROJECT_INDEX.md`（action=updated）

## 当前约束与未决项
- 严守 `DEC-07`（质量零退化）、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限与公开仓库零本机路径纪律。
- 未授权 `git push`；`AC-014` 保持 `suspended`。
- v1.5 真模型 `four-cell --strict` 发布门禁待安排与授权（`evals/agent-bench`，涉及外部模型调用/预算）。
- 4 个 P2 `ready` 任务待开工：`DOC-ONBOARD-01`、`ONBOARD-BROWNFIELD-01`、`UPGRADE-REGRESSION-01`、`ADOPTION-RISK-01`。
- `DOGFOOD-14D` 在 `2027-01-03` 前不要提前 `ac verify`（会失败并消耗尝试计数）。

## 下一步第一动作
1. **继续 `DOGFOOD-14D`**：每日在受监测 OMP/Pi/包装器会话中正常工作至 `2027-01-02`；12-24 后做 5 天基线复盘；`2027-01-03` 后执行 `ac verify DOGFOOD-14D && ac task done DOGFOOD-14D`。
2. **可选开工 P2 任务**：认领前运行 `ac task claim <id>`；修改受保护测试路径前需人工 TTY 配置任务策略。
3. **其他待办**：v1.5 真模型发布门禁安排；未 push 待授权。
