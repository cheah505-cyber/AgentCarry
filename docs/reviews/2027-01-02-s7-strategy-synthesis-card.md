# S7｜AgentCarry 战略研究综合决策卡（供 S8 独立复审与 S9 负责人裁决）

2027-01-02 · `STRATEGY-RESEARCH-01` · **阶段合稿，不是开发、发版或外部招募授权。**

**证据链索引**：
- 研究纲领与需求基线：[首轮取样协议与 U01 证言](../strategy-research.md) · [S4 五项研究总纲](../strategy-s4.md) · [项目长期决策地图](../../PROJECT_SUMMARY.md)
- 外部市场与双轮独立复核：[S1 首轮证据](2027-01-01-market-ecosystem-s1.md) · [G1 核查](2027-01-01-g1-calibration.md) · [G2 任务卡](2027-01-01-strategy-g2-card.md) · [G2 交叉核查](2027-01-02-g2-calibration.md)
- S4 五专项本地与一手源取证：[A/B/D 观察 02](2027-01-01-s4-resume-observations.md) · [S4-C 易用性三旅程](2027-01-02-s4-c-usability-observations.md) · [S4-E 决策连续性与盲审包](2027-01-02-s4-e-decision-continuity.md) · [S4-B 跨宿主与 IDE/Grok/OMP 边界](2027-01-02-s4-b-cross-host-boundaries.md) · [既有 76-run 跨厂商成本基线](2026-12-30-stage1-eval-cross-vendor-report.md)

---

## 1. 一页结论（S7 综合判断）

1. **使命不变，战场大幅收敛**：维持“跨模型、跨 Agent 框架接续与治理并重”的核心使命（`DEC-04`/`DEC-07`），但不再以“通用多模型聊天同步”或“多工作树重审批平台”定位。开放多模型宿主（OpenCode `v2.7.0`、OMP `v19.9.2`）已消灭“仅换模型”的跨工具需求；单向导入（Grok Build TUI `/resume-*`、Codex CLI `0.179.0` `/import`、OMP `/resume @claude|@codex|@agy`）已覆盖“一次性迁入”。**AC 唯一具结构性差异化的主战场是：专有宿主间高频 `A→B→A` 往返时的无最后总结突发中断恢复 + 防过期状态/防重做 + 快照绑定验证与独立盲审。**
2. **最大痛点不在缺重型模块，而在 4 处低成本高杠杆体验/状态断层**：本轮实测表明，AC 现行 L1 基础交接已做到 `0.67 s`、0 审批、0 `git status` 污染，且现有 `--done` 字段内联否定方案仅增 `+49 tokens` 且静态前缀零漂移；**真正拉低体验与安全一致性的反而是 4 处具体断层**：
   - `handoff save` 未同步写恢复检查点 → 非 Claude 宿主中断后 `prime` 仅显 `UNKNOWN (no_checkpoint)`（`S4-C`）；
   - 切新分支 4 条常用命令全报错，且按文档做完 `hibernate → init → wake` 后 `prime` 的 `Active Handoff` 仍空（`S4-C`）；
   - 交接关联任务已 `done`/`archived` 时，四入口仍原样交付旧下一步；省略 `--expected-handoff-id` 仍可静默回退活动指针（`S4-A/D`）；
   - `handoff save --lesson` 落入 `proposed` 候选池对下次 `prime` 完全不可见，且常规 `prime` 注入前任自述导致独立审查被锚定（`S4-E`）。
3. **商业化与市场规模仍属“未证实”，须先凭实证定线**：公开渠道无任何独立跨 Agent 接续工具的留存或付费转化实证，且社区对纯交接/路由付费意愿极弱（`G2-F07`）。同时当前存在尚未启动的 `STAGE1-GATE-01`（真实用户试用回访）与 8 批暂停的可靠性整改（含已知同键并发 P0）。**未经 S8 独立复审与 S9 负责人裁决，不恢复产品代码开发，不扩大宿主 Hook 适配面。**

---

## 2. 候选方向四分法清单（继续 / 缩小 / 替代 / 不做）

