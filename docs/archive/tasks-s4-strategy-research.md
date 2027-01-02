# AgentCarry（智续）S4 战略研究任务无损归档（2027-01-02）

> **只读无损归档**：战略研究期已随 [S9 终局决策卡](../reviews/2027-01-02-s9-final-decision-card.md) 正式收口。以下 6 条研究任务条目自 `TASKS.md` 逐字迁出（仅适配相对链接 `docs/reviews/` → `../reviews/`），原研究方案文档已同步无损归档至 [strategy-research.md](strategy-research.md) 与 [strategy-s4.md](strategy-s4.md)。
> - **AC SQLite 状态说明**：上述 6 项均为无代码验收命令（`Acceptance: none`）的纯研究任务，已于 2027-01-02 在 AC SQLite 中通过 `ac task cancel` 诚实归档为 `archived`（保留全部历史修订与审计事件，未伪造 `verify` 证据）。

---

- [x] **`STRATEGY-RESEARCH-01`** | status: `archived`（原 `in_progress`） | priority: `P0` | **S9 终裁已拍板（研究期收口，转入 3 步外部验证期）**：见 [1 页终局决策卡](../reviews/2027-01-02-s9-final-decision-card.md)（历史底稿：[S8 四方复审](../reviews/2027-01-02-s8-adjudication-card.md) · [23 场 Kill-Test](../reviews/2027-01-02-killtest-4arm-report.md) · [Stage 1 24h 检查](../reviews/2027-01-02-stage1-24h-check.md)）。当前唯一主线：**直接放弃 `X`；对外单点押 L3 确定性防篡改验收（先实测陌生人首演耗时与多提交边界 → 60 秒公开 Demo + README 首屏 + 补齐 v1.6.8 Release + 精准回访社区）**；代码安全债与八批整改延至第 3 步干净分支发 `v1.6.9` 前统一收口，继续保留当前工作树 D4 现场。
- [x] **`STRATEGY-S4-A`** | status: `archived`（原 `suspended`） | priority: `P0` | 阶段性交接与非计划中断（研究期已随 S9 收口）。
- [x] **`STRATEGY-S4-B`** | status: `archived`（原 `in_progress`） | priority: `P0` | 换模型、换端、跨框架往返与原生替代（已完成 [Cursor IDE/Grok/OMP 补核](../reviews/2027-01-02-s4-b-cross-host-boundaries.md)，研究期已随 S9 收口）。
- [x] **`STRATEGY-S4-C`** | status: `archived`（原 `in_progress`） | priority: `P0` | 首次价值、自动化与可感知收益（已完成 [三旅程实测](../reviews/2027-01-02-s4-c-usability-observations.md)，研究期已随 S9 收口）。
- [x] **`STRATEGY-S4-D`** | status: `archived`（原 `suspended`） | priority: `P0` | 连续性与治理：状态冲突、过期与未知结果（研究期已随 S9 收口）。
- [x] **`STRATEGY-S4-E`** | status: `archived`（原 `in_progress`） | priority: `P1` | 决策依据与规则精简对照（已完成 [决策连续性与盲审包取证](../reviews/2027-01-02-s4-e-decision-continuity.md)，研究期已随 S9 收口）。
