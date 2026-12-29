# AgentCarry（智续）完整能力全景手册（`v1.6.7`）

<p>
  <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.md">English</a> | <strong>简体中文</strong> | <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.zh-CN.md">返回 README</a>
</p>

> 本手册覆盖 AgentCarry `v1.6.7`（`Schema v10`，Node.js `>= 24.0.0`），基于 `v1.5.0`–`v1.6.6` 正式版持续演进。尚在评估中的方向单独列于文末路线图。

---

## 一、七大核心能力全景（截至 `v1.6.7` 已实现）

### 1. 跨工具、跨会话与上下文压缩后的工作接续
在 Tier 1 跨宿主实机签收宿主（**Claude Code**、**Codex CLI**、**Cursor CLI**、**Google Antigravity**、**OpenCode**、**OMP**、**Pi**、**Hermes Agent**、**OpenClaw**）、Tier 2 隔离二进制验证宿主（**Gemini CLI**、**GitHub Copilot CLI**）与 Tier 3 仅探测/标准协议回退宿主（**Grok Build**、**Zcode**）之间接力工作，无需手工复制聊天记录。在 **Claude Code** 上配置 `SessionStart` Hook（`startup|resume|compact|clear|fork`）后，可在启动、恢复会话、上下文压缩、`/clear` 与 `fork` 后自动重新注入简报——且在含 `.agentcarry/project.toml` 的未绑定 worktree 输出单行提醒，在无 manifest 目录保持静默（`suppressOutput: true`）。

