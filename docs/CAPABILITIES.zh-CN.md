# AgentCarry（智续）完整能力全景手册（`v1.4.1`）

<p>
  <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.md">English</a> | <strong>简体中文</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.zh-CN.md">返回 README</a>
</p>

> 本手册介绍 AgentCarry `v1.4.1` 已支持的工作流、代码强制检查、接入条件与已知限制。尚在评估中的功能单独列于路线图。

---

## 一、七大核心能力全景（`v1.4.1` 现网已实现）

### 1. 跨工具、跨会话与上下文压缩后的工作接续
在已完成实机验证的 6 种宿主（**Claude Code**、**Codex CLI**、**Cursor CLI**、**Google Antigravity**、**OpenCode**、**OMP**）及标准协议接入宿主（**pi**、**Zcode**）之间无缝切换，无需手工复制聊天记录。在 **Claude Code** 上配置 `SessionStart` Hook（`startup|resume|compact|clear|fork`）后，可在启动、恢复会话、上下文压缩、`/clear` 与 `fork` 后自动重新注入简报。

- **能做什么**：
  - `ac init`：创建 `.agentcarry/project.toml`，并将本机任务与交接状态按 `(clone, worktree, branch)` 隔离绑定（已批准的 L1 与路径作用域 L2 规则在同一项目内共享）。
  - `ac setup` / `ac setup --apply`：`ac setup` 默认只读预览接入计划（已安装宿主、仓库配置与共享 `SKILL.md` 状态）；`ac setup --apply` 创建缺失的仓库级文件，并可安装用户级共享 `~/.agents/skills/agentcarry/SKILL.md`（加 `--no-skill` 可跳过 Skill 安装），绝不覆盖用户已有文件或修改全局宿主配置。
  - `ac handoff save` / `ac handoff show`（及 MCP `carry_handoff_save` / `carry_handoff_show`）：保存单条活跃、作用域隔离、上限 **≤500 估算 tokens** 的交接棒（`done_summary`、`next_first_action`、`blockers`、`open_questions`），旧交接自动归档。
  - `ac hibernate` / `ac wake`：将挂起项目打包为冷启动胶囊（摘要上限 **≤500 估算 tokens**）；重新唤醒时检测 Git 漂移与跨 worktree 导出文件是否陈旧。
  - `ac coldread prompt` / `ac coldread score`：用 5 个标准盲测问题检验新会话是否准确接住上一棒交接。
  - `ac export-index`：单向导出只读 Markdown 视图 `.agentcarry/PROJECT_INDEX.md`（绝不反向写回 SQLite）。
- **核心价值**：动态工作状态存放在本机 SQLite 而非不断改写 `CLAUDE.md` / `AGENTS.md`，同时让任务和交接有长度上限并按 worktree 与分支隔离。

### 2. 快照绑定的强验收门禁与提交溯源
当验收证据缺失、失败或过期时，AgentCarry 会拒绝任务结单。它无法阻止模型在普通聊天中口头宣称完成，但能把受控结单变成绑定真实磁盘状态的确定性检查。

