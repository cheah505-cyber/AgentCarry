# AgentCarry（智续）记忆治理与上下文演进调研报告（多模型评审版）

- **日期**：2026-12-15
- **状态**：**Final Adjudicated（已完成 3 轮 × 3 模型共 9 份独立评审/盲研/分歧对抗，最终裁决见第八节；前七节保留原始提案正文以供溯源对照）**
- **基线版本**：`@agentcarry/cli@1.4.1`（`main` / `0e45270`，Schema v8，120/120 单测，6/6 evals，3-OS CI 全绿）
- **文档用途**：归档本轮 **DeepSeek / GLM-5.4 / OpenAI GPT-6.3 Astra** 多视角调研、勘误与 `v1.5` 最终立项裁决。

---

## 0. 项目背景、代码基线与不可违背红线

### 0.1 产品定位与当前能力快照（`v1.4.1`）
**AgentCarry（智续）** 是本地优先（Local-First）、跨工具中立、安全优先的 AI Agent 项目连续性与治理引擎（单 npm 包 `@agentcarry/cli`，Node.js `>=24`，内置 `node:sqlite`，无向量库、无常驻 Daemon、无内置 LLM API Key 依赖）。

截至 `v1.4.1`，已落地 7 大核心能力（详见 `docs/CAPABILITIES.md`）：
1. **跨宿主/跨会话连续性**：`ac init` / `ac setup` / `ac handoff`（≤500 tokens，按 `clone + worktree + branch` 隔离）/ `ac hibernate & wake`（含 Git 漂移门禁）/ 单向只读导出 `.agentcarry/PROJECT_INDEX.md`。
2. **版本化验收门禁**：Schema v8 任务基线锚点（`baseline_git_head_sha`）+ 人类预授权受保护路径（`allowed_protected_paths_json`）+ 快照/命令摘要绑定 + 验后改代码失效 + `PROTECTED_PATH_DIRTY`/`PROTECTED_PATH_COMMITTED` 双拦截 + `--isolated-worktree` + Commit Provenance Trailers。
3. **Token 预算治理与 Prompt Cache 友好编译**：`ac prime` 静态前缀 + 动态尾部（DeepSeek 实测 92.8% 真实缓存命中）；L1 强限 `12 槽 / 800 tokens`（单条 ≤200 tokens）；路径作用域 L2 按 `--changed` / `--path` 注入（上限 64 槽、单次 prime ≤600 tokens）；`ac hook delta` 稳态零重复。
4. **防膨胀记忆门禁与离线冷检索**：L1/作用域 L2 强制 `origin_why` + 6 类结构化证据锚点（`task:`/`adr:`/`commit:`/`event:`/`file:<path>:<line>`/`review:`）+ 非泛化 `trigger_cond` + 人类 TTY/UI 审批 + 零和置换（`--replace`）；`ac memory search` 支持 SQLite 离线冷检索；`ac distill` / `ac import` 强制仅入 `proposed` 收件箱。
5. **确定性安全防线**：写前高置信度密钥硬拦截（零明文落盘）、MemoryTrap 投毒隔离、动态区 `TRUST_BOUNDARY_NOTICE` 信任边界、MCP 禁用跨项目/改策略参数。
6. **本地可观测与体检**：`ac stats`、`ac ui` 只读单快照统计与 Prime Budget 面板、`ac doctor`（`DOC-01..07` + 工作区 `WS-01..03`）、`evals/agent-bench/` 多模型 A/B 评测框架。

### 0.2 关键对照源码清单（用于核对事实）
- 记忆存储与写前门禁：`src/core/db/memory-repo.ts`、`src/core/db/migrations.ts`（`memory_entries`、`audit_events`）、`src/security/evidence.ts`、`src/security/write-gate.ts`
- 记忆 CLI 与提炼导入：`src/cli/commands/memory-command.ts`、`src/core/memory/workflow.ts`、`src/core/memory/distill-import.ts`
- 上下文编译与导出：`src/core/prime/compiler.ts`、`src/core/prime/export-index.ts`
- 体检与统计：`src/core/doctor/doctor.ts`、`src/core/stats/stats.ts`

### 0.3 不可静默违背的架构红线（引自 `PROJECT_SUMMARY.md`）
| 编号 | 红线内容 |
| :--- | :--- |
| **DEC-02** | SQLite 与仓库磁盘文件是唯一事实源；导出的 Markdown 永远是**单向只读投影**，绝不反向授信入 SQLite。 |
| **DEC-03** | State-First + 同事务只追加 `audit_events`，保留稳定实体 ID、作用域、修订 `revision` 与 `content_hash`。 |
| **DEC-04** | 确定性代码强制治理边界，绝不依赖 Prompt 软约束；诚实声明治理护栏 ≠ OS 沙箱；关键审批/策略仅人类可改。 |
| **DEC-06** | `ac prime` 静态前缀必须保持字节级确定性稳定（保护 Provider Prompt Cache）；动态现场尾部追加；L1 严控证据与预算。 |
| **DEC-07** | **Quality-First 质量零退化硬前提**：所有功能增强与 Token 优化必须保证或提升工作质量，禁止以牺牲正确性、规则完整性、排错可读性或一次做对率换取省 Token。 |
| **NO-01 / NO-02** | 不做通用个人记忆中间件；不引入向量库、图数据库、重型 UI、常驻通用拦截器或云端强依赖。 |
| **NO-03** | 不向模型暴露自由切换项目、作用域、操作者或绕过审批的能力。 |
| **L1 只读约束** | `ac prime` / `ac memory search` 等读路径必须保持严格 SQLite 只读，严禁在 prime 时写入副表或统计字段。 |

---

## 一、总览结论与四专题适配度矩阵

本次围绕 4 个前沿议题展开调研，结论是：**4 个方向均包含值得吸收的工程洞见，但必须做“去重型化、去黑盒化、确定性优先”的裁剪，避免 AC 滑向通用向量/图记忆中间件的同质化泥潭。**

