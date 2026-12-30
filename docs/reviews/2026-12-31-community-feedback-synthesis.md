# 2026-12-31 全平台社区反馈归档与产品吸纳裁决

- **汇总窗口**：`2026-12-30` – `2026-12-31`（AgentCarry `v1.6.7` / `v1.6.8`，76-run 跨厂商实证 + 60-run Route A 三臂对抗 Pilot 发布后首轮高密度外部反馈）
- **来源覆盖**：GitHub（Discussion #1、`zernie/testbud` #1694）、Reddit（`r/AgentsOfAI` `1yx30r8`、`r/AI_Agents` `1yx3qp3`）、掘金（`7724729406769594368`）、Dev.to（`5114702`）
- **裁决纪律**：严格遵循 `DEC-06`（防膨胀）、`DEC-07`（质量零退化）与 [docs/roadmap-post-v167.md](../roadmap-post-v167.md) Stage 1 冻结纪律——**文档清晰度类低风险改进立即吸纳；核心 CLI/行为变更全部先记入候选池，等外部真实试用信号（`STAGE1-GATE-01`）足够后再统一排期，不因单条评论盲目膨胀功能或急发 npm。**

---

## 一、执行总览（按吸纳裁决分层）

| 裁决级别 | 条数 | 核心结论 |
| :--- | :---: | :--- |
| **A. 立即吸纳（本轮落地，零核心代码风险）** | **2** | ① README 首个 `ac verify` 示例旁补充 `verify_input_paths`（`mattbaconz`）；② 未来实测报告增补 per-task min/median/max 分布与 `USD / caught error` 口径（`shoumikgoswami`、`Resident-Log-4754`、`AlbedoOfMissouri`）。 |
| **B. 高价值候选 Backlog（记入 Stage 2 候选池，待外部复发信号验证）** | **4** | ① 已 `done` 任务的 commit 不可变历史 + 面向 `HEAD` 复检/`reopen`（`magoo0707` + Terra A1 自证）；② 中断/强杀场景的外部定时“未验证面包屑”机制与标签边界（`AlbedoOfMissouri`）；③ `task claim`/`task show` 前置展示已批准受保护路径策略（`V17-H2` + `Skorupinski_Jomii`）；④ 面向推理模型的合轮减少额外 turn 开销（`AI福利情报局` + Kimi 实证）。 |
| **C. 战略定位与宣传口径校准（已内化为对外边界）** | **3** | ① 定位改为“高风险/受保护路径与跨提交交接选择性开启”，而非所有干净任务全局强开（`MuseForMark`、`30DaysEarlyOfficial`、`Fano-Donners`）；② 明确“基线本身保护（已提交 `--no-verify` 篡改）”才是相对 52-LOC 脚本的核心分水岭（`nuyioff`、`Resident-Log-4754`）；③ 明确不相信自然语言首行声明，完结须依赖确定性状态机（`AlbedoOfMissouri` + DeepSeek `s1 A2a` 自证）。 |
| **D. 明确不吸纳（刻意保持克制边界）** | **2** | ① 不在 AgentCarry 内置跨语言隐式调用图/选择性重跑推断（`magoo0707` 讨论：坚持保守 fail-closed，把细粒度增量留给 Rulf/Bazel/Turborepo 作为 `verify_cmd`）；② 不为迎合评测新造重型告警打分平台（`Heinrich Neb` 提供的“单行触发器+真/误报二周台账”仅留作文档/运营调优参考）。 |

---

## 二、逐条外部用户反馈与工程吸纳详表

### 1. GitHub 反馈（真实外部维护者与真机试用者）

| 来源与用户 | 原话核心信号 | 工程价值评估 | 吸纳裁决与落点 |
| :--- | :--- | :--- | :--- |
| **AgentCarry Discussion #1**<br>`mattbaconz` | 在 **Windows + Codex** 上实测 `v1.6.8` snapshot 功能：`output/` 被 `.gitignore` 忽略，监控整目录会抓到检查自身写的日志；改用 `verify_input_paths = ["output/report.html"]` 后精准抓到 `18/18 -> 17/18` 单字节改动并忽略日志。建议把该示例放在 README 第一个 `ac verify` 旁，并邀请互测 Veyset。 | **极高**：首位真实跨平台 Windows 外部实测，直接指出了文档可发现性盲区（README 从未提及已有的 `verify_input_paths` 能力）。 | **立即吸纳**：已在 `README.md` 与 `README.zh-CN.md` 首个 `ac verify` 示例旁补充 `verify_input_paths` 单文件用法（明示不支持 glob、避开日志噪音）；已完成 Veyset 实测并回复 Discussion #1。 |
| **`zernie/testbud` Issue #1694**<br>`zernie` | 维护者本人回应，欢迎用 `--harness=codex` 在真实仓实测并按“一 bug 一 issue”提反馈，追问“在 Claude Code 与 Codex 切换时具体观察到哪些漂移”。 | **高**：高质量同生态维护者互动，有望双向交换真实跨宿主漂移样本与试用反馈。 | **外部协同待办**：暂不改 AC 代码；下一步在沙箱用 `testbud --harness=codex` 实跑后按事实回复，重点分享未提交验后漂移、已提交 `--no-verify` 基线漂移与双份规则文件漂移。 |

