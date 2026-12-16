# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-16 14:04 (+08:00)
- **Stage**: **Step 0 文档减负与干净基线收口（三方设计评审裁决完成，准备启动 `ac backup` → `ac setup` 一键多宿主适配 → 本机先行 Dogfooding）**
- **Branch / Commit**: `main`（本机全局保持 `ac@1.4.1`，尚未 `git push`）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-15 — 2026-12-16 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`，待办状态见 `TASKS.md`。

1. **多视角记忆/上下文架构调研与 12 份外部评审裁决归档（`9e24ec2`）**：
   - 经 DeepSeek / GLM-5.4 / OpenAI 4 轮共 12 份报告交叉裁决，锁定 `v1.5` 范围严格为 **`M1 + M2`**（Schema v8 零迁移、零 `project.toml` 新键、零新依赖、静态前缀 100% 字节不变、`DEC-07` 质量零退化）；3:0 否决 `SIM-DOGFOOD-14D` 仿真路线，改采高龄 DB 种子配方 `R1–R3` + 反事实夹具 `S12–S15`；`M3`（`1A′` 事件型防腐烂）与 `M4`（只读历史 CLI + 多 Worktree 可见性）明确排入 `v1.6`；永久禁区 `NO-04`~`NO-06` 已写入 `PROJECT_SUMMARY.md`。
   - 详见 `docs/reviews/2026-12-15-memory-architecture-research-report.md` §8 与 `docs/reviews/2026-12-15-sim-dogfood-14d-feasibility-review-card.md`。
2. **`[V15-M1-COUNTERFACTUAL-EVAL]` 评测底座排雷与四格表门禁（`c150f56`）**：
   - 完成 `evals/agent-bench/` 5 颗真雷修复（白名单 env + 临时 HOME + 运行期内存持有 `oracle/` 磁盘零副本 + 信号/异常幂等恢复、`AC_BIN` 绑定与 `dist/` 全模块树 `dist-tree-v1` 构建摘要、严格单命令 `ac prime` 与逐行完整元数据匹配、精准首写与 `git status -z` 重命名解析、自然发现去剧透、`hook` 前置保缓存、`wallTimeMs` + `infraError` 分账）、`R1–R3` 配方、`S12–S15` 反事实夹具与 `cli.mjs four-cell` 零退化硬门禁。
3. **`[V15-M2-FIRST-EDIT-L2]` 首写前 L2 交付闭环（`4d593d5`）**：
   - 重排 `compilePrimeContext` 动态区优先级（保护 `active_handoff`、`in_progress`、显式/隐式焦点任务 `--task`/`handoff.taskId`、Top-1 Ready 保底，将匹配 L4 `scoped_l2` 提至普通 Ready 之前，受保护项不被剪枝提示反挤）；
   - 剪枝通告披露被裁 L2/Ready/Suspended ID（含 `full`/`compact`/`compact_l2`/`compact_count`/`none` 临界降级且可选诊断不挤占真实条目）；
   - 新增单目标只读规则补全页（`compileScopedL2RulesPage` / `primeScopedL2RulesPage`，`--path <file> --rules-page <n> [--rules-cursor <digest>]` 与 MCP `carry_prime` 等价、快照摘要防篡改、末页短尾优化、`RULES_PAGE_BUDGET_EXCEEDED` / `SINGLE_RULE_EXCEEDS_PAGE_BUDGET`）；
   - 新增有条件单行存在性提示（`2A′`，无 L2 严格 0 字节，支持 `--no-l2-hint` / `include_l2_hint: false`）并扩展 `delta-reminder` 精准指纹（含 `prunedScopedL2: [{id, rev}]`、`activeScopedL2Count`、`unmatchedL2HintShown`、`focusTaskId`）；MCP 工具总数保持 7 个，新增入参均先扫密钥零回显且拒绝控制/Bidi/行分隔字符。
4. **`PROC-01` 独立双盲代码审计全收敛（`d5a4029` → `38558a8` → `ab2c8bb` → `9b52c7f` → `117416c`）**：
   - **GLM-5.4** 第 2 轮裁决 `PASS WITH MINOR FIXES`（Blocker 0 / High 0；1200 组预算 fuzz + 800 组分页 fuzz + 598 组 9→10 页扫描 0 违例），其 8 项小残余均已清零；
   - **OpenAI** 经 6 轮定点终审正式签收 **`PASS`**（全部发现 100% `CLOSED`，新增问题 0，20/20 对照矩阵全过）；完整闭环账本归档于 `docs/reviews/2026-12-15-v15-m1-m2-code-audit-review-card.md`。

## 最近验证（全部 PASS）
- 红线边界（`9e24ec2..HEAD` 零迁移 / 零 manifest 键 / 零新依赖 / `git diff --check` / 零本机路径）→ `GUARDRAILS_OK`
- `npm run typecheck` → exit 0
- `npm test` → **133/133 PASS**（17 suites，0 fail，0 skipped；含 13 组 M2 专项与 v3–v8 旧库零迁移回归）
- `npm run evals` → **6/6 PASS**（`CACHE_PREFIX_STABILITY` 100%）
- `node evals/agent-bench/self-test.mjs` → **ALL 11/11 CHECKS PASSED**（含全部双盲审计回归哨兵）
- `ac doctor` → OK（`errors=0, warnings=0, info=0`）；当前仓 `staticPrefixSha256` = `37f672f98be3978fe5dea8bf0726c6dbd9df90dff47c05ecd78b716a5d8040e9`（与改前逐字节一致）

## 当前约束与未决项
- 严守 **`DEC-07`（质量零退化）**、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限与公开仓库零本机路径纪律。
- 本地 `main` 领先 `origin/main` 8 个提交（含 `M1 + M2` 与全部审计修复），尚未 `git push`；本机全局 `ac@1.4.1` 保持未覆写（保护 `DOGFOOD-14D` 纯基线）。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`；`V16-M3` / `V16-M4` 待 `v1.5` 闭环后立项。