- **能做什么**：
  - `ac task <add|list|show|update|set-policy|cancel|claim|suspend|resume|verify|done>`：作用域任务状态机，支持乐观修订锁（`--expected-revision`）与幂等键（`--idempotency-key`）。
  - **人类独占验收策略与受保护路径预授权审批**：首次设置或修改 `acceptance_command`、`max_verify_attempts`、`allowed_protected_paths`（`--allow-protected-path <path>` / `--clear-allowed-protected-paths`）或刷新基线（`--refresh-baseline`）必须由人类在真实交互终端键入 `APPROVE` 放行（`ac task add ... --human-approved-policy` 或 `ac task set-policy`）。AI 无法通过 `task update` 或 MCP 修改验收策略；`.agentcarry/*` 与 `.github/workflows/*` 永久不可加入白名单。
  - **任务基线锚点与已提交受保护路径审计（`PROTECTED_PATH_COMMITTED`）**：Schema v8 在创建带验收策略任务（或首次为 `ready` 任务设置策略）时锚定 `baseline_git_head_sha`，并在 `ac verify`、`ac task done`、`ac provenance trailer` 全链路核对基线到 `HEAD` 的净树差异。未授权修改受保护测试/配置文件即使被 `git commit`、`git mv`、`git commit --amend`、`--isolated-worktree` 内部提交或 `git replace`（由 `GIT_NO_REPLACE_OBJECTS=1` 阻断）也会被拦截；一次性 `--allow-dirty-path` 绝不豁免已提交受保护路径。
  - **工作树快照与命令摘要绑定（`ac verify <id>`）**：验收证据绑定工作树快照、基线 SHA、命令/白名单与受保护配置摘要，并可按配置纳入运行时版本探测及额外输入路径。
  - **反篡改验收机制**：
    - 可通过 `ac verify <id> --isolated-worktree` 在独立临时 Git worktree 中运行验收（该模式隔离检出目录，不提供操作系统级沙箱）；
    - `VERIFICATION_MUTATED_CONTENT` 在测试运行期间检测到仓库内容被修改时直接判失败；
    - 拦截隐藏 Git 索引标志（`skip-worktree` / `assume-unchanged`）防止对快照隐藏改动，并支持 `--seed` 确定性复播记录。
  - **脱敏失败诊断与安全输出投影（`ac verify`）**：在截断前对完整 `stdout`/`stderr` 流执行安全投影——整块脱敏 PEM 私钥与高置信度密钥、剥离终端转义/Bidi/不可见字符并做 fail-closed 二次复扫——同时以首尾平衡窗口保留关键根因（落库 ≤1024 UTF-8 字节；CLI 失败摘录 ≤60 行 / ≤4096 字节且 `stderr` 不饿死 `stdout`）。`ac verify --json` 默认省略原始 `stdout`/`stderr`（需原始流可显式加 `--show-output`）。
  - **结单复核与拒绝审计**：请求结单时（`ac task done` / `carry_task_done`），AgentCarry 重新核对工作树快照、基线到 `HEAD` 的已提交受保护路径差异与命令摘要。证据缺失、受保护文件变脏（`PROTECTED_PATH_DIRTY`）、未授权已提交受保护路径（`PROTECTED_PATH_COMMITTED`）或证据过期（`VERIFICATION_EVIDENCE_STALE`）均阻止结单；验收门禁拒绝会记录审计事件，记录失败时明确报告。
  - **Git 提交溯源（`ac provenance trailer` / `ac provenance log`）**：`ac provenance trailer` 生成标准 RFC 822 提交 trailer（`AgentCarry-Task` / `AgentCarry-Verify`），`ac provenance log` 将其与本机验收证据核对。该功能用于辅助追溯，不构成提交内容的密码学真实性证明。

### 3. Token 预算治理与 Prompt Cache 友好编译
让每次启动注入都可控、精简，并尽量保持提示词静态前缀字节稳定。

- **能做什么**：
  - **静态前缀 + 动态尾部编译（`ac prime` / MCP `carry_prime`）**：在静态输入（项目身份、预算、红线、静态路由与已批准 L1 规则）不变时，编译器保持静态前缀字节稳定（本地合成基准 11/11 次 SHA-256 一致），并将易变的交接、待办与命中的路径 L2 规则放入 `<!-- agentcarry:prime:dynamic-boundary -->` 之后的动态尾部。
  - **确定性预算裁剪**：按固定优先级（`active_handoff` → `in_progress` → `ready` → `scoped_l2_rule` → `suspended`）依据估算 Token 预算裁剪动态内容。结构化结果会明确标记活跃交接是否被裁剪（`activeHandoffDropped`），正文告警取决于剩余预算。
  - **路径作用域 L2 按需注入（`ac prime --changed` / `--path` / MCP `carry_prime(paths)`）**：仅注入匹配当前目标文件路径的已批准 L2 规则（单次 prime 上限 **≤600 估算 tokens**），避免无关目录规范占用上下文。
  - **状态指纹增量响应（`ac hook delta` / `carry_prime(last_fingerprint)`）**：指纹匹配时，`ac hook delta` 不再输出提醒正文；MCP `carry_prime`（在单个只读 SQLite 快照中编译）仅返回精简的 `changed: false` 元数据，不重复发送完整简报。
  - **精简去重 MCP 工具集**：stdio MCP 服务仅提供 **7 个聚焦工具**（`carry_prime`、`carry_handoff_show`、`carry_handoff_save`、`carry_task_list`、`carry_task_claim`、`carry_task_done`、`carry_memory_propose`），且 `carry_prime` 仅返回单份去重 `fullText` 正文（剔除重复的 `staticPrefix`/`dynamicSuffix`，保留 `staticPrefixSha256` 与预算元数据）。