### 2. Reddit 反馈（`r/AgentsOfAI/1yx30r8` 与 `r/AI_Agents/1yx3qp3`）

| 来源与用户 | 原话核心信号 | 工程价值评估 | 吸纳裁决与落点 |
| :--- | :--- | :--- | :--- |
| **`r/AgentsOfAI`**<br>`u/magoo0707`<br>*(Rulf 作者)* | ① 针对 `done` 后漂移：不要覆盖历史 pass，应把原始 pass 永久锚定在原 commit 上，允许新会话针对 `HEAD` 发起复检；② 追问两条分支（改被测 helper vs 改无关 README 错字）下如何界定增量重跑与隐式依赖边界。 | **极高**：① 精准命中 Terra `A1` 暴露的真实 CLI UX 缺陷，且与 AC 的 append-only event log 架构完全契合；② 明确了门禁与构建系统的职责边界。 | **① 纳入 Stage 2 高优候选 Backlog**（`ac verify --against-head` 或 `ac task reopen`，保持原 pass 证据不可变）；**② 明确不吸纳隐式调用图推断**（坚持 fail-closed，显式边界用 `verify_input_paths` / 显式排除，细粒度增量交由 `verify_cmd` 底层引擎）。 |
| **`r/AI_Agents`**<br>`u/AlbedoOfMissouri` | ① 应跟踪 **USD per error caught** 而非 USD per task；② 真实踩坑：Agent 中途被杀时因“自觉没取得足够进展”没写任何 handoff，解法是把快照触发移出 Agent 主观判断，由外部 harness 定时落盘；③ 核心金句：“区分在标签不在快照——快照是 `mid-flight, unverified since T` 的客观轨迹（含上次检查输出与后续改动文件），而非 Agent 的 `'almost done'` 声明。” | **极高**：直指 AC 当前最隐蔽的现实缺口之一——如果宿主没有触发 Stop/PreCompact Hook 或进程异常强杀，依赖 Agent 主动 `ac handoff save` 会留空；且其“标签区分未验证轨迹 vs 已验证状态”与 `ac prime` trust boundary 完美共鸣。 | **纳入 Stage 2 候选 Backlog + 评测口径升级**：后续若做宿主集成深化（P-C），优先评估周期/非正常退出兜底的未验证恢复面包屑（标记 `UNVERIFIED_BREADCRUMB`，绝不冒充 verified）；评测口径纳入「每次真实拦截成本」。 |
| **`r/AI_Agents`**<br>`u/shoumikgoswami` | 8 对任务均值背后可能有大任务偏斜，要求在均值旁同时报告 **per-task min / median / max 区间**。 | **高**：实测方法论严谨度提升；复核后反而证实长任务/双会话链成本倍率更低（固定治理开销被摊薄）。 | **立即吸纳（评测报告规范）**：后续所有公开实测与 Stage 1 Decision Card 均同时列均值与 per-task min/median/max 分布。 |
| **`r/AI_Agents`**<br>`u/MuseForMark`、`u/Fano-Donners` & **`r/AgentsOfAI`** `u/30DaysEarlyOfficial` | 三位开发者独立达成共识：干净单会话任务上静态 `AGENTS.md` 已经足够，治理层是纯开销；应定位为**高风险/跨会话/受保护路径场景选择性开启（selective）**，而非一刀切常开。 | **高（战略校准）**：与我们 60-run Route A 数据（干净任务 DeepSeek `$0.0032` vs `$0.0013`）完全一致，避免产品定位过度推销引发开发者反感。 | **内化为产品定位与文档口径**：强化“轻量单次改动直接用静态规则；跨宿主、长链路、受保护测试防篡改场景再启用 `ac verify` 门禁”的诚实定位。 |
| **`r/AgentsOfAI`**<br>`u/Resident-Log-4754` & **`r/AI_Agents`** `u/nuyioff` | ① 关注“含返工与人工 Review 的每美元有效正确产出”；② 一致认为**已提交 `--no-verify` 改弱受保护测试（`A2a`）**才是最令人夜不能寐的真实分水岭——此时 handoff 文本本身已不是弱点，**基线（baseline）本身必须被保护**。 | **高（价值锚点验证）**：高度确认了 Route A 中唯一 `+100pp` 机械差异点的用户心理共鸣，但同时提醒仍缺“现实仓自然发生频率”数据。 | **锁定 Stage 1/2 主叙事锚点**：停止用“单仓未提交漂移”作主卖点，聚焦“基线到 HEAD 受保护路径防篡改 + 跨宿主未提交现场核对”，并在外部访谈中重点测自然事故频率。 |
| **`r/AgentsOfAI`**<br>`u/Skorupinski_Jomii` | 询问 Blind Holdout 相对 Batch 1 的回合/命令数差异；复核发现 `V17-H2` 因模型误将 `--allow-protected-path` 传给 `ac verify` 产生 ~60k 缓存回放摩擦。 | **中高**：独立触发了对 `V17-H2` UX 摩擦的再次确认。 | **纳入 Stage 2 P-B 候选 Backlog**：在 `ac task claim` / `ac task show` 输出中更早、更醒目地展示已批准的 `allowed_protected_paths` 摘要，减少模型试错命令数。 |
| **`r/AgentsOfAI`**<br>`u/thefretfulrendition` | 询问 benchmark 能否跑非榜单内的其他 LLM。 | **中**：说明外部开发者有使用自定义/本地模型复跑评测的兴趣；现有 `cli.mjs run-api --provider custom --base-url` 已支持，但在对外发帖中曝光不足。 | **文档与传播微调**：后续评测文档/发帖可顺带一句标注支持 `--provider custom` 对接 OpenRouter/vLLM/Ollama，无需改代码。 |
| **`r/AgentsOfAI`**<br>`u/Erwin0xSmith` & `u/CalligrapherBorn71` | 认可仓外 Oracle + SHA-256 防污染方法论，关注不完整/过时上下文交接下的真实差异。 | **中（口碑验证）**：验证“透明不自评 + 强基线对照 + 认账局限性”是获取硬核开发者信任的最佳路线。 | **保持评测铁律不变**：继续坚持仓外独立 Oracle、强基线（52-LOC）对比与预注册淘汰纪律。 |

