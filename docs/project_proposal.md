# AgentCarry（智续）项目策划书
## 跨工具、防漂移、安全可控的 AI Agent 项目接续与治理引擎（个人项目立项版）

> **文档版本**：v1.2（Pre-Phase 0 双盲评审修订版）  
> **正式命名**：**AgentCarry（智续）** · CLI：`agentcarry` / `ac`  
> **定位**：独立开发者个人项目（Open-Core 商业化演进路线）  
> **前置依据**：[research_report.md](./research_report.md) · [2026-12-08 Pre-Phase 0 双盲评审归档](./reviews/2026-12-08-codex-pre-phase0-review.md)
>
> > [!IMPORTANT]
> > **v1.2 核心修订摘要（Phase 0 启动基线）**：依据 Codex + GLM 双盲评审结论，本版锁定：① 废除 Markdown 哈希变化自动写回 SQLite，确立单向事实源并将 DB 迁至 `~/.agentcarry/projects/<project_id>/state.db`（按 `worktree/branch` 隔离现场）；② 采用 State-First + 同事务事件日志，Phase 0/1 延后 `hlc_ts`、`capsules`、`task_deps` 独立表与本地哈希链硬门槛；③ 确立 Prompt Cache 友好分层（固定前缀 + 状态变更尾部增量）与 L1 证据锚点/零和置换；④ 明确安全边界声明（治理护栏 ≠ OS 沙箱）与 `ac verify` 内容版本化证据；⑤ `AC-001` 锁定 `TypeScript + Node 24 LTS + 单包模块化 + 薄 DbAdapter(node:sqlite)`，按 v0.1a/v0.1b 两段式推进。

---

## 一、执行摘要与品牌命名方案

### 1.1 一句话项目定义
**AgentCarry（智续）** 是一个**本地优先（Local-First）、跨厂商中立、安全优先**的 AI Agent 项目连续性与治理引擎（CLI + MCP + Hooks + 轻量本地 Web/TUI 面板）。它让 Claude Code、Codex、Cursor、Antigravity、Gemini CLI 等任意 AI Coding Agent 在**长会话、跨会话、长项目与多项目并行**场景下，做到**永不失忆、摘要永不膨胀、切换绝不串味、执行绝不越权**。

### 1.2 全网查重与最终定名结论

针对 2026 年极度拥挤的 AI Agent / MCP 开源生态，我们对候选名进行了多轮 GitHub、PyPI、npm 及全网产品查重，**主动避开了以下已存在重名项目的名称**：
- ❌ 已排除重名：`AgentContextGuard` / `ContextGuard`（已有至少 5 个同赛道活跃项目）、`AgentRelay`、`AgentHandoff`、`AgentBaton`、`AgentHandover`、`AgentShift`、`AgentKeep`、`AgentSpine`、`AgentRail`、`AgentSpan`、`AgentLedger`、`AgentGuard`、`CtxGuard`、`DriftGuard`、`MemRelay`、`Cairn`、`Waymark`、`Binnacle`、`Keelgate`、`DriftLock`，以及中文名 `续境`（已有开源工具 `Senrelay·续境`）。

综合**“偏向 AI Agents、3 秒一眼看懂、无缩写零口播损耗、全网实测零同类撞名”**四项标准，最终拍板定名为 **`AgentCarry`（智续）**：

| 状态 | 英文名 | 中文名 | CLI 命令 / 短别名 | 核心优势 |
| :--- | :--- | :--- | :--- | :--- |
| **✅ 最终定名** | **AgentCarry** | **智续** | `agentcarry` / `ac` | 仅 10 字母、全正常单词无缩写，听一遍即可拼出搜索；一眼懂“让 Agent 带着摘要、决策、待办与安全约束跨会话/跨项目接续”，并自带“Carry 住长项目不翻车”的传播梗。 |
| 保留备选 | `AgentCtxLock` | 智体境锁 | `ctxlock` | 零同类撞名，偏强安全锁心智（可保留作子模块或安全插件代号）。 |

---

## 二、核心痛点、市场定位与不可替代的护城河

### 2.1 我们到底解决哪 4 个“每天都在骂”的真痛点？
1. **长会话与跨会话漂移（Drift & Amnesia）**：模型无状态 + 注意力衰减（Chroma 2025 实证：18 个前沿模型随上下文增长准确率可从 95% 跌至 60%），Agent 忘了上周的架构决策、忘了“为什么否决 B 方案”，反复踩同一个坑。
2. **项目摘要必膨胀陷阱（Context Bloat & Rot）**：传统 `CLAUDE.md` / `AGENTS.md` / `MEMORY.md` 只增不删（Chakrabarti 对 1,867 个 GitHub 仓库的实证：旧规则因无人记得来源而不敢删；推倒重写后 10 个 commit 内反弹回 90% 以上），最终变成几百行垃圾拖垮注意力。
3. **多项目并行串味与挂起失焦（Context Bleed & Suspend Gap）**：重度用户同时推进 3–10 个项目或频繁插队修 Bug，缺乏一等公民级“挂起/休眠/恢复”机制，A 项目习惯串进 B 项目，暂停两周的项目冷启动要重烧半小时 Token。
4. **记忆安全与假完成失控（MemoryTrap & Reward Hacking）**：2026 年 Cisco MemoryTrap 漏洞与 OWASP ASI06 证实，无隔离无安检的持久记忆会把一次仓库克隆变成跨会话/跨项目的持久化后门；同时 Agent 存在删改测试、虚报完成、绕过规则的倾向。

### 2.2 与主流竞品的精准差异化定位

