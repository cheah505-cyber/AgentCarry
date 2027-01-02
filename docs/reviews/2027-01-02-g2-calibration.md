# S4｜Gemini G2 独立研究报告交叉核查与裁决清单

2027-01-02 · `STRATEGY-RESEARCH-01` · 阶段核查记录，不是开发或转向授权。对照负责人提交的《G2｜跨 Agent 接续的真实需求、替代边界与投资建议》（2027-01-01 原稿 SHA-256 `084778eec925a2dbc8a5d57d94ce9d8e40950f7b13673e191b9028edf974c515`）、[G2 任务卡](2027-01-01-strategy-g2-card.md)、[G1 核查](2027-01-01-g1-calibration.md)、[S1 首轮证据](2027-01-01-market-ecosystem-s1.md)及[S4 两轮实测观察](2027-01-01-s4-resume-observations.md)。以下核查仅依据公开一手源、npm/GitHub 实时记录与仓库磁盘事实，未修改产品代码或恢复八批可靠性整改。

## 1. 总体评估：方法扎实，核心收敛，但有六处一手源与磁盘纠偏

G2 在未读取内部 S1/S4 文档的条件下，严格执行了“先定取样与反例、再查竞品与技术、最后核查 AC”的顺序，独立收束到与我方 G1 核查及 S4 前两轮观察高度一致的三条核心判断：
1. **单分支、无强验收需求的用户同样可能存在强跨宿主痛点**（由 429 限流与分工触发，而非多工作树）；
2. **原生跨工具导入（Grok Build TUI `/resume-*`、Codex CLI `/import`）解决的是单向迁入，不解决 `A→B→A` 高频往返与旧会话回切防漂移**；
3. **重审批不能压在日常基础交接上，退出 Hook 不可承担 LLM 总结，纯“聊天搬运/路由”极难形成个人直接付费壁垒**。

但经 2027-01-02 一手源（GitHub REST/GraphQL API、官方文档、`npm view` 与仓库磁盘源码）复核，G2 存在 **6 处影响细节判断或证据权重的偏差**，须在进入后续 S4 专项前明确校准：