- **能做什么**：
  - `ac init`：创建 `.agentcarry/project.toml`，并将本机任务与交接状态按 `(clone, worktree, branch)` 隔离绑定（已批准的 L1 与路径作用域 L2 规则在同一项目内共享）。
  - `ac setup [--apply] [--global] [--uninstall]`：默认严格只读预览。`--apply` 无损创建/合并仓库级配置（永不覆盖已有用户文件）并可安装用户级 `~/.agents/skills/agentcarry/SKILL.md`（加 `--no-skill` 跳过）。显式 `--apply --global`（及 `--uninstall --global`）仅针对 **7 个经审计自动写入宿主**（`codex-cli`、`opencode`、`antigravity`、`pi`、`claude-code`、`gemini-cli`、`github-copilot`）在交互终端 `[y/N]` 确认与仓外备份（`~/.agentcarry/backups/setup/<runId>/`，`0700`/`0600`）后写入全局 MCP，并执行 `XDG_CONFIG_HOME` / 重定向 fail-closed 检查；**`grok-build` 保持仅探测（`manual_only`）**。
  - `ac handoff save [--lesson <文本>]` / `show` / `list --all`（及 MCP `carry_handoff_save` / `carry_handoff_show`）：保存单条活跃、作用域隔离、上限 **≤500 估算 tokens** 的交接棒并自动归档旧交接；可选 `--lesson` 在同一 SQLite 事务内捕获待审经验提案（永不自动激活），经写前密钥/MemoryTrap 扫描并记录零明文拦截审计。
  - `ac backup` / `ac backup list [--limit 1..200]` / `ac backup verify <文件>`：使用 Node 24 原生 `node:sqlite` 在线备份接口生成 WAL 一致单文件快照与 SHA-256 manifest（`0700`/`0600`，禁止写入 Git 仓内与软链路径），提供零 SQLite 打开的严格只读备份清单与可校验离线恢复（见 [docs/offline-backup-restore.md](offline-backup-restore.md)）。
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
  - **工作树快照与命令摘要绑定（`ac verify <id>`）**：验收证据绑定工作树快照、基线 SHA、命令/白名单与受保护配置摘要，并可按配置纳入运行时版本探测及额外输入路径。*（覆盖边界：`ac verify` 证明受验命令在精确绑定的快照上返回 `0` 且未被篡改；测试命令对业务需求的充分性与确定性仍由人工审批把关。）*
  - **反篡改验收机制**：
    - 可通过 `ac verify <id> --isolated-worktree` 在独立临时 Git worktree 中运行验收（该模式隔离检出目录，不提供操作系统级沙箱）；
    - `VERIFICATION_MUTATED_CONTENT` 在测试运行期间检测到仓库内容被修改时直接判失败；
    - 拦截隐藏 Git 索引标志（`skip-worktree` / `assume-unchanged`）、未解决的 gitlink 合并冲突，以及非 UTF-8、含反斜杠或盘符前缀的脏文件名以防快照漏检或解析歧义（含 `skip-worktree` 标志的 sparse-checkout 工作树在 `ac verify` 下当前严格 fail-closed，正式验收请在完整非稀疏 worktree/clone 中执行），并支持 `--seed` 确定性复播记录。
    - **Monorepo 实战边界与工作流（`M5` + `L1`/`L4` + `SP1`）**：每个 `(clone, worktree, gitRef)` 维持单一权威 `scope_id` 与全工作树 `contentTreeDigest`（验收命令可按包局部执行，但证据不局部失明，防跨包与根配置篡改稀释）。跨包改动用 `ac prime --path` / `--changed`（L2 候选匹配上限解耦至 512）分发规则；多 Agent 并行使用独立 `git worktree`（先提交根 `.agentcarry/project.toml` 并在各 worktree 运行 `ac init`，不并发执行项目级 `hibernate`/`wake`）；gitignored 输入用 `verify_input_paths` 声明精确仓库相对路径（拒绝 `*?[]{}` 通配符；配置非空 `verify_input_paths` 时 `--isolated-worktree` 严格拒绝）。跨生态锁文件与工作区清单（`Cargo.lock`、`uv.lock`、`poetry.lock`、`go.sum`、`pnpm-workspace.yaml`、`go.work` 等）在根目录及嵌套子包均受保护。
  - **脱敏失败诊断与安全输出投影（`ac verify`）**：在截断前对完整 `stdout`/`stderr` 流执行安全投影——整块脱敏 PEM 私钥与高置信度密钥、剥离终端转义/Bidi/不可见字符并做 fail-closed 二次复扫——同时以首尾平衡窗口保留关键根因（落库 ≤1024 UTF-8 字节；CLI 失败摘录 ≤60 行 / ≤4096 字节且 `stderr` 不饿死 `stdout`）。`ac verify --json` 默认省略原始 `stdout`/`stderr`（需原始流可显式加 `--show-output`）。
  - **结单复核与拒绝审计**：请求结单时（`ac task done` / `carry_task_done`），AgentCarry 重新核对工作树快照、基线到 `HEAD` 的已提交受保护路径差异与命令摘要。证据缺失、受保护文件变脏（`PROTECTED_PATH_DIRTY`）、未授权已提交受保护路径（`PROTECTED_PATH_COMMITTED`）或证据过期（`VERIFICATION_EVIDENCE_STALE`）均阻止结单；验收门禁拒绝会记录审计事件，记录失败时明确报告。
  - **Git 提交溯源（`ac provenance trailer` / `ac provenance log`）**：`ac provenance trailer` 生成标准 RFC 822 提交 trailer（`AgentCarry-Task` / `AgentCarry-Verify`），`ac provenance log` 将其与本机验收证据核对。该功能用于辅助追溯，不构成提交内容的密码学真实性证明。

### 3. Token 预算治理与 Prompt Cache 友好编译
让每次启动注入都可控、精简，并尽量保持提示词静态前缀字节稳定。

