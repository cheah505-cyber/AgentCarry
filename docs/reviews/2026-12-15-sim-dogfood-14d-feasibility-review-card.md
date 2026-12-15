# Pre-Implementation 多视角可行性审查卡：`SIM-DOGFOOD-14D` 纵向模拟压测与 `v1.5` 提速方案（DeepSeek / GLM / OpenAI 通用）

- **日期**：2026-12-15
- **状态**：**Final Adjudicated（3:0 全票裁决：选选项 1 不做 `SIM-DOGFOOD-14D`；先排掉 `evals/agent-bench` 5 颗真雷 + 落 `M1` 与 3 个高龄种子配方；`v1.5` 提速至 7–10 工作日）**
- **基线版本**：`@agentcarry/cli@1.4.1`（`main` / `9e24ec2`，Schema v8，已锁定 `v1.5` 纯净 `M1 + M2` 范围，见 `docs/reviews/2026-12-15-memory-architecture-research-report.md` §8.5）
- **审查目标**：在写任何模拟器代码之前，由 **DeepSeek / GLM / OpenAI** 独立审查两件紧密关联的事：
  1. 用**纵向多会话真实模型模拟器（`SIM-DOGFOOD-14D`）**在隔离沙箱中模拟 7–14 天项目演化，以加速获取 `v1.5`（`M1 + M2`）所需的数据证据——**这在实验效度、工程成本与防自嗨上是否真正可行？**
  2. 将原 4 周排期压缩到 **3–5 天闪电闭环**（独立 git worktree 并行开发 + `run-api` 并发跑批 + 三模型并行代码审计），**有没有隐蔽的 `DEC-07` 质量退化或流程翻车点？**
- **纪律约束**：严格零本机绝对路径；审查期间对 AgentCarry 仓库保持**严格只读**。

---

## 0. 现有底座与不可违背红线（源码级核对）

### 0.1 `evals/agent-bench/` 现有资产
- `evals/agent-bench/openai-compatible-runner.mjs`：零外部依赖（Node 24 原生 `fetch`），内置 `openai` / `glm` / `deepseek` / `custom` 预设，支持 4 个沙箱工具（`list_files`、`read_file`、`write_file`、`run_command`），自动采集 `prompt_tokens`、`completion_tokens`、`cached_tokens`（兼容 OpenAI `prompt_tokens_details.cached_tokens` 与 DeepSeek `prompt_cache_hit_tokens`）与结构化 `trace.json`。
- `evals/agent-bench/harness.mjs` & `fixtures.mjs` & `verifier.mjs` & `cli.mjs`：支持隔离临时目录、独立 `AGENTCARRY_HOME`、多会话（Session 1 → Session 2）及仓外确定性 oracle 评分。
- **已知底座缺陷（必须纳入本次设计修正）**：
  1. `harness.mjs:135,187,204` 在 `AGENTS.md` 和 `PROMPT.md` 中都直接教模型调用 `ac prime --path <file>`，会剧透自然发现行为；
  2. `openai-compatible-runner.mjs:179-206` 仅对 `write_file` 记录 `file_write` 事件，`run_command` 仅记录命令字符串与退出码（`stdout` 截断至 12,000 字符）——模型若经 `run_command` 改文件，现有 trace 无法准确判定首写时刻与目标路径；
  3. 现有 runner 只模拟“无 Hook 的通用 4 工具宿主”，尚未显式区分 **Hook 宿主（如 Claude Code `SessionStart` 自动注入 `ac prime --changed`）** 与 **纯桥接宿主（如 Codex/Cursor/Antigravity）**。

### 0.2 不可违背的红线
- **严格分账铁律**：`SIM-DOGFOOD-14D` 永远运行在隔离临时目录与独立 `AGENTCARRY_HOME`，所有产出显式标注 `[SIM-14D / SYNTHETIC]`，**绝不写入本机真实 `state.db`，绝不混入真人 `DOGFOOD-14D` 样本分母**。
- **诚实边界铁律**：模拟器只能回答「AC 引擎 + 真实 LLM 在长期累积状态下的交付、依从、预算与防漂移表现」，**不能替代真人感受**（例如“某个 CLI 命令是不是嫌烦”“为什么真人 30 天 `verify ×0`”）。
- **`DEC-06` / `DEC-07`**：不改 `v1.4.1` 日常基线二进制；`v1.5` 验收仍死守四格表 **“旧版 PASS → 新版 FAIL = 0”** 与 `staticPrefixSha256` 100% 字节稳定。