| 调研议题 | 业界代表范式（2025–2026） | 与 AC 契合度 | 建议定位 | 核心收编策略 | 明确拒绝的部分 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. 何时记 / 何时改 / 怎么防腐烂** | Write Bouncer、Valid-Time Invalidation、Lineage / Staleness Governance | **极高（核心闭环缺口）** | **P0 主干增强** | 摩擦事件触发提炼 + 写入/审批冲突预警 + `ac memory revise` + 确定性锚点/glob 活性探针（`ac memory lint` / `DOC-08`） | 盲目按时间衰减分数自动遗忘核心架构/安全红线；在 `ac prime` 读路径写访问计数 |
| **4. 精简顶层注入（Context Injection）** | ETH Zurich 2026 (`arXiv:2602.11988`)、Progressive Disclosure（薄索引 → 按需加载） | **极高（直接提质降噪）** | **P0 主干增强** | 动态区极薄 L2 目录索引（消除干净工作树盲区）+ `DOC-06` 软阈值收紧 + 经 `evals` A/B 验证的 L1 渲染去噪与积压折叠 | 未经 `DEC-07` A/B 验证就粗暴截断 `origin_why` 或删减影响排错的关键信息 |
| **3. 原始日志作文件系统 + 编译成 Wiki** | Karpathy LLM Wiki (2026.04)、OpenViking (`viking://`)、Event/Wiki 分离 | **高（借型守界）** | **P1 分层落地** | 3A：只读脱敏 `raw/` 文件系统视图（供 `rg`/`read_file`）；3B：确定性多页只读 `wiki/` 投影 + 可选 BYO-Agent 语义 Wiki 降权边界 | 允许 LLM 直接编辑 `wiki/` 并将其反向授信回 SQLite（违背 `DEC-02`）；将 Wiki 塞进静态前缀（违背 `DEC-06`） |
| **2. 后台 Observer + 时序图谱 + ICL** | Mastra Observational Memory、Claude Auto Dream、Zep/Graphiti 双时态、ACE / Dynamic Cheatsheet | **中（借魂不借壳）** | **P1–P2 裁剪吸收** | 确定性事件 Observer + BYO-Agent `--pack` 协议；SQLite `topic_key + Git 纪元` 轻量双时态；基于 `ac verify` 真实反馈的增量 Playbook | 内置常驻后台 Daemon、内置 LLM API Key 计费黑盒、图数据库/NER 实体抽取、后台 LLM 自动激活规则 |

---

## 二、专题 1：何时记、何时改、怎么防腐烂（可行性与落地设计）

### 2.1 业界共识（2025–2026）
- **无治理的长期记忆是负债而非资产**：持续只增不减会导致 **Context Rot（上下文腐烂）**、**Semantic Drift（反复二次摘要导致的语义失真）** 与 **Staleness（把曾经正确的过时规则当真理执行）**。
- 工程界普遍收敛为三道防线：① 严格区分短期草稿与长期记忆，通过“Write Bouncer”门禁过滤低价值噪音；② 事实变更时用显式 **Supersede / Valid-Time Invalidation** 取代静默覆盖，并保留血缘（Lineage）；③ 将记忆生命周期与上游源变更绑定，避免“复印件的复印件”式循环摘要。

### 2.2 AC 现状审计（基于源码事实）
- **已具备的扎实底座**：
  - `src/security/evidence.ts`：强制 `origin_why` 附带可解析结构化锚点（`task:`/`adr:`/`commit:`/`event:`/`file:<path>:<line>`/`review:`）及非泛化 `trigger_cond`。
  - `src/core/db/memory-repo.ts`：强制写前密钥扫描、MemoryTrap 隔离、`L4_HUMAN_VERIFIED` 审批与 L1 `12 槽 / 800 tokens` 零和置换（`--replace`）。
- **三大真实缺口**：
  1. **何时记缺“高信噪比触发器”**：`src/core/memory/distill-import.ts`（`distillScopedMemory`）目前只是机械遍历全部 `done` 任务与 `capsules` 生成 `"Verified pattern from..."` 模板，既不会识别“踩坑后修复”的高价值事件，也不会过滤普通例行任务。
  2. **何时改缺“冲突检测与修订工作流”**：`src/cli/commands/memory-command.ts` 无 `revise`/`supersede` 快捷命令；在 `add` / `promote` 时，系统不检测同 `path_globs` 或同 `file:` 锚点下是否已有相互冲突的活跃规则。
  3. **怎么防腐烂几乎空白**：`src/core/doctor/doctor.ts`（`DOC-04`）只扫描仓库 Markdown 死链，**完全不校验 SQLite 中活跃 L1/L2 规则的 `evidence_anchors_json`、`path_globs_json` 与真实代码树之间的漂移或失活**。

### 2.3 能否实现与 AC 确定性落地方案
**结论：完全可实现，且 80% 核心价值可在“零 Schema 迁移、零 LLM、零向量库”前提下确定性完成。**

#### （1）何时记（Write Policy：事件摩擦驱动 + 不可推导原则）
- **写入标准明文化（只记“不可从代码直接推导的地雷与已决约束”）**：
  - 应记录：隐式架构不变量、踩坑根因、非显式工具/环境约束、人工裁决的取舍（ADR）。
  - 禁止记录：可直接从 `package.json` / `tsconfig.json` / 目录树 / Linter 配置读出的常识，以及单次平滑完成的例行任务描述。
- **确定性摩擦信号提炼（升级 `ac distill`）**：
  - 扫描同事务只追加的 `audit_events`，只对满足真实摩擦条件的任务/会话提取候选：
    - 同一任务经历 `≥2` 次 `verify` 失败后最终通过（附带失败→通过的 `event:` 与 `commit:` 锚点）；
    - 曾触发 `task.complete_rejected`（如 `PROTECTED_PATH_DIRTY` / `VERIFICATION_EVIDENCE_STALE`）；
    - 人类执行过 `task set-policy` 调整策略，或解除了非空 `handoff.blockers`。
  - 所有产物仍强制 `proposeOnly: true` 进入 `proposed` 收件箱，不自动激活。
- **写前重叠/冲突提示**：
  - `add` / `propose` 时确定性计算候选条目与现有 `active`/`proposed` 条目的：① `pathGlobs` 路径空间重叠；② `file:` 锚点路径交集；③ 标题/关键词 Jaccard 重叠。命中阈值时在输出中显式返回 `overlapCandidates`，提示“考虑 `--replace` 修订旧条而非新增”。

