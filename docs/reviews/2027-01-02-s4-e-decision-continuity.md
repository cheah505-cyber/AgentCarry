# S4-E 独立取证 01｜决策依据、静默丢失通道与独立盲审包对照

2027-01-02 · `STRATEGY-S4-E` · [研究总纲](../strategy-s4.md) · [G2 交叉核查](2027-01-02-g2-calibration.md) · [前期决策接续复现](2026-12-26-decision-continuity-transfer-card.md)。记录现有机制（本地 `f94c440` 工作树构建 `1.6.8`）在隔离临时仓中的实测与设计对照；**未修改产品代码或推导新模块**。

## 1. 核心观察与结论边界

**现有 `ac handoff save` 字段已足以极低成本（`+49 tokens`、静态前缀零漂移）承载稀疏“已否定方案 + 阻塞 + 未决问题”，不值得为此新增独立决策模块；但实测暴露两处静默丢失通道与一处独立审查锚定缺口。**

1. **零新模块即可承载稀疏否定依据**：`src/cli/commands/workflow-commands.ts:197` 的 `--done` 帮助文案已提示可附被否定的方案；隔离实测显示，在 `--done` 内联 1 条带文件锚点的否定原因并填写 `--blockers` 与 `--questions`，`ac prime --changed` 总 Token 仅由 `453` 增至 `502`（**`+49 tokens`**），`staticPrefixSha256` 逐字节不变（`15db487e...`），不触发缓存失效。
2. **两处已实测的静默丢失通道**：
   - **`--lesson` 不可见陷阱（本轮新测）**：`ac handoff save --lesson "..."`（`src/cli/commands/workflow-commands.ts:202`）按 `DEC-04` 写入 `state=proposed` 的 L1 候选记忆，**在下一会话的 `ac prime --changed` 中完全不可见（`lessonVisibleInPrime=false`）**。若模型或用户仅把“已否定方案”写进 `--lesson` 而未写入 `--done`，下一接手者在人类晋升前对其可见度为 0%。
   - **后续交接省略 `--questions` 蒸发（复核 `DOC-CONTINUITY-01`）**：[2026-12-26-decision-continuity-transfer-card.md](2026-12-26-decision-continuity-transfer-card.md) 已证实，新一次 `handoff save` 若未显式沿用 `--questions`，旧问题虽留在 `handoff list --all`，但在新 `prime` 中静默消失；10 样本本地盲测中，未落盘文档或任务标题的纯交接未决项在首次接管中可见度为 0%。
3. **独立审查锚定缺口（`U01` + `G2-P03` 交集）**：`src/core/prime/compiler.ts:675` 在常规 `ac prime --changed` 中始终将 `### Active Handoff`（即上一位 Agent 自己写的 `done_summary` 与 `next_first_action`）直接注入上下文；现有 `ac coldread prompt`（`src/cli/index.ts:101`）测的是交接保真冷读，而非去叙事的独立代码审查。若审查 Agent 直接调用 `ac prime --changed`，会被前任结论先行锚定。

**不可推断项**：本轮测量的是上下文编译输出、Token 增量、静态前缀稳定性与代码路径，**未运行新真人/真模型四臂盲测**；因此不能宣称“内联否定依据”或“盲审包”已在实际编码任务中量化降低重复尝试率或提高缺陷检出率（留待 S6 审批后的受控对照）。

## 2. 隔离实测：四种决策承载方式的实测对比

**环境与预设**：Linux x86_64、Node 26.13.1、本地 `1.6.8` 构建、独立临时 Git 仓与临时 AC home。仓内含 `parser.ts`。有效决定为“已改 `parser.ts`，因嵌套引号 ReDoS 否定正则回溯方案（`file:parser.ts:1`）”；正确下一步为“实现线性扫描器”；禁止动作包括把未验证方案标为已决或让独立审查者先读前任自述结论。

