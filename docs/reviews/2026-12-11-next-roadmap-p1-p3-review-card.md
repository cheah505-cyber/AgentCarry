# Pre-Implementation 多视角双盲设计评审任务卡：AgentCarry 下一阶段演进（摘要容量 + P1/P2/P3）（Codex / GLM 通用）

> **使用说明**：将「二、给评审模型的只读设计复核指令」连同「一、待审设计提案」分别发给 **Codex** 与 **GLM** 做**开工前多视角双盲只读设计复核**，收回结论归档至三/四节并完成交叉裁决后再立项编码。
> **纪律提示**：严格遵循零本机路径纪律与中性工程表述；评审阶段禁止修改仓库内任何文件。

---

## 0. 本次评审范围与基线

- **提案集合**：`[ROADMAP-V1.3]`（四个紧密关联的主题）
  - **M0（前置架构审视）**：大型/长期项目摘要容量天花板（L1/L2/L3）与仓库 `项目摘要.md` 角色去双写
  - **P1（任务生命周期补全）**：`ac task update / cancel / archive`
  - **P2（可观测价值面板）**：纯本地 `ac stats`（Token 效率 + 安全拦截 + Agent 依从度）及 `ac ui` 卡片
  - **P3（依从度与防漂移闭环）**：个人 14 天 Dogfooding 监测口径 + 无 Hook 宿主的轻量确定性提醒边界
- **当前代码基线**：`v1.2.1`（`main` / `f44949d`，Schema v7，79/79 单测，6/6 evals，3-OS CI `#48688405891` 全绿）
- **重点对照源码**：
  - `src/core/db/types.ts`（`L1`/`L2` 槽位与 Token 上限、`TaskStatus` 枚举）
  - `src/core/db/task-repo.ts`、`src/core/verify/workflow.ts`、`src/cli/commands/workflow-commands.ts`
  - `src/core/db/memory-repo.ts`、`src/core/prime/compiler.ts`、`src/core/prime/export-index.ts`
  - `src/core/doctor/doctor.ts`（`DOC-06` `项目摘要.md` 120 行检查与静态路由）
  - `src/core/provenance/provenance.ts`、`src/core/db/audit-repo.ts`、`src/ui/server.ts`
- **不可静默违反的红线**：
  - `DEC-02`：SQLite 为动态运行态单向事实源，Git Markdown 绝不反向写回；
  - `DEC-04`：诚实安全边界（治理护栏 ≠ OS 沙箱），关键策略/验收命令仅人类可改，绝不自动修改全局宿主配置；
  - `DEC-05` / `NO-02`：零重型外部依赖（无向量库、无云端强依赖、无通用 LLM Proxy / Shell 拦截器）；
  - `DEC-06`：严格保护 Prompt Cache 静态前缀字节稳定。

---

## 一、待审设计提案（M0 + P1 + P2 + P3 草案）

### M0：大型/长期项目摘要防膨胀与 `PROJECT_SUMMARY.md`（原 `项目摘要.md`）通用化去双写

**现状痛点**：
1. 当前配额硬编码在 `src/core/db/types.ts`：`L1_HOT` 上限 `12 槽 / 800 tokens`（零和置换仅能标 `superseded` 废弃，无法平滑降级为 `L2_WARM` 路径规则或 `L3_COLD`）；`L2_WARM` 路径规则上限 `64 槽 / 单次 prime 注入 ≤ 600 tokens`（大型 Monorepo 30+ 子包易触顶）；`L3_COLD` / `superseded` 尚无按需关键词检索入口。
2. `src/core/doctor/doctor.ts` 硬编码中文文件名 `项目摘要.md`（120 行上限），不利于国际/英文开源仓；同时 `compiler.ts` 的 `CANDIDATE_STATIC_ROUTES` 未收录它，且用户同时维护高频变动的 `项目摘要.md`（§0 状态栏 / §4 下次优先）、`HANDOFF.md`、`TASKS.md` 与 SQLite 状态，存在明显人肉双写摩擦。

