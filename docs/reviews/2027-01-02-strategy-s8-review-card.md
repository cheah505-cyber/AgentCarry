# S8｜AgentCarry 战略研究综合决策卡（S7）跨厂商独立复审任务卡（DeepSeek / Kimi）

2027-01-02 · `STRATEGY-RESEARCH-01` · **跨厂商盲审任务卡（给 DeepSeek / Kimi 等非 Gemini 独立审查者）**。直接执行本卡并返回一份中文 Markdown 独立复审报告，不只列计划。严禁迎合 S7 结论；仅审阅给定文档与仓内公开代码（若仅收到打包文档、无法直读源码或联网，凡未核实处一律标`未知`，禁止补造）。不修改代码、不改项目或宿主配置、不联系外部用户。

---

## 复审背景与立场

AgentCarry（AC）已完成 S1（市场与 9 入口初筛）、G1/G2（Gemini 两轮外部战略研究及交叉核查）及 S4 五项专项（A 阶段交接 / B 跨宿主 / C 易用性 / D 连续性与治理 / E 决策连续性），并合稿产出 [S7 综合决策卡](2027-01-02-s7-strategy-synthesis-card.md)。

**你的唯一职责是扮演“挑刺者 / 反对派（Red Team）”**：假设 S7 存在同源模型盲区、维护者沉没成本偏见、把“本地合成接口可见”高估为“真实用户/模型会用且有效”的跳步，以及隐藏的架构红线回归风险。请逐项检验并尽量证伪 S7 的建议。

### 必读输入材料（若离线外发，请随本卡一并打包）
1. 主审对象：`docs/reviews/2027-01-02-s7-strategy-synthesis-card.md`（S7 综合决策卡）
2. 项目红线与决策底稿：`PROJECT_SUMMARY.md`（`DEC-01..07`、`NO-01..06`、`PROC-01..02`）
3. 核心证据支撑：
   - `docs/strategy-research.md`、`docs/strategy-s4.md`
   - `docs/reviews/2027-01-01-g1-calibration.md`、`docs/reviews/2027-01-02-g2-calibration.md`
   - `docs/reviews/2027-01-01-s4-resume-observations.md`
   - `docs/reviews/2027-01-02-s4-c-usability-observations.md`
   - `docs/reviews/2027-01-02-s4-e-decision-continuity.md`
   - `docs/reviews/2027-01-02-s4-b-cross-host-boundaries.md`
4. （若可访问仓库源码，抽查核验）：`src/core/db/handoff-repo.ts`、`src/core/capsule/checkpoint.ts`、`src/core/prime/compiler.ts`、`src/adapters/setup.ts`、`src/adapters/host-native-mcp.ts`、`src/adapters/index.ts`。

---

## 五大必查反驳靶点

### 1. 证据跃迁与“合成测试幻觉”审计
- S4-A/B/C/D/E 的新观察全部来自本地临时 Git 仓合成测试（0 真人受试者、0 新真模型跑测）。
- 逐项核查：S7 在哪些结论上把“CLI/MCP/Pi 接口返回了某行文本”隐蔽地外推成了“真实模型会读、会遵守、且能降低返工”？
- S7 提出 `C1`（`handoff save` 写检查点 + `wake` 摘要进 `prime`）、`C2`（交接附带任务终态）、`C3`（`--done` vs `--lesson` 区分 + 两段式盲审包）时，哪些是**确凿事实缺陷**，哪些只是**未经证实的假设**？

### 2. 沉没成本与 `S9-D02`（“先小修再外测” vs “先测后改”）
- S7 在 `S9-D02` 中建议：**先做 C1 + C2 + 已知同键并发 P0 的最小修复，再跑 S6 对照实验（实验 1/2）**。
- 请正面反驳这一排序：如果“零修改现状”连纯 `Git + 40 行 HANDOFF.md` 都打不赢，先做 C1/C2 是否只是延后证伪的沉没成本续投？反过来，如果不修 C1/C2 就去测外部用户，是否真的会污染实验结果？给出你认为最严格的执行顺序与硬停线。