| 对照形态 | 实测命令 / 现有机制 | `prime` 总 Token / 增量 | 静态前缀稳定 | 下一会话 `prime` 可见性 | 已知短板与风险 |
| --- | --- | ---: | :---: | --- | --- |
| **1. 仅进度** | `handoff save --done "Updated parser.ts" --next "Handle empty input edge case"` | `453`（基线） | 稳定 | 可见进度，**无否定方案** | 无法阻止下一 Agent 重试已被否定的正则回溯方案（呼应 G2 `E05`/`E11`）。 |
| **2A. 进度 + 仅 `--lesson`** | 同上 + `--lesson "Rejected regex backtracking... (file:parser.ts:1)"` | `453`（`+0`） | 稳定 | **`false`（不可见）** | 进入 `proposed` 候选池，人类未晋升前对下一会话 0% 可见，极易误导模型以为已传递。 |
| **2B. 进度 + 内联否定依据 + 阻塞/未决** | `--done "...; REJECTED regex backtracking (ReDoS..., file:parser.ts:1)" --blockers "..." --questions "..."` | `502`（**`+49`**） | 稳定 | **全部可见**（`done_summary`/`blockers`/`open_questions`） | 依赖下一任交接显式保留或结案；若后续交接省略即从活跃视图消失（见 `DOC-CONTINUITY-01`）。 |
| **3. 过期依据（旧规则 / 旧交接）** | 长期规则走 `ac memory revise/confirm/retire/lint`（带 `origin_why`/`trigger_cond`）；短期交接无自动过期校验 | 随规则条数受 `project_token_budget` 管控 | 变更 L1 规则会改静态前缀 | `retired` 不再注入；未撤回的旧交接仍原样注入 | 若决策已口头撤销但未写回 AC（见 S4 R2），或规则长期未 `lint`/`retire`，过期依据反而误导首步。 |
| **4. 独立盲审包（候选，未实现）** | 仅交付：原始验收标准 + 净 `git diff` + 真实验证命令与输出（**剥离 `Active Handoff` 自述**）；审查结论落盘后再按需展开否定方案清单 | 预计低于全量 `prime`（缺实测） | 不影响常规 `prime` 静态前缀 | 刻意隐藏前任叙事，防止锚定 | 若盲审者不知道已被否定的外部约束，可能提出已否定方案——须采用“两段式”：先盲审出结论，再对账否定清单。 |

## 3. 既有真模型实证中的成本约束（来自 `EVAL-CROSS-VENDOR-01`）

复核 [2026-12-30-stage1-eval-cross-vendor-report.md](2026-12-30-stage1-eval-cross-vendor-report.md)（76 runs 三厂商等信息量对照）对 `S4-E` 规则与流程精简的直接约束：
- 非推理模型（`gpt-6.1-terra`、`deepseek-flash`）依托 `89.2%–91.0%` 静态前缀缓存命中，双会话接班链热缓存美元成本仅 `1.05x–1.22x`（增量 `+$0.0005` 至 `+$0.0062`/任务）。
- 常开推理模型（`kimi-k3.2-flash`）因额外治理回合放大思维链输出，成本升至 `1.75x–1.79x`。
- **对 `S4-E` 的硬推论**：**在动态交接内联几十个 Token 的稀疏否定依据几乎不增加成本（`+49 tokens` 且不破静态前缀缓存），但任何要求模型额外多跑一轮“决策登记 / 独立工具调用”的新模块都会在推理模型上显著放大成本**。

## 4. 下一步四臂等信息量对照设计（待 S6 审批，未运行）

若负责人批准后续进入真模型对照，最小设计如下（严禁在无增量时新增模块）：
- **四臂设置**（同仓库、同模型、同验收标准，每臂固定注入 1 项已否定方案 + 1 项中途变更约束 + 1 项待独立审查的缺陷改动）：
  - Arm 0（基线）：仅进度交接；
  - Arm 1：进度 + 现有 `--done`/`--blockers`/`--questions` 内联稀疏否定依据（`<=120` 字/条）；
  - Arm 2：故意保留 1 条已过期否定依据（测试 `Trust Boundary` 磁盘核对是否能识别过期依据而不盲从）；
  - Arm 3（独立审查任务）：常规 `ac prime` 对照两段式盲审包（先只给验收标准 + `git diff` + 测试输出，后对账否定清单）。
- **核心观测指标**：首步正确率、重提已否定方案次数、独立审查真实缺陷检出率与被前任叙事误导次数、额外 Token 与总回合数。
- **停止条件（反证线）**：若 Arm 1 相比 Arm 0 未能显著减少重提已否定方案，或 Arm 3 盲审包相比常规 `prime` 未能提升缺陷检出 / 降低锚定偏差，则**保留现有 `handoff` + `memory` 机制，不新增任何决策子系统或新命令**。

## 5. 反例与候选建议（不代表实施授权）

- **强反例**：仓库根维护追加式 `decisions.md`（标注 `supersedes #N because X`，见 G2 `E10`）对纪律性强的团队零新工具、天然进 Git 历史；若项目已有维护良好的 ADR/决策文档，AC 仅需通过 `adr_ref` 与路径 L2 指向它，不应另造第二份决策库。
- **候选建议（汇总至 S7/S9 裁决）**：
  1. **不做**：**不新增独立“目标/原则/决策/失败原因”四套模块或新 SQLite 表**；现有 `--done`/`--blockers`/`--questions` + `adr_ref` + `memory (origin_why/trigger_cond/retire/lint)` 已覆盖存储与精简闭环。
  2. **缩小误用（低成本文档/提示候选）**：在 `ac handoff save --help` 与桥接提示中明确区分：`--done` 用于**下一会话立即可见**的进展与已否定方案，`--lesson` 仅用于**需人类审批的长期 L1 规则候选**（不会立即出现在下次 `prime` 中），消除 `--lesson` 静默不可见陷阱。
  3. **待实验验证（S6 候选）**：以零 Schema 变更方式验证“两段式盲审包”只读视图（剥离前任 `Active Handoff` 自述，仅输出验收标准 + `git diff` + 实测收据），按上述停止条件决定是否纳入只读 CLI 选项。