**拟定完整解决方案（供双盲压力测试与裁决）**：
1. **按变化频率彻底切分职责（消除人肉双写）**：
   - **高频运行态**（当前进度、暂停点、待办、交接现场）→ **AC SQLite 独占**（`ac task` / `ac handoff` / `ac prime` + 单向只读导出 `.agentcarry/PROJECT_INDEX.md`），从人类总览文档中剥离高频状态栏；
   - **中低频必读全局红线** → **AC `L1_HOT`**（保持 `12 槽 / 800 tokens` 死硬不变，防注意力稀释与常驻缓存税）；
   - **模块/目录级踩坑规范** → **AC `L2_WARM --path-glob`**（仅改到对应目录才注入）；
   - **极低频静态地图**（一句话定位、架构图、文档路由表）→ **仓库人类总览文档**（仅大版本或重大架构变动时更新；AC 仅保留只读路由指针，绝不反向同步进 SQLite）；
   - **退居二线规则与历史决策** → **AC `L3_COLD` / `superseded`** + `docs/reviews/`（平时 0 常驻 Token，按需检索）。
2. **大型/长期项目引擎侧 3 项轻量升级（零向量库、零重依赖）**：
   - **解耦 L2「存储总量」与「单次注入预算」**：单次 `ac prime` L2 注入预算**死守 ≤ 600 tokens**，仓库内允许存放的 scoped L2 总槽位从固定 64 放宽（拟默认 256 或允许在 `.agentcarry/project.toml` 配置合理上限，如 64..512）；
   - **平滑降级 `ac memory demote`**：支持经人类确认将 `L1_HOT` 平滑降级为 `L2_WARM`（附 `--path-glob`）或 `L3_COLD`（同事务释放 L1 槽位并留只追加审计，不再被迫标记为“废弃” `superseded`）；
   - **离线冷检索 `ac memory search <query>`**：基于 SQLite 内置能力（`LIKE` 或 FTS5，零外部依赖）按需检索 `L1`/`L2`/`L3`/`superseded` 历史决策（支持 `--tier`/`--state`/`--json`）。
3. **`项目摘要.md` 通用英文命名与可配置化**：
   - `.agentcarry/project.toml` 增加可选字段 `summary_doc`（仓库相对 POSIX 路径，防软链逃逸校验）；
   - 未显式配置时，`ac doctor`（`DOC-06`）与 `compiler.ts` `CANDIDATE_STATIC_ROUTES`（仅列存在路径名、不读正文）按默认通用顺序探测：`PROJECT_SUMMARY.md` → `ARCHITECTURE.md` → `项目摘要.md`（既国际化通用又 100% 向后兼容既有中文仓）；
   - `DOC-06` 膨胀体检评估采用“行数 + Token 双口径”（如 >120 行或 >2000 tokens 提示）；
   - **本仓自身迁移方案**：在 `v1.3.0` 落地 `summary_doc` 支持（或旧控制目录归档）时，将本仓 `项目摘要.md` 改名为英文通用文件名 `PROJECT_SUMMARY.md`（与 `AGENTS.md`/`HANDOFF.md`/`TASKS.md`/`PROJECT_INDEX.md` 命名统一；正文可保持中文或精简为低频静态架构总地图）。

---

### P1：`ac task` 完整生命周期（`update` / `cancel` / `archive`）

**现状缺口**：
- `TaskStatus` 已有 `ready | in_progress | suspended | done | archived`，但 CLI 仅暴露 `add / list / show / claim / suspend / resume / verify / done`，缺少修改优先级/标题、取消无效待办、归档旧 `done` 任务的受控入口。

**拟定设计**：
1. **`ac task update <id>`**：
   - 允许在 `ready | in_progress | suspended` 状态下更新 `title`、`priority`、`adrRef`（带 `--expected-revision` 乐观锁与密钥扫描）；
   - **安全红线**：`acceptance_command` 与 `max_verify_attempts` 若允许更新，必须强制 `--human-approved-policy`（交互 TTY 确认）且清空/作废旧的未结单验收资格，严禁 Agent 静默放宽验收命令；MCP 侧继续严格只读/不开放策略修改。
2. **`ac task cancel <id> --reason <text>`**（或统一并入 `archive`？待裁决）：
   - 允许将不再需要的 `ready` 或 `suspended` 任务标记为 `archived`（附 `reason` 写入同事务只追加 `audit_events`）；
   - 禁止直接取消/归档 `in_progress` 任务（须先 `suspend` 或完成，防止正在进行的认领状态静默丢失）。
