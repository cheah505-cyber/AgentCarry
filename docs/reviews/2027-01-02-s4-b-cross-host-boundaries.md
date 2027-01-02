# S4-B 独立取证 03｜跨宿主接续：Cursor IDE、Grok Build 与 OMP 往返边界

2027-01-02 · `STRATEGY-S4-B` · [研究总纲](../strategy-s4.md) · [G2 交叉核查](2027-01-02-g2-calibration.md) · [S4 A/B/D 前两轮观察](2027-01-01-s4-resume-observations.md)。定向补核 `G2-Q03` 与 OMP 原生导入补正后的跨宿主能力矩阵；仅依据官方文档、仓库源码与既有归档实测，**未修改代码或运行未授权桌面实机测试**。

## 1. 核心观察与结论边界

**单向跨框架导入已成红海（Grok Build TUI、Codex CLI、OMP 均已提供），但三者均止步于“生成新副本的单向迁入”，均未解决 `A→B→A` 回切旧会话对账、已归档/已完成任务漂移拦截与不复制历史权限。同时，AC 面向 Cursor Desktop IDE 并非空白，现有 `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` 仅缺一次低成本实机验证，不应盲目开发重型 IDE 插件或追逐不稳定的桌面 Hook。**

- **不可推断项**：本轮对 Cursor Desktop IDE、Grok Build TUI 与 OMP `v19.9.2` `/resume @claude|@codex|@agy` 的判断基于官方文档与源码（`文档声明`），**未在本机执行上述三者的实机往返跑测**；AC 既有 5 组 Tier-1 跨宿主签收均为 `2026-12-09/10` 在 AC `v0.1b`–`v1.2` 完成，不能直接等同于 `v1.6.8` 全宿主实机通过。

## 2. 三个定向补核对象（回应 `G2-Q03` 与 G2 竞品修正）

### 2.1 Cursor Desktop IDE vs Cursor CLI

| 维度 | Cursor Desktop IDE（Editor / Agents Window） | Cursor CLI（`cursor-agent`） | AC 现有盘点（源码与文档） |
| --- | --- | --- | --- |
| **规则与 MCP 入口** | 支持 `.cursor/mcp.json` 与 `.cursor/rules/*.mdc`（`文档声明`） | 支持 `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc`（**已实测**：`cursor-agent 2026.12.04`，AC `v1.0`，`src/adapters/index.ts:76`） | `ac setup --apply` 已自动生成 `.cursor/mcp.json` 与 `alwaysApply: true` 的 `.cursor/rules/agentcarry.mdc`；`src/adapters/setup.ts:339` 同时探测 `cursor` 与 `cursor-agent` 二进制。 |
| **生命周期 Hook 差异** | `.cursor/hooks.json`（`"version": 1`，camelCase `sessionStart`/`beforeSubmitPrompt`/`preToolUse`）；`beforeSubmitPrompt` 较稳定，Agents Window 下 `sessionStart` 存在首轮未注入边缘报告（`文档声明/社区报告`） | 多 `.json` 配置，非交互 `-p` 模式常跳过 `beforeSubmitPrompt`，ACP 模式常跳过 `sessionStart`（`文档声明/社区报告`） | `src/adapters/index.ts:70-73` 如实将 `sessionStartInjection`/`postCompactRecovery` 标为 `false`，走 `rules-bridge` + `stdioMcp`。 |
| **AC 真实缺口与策略** | **从未实机验证**（`README.md:288,361` 明确标注 `untested`） | 缺 `v1.6.8` 复签（原签收在 `v1.0`） | **先做零代码实机验证，不急于开发桌面 Hook**：只需在 Cursor Desktop IDE 中实测现有 `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` 能否在首轮自动调 `carry_prime`，即可验证最低成本覆盖方案。 |

### 2.2 Grok Build（2026-11-30 由 Cursor 合并更名）