## 2026-12-16 平台巡检、三方设计裁决与 Step 0 基线收口

- **社区平台巡检与 X 外联**：npm `@agentcarry/cli@1.4.1` 近 7 天 **1,617** 下载（较 12-15 +213）、掘金 **54** 阅读（+9）、CSDN **335** 阅读（+1）、Dev.to 6/5 无未读、Reddit `1yh3fbt` 仍待审；已通过 `browse` 发送 4 条 X 回复（`@dashen_wang` `2133066120991318159`、`@pradyum1916` `2133066196362854779`、`@ukrroot` `2133066271105393093`、`@kanishk04094` `2133066327015489835`，全部 200 OK）；私信箱需人工抽查。
- **Codex / DeepSeek / GLM 三方设计评审与主脑交叉裁决**（归档于 `docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`）：
  - 3:0 拍板「1 命令安全初始化 + 本机多宿主先行进入 Dogfooding」，砍掉 `ac onboard`、`ac export-docs`、默认 7 文档脚手架、第 8 MCP 工具 `carry_memory_search`；`PROC-02` 正式降级为可选重治理参考；
  - 现场实测锁定：`node:sqlite` 原生顶层 `backup()` 实现 `ac backup`（先保护本机 2 个 v7 库 + 2 个 v8 库）；`codex`/`opencode`/`agy`/`pi` 4/4 原生 `mcp add/list/remove` CLI 实现全局无损安全适配；仓库内 `AGENTS.md` 受控标记块 + 3 个严格 JSON 合入 + `--uninstall`；
  - 已完成 Step 0 文档减负与脱敏（修复 `docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md:16` 本机路径、`AGENTS.md` `ac prime --changed` 先手与 `.md` 使用表、`INDEX.md` 瘦身静态指针、`TASKS.md` 与 `PROJECT_SUMMARY.md` 同步）。

## 下一步第一动作（Next First Action）
- **AC Runtime Next**：`按三方裁决顺序实施 Step 1（ac backup + ac backup verify）与 Step 2（ac setup A1 仓库无损合入/--uninstall + A2 全局原生 CLI/TTY 一步确认/自检），通过全量单测与静态前缀校验后，再经授权备份本机 4 库并升级全局 ac 进入真实 Dogfooding。`
1. 实施 **Step 1（`B-min`）**：基于 Node 24+ `node:sqlite` 原生 `backup()` 实现 `ac backup` 与 `ac backup verify` 及 WAL 并发/权限/防入库单测。
2. 实施 **Step 2（`A1 + A2`）**：升级 `ac setup`（仓库内无损合入、`--uninstall`、本机 4 宿主原生 MCP CLI + 预检、TTY 一步 `[y/N]` 确认、配后自检）与 `doctor.ts` 降噪修正。
3. 完成后汇报全部验收证据，经用户确认后再执行本机 4 库备份、候选构建全局升级与 5 宿主 Dogfooding 实测（`v1.5` live `four-cell --strict` 与发版随后推进）。