| 分类 | 候选事项 | 证据支撑 | 约束与反例 | 停止线 / 退出条件 |
| --- | --- | --- | --- | --- |
| **继续（高杠杆收敛候选）** | **C1. 修复 `handoff save` 基线检查点与 `wake` 跨分支摘要断层** | `S4-C` 实测：`handoff save` 后改文件显 `UNKNOWN`；`wake` 后 `prime` 丢唤醒摘要。 | 严守 `DEC-04`：跨分支仅呈现只读来源标注，不迁移任务状态或验收证据（对齐 `HANDOFF-BRANCH-01`）。 | 若跨分支只读摘要引发误判或串味，立即撤回默认展示改为显式参数。 |
| **继续（高杠杆收敛候选）** | **C2. 修复交接关联任务终态展示与乐观锁覆盖窗口** | `S4-A/B/D` R1/R2 四入口实测：任务 `done`/`archived` 后旧下一步仍被投递；但须保留“X 归档、交接合法转向 Y”反例。 | 严守 `DEC-06` 静态前缀零漂移；不靠猜文本自动删交接。 | 若附加终态行不能降低重做已结束任务，停止扩展数据模型。 |
| **继续（低成本验证候选）** | **C3. 明确 `--done` vs `--lesson` 语义，并评估两段式只读盲审包** | `S4-E` 实测：`--done` 内联否定方案仅 `+49 tokens`；`--lesson` 进 `proposed` 对下次 `prime` 不可见；常规 `prime` 锚定审查者。 | 严守 `NO-06`、`DEC-06`（不新增 SQLite 表、不破 MCP 7 工具上限）。 | S6 盲测中盲审包若未提高缺陷检出或降低锚定，仅保留流程提示，不加新命令。 |
| **继续（卫生与实机验证）** | **C4. 补齐发布口径（`v1.6.8` Release / 清 `next` tag）+ Cursor Desktop 零代码冒烟** | `G2-Q01` 实测：GH Release `v1.6.7` 滞后于 npm/`main` `1.6.8`；`S4-B` 确认 `.cursor/mcp.json`+`.mdc` 已存在仅缺桌面实测。 | 需负责人授权发版；Cursor Desktop 先不写新 Hook 代码。 | 若 Cursor Desktop 不加载现有 `.cursor/mcp.json`+`.mdc`，再单列成本评估是否投入。 |
| **缩小** | **S1. 宿主适配面收敛至“标准协议分层 + 少量深度核心宿主”** | `S4-B` 与 `G2`：多宿主私有 Hook 协议变动极快且维护税高（见第 4 节 17 宿主盘点）。 | 不为尚未验证跨宿主需求的新工具写专属自动全局写入器；`grok-build` 维持 `manual_only`。 | 仅当某宿主在外部试用中出现真实高频往返需求，才升级适配层级。 |
| **缩小** | **S2. 首屏 CLI 认知税与 L1/L3 心智分层** | `S4-C`：`README.md:27-63` 已零审批优先，但 `ac --help` 一次列 26 条命令、`task add` 报错不指明错参数。 | 不弱化 `DEC-04` L3 审批与 `DEC-07` 验证严格度。 | 不以削弱安全边界换取一步省事。 |
| **替代（明确推荐外部方案）** | **A1. 同宿主换模型与一次性单向迁入交由原生/开放宿主解决** | `S4-B`、`G2-F02/F03`：OpenCode `v2.7.0`、OMP `v19.9.2`、Grok Build TUI、Codex `0.179.0` 已覆盖。 | 文档如实告知用户适用边界，单分支极短任务推荐纯 Git + `HANDOFF.md`。 | 若主流专有厂商推出双向实时互通协议，需重估 AC 整个接续定位。 |
| **不做（明确否决）** | **N1. 不做泛化自动对话记忆、全量聊天搬运或后台 LLM Observer** | `NO-01`/`NO-04`、`G2-F06`（100 条自动记忆含 24 噪音/26 错锚/0 否定方案）、`G2-F05`（退出 Hook 1.5s–3s 禁调 LLM）。 | 坚持确定性本地零模型架构。 | 除非改变项目根本架构红线（需 S9 显式推翻 `NO-04`）。 |
| **不做（明确否决）** | **N2. 不新增独立“目标/原则/决策/失败原因”四套模块或新 SQLite 表** | `S4-E` 实测：现有 `handoff` + `memory` + `adr_ref` 已以 `+49 tokens` 覆盖，额外工具回合会放大推理模型成本（`1.79x`）。 | 遵循 `DEC-06` 防膨胀。 | 仅当 S6 四臂对照证明内联结构显著失效时重开。 |
| **不做（明确否决）** | **N3. 不默认自动重试外部动作、不默认覆盖旧交接、不跨宿主复制历史授权、不把重审批压进 L1 日常交接** | `DEC-04`、`G2` §4.5、G2 `E01`/`E03` 与 S4 R1/R2。 | 治理下沉为无感确定性护栏；L3 仅留策略/保护路径/全局写入/强制恢复。 | 红线项，不得妥协。 |