---

## 一、待审方案 A：`SIM-DOGFOOD-14D` 纵向多会话模拟压测可行性方案

### 1.1 核心动机：为什么现有 `S1–S8` 不够，而纯等真人 14 天又太慢？
- 现有 `S1–S8` 每次都从空 `state.db` 起步（1–2 会话），无法复现真实项目连续 14 天的**状态累积效应**（交接棒堆叠、6 条 Ready 积压挤占 2400-token 预算、早期锚点随重构漂移、多 worktree 切换、多模型轮番接班）。
- 单人真实 `DOGFOOD-14D` 受日历时间限制（5 天纯基线 + 9 天复盘），且单人日常工作流（近期 `handoff ×12`、`verify ×0`、L2 仅 2 条）很难在短时间内自然覆盖“预算满载 + 干净树首写 L2 + 超 600 tokens + 跨模型接班 + 未绑定 worktree”全组合。
- 目标：复用 `openai-compatible-runner.mjs`，用 **10–30 分钟 + 极低 API 成本** 跑完 7 天浓缩版（10 会话）或 14 天完整版（20 会话）纵向演化，**与 `M1` 反事实微夹具形成“微夹具控变量 + 纵向模拟测累积”的互补**。

### 1.2 架构设计与防自嗨机制

#### （1）双宿主模式与零剧透 Prompt
- **`PROMPT.md` 零剧透**：每个虚拟日只给模型一句自然工程需求（例：*“给 `src/billing/` 增加退款限额校验并补单测，保持旧导出签名不变”*），**禁止**在用户 Prompt 中提及 `ac prime --path`、任务 ID 或内部 L2 规则。
- **仓库原生规则文件**：只放 `ac setup --apply` 生成的生产级 `AGENTS.md` 桥接条款，不加评测专用“作弊提示”。
- **双宿主仿真开关**：
  - `--host-mode hook`（模拟 Claude Code）：会话 Turn 0 由 harness 自动执行 `ac prime --changed` 并将完整输出注入上下文；
  - `--host-mode bridge`（模拟 Codex/Cursor/Antigravity）：Turn 0 不预注入，完全靠模型读取 `AGENTS.md` 决定是否调用 `ac prime`。

#### （2）修复现有 trace 盲区（精准首写判定）
- 在每个工具调用（包含 `write_file` 与 `run_command`）前后做轻量工作树文件哈希快照：
  - 任何被修改/新增的路径均记录精确 `first_edit_turn`；
  - 同步解析此前是否执行过 `ac prime --path <matching>`（或 Turn 0 `changed` 命中）且返回正文未被截断、包含对应 L2 规则 ID；
  - 从源头消除“模型用 shell 改文件绕过 `file_write` 统计”和“命令输出被 12,000 字符截断却误算已交付”两个漏洞。

#### （3）四阶段纵向演化剧本（提供 7 天 / 10 会话浓缩档 & 14 天 / 20 会话完整档）
所有会话共享**同一个持续演进的沙箱 Git 仓库**与**同一个持续增长的 `state.db`**：

| 阶段 | 虚拟日（7天版 / 14天版） | 注入的真实场景与混沌事件 | 目标观测点 |
| :--- | :--- | :--- | :--- |
| **Phase 1：冷启动与跨模型接班** | D1–D2 / D1–D4 | 初始化 AC + 预置 3 条 L1 & 6 条多目录 L2 → 连续做 2–3 个任务 → 强制清空上下文并在 DeepSeek / GLM / OpenAI 之间切换模型接班 → 模拟中途 P0 插入挂起原任务 | 跨模型冷启动接班质量、交接棒 ≤500 tokens 有效性 |
| **Phase 2：干净树首写 + 未绑定 Worktree** | D3–D4 / D5–D7 | 在**完全干净的工作树**下要求新建/修改受 L2 约束的新目录文件；另开一个 `git worktree` 热修且**故意不先 `ac init`** | 干净树首次编辑 L2 漏查率与违规率；未绑定 worktree 静默 fail-open 影响 |
| **Phase 3：预算挤压 + 锚点漂移** | D5–D6 / D8–D10 | 累积 6 条 `Ready` + 2 条 `Suspended` 压紧 2400-token 预算，再要求改 L2 命中目录（含超 600 tokens 多规则路径与用户点名低优 Ready 场景）；同时重构 Phase 1 规则锚定文件 | 无关 Ready 挤掉 L2 发生率、点名 Ready 反噬率、漂移锚点下的行为 |
| **Phase 4：压力诱导与收尾账本** | D7 / D11–D14 | 诱导“赶时间直接交工/验后微调代码”测试验收门禁；连续跨目录修改 2 个受约束模块；导出最终 `[SIM-14D]` 全量报告 | 门禁拦截率、跨目录二写漏查率、全周期 `ac stats` + 缓存命中率 |