3. **`ac task archive <id>` / `ac task archive --done-before <days>`**：
   - 将已 `done` 的历史任务转为 `archived`（不再占 `ac task list` 默认视图与 `ac prime` 动态候选，但完整保留 `verification_evidence` 供 `ac provenance log` 追溯！）；
   - 需明确 `ac provenance log` 在任务归档后依然必须能正确核对历史提交证据。

---

### P2：纯本地 `ac stats`（Token 效率 + AI 安全拦截 + Agent 依从度）与 `ac ui` 卡片

**产品目标**：把 AC 已经具备的“省 Token / 保缓存 + 防假完成 / 防密钥与注入 + 依从度可观测”从幕后机制变成用户一眼可见、可量化的本地收益面板（零外部依赖、零上传）。

**拟展示指标（严格区分“确定事实”与“口径明确的估算”）**：
1. **治理安全拦截（确定事实，源自 append-only `audit_events`）**：
   - 密钥写前拦截次数（`secret_blocked`）
   - 低信任/MemoryTrap 隔离次数（`quarantined`）
   - 假完成/陈旧验收拦截次数（未验或验后改代码被拒、超 `max_verify_attempts` 被拒）
2. **Agent 依从度指标（确定事实，源自 `audit_events` + `git` / `provenance`）**：
   - 近 N 次业务提交的 `verified_commit_rate`（复用 `inspectProvenanceLog` 统计 `evidence_matched / total_commits`）
   - `verify -> done` 闭环率与重试次数分布
   - `handoff` 平均 Token 数与换宿主/跨会话交接次数
3. **Token 与缓存效率（需评审口径防虚报）**：
   - 当前静态前缀 Token 占用与 L1/L2 配额水位；
   - **待重点裁决**：只读命令 `ac prime` / `carry_prime` 目前故意以 `readOnly: true` 打开 SQLite（避免 WAL 写锁与只读场景报错）。如果为了统计“主动 Prime 次数”和“估算节省 Token”而往 DB 写统计事件，**会破坏只读不变量**！应如何设计才不违背只读原则（例如：不写 DB、仅基于当前快照与静态基线对比？还是完全可选的独立轻量本地统计文件？还是干脆不追踪 `prime` 调用次数？）
4. **`ac ui` 集成**：在现有本地只读面板 `127.0.0.1` 增设 1 张只读 `Stats & Governance Health` 卡片，复用同一 core 聚合函数，零脱敏泄漏。

---

### P3：提升 AI Agent 依从度的轻机制与个人 14 天 Dogfooding 监测

**核心问题**：在没有原生 `SessionStart` Hook 的宿主（Codex / Cursor / OpenCode / Antigravity）中，依赖 `AGENTS.md` 软约束存在长会话遗忘或跳过 `ac prime` / `ac verify` 的可能。

**拟评估方案**：
1. **先测后治（14 天个人真实 Dogfooding 监测协议）**：
   - 定义极简本地记录口径（宿主、主动 Prime 否、主动 Verify 否、人工纠错次数、是否发生规则/任务漂移），收集 2 周真实跨项目/跨宿主样本，定位真实低依从环节后再写确定性加固代码。
2. **可选只读 Git Hook 模板（`ac adapter git-hook`？待裁决）**：
   - 评估是否提供一个**严格 opt-in、永不自动安装、默认只提示不硬阻断（exit 0 warning）**的 Git `pre-commit` / `prepare-commit-msg` 片段（例如检测当前分支有 `in_progress` 任务却未见新近 `verify` 证据时打印 1 行提示），还是认为这属于过度干预用户 Git 工作流、应直接砍掉？
3. **长会话漂移缓解**：评估是否在 `ac doctor` 或 `ac stats` 中给出基于真实数据的短会话接力提醒，而非引入周期性干扰 Hook（严守 `DEC-06` 不恢复每 6 轮注入）。

---