- **原生跨工具能力（`文档声明`）**：Grok Build TUI（`grok` CLI）提供 `/import-claude`（导入权限、环境变量、MCP、hooks、`CLAUDE.md`）、`/resume-claude [session]`、`/resume-codex [session]` 与欢迎页 `Ctrl+U` 会话选择器。
- **往返与治理边界**：
  1. **单向迁入、无回切写回**：未见将 Grok Build 新进度写回仍打开的 Claude Code / Codex 会话协议；`/resume-*` 是生成副本还是原地改写原 JSONL 为`未知`；Desktop Agents Window 是否与 TUI 对等支持 `/resume-*` 为`未知`。
  2. **权限放大风险**：`/import-claude` 直接导入原权限、环境变量与 hooks，与 AC “不跨宿主自动复制历史授权”（`DEC-04`）及 G2 独立技术原则相反。
  3. **AC 现有姿态**：`src/adapters/index.ts:190` 曾对 `grok 1.0.112` 做过隔离 `grok mcp add/list/list-tools/remove` 验证，但 `src/adapters/host-native-mcp.ts:50-55` 经 B3 审计主动降级为 **Tier-3 `manual_only`（probe-only）**，直至 `~/.grok/config.toml` 持久化语义稳定。**建议继续保持 `manual_only`，不抢跑自动写入。**

### 2.3 OMP（`can1357/oh-my-pi`，MIT，`v19.9.2`）

依据 `can1357/oh-my-pi` 官方文档 `docs/session-operations-export-share-fork-resume.md:427-495`（2027-01-02 GitHub API 核实）：
- **强原生能力（对 AC 构成最强开源单宿主对照）**：
  - 会话内多模型角色路由（`slow`/`advisor`/`smol`/`judge`）消灭了“仅换模型”的跨宿主需求；
  - `--restore` 支持崩溃后恢复未完成回合（`INTERRUPTED_TURN_ERROR` + `omp_restore=1`）；
  - `/resume @claude`、`/resume @codex`、`/resume @agy` 原生打开外部会话选择器，**转换并持久化为全新的 OMP 会话身份**（`line 441`）。
- **明确无法替代 AC 的往返与安全边界**：
  1. **单向新副本，无 `A→B→A` 回切对账**：导入后生成独立 OMP 会话，不写回 Claude/Codex/Antigravity，也不检测原宿主会话因 OMP 后续修改、完成或归档任务而过期；
  2. **导出无脱敏**：官方文档明确提示 HTML `/export` 与 `/dump` JSON 侧车**不脱敏、不加密**，可能含原始上下文与凭据（`lines 65, 95`），与 AC 写前扫描凭据（`DEC-04`）定位不同；
  3. **体量与生态约束**：仅适合愿意把主工作台迁入 OMP 的用户，无法服务因专有 Harness/IDE 工具链留在 Claude Code / Codex / Cursor 的用户。

## 3. 六类跨宿主接续场景能力与损失矩阵