---

## 3. 五项 S4 专项证据与冲突保留总表

| 专项 | 核心实测结论（已证实） | 明确未证实 / 未知项 | 保留的分歧与反例 |
| --- | --- | --- | --- |
| **`S4-A` 阶段交接** | 检查点只记现场、不补口头撤销决定；`handoff save` 自身不落检查点致中断显 `UNKNOWN`；退出 Hook（Claude 默认 1.5s、Codex 3s）不可调 LLM。 | 阶段触发识别率、真人 429 中断真实补述耗时。 | 口头无文件变更（分支 α）与外部动作结果未知（分支 β）无法仅靠 Git 还原，必须保留 `UNKNOWN`/`EXTERNAL_PENDING` 显式待核态。 |
| **`S4-B` 跨宿主接续** | CLI/MCP/Pi/Claude 四入口均可交付新交接；Grok Build、Codex、OMP 均仅有单向导入且生成新副本；AC 仅 Claude 与 Pi 扩展具备自动注入/回调。 | Cursor Desktop IDE、Grok Build、OMP `v19.9.2` 实机往返行为；真实多宿主模型首步行动率。 | 单宿主开放框架（OpenCode/OMP）是换模型场景的强反例；不应把单一宿主缺陷当成 AC 长期护城河。 |
| **`S4-C` 易用性** | L1 交接 `0.67 s`、0 审批、0 `git status` 污染；切新分支 4 命令全报错；`hibernate → init → wake` 后 `prime` 仍无交接摘要。 | Node `>=24.0.0` 真实首次安装流失率（`G2-Q05`）；14 天自然留存与绕过率。 | 单分支短任务中 `Git + HANDOFF.md` 零配置成本更低；新提示若不减少人工纠偏则不默认开启。 |
| **`S4-D` 连续性与治理** | 省略 `--expected-handoff-id` 可静默回退活动指针；任务 `done`/`archived` 后旧交接下一步仍被四入口交付；`--budget 375` 裁剪暂停条件但带 `focus_pruned` 告警。 | 真实并发压测与外部副作用对账闭环（可靠性八批 `RELIABILITY-RACE-01` 仍挂起）。 | 反例：X 归档但交接正文合法转向 Y，不能按 X 终态粗暴屏蔽整份交接。 |
| **`S4-E` 决策连续性** | `--done` 内联否定方案+阻塞+未决仅 `+49 tokens`、静态前缀零漂移；`--lesson` 进 `proposed` 对下次 `prime` 不可见；省略 `--questions` 静默蒸发；常规 `prime` 注入前任自述锚定审查者。 | 真模型四臂盲测中内联否定依据与盲审包的真实纠错/检出增益（`G2-Q06`）。 | 纪律性团队用仓内 `decisions.md`（G2 `E10`）零新工具即可维持决策日志。 |

---

## 4. 附录：17 个热门 Coding Agent 当前 AC 适配事实盘点（2027-01-02 磁盘实查）

为支撑 `S4-B` / `G2-Q03` 宿主收敛裁决，逐项核查仓库源码（`src/adapters/index.ts:26-195`、`src/adapters/setup.ts:71-98,330-420,704-712`、`src/adapters/host-native-mcp.ts:29-56`、`src/pi/extension.ts`、`src/core/doctor/doctor.ts:987-1070`）与 `README.md:242-303`：

