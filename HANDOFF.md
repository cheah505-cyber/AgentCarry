# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-21 (+08:00)
- **Stage**: 新机 AC 状态重建完成 + 四方全周期独立历史审计（DeepSeek / GLM / OpenAI / Claude）已归档并完成联合裁决，进入**发版前清债与功能冻结期**；`DOGFOOD-14D` 重置并运行中（`2026-12-21..2027-01-03`，due `2027-01-04`）
- **Branch / Commit**: `main`（基线 `5297029`，已与 `origin/main` 同步；本轮归档与对账完成后作本地提交，不含 `git push`）
- **Runtime**: `package.json` `1.4.1`（含未发布 v1.5 / v1.5.1 / v1.6 候选增量，待发版前切换版本标识）；Schema v8；Node ≥24 LTS（CI 为 Node 24）

## 本次交接快照（2026-12-21）
> 以 `ac handoff show` 为准；本文件为阶段性人类可读快照，不替代 AC SQLite，亦不强制每次微调双写。

1. **新机状态重建与运营动作（前序会话）**：
   - 旧机遗失后，已在新机重建 AgentCarry 与 3 个兄弟仓的 AC 状态（4 仓 `ac doctor` 均 `0/0/0`），3 条 L1 规则经人工 TTY 晋升为 `active`（`L4_HUMAN_VERIFIED`），完成 4 仓 `ac backup` + `ac backup verify`（576K 本地快照，建议异地同步一份）。
   - 重置 `DOGFOOD-14D`（`in_progress`，rev=3，周期 `2026-12-21..2027-01-03`，due `2027-01-04`），重配 `d14.mjs`、`dogfood-14d.md`、全局 `omp`/`pi` 包装器与 `zsh`/`bash` `agy()` 包装器，验收策略已重新挂载。
   - 完成平台巡检、掘金/X 人工回复及 3 条 X 外联回复，并补充 `docs/launch/monitor-targets.json` 收件箱入口。
2. **四方全周期独立审计归档与联合裁决（本会话）**：
   - 已将 DeepSeek / GLM / OpenAI / Claude 四份脱敏独立审查原文原样归档至 `docs/reviews/2026-12-20-full-history-audit-review-card.md`，并完成联合裁决。
   - 裁决锁定：**冻结新功能扩张**；保留已合入的 `V16-M3/M4` 并补记解禁说明；下一次发版前优先完成 Phase B 清债（修复 `B-01` `self-test.mjs:1277` 回归、`H-04` `dogfood-self-test` 依赖被忽略文件与 `M-08` `XDG_CONFIG_HOME` 测试封闭、将两项自检纳入 CI/`prepublishOnly`、补 `9fc129f..HEAD` 定向 `PROC-01` 审计、更新 `SECURITY.md` 与离线恢复手册、对齐专题文档与双语 README/CAPABILITIES、切分明确版本号结束 `1.4.1` 身份混用）；`v1.5` 真模型 `four-cell --strict` 门禁改为按预算择机执行或显式降级为非阻断质量信号并在发布说明中诚实披露。
   - 已同步对账 `TASKS.md`（勾选 `V16-M3/M4`、拆分 4 项 P2 已交付与剩余项、清理 `ac export-docs` 幻影项与死链归档规则）。
3. **未改动**：未授权 `git push`；`AC-014` 保持 `suspended`；本轮未修改 `src/` / `test/` / `evals/` 代码。

## 最近验证（2026-12-21 实测）
- `ac doctor --json` → **PASS**（0 errors / 0 warnings / 0 info）
- `ac memory lint` → **PASS**（checked=3, findings=0，3 条新机 L1 锚点均有效）
- `node --test evals/dogfood-self-test.mjs` → **8/8 PASS**（本机通过，但已确认强依赖被 `.gitignore` 忽略的 `.omp/extensions/dogfood.js`，待 Phase B2 修复）
- `node evals/agent-bench/self-test.mjs` → **FAIL（exit 1）**（命中 `self-test.mjs:1277` S15 哨兵与 V16-M4 hook 语义冲突，已列为 Phase B1 首要修复项）
- `npm run typecheck` / `npm test`（168/168）/ `npm run evals`（6/6）→ 在 `5297029` 上由前序验证及独立只读审查复核通过（本轮仅改文档，未触碰代码）

## 当前约束与未决项
- 严守 `DEC-07`（质量零退化）、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限与公开仓库零本机路径纪律。
- 未授权 `git push`；`AC-014` 保持 `suspended`。
- `DOGFOOD-14D` 在 `2027-01-04` 到期前不要提前 `ac verify`（会失败并消耗尝试计数）；建议将 `~/.agentcarry/backups/` 定期同步至离机位置。
- 4 个 P2 `ready` 任务均已拆分明确剩余工作量（见 `TASKS.md`），其中高优先清债收口项集中在 `2026-12-20-full-history-audit-review-card.md` §6.4 Phase B。

## 下一步第一动作
1. **启动 Phase B1/B2 清债（功能冻结期）**：修复 `evals/agent-bench/self-test.mjs:1277`（对齐 V16-M4 hook 语义并补负向用例）、解耦 `evals/dogfood-self-test.mjs` 对 `.omp/` 忽略文件的依赖、在 `test/v151-setup-auto-native.test.ts` 中显式清理 `XDG_CONFIG_HOME`，并将两项自检接入 CI 与 `prepublishOnly`。
2. **推进 Phase B3–B6 发版准备**：对 `9fc129f..HEAD` 执行定向 `PROC-01` 审计；补齐 `SECURITY.md` 威胁模型与离线恢复手册；对齐专题文档与双语 README/CAPABILITIES；切分版本号并通过 3-OS CI 后按授权发布。
3. **持续 `DOGFOOD-14D`**：保持日常受监测会话至 `2027-01-03`，到期后执行验收。