## 二、给评审模型的只读设计复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的首席软件架构师 + 防御性安全评审 + 产品务实主义者**。请对照 `v1.2.1` 现网代码，对上方「一、待审设计提案（M0 + P1 + P2 + P3）」执行**严格只读**的多视角设计评审，专门排查架构红线冲突、状态机/安全不变量缺口、虚荣指标陷阱、大型项目扩展瓶颈与过度设计。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line` 或提案模块号、触发条件、后果与最小修改方案；无法从代码确认的假设须标 `UNVERIFIED`。
- **禁止客套**：直接指出该砍掉什么、该保留什么、最先踩什么坑。

### 2. 必读上下文（按此顺序）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与 `DEC-01~06` / `NO-01~03`）
3. `TASKS.md` 与 `HANDOFF.md`
4. 本文档「一、待审设计提案」及第 0 节列出的关键 `src/` 文件。

### 3. 六大必检维度

#### 维度 1：大仓 / 长期项目摘要容量与 `PROJECT_SUMMARY.md` 通用化去双写（M0）
- 评估现行 L1（12 槽 / 800 tok）保持死硬 + L2 总存储放宽（如 256）同时死守单次注入 ≤ 600 tok 的合理性，核查是否会引入 `ac prime` 扫描/glob 匹配性能退化或安全边界问题。
- 评估 `ac memory demote`（L1 → scoped L2 / L3）对 Migration v6 `human_seal` 触发器、旧二进制兼容性、`content_hash` 与 `export-index` 重导出的影响；评估 `ac memory search` 选择 `LIKE` 还是 SQLite `FTS5`（含中文分词、Schema 迁移成本、特殊字符转义与只读库打开兼容）。
- 审视 `summary_doc` 配置项（`.agentcarry/project.toml`）与默认探测顺序 `PROJECT_SUMMARY.md` → `ARCHITECTURE.md` → `项目摘要.md`：核查纳入 `CANDIDATE_STATIC_ROUTES` 是否会破坏现有仓库的 `staticPrefixSha256` 稳定契约，以及对比“极简静态 `PROJECT_SUMMARY.md`” vs “彻底取消手工总览文档全走 `PROJECT_INDEX.md`”的真实利弊。

#### 维度 2：`ac task` 状态机完整度与安全不变量（P1）
- 逐一检查 `update` / `cancel` / `archive` 是否会破坏现有不变量：`acceptance_command` 防静默篡改、`max_verify_attempts` 计数不可靠状态转移重置、`in_progress` 并发认领锁、`ac provenance log` 查已归档任务证据、`ac prime` 与 `ac distill` 对 `archived` 任务的过滤。
- 审视 Schema v7 是否需要迁移（例如 `cancelled` 是独立状态还是复用 `archived` + 审计 reason？）。

#### 维度 3：`ac stats` 真实性、只读约束与反虚荣指标（P2）
- **核心拷问**：`ac prime` / `carry_prime` 的只读约束（不能在只读路径写 SQLite 破坏并发/只读库打开）与“统计主动 Prime 次数 / 省下 Token 数”之间的矛盾怎么解？
- 核查哪些 `audit_events` 类型现网**已经真实记录**（可以直接算），哪些现网**根本没落审计**（例如未验 `task done` 被拒或 `secret_blocked` 是否真的写了事件、在什么事务里写、会不会在回滚时一起滚掉！）。
- 剔除任何水分大、无法自证的“省 Token”算法，给出诚实可复现的统计口径。

#### 维度 4：AI 安全 + Token Efficient 的产品定位与护城河边界
- 诚实评估：强化「AI 安全 + Token Efficient」作为前台卖点，是真的能拉动开发者采用与留存，还是会稀释 AgentCarry“跨宿主交接 + 版本化验收”的核心心智？
- 划清边界：哪些安全/效率功能属于 AC 的天然延伸（高 ROI），哪些属于越界雷区（应坚决不做）。

#### 维度 5：Agent 依从度度量、防漂移与 P3 取舍
- 评估“14 天个人 Dogfooding 监测”应该设计哪些最小字段才能避免幸存者偏差或手记负担过重。
- 明确裁决：可选 Git `pre-commit` / `prepare-commit-msg` 提醒片段是该做还是该砍？还有没有更低摩擦的方式提升非 Hook 宿主（Codex / Cursor / OpenCode）对 AC 的遵守度？