| 分级 | Agent | 实机验证 / 签收状态 | `ac setup` / 全局 MCP / 专属能力 | 已知边界与缺口 |
| --- | --- | --- | --- | --- |
| **Tier 1（9 个，已归档实机跨宿主签收）** | **Claude Code** | 实机签收（`2.1.339`，AC `v0.1b`–`v1.0`，2026-12-09） | 仓库 `SessionStart`/`PreCompact`/`Stop`/`SessionEnd` Hook + `CLAUDE.md` 短指针 + **全局自动 MCP（7 之一）** | 缺 `v1.6.8` 复签 |
| | **Codex CLI** | 实机签收（`0.174.0`，AC `v0.1b`–`v1.0`，2026-12-09） | `AGENTS.md` 桥接 + `adapter codex-config` + **全局自动 MCP（7 之一）** | 无原生启动/压缩自动注入；缺 `v1.6.8` 复签 |
| | **Google Antigravity (`agy`)** | 实机签收（`1.5.26`，AC `v1.0`，7/7 MCP，2026-12-09） | `AGENTS.md` 桥接 + `adapter antigravity-config` + **全局自动 MCP（7 之一）** | 无原生 Hook 注入；缺 `v1.6.8` 复签 |
| | **Pi Coding Agent (`pi`)** | 实机签收（`1.8.0`，AC `v1.2`，2026-12-10） | **原生 Pi 扩展包**（`src/pi/extension.ts` 4 回调）+ `SKILL.md` + `AGENTS.md` + **全局自动 MCP（7 之一）** | 扩展回调已在本地单测模拟验证，缺 `v1.6.8` 实机复签 |
| | **OpenCode** | 实机签收（`v2.4.6`，AC `v1.1`，2026-12-09） | `SKILL.md` + CLI + MCP + **全局自动 MCP（7 之一）** | 缺 `v2.7.0` + AC `v1.6.8` 复签 |
| | **OMP (`oh-my-pi`)** | 实机签收（`v19.4.9`，AC `v1.1`，2026-12-09） | `SKILL.md` + CLI + MCP + `setup` 探测 | 不在 7 个全局自动 MCP 写入清单；缺 `v19.9.2` 复签 |
| | **Cursor（仅 CLI）** | **仅 CLI 实机签收**（`cursor-agent 2026.12.04`，AC `v1.0`） | `setup` 写入 `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc`（`alwaysApply: true`） | **Cursor Desktop IDE 未实测**；无全局自动 MCP 写入 |
| | **Hermes Agent** | 实机签收（`v0.21.1`，AC `v1.2`，2026-12-09） | `setup` 探测 + `AGENTS.md` 桥接 + CLI + MCP | 无全局自动 MCP 写入 |
| | **OpenClaw** | 实机签收（`2026.12.6`，AC `v1.2`，2026-12-10） | `setup` 探测 + `AGENTS.md` 桥接 + CLI + MCP | 无全局自动 MCP 写入 |
| **Tier 2（2 个，仅隔离二进制验证）** | **Gemini CLI** | 隔离二进制验证（`0.71.1`，2026-12-16） | `.gemini/settings.json`（`trust: false`）+ 既有 `GEMINI.md` 短指针 + **全局自动 MCP（7 之一）** | 跨宿主切换签收待补 |
| | **GitHub Copilot（仅 CLI）** | 隔离二进制验证（`copilot 1.0.127`，2026-12-16） | `AGENTS.md` + 既有 `.github/copilot-instructions.md` 短指针 + **全局自动 MCP（7 之一）** | 跨宿主切换待补；**VS Code Copilot 扩展未单独实测** |
| **Tier 3 / 部分桥接（3 个，无跨宿主实测）** | **Grok Build** | 仅隔离 `grok 1.0.112` MCP 命令检查，B3 审计降级 | `setup` 仅探测并打印手工命令（**全局自动写入禁用 `manual_only`**） | `~/.grok/config.toml` 持久化未稳，无跨宿主签收 |
| | **Cline** | 未实测（不在 `SUPPORTED_SETUP_HOSTS`） | 仅支持对仓库**既有 `.clinerules`** 写可逆短指针（`setup.ts:712`）及 `ac doctor` 体检 | 无宿主探测、无 MCP 自动配置、无实机验证 |
| | **Zcode** | 未实测（标准协议兜底） | 仅 `README.md:249-251` 给手工拷贝 `SKILL.md` 到 `~/.zcode/skills/` 指引 | 无代码探测或自动配置 |
| **未专项适配（3 个，源码零引用）** | **DeepSeek Harness (DSH)** | 未专项适配、未实测（仅 `evals/` 测过 DeepSeek API） | 仅靠通用 `AGENTS.md` / `SKILL.md` + `ac` CLI + `ac mcp` 手工接入 | `src/` 中无任何适配代码 |
| | **Kimi Code** | 未专项适配、未实测（仅 `evals/` 测过 Kimi API） | 同上（通用标准协议手工接入） | `src/` 中无任何适配代码 |
| | **MiniMax Code** | 未专项适配、未实测 | 同上（通用标准协议手工接入） | `src/` 中无任何适配代码 |