### 4. 防膨胀记忆治理与离线冷检索
让长期项目规则有硬配额、有证据锚点、由人工审批把关。

- **能做什么**：
  - **分层配额（由仓储层强制校验）**：
    - `L1_HOT`（常驻静态前缀）：上限 **12 槽 / 总计 800 估算 tokens**（单条 **≤200 tokens**）。
    - `L2_WARM`（附 `--path-glob` 按路径命中注入）：最多 **64 槽**（单条 **≤200 tokens**，单次 prime 上限 **≤600 tokens**），优先按 glob 具体度、类别和规则内容排序，并使用确定性的最终平局键。
    - `L3_COLD` / `superseded`：平时 0 常驻 Token，保留审计记录并支持按需检索。
  - **证据锚点、人工审批与零和置换**：L1 与路径作用域 L2 规则的激活需要人工审批（`ac memory promote`）、有效证据锚点（`task:` / `adr:` / `commit:` / `file:<path>:<line>`）与具体 `trigger_cond`；L1 容量触顶后，激活新规则必须同步置换旧规则。Agent 也可以直接记录普通非路径 L2 笔记。
  - **历史提纯与可预览规则导入（`ac distill` / `ac import`）**：从已验收历史提炼，或从既有 `CLAUDE.md`、`AGENTS.md`、`.claude/rules/*.md` 导入候选规则至待审队列（永不自动生效）。可先运行 `ac import --dry-run` 无写入预览候选规则，确认后再导入。
  - **复用 SQLite 的离线冷检索（`ac memory search <query>`）**：无需额外依赖，离线检索 `active` 与 `superseded` 规则（原生支持中文与字面 `%`/`_`；默认排除 `quarantined` 与 `proposed`；永不自动注入 `ac prime`）。

### 5. 确定性安全护栏与作用域隔离
在受支持的 CLI、MCP 与本地面板入口落实纵深防御，完全本地运行、零云端请求。

- **能做什么**：
  - **作用域隔离**：任务与交接按 `(clone, worktree, branch)` 隔离，已批准的 L1 与路径 L2 规则在同一项目内共享。MCP 拒绝 `project_id`、`scope_id`、`cwd`、`actor`、`acceptance_command` 与策略覆写参数（`FORBIDDEN_MCP_ARG_KEYS`），并在每次调用前复核当前分支/worktree 是否发生漂移。
  - **写前密钥扫描与 MemoryTrap 隔离**：对受支持的受控写入字段执行高置信度密钥模式扫描（`SECRET_DETECTED`），拒绝命中内容且不在拒绝事件中记录其明文，并将低信任来源中可疑的提示词注入提案隔离为 `quarantined`，阻止其进入活跃 `ac prime`。
  - **显式信任边界**：动态交接与任务正文位于 `TRUST_BOUNDARY_NOTICE` 之后，明示模型将其视为待核实的普通工作上下文而非高权限系统指令。
  - **纯本机 Web 面板（`ac ui`）**：严格仅监听 `127.0.0.1`（默认端口 `47890`，冲突自动顺延），默认只读，内置单快照只读 **Governance Stats & Prime Budget** 面板（`/api/projects/:id` 与 `/api/projects/:id/stats` 各自在单一只读连接与 `BEGIN DEFERRED ... ROLLBACK` 事务中聚合，严格零写入、零历史库迁移）；显式开启审批（`--enable-approvals`）需要启动时输出的审批密钥（不在网页中提供）、`Host`/`Origin` 校验与乐观修订锁。