#### （2）何时改（Update Policy：只追加取代 + 审批并排对照）
- **保留不可变演化链**：绝不原地静默修改活跃规则正文；任何修改均体现为“创建新条目 + 原子 `--replace <oldId>`”，旧条目置为 `superseded` 并挂接 `superseded_by_entry_id`。
- **新增 `ac memory revise <entryId>`**：预加载旧条目的 `tier`/`category`/`pathGlobs`/`anchors` 作为基线，允许局部修改字段并生成新提案或经人类确认原子取代旧条目。
- **审批冲突对照**：在 `ac memory promote` 与 `ac ui` 审批面板中，自动列出与待审条目共享 `path_globs` 或 `file:` 锚点的活跃规则，要求审批人显式决策“共存”还是“勾选取代（`--replace`）”。

#### （3）怎么防腐烂（Anti-Rot：锚点活性探针 + 人工保鲜，而非时间自动遗忘）
- **关键架构判断**：
  - **禁止时间衰减自动遗忘**：安全/治理红线若长期未被触犯恰恰说明它生效良好，不能因“60 天未提及”而被自动降权删除（违背 `DEC-07`）。
  - **禁止在 `ac prime` 中写入访问时间**：严守只读红线，保护多并发与缓存稳定性。
- **只读确定性活性巡检（新增 `ac memory lint`，接入 `ac doctor` `DOC-08`）**：
  1. **`STALE_ANCHOR`（死锚点）**：解析 `evidence_anchors_json`：
     - `file:<path>:<line>` 对应文件已不存在 → `warn`/`error`（高危腐烂）；
     - 文件存在但目标行号超出总行数 → `warn`（锚点漂移）；
     - `adr:` / `review:` 指向的文档不存在或已被标记废弃 → `warn`。
  2. **`ORPHAN_GLOB`（僵尸路径规则）**：将每条活跃 L2 规则的 `path_globs` 对当前 `git ls-files` 求匹配，命中文件数为 `0` → `warn`（目录重构导致规则永不触发）。
  3. **`DRIFT_NEEDS_REVIEW`（高漂移待复核）**：对锚点关联文件运行只读 `git log --since=<entry.updatedAt> --oneline -- <files>`；若提交数或改动规模超阈值（例如 `>=5` 次提交），标记 `info/warn` 提醒复核。
  4. **配套处置动作**：支持 `ac memory confirm <id>`（记录人工复核事件刷新基线）、`ac memory revise <id>`（修订取代）、`ac memory demote <id>`（平滑降级到 `L3_COLD`，零常驻 token 成本但可冷检索）。

---

## 三、专题 2：后台 Observer 异步提炼、时序图谱隔离冲突与 In-Context Learning

### 3.1 业界代表技术拆解
1. **后台 Observer 异步提炼**：
   - **Mastra Observational Memory (OM)**：通过后台 **Observer**（未压缩消息达 ~30k tokens 时提炼为带时间戳的只追加观察日志，维持前缀可缓存）+ **Reflector**（观察日志达 ~40k tokens 时合并去重），在 LongMemEval 取得高分并保留 Prompt Cache。
   - **Claude Code Auto Dream / Letta Sleep-Time Compute**：利用空闲周期离线扫描历史原始会话日志（JSONL transcripts），合并纠偏、消除矛盾、更新长期记忆。
2. **时序图谱隔离冲突（Zep / Graphiti）**：
   - 采用**双时态知识图谱（Bi-Temporal KG）**：每条关系边同时记录 **Valid Time（现实世界有效区间）** 与 **Transaction Time（系统入库时间）**。新事实与旧事实冲突时不删除旧边，而是将其 `invalid_at` 封口，既防当下推理冲突又保留历史回溯视图。
3. **In-Context Learning（Dynamic Cheatsheet & ACE）**：
   - **Dynamic Cheatsheet (2025)** 与 **Agentic Context Engineering (ACE, 2025–2026)** 实证指出：反复让模型整篇重写一份摘要/记忆会引发 **Brevity Bias（过度压缩丢掉关键细节）** 与 **Context Collapse（多轮重写后信息雪崩）**。
   - ACE 通过 **Generator → Reflector → Curator** 分工，改用**结构化、原子化增量更新（Incremental Delta Playbook）**，基于自然执行反馈沉淀可复用经验。

### 3.2 对 AC 的适配判断：借什么、拒什么

| 子方向 | 明确拒绝（与 AC 冲突） | 精准吸收（AC 原生形态） |
| :--- | :--- | :--- |
| **后台 Observer 异步提炼** | 拒绝内置常驻守护进程、拒绝在 AC 内置调第三方 LLM API Key、拒绝后台静默修改活跃规则（违反 `NO-02`/`DEC-04`） | ① **零 LLM 确定性事件 Observer**：在 opt-in `Stop`/`SessionEnd` Hook 或 `ac handoff save` 时，异步/非阻塞扫描本会话 `audit_events` 摩擦信号入 `proposed` 队列；<br>② **BYO-Agent “Dream Pack” 协议**：`ac distill --pack` 导出上次提炼以来的只读结构化变更包，交给用户自己的 Agent（子会话或定时任务）充当 Reflector，通过 `carry_memory_propose` 提交草案，仍由人类审批晋升。 |
| **时序图谱隔离冲突** | 拒绝引入图数据库（Neo4j/Kuzu 等）、拒绝靠 LLM 做自由实体抽取 NER（代码仓实体本身就是路径/模块/任务/Commit，无需泛化图谱，违反 `NO-01`/`NO-02`） | **SQLite 轻量双时态 + 冲突域键**：<br>① AC 已有 Transaction Time 链（`audit_events` + `superseded_by_entry_id`）；<br>② 在未来 Schema v9 评估新增可选字段：`topic_key`（冲突域键，SQLite 唯一部分索引保证同 `topic_key` 至多 1 条 `active`）+ `valid_from_commit` / `valid_until_commit`（**以 Git 纪元而非物理时钟表达代码有效区间**，避免跨分支/rebase 错乱）。 |
| **In-Context Learning** | 拒绝自动无审核将 Agent 自我反思写入生效上下文（高幻觉/MemoryTrap 风险） | **基于真实执行反馈的增量 Playbook**：<br>AC 的原子 L1/L2 条目天然规避了整篇重写导致的 Context Collapse；更重要的是 AC 独有 **`ac verify` PASS/FAIL 与 `task.complete_rejected` 确定性执行反馈**。可将 `friction`/`convention` L2 规则视为受控 Playbook，并通过 `ac stats` / `evals/agent-bench` 观测规则上线前后相关路径的验证一次通过率，用真实质量指标驱动规则留存或淘汰。 |