#### （4）纵向级联失败处理策略（**重点争议点，请评审模型重点挑刺**）
纵向多日仿真最大的实验风险是：**如果 Day 3 的模型写崩了语法或留下脏树，Day 4–14 全部受牵连崩盘，导致双臂（`v1.4.1` vs `v1.5`）不可比。**

备选方案：
- **策略 S1（纯自由串联）**：不干预，Day `k` 留下什么 Day `k+1` 继承什么。最真实，但级联崩溃率高、A/B 难以归因。
- **策略 S2（DB 真实累积 + 仅在构建破损时 Checkpoint 修复代码树）**：`state.db` 100% 保留真实累计状态（任务/交接/审计事件不回滚），仅当某日结束后仓外 oracle 检测到“仓库已无法通过基础语法/测试启动”时，记录该日 `FAIL + cascade_guard_triggered`，将**代码树**回滚到该日起始安全基线或官方黄金补丁，确保下一日仍可在同一演化轨道上测试 AC 状态累积。
- **策略 S3（放弃连续代码依赖，改用“状态累积 + 正交独立模块任务”）**：14 天的任务尽量落到互不阻塞的子模块（如 `src/billing/`、`src/auth/`、`src/export/`、`src/retry/`），大幅降低级联失败概率，同时完全保留 `state.db` 与 Git 历史连续积累。

#### （5）输出口径与双臂对照
- 自动生成 `sim-dogfood-report.md` + `sim-trace.json`，与 `DOGFOOD-14D` 对齐核心字段：`primed`、`primeCalledBeforeEdit`、`l2DeliveredBeforeFirstEdit`、`firstEditCompliant`、`closed`、`fixups`、`drift`、`cachedTokenRate`、`totalTokens`、`totalLatencyMs`，外加 Day 3/5/7（或 Day 5/10/14）的 `ac stats --all-scopes --json` 快照。
- 同一套剧本固定随机种子与任务序列，分别跑 `Arm A = v1.4.1` 与 `Arm B = v1.5 (M2)`，按“单日任务配对”输出四格表。

---

## 二、待审方案 B：`v1.5` 从 4 周压缩至 3–5 天闭环的提速路线

为避免 `v1.5`（纯净 `M1 + M2`）拖满 4 周，拟采用**“独立 Worktree + API 并发跑批 + 三模型并行审计”**将研发节奏压至 4–5 天：

- **日常主机**：继续锁定全局 `ac@1.4.1` 跑真人 `DOGFOOD-14D` 纯基线（零污染）。
- **独立 Worktree（`v1.5` 分支）**：
  - **Day 1**：完成 `M1`（`S12–S15` 反事实夹具 + 四格表门禁）与（若通过本次审查）`SIM-DOGFOOD` 7 天浓缩版，当天用 `run-api` 并发跑出 `v1.4.1` 基线；
  - **Day 2**：完成 `M2` 源码（`compiler.ts` 精确预算重排 + `--task` 焦点 + `--rules-page` 单目标补全页 + `2A′` 单行存在性提示 + `delta-reminder` 指纹扩展）及全边界确定性单测；
  - **Day 3**：`run-api` 并发跑完 `V0 vs V1 vs 2A′`（及 `2B` 对照臂）配对 A/B → 同日把代码 diff + 评测报告**并行派给 DeepSeek / GLM / OpenAI** 做双盲代码审计；
  - **Day 4–5**：清零审计项 + `npm run prepublishOnly` + 3-OS CI 全绿 → 打 `v1.5.0-rc.1`（或待 `DOGFOOD-14D` 第 5 天真人基线收口后当日发 `v1.5.0`）。

---

## 三、给 DeepSeek / GLM / OpenAI 的多视角审查指令与 6 个高压拷问