| 核查项 | G2 原稿表述 | 2027-01-02 一手源 / 磁盘实测事实 | 影响与处理 |
| --- | --- | --- | --- |
| **1. `E01` 利益相关归类** | 将 `E01`（[deepseek-harness#16741](https://github.com/deepseek-ai/deepseek-harness/discussions/16741)）归入“独立用户回复与 Bug Issue”而非利益相关发帖。 | GitHub GraphQL 核实该帖为非官方社区插件 `gengwg/dsh-outage-handoff` 作者发布/更新帖（UTC `2026-12-27T18:57:17Z`，标题 `DSH \| dsh-outage-handoff`）。 | **降权至构建者自述组**（与 `E04`/`E06`/`E09`/`E12` 同级）；其暴露的“缺任务完成通知、无文件锁并发写、权限不迁移”机制教训保留。 |
| **2. OMP 原生导入与许可证** | 竞品矩阵称 OMP `v19.9.1` “**不原生导入** Claude/Codex 会话”“具体许可证全文未浏览”。 | GitHub API 核实 `can1357/oh-my-pi` 为 **MIT** 许可，最新 Release 已至 `v19.9.2`（`2027-01-01T18:51:37Z`）；其 `docs/session-operations-export-share-fork-resume.md` 明确提供 `/resume @claude`、`/resume @codex`、`/resume @agy`，导入并持久化为新的 OMP 会话身份。 | **重要修正**：单向导入压力比 G2 估计更强（开放多模型宿主也已具备）；但同样生成独立新副本，不改变“未解决 `A→B→A` 双向回切”的主判断。 |
| **3. `E03` 与 `opencode#31435` 细节** | `E03`（`opencode#68314`）写作 `hy4-flash-free` 回退至 `glm-5.3-flash`；`opencode#31435` 写作 `session.idle 曾丢事件`。 | GitHub API 核实 `#68314`（`closed`，`opencode v2.3.2`）正文与标题均为 **`DeepSeek V4.1 Flash` → `GLM-5.3-Flash`**（含 `opencode-handoff` 等 8 插件）；`#31435`（`closed`，`2026-06-08`）系容器内 `opencode run --format json` 中 `session.status = idle` 竞态抢跑，导致循环提前退出而丢 `text`/`step_finish`。`#69235`（`E02`）与 `claude-code#29650` 正文核对准确，均已 `closed`。 | 修正事件细节，不改变“禁静默切贵模型”与“退出/空闲事件不可靠”的工程结论。 |
| **4. Claude Code `SessionEnd` 预算** | `G2-F05` 称 Claude Code `SessionEnd` 总预算“仅 1.5s”。 | 官方文档确认默认共享预算为 **1.5s**，但支持在 `.claude/settings.json` 通过每条 Hook 的 `timeout` 字段提高上限（最高 60s）；同时核实 `openai/codex-plugin-cc#582`（`open`，`codex-cli 0.146.0`）确将 `SessionEnd` 截断为 3s。 | 补充“默认 1.5s、可配上限 60s”口径；不改变“退出 Hook 禁调 LLM、只做 `<100ms` 本地 I/O”的铁律。 |
| **5. Dawnmere 仓库补核** | `github.com/LF-Labs-Inc/dawnmere` 标记为无法访问 / `未知`。 | GitHub API 核实为公开仓（`pushed_at: 2026-11-24`，`3 stars`，beta `0.2`）：仅限 Apple Silicon + macOS 14+，Node 18+，MIT 连接器 + FSL 源码可用引擎；通过 MCP 在 Claude Code / Codex / Cursor 间共享短记忆（Cursor 显示最近 5 条）。无 Linux/Windows、无任务状态机或快照验收。 | 补齐竞争格局空白：属轻量跨工具笔记记忆（macOS 独占），与 AC 作用域治理/验收路径不同。 |
| **6. AC 版本、CI 与宿主签收（`G2-F08` / `G2-Q01`）** | 因抓取受限，称 GitHub Release / npm `latest` / v1.6.x CI 状态均`未知`，缓存见 README 写 `v1.5.0` CI，且仅见 2 对实测签收与未见 7 宿主清单。 | **2027-01-02 实时与磁盘核实**：(a) `package.json:3` 与 `npm view @agentcarry/cli` `latest` 均为 **`1.6.8`**，但 `npm` `next` 仍停在 `1.5.0-rc.1`，且 GitHub 最新 Release 仍为 **`v1.6.7`**（确实存在跨渠道版本差）；(b) `README.md:172` 与 `README.zh-CN.md:172` 已写 `v1.6.8`（G2 所见 `v1.5.0` 系 2026-12-23 旧缓存），`SECURITY.md:5` 为 `v1.6.8 / v1.6.x`、`SECURITY.md:82` 为 `1.x (v1.5.0 / v1.6.x)`；(c) Actions Run `53114390115`（`main` `f94c440`）三平台 CI **4/4 PASS**（macOS / Ubuntu / Windows + `security-hygiene`，Windows 跳过 POSIX PTY）；(d) 7 个已审计全局自动写入宿主见 `src/adapters/host-native-mcp.ts:29-56`：`codex-cli`、`opencode`、`antigravity`、`pi`、`claude-code`、`gemini-cli`、`github-copilot`（`grok-build` 为 `manual_only`）；(e) 仓库记录 5 组 Tier-1 实测签收（见 `README.md:282-303` 与 `src/adapters/index.ts:26-195`：Claude↔Codex、Antigravity↔Cursor CLI、OpenCode↔OMP、Pi↔OpenClaw、Hermes↔Cursor CLI），但均为 `v0.1b`–`v1.2`（`2026-12-09/10`）归档签收，且 **Cursor Desktop IDE 确未实测**、Gemini/Copilot CLI 仍停在 Tier-2 隔离二进制验证。 | 既修正 G2 因抓取受限遗漏的仓库事实，也确认 G2 指出的真实短板（Release 滞后 `v1.6.7` vs `1.6.8`、`next` 残留、缺 Cursor Desktop IDE、缺 v1.6.8 复签、Node `>=24.0.0` 门槛）。 |

## 2. G2 技术设计与 AC 现状 / S4 实测的差量对照

G2 第 4 节独立给出的架构（零模型持续事实层 + 稀疏意图日志 + `seen_watermark` 增量告警 + 盲审包 + 外部动作 `EXTERNAL_PENDING`）与 AC 现状并非完全空白，而是存在明确交集与未解深水区：

1. **已具雏形但未闭环的部分**：
   - `recordScopedRecoveryCheckpoint`（`src/core/capsule/checkpoint.ts:231`）与 `compilePrimeWithDeltaFingerprint`（`src/adapters/delta-reminder.ts:260`）已承担部分“事实检查点 + 水印增量”职责；Pi 扩展（`src/pi/extension.ts:57,68,73,130`）已实现主回合变化注入、无变化静默与压缩后重发。
   - **但 S4 前两轮实测（[2027-01-01-s4-resume-observations.md](2027-01-01-s4-resume-observations.md)）已暴露比 G2 设计更深的边界**：
     - 乐观锁目前为**可选**（`src/core/db/handoff-repo.ts:204-212`）：省略 `expected_handoff_id` 仍可静默把活动交接指针回退到旧内容；
     - 即使交接水印匹配，**关联任务可能已 `done`/`archived`**，四入口仍会原样投递旧下一步；相反，交接关联已归档 X 但正文合法转向 Y 时又不能一刀切屏蔽；
     - 除 Claude Code 与 Pi 扩展外，其余宿主在 `src/adapters/index.ts` 中 `sessionStartInjection`/`postCompactRecovery` 均为 `false`，旧会话回切无自动水印触发通道。
2. **G2 击中 AC 尚未系统验证的空白**：
   - **分支摩擦（`STRATEGY-S4-C`）**：`README.md:332-333` 与 `README.md:360` 确认每切新分支/worktree 均需 `ac init`（或 `hibernate` → `wake`），与 G2 批评的日常高频切换摩擦完全吻合。
   - **盲审包与“已否定方案”捕获（`STRATEGY-S4-E`）**：与负责人 `U01` 需求（`docs/strategy-research.md`）一致，AC 尚未对照“独立审查剥离原解释”是否显著提升缺陷检出与降低锚定偏差。
   - **治理叙事与实际 L1 边界的错位（`STRATEGY-S4-C/D`）**：`SECURITY.md:24` 已明确 `ac handoff save` / `ac init` / `ac task claim` 属 **L1 无需审批**；G2 撤回“个人日常交接绑重审批”并未否定 AC 现有 L1 路径，但尖锐提示了**首页叙事过重**与**强策略门控在个人场景的净收益待实验检验**。

## 3. G2 全部编号台账逐项保留与核查状态（零遗漏）

### 3.1 事实台账（`G2-F01`–`G2-F08`）

| 编号 | 核查结论 | 校准说明（差异 / 补证） |
| --- | --- | --- |
| `G2-F01` | **部分修正后保留** | 12 条去重案例格局成立；须将 `E01` 改标为插件作者发布帖，`E03` 原模型修正为 `DeepSeek V4.1 Flash`。维持“不估算总体占比”口径。 |
| `G2-F02` | **核实保留（并扩充）** | Grok Build TUI `/resume-*` 与 Codex CLI `0.179.0` `/import`（近 30 天最多 50 会话）均已核实；另补 OMP `/resume @claude\|@codex\|@agy` 同属单向迁入。 |
| `G2-F03` | **核实并修正细节** | OpenCode `v2.7.0`（MIT）核实；OMP 补正为 **MIT** 许可、最新 `v19.9.2`（2027-01-01），且**支持**外部会话单向导入。 |
| `G2-F04` | **核实保留** | `entireio/cli` 最新 `v0.14.1`（`2026-12-15`）核实；默认 push 至 `refs/entire/checkpoints/...` 的隐私边界与运行中会话限制留作 `S4-B/D` 强对照。 |
| `G2-F05` | **部分修正后保留** | 补正 Claude Code `SessionEnd` 为默认 1.5s、单钩子可配至 60s；补正 `opencode#31435` 为 `idle` 竞态抢跑而非丢 `idle`；`codex-plugin-cc#582` 3s 截断与 `claude-code#29650` 429 卡死核实。退出 Hook 禁调 LLM 结论不变。 |
| `G2-F06` | **保留（来源属用户实测报告）** | `E09`（带工具作者背景）与 `r/ClaudeAI 1q1uy4v` 反映社区对高噪音自动记忆与高上下文占用 MCP 的警惕；具体比例（24/100 噪音、0 否定方案）属单样本观察，不外推为行业均值，支持 AC 坚持 CLI-first / MCP opt-in 及不做泛化对话记忆。 |
| `G2-F07` | **核实保留** | 目前公开渠道确无独立跨 Agent 接续工具的真实留存或付费转化证据；`E05` 代表强反证意见，但单条回复同样不能替代受控验证。 |
| `G2-F08` | **已用磁盘与实时源补全** | 确认 L1 无需审批、分支强绑定、Node `>=24.0.0`、Cursor 仅 CLI 签收；补正 `main`/npm `latest` 为 `1.6.8`、GitHub Release 为 `v1.6.7`、CI 4/4 PASS、7 自动写入宿主与 5 组归档签收（详见第 1 节）。 |

### 3.2 推断台账（`G2-I01`–`G2-I05`）

| 编号 | 核查处理 | 保留理由与反证约束 |
| --- | --- | --- |
| `G2-I01` | **保留为核心待验假设** | 与 S1/S4 收敛：将主战场聚焦在“突发中断状态恢复 + `A→B→A` 防过期/防重做 + 盲审验证”，不再与 OpenCode/OMP 拼换模型或与原生导入拼单向迁入。 |
| `G2-I02` | **保留并转入 `S4-C`** | 明确单分支低复杂度用户为必测分组，重点量化新分支 `ac init`、Node 24 与首屏认知摩擦。 |
| `G2-I03` | **保留为商业风险警示** | 纯个人交接订阅变现极难成立；开源口碑 vs 团队验证/审计变现的取舍留给负责人裁决（`G2-Q04`），不借此直接改动当前使命。 |
| `G2-I04` | **保留并转入 `S4-B`** | Cursor Desktop IDE 确未覆盖（`README.md:288,361`）；是否值得投入需结合外部试用者的宿主分布与维护成本评估（`G2-Q03`），避免盲目扩适配面。 |
| `G2-I05` | **保留并转入 `S4-A/D`** | “持续零模型事实快照 + 稀疏意图日志 + 接续前水印对账”与 AC 现有检查点/水印机制天然衔接，需结合 S4 R2 暴露的“任务终态与交接分离”一起评估。 |

### 3.3 建议台账（`G2-P01`–`G2-P05`，全部保留，非实施授权）

| 编号 | G2 核心建议 | 核查处理与归口 |
| --- | --- | --- |
| `G2-P01` | 将产品叙事与默认路径瘦身为“突发中断零摩擦恢复 + 防重做”，降低新分支重复 `init` 摩擦。 | **采纳为 `S4-C` 核心评估项**；须在不削弱 `DEC-04` 跨分支隔离安全边界的前提下比较“新分支自动提示轻切换 / 零配置引导”与现行 `ac init`，不预先取消作用域隔离。 |
| `G2-P02` | 先跑实验 1（突发 429 + `A→B→A` 对照 `Git + HANDOFF.md`）与实验 2（重治理增量对照无感护栏），按停止线裁决。 | **采纳框架，修订口径**：实验 1 纳入 `S4-A/B/D` 与后续 S6 审批；实验 2 须区分 AC 现有已免审批的 L1 交接与 L3 策略/验收门禁，并保持 `DEC-07`（不在未验清前削弱安全与验证严谨度）。**两项实验尚未运行，启动真人/外部招募须另行审批（S6）。** |
| `G2-P03` | 补齐“回切旧会话 A 水印告警”与“盲审包”，放弃泛化自动对话记忆。 | **采纳研究方向，暂不开发**：放弃泛化自动对话记忆与 AC 克制原则完全一致；“回切水印”归入 `S4-B/D`（对照非 Claude/Pi 宿主无自动注入限制及任务终态分离问题），“盲审包”归入 `S4-E` 与 `U01` 独立审查需求合并设计对照。 |
| `G2-P04` | 统一 GitHub Release / README / `SECURITY.md` / npm `latest` 版本口径；评估 Node 24 门槛与如实标注宿主签收深度。 | **直接成立（文档/发布卫生项）**：实测确认 GitHub Release（`v1.6.7`）与 npm/`main`（`1.6.8`）及 `next`（`1.5.0-rc.1`）确未齐步；Node 24 门槛与 v1.6.8 宿主复签缺口转入 `S4-C` / `G2-Q05`。**实际发 Release 或改 tag 须负责人授权。** |
| `G2-P05` | 上线最小 opt-in 双轴漏斗（区分 `no_switch_opportunity` 与 `manual_bypass`/`explicit_disable`）。 | **有条件保留（需安全前置评审）**：统计思路优于纯留存率，但须严守 AC 本地零遥测红线（`README.md:323`）——仅可作为受控试用期的本地导出/人工自报协议，禁止默认后台上报或扫描无关宿主隐私目录。 |

### 3.4 未决问题台账（`G2-Q01`–`G2-Q06`，全部保留待负责人裁决）

| 编号 | 未决问题 | 当前核查进展 | 待负责人裁决点 |
| --- | --- | --- | --- |
| `G2-Q01` | AC 真实的 GitHub Release、npm `latest`、7 个自动写入宿主与 v1.6.x 三平台实时 CI 状态。 | **已全部实测查清**（见第 1 节第 6 项）：`main`/npm `1.6.8`、GH Release `v1.6.7`、`next` `1.5.0-rc.1`、CI `53114390115` 4/4 PASS、7 宿主明确、Cursor Desktop 未测。 | 是否授权后续补齐 `v1.6.8` GitHub Release 并清理过期 `next` tag（可在战略定线后再执行）。 |
| `G2-Q02` | G1 原文是否含 G2 未见的市场规模、定价或访谈数据（G1 修正表完整性）。 | **已与 [G1 核查](2027-01-01-g1-calibration.md) 对表**（见第 4 节）：G1 另含 SO/JetBrains 2026 分母口径（`G-F01..05`）、Copilot Memory 过期规则（`G-Q02`）、同名仓 `Jettlin927/agentcarry`（`G-Q06`）等；仍缺中文/亚太深度样本（`G-Q03`）、云端/企业工单（`G-Q04`）与 OMP/Entire 完整商业定价（`G-Q08`）。 | 确认以本对表合并 G1/G2 修正状态，无需再单独补发 G3 重复调研。 |
| `G2-Q03` | 是否投入支持 Cursor Desktop IDE 与 Grok Build（从 CLI 扩展至 GUI/IDE 混用面）。 | `S4-B` 待评估：已确认 Cursor Desktop IDE 确未实测、`grok-build` 为 `manual_only`，且 IDE 缺乏跨轮注入 Hook（如 `E09`）。 | 裁决是否先在 `S4-B` 做零代码可行性与成本评估，暂不承诺工程适配。 |
| `G2-Q04` | 产品定位主次：开源极简个人工具（低摩擦口碑） vs 面向团队的验证/审计治理层（商业付费）。 | G1 与 G2 共同指出两路线在复杂度、权限与定价上存在张力；本轮研究尚未获得外部试用留存数据。 | **核心战略分叉（留 S9 终裁）**：先通过 S4 其余专项与低成本对照实验拿到证据，再决定主次，不提前预设收费形态。 |
| `G2-Q05` | Node.js `>=24.0.0` 强依赖造成的首次安装流失比例。 | 磁盘确认 `package.json:34` 强依赖 `>=24.0.0`（用于内置 `node:sqlite` 零原生编译）；暂无外部流失实测数据。 | 裁决是否在 `S4-C` 旅程走查中纳入安装前置门槛评估（对比单二进制/打包成本）。 |
| `G2-Q06` | 实验 1（零模型快照 + 稀疏否定日志 vs `Git + HANDOFF.md`）的真实失误率降幅与 Token 成本。 | 尚未运行；已与我方 S4 R1/R2 发现的“任务终态分离 + 乐观锁缺口”汇合为同一验证主问题。 | 裁决是否在完成 `S4-C/E` 与 `S4-B` 桌面端机制盘点后，经 S6 审批启动最小受控盲测。 |

## 4. G2《G1 修正表》与真实 G1 核查的逐项对表

因 G2 未见 G1 原文，下表将其第 5.3 节四项裁决与我方 [G1 核查](2027-01-01-g1-calibration.md) 逐项对齐，防止跨轮次遗漏：

| G2 节 5.3 条目 | 对应 G1 核查编号 | 合并结论 |
| --- | --- | --- |
| 假设 A（仅多 CLI + 多工作树 + 强验收有需求 → **修正**） | `G-I01`–`G-I03` | **双报告一致修正**：取消三条件排他门槛，纳入单分支/无强验收跨宿主用户；仍不据此宣称大众市场规模。 |
| 假设 B（原生导入彻底消灭第三方需求 → **修正：限定范围**） | `G-F08/11`、`G-Q07` | **双报告一致修正（OMP 补正后更清晰）**：Grok Build、Codex CLI、OMP 均已具备单向导入；第三方剩余空间收敛至高频 `A→B→A` 往返、突发中断与过期状态防漂移。 |
| 假设 C（接续与重治理同等重要且净收益为正 → **G2 撤回个人日常场景**） | `G-I04`、`G-P01`、`G-P03` | **保留分歧并用实验裁决**：AC 现行 L1 基础交接本就免审批，须把“叙事/交互摩擦”与“验证防错增益”拆开测，不直接撤回“接续与治理并重”的使命，也不默认重审批前置。 |
| 假设 D（AC 三平台 CI、多宿主覆盖、基础交接无审批 → **部分保留/待核**） | `G-F17/18`、`G-Q05` | **已实测收口**：L1 免审批与 3-OS CI PASS 已证实；GitHub Release 滞后、Cursor Desktop 未测、v1.6.8 未重新实机跨宿主签收确为真实短板。 |
| G1 其余未披露条目（**待核**） | `G-F01..05`、`G-Q01..04`、`G-Q06`、`G-Q08` | 已在 [2027-01-01-g1-calibration.md](2027-01-01-g1-calibration.md) 中完成大部分核查；继续保留未决项为 `G-Q01`（同项目真实切换频度）、`G-Q03`（中文/亚太深度样本）、`G-Q04`（云端/企业可见性）、`G-Q08`（OMP Pass / Entire 完整商用价目）。 |

## 5. 建议恢复的 S4 专项顺序（待负责人确认）

本轮核查完成后，**仍维持开发暂停与八批可靠性整改挂起**。基于 G2 与 S4 既有两轮取证的交集，建议按以下顺序恢复尚未启动或仍有关键空白的专项（不改动产品代码）：

1. **优先恢复 `STRATEGY-S4-C`（易用性，P0，尚未启动）**：对照 G2 提出的 3 大弃用点（Node 24 / 首次配置、新分支重复 `ac init`、首屏治理叙事过重与 Time-to-First-Value），逐步走查初装、日常切分支、突发中断三条旅程，输出可量化降摩擦候选方案。
2. **并行或紧接恢复 `STRATEGY-S4-E`（决策连续性，P1，尚未启动）**：直接承接 G2 `G2-P03`“盲审包”与 `U01` 独立审查诉求，基于本地等量对照设计“仅进度 vs 进度+否定依据 vs 盲审包”最小验证口径，并评估“已否定方案”的稀疏记录成本。
3. **定向补充 `STRATEGY-S4-B`（跨宿主接续，P0，已有两轮）**：补核 Cursor Desktop IDE、Grok Build、OMP `/resume @claude|@codex|@agy` 的实际能力与往返边界（回应 `G2-Q03` 与本次 OMP 补正），输出入口能力矩阵后收口。
4. **`STRATEGY-S4-A` 与 `STRATEGY-S4-D`（P0，已有两轮）**：两轮取证已明确核心边界（无最后总结中断、乐观锁省略回退、任务终态与交接分离）；待 `S4-C/E/B` 补齐后统一进入 **S7 合稿 → S8 复审 → S9 负责人裁决**（再决定是否经 S6 审批启动实验 1/2 或恢复可靠性整改）。