---

## 四、专题 3：原始日志作为文件系统被查 & 编译成 LLM Wiki（Karpathy 模式）

### 4.1 业界模式：Karpathy LLM Wiki 与 Event/Wiki 分离
- **Karpathy LLM Wiki（2026.04）** 提出用“编译器式持续维护”替代“每次提问重跑 RAG”：
  - `raw/`：不可变原始源材料（只读）；
  - `wiki/`：互链 Markdown 知识页，配备内容目录 `index.md` 与只追加操作日志 `log.md`；
  - `CLAUDE.md` / `AGENTS.md`：维护 Schema 与操作契约；
  - 三大操作：**Ingest（增量吸收）**、**Query（从 `index.md` 导航查证）**、**Lint（查死链、矛盾、过时页）**。
- **OpenViking / 现代 Agent 存储分层** 进一步强化了 **Event Log（只追加原始记录，可直接 `grep`/`ls`/`read`）与 Compiled Wiki（精选视图）分离** 的文件系统范式。

### 4.2 与 AC 架构的冲突点与融合设计
- **AC 现状与契合度**：
  - AC 的 SQLite（`audit_events` + `tasks` + `handoffs` + `capsules`）天然就是高可信、脱敏、不可变的 `raw/` 账本；
  - 但当前 `src/core/prime/export-index.ts` 仅导出单文件 `.agentcarry/PROJECT_INDEX.md`（偏当前活跃现场快照），Agent 无法用自身最擅长的 `rg` / `glob` / `read_file` 工具像翻文件系统一样检索历史验证失败、历次交接与决策演进链。
- **必须死守的两条红线**：
  1. **`DEC-02` 单向投影铁律**：Karpathy 个人笔记型 Wiki 允许 LLM 直接编辑 `wiki/` 并视其为事实源；**AC 绝不可如此**——任何从 SQLite 导出的文件系统/Wiki 必须严格单向只读，绝不反向授信入 SQLite。
  2. **`DEC-06` 前缀隔离铁律**：导出目录绝不可自动注入 `ac prime` 或加入 `CANDIDATE_STATIC_ROUTES`（`src/core/prime/compiler.ts`），确保不破坏 Prompt Cache。

### 4.3 两层渐进落地方案
1. **3A：脱敏原始日志的只读文件系统投影（`ac export-fs`，100% 确定性、零 LLM）**
   - 默认物化至 `~/.agentcarry/projects/<project_id>/fs/`（或 `.gitignore` 覆盖的 `.agentcarry/fs/`，零 Git 脏树干扰）：
     - `raw/events/YYYY-MM.jsonl`：只追加、已脱敏的审计事件流（可直接 `rg` 搜索拒绝原因、策略变更、验证失败）；
     - `raw/tasks/<taskId>.md`：任务完整档案（验收策略、基线 SHA、脱敏验证诊断、关联 commit）；
     - `raw/handoffs/<handoffId>.md`：按时间归档的历史交接棒。
   - **工程收益**：无需新增复杂 MCP 查询工具，所有 Coding Agent 原生用 `rg`/`read_file` 即可实现零向量库冷历史检索。
2. **3B：确定性多页只读 Wiki 投影 + 可选 BYO-Agent 语义 Wiki**
   - **AC 原生确定性 Wiki（`ac export-wiki`，零 LLM）**：从 SQLite 直接编译互链只读 Markdown：
     - `wiki/index.md`（总导航目录 + 一行摘要，Agent 2 跳触达）；
     - `wiki/decisions.md`（由 `category='decision'` 与 `superseded` 链自动编译的决策演进史）；
     - `wiki/modules/<glob-slug>.md`（按 `path_globs` 分组的模块约束与 `friction` 踩坑集）；
     - `wiki/timeline.md` & `wiki/log.md`（里程碑与事件只追加日志）。
     - 完整复用 `export-index.ts` 的 `content_sha256` 头校验与防手改覆写机制。
   - **可选 BYO-Agent 语义 Wiki（严格降权隔离）**：若用户希望将外部宿主的原始对话 JSONL（Claude/Codex transcripts）与 AC `raw/` 结合编译为更丰富的概念文档，应明确放于人类可控的参考目录（如 `docs/wiki/`），定位为 `L2_AGENT_DERIVED` 参考资料（由 `ac doctor` 扫死链与密钥），绝不自动注入 `ac prime`；其中提炼出的硬约束仍须走 `ac memory add --propose` → 人类审批晋升。

---

## 五、专题 4：精简顶层注入（Context Injection & Progressive Disclosure）

### 5.1 业界实证背景
- **ETH Zurich 2026 研究（Gloaguen et al., `arXiv:2602.11988`）** 在 SWE-bench Lite 与 AGENTbench 上的实证结论打破了“根上下文文件越全越好”的直觉：
  - LLM 生成或臃肿的根 `AGENTS.md`/`CLAUDE.md` 会令推理成本上升 **>20%**，甚至使部分场景任务成功率下降约 **3%**；
  - 根因在于**重复冗余**（复述代码库一眼可见的目录结构/脚本）与**过时规则的锚定干扰**。
- 业界最佳实践已全面转向 **Progressive Disclosure（渐进披露）**：Layer 1 极薄索引 + 不可推导红线（≤100–150 行）→ Layer 2 按路径/任务按需加载。

### 5.2 对 AC `ac prime` 与 `ac doctor` 的实测审计
以本仓当前 `ac prime --changed` 实际输出及 `src/core/prime/compiler.ts`、`src/core/doctor/doctor.ts` 源码为依据，AC 已具备行业领先的静态前缀缓存与按路径 L2 注入机制，但仍存在 **4 处可验证的优化空间**：