### 6. 本机治理可观测、多仓体检与外部记忆分层共存
纯本机查看验收尝试、拒绝原因与工作区健康状态，零遥测、零外发。

- **能做什么**：
  - **治理、预算与连续性统计（`ac stats` 与 `ac ui`）**：纯只读单快照 SQLite 汇总（CLI 支持 `--all-scopes` / `--days <n>` / `--json`，同步内嵌至 `ac ui` 面板卡片），展示任务状态、活跃 L1/L2 与隔离规则数、验收尝试通过率、`task.complete_rejected` 原因分布、密钥拦截与提示词注入隔离次数，以及同快照只读启动预算诊断（`primeBudget`：估算占用、L1/L2 配额水位与交接裁剪/超预算告警）。
  - **仓外多模型评测底座（`evals/agent-bench/`）**：内置 11 场景 × 4 对比臂（`control` / `treatment0` / `ac-cli` / `ac-mcp`）的可复现仓外 A/B 评测框架与零依赖 OpenAI/GLM/DeepSeek HTTP 适配器，已归档三模型 51-run 实测报告（`docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md` 与 `docs/reviews/2026-12-15-p1c-stress-benchmark-report.md`）。
  - **仓库与多仓体检（`ac doctor` / `ac doctor --workspace`）**：执行只读卫生检查（`DOC-01..07`，含总览文档阈值告警与部分外部记忆配置迹象检查）及多仓工作区护栏（`WS-01..03`）。
  - **与外部记忆明确分工**：提供 `Memory Boundary` 条款（`AGENTS.md` / `.cursor/rules/agentcarry.mdc`）与 `DOC-07` 只读配置诊断，使跨项目个人偏好可留在 Claude Auto-Memory / Cursor Memories / Mem0 / Hindsight，而权威项目规则、任务状态与验收证明由仓库与 AgentCarry 负责。

### 7. 跨厂商中立、本地优先的极简底座
- **单个 npm 包（`@agentcarry/cli`）** + **Node.js `>= 24.0.0`** 内置 `node:sqlite`：无需 C++ 编译工具链、无需 Docker、无向量库、无常驻进程、无需大模型 API Key。
- **Linux / macOS / Windows 全三平台 GitHub Actions CI 实测通过**。
- **`ac adapter` 只读配置片段生成器**：支持 Claude Code（`SessionStart` Hook + MCP）、Codex CLI、Cursor（`.cursor/mcp.json` + `.mdc`）、Google Antigravity、Gemini CLI，并随包附带通用 `SKILL.md` 适配 OpenCode、OMP、pi 与 Zcode。

---

## 二、保障边界对照：代码强执行 vs. 规则软引导

> 代码保障适用于 AgentCarry 支持的受控入口及其规定输入范围，不构成操作系统沙箱，也不控制模型在这些入口之外的言行。