### 3. 中文社区 & Dev.to 反馈

| 来源与用户 | 原话核心信号 | 工程价值评估 | 吸纳裁决与落点 |
| :--- | :--- | :--- | :--- |
| **掘金 `7724729406769594368`**<br>`AI福利情报局` | 共鸣热缓存命中九成后的真实账单差异，特别认同 **Kimi 常开推理模型多拆回合悄悄吃预算** 的实测痛点。 | **中高**：印证了“推理模型对额外治理回合极度敏感”是真实用户痛点，也是未来若走减摩擦轨道时的核心杠杆。 | **纳入 Stage 2 消融观察项**：保持 `v1.6.7` 默认 Bridge 冻结直至 Stage 1 结束；进入 Stage 2 后在 DeepSeek/Kimi 上复测合轮消融（`verify && done` 等），仅当 0 安全退化且成本降幅达标（`>=20%`）再升格默认。 |
| **Dev.to `5114702`**<br>`Heinrich Neb` | 建议用极简台账追踪告警误报：每条告警记一行 `trigger_name + verdict (real / false alarm)`，两周后按触发器计数决定先收紧哪条规则。 | **低-中（运营/规则调优方法论）**：对 `ac memory lint` / 规则维护有方法论启发，但 AC 本地 CLI 没必要引入专门告警台账子系统。 | **明确不新增核心功能**：留作 `ac stats` / 规则复盘的轻量参考，遵守 `DEC-06` 防膨胀。 |

---

## 三、本轮实际动作与留档边界

1. **已落地改动（仅文档与巡检配置，零 `src/` 改动，零 `project.toml` 新键）**：
   - 更新 `README.md` 与 `README.zh-CN.md`：在首个 `ac verify` 示例旁补充 `verify_input_paths = ["output/report.html"]` 实用说明；
   - 更新 `docs/launch/monitor-targets.json`：登记 `r/LLMDevs` 新帖（`1yxnluu`）、补充 7 个已核实 Subreddit 版规、优化 X 搜索查询词、覆写 `2026-12-31` 最新巡检快照；
   - 归档本综合评估报告（`docs/reviews/2026-12-31-community-feedback-synthesis.md`）。
2. **明确暂不动的部分**：
   - **不急于实现 `ac task reopen`、定时面包屑或改默认 Bridge**，亦**不发新 npm 版本**，严格等外部 8–12 人真实试用信号补齐 `STAGE1-GATE-01` 决策卡后再统一选择 Stage 2 唯一主线。
3. **脱敏自检**：全文零本机绝对路径、零凭据/Token。