1. **核心缺口：干净工作树下存在「L2 规则不可见盲区」**
   - *事实*：当工作树尚无修改时，`ac prime --changed` 不会注入任何 L2 规则，且输出中**完全不提示仓库里存在哪些路径作用域 L2 规则**。若 Agent 未提前调用 `ac prime --path <file>` / `carry_prime(paths)`，在首次改动受约束模块时容易漏掉关键 L2 规范。
   - *建议*：在 `DYNAMIC_BOUNDARY_MARKER` 之后新增 **~20–40 tokens 的极薄 L2 目录索引**，例如：
     `Available scoped L2 rules (not loaded yet): src/security/** (2), src/core/db/** (3) — call ac prime --path <file> before editing.`
   - *价值*：不破坏 `staticPrefixSha256`，以极低 token 代价打通真正的“Layer 1 薄索引 → Layer 2 按需加载”闭环，属于**直接提质（`DEC-07`）**的渐进披露升级。

2. **L1 静态前缀中的 `why:` 冗长叙事占压配额**
   - *事实*：`src/core/prime/compiler.ts:377` 目前将每条 L1 的完整 `origin_why` 全文内联进静态前缀。以本仓 3 条 L1 为例，冗长背景描述占去相当比例的 800-token 宝贵配额（挤占真正能容纳的高价值规则槽位）。
   - *建议*：评估将顶层 L1 渲染精简为 `title + body + trigger + 结构化短锚点（如 [adr:DEC-06, file:src/core/scope/manifest.ts:39]）`，完整背景留待 `ac memory show <id>` 按需展开。
   - *硬前提（`DEC-07`）*：**严禁拍脑袋上线**；必须先在 `evals/agent-bench/` 上跑多模型 A/B 对比，验证精简 `why:` 后规则遵守率与一次做对率不低于基线才可合入。

3. **动态区积压任务稀释当前焦点**
   - *事实*：`Ready Tasks` 与 `Suspended Watchlist` 在积压较多时会连续铺满动态区预算，稀释模型对 `Active Handoff` 与 `In-Progress Tasks` 的注意力。
   - *建议*：当 `ready` / `suspended` 条目数超过阈值（如各 >3 条）时，顶层仅展示最高优先级 Top-K + `(+N more via ac task list)`，其余按需拉取。

4. **`ac doctor` `DOC-06` 顶层指令文件体检阈值偏宽松**
   - *事实*：`src/core/doctor/doctor.ts:594` 当前仅在 `AGENTS.md`/`CLAUDE.md` 超过 `300 行 || 3000 tokens` 时报 `warn`。
   - *建议*：保留 `>300 行 || >3000 tokens` 为 `warn`（向后兼容不破坏现有 `--strict` 仓），新增 **`>150 行 || >1500 tokens` 的 `info` 瘦身建议**，引导用户将目录级细节迁移到 AC 路径作用域 L2，并提示移除代码库可直接推导的目录树/脚本复述。

---

## 六、架构路线备选方案、风险与优先级路线图

### 6.1 关键假设与主要风险
- **核心假设**：AC 的长期护城河是「跨工具中立的本地确定性治理与接班控制面」，而非通用个人向量记忆库（`NO-01`）。
- **核心风险与缓解**：
  1. **缓存退化风险（`DEC-06`）**：动态索引或 Wiki 路径若误入静态前缀会导致 `staticPrefixSha256` 抖动 → *缓解*：所有变动索引严格置于 `DYNAMIC_BOUNDARY_MARKER` 之后，继续由自动化基准断言 `100%` 静态前缀稳定。
  2. **省 Token 伤质量风险（`DEC-07`）**：过度精简 L1/动态区可能引发漏规则或排错失焦 → *缓解*：所有 `ac prime` 输出改动一律先过 `evals/agent-bench` 多模型 A/B 验收。
  3. **架构膨胀与跨平台维护风险（`NO-02`）**：引入后台进程/LLM API/图库会摧毁单包零配置体验 → *缓解*：严格分离核心确定性控制面与可选外部 Agent 协作层。

### 6.2 两个可行架构备选方案对比

| 维度 | 方案 A（推荐）：治理内核确定性增强 + BYO-Agent 协议 | 方案 B：AC Core + 独立可选本地伴随包（`@agentcarry/dream`） |
| :--- | :--- | :--- |
| **系统边界** | 全部能力留在单包 `@agentcarry/cli` 内，100% 确定性（零 LLM、零 Daemon）；需要 LLM 语义提炼/概念 Wiki 时通过 `--pack` + Skill 交给用户现有宿主 Agent | `@agentcarry/cli` 保持纯确定性内核；另拆独立可选包接入本地/API 模型定期异步扫描 transcript、自动生成提案与语义 Wiki |
| **适用前提** | 单人研发、刚进入 14 天 Dogfooding、强调零配置与 3-OS 稳定 | 社区形成强烈刚需“全自动后台消化长会话 transcript”且用户愿单独配模型 Key/额度 |
| **优点** | 零新运行时依赖、零 API 费用黑盒、安全边界清晰、维护成本可控 | 对重度非结构化对话的自动归纳体验最省心 |
| **代价与风险** | 语义级提炼需宿主侧触发（手动或 `/schedule`），非纯后台无感运行 | 维护面翻倍（模型适配、密钥管理、后台锁竞态、幻觉噪音治理） |

> **明确排除的方案 C**：在 `@agentcarry/cli` 核心直接集成向量数据库、图数据库或常驻 LLM Daemon——直接破坏 `NO-01`/`NO-02`/`DEC-02`，得不偿失。

### 6.3 按优先级排序的演进路线与验收标准（衔接 `DOGFOOD-14D`）