- **能做什么**：
  - **静态前缀 + 动态尾部编译（`ac prime` / MCP `carry_prime`）**：在静态输入（项目身份、预算、红线、静态路由与已批准 L1 规则）不变时，编译器保持静态前缀字节稳定（本地合成基准 11/11 次 SHA-256 一致），并将易变的交接、待办与命中的路径 L2 规则放入 `<!-- agentcarry:prime:dynamic-boundary -->` 之后的动态尾部。
  - **确定性预算裁剪与首写前 L2 优先**：保护 `active_handoff`、`in_progress`、显式焦点任务（`--task` / `handoff.taskId`）与 Top-1 Ready，同时将匹配的路径作用域 L2 规则**提至普通 Ready 任务之前**并确定性披露被裁 L2/Ready ID。结构化结果始终标记交接裁剪（`activeHandoffDropped`），正文提示按预算分级降级（`full`/`compact`/`none`）。
  - **路径作用域 L2 按需注入与只读分页补全（`ac prime --changed` / `--path` / `--rules-page <n>` / MCP `carry_prime`）**：仅注入匹配当前目标文件路径的已批准 L2 规则（单次 prime 上限 **≤600 估算 tokens**），未传路径时按条件输出单行 L2 存在性提示（无 L2 输出 0 字节，支持 `--no-l2-hint` / `include_l2_hint: false` 关闭），并对密集规则路径提供只读分页补全（`--path <file> --rules-page <n> [--rules-cursor <digest>]`）。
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
  - **事件型防腐烂与规则生命周期（`ac memory lint` / `revise` / `confirm` / `retire` / `history`）**：纯只读 `ac memory lint` 检出失效/漂移文件锚点与孤立路径 glob；`revise` 生成替换提案供人工原子晋升，`confirm` 经人工复核刷新锚点基线，`retire` 将活跃规则归档为 `archived`（封死经隔离复活旁路），`history` 只读查看脱敏历史流转。
  - **复用 SQLite 的离线冷检索（`ac memory search <query>`）**：无需额外依赖，离线检索 `active` 与 `superseded` 规则（原生支持中文与字面 `%`/`_`；默认排除 `quarantined` 与 `proposed`；永不自动注入 `ac prime`）。

### 5. 确定性安全护栏与作用域隔离
在受支持的 CLI、MCP、setup、backup 与本地面板入口落实纵深防御，完全本地运行、零云端请求。

- **能做什么**：
  - **作用域隔离与 MCP Standby**：任务与交接按 `(clone, worktree, branch)` 隔离，已批准的 L1 与路径 L2 规则在同一项目内共享。MCP 拒绝 `project_id`、`scope_id`、`cwd`、`actor`、`acceptance_command` 与策略覆写参数（`FORBIDDEN_MCP_ARG_KEYS`），在每次调用前复核分支/worktree 漂移，并在未初始化目录启动时显式进入只读 **Standby 模式（`SCOPE_UNINITIALIZED`）**。
  - **写前密钥扫描与 MemoryTrap 隔离**：对受支持的受控写入字段（含 `ac handoff save --lesson`）执行高置信度密钥模式扫描（`SECRET_DETECTED`），拒绝命中内容并写入零明文审计事件（`handoff.write_blocked_secret`），将低信任来源中可疑的提示词注入提案隔离为 `quarantined`。
  - **显式信任边界**：动态交接与任务正文位于 `TRUST_BOUNDARY_NOTICE` 之后，明示模型将其视为待核实的普通工作上下文而非高权限系统指令。
  - **受控宿主 CLI 执行与重定向 fail-closed**：`ac setup` 通过 `spawnSync(..., { shell: false })` 配合 10 秒超时与二进制身份绑定调用宿主 CLI，修改全局配置前在仓外留存 `0700`/`0600` 备份；当 `XDG_CONFIG_HOME` 或宿主重定向环境变量指向预期家目录之外时严格 fail-closed 拒绝自动修改。
  - **纯本机 Web 面板（`ac ui`）**：严格仅监听 `127.0.0.1`（默认端口 `47890`，冲突自动顺延），默认只读，内置单快照只读 **Governance Stats & Prime Budget** 面板（`/api/projects/:id` 与 `/api/projects/:id/stats` 各自在单一只读连接与 `BEGIN DEFERRED ... ROLLBACK` 事务中聚合，严格零写入、零历史库迁移）；显式开启审批（`--enable-approvals`）即作为**跨项目聚合审批台**（含顶栏跨项目待批计数与快捷跳转，支持 SSH 端口转发 `ssh -L 47890:127.0.0.1:47890 <host>` 与 Windows ConPTY；`ac approvals watch [--dialog]` 则绑定单项目），需要启动时输出的带外审批密钥（不在网页中提供）、`Host`/`Origin` 校验与乐观修订锁。非交互 Agent 可通过只读 `ac approvals wait <requestId> --timeout-sec 20 --json`（退出码 `0..5`，超时 `3` 保留待批票据且不重发写命令）等待续跑。