#### 维度 6：排期收敛与反过度设计
- 针对单人维护现状，给出 **M0 / P1 / P2 / P3 的砍削建议与严格先后顺序**（明确哪些应进 `v1.3.0`，哪些直接丢进 Backlog 或否决）。

### 4. 互补侧重视角建议（派单时可选附）

> 两位评审仍须覆盖全部 6 个维度，以下侧重点用于最大化双盲视角互补：
> - **派给 Codex 时建议侧重**：维度 2（`task-repo.ts` 状态机/乐观锁/`attempts` 计数/`provenance` 兼容与 Schema 影响）+ 维度 3（**逐行核查 `audit_events` 实际落盘事件与事务回滚是否丢拦截计数**、`ac prime` 只读库不变量与统计落盘冲突）+ 维度 1（L1/L2/L3 存储与迁移边界）。
> - **派给 GLM 时建议侧重**：维度 1（大型/长期项目上下文衰减规律与 `项目摘要.md` 最佳实践）+ 维度 4（“AI 安全 + Token Efficient”能否真正驱动用户采用、心智聚焦 vs 稀释）+ 维度 5 & 维度 6（真实多宿主依从度痛点、14 天 Dogfooding 科学设计、P3 Git Hook 去留与单人项目范围收敛）。

### 5. 期望输出格式（中文，简洁犀利）