| 场景 | 典型损失（无 AC 时） | 最强原生 / 开源替代 | 原生替代边界（文档 / 实测 / 未知） | AC 当前位置与真实增量条件 |
| --- | --- | --- | --- | --- |
| **1. 同框架换模型** | 低；偶发宿主状态机缺陷（如 `opencode#69235` `/undo` 丢失、`#68314` 静默切贵模型） | OpenCode `v2.7.0`（200+ 模型）、OMP `v19.9.2`（多角色路由） | `实际观察/文档`：原生已闭环，偶发缺陷应反馈上游修复 | **无净增量（不做主战场）**：不应为单纯换模型引入 AC。 |
| **2. 同后端换端（CLI ↔ IDE/Web/云）** | 界面不可见、运行配置未延续（如 S1 `VS Code #354536`、`Copilot #5319`） | Claude Code CLI ↔ VS Code 扩展共享目录；Copilot 云沙箱跨端；Devin Cloud | `文档/Issue`：同厂生态内持续收敛；单宿主故障属上游职责 | **仅作观察**：若只在单一宿主故障下获益，优先反馈上游。 |
| **3. 跨框架单向（A→B 一次性迁入）** | 需手工贴上下文；429 中断时丢最后总结 | Grok Build TUI `/resume-claude\|codex`、Codex CLI `0.179.0` `/import`、OMP `/resume @claude\|@codex\|@agy` | `文档/第三方实测`：单向迁入已可用，但为静态副本且不验代码/任务状态是否仍有效 | **增量收缩**：仅在“无最后总结突发中断 + 附验证状态”时高于纯导入；纯搬聊天已不具壁垒。 |
| **4. 跨框架往返（A→B→A 回旧会话）** | 旧会话 A 不知 B 已完成/归档/改代码，误重做或覆盖 B 的进度（见 S4 R1/R2） | **尚无原生跨厂商双向回切方案**；最强非 AC 基线为 `Git + HANDOFF.md + 人工核对` | `实测（AC 四入口）/文档（竞品）`：原生导入均为单向；AC 的 Claude/Pi 入口可投递增量，但其余宿主无自动注入，且存在“省略 `expected_handoff_id` 回退”与“任务终态未随交接显式呈现”缺口 | **核心候选主战场**：须在 `S4-A/D` 已知缺口上对照 `Git + HANDOFF.md` 做等量实验验证净增量。 |
| **5. 并行多会话（同仓/同分支或多 worktree）** | 并发写同一文件或覆盖活动交接（如 G2 `E01`、S1 `Claude #120978`、S4 R1 step 5） | Git worktree 隔离 + 宿主各自独立目录 | `实测`：AC 已按 `(clone, worktree, branch)` 隔离 + 可选乐观锁 `HANDOFF_CONFLICT`；但省略预期 ID 仍可覆盖，且无工作区活跃写入租约 | **有条件增量**：安全隔离明确，但需解决 S4-C 暴露的切新分支初始化摩擦与可选乐观锁窗口。 |
| **6. 多日重开 / 长项目冷启动** | 遗忘否定方案、规则漂移、过期通过证据被误当有效 | Git log + `decisions.md` + CI 检查 | `实测`：AC `verify` 快照绑定 + L1/L2 路径规则 + `coldread` 提供确定性防漂移，但 `wake` 跨分支后 `prime` 不留唤醒摘要（S4-C 发现） | **依赖验证刚需**：仅对重视“防过期证据/防重踩旧坑”的中长项目有正增量，短任务不如纯 Markdown。 |

## 4. 反例与候选建议（不代表实施授权）

- **强反例**：如果用户愿意全面迁入 OMP 或 OpenCode，且只在单一宿主内切换模型（场景 1），或只需要把旧 Claude 会话一次性导入 Codex/Grok Build（场景 3），AC 的配置与维护成本大于收益——应当坦诚推荐用户直接使用原生工具。
- **候选建议（汇总至 S7/S9 裁决）**：
  1. **低成本验证（回应 `G2-Q03`）**：对 Cursor Desktop IDE **先不做新代码/新 Hook 适配**，仅排一次零代码实机冒烟测试验证现有 `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` 是否在 Desktop Agents Window / Editor 首轮生效；对 `grok-build` 维持 `manual_only`。
  2. **收敛适配面（降低 G2 警示的多宿主维护税）**：对外文档明确聚焦“Tier-1 跨框架往返主力组合”（如 Claude Code ↔ Codex CLI / Cursor / Antigravity / Pi / OpenCode），不承诺为每家快速变动的桌面私有 Hook 做深度定制，并择机补做一次 `v1.6.8` 跨宿主复签以替换 `v0.1b`–`v1.2` 旧记录。
  3. **S4 阶段收口判断**：至此 **S4 五项子专项（A/B/C/D/E）均已形成独立一手证据与反例记录**（A/B/D 两轮实测 + B 跨宿主补核 + C 三旅程实测 + E 决策连续性实测 + G1/G2 交叉核查），已满足进入 **S7 合稿（形成最终候选方案与取舍矩阵）→ S8 独立复审 → S9 负责人裁决** 的前提。