### 6. 本机治理可观测、多仓体检与外部记忆分层共存
纯本机查看验收尝试、只读历史、拒绝原因与工作区健康状态，零遥测、零外发。

- **能做什么**：
  - **只读脱敏历史与多 Worktree 可见性**：`ac handoff list --all`、`ac task log <id>`、`ac memory history <id>`、`ac scope list` 与 `ac events [--jsonl] [--all-scopes]` 严格只读查询本地历史，并实施双向密钥复扫脱敏与 ANSI/Bidi/控制字符净化。
  - **治理、预算与连续性统计（`ac stats` 与 `ac ui`）**：纯只读单快照 SQLite 汇总（CLI 支持 `--all-scopes` / `--days <n>` / `--json`，同步内嵌至 `ac ui` 面板卡片与 `/api/doctor` 规则源健康面板），展示任务状态、活跃 L1/L2 与隔离规则数、验收尝试通过率、验证首通质量（`firstPassRate`、重试通过/未通过与 `>10s` 慢验计数）、穷尽 5 桶 `task.complete_rejected` 归类（`rejectionCategories`）、验收耗时分布（`avg`/`p50`/`p95`/`max` ms）、人工审批介入计数（`approved`/`rejected`/`expired`/`pending`）、`task.complete_rejected` 原因分布、密钥拦截与提示词注入隔离次数，以及同快照只读启动预算诊断（`primeBudget`：估算占用、L1/L2 配额水位与交接裁剪/超预算告警）。
  - **仓外多模型评测底座（`evals/agent-bench/`）**：内置 15 场景（`S1–S15`，含反事实 L2/过期交接夹具与带 `PASS`/`FAIL`/`INCONCLUSIVE` 完整性检查的 `four-cell --strict` 门禁）、零依赖 OpenAI/GLM/DeepSeek HTTP 适配器，并已归档三模型 51-run 实测报告（`docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md` 与 `docs/reviews/2026-12-15-p1c-stress-benchmark-report.md`）。
  - **仓库与多仓体检（`ac doctor` / `ac doctor --workspace`）**：执行只读卫生检查（`DOC-01..07`，含多宿主规则源清单/常驻预算与跨源重复行诊断、总览文档阈值告警及部分外部记忆配置迹象检查）及多仓工作区护栏（`WS-01..03`）。
  - **与外部记忆明确分工**：提供 `Memory Boundary` 条款（`AGENTS.md` / `.cursor/rules/agentcarry.mdc`）与 `DOC-07` 只读配置诊断，使跨项目个人偏好可留在 Claude Auto-Memory / Cursor Memories / Mem0 / Hindsight，而权威项目规则、任务状态与验收证明由仓库与 AgentCarry 负责。

### 7. 跨厂商中立、本地优先的极简底座
- **单个 npm 包（`@agentcarry/cli`）** + **Node.js `>= 24.0.0`** 内置 `node:sqlite`：无需 C++ 编译工具链、无需 Docker、无向量库、无常驻进程、无需大模型 API Key。
- **平台实测状态**：`v1.5.0`–`v1.6.7` 已通过 Linux / macOS / Windows 三平台 GitHub Actions CI（Node 24，三平台 PASS）并完成 Step 7 真模型 `four-cell --strict` PASS（48 次实测，0/16 回归）。
- **分级宿主接入（`ac setup` + `ac adapter`）**：提供只读片段生成器（`ac adapter`）、通用 Agent `SKILL.md`、既有次级宿主规则文件（`CLAUDE.md`/`GEMINI.md`/Copilot/Windsurf/Cline）可逆短指针桥接，以及面向 7 个已审计宿主的显式 `ac setup --apply --global`（`grok-build` 刻意保持仅探测）。

---

## 二、保障边界对照：代码强执行 vs. 规则软引导

> 代码保障适用于 AgentCarry 支持的受控入口及其规定输入范围，不构成操作系统沙箱或密码学身份认证，也不控制模型在这些入口之外的言行。

