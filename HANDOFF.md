# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-20 (+08:00)
- **Stage**: 接管与平台恢复完成；`DOGFOOD-14D` 进行中（OMP 会话重启中，新 OMP 会话将自动开始采集；OpenCode 暂停、服务已停），3 条 L1 已由人工 TTY promote 为 active（`L4_HUMAN_VERIFIED`）；任务验收命令待人工 TTY 配置
- **Branch / Commit**: `main`（本地领先 `origin/main`，尚未 `git push`）；工作树干净
- **Runtime**: `ac` v1.4.1；Schema v8；Node v26.13.1

## 本次交接快照（2026-12-20）
> 以 `ac handoff show` 为准；本文件是便于阅读的快照，不能替代 AC。

1. **AC 状态恢复**：本机 `~/.agentcarry` 状态库于 2026-12-20 05:15 被重置（旧导出含 5 个任务/3 条 L1）。已从 `TASKS.md` 迁入 8 个任务（其中 `DOGFOOD-14D` 为 `in_progress`，`AC-014` 为 `suspended`）；从 Git 历史重新提案的 3 条 L1（`mem_dec_manifest_prefix`、`mem_dec_quality_first`、`mem_dec_readonly_secret`）已由人工 TTY promote 为 `active`（`L4_HUMAN_VERIFIED`）。
2. **备份**：4 仓（AgentCarry / oc-new / shiftgate / 网安）均执行 `ac backup` + `ac backup verify` 通过（4/4）。
3. **Dogfood 采集（改用 OMP/Pi/包装器）**：`~/.agentcarry/dogfood/evals/`、`~/.agentcarry/dogfood/.omp/extensions/dogfood.js`、`~/.agentcarry/dogfood/interactive.sh`、`~/.agentcarry/dogfood-14d.md`（5 天基线 2026-12-20→12-24，9 天复盘 12-25→2027-01-02）已就绪；`DOGFOOD-14D` 已 claim 为 `in_progress`。`dogfood-self-test` 8/8 PASS；OMP 扩展路径已用隔离 `AGENTCARRY_HOME` 模拟验证 `start`/`prime`/`end` 落盘。OpenCode 暂停：服务已停止、插件文件保留（以后 `opencode service start` 恢复）。当前 `dogfood.mjs report` 为空，待新 OMP/Pi/包装器会话生成真实 journal。
4. **宿主配置**：3 仓（AgentCarry / oc-new / 网安）的 `.claude/settings.local.json` 已加入 `.gitignore`；`.cursor/mcp.json` 与 `.cursor/rules/agentcarry.mdc` 已提交（AgentCarry `6a061b0`、oc-new `fd8a365`、网安 `a90d36f`）。全局 MCP 注册（claude / codex / opencode / copilot）按用户决定跳过；当前仅 agy / pi / omp 已注册。
5. **未改动**：oc-new 既有 8 个未提交路径（文档/工具修改与 `docs/HANDOFF-VALIDATION.md`）保持原样；未授权 push。

## 最近验证（全部 PASS）
- `npm test` → **157/157 PASS**（18 suites）
- `node --test evals/dogfood-self-test.mjs` → **8/8 PASS**
- `ac backup verify` → **4/4 PASS**
- `ac doctor` → **0 errors / 0 warnings**；`ac setup` 只读预览中仓库 hook / MCP / rules 均为 `already_configured`
- `ac doctor --workspace ~/Projects` → 0 errors / 4 warnings（未 push 的 ahead 提示 + oc-new 既有脏文件）

## 当前约束与未决项
- 严守 `DEC-07`（质量零退化）、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限与公开仓库零本机路径纪律。
- 待人工 TTY：`ac task set-policy <taskId> --acceptance "<cmd>" --human-approved-policy`（当前所有任务 `Acceptance: none`）。
- 待验证：新 OMP/Pi 会话（或 `source ~/.agentcarry/dogfood/interactive.sh` 启动的会话）写入 `~/.agentcarry/dogfood-14d.jsonl`；当前已有 OMP 会话早于启用标记，不补记。
- 待安排：v1.5 真模型 `four-cell --strict` 发布门禁（`evals/agent-bench`；需两条 arm 的真实模型运行结果，涉及外部模型调用/预算授权）。
- 未授权 push；`AC-014` 保持 `suspended`。

## 下一步第一动作
1. **确认新 OMP 会话已采集**：在 AgentCarry 新会话运行正常任务后检查 `~/.agentcarry/dogfood-14d.jsonl` 是否出现 `start`（`tail -n 3 ~/.agentcarry/dogfood-14d.jsonl`；`node ~/.agentcarry/dogfood/evals/dogfood.mjs report`）。若为空，检查 `.omp/extensions/dogfood.js`、`~/.agentcarry/dogfood-14d.md` 与 `AC_DOGFOOD` 环境；当前旧会话不补记。
2. **设置任务验收命令（交互 TTY）**：当前所有任务 `Acceptance: none`；`DOGFOOD-14D` 用本地日期计数 14 天 journal 的验收命令，其余任务可用 `npm run typecheck && npm test`（按需加精确 `--allow-protected-path`）。
3. **继续 `DOGFOOD-14D`**：每日在受监测 OMP/Pi/包装器会话中正常工作至 2027-01-02；12-24 后做 5 天基线复盘；满 14 天后 `ac verify DOGFOOD-14D` → `ac task done DOGFOOD-14D`。
4. **其他待办**：6 个 `ready` 任务待开工；v1.5 真模型 `four-cell --strict` 发布门禁待安排与授权；未授权 push。