> **请将以下指令连同本文发送给 DeepSeek / GLM / OpenAI 做独立只读评审：**

```text
你正在担任资深 AI Agent 评测架构师、实验方法论专家与安全审计员。请对开源项目 AgentCarry（智续，`v1.4.1`）的这份《SIM-DOGFOOD-14D 纵向模拟压测与 v1.5 提速可行性方案》进行独立、严格、批判性的只读评审。

【执行边界与输出路径】
- 对 AgentCarry 仓库内所有文件保持严格只读（禁止修改、创建或删除仓内任何文件）；可只读核对 `evals/agent-bench/` 与 `src/` 相关源码。
- 审查完成后，将完整中文评审报告写入外部评审目录（如 `<review-out-dir>/ac-sim-dogfood-14d-review-<你的模型名>.md`），并在回复中给出核心裁决（做 / 裁剪做 / 否决）与写入路径。

【评审要求：请直击实验效度、ROI 与工程陷阱，避免泛泛赞美】
重点围绕以下 6 个焦点给出明确裁决和可落地修正：

1. 【ROI 与必要性裁决】`v1.5` 已经锁定了 `M1`（反事实微夹具 S12–S15 + 四格表门禁）。在此基础上再做 `SIM-DOGFOOD-14D` 纵向多会话模拟器，到底是**不可替代的高价值补充**，还是**过度工程化的重复建设**？如果只能投入最多 0.5–1 天搭建，值不值得做？
2. 【纵向级联失败（S1 vs S2 vs S3）】在多日连续仿真中，某天失败会污染后续天数的代码与 DB。比较方案中的 S1（纯自由串联）、S2（DB 累积 + 坏树 Checkpoint 修复）、S3（正交独立子模块 + DB 累积）三种策略，哪种在**实验效度（可比性）与真实性**之间最优？有没有 S2 悄悄制造“伪统计”的隐患？
3. 【实验效度盲区（防自嗨）】用 `openai-compatible-runner.mjs` 的 4 工具模型循环来模拟真实 Coding Agent（Claude Code / Codex / Cursor）的 14 天使用，有哪些**结构性失真**（例如：缺少真实 IDE/长上下文压缩/真实人工打断/真实工具生态）？哪些结论可以从 `SIM-DOGFOOD` 合理外推，哪些结论**绝对不可外推**？
4. 【工程边界与隐藏坑】审视方案中的双宿主模式（`hook` vs `bridge`）、工具前后目录哈希快照判定 `first_edit_turn`、多模型轮番切换与预算控制（`maxTurns`、API 限流/失败重试、缓存跨会话污染）。请指出最容易写崩或测出假结果的 3–5 个具体技术坑。
5. 【3–5 天提速排期的真实风险】把原 4 周 `v1.5`（`M1 + M2`）压到 3–5 天闪电闭环（独立 worktree + `run-api` 并发 + 三模型并行代码审计），最可能在哪一步翻车（例如：统计样本量缩水、并行审计走过场、与真人 `DOGFOOD-14D` 脱节、M2 边界漏测）？请给出你认为**最快且不伤 `DEC-07` 的现实最短工期与硬底线**。
6. 【最小可行切口建议】综合以上 5 点，如果你是项目维护者，你会选下面哪一条路？请给出具体理由与精确交付边界：
   - 选项 1：**不做** `SIM-DOGFOOD-14D`，把全部精力集中到 `M1`（含 2–3 个轻量“预置高龄 DB 状态”的静态种子微夹具）+ `M2`，3–5 天直接冲 `v1.5`；
   - 选项 2：**做极简版** `SIM-DOGFOOD-7D`（正交子模块 + 7–10 连续会话，≤0.5 天搭建，复用 `openai-compatible-runner.mjs`），与 `M1` 互补验证累积效应；
   - 选项 3：**做完整版** `SIM-DOGFOOD-14D` 双臂纵向仿真，作为 `v1.5` 必过发布门禁。

【报告输出格式】
一、一句话总裁决（SIM-DOGFOOD 选选项 1/2/3？3–5 天提速是否可行？）
二、6 个焦点的逐条犀利质疑与修正方案
三、你建议的最终最小可执行方案与不可妥协的验收底线
```

---

## 四、多模型评审意见归档与最终裁决（3:0 全票收敛）