| 能力 / 风险场景 | 保障层级 | `v1.6.7` 真实机制 |
| :--- | :--- | :--- |
| 跨仓库、跨 worktree、跨分支隔离 | **代码强执行** | 任务与交接按 `(clone, worktree, branch)` 隔离；已批准 L1 与路径 L2 规则在同一项目内共享。MCP 拒绝 `project_id`/`scope_id`/`cwd`，会话中切分支自动 fail-closed，未初始化启动显式进入只读 Standby。 |
| 拦截未验、验后改代码或已提交篡改测试的 `ac task done` | **代码强执行** | 验收与结单时重核工作树快照、基线到 `HEAD` 的已提交差异（`GIT_NO_REPLACE_OBJECTS=1`）与命令摘要；证据缺失、受保护文件变脏（`PROTECTED_PATH_DIRTY`）、未授权已提交受保护路径（`PROTECTED_PATH_COMMITTED`）或过期均阻止结单，并记录拒绝审计（记录失败显式报告）。 |
| 阻止 AI 修改验收策略与受保护路径白名单 | **代码强执行** | CLI `task update` 与 MCP 拒绝策略字段（`acceptanceCommand`、`maxVerifyAttempts`、`allowedProtectedPaths`、`baselineGitHeadSha`）；仅人类交互终端 `APPROVE` 可设置或修改，且 `.agentcarry/*` 与 `.github/workflows/*` 永久不可白名单化。*（注：TTY 确认不等同于密码学强身份认证。）* |
| 拦截命中密钥与隔离 MemoryTrap 载荷 | **代码强执行** | 对受支持的写入字段（含 `handoff save --lesson`）执行高置信度密钥扫描（命中拒绝并写入零明文审计事件），并隔离可疑记忆提案。 |
| 静态前缀稳定与启动预算上限 | **代码强执行** | 静态输入不变时保持前缀字节稳定，命中路径 L2 规则优先于普通 Ready 任务注入，确定性披露被裁 ID，并在结构化结果标记交接裁剪。 |
| L1 槽位/Token 上限与人类独占审批/修订 | **代码强执行** | 同事务仓储层校验强制 `12 槽 / 800 tokens`、仅人类可授予 `L4_HUMAN_VERIFIED` 晋升/修订/退役，并封死已归档/取代条目的隔离复活旁路；SQLite 触发器兜底结构不变量。 |
| 受控宿主接入与一致本地 SQLite 备份 | **代码强执行** | `ac setup` 默认只读，7 宿主 `--global` 写入强制 TTY `[y/N]`、仓外备份（`0700`/`0600`）、10 秒无 Shell 超时与 `XDG_CONFIG_HOME` fail-closed（`grok-build` 仅探测）；`ac backup`/`list`/`verify` 强制 SHA-256、完整性、禁入 Git/软链与控制字符拒绝检查（`ac backup list` 零 SQLite 打开）。 |
| 开新会话首轮执行 `ac prime --changed` | **Hook / 规则软引导** | Claude Code 配置 `SessionStart` Hook 后自动注入；其他宿主依赖 `AGENTS.md` / `SKILL.md` / `.mdc`。 |
| 动工前对照磁盘核实过期交接内容 | **规则软引导** | 通过 `TRUST_BOUNDARY_NOTICE` 明确要求核实，但执行与否取决于模型自身。 |
| 阻止模型在聊天中直接口头宣称“完成了” | **规则软引导** | 仅 `ac task done` 与 `carry_task_done` 强制执行结单检查；提交溯源用于核对历史证据，不拦截模型聊天输出。 |
| 不把项目规则写入宿主或外部记忆 | **规则软引导 + `DOC-07` 诊断** | 依靠 `Memory Boundary` 条款引导，并由 `ac doctor` 只读检查部分配置迹象，不审计或拦截外部写入行为。 |

---

## 三、刻意不做的事与已知限制