| 优先级 | 阶段与范围 | 是否改 Schema | 核心交付物 | 量化验收标准（DoD） |
| :--- | :--- | :--- | :--- | :--- |
| **P0-1** | **记忆防腐烂与冲突修订闭环**（专题 1） | **否（保持 v8）** | `ac memory lint`（接入 `ac doctor` `DOC-08` 查死锚点/僵尸 glob/高漂移）；`ac memory revise`；`add`/`promote` 冲突重叠预警 | 只读零写入兼容 v4–v8 DB；单测覆盖 3 类腐烂与原子 supersede 链且零误报 |
| **P0-2** | **渐进式顶层注入优化**（专题 4） | **否（保持 v8）** | `ac prime` 动态区极薄 L2 目录索引；`DOC-06` `150 行/1500 tokens` `info` 线；L1 精简渲染 & 积压折叠的 `evals/agent-bench` 多模型 A/B | `staticPrefixSha256` 100% 字节稳定；`evals/agent-bench` 任务通过率与 L2 触达率 **≥ 基线（`DEC-07`）**，干净树漏规则率显著下降 |
| **P1-1** | **摩擦提炼 + 只读 `raw/` 与确定性 `wiki/` 投影**（专题 1/2/3） | **否（保持 v8）** | `ac distill` 摩擦信号过滤 + `--pack` BYO-Agent 窗口包；`ac export-fs`（脱敏 `raw/events|tasks|handoffs`）；`ac export-wiki`（`wiki/index.md|decisions.md|modules/*.md|log.md`） | 严格单向只读（含 `content_sha256` 防覆写、零明文密钥、不污染 Git 脏树）；Agent 用 `rg`/`read_file` 2 跳定位任意历史任务与取代决策链 |
| **P2** | **轻量双时态冲突域 & Playbook 有效性度量**（专题 2） | **是（评估 v9）** | 视 `DOGFOOD-14D` 真实冲突频次决定是否立项 Schema v9：`topic_key` 唯一活跃约束、`valid_from/until_commit`、`last_reviewed_at`、`ac stats` 规则命中后验证通过率关联 | 向下只读兼容 v4–v8 DB；同 `topic_key` 并发激活被 SQLite 唯一索引确定性阻断；`npm run prepublishOnly` + 3-OS CI 全绿 |

---

## 七、给多视角评审模型（DeepSeek / GLM / OpenAI）的审阅指令与争议焦点

> **可直接复制以下指令连同本文一并发送给不同模型进行独立背靠背评审：**

```text
你正在担任资深 AI Agent 架构师与安全审计员，对开源项目 AgentCarry（智续）的一份架构调研与演进提案进行独立、批判性的只读评审。
请先完整阅读上述报告，然后严守报告第 0.3 节的项目红线（尤其是 DEC-02 单向只读投影、DEC-04 确定性治理、DEC-06 静态前缀稳定、DEC-07 质量零退化、NO-01/02 单包克制无重型依赖），给出你的独立判断。

请避免泛泛赞美，重点从以下 6 个维度输出犀利、可落地的建议：
1. 【取舍纠偏】报告对 4 个专题的“收编 vs 拒绝”边界是否合理？有没有我们低估了的高价值能力，或者高估了、其实会带来维护灾难的功能？
2. 【专题 1 · 防腐烂盲区】用 `file:<path>:<line>`、僵尸 glob 和 `git log` 做确定性防腐烂，有哪些致命边界条件（如重命名/rebase/单文件微调误报/非文件类决策如何保鲜）？有没有更稳妥的机制？
3. 【专题 2 · 轻量双时态与 Observer】“Git 纪元 + `topic_key`”替代图数据库、“BYO-Agent `--pack`”替代后台 Daemon，在真实多分支/长期项目中是否足够？会不会因为缺少自动触发而沦为没人用的死功能？
4. 【专题 3 · 只读 FS 与 Wiki 投影】`ac export-fs` + `ac export-wiki` 在单向只读约束下，是否会与现有的 `ac memory search`、`PROJECT_INDEX.md` 和 `ac ui` 产生功能重叠？如果只保留一个最核心形态，你建议怎么做？
5. 【专题 4 · 精简顶层注入与 DEC-07 张力】在 `ac prime` 动态区加「L2 薄目录索引」、压缩 L1 `origin_why`、折叠 `Ready Tasks`，各自对真实 LLM 依从度与缓存命中的正负效应怎么评估？哪一项最可能翻车？
6. 【优先级重排与最小闭环】如果未来 1–2 个月只允许投入极有限的单人研发精力，你会如何重排 P0/P1/P2，甚至砍掉哪些项？请给出你眼中最锋利的 v1.5 最小高价值切口。

输出结构建议：
- 一、总体裁决（赞同 / 有条件赞同 / 反对的要点清单）
- 二、按 6 个焦点的逐条深度质疑与修正建议
- 三、你建议的 v1.5 最小切口与明确应砍掉的清单
```

---

## 八、多模型评审意见归档与最终裁决（3 轮 × 3 模型 = 9 份独立报告收口）

> **本节覆盖全部 3 轮背靠背输出**：① 批判评审组（挑前七节初稿漏洞，3 份）；② 双盲独立调研组（未读前七节独立研究，3 份）；③ 三项核心分歧对抗辩论组（3 份）。凡与前七节初稿冲突之处，**一律以本节最终裁决为准**。

### 8.1 DeepSeek 视角反馈（评审 + 盲研 + 分歧对抗）
- **核心赞同**：拒绝向量库/图库/常驻 Daemon/内置 API Key/时间衰减自动遗忘；拒绝在 `ac prime` 读路径写计数；修订必须通过“新条目 + 原子 supersede”保留审计链。
- **核心质疑与修正**：
  - 砍掉 `ac export-wiki`、BYO 语义 Wiki、默认持久 `ac export-fs`、L1 `origin_why` 渲染压缩、`git log` 提交数漂移、Jaccard 模糊判冲突、基于 `verify` 通过率自动淘汰规则；
  - 指出 `memory_entries.scope_id` 可空会导致 SQLite `UNIQUE(project_id, scope_id, topic_key)` 失效（需 `COALESCE`），且 Git commit SHA 在多分支/rebase 下无全序；
  - 在分歧对抗中提出 **`1A′`（Schema v8 零迁移，复核与审批时锚点摘要仅放 append-only `audit_events` payload，不塞 `evidence_anchors_json`，退役用 `archived` + `memory.sunset/retired` 事件）**、**`2A′`（仅存在 active L2 且无显式路径时输出 1 行诚实存在性提示 + 预算重排保护显式焦点与 Top-1 Ready + 未交付 ID/`--explain`）**，以及 **`v1.5` 强制只做 `M1 + M2`**。