| 维度 | 大厂原生记忆<br>(Claude/Codex/Copilot) | 纯记忆中间件<br>(Mem0/Zep/ai-memory) | 纯任务图工具<br>(Beads/Taskmaster) | **AgentCarry（智续）** |
| :--- | :---: | :---: | :---: | :---: |
| **跨厂商/跨工具中立接续** | ❌ 围墙花园锁定 | ◐ 仅同步碎片事实 | ◐ 仅同步任务表 | **✅ 摘要 + ADR + 待办 + 交接全栈跨工具接班** |
| **防膨胀硬预算动态编译** | ❌ 黑盒/易臃肿 | ❌ 易成数据沼泽 | ❌ 无摘要治理 | **✅ 四层冷热 + 硬 Token 预算 + 命中率剪枝** |
| **多项目挂起/休眠/恢复** | ❌ 无 | ❌ 无 | ❌ 无 | **✅ 任务级 Suspend + 项目级 Hibernate 胶囊** |
| **主动注入（不靠模型自觉）** | ✅ 原生 | ❌ 纯 MCP 常被无视 | ❌ 需人类手动催 | **✅ Hooks 主动推送 + MCP 按需查 + 末尾锚定** |
| **4 重确定性安全护栏** | ◐ 单家基础权限 | ❌ 普遍薄弱 | ❌ 无 | **✅ 硬隔离 + 防投毒安检 + 验收门禁 + 权限解耦** |

### 2.3 个人项目如何避免被大厂“一个更新团灭”？
- **护城河 1：厂商中立（Vendor-Neutral）**。Anthropic 永远不会帮你把 Claude Code 做一半的现场无缝交接给 OpenAI Codex 或 Cursor；但重度开发者与企业团队天然是多模型、多客户端混用。
- **护城河 2：状态 × 摘要 × 安全三位一体**。单做记忆是容易被替代的中间件，但把**项目摘要生命周期 + 结构化待办验收状态机 + 跨项目安全治理控制面**融在同一个本地事件账本里，迁移成本极高、留存极强。
- **商业打法**：**个人开源免费版负责铺量建标准（冲 10 万+ 开发者），Pro 同步 + Team 共享大脑 + Enterprise 安全控制面负责收高毛利大钱**。

---

## 三、总体产品架构（方案 C：无感内核 + 轻量控制台）

> [!IMPORTANT]
> **核心架构原则**：行业实证表明，**纯 MCP 工具最大的问题是“被动等待模型调用”，模型上下文一长就忘了调**（如 `agent-waymark` 与 `Beads` 的实战教训）。因此 AgentCarry 采用 **“Hooks 主动推送 + MCP 按需查询/写入 + CLI 强治理 + 轻量本地 Web 控制台”** 四位一体架构。

```mermaid
flowchart TD
    subgraph Hosts["宿主 AI Agent 客户端层 (跨工具中立)"]
        H1["Claude Code"]
        H2["Codex CLI"]
        H3["Cursor / Windsurf"]
        H4["Antigravity / Gemini CLI"]
    end

    subgraph Adapters["统一接入与拦截层 (方案 C 内核入口)"]
        HK["Lifecycle Hooks (SessionStart / PreToolUse / PostToolUse / PreCompact / Stop)"]
        MCP["AgentCarry MCP Server (stdio / local HTTP)"]
        CLI["AgentCarry CLI (ac)"]
    end

    subgraph Core["AgentCarry 核心引擎 (本地单机优先 Local-First)"]
        CC["摘要动态编译器 (L0-L3 冷热分层 + Token 硬预算)"]
        TSM["待办与 ADR 状态机 (依赖图 + 枝节分流 + 结案沉淀)"]
        LC["生命周期控制器 (Suspend / Hibernate / Resume / Archive / GC)"]
        SG["4 重确定性安全护栏 (硬隔离 / 写前安检 / 防篡改门禁 / 能力令牌)"]
    end

    subgraph Storage["混合双态存储层 (Day 1 预留多租户/同步)"]
        DB["SQLite WAL + Append-Only Event Log (单一事实源)"]
        MD["Git 友好 Markdown 投影 (.agentcarry/index.md, adr/, tasks/)"]
    end

    subgraph UI["人类掌控层 (轻量控制台, 非重型表单)"]
        WEB["本地 Web / TUI 控制台 (健康度 / 挂起墙 / Proposal 一键审批 / 审计回滚)"]
        SYNC["可选演进: Pro E2EE 同步 / Team 共享大脑 / Enterprise 策略网关"]
    end

    Hosts <--> Adapters
    HK --> SG
    MCP --> SG
    CLI --> SG
    SG --> CC
    SG --> TSM
    SG --> LC
    CC & TSM & LC <--> DB
    DB -->|"确定性渲染投影"| MD
    DB <--> WEB
    DB -.->|"Event Log 增量同步"| SYNC
```

### 轻量本地 Web/TUI 控制台的“克制边界”
为了防止个人开发者掉进重型前端泥潭，控制台只聚焦 **4 个高价值高频视图**：
1. **多项目总控台（Portfolio Board）**：一眼看到哪些项目 `ACTIVE`、哪些 `HIBERNATED`、每个项目的摘要 Token 健康度（绿/黄/红），支持一键 `Hibernate / Resume`。
2. **高风险审批队列（Proposal Inbox）**：集中展示 Agent 提交的 ADR 决策变更、红线规则修改、跨项目知识晋升请求，像 Git PR 一样展示 Diff + `why` 原因，人类一键 `Approve / Reject`。
3. **待办图与挂起墙（Task Graph & Parked）**：可视化查看活跃任务、阻塞依赖、挂起原因与唤醒条件，查看验证门禁证据。
4. **安全审计与时光机（Security Audit & Rollback）**：按血缘图谱查看所有记忆写入来源、被拦截的疑似投毒/越权事件，支持一键隔离（Quarantine）与按事件点回滚（Rollback）。