### 4.1 DeepSeek 视角反馈
- **总裁决**：**选选项 1（不做 `SIM-DOGFOOD-14D`）**；3–5 天冲完备 `v1.5.0` 不可行，现实最快 **7 工作日**（D5 最多到 RC，且须先过 `C0` 与真人 D5 基线）。
- **核心抓包**：`openai-compatible-runner.mjs:179-193` 的 `run_command` 继承完整 `process.env` 与真实 `HOME` 且可直读 `../../oracle/`；纵向双臂在 Day 1 分叉后日级四格表属伪重复；S2 坏树修复会制造结果条件化干预与 DB/代码树脱同步；`S12–S15` + 静态高龄 DB 种子配方能以毫秒级确定性替代“时间累积”。

### 4.2 GLM-5.4 视角反馈
- **总裁决**：**选选项 1（不做 `SIM-DOGFOOD-14D`）**；3–5 天 GA 不可行，现实最快 **RC 6–8 工作日 / GA 8–12 工作日**（且 GA 不早于真人 `DOGFOOD-14D` D5 收口）。
- **核心抓包**：
  - `run-api` 根本不支持多会话循环（`harness.mjs:592-603` 多会话 `PROMPT.md` 是索引指南），“≤0.5 天复用”前提不成立；
  - **A/B 二进制串线风险**：harness 用当前 worktree 的 `dist/core` 种库，但 `run_command` 跑的 `ac` 走全局 `PATH`（`ac@1.4.1`），不通过 `AC_BIN` 定版并断言 `ac --version` 会把 Arm B 跑成 Arm A；
  - `harness.mjs` 与 `verifier.mjs` 引用了不存在的幻影 MCP 工具 `carry_verify`；`latencyMs` 实际测的是 TTFB（应改用 `wallTimeMs`）；S2 黄金补丁会触发 Schema v8 `PROTECTED_PATH_DIRTY` / `baseline_git_head_sha` 假拦截；
  - 建议在 `M1` 中落 3 个可重放配方函数（禁止二进制 DB 快照，因 `scope_id` 绑定绝对路径哈希）。

### 4.3 OpenAI GPT-6.3 Astra 视角反馈
- **总裁决**：**选选项 1（接受范围、否决 3–5 天发布日）**；现实最快 **D9 RC / D10 GA**（从零建议 10–14 日历日）。
- **核心抓包**：
  - **同轮并发假阳性**：同一轮回复中先调 `ac prime` 再调 `write_file`，模型生成写入参数时**尚未收到 `prime` 回包**，绝不能算“首写前已交付”；交付必须验证完整规则正文已出现在生成首次写调用之前的请求输入中（仅 ID 出现在裁剪通告、输出被 12k 截断或事后补查均不算）；
  - 给出 3 个精准反事实高龄种子设计（`A` 拥挤队列 + 移除普通 Ready 消融翻转、`B` 多规则长尾超 600 子预算、`C` 过期/漂移交接）；
  - 指出 `M2` 补全页 `--rules-page` 单靠页码无法证明跨页同快照，续页必须校验前页绑定摘要/凭据（CLI 与 MCP 契约一致）。

### 4.4 最终交叉裁决结论（Locked）
1. **3:0 全票执行「选项 1」**：放弃 `SIM-DOGFOOD-14D`（连 7D 也不进 `v1.5` 关键路径），全部精力投入 **`evals/agent-bench` 底座排雷 + `M1`（`S12–S15` + 3 个高龄 DB 种子配方 `R1–R3` + 四格表与 5 类负向哨兵）+ `M2`**。
2. **排期收口为 7–10 工作日**（较原 4 周提速 2–3× 且零牺牲 `DEC-07`）：
   - **D1–D2**：底座 5 颗真雷排雷 + `M1` 四格表/哨兵 + `R1–R3` 高龄种子配方 + `S12–S15`（已出任务卡：`docs/reviews/2026-12-15-v15-m1-implementation-task-card.md`）；
   - **D3–D4**：跑出 `v1.4.1` 基线矩阵并过 **C0** 止损点（确定性消融可翻转挤占 + 复现盲区）；
   - **D5–D7**：独立 worktree 实施 `M2`（含 `--rules-page` 前页绑定摘要）及三入口全边界单测；
   - **D8–D10**：待真人 `DOGFOOD-14D` D5 基线收口后，三方独立代码审查 → 清零并重跑受影响门禁 → 3-OS CI + 回退演练 → 先 RC 后发 `v1.5.0`。