- **盲研独到发现**：引用 MemoryAgentBench / StaleBench / VibeMemBench 指出旧事实与新事实混入上下文会造成严重负迁移；建议补齐“真实编码结果”反事实回归基准与多 Agent advisory 路径声明评估。

### 8.2 GLM-5.4 视角反馈（评审 + 盲研 + 分歧对抗）
- **实测抓包（改变立项判断的关键事实）**：
  - 实查本仓活跃规则发现 **2/5 行号锚点已真实漂移**（`file:src/core/verify/workflow.ts:77` 现指 `throw error;`、`file:src/core/db/task-repo.ts:449` 现指其他逻辑），但文件存在、未越界且自创建后仅提交 2 次（`<5`），直接证伪了初稿“存在+未越界+≥5 次提交”的 lint 检测器；
  - 实查 `src/core/memory/distill-import.ts:508` 对休眠胶囊合成空心锚点 `file:.agentcarry/project.toml:1`，且 `src/core/db/memory-repo.ts:365-388` 允许普通 `L2_WARM` 无锚点；
  - 实查本仓 30 天真实审计事件：`handoff.saved ×12`、`task.cancelled ×5`、`task.complete_rejected ×1`、`task.verified_* ×0`、L1 仅用 3/12 槽（338/800 tokens），证伪“纯靠 `verify` 失败挖掘摩擦”与“L1 槽位紧张”假设；
  - 核对 `arXiv:2602.11988` 原文结论：受损的是 LLM 生成上下文文件，人类精写规则反而正向；指出 `TASKS.md` 的 `DOGFOOD-14D` 前 5 天纯基线窗口内严禁改 `ac prime` 默认输出；
  - 指出 `INDEX.md` 仍停留在 `v1.0.1` 却列在 `CANDIDATE_STATIC_ROUTES`；发现 `src/adapters/claude-code.ts:106-115` 对未绑定 worktree 静默 fail-open 导致 worktree 子代理零治理注入。
- **分歧对抗裁决**：主动放弃自己盲研初稿的 Schema v9/`sunset` 枚举与带内 JSON 快照（源码证伪：`promote` 重解析覆写 `evidence_anchors_json`，且新建枚举必须重建带自引用外键的 `memory_entries`），**3/3 全票收敛到 `1A′`**；建议 `2A+2B` 合并、否决 v1.5 上 `2C`（`PreToolUse`）；在排期上主张 `M2 + M4`（以 `ac events --jsonl` 服务 dogfood 统计）。

### 8.3 OpenAI GPT-6.3 Astra 视角反馈（评审 + 盲研 + 分歧对抗）
- **核心源码抓包**：
  - 指出 `src/core/db/memory-repo.ts:527-535` 准入计量含完整 `origin_why`，只改渲染层**不释放 12 槽也不释放 800-token 准入配额**；
  - 指出 `src/core/prime/compiler.ts:640-705, 790-855` 渲染顺序 L2 在前，但预算装入顺序却是 `handoff → in_progress → ready → scoped_l2 → suspended`，**总预算紧张时无关 Ready 会先挤掉已匹配 L2**；
  - 指出 `evals/agent-bench/harness.mjs:135,187,204` 脚手架已显式教模型传路径，现有 S3 无法检验“自然首写发现”；
  - 静态路径推演发现 `memory-repo.ts:1224-1368` 的 `quarantine` 路径未对 `archived`/`superseded` 做终态拦截，未来开放 `archived` 写入口前必须封死“archived → quarantine → promote”复活旁路；
  - 纠正对 v6 `human_seal` 触发器的误判：触发器只拦 `NEW.state = 'quarantined'`，不拦仅改 JSON 或置 `archived`。
- **分歧对抗裁决**：坚定选择 **`1A′`（Schema v8 零迁移 + 事件承接观察/复核/退役原因）**、**`2A`（极简条件短提示 + 预算重排保护显式目标 `--task` + 单目标规则补全页 `--path <file> --rules-page N` + 扩展指纹，拒绝 2B 截断目录假阴性与 v1.5 上 2C Hook）**、**`v1.5` 严守纯净 `M1 + M2`**（不夹带第三块），以四格表 **“旧版 PASS → 新版 FAIL = 0”** 为 `DEC-07` 硬门禁。

### 8.4 七处初稿勘误清单（已全部吸收修正）
1. **防腐烂检测器**：放弃“存在 + 未越界 + `git log ≥5`”与“零误报”口号，改为基于审批时事件快照的确定性可观察事实分级报告（归入 `v1.6` `M3`）。
2. **证据来源缺陷**：确认 `distill-import.ts:508` 休眠胶囊空心锚点 `file:.agentcarry/project.toml:1` 与 L2 空锚点缺口（归入 `v1.6` `M3` 优先修补）。
3. **动态区预算倒挂**：确认 `compiler.ts` 总预算紧张时无关 Ready 优先于已匹配 L2（升格为 `v1.5` `M2` 首要修复）。
4. **L1 `origin_why` 渲染压缩**：撤回该提案（不释放准入配额、静默损 `DEC-07`、L1 静态前缀享高缓存命中无经济收益）。
5. **持久 FS / Wiki 投影**：撤回 `ac export-fs`、`ac export-wiki` 与 `docs/wiki/`（位置两难 + 信任边界旁路 + 第二事实源）；历史检索改由 `v1.6` 只读 CLI（stdout `--json`/`--jsonl`）承接。
6. **Git 纪元与 `topic_key` 唯一索引**：撤回 `valid_from/until_commit`（多分支/rebase 无全序）与提前立项 Schema v9。
7. **`DOGFOOD-14D` 实验纪律**：严格遵守前 5 天纯基线期间不改 `ac prime` 默认输出与日常二进制。

### 8.5 交叉裁决与最终立项结论（Locked）