---

## 四、混合双态数据模型（Day 1 预留多租户与同步）

### 4.1 单向事实源与混合双态原则（v1.2 修订）
- **动态状态单一事实源（Source of Truth）**：本地 SQLite（WAL 模式，短事务、有限忙等待，统一存放于 `~/.agentcarry/projects/<project_id>/state.db`）+ **同事务操作事件日志**（State-First）。项目身份（`project_id`）与工作现场（`scope_id`：`clone + worktree + branch`）分层，确保多 worktree 共享已审核项目资料而任务现场与 Handoff 互不串味。
- **Git 可审阅与声明视图**：仓库 `.agentcarry/` 内仅存放进 Git 的 `project.toml`、既有 ADR 文档与引擎**单向只读导出**的 `PROJECT_INDEX.md`（带源修订与内容摘要）。**彻底禁止根据 Markdown 哈希变化自动反向写回 SQLite 或自动授予人类信任**；目标被手改时导出仅报错提示差异，显式导入（`import`）仅生成待审候选，绝不静默覆盖。

### 4.2 核心表结构与渐进演进字段（v1.2 修订）

Phase 0/1 采用 **State-First 最小演进字段**（避免过早承诺分布式时钟与多套生命周期）：每张核心实体保留稳定 ID、作用域（`workspace_id`, `project_id`, `scope_id`）、实体修订号 `revision`、事件格式版本 `schema_version` 与 `content_hash`；操作者、来源与验收证据附着在变更事件上，写入来源与信任判定解耦。`hlc_ts`、`capsules`、`task_deps` 完整 DAG 与外部审计哈希锚点统一延后至 Phase 2/3 按真实同步与合规需求立项。

- **v0.1a（第 1–2 周首发 4 张核心表）**：`projects`（含 `scopes` 映射）、`tasks`（含受信验收命令与版本化证据）、`handoffs`（按 `scope_id` 隔离，≤500 tokens）、`audit_events`（同事务操作与审计快照）。
- **v0.1b（第 3–4 周增量表）**：`memory_entries`（L1 零和槽位 + 结构化证据锚点 `origin_why`），ADR 首版直接引用 Git 既有文档路径与修订指针。
- **Phase 2+ 扩展表**（下表保留完整远期规划作参考）：`decisions_adr`、`task_deps`、`proposals`、`capsules`。

| 核心表名 | 核心职责 | 关键业务字段 |
| :--- | :--- | :--- |
| `projects` | 多项目注册与生命周期 | `project_id`, `slug`, `root_paths_json` (支持多 worktree 共享同一身份), `state` (`ACTIVE`/`HIBERNATED`/`ARCHIVED`), `token_budget` (默认 2400), `policy_profile` |
| `memory_entries` | L1/L2/L3 分层摘要条目 | `entry_id`, `tier` (`L1_HOT`/`L2_WARM`/`L3_COLD`), `category` (`overview`/`convention`/`friction`/`module_map`), `title`, `body`, `origin_why` (**必填来源/失败原因**), `trigger_cond` (**触发条件**), `hit_count`, `last_hit_at`, `ttl_days`, `status` (`active`/`superseded`/`archived`/`quarantined`) |
| `decisions_adr` | 不可变架构/技术决策账本 | `adr_num` (0001 递增永不复用), `title`, `decision`, `rationale`, `rejected_alternatives` (**必填：被否决方案及原因**), `status` (`proposed`/`accepted`/`superseded`), `superseded_by_id`, `linked_files_json` |
| `tasks` | 结构化待办状态机 | `task_id`, `parent_id`, `title`, `status` (`ready`/`in_progress`/`suspended`/`in_review`/`done`/`archived`), `priority`, `acceptance_criteria_json` (含确定性验证命令), `resume_trigger` (挂起唤醒条件), `discovered_from_task_id`, `verification_evidence_json` |
| `task_deps` | 任务有向无环依赖图 | `task_id`, `depends_on_task_id`, `dep_type` (`blocks`/`related`/`discovered_from`) |
| `handoffs` | 跨会话/跨工具瞬时交接 | `handoff_id`, `task_id`, `from_agent`, `done_summary`, `next_first_action`, `open_questions`, `blockers`, `token_count` (**硬上限 ≤500**), `state` (`active`/`consumed`/`archived`) |
| `proposals` | 高风险变更审批队列 | `proposal_id`, `target_table`, `target_id`, `diff_payload`, `reason`, `risk_level`, `status` (`pending`/`approved`/`rejected`), `reviewed_by` |
| `capsules` | 项目休眠/任务挂起冷冻包 | `capsule_id`, `scope` (`project`/`task`), `snapshot_payload` (含 Top 5 待办、核心 ADR、分支/环境启动命令), `created_at`, `restored_at` |
| `audit_events` | Append-Only 不可篡改审计与同步流 | `event_id`, `prev_hash` (**哈希链防篡改**), `event_type`, `payload_json`, `policy_verdict` (`allow`/`deny`/`quarantine`), `hlc_ts` |