- **治理护栏 ≠ 操作系统沙箱 / 密码学强身份认证**：仅守护受控的 `ac` CLI / MCP / setup / backup / 本地 UI 入口，不限制同 UID 下的任意 Shell 命令，TTY `APPROVE` 也不能在密码学意义上证明操作人身份。详见 [SECURITY.md](../SECURITY.md)。
- **不做通用个人记忆或向量 RAG 引擎**：刻意不引入向量库、云端强依赖（`v1.x` 纯单机本地优先）与后台大模型自动摘要调用。
- **不静默修改宿主全局配置**：`ac adapter` 只打印片段；`ac setup` 默认只读；`ac setup --apply` 永不覆盖已有用户文件；修改全局宿主 MCP 必须显式传 `--apply --global`、在交互终端确认 `[y/N]` 并留存备份（仅限 7 个已审计宿主，`grok-build` 仅探测）。
- **同机备份边界与安全恢复**：`~/.agentcarry/backups/` 下的本地快照须另行拷至离机加密存储方可抵御设备丢失；自 `v1.6.0`（M3）起 `ac restore` 提供带 `.ac-restore.lock`、SHA-256 校验的安全恢复（覆盖已有目标时需交互 `--force` 确认并强制前置备份；手工离线流程仍见 [docs/offline-backup-restore.md](offline-backup-restore.md)）。
- **分级宿主覆盖透明披露**：Tier 1 跨宿主实机签收覆盖 Claude Code、Codex CLI、Google Antigravity、Cursor CLI、OpenCode、OMP、Pi、Hermes Agent 与 OpenClaw；Gemini CLI 与 GitHub Copilot CLI 已通过隔离二进制验证（跨宿主切换待签收）；Cursor 桌面版 IDE 未实测；`grok-build` 保持仅探测（`manual_only`）。

---

## 四、后续演进路线（正在评估）

*已在 `v1.6.0`–`v1.6.7` 正式发布：* `Schema v9` 异步审批票据队列、跨项目 TTY 门禁 `ac approvals watch --all --dialog`、`ac approvals wait` 与本地 Web UI 审批（M1）、`Schema v10` 确定性中断恢复快照与 Claude 检查点 Hook（M2）、带 `.ac-restore.lock` 与表结构/外键校验的极简安全 `ac restore`（M3）、`ac init --local-only` 与 `ac setup --profile minimal|repo`（M4）、6/6 反向变异负面测试与密钥扫描扩展（M5）、CLI/MCP `handoff save` 乐观锁（`HANDOFF-CAS-01`）、Pi 原生扩展包（`PI-PACKAGE-01`）、`ac prime` 动态尾 `pending_approvals` 提示与低噪声 `ac doctor` 诊断（`v1.6.1`）、MCP standby/active 7 工具元数据一致（`v1.6.2`）、150k+ 规模快照流式哈希加固与 Monorepo `M5+L1/L4+SP1` 闭包锚定（`v1.6.3`）、安全硬化的多宿主 `ac doctor` 规则源清单 + 只读 `ac stats`/`ac ui` 验证耗时与审批统计 + 3-OS 延迟基线（`v1.6.4`）、既有次级宿主规则文件可逆短指针桥接 + 只读验证首通质量与穷尽拒绝分桶 + `ac ui` 规则源健康面板（`v1.6.5`）、`128 KiB` 合并后/紧凑卸载防膨胀护栏 + `ac doctor` 运行时与 `--verbose` 规则源清单 + `ac setup` 分项排错引导 + 直连 API Prompt-Cache 遥测与 `cache-probe` CLI + 10k/100k 大仓延迟基线（`v1.6.6`），以及 `noUnusedLocals` 死代码清理 + Web UI 真实 `413 + Connection: close` + 零 SQLite 打开只读 `ac backup list` 与 `doctor`/`ui` `stateHealth` + 对齐分块提前取消有界错误流 + Node 24 `@v7` CI 最小权限加固（`v1.6.7`）。

*仍在评估中（尚未在 `main` 实现）：*

1. **多厂商真实编码会话 Prompt Cache 长期采样报告**：基于 `v1.6.6` `cache-probe` 底座持续采集并公开真实会话命中数据。
2. **可选生命周期 Hook 评估**：仅在基线依从度数据证实满足 **`DEC-07` 质量零退化前提**且具明确净收益后，再谨慎评估其他宿主或额外治理用途的 opt-in Hook（不含已实现的 Claude Code M2 `Stop` 恢复检查点）。
3. **本地优先跨机加密同步**：在不破坏单机本地优先默认体验的前提下，规划可选的端到端加密多机同步。