#### 1. 三项核心分歧最终拍板
- **分歧 1（数据模型）→ 锁定 `1A′`（3:0 全票）**：
  - `v1.5` 严守 **Schema v8 零迁移**、零新 `project.toml` 键、零新写路径；
  - 未来（`v1.6` `M3`）落防腐烂与退役时：实体表只存治理内容、绝不修改 `computeMemoryEntryContentHash`、绝不把快照塞进 `evidence_anchors_json`；审批时锚点摘要、人工复核（`memory.reviewed`）与退役原因（`memory.retired` + `state='archived'`）全部走 append-only `audit_events` payload（严禁对历史条目用今日内容回填伪快照，并补齐 `quarantine` 对 `archived`/`superseded` 的终态拦截）；
  - **Schema v9 触发门槛**：仅当 ① >500 活跃规则单实体复核读取实测 p95 > 100–500ms 且无法仅靠索引解决；② 出现第二个不同语义的 `archived` 写入者或非终态复活需求；③ 必须由 DB 强制跨写者强约束时，才允许立项 v9。
- **分歧 2（首写前 L2 交付闭环）→ 锁定底座全票 + 默认 `2A′`（2:1 多数），`2B` 仅作评测对照臂，`2C` 延后 `v1.6`**：
  - **精确选择次序**：`硬项（静态前缀 + 信任边界 + 不可裁诊断）→ active_handoff → in_progress + 显式焦点任务（handoff.taskId 或只读 --task <id>）→ 已匹配 L4 scoped_l2（≤600 tokens 子预算）→ 剩余 ready（无显式焦点时为 Top-1 Ready 保底，避免 Ready 区被清空）→ suspended`；
  - **补全可见性**：剪枝通告暴露被裁 L2 / Ready 状态与 ID；新增只读单目标规则补全页（`ac prime --path <file> --rules-page <n>`，MCP 同步等价参数，绑定当前 scope/排序/命中摘要，变化即拒续页），绝不把部分交付伪装成完整；同步扩展 `delta-reminder` 指纹；
  - **首写发现提示（`2A′`）**：仅在项目存在 active scoped L2 且未传显式目标路径时，在动态区输出 1 行诚实存在性提示（无 L2 则 0 字节，`staticPrefixSha256` 100% 逐字节不变）；暂不默认输出截断目录（`2B`），但将其作为评测对照臂在自然发现场景分测“已列/未列/根通配”三组；
  - **`2C`（Claude Code opt-in `PreToolUse(Edit|Write|MultiEdit)` 提醒 Hook）**：延后至 `v1.6`，仅当自然发现评测证实 `2A′` 漏查率高且 `2C` 净收益显著时，按只读、fail-open、永不 `Bash`、仅交付不拦截边界立项。
- **分歧 3（`v1.5` 范围与排期）→ 锁定纯净 `M1 + M2`（2:1 多数，不夹带第三块）**：
  - **`v1.5` 唯一主线**：**`M1`（反事实评测基线与四格表零退化门禁）+ `M2`（首写前 L2 交付闭环）**；
  - 不在 `v1.5` 夹带 `M3`、`M4` 或 `ac events --jsonl` 新 CLI 面，避免膨胀测试与文档维护面（`DOGFOOD-14D` 期间沿用已有 `ac stats --json` 与只读查询）。

#### 2. `v1.5` 4 周单人可止损排期
| 周期 | 核心工作 | 不可违背约束 | 止损检查点 |
| :--- | :--- | :--- | :--- |
| **Week 1**（`DOGFOOD-14D` D1–D5 纯基线期） | 独立分支交付 `M1`：锁 `V0/V0` 对照与人为退化哨兵、四格表门禁、`S12–S15` 最小夹具（干净树自然首写 L2、预算挤压/点名 Ready、过期 L1/死锚点、未绑定 worktree），跑出 `v1.4.1` 基线矩阵 | 冻结日常 `ac@1.4.1` 二进制与 `ac prime` 默认输出；不污染 `DOGFOOD-14D` 分母 | **C0**：基线可稳定复现 L2 盲区/挤占才进 Week 2；否则止损只留评测资产 |
| **Week 2**（基线窗口后） | 实现 `M2` 核心纯函数：精确预算重排 + 显式焦点保护、单目标规则补全页（`--rules-page`）、`2A′` 有条件单行提示、`delta-reminder` 指纹扩展、全边界确定性单测 | 静态前缀逐字节不变；旧库 v4–v8 只读零迁移；零新增 `project.toml` 键 | **C1**：`V0 vs V1（仅重排+补全）vs 2A′` 对照；任一“旧过新不过”即阻断 |
| **Week 3** | CLI/MCP/`SessionStart` 跨入口回归 + 自然发现多模型配对试跑（含 `2B` 评测对照臂核验未列目录误导风险） | 小样本无显著正收益则不默认启用 `2A′` 提示，仅发独立验证通过的 `V1` | **C2**：门禁全绿方可打 RC；未通过退回仅发布 `M1` |
| **Week 4** | 文档同步、`npm run prepublishOnly` + 3-OS CI 全绿、回退演练、发布 `v1.5.0` | 禁止临时加塞 `M3`/`M4` 或放宽断言 | **C3**：有 P0 回归则保持 `v1.4.1`，不带病发布 |

#### 3. 正式增补的不做清单（同步 `PROJECT_SUMMARY.md`）与 `v1.6` 顺延队列
- **新增禁区**：`NO-04`（禁内置后台 LLM Observer / Sleep-time Agent / API Key）、`NO-05`（禁时间衰减自动遗忘 / 自动 demote / 通过率自动淘汰 / 模糊语义自动判冲突）、`NO-06`（禁导出物反向入 `ac import`、禁入静态前缀、无实证不建多页 Wiki 或默认持久目录投影）。
- **`v1.6` 顺延队列（同步 `TASKS.md`）**：
  - `M3`（`1A′` 事件型防腐烂与高频捕获）：修 `distill-import.ts:508` 空心锚点、只读 `ac memory lint`（事件快照 + 可选符号锚点）、`ac memory revise / confirm / retire`（封死 `archived → quarantine` 复活路径）、`ac handoff save --lesson`；
  - `M4`（只读历史 CLI 与多 Worktree 止血）：`ac handoff list --all` / `ac task log` / `ac memory history` / `ac events --jsonl`、MCP `carry_memory_search`、`ac scope list` 与未绑定 worktree 单行可见提示（修 `claude-code.ts:106-115` 静默 fail-open）。