---

## 5. G1 / G2 全部建议与未决问题零遗漏追踪表

| 来源编号 | 议题摘要 | 当前状态 | 归口 S9 裁决项 |
| --- | --- | --- | --- |
| `G-P01` / `G2-P02` / `G2-Q06` | 对照 `Git + HANDOFF.md` 与无感护栏做等量实验（实验 1 突发中断+回切、实验 2 重治理增量）并设硬停线 | 已纳入 S7 实验与停止线设计；未运行（待 S6 审批） | `S9-D02`、`S9-D05` |
| `G-P02` / `G2-I03` / `G2-Q04` | 维持开发暂停；明确“极简个人口碑” vs “团队验证/审计付费”主次 | 仍暂停开发；定位张力保留供终裁 | `S9-D01` |
| `G-P03` / `G2-P01` | 降低首次配置、切分支 `init` 与叙事摩擦，不削弱安全边界 | `S4-C` 已实测定位具体断层（`handoff` 检查点、`wake` 摘要、CLI 报错） | `S9-D02` |
| `G2-P03` | 回切旧会话水印 + 盲审包；放弃泛化自动对话记忆 | 放弃自动记忆直接采纳；水印/终态与盲审包已入候选 C2/C3 | `S9-D02`、`S9-D05` |
| `G2-P04` / `G2-Q01` | 统一 GH Release / npm `latest` / `next` 版本口径，如实标注宿主覆盖 | 已实测查清（GH `v1.6.7` vs npm `1.6.8`、`next: 1.5.0-rc.1`、CI 4/4 PASS） | `S9-D04` |
| `G2-P05` | 区分“无切换机会”与“主动弃用”的双轴漏斗 | 保留为受控试用期本地自报协议（严守零遥测红线，禁止默认后台上报） | `S9-D05` |
| `G2-Q02` / `G-Q02` / `G-Q06` | G1/G2 修正表完整性、Copilot Memory 过期、同名仓 `Jettlin927/agentcarry` | 已在 `2027-01-01-g1-calibration.md` 与 `2027-01-02-g2-calibration.md` 完成对表收口 | 结案归档 |
| `G2-Q03` | 是否支持 Cursor Desktop IDE 与 Grok Build | `S4-B` 建议：Cursor Desktop 先做零代码冒烟；Grok Build 维持 `manual_only` | `S9-D03` |
| `G2-Q05` | Node `>=24.0.0` 门槛造成的安装流失 | 暂无外部流失数据；暂缓重打包 | `S9-D04` |
| `G-Q01` / `G-Q03` / `G-Q04` / `G-Q08` | 同项目真实切换频度、中文/亚太深度样本、云端/企业可见性、OMP/Entire 完整价目 | 维持`缺证保留`，不以二手资料补造 | `STAGE1-GATE-01` / `S9-D05` |

---

## 6. S9 负责人裁决清单（6 项待决，经 S8 复审后执行）