### 4.3 仓库内与本机目录布局（防 Git 冲突 & 原生支持多 Worktree，v1.2 修订）
```text
your-repo/
├── .agentcarry/
│   ├── project.toml          # 进 Git：项目稳定 UUID、token 预算、受信验证命令、受保护路径声明
│   ├── PROJECT_INDEX.md      # 进 Git：单向只读导出的 L1 摘要快照（AUTO-GENERATED，不反向写回）
│   ├── adr/                  # 进 Git：0001-xxx.md 编号决策记录 + README.md 索引
│   └── docs/                 # 进 Git：L2 温区专题卡（模块结构、深坑 Frictions）
└── ~/.agentcarry/              # 全局用户本机目录（DB 移出仓库，彻底避免误提交与多 worktree 分裂）
    ├── projects/
    │   └── <project_id>/
    │       └── state.db      # SQLite WAL 动态状态与同事务审计日志（内按 scope_id 隔离 worktree/branch）
    ├── user_profile.db       # 仅存跨项目通用个人偏好，严禁混入项目数据
    ├── global_registry.db    # 多项目总控台索引、全局安全策略模板
    └── quarantine/           # 被拦截隔离的可疑记忆条目
```

---

## 五、核心引擎深度设计

### 5.1 项目摘要防膨胀治理引擎

为了彻底打破“写越多越笨”的魔咒，引擎实行 **4 重硬机制**：

1. **四层冷热严格分流**：
   - **L0（会话工作态）**：当前任务 + 活跃 Handoff（≤500 tokens），任务结束即清理。
   - **L1（热区总地图）**：每次新会话必注入，**硬上限 ≤2,400 tokens（约 150 行）**。只存“一句话定位、构建验证命令、活跃焦点指针、红线约束、L2 路由索引表（Map, not Territory）”。
   - **L2（温区专题卡）**：ADR、深坑记录（Frictions）、模块架构。采用**渐进披露（Progressive Disclosure）**，仅当任务涉及对应目录/文件 glob 或标签时按需加载。
   - **L3（冷区归档库）**：历史已完成任务详情、旧 Handoff、被 `superseded` 的旧 ADR、原始日志。**默认从注入路径物理屏蔽**，仅支持显式 `recall_archive(query)` 查档。
2. **Prompt Cache 友好编译与 Token 硬预算（v1.2 修订）**：
   - 每次会话启动调用 `ac prime` 时，输出严格区分为**静态稳定前缀**（项目定位、命令、红线约束、ADR 标题索引，按确定性 ID 顺序固定，会话期间绝不塞入时间戳或计数以防击穿 Anthropic/OpenAI/GLM/DeepSeek Prefix Cache）与**动态工作尾缀**（当前 `scope_id` 活跃任务与最新 Handoff）。
   - Token 预算默认采用零依赖**中英文保守权重估算器**（ASCII `0.25 tok/char` + 非 ASCII `1.8 tok/char`）并显式标注口径；超出预算时按固定权威优先级确定性裁剪，若必显红线超预算则显式失败而非静默截断。
3. **证据锚点门禁与 L1 零和置换（防填表敷衍，v1.2 修订）**：
   - 为防 Agent 用形式化套话（rubber-stamping）糊弄自由文本，持久规则写入 L1 必须提供 `origin_why`（**短理由 + 可解析结构化证据锚点**：`task_id` / `adr_num` / `commit_sha` / `file:line`）与明确 `trigger_cond`（目录/任务类型/场景）；缺证据仅可写入临时 Handoff 或 L2。
   - **L1 零和置换（One-In-One-Out）**：L1 达到槽位/预算上限后，写入新条目必须显式指定降级至 L2 或 `supersede` 的旧条目，根治只增不删。
4. **失效引用体检 + 周期性蒸馏（Phase 2 展开）**：
   - 首版放弃容易产生马太效应的 `hit_count` 排序；在 Phase 2 通过 `ac doctor` 检测**失效文件引用（Stale File Refs）**与 `ac distill` 辅助整理冷热条目。

### 5.2 摘要 × ADR × 待办状态机协同闭环

四类资产职责绝不混写，通过 **3 条确定性事件联动**：

1. **探索分流（Tangent Deflection）**：Agent 在执行 `TASK-10` 时发现无关 Bug 或优化点，调用 `ac task add --discovered-from TASK-10`，系统将其录入待办图而不写入当前摘要，保持主会话极度专注。
2. **结案沉淀（Close-to-Promote）**：当任务通过确定性验证门禁从 `in_progress` 进入 `done` 时，自动触发结案向导/Hook：
   - ① 将本次任务关联的临时 `handoff` 标记为 `archived` 并移出热区；
   - ② 检查本次会话是否记录了新选型或踩坑禁区 → 自动打包为 `ADR Proposal`；
   - ③ 检查是否触达里程碑 → 自动更新 L1 摘要的 `Active Focus` 指针。
3. **状态变化驱动的尾部增量锚定（v1.2 修订）**：
   - 取消固定“每 6 轮无脑注入”（避免工具密集调用导致噪声与缓存读写开销膨胀），改为**仅在任务切换、作用域变更、验收状态改变或上下文压缩后**，按会话和修订号去重在尾部补充 ≤150 tokens 最小增量锚块，保持对话前缀稳定。

### 5.3 一等公民级“分配 / 挂起 / 休眠 / 恢复 / 归档”状态机

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: ac init / 新建项目或任务
    ACTIVE --> SUSPENDED: ac suspend (临时插队/等待外部依赖)
    SUSPENDED --> ACTIVE: ac resume (满足唤醒条件, 恢复 Frozen Handoff)
    ACTIVE --> HIBERNATED: ac hibernate (项目暂停数周, 生成 Resume Capsule)
    HIBERNATED --> ACTIVE: ac resume (30秒重水合 L1 + Top5待办 + 启动命令)
    ACTIVE --> DONE: 通过确定性验证门禁 (Close-to-Promote)
    DONE --> ARCHIVED: 超过保留期 / ac archive (物理移出默认检索)
    SUSPENDED --> ARCHIVED: 长期放弃 / 取消