### 3. 17 个热门 Agent 适配排期反驳（`S9-D03`）
- S7 第 4 节盘点了 17 个热门 Agent（Codex、agy、Claude Code、Gemini、Pi、OMP、OpenCode、DeepSeek Harness、Cursor、Grok Build、GitHub Copilot、Cline、Hermes、OpenClaw、Kimi Code、MiniMax Code、Zcode），并建议**不排期开发新私有宿主适配器**（仅对 Cursor Desktop IDE 做 1 次零代码冒烟，对 Grok Build 维持 `manual_only`，其余未深度适配宿主统一走 `AGENTS.md`/`SKILL.md` + CLI + MCP 兜底）。
- 请尖锐质询：
  1. 在无自动启动/中断 Hook 的宿主（如 Codex、Cursor Desktop、OpenCode、DeepSeek Harness、Kimi Code、MiniMax Code）上，依赖用户或模型主动调用 `ac prime` / `ac handoff save` 是否必然导致极高漏用与弃用？
  2. 如果必须从这 17 个里选 **至多 1–2 个**投入真实适配或复签，应该是谁、为什么？如果一个都不该排期，给出比 S7 更硬的理由。

### 4. 架构红线、安全边界与预算退化审计
对照 `PROJECT_SUMMARY.md` 中的 `DEC-02/03/04/06/07`、`NO-01..06`、`PROC-01`：
- `C1` 若让 `ac wake` 在新分支 `ac prime` 中呈现旧分支摘要，是否隐含破坏 `DEC-04` 跨分支隔离、引入信任边界污染或制造第二事实源（`NO-06`）？
- `C1` 若在每次 `ac handoff save` 中同步写恢复检查点，在 100k+ 大仓或慢盘环境下是否存在性能/锁竞争回退？
- `C2` 若收紧 `expected_handoff_id` 或在 `prime` 中追加任务终态行，是否会破坏旧脚本/MCP 7 工具兼容性（`DEC-06`）或挤占低预算下的动态尾裁剪空间（`PRIME-BUDGET-01`）？
- `C3` 的两段式盲审包是否会引入新命令膨胀或与现有 `ac coldread` / `ac prime` 产生概念重叠？

### 5. 商业定位与 G1/G2 遗漏复核
- 核查 S7 第 5 节：G1（`G-P01..03`、`G-Q01..08`）与 G2（`G2-F01..08`、`G2-I01..05`、`G2-P01..05`、`G2-Q01..06`）中，有没有哪条**尖锐反证或尖锐未决问题**被 S7 轻描淡写、偷换概念或悄悄丢弃？
- 对 `S9-D01`（开源低摩擦个人口碑 vs 团队验证/审计治理层）提出你的独立判断：S7 选 (A) 但同时保留 L3 重验收，是否仍陷入 G2 `G2-Q04` 警告的“两边讨好、两边落空”？

---

## 交付格式：《S8｜AgentCarry 战略合稿（S7）独立复审报告（DS / Kimi）》

1. **总体复审裁决（三选一）**：
   - `PASS（直接进入 S9 裁决）`
   - `CONDITIONAL_PASS（修正指定项后进入 S9）`
   - `REJECT（打回 S7 重合稿）`
   并用不超过 5 句话给出决定性理由。
2. **编号质疑台账（`S8-F01` 起连续编号）**：每条列 `级别（BLOCKING / HIGH / MEDIUM / NOTE）`、`靶点`、`S7 原文位置`、`反驳依据与证据位置`、`修正要求或反转条件`。
3. **对 `S9-D01`–`S9-D06` 的逐项独立表态表**：列 `编号`、`S7 建议`、`S8 独立立场（赞成 / 修正 / 反对）`、`一句硬理由`。
4. **17 个 Agent 适配排期独立意见**：明确回答“排不排期、排谁、何时排、停线是什么”。
5. **保留给负责人的未决项（`S8-Q01` 起连续编号）**：所有无法仅靠文档裁决的分歧，禁止替负责人拍板，禁止含本机路径或凭据。