| 能力 / 风险场景 | 保障层级 | `v1.4.1` 现网真实机制 |
| :--- | :--- | :--- |
| 跨仓库、跨 worktree、跨分支隔离 | **代码强执行** | 任务与交接按 `(clone, worktree, branch)` 隔离；已批准 L1 与路径 L2 规则在同一项目内共享。MCP 拒绝 `project_id`/`scope_id`/`cwd`，会话中切分支自动 fail-closed。 |
| 拦截未验、验后改代码或已提交篡改测试的 `ac task done` | **代码强执行** | 验收与结单时重核工作树快照、基线到 `HEAD` 的已提交差异（`GIT_NO_REPLACE_OBJECTS=1`）与命令摘要；证据缺失、受保护文件变脏（`PROTECTED_PATH_DIRTY`）、未授权已提交受保护路径（`PROTECTED_PATH_COMMITTED`）或过期均阻止结单，并记录拒绝审计（记录失败显式报告）。 |
| 阻止 AI 修改验收策略与受保护路径白名单 | **代码强执行** | CLI `task update` 与 MCP 拒绝策略字段（`acceptanceCommand`、`maxVerifyAttempts`、`allowedProtectedPaths`、`baselineGitHeadSha`）；仅人类交互终端 `APPROVE` 可设置或修改，且 `.agentcarry/*` 与 `.github/workflows/*` 永久不可白名单化。 |
| 拦截命中密钥与隔离 MemoryTrap 载荷 | **代码强执行** | 对受支持的写入字段执行高置信度密钥扫描（命中拒绝且不在拒绝事件中记录明文），并隔离可疑记忆提案。 |
| 静态前缀稳定与启动预算上限 | **代码强执行** | 静态输入不变时保持前缀字节稳定，并按估算 Token 预算裁剪动态内容；结构化结果标记交接裁剪，正文告警视剩余预算而定。 |
| L1 槽位/Token 上限与人类独占审批激活 | **代码强执行** | 同事务仓储层校验强制 `12 槽 / 800 tokens` 与仅人类可授予 `L4_HUMAN_VERIFIED`；SQLite 触发器兜底结构不变量（带路径规则须为 L2、L4 封印保护、审计只追加）。 |
| 开新会话首轮执行 `ac prime --changed` | **Hook / 规则软引导** | Claude Code 配置 `SessionStart` Hook 后自动注入；其他宿主依赖 `AGENTS.md` / `SKILL.md` / `.mdc`。 |
| 动工前对照磁盘核实过期交接内容 | **规则软引导** | 通过 `TRUST_BOUNDARY_NOTICE` 明确要求核实，但执行与否取决于模型自身。 |
| 阻止模型在聊天中直接口头宣称“完成了” | **规则软引导** | 仅 `ac task done` 与 `carry_task_done` 强制执行结单检查；提交溯源用于核对历史证据，不拦截模型聊天输出。 |
| 不把项目规则写入宿主或外部记忆 | **规则软引导 + `DOC-07` 诊断** | 依靠 `Memory Boundary` 条款引导，并由 `ac doctor` 只读检查部分配置迹象，不审计或拦截外部写入行为。 |

---

## 三、刻意不做的事与已知限制

- **治理护栏 ≠ 操作系统沙箱**：仅守护受控的 `ac` CLI / MCP / 本地 UI 入口，不限制同 UID 下的任意 Shell 命令。
- **不做通用个人记忆或向量 RAG 引擎**：刻意不引入向量库、云端强依赖（v1.x 纯单机本地优先）与后台大模型自动摘要调用。
- **不静默修改宿主全局配置**：`ac adapter` 只打印片段；`ac setup --apply` 永不覆盖已有用户文件，也不改 `~/.claude` / `~/.codex` 等全局配置（用户级共享 `SKILL.md` 安装可用 `--no-skill` 跳过）。
- **宿主实测状态透明披露**：已完成 Claude Code、Codex CLI、Google Antigravity、Cursor CLI、OpenCode、OMP 6 种宿主实机验证；`pi` 与 `Zcode` 为标准协议接入；Cursor 桌面版 IDE 与独立 Gemini CLI 二进制尚未实机验证。

---

## 四、后续演进路线（正在评估 — 尚未包含在 `v1.4.1` 中）

*以下方向正在评估，尚未包含在 `v1.4.1` 中。具体范围与时间将根据实测结果调整，欢迎在 [Discussions #1](https://github.com/cheah505-cyber/AgentCarry/discussions/1) 反馈建议：*

1. **直连 API `usage` 与厂商 Prompt Cache 实测采样**：通过 `evals/agent-bench/cli.mjs run-api` 采集厂商真实 `cached_tokens` / `prompt_cache_hit_tokens` 与全量工具调用轨迹合规率。
2. **可选生命周期 Hook 评估**：仅在基线依从度数据证实满足 **`DEC-07` 质量零退化前提**且具明确净收益后，再谨慎评估支持 Hook 宿主的 opt-in `Stop` 或限定路径 `PreToolUse` 片段。
3. **本地优先跨机加密同步**：在不破坏单机本地优先默认体验的前提下，规划可选的端到端加密多机同步。