```

- **任务挂起（`ac task suspend TASK-12 --wait-for "等待支付沙箱密钥"`）**：
  - 自动采集当前 Git 分支、未提交文件清单、停顿位置与阻塞点生成 `Frozen Handoff`；
  - 将任务移出 `ready` 队列，L1 摘要仅保留单行挂起指针，释放活跃注意力。
- **项目休眠（`ac hibernate`）**：
  - 执行“收尾封存协议（Land the Plane）”：检查脏工作区 → 跑基线冒烟测试 → 生成自包含的 **Project Resume Capsule**（含当前里程碑、未闭环 Top 5 待办、最近 3 条 ADR、环境启动命令）；
  - 项目标记为 `HIBERNATED`，全局路由彻底屏蔽其上下文，确保切换到其他项目时 **0 干扰、0 串味**；
  - 两周后输入 `ac resume <project>`，自动校验分支状态、播报上次停顿现场并重水合 L1 摘要。

### 5.4 跨工具无缝接续与核心 CLI/MCP 契约

- **按“宿主 × 版本 × 能力矩阵”适配（v1.2 修订，废弃笼统 Tier 1/2 假设）**：
  - 针对每个宿主的真实能力（启动注入 / 前置阻断 / 后置补充 / 压缩恢复）显式声明与按版本验收：Claude Code 优先接 `SessionStart` 自动注入；Codex CLI（虽已有启动/前后置/压缩 Hooks，但托管工具与 `write_stdin` 覆盖及信任边界不同）先以显式 CLI 封装入口确保 100% 稳定接班，再独立验收原生 Hook；Cursor / Gemini CLI / Antigravity / 国产工具（Trae/Cline/ZCode 等）统一以 **CLI + stdio MCP + `AGENTS.md` 规则桥接** 为一等可用路径，强调**跨模型接续（Model-Agnostic Handoff）**。
- **极简核心 CLI（`ac`）**：
  - `ac init`：初始化 `.agentcarry/` 并自动检测本机已安装 Agent，安全备份并一键注入 MCP & Hooks 配置。
  - `ac prime [--budget 2400]`：按硬预算动态编译输出当前会话 L1 上下文（供 SessionStart Hook 自动调用）。
  - `ac task ready / claim / add / suspend / resume / verify / done`：结构化任务图与验证门禁闭环。
  - `ac adr propose / list / supersede`：管理含“被否决方案”的不可变决策账本。
  - `ac handoff save / show`：生成/读取 ≤500 tokens 的跨会话/跨工具交接棒。
  - `ac hibernate / wake`：项目级休眠封存与 30 秒冷启动恢复。
  - `ac approve` / `ac ui`：终端或浏览器一键审批高风险 Proposal、查看健康度与安全回滚。
  - `ac doctor` / `ac distill`：体检摘要膨胀率、检测死链引用、执行冷热降级与归档。

---

## 六、纵深安全与确定性约束体系（4 大边界 + 3 级分层干预）

> **核心信条与诚实边界（v1.2 修订）**：**模型本身不是安全边界（The model is not the enforcement mechanism）**，但同样必须诚实界定：**AgentCarry 是受控入口的治理与防呆护栏，不是 OS 级沙箱**。Hook/MCP 负责受控调用的作用域硬隔离、低信任禁晋升、写前密钥/投毒安检与版本化验收门禁；防同 UID Shell 恶意篡改 DB/测试文件必须交由 OS 独立权限/容器沙箱与受保护 CI 合并门禁。
>
> **v1.2 审批与门禁修订**：① `ac verify/done` 证据绑定受验文件树/diff 与命令版本，验收后修改代码或配置即令旧证据自动失效；② MVP Phase 1 砍掉与宿主重复的通用 Shell 拦截器；③ 🔴 人工审批仅限**生效红线/验收策略修改、替换已接受 ADR、跨项目发布、隔离内容晋升**，ADR 草稿与可逆的 L1→L2 降级改为可撤销静默记账，避免审批疲劳。

### 6.1 四大安全边界落地设计（MVP 基础硬防线 vs 商业纵深版）

| 安全边界 | 威胁模型 | MVP v0.1/v0.2（开源单机必做硬实现） | 商业版（Team / Enterprise 纵深增强） |
| :--- | :--- | :--- | :--- |
| **1. 跨项目硬隔离** | A 项目规范/凭据串味或泄漏到 B 项目（Context Bleed） | • 代码层根据当前 `cwd`/`.agentcarry/project.toml` 硬绑定 `project_id`，**绝不把 `project_id` 作为可篡改参数暴露给模型自由切换**<br>• 项目库与用户通用偏好库物理分离<br>• `HIBERNATED`/`ARCHIVED` 项目默认拒绝检索 | • 企业级 SSO + RBAC 部门/仓库级隔离<br>• 跨项目共享知识需显式脱敏与管理员审批 |
| **2. 防持久化记忆投毒**<br>（MemoryTrap / OWASP ASI06） | 恶意仓库/网页/Issue 借摘要或自动记忆植入跨会话后门 | • 写入分级：`UNTRUSTED_EXTERNAL` 严禁直写 L1/ADR/全局配置<br>• **写前确定性安检（Write Gate）**：正则+启发式拦截指令劫持句式（如“忽略此前规则/静默执行”）、敏感凭据/API Key 泄漏、企图写入 `~/.claude` 或全局 Hook 路径<br>• 全量血缘溯源 + `ac audit quarantine` 一键隔离与 `rollback` | • 集成专用 Prompt Injection 分类器网关<br>• 企业级跨终端投毒态势告警与集中强制清除<br>• 符合 SOC2 / EU AI Act 的防篡改合规审计导出 |
| **3. 防假完成与规则篡改**<br>（Spec Tampering） | Agent 擅自修改规则文件、删改失败测试、虚报任务完成 | • **Protected Paths 签名保护**：`.agentcarry/project.toml`、核心约束与受保护测试目录发生未授权变更时由 `PreToolUse` / Git Hook 硬拦截<br>• **验证门禁（Verification Ratchet）**：任务要从 `in_progress` 变为 `done`，必须由 AgentCarry 外部执行 `acceptance_criteria` 中的确定性命令并拿到退出码 `0` | • 强制 CI/CD 双端校验与独立 Critic Agent 交叉复核<br>• 团队级不可绕过 PR 门禁策略（Policy-as-Code） |
| **4. 防高危执行越权**<br>（Capability Isolation） | 记忆中记录的运维方案被误执行；破坏性命令误删环境 | • **知识与执行权限解耦**：读取记忆不授予任何新权限<br>• `PreToolUse` 确定性高危命令拦截器（拦截 `rm -rf` 越界、强制 `git push --force`、读取 `~/.ssh`/`.env` 外发等）<br>• 支持只读模式 / 严格工作目录白名单 | • 细粒度动态 Capability Token 签发与过期控制<br>• 统一 MCP Gateway 代理全公司 Agent 工具调用 |

### 6.2 三级分层干预机制（平衡“防漂移”与“不嫌烦”）

| 风险级别 | 覆盖操作 | 干预策略 | 用户体验 |
| :--- | :--- | :--- | :--- |
| **🟢 低风险（静默自动）** | 记录探索发现的新待办（Tangent）、保存/刷新会话 Handoff、写入 L2 临时笔记、归档已过期热态、记录命中统计 | **Hooks / MCP 自动执行**，仅写审计日志 | 零打扰，完全无感 |
| **🟡 中风险（确定性门禁）** | 更新 L1 摘要区块、关闭任务（`in_progress → done`）、触发项目休眠封存 | **代码级硬校验**：必须满足 Token 预算 + 必填 `origin_why` + 外部验证脚本退出码为 0，否则直接拒绝并把失败原因打回给 Agent 自修 | 无需人类盯盘，程序自动把关 |
| **🔴 高风险（人类一键审批）** | 新增或 `supersede` 架构 ADR、修改红线约束规则、将项目经验晋升为跨项目全局偏好、清理 L1 长期未命中条目、放行被安检拦截的可疑写入 | **强制进入 `proposals` 队列**，不生效直至人类在 CLI (`ac approve`) 或本地 Web 面板点击 Approve | 掌控绝对方向盘，杜绝静默漂移与投毒 |

---

## 七、独立开发者最优技术栈选型与项目骨架

作为**1 人全栈个人项目**，技术栈选型的第一优先级不是“炫技”，而是：**单人开发极速迭代 + 零外部依赖安装体验 + MCP 官方生态一等公民 + 未来 SaaS 无缝复用代码**。

### 7.1 三套备选技术栈客观权衡

| 技术栈 | 核心优势 | 致命代价（对 1 人项目） | 结论 |
| :--- | :--- | :--- | :--- |
| **🏆 方案 1：TypeScript 全栈 Monorepo**<br>(Node 22+ / Bun + SQLite + 官方 `@modelcontextprotocol/sdk` + React/Tailwind 轻面板) | • 前后端 + CLI + MCP + 策略引擎**全用同一种语言（TS）**，Zod Schema 复用率 100%<br>• MCP 官方 SDK 最成熟、文档最多<br>• 开发者 `npm i -g agentcarry` 或 `npx agentcarry init` 10 秒装完（每个前端/全栈/AI 开发者机器都有 Node）<br>• 后续做 Pro/Team 云端 SaaS（Cloudflare Workers / Node）可直接复用核心编译器与校验引擎 | • 纯 Node 启动比 Go/Rust 略慢 ~100ms（对 Hook 场景可通过轻量本地 daemon 或 `bun` 打包单二进制彻底抹平） | **🏆 首推（单人最快出活、生态最顺、前后端零切换）** |
| **方案 2：Go 单二进制 + 嵌入前端** | • 零依赖单二进制分发极其优雅、Hook 启动 <15ms、并发稳健 | • 要同时维护 Go（后端/CLI）+ TS（Web UI）两套类型系统；MCP 生态略晚于 TS | 备选（如果你本身是资深 Go 开发者且极看重单二进制体积，可选此项） |
| **方案 3：Rust 单二进制 + 嵌入前端** | • 性能极致、内存安全 | • 个人开发前期原型迭代速度慢 2–3 倍，极易拖垮冷启动节奏 | ❌ 不推荐作为 1 人项目的 v0.1 技术栈 |

### 7.2 锁定技术栈与首版目录骨架（v1.2 已拍板 `DEC-05`）
- **已拍板技术栈**：`TypeScript` + `Node 24 LTS`（本机实测 `v24.23.0`，内置 SQLite `3.54.1`，冷启动 P95 `55.3ms`）+ **薄 `DbAdapter` 封装 `node:sqlite`**（禁用 `better-sqlite3`，避免原生 C++ 编译分发地狱，并保留未来无缝切换 `bun:sqlite` 的后路）+ 官方 `@modelcontextprotocol/sdk`（stdio）。仅在无运行时单文件分发成硬需求或实测高频 Hook 不达标时再评估 Go。
- **首版单包模块化骨架**（Phase 0 不建空的 `web-ui` / `evals` / 7 包 workspace，待 Phase 2 真有 UI 时再按需拆分）：
```text
agentcarry/
├── src/
│   ├── core/          # DbAdapter(node:sqlite)、v0.1a 极简状态表、作用域路由(realpath+worktree)、Prime 编译器
│   ├── security/      # 作用域不变量校验、版本化验收证据校验、写前密钥扫描与低信任禁晋升
│   ├── adapters/      # 按能力矩阵声明的宿主适配（Claude Code / Codex / 通用规则桥接）
│   ├── mcp/           # 标准化 stdio MCP Server（严禁暴露越权切项目参数）
│   └── cli/           # `agentcarry` / `ac` 命令行入口
├── test/              # 迁移幂等、并发认领、worktree 隔离、版本化验收失效、防投毒单测
└── docs/              # 策划书、调研报告、外部评审归档与协议规范
```

---

## 八、独立开发者 12 周实战路线图（含明确验收标准）

> [!TIP]
> **单人铁律：第 2 周起强制 Dogfooding（用 AgentCarry 来开发 AgentCarry 自己）**。你自己就是最挑剔的第一号用户——自己用着爽不爽、有没有卡手、Hook 慢不慢，第一时间就能发现并砍掉多余仪式感。

| 阶段 | 周期 | 核心交付目标 | 必须通过的硬验收标准（DoD） |
| :--- | :--- | :--- | :--- |
| **Phase 0**<br>骨架与底座 | 第 1 周 | TS 单包模块化骨架、薄 `DbAdapter(node:sqlite)`、v0.1a 极简表（`projects/scopes`, `tasks`, `handoffs`, `audit_events`）、`realpath` + Worktree 路由与 `ac init`。 | 迁移幂等、并发认领防重、旧 `revision` 拒绝、子目录/软链/双 worktree 隔离与新克隆初始化单测全绿。 |
| **Phase 1**<br>MVP v0.1（两段式自用闭环） | 第 2–4 周 | • **v0.1a（第 2 周）**：`ac prime`（静态前缀+动态尾缀+中英文保守权重）、单向只读导出、`ac handoff`、最小 `claim/verify/done`（内容版本化证据失效）+ Claude Code 自动启动注入 & Codex 显式入口<br>• **v0.1b（第 3–4 周）**：L1 `memory_entries`（结构化证据锚点+零和置换）、写前密钥扫描与低信任禁直写 L1、stdio MCP Server、跨宿主 5 任务接班验收 | 1. 第 2 周起每日自用接班；<br>2. 连续 5 个真实任务（Claude Code 与 Codex/第二宿主切换 ≥2 次），零手工复制上下文接续并记录纠错次数；<br>3. 验后改代码再调 `done` 与低信任写入 L1 均 100% 被确定性拒绝。 |
| **Phase 2**<br>Public Beta v0.2（公测打磨） | 第 5–8 周 | • 项目级 `hibernate / wake` 冷启动胶囊<br>• 轻量本地 Web 控制台（多项目总控、Proposal 审批、健康度、安全回滚）<br>• `ac doctor` 膨胀体检 + 死链检测 + `ac distill` 自动冷热降级<br>• 补齐 Cursor / Antigravity / Gemini CLI 适配<br>• 跑通公开防漂移与 Token 节省 Benchmark | 1. 同时管理 3 个真实项目来回切换挂起/恢复，验证 0 跨项目串味；<br>2. 开源前找 10–20 名种子重度开发者内测，安装到首用耗时 ≤3 分钟；<br>3. 实测相比纯 `MEMORY.md` 方案，长项目启动上下文稳定控制在预算内且 Token 节省 ≥60%。 |
| **Phase 3**<br>v1.0 发布 & Pro 变现首枪 | 第 9–12 周 | • 正式 MIT/Apache-2.0 开源发布（全平台宣发冲 Star）<br>• 上线 **AgentCarry Pro（E2EE 跨设备云同步 + 云端休眠胶囊）** 订阅付费闭环（Stripe / LemonSqueezy） | 1. GitHub 发布后 30 天内获取首批 ≥1,000 Stars 与活跃社区反馈；<br>2. 跑通完整支付与端到端加密同步，收获首批真实付费 Pro 订阅用户，验证付费意愿。 |

---

## 九、个人可执行的开源冷启动与 4 级 Open-Core 商业变现路径

### 9.1 零广告费开源冷启动策略（冲出重围的 4 把斧）
1. **视觉冲击极强的 60 秒 Demo 视频**：一镜到底演示——① 用 Claude Code 做到一半并记录一个“否决 Redis”的 ADR；② `ac hibernate` 休眠去修另一个项目的 Bug（展示零串味）；③ 切回后换 Codex CLI `ac wake`，30 秒内接班且自动避开 Redis 坑；④ 模拟恶意仓库注入被安全护栏瞬间拦下。
2. **亮出实测 Benchmark（降维打击）**：参考 `evals/`，公开对比“无记忆 vs 膨胀 Markdown vs AgentCarry 硬预算编译”在 20 轮跨会话项目中的**决策遵循率、Token 成本、假完成率**——程序员最买可复现数据的账。
3. **精准社区切入点**：首发锁定 Hacker News（Show HN）、Reddit（`r/ClaudeAI`, `r/codex`, `r/cursor`, `r/AI_Agents`）、X（Tag AI Engineering 意见领袖）、以及国内掘金/V2EX/即刻/小红书技术圈。标题直击痛点而非吹嘘概念。
4. **“1 命令零迁移痛苦”**：提供 `ac import` 工具，一键把用户现有的 `CLAUDE.md`、`AGENTS.md`、Cline Memory Bank 自动拆解体检并迁移进 AgentCarry 四层架构——直接收割现有重度用户的存量痛点！

### 9.2 4 级商业变现阶梯（保持单人 >85% 高毛利）

| 商业层级 | 目标客群 | 建议定价 | 核心付费价值（为什么愿意掏钱） | 基础设施成本 |
| :--- | :--- | :--- | :--- | :--- |
| **Community（开源免费）** | 个人开发者 / 极客 | **\$0（Apache-2.0 / MIT）** | 完整单机 Local-First 核心能力：四层防膨胀摘要、待办与 ADR 状态机、多项目挂起/休眠、跨 10+ Agent 接续、基础 4 重安全护栏与本地面板。**绝不阉割核心单机体验，赢得绝对信任。** | \$0 |
| **Pro（个人云同步版）** | 多设备重度 AI 开发者 / 自由职业者 | **\$12–19 / 月**（早鸟 \$9/月） | 对标 Obsidian Sync：Event Log **端到端加密（E2EE）多机实时漫游**（公司电脑 ↔ 家用机 ↔ 远程 VPS）、云端加密休眠项目胶囊、自动健康度周报与云端轻量蒸馏额度。 | 极低（Cloudflare Workers + R2/D1，千名付费用户月成本 <\$100） |
| **Team（团队共享大脑）** | 5–50 人 AI-First 研发团队 | **\$29–49 / 席 / 月** | 跨同事、跨工具的**团队共享项目大脑**（同事 A 的 Cursor 现场无缝交接给同事 B 的 Claude Code）、多 Agent 并行工作流锁、ADR/红线规则团队审批流、团队摘要防腐蚀治理看板。 | 低（增量同步 + 托管 Postgres） |
| **Enterprise（企业安全控制面）** | 中大型科技/金融/合规企业 | **\$2,000+ / 月 或 年框私有化** | 企业级 **Agent Governance Control Plane**：防 MemoryTrap 深度检测网关、集中式 Policy-as-Code 策略下发、MCP Gateway 统一权限代理、SSO/RBAC 跨部门硬隔离、不可篡改合规审计报告（对齐 SOC2 / EU AI Act）。 | 按单交付/高毛利 |

> **里程碑变现测算（个人盈利可行性）**：
> - 仅做到 **500 名 Pro 个人付费用户**（\$15/月）= **\$7,500/月（约 5.4 万 RMB/月）**，即可支撑个人全职投入并持续演进；
> - 拓展至 **20 个 10 人研发团队**（\$35/席/月）= 额外 **\$7,000/月**；
> - 拿下 **2–3 家 Enterprise 私有化年度客户**即可实现年营收跨越百万级人民币，且完全保留独立扩张或融资的主动权。

---

## 十、核心风险矩阵与个人生存法则

| 风险项 | 发生概率 | 致命程度 | 确定性应对预案 |
| :--- | :---: | :---: | :--- |
| **1. 个人项目功能蔓延导致 MVP 难产** | 极高 | 致命 | **严守 4 周出 v0.1 铁律**：Phase 1 坚决不做 Web UI、不做云同步、不接向量数据库（先用 SQLite FTS5 全文检索 + 确定性路由，实测对代码项目精度反而高于盲目向量化）。 |
| **2. 宿主客户端 Hook 接口不统一或变更** | 高 | 中 | 严格隔离 `packages/adapters/` 适配层；核心能力 100% 走标准 CLI + MCP，Hooks 仅做“自动触发与拦截增强”；无 Hooks 的客户端用 Git Hooks + 轻量 Shell Wrapper 保底。 |
| **3. 安全护栏误报过高，用户嫌烦直接关掉** | 中 | 高 | 严格执行 3 级分层干预 + 提供 `--explain` 清晰告知拦截原因 + 允许用户对可信路径加白名单（需人类确认签名）；绝不阻断常规无害读写。 |
| **4. 摘要与代码失步，变成“官方认证的过时垃圾”** | 中 | 高 | 强推“地图而非领土”原则，摘要只存非显而易见信息与 `file:line` 指针；内置 `ac doctor` 基于 Git diff 自动标出失效引用（Stale Refs）。 |
| **5. 竞品已多，如何不被淹没？** | 高 | 中 | 不喊空洞的“AI 记忆”口号（已成红海），死磕**“防摘要膨胀硬预算 + 多项目挂起恢复 + 防 MemoryTrap 安全护栏”**这 3 个竞品几乎空白的差异化尖刀！ |

---

## 下一步行动建议（立项启动清单）

项目已正式定名为 **`AgentCarry`（智续）**，完成 Pre-Phase 0 双盲评审收敛并拍板 `AC-001`（`DEC-02` ~ `DEC-06`）：
1. **确认首次 `git commit` 策略**（建议排除 `docs/sessions/*.transcript.jsonl` 保持公开历史洁净）。
2. **启动 `AC-002` ~ `AC-004` 编码**：在 `~/Projects/AgentCarry` 下搭建 TS 单包模块化骨架、薄 `DbAdapter(node:sqlite)`、v0.1a 极简表与 `realpath`/worktree 路由解析器，第 2 周即跑通跨宿主接班 Dogfooding。