1. **`S9-D01`（定位主次）**：未来 1–2 个月以 **(A) 低摩擦开源跨宿主接续+无感护栏（建立真实复用口碑，暂不强推商业收费）** 为主，还是 **(B) 转向团队 PR/验证审计层**？
   - *S7 建议*：选 **(A)**，保留现有 L3 确定性验收能力作为高价值可选层（不削弱 `DEC-04`/`DEC-07`），不仓促做 SaaS 或重型面板。
2. **`S9-D02`（工程收敛 vs 先测后改）**：若恢复局部开发，先批准 **(A) 4 项零新模块高杠杆修复（C1+C2+C3 文档提示）+ 已知同键并发 P0**，还是 **(B) 先原样跑完实验 1/2（S6）再决定是否改代码**？
   - *S7 建议*：先做 **C1（`handoff` 检查点 + `wake` 摘要）与 C2（关联任务终态提示）+ 同键并发 P0** 的最小修复（低风险、直接消除实测断层），再跑对照实验，避免带着已知明显断层去测外部用户。
3. **`S9-D03`（17 宿主适配边界）**：是否锁定 **标准协议兜底策略**——对 Cursor Desktop IDE 仅做 1 次零代码冒烟，对 `grok-build` 维持 `manual_only`，对 DeepSeek Harness / Kimi Code / MiniMax Code / Zcode / Cline **不写专属私有 Hook 或全局写入器**（统一走 `AGENTS.md` / `SKILL.md` + `ac` CLI + `ac mcp`）？
   - *S7 建议*：**是**。防止陷入多宿主维护税陷阱。
4. **`S9-D04`（发布卫生与 Node 24）**：是否授权在合适节点补发 `v1.6.8` GitHub Release 并清理过期 `npm` `next: 1.5.0-rc.1`？同时对 Node 24 门槛先观察 `STAGE1-GATE-01` 外部反馈，暂不启动单二进制打包？
   - *S7 建议*：**是**。
5. **`S9-D05`（S6 对照实验与 `STAGE1-GATE-01`）**：是否批准先在本地真模型/受控小样本上运行最小对照（实验 1 突发中断+回切 vs `Git + HANDOFF.md`，以及 `S4-E` 两段式盲审包对照），并与 `STAGE1-GATE-01` 外部试用合并判定 Stage 2 主线？
   - *S7 建议*：**是**，先设好预算上限与硬停止线再启动。
6. **`S9-D06`（可靠性八批整改恢复节奏）**：战略裁决落地前八批保持 `suspended`；落地后是先优先修复与选定主线强相关的可靠性项（同键并发 P0 + `VERIFY-COVERAGE-01` + `PRIME-BUDGET-01` + `POLICY-CONSISTENCY-01`），还是全量按原排期重启八批？
   - *S7 建议*：**按主线相关性分批恢复**，避免在未定线的方向上空转，同时绝不跳过已暴露的 P0 正确性缺陷。

---

## 7. S8 独立复审指引（给下一位独立审查者的反驳靶点）

提交 S8 独立复审时，请重点质询以下 4 个可能推翻 S7 建议的盲点：
1. **“先小修再外测（`S9-D02` 建议）”是否构成沉没成本续投？** 若纯 `Git + HANDOFF.md` 在实验 1 中已经足够，修完 C1/C2 依然可能无法带来 $\ge 40\%$ 失误率降幅。
2. **所有 S4-A/B/C/D/E 新实测均为本地合成隔离场景、零真人/零新模型调用**，是否存在把“接口可见性”高估为“模型真实一次做对率”的偏差？
3. **17 宿主标准协议兜底策略**在缺乏自动注入 Hook 的宿主（Codex / Cursor Desktop / OpenCode / DeepSeek Harness / Kimi Code / MiniMax Code）上，真实用户是否会因“忘记调用 `ac prime` 或 `ac handoff save`”而高比例弃用？
4. **C1（`wake` 后保留来源摘要）与 C2（交接附带终态）**是否会无意削弱 `DEC-04` 跨分支隔离边界或增加 `prime` 动态尾预算裁剪压力（`PRIME-BUDGET-01`）？