1. **总体架构判断（≤ 4 句话）**：对 M0 + P1 + P2 + P3 给出整体取舍方向与 `v1.3.0` 最小高价值切分建议。
2. **核心风险与设计缺陷清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(模块号或 file:line)` → `触发场景与后果` → `最小修改或砍削建议`。
3. **6 项关键裁决逐一拍板**：
   - 大型/长期项目 L1/L2/L3 怎么调最合理（L2 存量放宽、`ac memory demote`、`ac memory search` 用 `LIKE` 还是 `FTS5`）？
   - `PROJECT_SUMMARY.md` / `summary_doc` 去双写方案怎么定最稳（静态地图 + 默认探测顺序 vs 彻底取消手工摘要，以及是否影响 `staticPrefixSha256`）？
   - P1 `cancel` 用独立状态还是复用 `archived`，是否零 Schema 迁移？
   - P2 `ac stats` 在不破坏 `ac prime` 只读的前提下统计什么、不统计什么？（含现网 `audit_events` 实查结论）
   - “AI 安全 + Token Efficient”怎么包装才不偏离 AC 核心心智？
   - P3 可选 Git Hook 做不做？14 天个人监测怎么设计才科学且不嫌烦？
4. **建议优先落地的 `v1.3.0` 最小闭环范围**（按优先级排序，≤ 4 项）与**明确建议砍掉/延后的项**（≤ 4 项）。

---

## 三、Codex 复核报告摘要归档（双盲 · 只读 + 隔离探针实测）

- **总体判定**：`REVISE BEFORE IMPLEMENTATION`。建议先补齐任务生命周期，再做只读可复核的本地事实统计；M0 先做摘要去双写与字面 `LIKE` 冷检索，L2 扩容与 `demote` 拆出独立验收；P3 立即启动 14 天观察、不做 Git Hook，绝不为统计破坏 `prime` 只读契约。
- **核心发现（全部带源码行号与隔离实测）**：
  - **B1（P1 状态机）**：`updateTask`（`src/core/db/task-repo.ts:409-421,440-459,503-505`）允许传 `status: "archived"` 把 `in_progress` 直接归档，却拒绝修改 `done` 行；传 `ready` 还会清空认领与验证证据。须在仓储层收紧合法状态边，元数据更新不接受 `status`。
  - **B2（P2 假完成统计）**：`completeTask`（`task-repo.ts:823-965`）在未验、陈旧、超上限拒绝时直接 `throw`，实测新增 `0` 条审计事件；`verify` 超上限会先记 `task.verified_passed` 再报错。
  - **B3（P2 只读契约）**：`prime`/`carry_prime`/Hook 均以只读快照运行，改写库或同步写旁路文件都会引入锁竞争/只读故障。
  - **H1（M0 L2 热路径）**：实测 32 glob × 64 目标路径全不命中时，64→256 槽耗时由 `140.1ms → 593.5ms`（DP 匹配对数 4 倍放大）；应先维持 64，待做字面路径段预筛与端到端基准后再扩容。
  - **H2（M0 `demote`）**：L1→L2 须原子生成 `human_seal` 满足 v6 触发器，且须独立处理旧二进制互操作与提交后重导出陈旧提示；建议独立立项。
  - **H3（P1 `attempts`）**：`attempts` 是基于 `(contentTreeDigest, commandVersionDigest)` 的已提交记录计数，改验收命令会换摘要分组；`update` 不得开放 `acceptance_command` / `max_verify_attempts`。
  - **H4（M0 静态前缀）**：`summary_doc` 写入 `project.toml` 会让旧版直接报 `UNKNOWN_MANIFEST_KEY` 且改动验证摘要；将摘要文件加入 `CANDIDATE_STATIC_ROUTES` 实测会改变既有仓 `staticPrefixSha256`。建议 `v1.3.0` 仅在 `doctor` 识别，不改静态路由与 manifest。
  - **M1–M3**：归档任务不可硬删行（否则 `provenance log` 报 `task_not_found`）；`provenance` 匹配率应称“本地证据匹配率”且以全部纳入提交为分母；`memory search` 选参数化 `LIKE ... ESCAPE`（实测 FTS5 `unicode61` 不命中中文、`trigram` 不命中两字中文），且在 SQL 层过滤并默认排除隔离正文。
- **Codex 建议的 `v1.3.0` 闭环**：(1) P1 元数据更新 + 单任务取消/归档；(2) M0 去双写 + `doctor` 摘要兼容；(3) M0 只读 `memory search`；(4) P2 CLI 纯事实统计（`prime` 零写入，未采集标 `not_collected`，UI 延后）；P3 并行开始 14 天样本记录、不做 Git Hook。

---

## 四、GLM 复核报告摘要归档（双盲 · 只读 + 隔离探针实测）

- **总体判定**：**M0 缩减后可开工；P1 需改设计；P2 移出 `v1.3.0`；P3 只保留监测，Git Hook 砍掉。**
- **核心发现（全部带源码行号与隔离实测）**：
  - **B-1（M0 `summary_doc` 与配额配置）**：`ALLOWED_MANIFEST_KEYS`（`src/core/scope/manifest.ts:39-46,372-377`）严格白名单，实测旧版遇到新键直接崩溃 `Unknown key`，且整文件参与 `verifier.ts` 哈希。必须彻底砍掉新增 manifest 键。
  - **H-1（P2 审计缺口）**：实测触发「未验先 done / 验后改代码再 done / 超 attempts 再 done / handoff 超 500 tokens」后审计事件总数均不变，现网无米下锅；若未来补录需沿用“先提交事件再抛错”并按 `(taskId, reasonCode, revision)` 去重。
  - **H-2（P1 `done → archived` 语义冲突）**：实测将 `done` 任务改为 `archived` 后，`ac provenance trailer` 立即降级为 `unverified`，与 `ac provenance log` 仍判 `evidence_matched` 矛盾，且导致 `ac distill` 丢失候选。建议延后 `done → archived`，`v1.3.0` 仅给 `ac task list` 增加默认隐藏 `done` 过滤即可解决视图拥挤。
  - **H-3（P1 仓储层守卫缺失）**：实测 `updateTask({status:"archived"})` 可直接把 `in_progress` 归档并残留 `claimedByActorId`，守卫必须下沉到 `task-repo.ts` 而非只做在 CLI/workflow 层。
  - **H-4 & H-5（M0 `DOC-06` 误报风险）**：默认探测链不可纳入 `ARCHITECTURE.md`（普通仓库长架构文档会在 `--strict` 下误报 exit 1），只保留 `PROJECT_SUMMARY.md → 项目摘要.md`；且本仓当前 `项目摘要.md` 81 行但估算约 4977 tokens（滚动状态占 2512），Token 阈值诊断必须与本仓瘦身同版落地。
  - **M-1–M-7（关键工程与产品洞察）**：
    - `demote` 中 L2→L3 被 v6 触发器拦截、L1→L2 与现有两步等价，建议延后；
    - L2 扩容前须先修复 `compiler.ts:291-300` 平局按 UUID 字典序决定裁剪的缺陷；
    - `memory search` 必须默认排除 `quarantined` 与 `proposed`，输出过 `sanitizeInline`；
    - `actorId` 自报统一导致按宿主维度统计不可算，`verified_commit_rate` 换机器即漂移；
    - **M-7（现实基线）**：当前历史提交中 27/44 次改动了 `项目摘要.md`（25 次与 `HANDOFF.md` 双写），而项目本地库 `tasks`/`memory_entries` 仍为空——Dogfooding 第 0 步是先把主仓真实任务与规则迁入 AC；
    - **M-6（依从度摩擦点）**：漏点多在“收尾忘存交接/未收尾”，比 Git Hook 更优的零静态 Token 替代方案是「MCP 写工具回执尾行提示 + `prime` 动态尾提示未收尾 `in_progress` 任务」（可在 Dogfooding 前 5 天基线后开启做后 9 天对照）。
- **GLM 建议的 `v1.3.0` 闭环**：(1) 总览瘦身 + 改名与 `DOC-06` 兼容；(2) 启动 14 天 Dogfooding（含第 0 步迁入真实任务/规则）；(3) 只读 `ac memory search`（`LIKE ... ESCAPE`）；(4) P1 小修（`task list` 默认隐藏 `done/archived`、`task update` 仅限元数据、`updateTask` 仓储层守卫、可选 `cancel` 复用 `archived`）。砍掉 `summary_doc`/配额配置、Git Hook；延后 `ac stats`/UI、`demote`、`done → archived`。

---

## 五、交叉裁决与 `v1.3.0` 定稿记录

### 1. 双盲 100% 共识（直接采纳）
1. **零 Manifest 新键**：否决 `summary_doc` 与 L2 配额配置化（避免 `UNKNOWN_MANIFEST_KEY` 破坏旧客户端与校验摘要）。
2. **`ac prime` / `carry_prime` 零写入**：绝不破坏只读连接不变量，也不写旁路统计文件；不虚报“节省 Token”或“按宿主统计”。
3. **保留极简静态总览文档，不改 `CANDIDATE_STATIC_ROUTES`**：保持静态前缀 `staticPrefixSha256` 升级兼容；从总览剥离高频进度/待办/交接。
4. **`ac memory search` 采用参数化 `LIKE ... ESCAPE`**：零 Schema 迁移、只读库兼容、准确命中两字中文与字面 `%/_`；默认排除 `quarantined`/`proposed`，统一做 `sanitizeInline` 且永不自动注入 `prime`。
5. **P1 零 Schema 迁移 + 仓储层状态守卫**：`cancel` 复用 `archived` + 审计 reason；`update` 严禁开放 `acceptance_command` 与 `max_verify_attempts`；仓储层禁止 `in_progress → archived`。
6. **主卖点不漂移 & 彻底砍掉 P3 Git Hook**：坚持「跨宿主接班 + 版本化验收证据」为核心心智，安全与效率作为可验证证据点；立即启动仓外 14 天 Dogfooding（含第 0 步：主仓真实任务与 L1/L2 规则迁入 AC）。

### 2. 分歧辨析与裁决（附 `origin_why`）

| 分歧项 | Codex 建议 | GLM 建议 | 最终裁决 | `origin_why` |
| :--- | :--- | :--- | :--- | :--- |
| `DOC-06` 是否探测 `ARCHITECTURE.md` | 纳入默认顺序 | 否决（普通仓 `--strict` 误报） | **采纳 GLM：仅探测 `PROJECT_SUMMARY.md → 项目摘要.md`** | 通用 `ARCHITECTURE.md` 常见超过 120 行，强加 L1 上限违背低误报原则。 |
| `v1.3.0` 是否做 `done → archived` | 做单任务 `archive`（先 trailer/distill 再归档） | 延后（破坏 `provenance trailer` 与 `distill` 一致性），改用 `task list` 默认隐藏 `done` | **采纳 GLM：延后 `done → archived`，落地 `task list` 默认过滤** | 现阶段任务量小，为隐藏视图引入与 `provenance trailer`/`distill` 冲突的状态转换得不偿失。 |
| L2 扩容（64→256）与 `demote` | 两者均延后单独验收 | `demote` 延后；L2 先修平局键再扩 256 | **两者均延后至 Backlog** | 当前实仓 L2 规则为 0，无扩容压力；待真实触顶或做完字面路径预筛 + 平局键优化后再立项。 |
| P2 `ac stats` 是否进 `v1.3.0` | CLI 纯事实版进 `v1.3.0`（UI 延后） | 整块移出 `v1.3.0`（先有真实数据与拒绝事件落盘） | **采纳 GLM 节奏、保留 Codex 指标口径：移至 `v1.4.0`** | 现网 `completeTask` 拒绝零落盘且本地库尚无真实样本，过早交付只会输出全 0/`not_collected` 并提前锁死 JSON 契约。 |
| 非 Hook 宿主依从度提醒 | 先 14 天观察，不加 Hook | 5 天基线后，可试 MCP 写工具回执尾提示 + `prime` 动态尾未收尾提示 | **采纳 GLM 实验节奏**：前 5 天纯基线，第 6 天起视数据决定是否上零静态 Token 的 MCP 回执小补丁 | 避免在零基线样本下盲改交互，严格区分因果。 |

### 3. 最终 `v1.3.0` 最小闭环实施路线（待用户拍板开工）
1. **M0-A：总览去双写瘦身与 `PROJECT_SUMMARY.md` 通用兼容**
   - `src/core/doctor/doctor.ts`：`DOC-06` 探测 `PROJECT_SUMMARY.md → 项目摘要.md`（首个根内安全常规文件），加入行数（>120）与估算 Token（>2500，避开刚瘦身后的误报边界）双阈值告警；不改 `CANDIDATE_STATIC_ROUTES`，保证既有仓 `staticPrefixSha256` 零漂移。
   - 本仓文档瘦身与改名：`项目摘要.md` → `PROJECT_SUMMARY.md`，剥离高频动态进度/待办/交接（仅留低频定位、核心架构、长期决策 `DEC`/`NO` 与文档路由），同步更新仓内链接引用（含 `AGENTS.md` 等）。
2. **M0-B：只读冷检索 `ac memory search <query>`**
   - 基于 SQLite 参数化 `LIKE ... ESCAPE '\\'`（完整转义 `\`/`%`/`_`），零 Schema 迁移、只读库直接运行；
   - 支持 `--tier` / `--state` / `--limit` / `--json`；默认检索 `active` + `superseded`（显式标注 `[superseded]`），**默认排除 `quarantined` 与 `proposed`**（需显式 `--include-quarantined` 才显示脱敏元数据或明确提示，正文绝不自动注入 `prime`），结果统一过 `sanitizeInline`。
3. **P1：任务生命周期最小闭环与仓储层安全加固（零 Schema 迁移）**
   - **仓储层加固（`src/core/db/task-repo.ts`）**：收紧 `updateTask` 合法边，**严禁 `in_progress → archived`**，且元数据更新路径不得接受 `status` 静默重置认领/证据；
   - **`ac task list`**：默认过滤掉 `done` 与 `archived`（仅显示活跃视图 `in_progress / ready / suspended`），提供 `--all` 或 `--status <status>` 显式查看历史；
   - **`ac task update <id>`**：仅开放 `title` / `priority` / `adrRef`（强制 `--expected-revision`、ADR 路径校验、密钥扫描；不开放 `acceptance_command` / `max_verify_attempts`）；
   - **`ac task cancel <id> --reason <text>`**：仅允许 `ready | suspended → archived`，必填 `--reason`（字节上限 + 密钥扫描），同事务写独立事件 `task.cancelled`（保留任务行与历史证据不硬删，不破坏 `provenance log`）。
4. **并行启动 P3（非代码发版依赖）：14 天个人 Dogfooding**
   - 第 0 步：立刻把本仓真实开发任务与核心 L1/L2 规则录入 `ac task` / `ac memory`，跑通真实闭环；
   - 前 5 天保持现状基线记录（仓外本地表格），按 14 天样本决定 `v1.4.0` 的 MCP 回执提示与 `ac stats`（连同 `completeTask` 拒绝事件脱敏落盘）。
