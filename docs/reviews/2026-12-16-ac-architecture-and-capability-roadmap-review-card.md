# Pre-Implementation 多视角双盲设计评审书：AgentCarry「1 命令全自动零摩擦初始化」、去复杂度与本机 Dogfooding 先行路线（Codex / DeepSeek / GLM 通用）

> **使用说明**：请将本文件（`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`）分别派发给 **Codex（Cdx）**、**DeepSeek（DS）** 与 **GLM** 执行**独立双盲、严格只读**的开工前设计与路线评审。三方回收后归档至第 3–5 节并完成交叉裁决，再锁定方案开工（遵循 `PROC-01`）。
> **核心产品前提（用户明确拍板）**：**不要过度复杂；AC 的首要功能是自动简化使用者的使用体验。** 初次使用应尽可能由脚本安全、全自动地配置妥当，并优先解决开发者本机多宿主接入与痛点，让本机先用起来进入真实 Dogfooding 验证环。
> **纪律提示**：全程中性工程表述、严禁出现本机用户名或绝对路径；评审期间禁止修改、创建或删除仓库内任何文件。

---

## 0. 当前仓库基线与本机真实痛点快照

- **代码与分支基线**：`main` @ `117416c`（领先 `origin/main` `0e45270` 共 8 笔本地提交，未 `git push`；本机全局 `ac` 仍停留在 `1.4.1`）。
  - `v1.5 M1 + M2`（评测底座排雷 + 首写前 L2 交付闭环 + 分页 + `2A′` 提示）已通过 GLM-5.4 + OpenAI 6 轮双盲代码审计 **`PASS`**（`133/133` 单测、`6/6` evals、`11/11` self-test、`ac doctor` `0/0/0`），尚缺真模型 `four-cell --strict` 门禁与对外发版。
- **本机真实运行 `ac setup` 暴露的体验痛点（实测事实）**：
  1. **已有文件即罢工（`manual_merge_required`）**：只要仓库里已有 `AGENTS.md`、`.claude/settings.local.json`、`.cursor/mcp.json` 或 `.gemini/settings.json`，当前 `ac setup --apply`（`src/adapters/setup.ts:635-855`）一律拒绝合入，要求用户手工复制粘贴。
  2. **全局宿主配置全部推给用户手工做（`manual_only`）**：本机同时装有 5 个已验证宿主（`Codex CLI`、`Google Antigravity`、`OpenCode`、`OMP`、`Pi`），但 `ac setup` 对 `Codex`（`~/.codex/config.toml`）、`Antigravity`（`~/.gemini/antigravity/mcp_config.json`）、`Pi`（`~/.pi/agent/settings.json`）一律标 `manual_only`，而 `OpenCode`（`~/.config/opencode/opencode.json`）与 `OMP` 甚至没有 MCP 自动探测与配置入口；且部分宿主实际配置路径存在版本差异（如 Antigravity CLI 与 Desktop 目录差异、Pi `mcp.json` vs `settings.json`）。
  3. **缺少配完即验与一键回滚**：配完不会自动执行最小冒烟验证给出“✅ 可直接开工”结果，也没有 `ac setup --uninstall` / `--rollback` 一键安全撤销。
  4. **近期规范文档出现“流程过重”反体验苗头**：工作树内未提交的 `docs/project-management-standard.md`（`PROC-02`）等 5 份文档总结了 `oc-new` 建库教训，但要求 7 个根级 `.md` + 项目自写文档检查脚本 + 每次任务手工同步多个快照，对普通用户和默认首次上手体验过重。
- **重点对照源码与文档（只读核验）**：
  - `src/adapters/setup.ts`、`src/adapters/codex-cli.ts`、`src/adapters/claude-code.ts`、`src/adapters/ecosystem-hosts.ts`
  - `src/cli/commands/setup-commands.ts`（或 CLI setup 入口）、`src/core/prime/compiler.ts`、`src/core/prime/export-index.ts`、`src/core/doctor/doctor.ts`、`src/core/db/adapter.ts`
  - `AGENTS.md`、`PROJECT_SUMMARY.md`、`INDEX.md`、`TASKS.md`、`HANDOFF.md`、`SECURITY.md`
  - `docs/project-management-standard.md`、`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`
- **不可违反的硬红线**：
  - `DEC-02`：SQLite 为动态运行态单向事实源，Git Markdown 绝不反向授信，绝不静默覆盖用户手写内容；
  - `DEC-04`：代码强执行治理边界（治理护栏 ≠ OS 沙箱），绝不暴露 `project_id` 给模型自由切项目，高危/全局修改必须有明确预览、写前备份与用户确认（非交互环境绝不静默偷改全局文件）；
  - `DEC-06`：严格保持 `ac prime` 静态前缀 `staticPrefixSha256` 逐字节稳定，零 `project.toml` 破坏性新键；
  - `DEC-07`：Quality-First 质量零退化前提；
  - `NO-02` / `NO-04` / `NO-05` / `NO-06`：单人克制、零重型基础设施、无后台 LLM Observer、无时间衰减自动淘汰、只读导出永不反向导入。

---

## 一、待审 5 大核心议题（按优先级排序）

### 议题 0（首要问题）：如何把初次使用做到「1 命令全自动安全配妥」，且优先打通本机多宿主？

**目标体验**：用户进入任意 Git 仓库，只需运行 **1 条命令**（如交互式 `ac setup`，或非交互显式标志），脚本自动检测仓库与本机宿主、展示清晰变更预览、经用户一次确认后**自动备份 → 无损合入项目与全局宿主配置 → 自动跑通 `ac prime` + `ac doctor` 自检 → 给出绿灯状态**，并配套一键安全回滚/卸载。

**拟定技术方案（供三方严格挑刺与防雷）**：
1. **仓库内已有文件：无损幂等合入（消灭 `manual_merge_required`）**：
   - `AGENTS.md`：使用受控标记块 `<!-- agentcarry:bridge:start --> ... <!-- agentcarry:bridge:end -->` 做幂等追加或原地更新；若已有旧版无标记桥接，清晰识别并安全迁移，**绝不破坏用户原有正文**。
   - 仓库内 JSON 宿主配置（`.claude/settings.local.json`、`.cursor/mcp.json`、`.gemini/settings.json`）：写前自动保存时间戳备份到 `~/.agentcarry/backups/setup/`（**绝不把 `.bak` 留进用户 Git 工作树**），结构化解析后仅精确合入 `agentcarry` 节点（Hook / MCP），保留用户其它所有键；遇到非法 JSON 或 JSONC 注释无法安全保真时 fail-closed 退回人工提示而不损坏原文件。
2. **本机已检测的全局宿主配置：预览 + 一次确认后自动配置（消灭 `manual_only`）**：
   - 保持安全底线：**非交互终端 / 无显式授权时严格只读，绝不静默改全局配置**；在交互终端运行 `ac setup`（或显式 `ac setup --apply --global`）时，一次性列出拟变更的全局文件与备份位置，用户确认一次即可自动完成：
     - **通用 Skill**：`~/.agents/skills/agentcarry/SKILL.md` 自动安装/按标记安全更新（外部软链保持不动）；
     - **JSON 类宿主**（OpenCode `~/.config/opencode/opencode.json`、Antigravity CLI/Desktop 实际 `mcp_config.json`、Pi `~/.pi/agent/mcp.json` 等）：精确探测真实路径，写前备份，仅合入 `agentcarry` MCP 条目；
     - **TOML 类宿主**（Codex `~/.codex/config.toml`）：不破坏原文件格式与注释，采用受控标记段（`# >>> agentcarry:mcp:start` ... `# <<< agentcarry:mcp:end`）安全追加/原地更新 `[mcp_servers.agentcarry]`（若已存在同名自定义表则先检测冲突再决定跳过或提示）。
3. **自动自检 + 一键后悔药**：
   - 配置结束后自动执行只读自检（验证 `ac prime --changed`、`ac doctor` 与合入后的配置语法），直观打印每个宿主的最终状态（`自动就绪` / `仅桥接+Skill` / `需手动`）。
   - 提供 `ac setup --uninstall`（或 `ac setup --rollback <backup-id>`）：按受控标记块移除注入段、或从备份精准恢复，确保退出零残留。
4. **切新分支等日常零摩擦细节**：
   - 当前在已初始化仓库切到新分支后，`ac prime` 会报 `ScopeNotInitializedError` 要求手动再跑 `ac init`。是否应在保持 `ac prime` 严格只读不变量（`mem_dec_readonly_secret`）的前提下，探讨更无感的新分支绑定方式（例如在 `ac setup` / `ac hook` / 显式交互提示里自动处理，还是维持显式绑定）？

**请评审重点挑刺**：
1. 上述「1 命令交互向导 + 写前 `~/.agentcarry/backups/setup/` 备份 + 受控标记块/结构化合并 + `--uninstall`/`--rollback`」是否兼顾了**极致易用**与 **`DEC-04` 安全红线**？最大的技术雷区在哪（JSONC 注释丢失、TOML 重复表头、多宿主配置路径版本漂移、原子写与权限、symlink 防护）？
2. 针对当前主流宿主（Claude Code、Codex CLI、OpenCode、Cursor、Antigravity、OMP、Pi），哪些应当第一批纳入全自动安全写入，哪些因为格式/路径不稳定只做安全探测 + 精准单条命令提示？
3. 交互模式默认行为：运行裸 `ac setup` 时，应该保持「默认只读预览 + 明确提示加 `--apply`」，还是「TTY 下默认进入一步确认的交互向导（按 `N` 即退出不写，非 TTY 默认只读）」？请给出明确裁决与 `origin_why`。

---

### 议题 1：彻底去复杂度——全局 vs 项目级 `AGENTS.md` 分层与砍掉默认文档流程税

**现状问题**：
- 近期在 `oc-new` 建库时起草的 `PROC-02`（`docs/project-management-standard.md`）提出根目录配齐 7 个 `.md`（`AGENTS/README/PROJECT_SUMMARY/INDEX/HANDOFF/TASKS/SECURITY`）+ 自建文档检查脚本 + 每次状态变更同步多个快照；
- 同时，本仓 `AGENTS.md:5-9` 将“必读 4 个 `.md`”排在顶部、`ac prime --changed` 排在末尾第 39 行，容易误导 Agent 跳过 `ac prime` 或把漂移快照当事实源（本仓 `INDEX.md:6` 自身就滞留在 `v1.0.1`）。

**拟定纠偏方案**：
1. **默认零文档流程税**：AC 默认只依赖 `.agentcarry/project.toml` + 轻量 `AGENTS.md` 桥接 + 本地 SQLite，**绝不强制任何新项目或老项目建 7 个根级 `.md`**；`PROC-02` 明确降级为“重度/强治理项目的可选参考实践”，不进 AC 默认路径，也**不新增 `ac onboard` 顶层命令**（全部能力收敛在 `ac setup` 与 `ac doctor`）。
2. **两层 `AGENTS.md` 严格分工**：
   - **全局 `AGENTS.md` & `ac setup` 通用桥接**：**绝不写死**项目内具体 `.md` 文件清单或读序，只写「遵守项目级 `AGENTS.md`；已接入 AC 的仓库先跑 `ac prime --changed`，冲突以 `ac`/磁盘为准」。
   - **项目级 `AGENTS.md`**：只由具体项目自己声明**本仓真实存在**的 `.md`、启动顺序（`ac prime --changed` 先手 → `.md` 按需路由表）以及每个 `.md` 的使用与更新规则。
3. **砍掉或暂缓易造成双写膨胀的功能**：重新裁决 `ac export-docs`、7 文档脚手架模板是否直接砍掉（仅保留现有的 `.agentcarry/PROJECT_INDEX.md` 单向只读投影）。

**请评审重点挑刺**：
1. “全局不写 `.md` 读序、项目级 `AGENTS.md` 唯一声明、默认零 7 文档税”是否是最优解？如何避免项目级 `AGENTS.md` 自己又写得臃肿？
2. `HANDOFF.md` / `TASKS.md` 与 SQLite 双写，以及本仓 `INDEX.md` 与 `PROJECT_SUMMARY.md` 重叠问题，建议怎么最简洁地收口？`ac export-docs` 应该做还是直接砍？

---

### 议题 2：本机先行进入 Dogfooding 验证环的最小实施路线排序

用户明确要求：**先把本机痛点解决好，让开发者本机立刻能顺畅进入真实 Dogfooding 验证环（`DOGFOOD-14D`）**，再用真实使用反馈驱动后续演进。

当前候选工作包：
- **包 A（本机零摩擦一键适配）**：升级 `ac setup`（仓库已有文件无损合入 + 本机已检测全局宿主受控一键配置 + 自检 + 一键回滚/卸载），然后**升级本机全局 `ac` 并在本机跑通全部已装宿主**，立刻开始真实 Dogfooding；
- **包 B（P0 状态安全网）**：`ac backup` / `ac restore`（SQLite WAL 一致性备份与防串库恢复）+ `SECURITY.md` / `CAPABILITIES.md` 威胁模型与不保证事项；
- **包 C（`v1.5` 实测与对外发版）**：真模型 `S12–S15` `four-cell --strict` 门禁 → 更新双语文档 → 发布 `v1.5.0`；
- **包 D（`v1.6` 引擎演进）**：`V16-M3`（`ac memory lint/revise/confirm/retire` + `handoff --lesson`）与 `V16-M4`（只读历史 CLI + `ac scope list` + 未绑定 worktree 可见提示）。

**请评审重点挑刺**：
1. 为了最快、最稳地让开发者本机进入真实 Dogfooding，**包 A / B / C / D 的最优先后顺序是什么？**（特别评估：是否应把 `包 A + 包 B 的最小核心（如 setup 写前备份 & ac backup）` 优先落地并升级本机 `ac`，还是先跑 `包 C` 发 `v1.5.0`？）
2. 本机升级全局 `ac`（从 `1.4.1` 升到含 `v1.5 M2 + 新 setup` 的版本）对 `DOGFOOD-14D` 基线与现有 `state.db`（Schema v8，零迁移）有哪些必须前置的保护动作？

---

### 议题 3：P0 状态备份与恢复（`ac backup` / `ac restore`）最小防雷设计

- 拟提供 `ac backup [--out <path>]`（SQLite WAL 一致性快照 + manifest SHA-256 + `0600` 权限 + **禁止落入 Git 工作树**）与 `ac restore <file> [--dry-run]`（校验 SHA-256 + `integrity_check` + `project_id` 强绑定防串库 + 还原前自动留当前库回滚副本 + 清理 `-wal`/`-shm` + TTY 确认）。
- **请评审重点挑刺**：
  1. Node 24 `node:sqlite` 下 `VACUUM INTO` vs 原生 `backup()` API 在 WAL 并发、路径转义与跨平台上的最优选择？
  2. 活动进程（`ac ui` / `ac mcp`）正持有旧 DB 连接时执行 `ac restore` 的并发安全如何 fail-closed？

---

### 议题 4：`ac doctor` 降噪、MCP 7 工具上限与本仓 Step 0 文档清理

1. **`ac doctor` 降噪边界**：哪些检查适合加入默认 `ac doctor`（如已有根文档与 `docs/` 同名重复、公开文档含本机绝对路径、`PROJECT_INDEX.md` 过期），哪些必须避免以免在普通外部仓库产生噪音误报？
2. **MCP 7 工具上限**：是否继续死守 7 工具上限（检索走 CLI `ac memory search`），砍掉 `TASKS.md:114` 中 `V16-M4` 的第 8 个 MCP 工具 `carry_memory_search`？
3. **本仓 Step 0 干净基线**：动手写代码前，先清理当前 12 个未提交文档（脱敏 1 处本机路径、精简本仓 `AGENTS.md` / `INDEX.md` / `TASKS.md`、将 `PROC-02` 明确标注为可选重规范），分批做本地提交（不 `push`）——还有无遗漏风险？

---

## 二、给评审模型（Codex / DeepSeek / GLM）的严格只读评审指令

### 1. 角色与纪律
你是一名**极度务实、痛恨过度工程、重视首分钟上手体验（DX）与确定性安全边界的资深 CLI 工具架构师**。请对上述议题 0–4 执行**独立、严格只读**的架构与路线评审。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **以仓内真实代码与文档为据**：引用现有逻辑或冲突点时给出精确 `file:line`；未核验到的推断须标明 `ASSUMPTION`。
- **禁止客套与和稀泥**：对每个二选一/三选一问题给出**明确裁决**、**核心依据（`origin_why`）**与**直接建议砍掉的过度设计**。

### 2. 建议只读核验路径（按需查阅）
1. `src/adapters/setup.ts`、`src/adapters/codex-cli.ts`、`src/adapters/claude-code.ts`、`src/adapters/ecosystem-hosts.ts`
2. `src/core/prime/compiler.ts`、`src/core/prime/export-index.ts`、`src/core/doctor/doctor.ts`、`src/core/db/adapter.ts`
3. `AGENTS.md`、`PROJECT_SUMMARY.md`、`INDEX.md`、`TASKS.md`、`HANDOFF.md`
4. `docs/project-management-standard.md`、`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`

### 3. 期望输出格式（中文，紧凑犀利）

1. **总评结论（3–5 句话）**：用「1 命令全自动安全初始化 + 本机先行 Dogfooding」替代重文档流程的方向是否正确？最致命的 1–2 个实现陷阱是什么？
2. **5 大议题明确裁决表**：

| 议题 | 你的明确裁决 | 核心依据（`file:line` 或工程原则） | 建议直接砍掉的过度设计 |
| :--- | :--- | :--- | :--- |
| 议题 0：1 命令全自动 `ac setup` 与多宿主安全合入 | | | |
| 议题 1：`AGENTS.md` 分层与砍掉默认文档流程税 | | | |
| 议题 2：本机先行 Dogfooding 的最小路线排序 | | | |
| 议题 3：`ac backup/restore` 最小安全网与并发防雷 | | | |
| 议题 4：`ac doctor` 降噪、MCP 上限与 Step 0 清理 | | | |

3. **必须提前堵死的高风险陷阱（按 `Blocker` / `High` / `Medium` 分级）**：每条写清「风险点 → 触发场景 → 最小安全解法」（重点覆盖 JSON/JSONC/TOML 合并、回滚、多宿主真实路径、WAL 并发）。
4. **“最快让本机跑起来”的最小高价值实施步骤（Top 3–5 步）**：按先后顺序列出每一步的**唯一目标、最小改动面与确定性验收标准**。
5. **反膨胀负面清单（明确“现在坚决不要做”的 3–5 件事）**。

---

## 三、Codex（Cdx）独立评审原文

# AgentCarry 架构与能力路线评审报告（严格只读）

> 评审对象：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`
> 评审日期：2026-12-16
> 纪律：严格只读核验仓库与文档，未修改、创建、删除仓库内文件，未执行 commit/push。

## 1. 总评结论

方向正确：用「1 命令安全初始化 + 本机多宿主先行 Dogfooding」替代重文档流程，符合单人本地工具的最小可用目标；当前 `ac setup` 的核心缺陷不是能力不足，而是只读预览与全局配置全部推给人工，同时已有文件一律 `manual_merge_required`（`src/adapters/setup.ts:337-356,671-680,757-766`）。最致命的两个实现陷阱是：**多文件配置写入没有事务/回滚日志，部分失败或用户后续编辑会被回滚误覆盖**；以及**宿主真实配置路径已漂移且格式不统一（Pi 用 `mcp.json`、OMP 用 YAML `config.yml`、Antigravity 实际目录不是当前探测路径），按猜测路径自动写会直接损坏宿主配置**。另外，`ac backup/restore` 必须围绕 WAL 并发和 `-wal/-shm` 做 fail-closed，不能简单复制或 rename 文件。

## 2. 五大议题明确裁决表

| 议题 | 明确裁决 | 核心依据（`file:line` 或工程原则） | 建议直接砍掉的过度设计 |
| :--- | :--- | :--- | :--- |
| 议题 0：1 命令全自动 `ac setup` 与多宿主安全合入 | **做，但分两档交付**：仓库内已有 `AGENTS.md`/JSON 配置做无损幂等合入；全局宿主第一批只自动写「JSON 且路径已实证」的 OpenCode、Pi `mcp.json`，Codex TOML 仅在文件不存在或已有受控标记时写入；Antigravity/Gemini/OMP/Hermes/OpenClaw 先安全探测 + 精确命令提示。TTY 下裸 `ac setup` 进入「完整预览 + 一次 `y/N` 确认（默认 N）」向导；非 TTY 默认纯只读，`--apply` 只做仓库级，`--apply --global` 才允许显式全局写入；`--json` 永不交互。`--uninstall/--rollback` 必须做，且回滚仅恢复仍匹配安装后 hash/marker 的文件。 | 现状 `inspectRepoFileState` 只区分 missing/configured/manual_merge（`src/adapters/setup.ts:337-356`），`applySetup` 只用 exclusive 创建、复写路径 `replaceExistingFileUnderRoot` 未被使用（`setup.ts:946-1035`，`path-safety.ts:461,563`）。`ac setup` 目前无 TTY 交互、无 `--global`/回滚（`src/cli/commands/setup-command.ts:13-27,124-195`）。Pi 目标被写成 `~/.pi/agent/settings.json`（`setup.ts:898`），本机实际 MCP 文件是 `~/.pi/agent/mcp.json`；Antigravity 探测 `~/.gemini/antigravity`（`setup.ts:191,879`），本机实际存在 `~/.gemini/antigravity-cli/` 与 `~/.gemini/config/mcp_config.json`；OMP 配置是 `~/.omp/agent/config.yml` YAML；OpenCode 是 `~/.config/opencode/opencode.json` 内的 `mcp` 键；Codex `~/.codex/config.toml` 目前不存在。TTY 安全确认已有可复用模式（`src/cli/shared.ts:64-145`）。 | 砍掉「所有宿主统一自动写」的幻想；砍掉 JSONC 注释保真/漂移解析库；砍掉 YAML 自动改写（OMP）；砍掉 Antigravity/Gemini 未实证路径自动写；砍掉 `--yes` 式静默全局写入。 |
| 议题 1：`AGENTS.md` 分层与砍掉默认文档流程税 | **默认零文档流程税，`PROC-02` 降级为可选重治理参考**。AC 默认只依赖 `.agentcarry/project.toml` + 轻量 `AGENTS.md` 桥接 + SQLite + `.agentcarry/PROJECT_INDEX.md` 单向投影。全局/通用桥接绝不列项目 `.md` 清单；项目级 `AGENTS.md` 是唯一声明项目文档和读序的地方，且必须保持地图级简短。**直接砍掉 `ac export-docs`、7 文档脚手架模板、`ac onboard` 顶层命令**；`HANDOFF.md`/`TASKS.md` 不作为默认双写要求，若项目自己要保留只标为快照且不作为审批证据；本仓 `INDEX.md` 与 `PROJECT_SUMMARY.md` 路由重叠，建议合并保留一个根级入口/地图。 | 现状规范强制 7 个根级文件并要求补齐（`docs/project-management-standard.md:9,40`），还把 `export-docs`/根级导出列为 backlog（`:99`，`docs/ac-onboarding-scenarios.md:58,62`）；风险登记已承认七文档造成膨胀（`docs/ac-adoption-risk-register.md:65`）。本仓 `AGENTS.md:5-9` 将 4 个 `.md` 排在顶部，而 `ac prime --changed` 桥接在 `AGENTS.md:37-44`；`INDEX.md:6` 仍停留在 `v1.0.1`，证明双写快照天然漂移。`ac prime` 静态前缀与信任边界不依赖根级文档（`src/core/prime/compiler.ts:782-829`），`export-index` 已是严格单向只读投影（`src/core/prime/export-index.ts:430-580`）。 | 砍掉 7 文档模板、`ac export-docs`、项目自写文档门禁脚本作为默认要求、根级 `HANDOFF/TASKS/INDEX` 自动同步、`PROJECT_SUMMARY` 与 `INDEX` 双地图、默认 `ac doctor` 的「缺文档/占位符」检查。 |
| 议题 2：本机先行 Dogfooding 的最小路线排序 | **顺序：Step 0 基线清理与状态快照 → 包 A + 包 B 最小核心（`ac backup/restore` 与 setup 写前备份/回滚）→ 升级本机 `ac` 并实测多宿主、立即启动 `DOGFOOD-14D` → 包 C（v1.5 真模型 `four-cell --strict` + 发版）→ 包 D。不要把包 C 发版排在本地 Dogfooding 之前；也不要把完整 `SECURITY/CAPABILITIES` 长文档作为启动阻塞项。** | 当前源码 `package.json:3` 仍是 `1.4.1`，本机全局 `ac` 也是 `1.4.1`，但工作树已含 `v1.5 M1+M2`（`HANDOFF.md:3-4,12,28`）——仅看版本无法区分基线；升级前必须记录 commit/构建摘要并备份 state。本机 state DB 当前 `max(schema_migrations.version)=8`，仓库迁移定义到 version 8（`src/core/db/migrations.ts:538-571`），本次为零迁移升级但仍须备份与只读回放。任务/交接事实源在 SQLite（`src/core/scope/init.ts:77-118`），而打包/发版验证不阻塞本地真实使用。 | 砍掉「先补齐全部风险文档再 Dogfooding」；砍掉先做 `v1.6` M3/M4；砍掉为升级先引入迁移框架或数据同步；砍掉把 `oc-new` 全功能接入作为阻塞门槛。 |
| 议题 3：`ac backup/restore` 最小安全网与并发防雷 | **备份用 `node:sqlite` 的 `backup()` API，不用 `VACUUM INTO`**；备份文件禁止落在 Git 工作树内，目录 `0700`、文件 `0600`，附带 SHA-256/schema/version/project_id manifest，并验证 `integrity_check`。恢复必须：校验 SHA/integrity、强制 `project_id` 与当前 manifest/库一致、先留当前库回滚副本、TTY 确认、临时文件同目录 fsync 后原子替换；**并发 fail-closed**：引入项目级独占维护锁/进程 lease（至少覆盖 `ac restore`、`ac ui`、`ac mcp` 和写路径），有活动进程或 WAL checkpoint 拿不到独占时拒绝恢复，成功后清理 `-wal/-shm`。 | 运行时 Node 26/engines `>=24`（`package.json`），`node:sqlite` 已导出 `backup` 函数；现有 DB 打开会启用 WAL（`src/core/db/node-sqlite-adapter.ts:67-84`），只读 WAL 连接也可能生成 sidecar（`node-sqlite-adapter.ts:11-18`）；`ac ui` 会持有只读/写 DB 连接（`src/ui/server.ts:224-230,381,453,698`），MCP 每次调用重新绑定 scope 但仍有并发窗口（`src/mcp/server.ts:506,535`）。现有路径安全已有原子替换与并发 inode/content 校验可复用（`path-safety.ts:563-675`）。 | 砍掉 `VACUUM INTO` 作为首选；砍掉仓库内 `.bak`、备份目录放项目内、恢复时直接覆盖 `state.db` 不清理 WAL；砍掉「无锁但提示用户别同时运行」；砍掉备份加密/云同步/自动清理策略作为 P0。 |
| 议题 4：`ac doctor` 降噪、MCP 上限与 Step 0 清理 | **默认 `ac doctor` 不加「必须有 7 个根文档」、不加文档占位符/本机绝对路径广撒网检查**；保留已有高置信规则与 `PROJECT_INDEX.md` 过期检查（`DOC-05` 已实现）。本机绝对路径泄漏检查放发布前清单或显式 `--strict`/审计选项，不做外部仓库默认噪音。**死守 MCP 7 工具上限，砍掉 `TASKS.md:114` 的第 8 个 `carry_memory_search`**，检索统一走 CLI `ac memory search`。Step 0 实际有 13 个未提交路径（7 修改 + 6 未跟踪），不是 12；至少 1 处本机绝对路径在 `docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md:16`，同时评审卡本身是未跟踪评审输入，不能无脑和实现一起提交。 | 现有 `runDoctor` 已覆盖 DOC-01..07 且对未初始化仓库只给 info（`src/core/doctor/doctor.ts:253-380,562-583`）；`DOC-06` 已扫描 AGENTS/CLAUDE/HANDOFF/PROJECT_SUMMARY/TASKS 的秘密/死链/膨胀（`doctor.ts:562-660`）。MCP 明确是 7 工具紧凑面（`src/mcp/server.ts:45-50,120-241`）。`TASKS.md:114` 仍是 `V16-M4` 携带 `carry_memory_search`。 | 砍掉默认文档模板/缺失检查、默认绝对路径扫描；砍掉第 8 个 MCP 工具；砍掉为清理文档新建 `ac export-docs` 或文档同步服务；砍掉在 Step 0 中顺手重构全部历史文档。 |

## 3. 必须提前堵死的高风险陷阱

### Blocker

1. **多文件写入半失败 / 回滚误删用户后续修改**
   - 风险点 → 触发场景：setup 连续写 `AGENTS.md`、Claude/Cursor/Pi/OpenCode 配置和全局 Skill，中途某个文件失败、进程被杀，或用户安装后手工改了同一文件；简单整文件备份回滚会覆盖用户新改动。
   - 最小安全解法：写前生成 `~/.agentcarry/backups/setup/<run-id>/manifest.json`，记录每个目标文件 `beforeSha256/afterSha256/createdByAc/注入键或标记段/备份路径`；先写 journal 再逐文件原子写；`--rollback/--uninstall` 先校验当前内容仍等于 `afterSha256` 或受控标记完整，否则跳过并报告冲突，绝不覆盖用户改动。失败时只回滚本次已成功且未被后续修改的文件。

2. **JSON/JSONC 合并非保真导致配置损坏或注释丢失**
   - 风险点 → 触发场景：`.claude/settings.local.json`、`.cursor/mcp.json`、`.gemini/settings.json`、`~/.config/opencode/opencode.json`、`~/.pi/agent/mcp.json` 含注释（JSONC）、尾逗号、非法 JSON、非对象结构或用户已有同名 `agentcarry` 配置；直接 `JSON.parse/stringify` 会丢注释/格式，覆盖已有同名键会静默覆盖用户配置。
   - 最小安全解法：仅接受严格 JSON 且顶层为对象；解析失败或检测到注释/尾逗号一律 fail-closed 退回人工提示；只精确合入目标路径（如 `mcpServers.agentcarry`、`mcp.agentcarry`），若同名键已存在且内容不一致则报告冲突跳过（除非 manifest 证明上次由 ac 写入且当前 hash 匹配）；保留 EOF 换行、EOL/BOM/关键格式，写前备份，写后重新解析校验。

3. **备份/回滚文件中包含宿主凭据**
   - 风险点 → 触发场景：本机宿主配置（如 Pi `mcp.json`）含 API Key/Authorization/env 密钥；setup 备份复制到 `~/.agentcarry/backups/setup/` 后若权限过宽或被纳入 Git/日志，会泄露。
   - 最小安全解法：备份根目录 `0700`、文件 `0600`，路径必须位于 home 下且拒绝落在任何 Git worktree 内；manifest/输出/JSON 摘要只记录路径和 hash，不打印配置内容或密钥；`--rollback` 完成后不自动删除上次备份，提供明确清理方式；doctor 日志对备份路径脱敏。

4. **WAL 活动连接下执行 `restore` 导致串库或丢写**
   - 风险点 → 触发场景：`ac ui`/`ac mcp`/并发 CLI 正打开 WAL 数据库时直接 rename `state.db`，旧连接继续写已 unlink 的旧 inode，或残留 `-wal/-shm` 被新库误读。
   - 最小安全解法：项目级锁/lease 协议覆盖所有 DB 打开入口；`ac restore` 先获取独占维护锁，检测到 `ac ui`/`ac mcp`/活动写者 lease 或 WAL checkpoint 无法独占就 fail-closed；恢复只在拿到锁后清理 `-wal/-shm` 并原子替换，再验证 `integrity_check`；`--dry-run` 明确打印将停止/冲突的进程信息。

### High

5. **TOML 重复表头与格式破坏（Codex `~/.codex/config.toml`）**
   - 风险点 → 触发场景：用户已有 `[mcp_servers.agentcarry]`、`[mcp_servers."agentcarry"]` 或点分键写法，再追加标记段会产生重复表或语义覆盖；文件含多行字符串/注释时末尾追加也可能破坏结构。
   - 最小安全解法：v1 仅在文件不存在时创建受控标记段；已有文件若已有 agentcarry 表则跳过并给精确命令；若未来支持更新，先做严格表头扫描与标记段完整性检查，任何未识别冲突 fail-closed，不做整文件 TOML 重写。

6. **多宿主真实配置路径漂移**
   - 风险点 → 触发场景：按当前 `HOST_PROBES` 和 `manual_only` 路径写会找错文件：Pi 实际是 `~/.pi/agent/mcp.json` 而非 `setup.ts:898` 的 `settings.json`；Antigravity 本机实际存在 `~/.gemini/antigravity-cli/` 与 `~/.gemini/config/mcp_config.json`，不是 `setup.ts:879` 的 `~/.gemini/antigravity/mcp_config.json`；OMP 是 `~/.omp/agent/config.yml` YAML；Codex 当前无 `config.toml`；Gemini CLI 也不等于仓库 `.gemini/settings.json`。
   - 最小安全解法：建立每宿主「探测候选路径 + 格式 + 已实证/未实证」表；只对已实证且存在明确 schema（含 `mcpServers`/`mcp` 顶层对象）的 JSON 文件自动写；其余只读探测并输出精确路径/命令；路径不确定时不创建父目录、不猜默认路径；在输出中明确标注 `verified`/`manual`，不要伪装成功。

7. **全局目录软链、TOCTOU 与权限保留**
   - 风险点 → 触发场景：dotfiles 管理下的配置文件是 symlink，或扫描后/写入前路径被替换；用普通 `writeFileSync` 会逃逸目录或覆盖只读权限。
   - 最小安全解法：全部复用 `path-safety` 的 canonical root/symlink segments 检查，创建用 `publishFileExclusiveUnderRoot`（`path-safety.ts:461`），覆盖已有文件用 `replaceExistingFileUnderRoot`（`:563`）并传 expected dev/ino/sha256；记录并保留原文件 mode；遇到 symlink 目录/目标按 `unsafe_symlink`/manual 处理而不是跟随。

8. **新分支 `ScopeNotInitializedError` 被误做成 `ac prime` 自动写库**
   - 风险点 → 触发场景：`deriveScopeId` 包含 `gitRef`（`src/core/scope/git-scope.ts:258`；同文件 `:258-290` 附近），切新分支后 `resolveBoundScope` 查不到 scope 就报错（`src/core/scope/init.ts:275-289`）；若为顺手在 `ac prime` 内自动注册，会破坏只读不变量并引入并发写库。
   - 最小安全解法：`ac prime` 保持严格只读；v1 维持显式 `ac init`（已幂等）并在 `ac setup` 中确保当前分支 scope，报错文案直接给单条命令；后续如需无感，只在显式写入口/宿主 Hook 中做「manifest 已存在才为当前 worktree+ref 注册 scope」并写审计，不做 prime 隐式写。

9. **v1.5 M1/M2 本地构建与已安装 `ac 1.4.1` 的基线混淆**
   - 风险点 → 触发场景：`package.json:3` 和本机全局 `ac` 都是 `1.4.1`，但源码已有 v1.5 提交；直接覆盖安装后无法凭 `--version` 确认运行的是哪套代码，回滚也无法定位旧二进制。
   - 最小安全解法：升级前记录当前 `which ac`、版本、仓库 commit、构建 digest；本地构建后安装到显式路径并验证新功能标识（或版本 bump 到 `1.5.0` 并清楚标注未发布/本地构建）；同时保留旧全局二进制或可重装版本的回滚路径。

### Medium

10. **Skill 自定义文件覆盖**
    - 风险点 → 触发场景：`~/.agents/skills/agentcarry/SKILL.md` 内容与 bundled 不同（当前 `setup.ts:600-618` 标 `manual_merge_required`），自动更新可能覆盖用户自定义或外部 skill 管理器的软链。
    - 最小安全解法：外部软链保持 `linked` 不碰；只有 manifest 证明上次由 ac 安装且 hash 匹配，或显式 Markdown 标记块才原地更新，否则备份后跳过并提示。

11. **默认 `ac doctor` 对外部仓库产生噪音**
    - 风险点 → 触发场景：普通外部仓库没有 HANDOFF/TASKS 或使用 `CLAUDE.md`+`AGENTS.md` 双入口，若默认报缺失/双入口/路径问题会制造误报，进而让用户忽略 doctor。
    - 最小安全解法：只对已初始化 AC 的仓库或高置信度规则输出 warn/error；文档缺失/占位符/绝对路径检查仅作为 `--strict` 或项目可选检查，不改变现有默认 0/0/0 体验。

12. **Step 0 未提交文档范围与泄漏**
    - 风险点 → 触发场景：实际是 13 个未提交路径（7 modified + 6 untracked），另有评审卡本身未跟踪、审计卡有修改；`cross-project-and-first-handoff-dogfood.md:16` 含本机绝对路径；`AGENTS.md` 仍把 4 个 `.md` 排在 `ac prime` 前（`AGENTS.md:5-9,30-36`），`INDEX.md:6` 仍是旧版本。
    - 最小安全解法：提交前全量扫描未跟踪/修改文档中的绝对路径、凭据、会话 ID；把评审卡与实现/归档文档分提交或保持未跟踪；先修 `AGENTS.md` 读序与 `PROC-02` 可选标注、修 `INDEX.md` 过期或并入 `PROJECT_SUMMARY`；清理 commit 需用户明确授权且不 push。

## 4. 最快让本机跑起来的最小高价值实施步骤（Top 5）

1. **Step 0 干净基线 + 状态快照保护**
   - 唯一目标：在不改变功能的前提下把现有未提交文档安全收口，并保住当前 SQLite 状态。
   - 最小改动面：仅文档脱敏/精简与一次本地提交（经授权）；不改源码。用 `node:sqlite` `backup()` 或等效一致性快照把本机 `state.db` 备份到仓库外 `0600` 文件，记录 schema version 8、commit `117416c`、当前 `ac 1.4.1`。
   - 确定性验收：`git status` 符合预期提交边界；仓库文档不再含本机绝对路径/真实会话 ID；备份文件 `integrity_check` 为 `ok` 且 SHA-256 已记录；旧库可用当前 `ac` 只读打开。

2. **先落最小 `ac backup` / `ac restore` 核心（包 B 最小集）**
   - 唯一目标：提供 P0 后悔药，覆盖下一次 `ac setup` 与升级本地 `ac`。
   - 最小改动面：新增 CLI 子命令与共享 helper；使用 `node:sqlite` `backup()`；强制备份路径不在 Git 仓库内、`0700/0600`、manifest SHA-256/schema/project_id；`restore` 校验 SHA+`integrity_check`+`project_id`，支持 `--dry-run`、TTY 确认、当前库回滚副本、项目级维护锁和 `-wal/-shm` 处理。
   - 确定性验收：在临时项目隔离测试：WAL 下已提交事务被完整备份、跨 `project_id` 恢复被拒绝、损坏/篡改 manifest 被拒绝、活动 lease/`ac ui` 占用时恢复 fail-closed、恢复后 `integrity_check` 通过且旧库回滚副本保留。

3. **升级 `ac setup` 的仓库内无损合入 + 备份/回滚（包 A-1）**
   - 唯一目标：消灭 `AGENTS.md` 与仓库内 JSON 配置的 `manual_merge_required`，且不破坏用户内容。
   - 最小改动面：`AGENTS.md` 受控标记块增量更新；`.claude/settings.local.json`、`.cursor/mcp.json`、`.gemini/settings.json` 严格 JSON 合并；所有写前备份到 `~/.agentcarry/backups/setup/<run-id>/`；复用 `replaceExistingFileUnderRoot` 的 dev/ino/sha 校验和原文件 mode；新增 `--uninstall`/`--rollback` 的 manifest 驱动安全撤销。
   - 确定性验收：已有用户正文/其它 JSON 键逐字节保留；重复执行幂等；非法 JSON/JSONC/同名冲突 fail-closed；软链拒绝；模拟中途失败可回滚且用户安装后手改的文件不会被覆盖；CRLF/EOL 保持。

4. **升级 `ac setup` 的全局宿主第一批 + TTY 一步确认 + 自检（包 A-2）**
   - 唯一目标：本机 5 个已验证宿主中，能安全自动配的先配好，其余诚实降级为精确手动命令。
   - 最小改动面：TTY 下裸 `ac setup` 显示完整计划（含全局文件与备份位置）并做一次默认 N 的 `y/N` 确认；非 TTY 默认只读，`--apply` 仓库级、`--apply --global` 全局显式开关；第一批自动写 OpenCode `opencode.json`（`mcp.agentcarry`）、Pi `~/.pi/agent/mcp.json`（`mcpServers.agentcarry`）、Codex 仅创建/标记 `~/.codex/config.toml`，`SKILL.md` 仅安全更新；修正 Pi/Antigravity 路径探测，OMP/Antigravity/Gemini 先输出 manual 精确命令；配置后自动跑 `ac prime --changed`/`ac doctor`（只读）与 JSON 语法自检并打印每宿主状态。
   - 确定性验收：非 TTY 调用不写任何全局文件；确认选 N 零写入；确认后仅改目标节点/标记段且备份 manifest 完整；重跑幂等；配置后 `ac doctor` 无新增错误；每个宿主显示 `自动就绪`/`仅桥接+Skill`/`需手动` 且与实际一致。

5. **本地升级到含 v1.5 M2 + 新 setup 的构建并启动 Dogfooding；随后再跑包 C 发版**
   - 唯一目标：把本机真实工作流切到新代码，进入 `DOGFOOD-14D`，再用真实反馈收口 v1.5。
   - 最小改动面：先用步骤 2 的备份保护 state；记录当前全局 `ac` 版本/路径与 commit；在仓库 build 后安装/链接本地构建（明确 bump 版本或记录 build digest，解决 `package.json:3` 仍为 1.4.1 的歧义）；先只读跑 `ac prime --changed`、`ac doctor`、`ac task list --all`、`ac handoff show` 验证 schema v8 与旧数据；在真实项目运行新 `ac setup`，再跑真模型 `S12–S15 four-cell --strict` 与发布 v1.5.0（包 C）；最后再立项包 D `V16-M3/M4`。
   - 确定性验收：新构建可运行且与旧版本可区分；备份可恢复；旧任务/交接/证据全部可读、`ac doctor` 0/0/0；本机真实宿主状态截图/JSON 结果记录在 Dogfood 证据中；`four-cell --strict` 通过后再发布。

## 5. 反膨胀负面清单（现在坚决不要做）

1. **不要建 7 文档脚手架、`ac export-docs`、根级模板生成或 `ac onboard` 顶层命令**；AC 默认只保留 `.agentcarry/project.toml`、轻量 `AGENTS.md` 桥接、SQLite 和 `.agentcarry/PROJECT_INDEX.md` 单向投影。`PROC-02` 只保留为可选重治理参考。
2. **不要默认双写 `HANDOFF.md` / `TASKS.md` / `INDEX.md` / `PROJECT_SUMMARY.md`，也不要用 `ac doctor` 默认强迫它们存在或同步**；否则会把流程税重新塞回首分钟体验。单一根地图（建议 `PROJECT_SUMMARY.md`）足够，`INDEX.md` 可合并/退出。
3. **不要加第 8 个 MCP 工具 `carry_memory_search`**；保持 7 工具上限（`src/mcp/server.ts:120-241`），检索统一走 `ac memory search`。
4. **不要自动改写 YAML、未标记 TOML、JSONC、或未经实证的全局宿主路径**；不要为宿主格式引入重型依赖/通用 AST/JSONC 保真库；无法无损安全合并就 fail-closed 输出精确命令。
5. **不要在 `ac prime` 或只读预览中自动注册新分支/写全局配置；不要做「无锁恢复 `state.db`」「仓库内 `.bak`」「一键静默改全局」**；也暂不要做备份加密/云同步/自动清理/完整威胁模型文档这些 P0 之外的事。

---

## 四、DeepSeek（DS）独立评审原文

# AgentCarry 架构与能力路线独立评审

**评审结论：方向通过（PASS with Conditions），建议修订方案后开工。**  
**优先级：本机真实可用 > 状态可恢复 > 对外发布 > 引擎能力扩张。**

评审基线：`main @ 117416c`，2026-12-16，严格只读独立评审。

## 一、总评结论

用「一条命令安全初始化 + 本机先行 Dogfooding」替代重文档流程，方向完全正确。**AC 当前最大的产品风险不是能力不足，而是为了治理复杂度，反而给使用者制造了新的复杂度。**

最致命的两个实现陷阱是：一是把配置文件存在、字符串匹配、配置写入成功误判为宿主真实可用；二是把写前备份误认为具备安全回滚能力，尤其是在用户后续修改配置、SQLite WAL 并发连接仍然存在时。

建议立即收缩产品默认路径，以现有 CLI、桥接、Skill 和只读自检为基础，优先让本机五个宿主真正参与日常开发，不等全部宿主原生 MCP 自动配置完成，不等 `v1.5.0` 正式发布。

---

## 二、只读核验发现：评审卡基线需要纠正的事项

| 核验项 | 实际发现 | 对方案的影响 |
|---|---|---|
| 工作树规模 | 当前是 **13 个文档变更**，7 个已跟踪修改、6 个未跟踪文件，包含评审卡本身 | Step 0 按实际清单审查，不能按旧的 12 个文件操作 |
| 新分支绑定 | `src/adapters/setup.ts:546-578` 已有未绑定 scope 的初始化计划 | 无须新增自动绑定机制 |
| 索引漂移 | `src/core/doctor/doctor.ts:318-340` 已实现 `DOC-05` | 无须重复建设 |
| 配置识别 | `src/adapters/setup.ts:644,703,744-745` 存在正则字符串识别 | 不仅要解决无法合入，还要解决错误判定已配置 |
| 全局写入 | `src/cli/commands/setup-command.ts:22-23,171` 已默认包含通用 Skill 安装 | 现有 `--apply` 并非严格的项目级写入 |
| SQLite 实现 | 实际适配器为 `src/core/db/node-sqlite-adapter.ts:60-77` | 备份设计应基于真实适配器 |
| 本地版本辨识 | `package.json:3` 仍为 `1.4.1` | 新旧构建不能仅靠版本号区分 |
| MCP 工具数量 | `src/mcp/server.ts:120-241` 实际为 7 个 | 保持现有边界 |

只读启动核验结果：

```text
HEAD: 117416c
Branch: main...origin/main [领先 8]
Tracked modified: 7
Untracked: 6
ac prime --changed: exit 0
Verified L1: mem_dec_readonly_secret
```

**ASSUMPTION：** 本机五个宿主的当前安装版本、实际生效配置路径与各自 MCP 兼容性，以评审卡提供的现场记录为输入；本次未读取个人宿主配置或执行宿主启动测试。

---

## 三、5 大议题明确裁决表

| 议题 | 明确裁决 | 核心依据（origin_why） | 直接砍掉 |
|---|---|---|---|
| **0：一命令安全 setup** | **TTY 默认一次确认向导；非 TTY 默认只读。** 支持受控合入、自动备份、自检和冲突安全回滚 | `src/adapters/setup.ts:946-1069` 当前逐项执行，缺少完整事务恢复；`SECURITY.md:5-7` 明确治理边界 | 全宿主强制原生 MCP、盲目覆盖、默认自动执行未知宿主 |
| **1：文档流程税** | **默认零七文档要求。** 全局只放通用原则，项目声明自身路由，SQLite 独占动态事实源 | `AGENTS.md:5-9,30-39` 与 `INDEX.md:6` 已暴露顺序冲突和快照腐烂 | `ac onboard`、`ac export-docs`、默认七文档脚手架、自建检查脚本要求 |
| **2：本机 Dogfooding** | **A + B 最小核心 → 本机升级并启动真实观察 → B 剩余项 → C → D** | `TASKS.md:108`；`HANDOFF.md:36,49`。发布门禁不应阻塞本机验证 | 等正式发版才自用、等待所有宿主达到同等集成深度 |
| **3：备份恢复** | **首选 Node 原生 `backup()`；恢复必须取得项目数据库独占维护权** | `src/core/db/node-sqlite-adapter.ts:60-77`；`src/core/scope/init.ts:77-85` | 裸复制活动数据库、在线强制覆盖、盲删 WAL、自动跨项目恢复 |
| **4：doctor / MCP / Step 0** | **默认诊断只检查高置信问题；守住 7 工具；先清理文档基线** | `src/core/doctor/doctor.ts:318-340,512-596`；`src/mcp/server.ts:120-241` | 第八个 MCP 工具、通用文档审计平台、默认扫描整个仓库 |

---

## 四、各议题详细裁决

### 议题 0：如何实现真正的一命令安全初始化

#### 0.1 交互模式：选择 TTY 一次确认向导

**明确裁决：裸 `ac setup` 在交互终端直接进入向导。**

建议目标体验如下，属于拟议设计，并非当前已有功能：

```text
$ ac setup

✓ Git 仓库已识别
✓ 已检测到 5 个宿主

项目配置
  + 初始化当前分支
  ~ AGENTS.md                    追加受控桥接

用户配置
  = AgentCarry Skill             已安装
  ~ Codex CLI                    添加 MCP 配置
  ~ OpenCode                     添加 MCP 配置
  - Antigravity                  配置路径待确认
  = OMP                          CLI + Skill
  = Pi                           CLI + Skill

所有已有文件将在写入前自动备份。

应用以上变更？[y/N]
```

完成后：

```text
✓ 项目绑定正常
✓ Prime 正常
✓ Doctor 无阻断问题

宿主就绪：2
基础接入：2
需要处理：1

回滚：ac setup --rollback <backup-id>
```

**origin_why：** 已经决定执行初始化的用户，不应被强制执行两次命令才能完成同一件事。一次完整预览、一次明确确认，足以覆盖普通初始化场景。

但必须严格区分授权范围：

| 调用方式 | 建议行为 |
|---|---|
| `ac setup`，TTY | 预览全部计划，一次明确确认，默认 N |
| `ac setup`，非 TTY | 严格只读 |
| `ac setup --json` | 默认只读，供自动化检查 |
| `ac setup --apply` | 仅授权项目级变更 |
| `ac setup --apply --global` | 显式授权全局范围；高风险配置仍须匹配已批准计划 |
| `ac setup --rollback <id>` | 展示恢复范围，进行冲突检测和确认 |

**特别注意：** 将 Skill 从现有默认 `--apply` 范围迁移到全局授权范围属于行为兼容性变化，必须明确说明并补回归测试，不能静默改变现有自动化契约。

#### 0.2 宿主支持：按安全确定性分级，而非按知名度分级

| 宿主 | 第一批裁决 | 自动化边界 |
|---|---|---|
| **Codex CLI** | **P0 自动合入** | TOML 语义检查通过后，写受控 MCP 段 |
| **OpenCode** | **P0 优先适配** | 确认实际生效路径及配置结构后，精确合入；不确定时桥接 + Skill |
| **Claude Code** | **P0 项目级自动合入** | 精确追加 SessionStart Hook，保留已有 Hook 顺序及内容 |
| **Cursor** | **P0 项目级自动合入** | 精确合入 MCP 节点；既有自定义规则不覆盖 |
| **Antigravity** | **P0 基础接入，条件式自动合入** | 仅在 CLI/Desktop 配置归属唯一且已验证时写入 |
| **OMP** | **P0 基础接入** | CLI + AGENTS + Skill，原生 MCP 配置暂缓 |
| **Pi** | **P0 基础接入** | CLI + AGENTS + Skill，配置入口未经实际版本核验时不写 |

仓内依据：

- `src/adapters/codex-cli.ts:53-59` 已具备 TOML 片段生成基础。
- `src/adapters/claude-code.ts:121-129` 已具备 SessionStart Hook 结构。
- `src/adapters/ecosystem-hosts.ts:49-55,88-94` 已具备 Cursor、Antigravity 的 MCP 片段生成基础。
- `src/adapters/setup.ts:861-899` 当前全局宿主主要依赖人工操作。
- `src/adapters/index.ts:42,59,76,93,110` 已保存部分真实宿主能力验证记录。

**关键裁决：本机五宿主跑起来，不等于五宿主全部完成原生 MCP 自动写入。**

最先应实现的是五宿主都能正确获取项目上下文、领取任务、执行验证及完成交接。原生 MCP 是进一步减少操作成本的手段。

#### 0.3 必须重新定义“配置成功”

当前检测方式存在两个明显缺口：

1. `src/adapters/setup.ts:297-328` 使用可执行文件、用户目录或仓库标记探测宿主。存在标记不代表宿主仍然有效。
2. `src/adapters/setup.ts:703,744-745` 使用关键词判断配置是否存在。注释、旧配置、禁用节点均可能形成假阳性。

建议强制分层：

| 状态 | 必须满足 |
|---|---|
| 已检测 | 找到安装或配置线索 |
| 已配置 | 配置结构可解析，目标节点内容、命令及参数正确 |
| 基础可用 | CLI 能成功获取当前项目作用域的 Prime |
| 宿主已验证 | 真实宿主完成预期的 MCP 调用或 Hook 注入测试 |
| 需处理 | 存在冲突、格式不支持、路径歧义或验证失败 |

**禁止把“写入成功”打印为“宿主已验证”。**

尤其要注意 `src/mcp/server.ts:43-46` 的作用域绑定设计。全局 MCP 即使成功启动，如果启动目录错误，仍可能绑定错误项目，甚至长期复用旧工作目录。

因此，原生 MCP 的真正验收必须包含两个不同仓库的冷启动隔离测试。

#### 0.4 新分支：维持显式绑定，但消除寻找命令的成本

**选择：Prime 严格只读，Setup 负责绑定，Hook 只提示。**

现有实现已经具备基础：

- `src/core/scope/init.ts:259-290`：根据 clone、worktree、ref 解析作用域，未注册则拒绝。
- `src/adapters/setup.ts:546-578`：已规划绑定当前分支的初始化动作。
- `src/core/prime/compiler.ts:1237-1273`：只读编译入口。

只需要改善提示：

```text
当前分支尚未接入 AgentCarry。
运行 ac setup 即可绑定当前分支。
```

不允许：

- Prime 顺便执行初始化。
- Hook 静默注册新分支。
- 自动复制其他分支的任务、规则或交接。
- 提供自由指定项目身份的模型参数。

---

### 议题 1：彻底砍掉默认文档流程税

#### 1.1 默认接入模型

建议把普通项目接入缩至三个组成部分：

```text
项目内
├── AGENTS.md                  轻量桥接
└── .agentcarry/
    └── project.toml           项目身份与配置

项目外
└── SQLite                     动态任务、交接、规则及验证证据
```

现有 README、安全说明等由项目自身决定。

**不要求新增任何其他根级文档。**

对于大型存量项目，即使已有复杂文档体系，也不要求迁移目录结构、统一命名或重写既有规范。

#### 1.2 全局与项目级 AGENTS.md 分层

| 层级 | 应负责 | 不应负责 |
|---|---|---|
| 全局 AGENTS | 通用权限、安全、项目接管原则 | 写死每个项目具体文档名称及顺序 |
| AC 通用桥接 | Prime、作用域隔离、验证、交接、信任边界 | 具体项目的文档维护流程 |
| 项目 AGENTS | 本仓红线、真实入口、按需阅读路由 | 动态进度、历史流水账、重复 AC 产品说明 |
| SQLite | 当前状态、任务、交接、验证证据 | 长篇架构说明 |
| Git 文档 | 稳定设计、决策、使用说明、历史证据 | 动态状态第二事实源 |

当前仓库 `AGENTS.md:5-9` 先要求读取多个文档，而真正的 Prime 入口在 `AGENTS.md:39`，应当调整为：

> 遵守项目规则 → 已接入则先 Prime → 根据任务按需查阅项目文档。

项目 AGENTS 建议设置**软预算**，例如 60–100 行以内。超出时优先拆出长篇背景，但不能为了缩短篇幅删除必要规则，继续遵守 `DEC-07`。

#### 1.3 本仓文档收口方案

| 文件 | 裁决 |
|---|---|
| `AGENTS.md` | 保留，精简为启动顺序、硬红线、文档路由 |
| `PROJECT_SUMMARY.md` | 保留，作为唯一长期项目地图 |
| `INDEX.md` | 降为极简导航入口，不再描述当前版本和研发阶段 |
| `HANDOFF.md` | 取消每次交接强制双写，降为阶段性人工快照或入口指针 |
| `TASKS.md` | 保留路线图、需求及验收设计，不再同步每次任务状态变化 |
| `.agentcarry/PROJECT_INDEX.md` | 保留现有单向只读投影，不强制所有项目启用 |
| `SECURITY.md` | 保留，补充威胁模型及不保证事项 |
| `docs/project-management-standard.md` | 明确改为可选的强治理实践 |

`INDEX.md:6` 仍停留在旧版本阶段，已经是双写腐烂的直接实证。

`docs/project-management-standard.md:29,63-84,135` 将多个快照同步引入日常状态变化流程，会使 AC 自己成为额外维护负担。

#### 1.4 `ac export-docs`：直接砍掉

**裁决：不做，也不作为近期 backlog 保留。**

理由：

- 解决了不应该被强制存在的需求。
- 增加新的文件所有权与冲突处理问题。
- 引入更多失效快照。
- 与 `PROJECT_SUMMARY.md:27` 的 `NO-06` 存在方向冲突。

另有一个容易遗漏的实现风险：`src/core/prime/compiler.ts:62-71,470-477` 已将部分根文档路径纳入静态路由。

因此本仓 Step 0 应优先精简内容、保留既有路由文件，不应立即删除或重命名这些文件。必须验证相同输入条件下 `staticPrefixSha256` 不变。

---

### 议题 2：最快进入本机真实 Dogfooding

#### 2.1 唯一推荐顺序

```text
Step 0 文档减负与基线清理
             ↓
A 最小安全初始化 + B 最小备份恢复能力
             ↓
本机候选版本升级
             ↓
五宿主真实 Dogfooding 开始
             ↓
B 剩余状态安全能力
             ↓
C 真模型门禁与正式发布
             ↓
D v1.6 引擎演进
```

**明确反对先完成 C 再开始本机 Dogfooding。**

真模型评测解决的是质量回归和对外发布可信度，不会替代开发者每天真实使用 AC 所暴露的安装、切换、交接和操作摩擦问题。

但 `HANDOFF.md:49` 所规定的真实 `four-cell --strict` 门禁必须继续作为正式发布条件，不能因为本机优先而取消。

#### 2.2 B 最小核心到底包含什么

本机升级前必须完成：

- Setup 涉及的已有文件完整备份。
- SQLite 一致性快照。
- 快照完整性和身份校验。
- 在隔离测试环境完成一次恢复演练。
- 旧版 CLI 可重新启用。
- 明确的停止服务与恢复操作说明。

**不必等完整用户级恢复向导、复杂迁移框架、自动保留策略全部开发完毕。**

#### 2.3 保护 `DOGFOOD-14D` 的实验有效性

`TASKS.md:108` 已明确：

- 前 5 天纯基线。
- 后 9 天根据数据验证 MCP 回执提示。
- 记录 `primed / closed / fixups / drift`。
- 失败会话必须计入分母。

本机升级意味着实验条件变化，不能把不同构建的使用数据混为同一基线。

建议分为三个阶段：

| 阶段 | 内容 |
|---|---|
| 历史基线 | 封存现有 `1.4.1` 样本，保留原始统计口径 |
| D0 接入校准 | 安装候选版本、修复宿主配置、完成冒烟测试，不计入正式观察 |
| D1–D14 | 固定候选构建，重新开始连续 5+9 天真实观察 |

如旧版基线已经满足原定观察要求，可保留为独立对照组，但不得拼接形成伪连续样本。

每条样本最少记录：

```text
日期 / 构建标识 / 宿主及版本 / 接入模式
primed / closed / fixups / drift / 失败原因
```

不新增后台观察器，不采集完整会话，不引入额外遥测服务。

#### 2.4 本机升级前的六个硬条件

1. 保存旧版可执行构建及其可恢复来源。
2. 记录候选构建提交和构建摘要，不能只看 `package.json:3` 的版本号。
3. 备份所有实际受影响项目数据库及配置。
4. 对照 `src/core/db/migrations.ts:21` 核验 Schema v8，禁止隐式迁移。
5. 检查升级前后任务、交接、规则、作用域和已有验证记录的可读性。
6. 重新运行已有确定性回归，确认旧版回退后仍能读取对应状态。

**Schema 版本相同不等于业务语义一定兼容。** 必须通过真实读取与隔离恢复验证。

---

### 议题 3：P0 状态备份与恢复

#### 3.1 明确选择 Node 原生 `backup()`

已核对 Node 24 官方 `node:sqlite` 与 SQLite 官方文档。

| 维度 | 原生 `backup()` | `VACUUM INTO` |
|---|---|---|
| 一致性快照 | 支持 | 支持 |
| 活动数据库备份 | 支持，其他连接写入可能导致备份重新开始 | 支持一致性快照 |
| 路径处理 | 原生路径参数，避免拼接 SQL | 文件名属于 SQL 表达式，必须安全绑定 |
| 高并发 | 需要处理重启、超时及饥饿 | 需要处理完整重建成本 |
| 空间压缩 | 非主要目的 | 更适合压缩及重整 |
| 产品默认选择 | **采用** | 暂不提供第二条默认实现 |

参考：

- [Node.js 24 — sqlite.backup()](https://nodejs.org/docs/latest-v24.x/api/sqlite.html#sqlitebackupsourceDb-path-options)
- [SQLite — Online Backup API](https://www.sqlite.org/backup.html)
- [SQLite — VACUUM INTO](https://www.sqlite.org/lang_vacuum.html#vacuuminto)

**必须注意：原生 `backup()` 对已存在的目标文件可能覆盖。** 因此不能直接把任意用户提供的 `--out` 交给备份 API。

最小安全流程：

```text
解析当前绑定项目
→ 校验输出目标及所有父目录
→ 创建独立受限临时目录
→ 生成一致性快照
→ 关闭快照连接
→ integrity_check + 身份核验
→ 计算 SHA-256 并生成 manifest
→ 安全发布最终备份
```

备份目录建议权限 `0700`、备份文件 `0600`，其他平台使用等价访问控制。

备份必须禁止进入任意 Git 工作树，而不仅是当前项目目录。

#### 3.2 备份是项目数据库级，不是当前分支级

`src/core/scope/init.ts:81-85,138-191` 表明数据库由项目身份定位，内部另行登记作用域。

因此：

> 恢复一个项目数据库，可能同时回退该项目的多个分支和 worktree 状态。

恢复预览必须明确列出影响范围，不能让用户误以为只是恢复当前分支。

建议 manifest 最少包含：

- 备份格式版本。
- AC 构建标识。
- Schema 版本。
- 项目身份及数据库内部身份摘要。
- 涉及的 scope 数量。
- 创建时间。
- 数据库文件大小与 SHA-256。

**SHA-256 只能证明内容一致性，不能单独证明备份来源可信。** 用户提供的备份文件和 manifest 可以同时被替换。

#### 3.3 恢复并发：无法证明独占就拒绝恢复

**这是本次最高等级的数据安全 Blocker。**

仅仅执行 SQLite 独占事务、检查 PID 或判断是否存在 WAL 文件，都不足以证明所有旧连接已经退出。

建议建立轻量的项目数据库维护锁：

- 所有 AC 数据库访问入口遵守同一锁协议。
- 普通数据库访问取得共享使用权。
- 恢复取得独占维护权。
- 维护期间禁止新连接进入。
- 无法取得独占权时直接拒绝。
- 旧版客户端不支持锁协议时，必须先停止相关进程并验证离线条件；无法证明则拒绝自动替换。

完整恢复顺序：

```text
只读校验备份
→ 校验内部项目身份、Schema、完整性
→ TTY 明确确认
→ 取得独占维护权
→ 确认旧连接退出
→ 为现库生成一致性回滚副本
→ 安全完成 WAL 收敛及连接关闭
→ 替换数据库
→ 验证重新打开、作用域、关键数据
→ 成功后释放维护锁
```

禁止先删除 `-wal`、`-shm` 再尝试恢复。

`src/core/db/node-sqlite-adapter.ts:14-16` 已明确提示：即使只读连接，SQLite WAL 协议仍可能涉及临时 sidecar 文件。

这也是为什么不能凭“所有进程都使用只读模式”判断可以安全替换数据库。

参考：[SQLite — WAL 持久化与并发说明](https://www.sqlite.org/wal.html)。

---

### 议题 4：Doctor、MCP 上限与 Step 0

#### 4.1 Doctor 默认只做高置信、可操作诊断

| 检查项 | 默认裁决 | 严重级别 |
|---|---|---|
| 已绑定项目数据库不可读取 | 保留 | Error |
| 项目身份或作用域不匹配 | 保留 | Error |
| 已生成索引被手工篡改或目标不安全 | 保留现有 `DOC-05` | Error |
| 已生成索引过期 | 保留现有 `DOC-05` | Warn |
| 未生成可选索引 | 不提示 | — |
| AC 受控标记块损坏或重复 | 新增 | Error / Warn |
| 明确声明的项目入口不存在 | 保留或精确补充 | Warn |
| 根目录与 `docs/` 存在同名文件 | 默认不检查 | 可选 |
| 公开文档包含疑似本机路径 | 项目显式检查 | 可选 |
| 缺少七个根文档 | 永不进入默认检查 | — |
| 缺少自建文档检查脚本 | 永不进入默认检查 | — |

依据：

- `src/core/doctor/doctor.ts:318-340` 已区分过期与冲突。
- `src/core/prime/export-index.ts:723,768-810` 已区分缺失和过期状态。
- `src/core/doctor/doctor.ts:512-596` 已覆盖部分文档重复与膨胀诊断。

**默认 Doctor 的验收目标应是普通外部项目无需理解 AC 内部管理方法，就能正常通过检查。**

#### 4.2 MCP：继续守住 7 个工具

**裁决：砍掉 `TASKS.md:114` 中的 `carry_memory_search`。**

当前七个工具已经覆盖核心闭环：

1. `carry_prime`
2. `carry_handoff_show`
3. `carry_handoff_save`
4. `carry_task_list`
5. `carry_task_claim`
6. `carry_task_done`
7. `carry_memory_propose`

源码依据：`src/mcp/server.ts:120-241`。

历史检索继续走 CLI `ac memory search`。

只有真实 Dogfooding 证明以下条件成立，才重新评估：

- 多个宿主持续存在需要检索但无法使用 CLI 的场景。
- 缺少检索工具造成可复现的任务失败或明显额外操作。
- 新增工具不会降低选择准确性、扩大作用域风险或破坏 Token 预算。

七工具上限是当前产品约束，不是永恒数学定律。但现阶段没有足够证据支付第八个工具的成本。

#### 4.3 Step 0：必须先清理，但不能把清理变成新项目

本次核验发现：

- `docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md:16` 同一行包含两处个人目录路径。
- `docs/reviews/2026-12-15-v15-m1-m2-code-audit-review-card.md:111,144` 另有临时路径引用，应检查其是否符合公开归档要求。
- `HANDOFF.md:5` 的工作树描述已经落后于实际状态。
- `INDEX.md:6` 的版本阶段已经过时。
- `TASKS.md:114-118`、`docs/ac-onboarding-scenarios.md:58-62` 仍包含本次建议否决的产品方向。
- `PROJECT_SUMMARY.md:29` 与 `AGENTS.md:30-34` 仍把 `PROC-02` 表述为默认强制规范。

建议后续取得授权后按三个职责批次处理：

| 批次 | 内容 |
|---|---|
| 1 | 历史审计与真实 Dogfooding 记录脱敏、证据边界说明 |
| 2 | `PROC-02` 可选化、AGENTS 精简、地图与路线图纠偏 |
| 3 | 事实源核对、只读投影同步及交接基线 |

历史审查卡保留原始讨论及裁决痕迹，不能为了统一新方向而重写历史结论。

---

## 五、必须提前堵死的高风险陷阱

### Blocker：未解决不得开启对应自动写入能力

| 风险点 | 触发场景 | 最小安全解法 |
|---|---|---|
| **B1：配置写入越界** | 目标文件或父目录存在软链，预览后路径被调换 | 校验完整路径链、文件类型、身份与写前摘要；不支持安全替换时拒绝 |
| **B2：全局 MCP 串项目** | 宿主从错误目录启动或复用前一个项目的 MCP 进程 | 验证实际启动目录及作用域；两个独立仓库冷启动隔离测试 |
| **B3：回滚覆盖用户新修改** | Setup 后用户修改了宿主配置，再执行回滚 | 保存修改前后摘要；当前内容不匹配时仅逆向移除受控变更，无法证明安全则拒绝 |
| **B4：活动数据库被替换** | UI、MCP、其他 CLI 或旧版客户端仍持有连接 | 项目级独占维护协议；无法证明离线即拒绝 |
| **B5：WAL 数据丢失** | 直接复制主数据库文件或提前删除 WAL | 使用一致性备份，完成连接收敛和恢复验证 |
| **B6：授权计划发生变化** | 用户确认后重新探测出不同文件、不同宿主或不同内容 | 确认绑定不可变计划；变化即失效，重新预览 |
| **B7：配置备份泄密** | 全局宿主文件含令牌、认证信息，备份或预览进入日志 | 仓外私有备份、权限限制、预览仅显示脱敏结构差异，不记录原文 |

配置备份不可避免可能包含已有敏感内容。若现有安全政策禁止此类明文副本，应优先采用受保护存储；无法满足时拒绝自动修改该文件，不能通过跳过备份绕过限制。

### High：第一批实现必须覆盖

| 风险点 | 触发场景 | 最小安全解法 |
|---|---|---|
| **H1：JSONC 注释丢失** | 直接解析后整体序列化 | 仅支持能保真修改的输入；注释、尾逗号等未支持情形明确降级 |
| **H2：JSON 重复键** | 同一配置存在重复 MCP 节点 | 写前检测重复键及结构歧义，拒绝合入 |
| **H3：TOML 重复定义** | 同名表、点键、引号键或内联表已定义 | 语义解析确认无冲突，再添加受控段；无法判断则不写 |
| **H4：旧版桥接误识别** | 用户正文包含 AC 说明或已修改旧模板 | 仅迁移完整、已知版本模板；自定义内容保留并提示 |
| **H5：Claude Hook 重复或覆盖** | 原有 SessionStart 已包含其他命令 | 精确识别命令及参数，保留数组顺序，不替换整个 Hook |
| **H6：初始化半成功** | 项目初始化失败，但后续全局配置仍继续执行 | 增加依赖失败短路及持久化恢复记录；现有风险见 `src/adapters/setup.ts:993-1051` |
| **H7：跨平台原子替换失效** | 权限、ACL、文件占用或跨文件系统替换 | 同目录安全暂存、保留权限、平台专门验证；失败保留原文件 |
| **H8：卸载误删共享配置** | 多个项目共用全局 Skill 或 MCP 配置 | 项目退出与全局卸载分开，不能因单个项目退出删除共享能力 |
| **H9：备份持续重启** | 其他连接频繁写入导致备份无法及时完成 | 有界超时和明确失败状态，不发布不完整备份 |
| **H10：构建污染实验基线** | 同一版本号对应不同源码或多个宿主使用不同 CLI | 构建摘要、实际解析到的可执行文件及宿主版本纳入样本 |

### Medium：避免演化成长期维护债务

| 风险点 | 触发场景 | 最小安全解法 |
|---|---|---|
| 标记块膨胀 | 多次执行 Setup 或模板升级 | 唯一受控块、版本识别、重复执行零差异 |
| 宿主误探测 | 已卸载宿主留下配置目录 | 区分安装线索与有效运行证据 |
| Doctor 噪音 | 扫描普通项目大量历史 Markdown | 仅检查 AC 管辖目标及项目明确声明的入口 |
| 备份无限增长 | 每次无变化 Setup 都生成备份 | 无变化不写入、不备份；提供明确保留策略 |
| 静态前缀漂移 | 精简文档时删除静态路由文件 | 固定夹具逐字节对比静态前缀 |
| 全局配置路径漂移 | 宿主升级改变目录或配置优先级 | 版本化探测与路径歧义降级，不猜测写入目标 |

---

## 六、最快让本机跑起来：Top 5 最小实施步骤

### Step 0：清理开工基线

**唯一目标：消除文档与产品方向冲突。**

最小改动面：

- 当前 13 个文档变更。
- 精简 `AGENTS.md`、`INDEX.md`、`TASKS.md`。
- `PROC-02` 降级为可选。
- 脱敏并核对历史记录。

确定性验收：

- [ ] 变更清单逐项核对。
- [ ] 公开材料不含真实个人目录及会话标识。
- [ ] 没有默认七文档要求。
- [ ] Prime 先手与事实源规则一致。
- [ ] 相同输入的静态前缀摘要保持不变。
- [ ] 经授权完成分职责本地提交，形成干净基线。

### Step 1：建立最小可恢复安全网

**唯一目标：即使候选版本失败，也能恢复当前现场。**

最小改动面：

- SQLite 一致性快照。
- 备份完整性、身份校验。
- Setup 配置备份与回滚记录。
- 补充现有 `SECURITY.md`。

确定性验收：

- [ ] 活动 WAL 数据进入快照。
- [ ] 损坏快照、错误项目、错误 Schema 被拒绝。
- [ ] 隔离恢复后任务、规则、交接及作用域一致。
- [ ] 配置回滚不会覆盖用户后续修改。
- [ ] 无法取得独占权时拒绝恢复。

### Step 2：完成 Setup 最小闭环

**唯一目标：普通用户用一条命令安全接入。**

最小改动面：

- `src/adapters/setup.ts`
- `src/cli/commands/setup-command.ts`
- 现有宿主配置生成器。
- 少量共享的安全合并与恢复逻辑。

确定性验收：

- [ ] 新仓、已有 AGENTS 的旧仓均可接入。
- [ ] TTY 拒绝确认时零写入。
- [ ] 非 TTY 默认零写入。
- [ ] 第二次运行无文件差异、无重复节点。
- [ ] 软链、重复键、未知 JSONC、冲突 TOML 均安全拒绝。
- [ ] 中途失败可以准确恢复或报告剩余变更。
- [ ] Setup 自动完成 Prime、Doctor 和配置结构检查。
- [ ] `project.toml` 零新增破坏性键。

### Step 3：升级本机候选版本，完成五宿主验收

**唯一目标：让真实开发工作能够开始切换宿主。**

优先顺序：

```text
OpenCode → Codex CLI → Antigravity → OMP → Pi
```

前两个作为日常主力路径优先跑通，后三个至少达到真实基础接入。

每个宿主必须完成：

- [ ] 冷启动获取正确项目上下文。
- [ ] 命中指定文件的 L2 规则。
- [ ] 正确读取任务及交接。
- [ ] 在专用验收任务中完成对应治理流程。
- [ ] 切换项目后不继承错误状态。
- [ ] 跨宿主读取上一宿主保存的交接，无须人工复制。

额外要求：存量项目和新项目各完成一次真实验收，遵循 `docs/ac-onboarding-scenarios.md:90-92` 的双路径验证原则。

**五宿主通过基础闭环即启动 Dogfooding，不等待所有增强型 MCP 集成。**

### Step 4：真实观察驱动后续发布

**唯一目标：验证 AC 是否真正减少使用者负担。**

确定性验收：

- [ ] 构建固定，记录真实 5+9 天观察。
- [ ] 失败及中断会话不从分母删除。
- [ ] 记录每次需要人工补救的具体原因。
- [ ] 既有确定性测试及评测全绿。
- [ ] 正式发布前完成真实 `S12–S15` 与核心回归集 `four-cell --strict` 门禁。
- [ ] 完成对应双语文档后才进入正式发布流程。

---

## 七、反膨胀负面清单

以下五项建议本轮明确否决，避免重新进入需求扩张循环。

### 1. 不做第二套项目管理系统

砍掉 `ac onboard`、`ac export-docs`、默认七文档模板、强制自建检查脚本及多份同步快照。

### 2. 不做万能配置编辑器

不为一次初始化自行维护完整的 JSONC、TOML、YAML 通用编辑引擎。优先支持经过验证的有限配置结构；遇到不确定情况明确降级。

### 3. 不追求所有宿主功能平权

CLI、桥接、Skill、Hook 和 MCP 可以提供不同深度的集成。验收以真实任务闭环为准，不以配置项数量为准。

### 4. 不扩张模型工具面与治理后台

保持七个 MCP 工具，不引入后台 LLM Observer、自动摘要代理、常驻监控、向量库或自动记忆淘汰。

### 5. 不把本机试用拖成完整发布工程

不等待 `v1.6`、全部宿主自动写入、完整历史查询、复杂备份调度或正式 npm 发版才开始真实使用。

---

## 八、最终裁决

| 决策项 | 结论 |
|---|---|
| 一命令交互式 Setup | **批准** |
| TTY 默认确认，非 TTY 默认只读 | **批准** |
| 已有配置受控无损合入 | **有条件批准** |
| 全局配置自动写入 | **限定明确授权与已验证目标** |
| 自动绑定新分支 | **否决，复用现有 Setup 显式绑定** |
| 默认七文档规范 | **否决** |
| `PROC-02` | **降级为可选重治理实践** |
| `ac onboard` / `ac export-docs` | **否决** |
| Node 原生 SQLite 备份 | **批准** |
| 活动连接存在时自动恢复 | **否决** |
| 第八个 MCP 工具 | **否决** |
| 本机先于正式发布升级 | **满足备份与回退条件后批准** |
| `v1.5` 真模型发布门禁 | **保留** |
| `v1.6 M3/M4` | **延期，等待真实使用证据** |

**最终建议：把 AC 下一阶段的核心验收目标锁定为——用户进入一个已有 Git 仓库，运行一次 `ac setup`，确认一次，即可在多个宿主之间连续工作，不需要学习 AC 的内部文档管理方法，也不需要手工维护第二份项目状态。**

这是当前最值得投入的产品能力。

---

**只读执行声明：** 本次已完成仓内源码、文档、Git 状态及 Prime 只读核验，并查阅相关 SQLite 官方 API 文档。未修改、创建或删除仓库文件，未执行提交、推送、安装、宿主配置变更或 AC 状态写入。上述实施方案及验收项均为设计评审建议，尚未实施验证。

---

## 五、GLM 独立评审原文

# AgentCarry「1 命令全自动安全初始化 · 去复杂度 · 本机 Dogfooding 先行」独立设计评审（GLM）

> **评审对象**：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`
> **评审方**：GLM（独立双盲单方原文，待归档至评审卡第五节）
> **评审日期**：2026-12-16
> **基线**：`main@117416c`（领先 `origin/main` `0e45270` 共 8 笔本地提交，未 `git push`）；本机全局 `ac@1.4.1`；实测运行时 Node v26（`engines >=24`）
> **纪律**：严格只读核验仓库与文档，未修改、创建、删除仓库内任何文件，未执行 `git commit` / `git push`；本文件位于仓外。全文不含本机用户名与绝对路径。

---

## 0. 核验范围（事实，非推断）

- **仓内代码与文档**：`src/adapters/setup.ts`（1091 行全读）、`src/cli/commands/setup-command.ts`、`src/core/scope/path-safety.ts`（两个写入原语）、`src/adapters/codex-cli.ts` / `claude-code.ts` / `ecosystem-hosts.ts`、`src/core/scope/init.ts`、`src/core/prime/compiler.ts` / `export-index.ts`、`src/core/doctor/doctor.ts`、`src/cli/shared.ts`、`src/core/db/*`；`AGENTS.md`（含未提交 diff）、`PROJECT_SUMMARY.md`、`INDEX.md`、`HANDOFF.md`、`TASKS.md`、`SECURITY.md`、`README.md`、三份新增文档与两份新评审记录。
- **本机实测（只读）**：实跑 `ac setup` / `ac doctor`；5 个已装宿主的 MCP 配置真实路径、schema、权限、是否 canonical JSON（仅看键名，未读取值）；`codex` / `opencode` / `agy` / `pi` 的 `mcp --help`；`node:sqlite` 能力探针与 `VACUUM INTO` 行为（仓外临时沙箱目录，已清理）；4 个真实 `state.db` 的 schema 版本（只读 `schema_migrations`，未读内容）。
- 未核验到的推断均标 `ASSUMPTION`；文末列出 `UNVERIFIED` 项。

## 1. 总评结论

1. **方向正确且证据充分**：用「1 命令安全初始化 + 本机先行 Dogfooding」替代重文档流程，与仓内成文决策 `NO-06`（`PROJECT_SUMMARY.md:27`「无实证不建多页 Wiki 或默认持久目录投影」）同向；`ac export-docs` 与 7 文档脚手架不是「暂缓」，而是**已被 `NO-06` 禁止**。
2. **最致命陷阱 ①：把全局宿主配置当「文件合并问题」来做。** 实测本机 4/4 已装宿主（Codex、OpenCode、Antigravity、Pi）都自带 `mcp add/remove/list` 原生 CLI；而它们的文件格式与路径彼此完全不同（OpenCode 是 `mcp.servers.<n>.command[]` + `environment`；Antigravity 真实路径是 `~/.gemini/config/mcp_config.json` 而非代码写死的 `~/.gemini/antigravity/…`，`src/adapters/setup.ts:191,879`；Pi 是 `mcp.json` 而非 `settings.json`，`setup.ts:898`，宿主自带文档 `mcp.md:32` 佐证；`opencode.json` 是合法但**非 canonical** 的 JSON）。自写 TOML / JSONC / 多 schema 合并引擎 = 过度复杂 + 持续漂移 + 密钥泄露面。
3. **最致命陷阱 ②：升级本机全局 `ac` 前没有一致性备份。** 实测 4 个真实 `state.db` 中 **2 个仍在 Schema v7**（`schema_migrations max=7`），而 `ac@1.4.1` 已是 `SCHEMA_VERSION = 8`（`src/core/db/migrations.ts:21`）→ 升级后首次写命令会对这 2 库跑**不可逆迁移**；且 4 库全部处于 WAL 活动态（live `-wal/-shm`），直接复制 `state.db` 必不一致。评审卡「现有 state.db（Schema v8，零迁移）」的前提**只对 2/4 库成立**。
4. **代码底座比评审卡假设的更完整**：`src/core/scope/path-safety.ts:563` 已有 CAS 原子替换原语 `replaceExistingFileUnderRoot`（`(dev,ino)` + `sha256` 预检），`src/core/prime/export-index.ts:37-38` 已有「generated-header + content_sha256 + 拒改」托管块模式，`src/cli/shared.ts:66-78` 已有 TTY 门禁 + `APPROVE` 确认。**议题 0 缺的不是原语，是编排与合并策略。**
5. **顺带发现一个真实功能缺口**：`maybeAddAgentsBridge` 只在 7 个宿主分支内调用（`setup.ts:854-922`），**`claude-code` 与 `cursor` 分支从不调用** → 只装 Claude Code 的机器 `ac setup --apply` 不会生成 `AGENTS.md` 桥接。

## 2. 五大议题明确裁决表

| 议题 | 明确裁决 | 核心依据（`file:line` 或工程原则） | 建议直接砍掉的过度设计 |
| :--- | :--- | :--- | :--- |
| **议题 0：1 命令全自动 `ac setup` 与多宿主安全合入** | **三层写入策略**：① **全局 MCP 一律走宿主原生 CLI**（`codex mcp add agentcarry -- ac mcp` / `opencode mcp add --global agentcarry -- ac mcp` / `agy mcp add agentcarry ac mcp` / `pi mcp add agentcarry -- ac mcp`），写前 `list/get` 预检同名冲突 + 备份到 `~/.agentcarry/backups/setup/<id>/`；② **仓库内文件**：`AGENTS.md` 用**受控标记块**（复用 `export-index.ts` 的 header + sha 托管模式 + `replaceExistingFileUnderRoot` CAS）；`.claude/settings.local.json` / `.cursor/mcp.json` / `.gemini/settings.json` **仅当文件是 canonical strict JSON**（`JSON.stringify(parse,null,2)+"\n" === raw`）时结构化合入 `agentcarry` 节点；③ 其余（JSONC / 非 canonical / 非法 JSON）**fail-closed** 打印精确片段与单条命令。**交互默认：裸 `ac setup` 维持只读预览；`--apply` 仅仓库内（现状）；新增 `--apply --global` 才触碰全局，TTY 下复用现有 `APPROVE` 一次确认，非 TTY 直接拒绝。** 新分支维持显式 `ac init`，不在 `ac prime` / hook 里自动绑定。 | 原生 CLI 4/4 实测可用（`codex mcp add --help` 等）；`setup.ts:879/898` 路径与真实机器不符；`README.md:106,258`、`src/cli/commands/setup-command.ts:18-23` 公开承诺「默认只读、不改全局」应保留；`shared.ts:66-70` 已有 `HUMAN_APPROVAL_REQUIRES_TTY` 模式；`src/core/scope/init.ts:268` `prime` 以 `readOnly` 打开库，自动绑定需写事务 + 迁移，破坏 `mem_dec_readonly_secret`；`skills/agentcarry/SKILL.md:34` 已有「未绑定先 `ac init`」口径；`setup.ts:574` `init-repo` 已是 `ready_to_apply`，切分支后 `ac setup --apply` 一条命令即可重绑 | TOML 受控标记段解析器；JSONC 注释保真解析器；通用「配置合并引擎」；TTY 多步向导；`ac setup --rollback <backup-id>`（**回滚 = `--uninstall` 按标记移除，不是从备份回灌**，避免旧备份覆盖用户后续编辑）；默认启动真实 `ac mcp` 握手冒烟 |
| **议题 1：`AGENTS.md` 分层与砍掉默认文档流程税** | **默认零文档税成立；`PROC-02` 降级为可选，但必须同步改 6 处，否则降级是假的**：`PROJECT_SUMMARY.md:29`（`PROC-02` 决策行）与 `:34`（指针）、`AGENTS.md` 未提交「## 5」节、`TASKS.md:115-116`（`DOC-ONBOARD-01` / `ONBOARD-BROWNFIELD-01` 的产品化条目）、`src/core/doctor/doctor.ts:591` remediation（"Keep … in SQLite, HANDOFF.md or TASKS.md"）与 `:559`（"Consolidate … into PROJECT_SUMMARY.md"）。**两层分工成立**：全局桥接（`src/adapters/codex-cli.ts:70-82` 现已不列 `.md` 清单，保持）与项目级 `AGENTS.md` 唯一声明。**剪掉两处隐藏耦合**：`src/core/prime/compiler.ts:65-72` `CANDIDATE_STATIC_ROUTES` 硬编码 `INDEX.md` / `TASKS.md`（AC 自己在暗示这些文件）→ 删这 2 项；`doctor.ts:512,562` 的 `PROJECT_SUMMARY/HANDOFF/TASKS` 仅做「存在才查密钥 / 膨胀」，**不得升级为「缺失即报」**。**本仓双写收口**：`INDEX.md`（`INDEX.md:6` 停在 `v1.0.1`）改为 3 行指针指向 `PROJECT_SUMMARY.md`（删除已有文件需另行授权，改指针零授权摩擦）；`HANDOFF.md` 收为「`ac handoff show` + 3 行摘要」；`TASKS.md` 保留为 backlog 叙事（含 `discovered_from`）但明示「状态以 `ac task list` 为准」。 | `NO-06`（`PROJECT_SUMMARY.md:27`）；`docs/project-management-standard.md:9,40,84,100,110,128,137`（7 文档 + 项目自建文档检查脚本门禁 + doctor 缺失检查 = 流程税本体）；`doctor.ts:594` 已有 300 行 / 3000 token 膨胀阈值，足够防项目级 `AGENTS.md` 臃肿，不加新检查 | `ac export-docs`；7 文档脚手架模板；`ac onboard` 顶层命令；`doctor` 根文档缺失 / 重复 / 占位符检查；项目自建文档检查脚本纳入默认验收 |
| **议题 2：本机先行 Dogfooding 的最小路线排序** | **顺序：Step 0（文档基线，分批本地提交）→ B-min（只做 `ac backup`，不做 `restore`）→ A（setup 升级 + 本机 5 宿主跑通 + 升级全局 `ac`）→ C（v1.5 真模型门禁 + 发版）→ D。** `B-min` 必须先于「升级全局 `ac`」的硬原因：2/4 真实库 Schema v7 + 全部 WAL 活动态（见总评 ③）。A 先于 C：用户已拍板「本机先用起来」，C 依赖外部真模型资源不可控，不应阻塞 Dogfooding；A 可随 `v1.5.0` 或 `v1.5.1` 一起发。**升级前置保护动作**：① `ac backup` 全部 4 库并校验 `integrity_check`；② 记录各库 `schema_migrations max`，升级后对比确认仅发生预期 v7→v8；③ `DOGFOOD-14D`（`TASKS.md:108`）「前 5 天纯基线」**以 `ac` 版本切换日分段**（v1.4.1 段 / v1.5+ 段），不混算——v1.5 M2 重排了 prime 动态区，基线语义已变；④ 全局升级用 `npm i -g @agentcarry/cli@<ver>`（本机为 npm 全局安装，非 symlink），不用 `npm link` 到开发目录，避免未提交改动污染基线。 | 实测 `~/.local/bin/ac` → npm 全局 `@agentcarry/cli@1.4.1`；`migrations.ts:21` `SCHEMA_VERSION=8`；`TASKS.md:108` `DOGFOOD-14D` 定义；`docs/ac-adoption-risk-register.md` §2「升级可能触发 Schema 迁移…需要升级前备份」 | `ac restore` 的活动进程热切换 / 自动停 `ac ui` / `ac mcp`；备份加密、保留策略、自动清理；在 A 阶段做 `CAPABILITIES.md` 全文（并入 C 的文档工作） |
| **议题 3：`ac backup/restore` 最小安全网与并发防雷** | **`VACUUM INTO`，别无选择**：实测 `node:sqlite` `DatabaseSync` 原型**没有 `backup()`**（方法集：aggregate / applyChangeset / close / createModule / createSession / createTagStore / deserialize / enableDefensive / enableLoadExtension / exec / function / loadExtension / location / open / prepare / serialize / setAuthorizer），v24 亦无（`ASSUMPTION`，实现时在 CI 24 LTS 跑同一探针）。实测 `VACUUM INTO`：WAL 源 + 并发只读连接下成功；产物单文件、`journal_mode=delete`、无 `-wal/-shm`、point-in-time 一致（源后续写入不进快照）；目标已存在则报错 → 天然 exclusive 语义。路径：**生成安全文件名**（`<projectId>-<utc>-<sha8>.db`）+ `'`→`''` 转义（实测含引号 / 空格 / 中文路径均通过）；默认输出 `~/.agentcarry/backups/<projectId>/`（`0700`），`--out` 若落在 `git rev-parse --show-toplevel` 内直接拒绝；文件 `0600`；manifest 记 `sha256 / schema_migrations max / scope 列表 / ac 版本 / 时间`。**`restore` 延后**：先用文档化手动步骤；若立项，fail-closed 规则 = 默认 `--dry-run` + 校验 sha / `integrity_check` / `project_id` / `schema_migrations max ≤ SCHEMA_VERSION`（旧版回灌新库拒绝）+ 拒绝在任何 `ac ui` / `ac mcp` 运行时执行（`BEGIN IMMEDIATE` 取写锁失败 → `RESTORE_BLOCKED`）+ 整体移走旧 `state.db(+wal/shm)` 到 `rollback/<ts>/` 再放入快照 + TTY 确认。 | 探针实测（仓外沙箱）；`src/core/db/node-sqlite-adapter.ts:74` 源库为 WAL；`init.ts:81` DB 路径按 `projectId` 分目录；`~/.agentcarry` 已是 `0700`、各 `state.db` 已是 `0600` | 在线热恢复；`restore --force`；跨机器迁移工具；备份自动调度 |
| **议题 4：`ac doctor` 降噪、MCP 上限与 Step 0 清理** | **doctor 只加「影响 AC 自身正确性」的检查**：① `PROJECT_INDEX.md` 过期（已有 `DOC-05`，保留）；② 公开文档含本机绝对路径（`/home/<u>`、`/Users/<u>`、`C:\Users\<u>`）→ 仅对 `README.md` / `AGENTS.md` / `docs/` 报 `error`（随 Git 外泄），仓内其它路径不报；③ 宿主配置中 `agentcarry` 条目的状态检查**放进 `ac setup` 预览**而非 doctor。**不加**：根文档与 `docs/` 同名重复、根级 7 文档缺失、占位符检查（与议题 1 冲突，普通外部仓库必误报）。**同时降噪现有**：`doctor.ts:591/559` remediation 去 7 文档化；`getDefaultGlobalConfigPaths`（`doctor.ts:238-240`）补 `~/.agents/AGENTS.md`（本机 3 宿主的 `AGENTS.md` 都是指向它的 symlink，现列表读的是 symlink 路径）。**MCP 死守 7 工具，砍 `carry_memory_search`**（`TASKS.md:114`），检索走已落地的 CLI `ac memory search`。**Step 0 遗漏 4 项**：(a) `PROJECT_SUMMARY.md:29/34` `PROC-02` 行；(b) `TASKS.md:114-116` 三条改写；(c) `doctor.ts` 两处 remediation 文案（代码改动，单独一笔提交）；(d) `INDEX.md` 改指针。另：未提交 12 份文档实测**仅 1 处**本机绝对路径（`docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md:16`），与评审卡一致，无其它泄露。 | 当前 MCP 恰 7 工具（`carry_prime` / `handoff_save` / `handoff_show` / `memory_propose` / `task_claim` / `task_done` / `task_list`）；`V15-M2` 明确「MCP 保持 7 工具不变」；`DOGFOOD-14D` 要验证的正是 MCP 回执提示，加工具会污染基线；`ac doctor` 在本仓现为 `0/0/0` | 第 8 个 MCP 工具；doctor 文档完整性门禁；把项目自建文档检查脚本写进 AC 默认验收建议 |

### 议题 0 的宿主分层（第一批全自动 vs 仅探测）

| 层级 | 宿主 | 依据 |
| :--- | :--- | :--- |
| **全局全自动（原生 CLI）** | Codex、OpenCode、Antigravity、Pi | 本机实测 4/4 具备 `mcp add/list/remove`；Claude Code 列入候选（`claude mcp add --scope user`，本机未装，`ASSUMPTION`） |
| **仓库内文件全自动（合入）** | Claude Code `.claude/settings.local.json`、Cursor `.cursor/mcp.json` + rules、Gemini CLI `.gemini/settings.json`、`AGENTS.md` 桥接（所有宿主） | 无 CLI 可用；格式固定、仓内可见、Git 可回退 |
| **仅探测 + 单条命令提示** | OMP（`~/.omp/agent/mcp.json` 存在但无 `mcp` 子命令，提示复制 Pi 条目）、Hermes（YAML）、OpenClaw | 格式 / 路径不稳定或无 CLI |

## 3. 必须提前堵死的高风险陷阱

| 级别 | 风险点 → 触发场景 | 最小安全解法 |
| :--- | :--- | :--- |
| **Blocker** | **全局宿主文件含第三方密钥被预览 / 备份泄露** → `~/.pi/agent/mcp.json`（`0600`，含 `Authorization` header 与 `*_API_KEY` env）、`opencode.json`（`0600`）被 `ac setup` 读入后：全文件 diff 打到终端 scrollback、`--json` 带出内容、备份以 `0644` 落盘 | 预览**只打印「新增片段 + 目标路径 + 备份路径」**，永不打印全文件 diff；`--json` 不含文件内容；备份文件 `0600`、目录 `0700`（复用 `publishFileExclusiveUnderRoot({fileMode:0o600})`，`path-safety.ts:461`） |
| **Blocker** | **权限放宽** → `replaceExistingFileUnderRoot` / `publishFileExclusiveUnderRoot` 默认 `fileMode = 0o644`（`path-safety.ts:582` / `:478`），把 `0600` 的密钥文件替换成 `0644` | 编排层先 `lstat` 原文件，**把原 mode 原样传入 `fileMode`**；备份同样保留原 mode；加测试断言「替换前后 mode 逐位相等」 |
| **Blocker** | **升级全局 `ac` 前无一致性备份** → 2/4 真实库 Schema v7，首次写命令触发 v7→v8 不可逆迁移；WAL 活动态下直接复制不一致 | `ac backup`（`VACUUM INTO`）先于升级，4 库全备 + `integrity_check`；记录迁移前 `schema_migrations max`；升级后对比 |
| **High** | **宿主路径 / schema 漂移** → 代码写死 `~/.gemini/antigravity/mcp_config.json`（`setup.ts:879`）与 `~/.pi/agent/settings.json`（`:898`）在本机均不是真实 MCP 配置；OpenCode 用 `mcp.servers` + `command[]` + `environment`，统一 `{command,args,env}` 形状写入会静默失效 | 全局走原生 CLI（宿主自己拥有格式与路径）；文件合入**只用于仓库内 3 个固定 JSON**，每个宿主独立 renderer；`HOST_PROBES` 的 Antigravity homeMarker（`setup.ts:191`）补 `.gemini/config`、`.gemini/antigravity-cli`（现仅靠 `bin:agy` 命中） |
| **High** | **原生 `mcp add` 是 add-or-replace** → 覆盖用户自定义同名 `agentcarry` 条目（`agy` / `pi` 帮助文本明示 "Add or update / replace"） | 执行前 `<host> mcp list/get agentcarry`：不存在 → add；存在且与将写入内容等价 → `already_configured`；存在且不同 → 冲突跳过并提示 `--force-host agentcarry` |
| **High** | **`opencode mcp add` 不带 `--global` 写入项目配置** → 误把全局注册写进用户仓库 | 命令模板固定含 `--global`；项目级注册另走显式 `--project` 路径 |
| **High** | **无标记的旧桥接重复追加** → 本仓 `AGENTS.md` 就是无标记手贴桥接；若按「无标记 → 追加」会得到两份桥接 | 先做 legacy 检测（`## AgentCarry Continuity & Governance Bridge` 标题 + `hasActiveMemoryBoundaryRule`）→ 判 `already_configured` 不追加；仅显式 `--migrate-bridge` 才转为标记块；标记块 header 内嵌 body `sha256`，body 被用户改过即 `manual_merge_required`（照搬 `GENERATED_HEADER_RE` 语义） |
| **High** | **JSONC / 非 canonical 文件** → 自写注释保真解析器，或整文件 `JSON.stringify` 重排（实测 `opencode.json` 重排会改写数组排版，制造无关 diff） | 2 级规则：canonical strict JSON → 结构化合入（零无关 diff）；否则 fail-closed 打印片段 + 单条命令。**不引入任何 JSON 解析依赖** |
| **High** | **非 TTY 改全局** → Agent 会话内运行 `ac setup --apply --global`（fd 0 非 TTY） | 复用 `HUMAN_APPROVAL_REQUIRES_TTY` 模式（`shared.ts:66-70`）：非 TTY 拒绝、退出非 0、零写入，并打印可复制的原生命令 |
| **Medium** | Codex `~/.codex/config.toml` 不存在（本机实测）→ `codex mcp add` 会**创建**文件 | 预览区分 `create` / `merge` / `already_configured` 三态 |
| **Medium** | `~/.codex/AGENTS.md`、`~/.gemini/config/AGENTS.md`、`~/.pi/agent/AGENTS.md` 均为指向 `~/.agents/AGENTS.md` 的 symlink → 误写 symlink 路径 | 全局桥接目标固定为 `~/.agents/AGENTS.md`（且默认**不写**全局 `AGENTS.md`，只装 `SKILL.md`）；所有写入路径过 `lstat` 拒 symlink（复用现有 `unsafe_symlink` 状态） |
| **Medium** | 写入期间宿主（Claude Code）同时重写 `settings.local.json` → CAS `(dev,ino,sha)` 失败 | 重试 1 次（重读重算），仍失败 → fail-closed，不降级为非 CAS 写 |
| **Medium** | `--uninstall` 从备份回灌覆盖用户后续编辑 | `--uninstall` 只按标记 / 节点精确移除 + `<host> mcp remove agentcarry`；备份仅作人工后悔药，不参与自动卸载 |

## 4. 「最快让本机跑起来」的最小高价值实施步骤

| # | 唯一目标 | 最小改动面 | 确定性验收标准 |
| :--- | :--- | :--- | :--- |
| **Step 0** | 干净文档基线，`PROC-02` 真降级 | 仅文档：脱敏 1 处路径；`PROJECT_SUMMARY.md:29/34`、`AGENTS.md` §5、`TASKS.md:114-116` 改写；`docs/project-management-standard.md` 顶部标注「可选重规范」；`INDEX.md` 改 3 行指针；精简本仓 `AGENTS.md`（把 `ac prime --changed` 提到会话启动第 1 条）。分 3 笔本地提交（脱敏 / 降级 / 本仓地图），**每笔前告知提交顺序并取得授权，不 push** | 每笔 `git diff --check` 通过；对全部改动文件跑「绝对 home 路径 + 用户名 token」扫描 = 0 命中；`ac prime --changed` 可读；`ac doctor` 保持 `0/0/0` |
| **B-min** | `ac backup` 可用，为升级兜底 | 新增 1 个只读命令：`VACUUM INTO` + manifest（sha256 / `schema_migrations max` / scopes / 版本 / 时间）+ `0600`/`0700` + 拒绝落入 Git 工作树。不动 Schema、不动 `project.toml`、不新增依赖 | 单测：WAL 源 + 并发只读连接下产物 `integrity_check=ok`、单文件无 sidecar、sha 与 manifest 一致、目标已存在报错、引号 / 空格 / 中文路径通过、mode 逐位 `0600`；实跑 4 个真实库备份成功；`typecheck` + 全量 `npm test` 绿 |
| **A1** | 仓库内已有文件无损幂等合入 + `--uninstall` | `setup.ts`：结构性 `already_configured` 判定（JSON 解析看节点、legacy 桥接检测）；`maybeAddAgentsBridge` 提到宿主循环外（修 claude / cursor 缺桥接）；新增 `merge_json_node` / `merge_marker_block` 动作；编排层「读 → stat → 备份(保 mode) → 合并 → CAS 替换」复用 `path-safety.ts:461/563`；`setup-command.ts` 加 `--uninstall`（仅仓库内） | 临时 Git 仓夹具：对 4 类已有文件各跑「`--apply` → 字节比对仅新增片段 → 再跑 `--apply` `applied=0` → `--uninstall` 后 sha256 与原文件逐字节相等」；JSONC / 非法 JSON → fail-closed 且原文件 sha 不变；`0600` 文件替换后 mode 不变；`git status` 无 `.bak/.tmp`；stdout 不含夹具密钥串；symlink 目标拒写 |
| **A2** | 本机 5 宿主全自动 + 自检 + 升级全局 `ac`，进入 Dogfooding | 新增 `src/adapters/host-native-mcp.ts`（4 宿主命令模板 + `list/get` 预检 + 超时执行）+ `--global`（TTY `APPROVE` 一次确认，非 TTY 拒绝）+ 预检「create / merge / already_configured / conflict」+ 配后自检（`ac doctor` + JSON 回读 + 可选 `<host> mcp list`，超时 10s）；OMP / Hermes / OpenClaw 仅探测 + 单条提示；更新 `README.md:106,258,293` 与 `setup-command.ts:18-23` 的承诺文案；最后 `npm i -g` 升级并记下 `DOGFOOD-14D` 版本分段 | 假宿主脚本夹具（注入 `PATH`）：add / list / remove 调用序列与参数逐字匹配；同名冲突不覆盖；非 TTY `--global` 退出非 0 且宿主文件 sha 不变；本机实跑：Codex / OpenCode / Antigravity / Pi 四宿主 `mcp list` 均出现 `agentcarry`，OMP 显示「需手动 + 单条命令」；`ac setup --apply --global` 二次运行 0 变更；`--uninstall` 后四宿主 `mcp list` 无 `agentcarry`；`ac doctor` `0/0/0` |
| **C / D** | 发版与引擎演进（后置） | 真模型 `four-cell --strict` → 双语文档 → `v1.5.0`（或把 A 并入 `v1.5.1`）；`V16-M3/M4` 去掉 `carry_memory_search` 后再排 | 按既有门禁，不在此展开 |

## 5. 反膨胀负面清单（现在坚决不要做）

1. **不写任何配置格式解析器**：无 TOML、无 JSONC、无 YAML 合并引擎；全局宿主一律原生 CLI，仓库内只合入 3 个固定 JSON + 1 个 Markdown 标记块，其余 fail-closed。
2. **不加 `ac onboard`、`ac export-docs`、7 文档脚手架、doctor 文档完整性门禁**，也不把项目自建文档脚本写进 AC 默认验收建议——`NO-06` 已成文禁止，`PROC-02` 只作可选参考。
3. **不加第 8 个 MCP 工具**（砍 `carry_memory_search`，`TASKS.md:114`）；检索走 CLI。
4. **不做 `ac restore` 热切换 / 自动停进程 / `--force`，不做备份加密、保留策略、自动调度**；B-min 只交付 `ac backup`。
5. **不做 TTY 多步向导、不做新分支自动绑定、不加 `project.toml` 新键、不改 `ac prime` 任何输出**（`staticPrefixSha256` 逐字节不变，`DEC-06`）；「切分支后 `ac init`」只靠桥接块里一句提示 + `SKILL.md:34` 既有口径。
6. **不在默认流程里启动真实 `ac mcp` 握手冒烟**；自检 = `ac doctor` + 配置回读 + 可选带超时的 `<host> mcp list`。

---

## 6. 结论与未验证项

**评审结论一句话**：方案方向正确；把「全局宿主」从文件合并问题降级为「原生 CLI + 预检 + 备份」，把备份（`ac backup`）提到升级全局 `ac` 之前，砍掉 `export-docs` / `ac onboard` / 第 8 工具 / 7 文档税，即可在不碰 `DEC-02/04/06/07` 与 `NO-02/04/05/06` 的前提下，用 A1 + A2 两个工作包让本机 5 宿主进入真实 Dogfooding。

**未验证项（`UNVERIFIED`）**：

- Claude Code `claude mcp add --scope user` 的确切语法（本机未装，`ASSUMPTION`）。
- Node 24 LTS 上 `node:sqlite` 同样无 `backup()`（仅在 v26 实测）。
- Antigravity 本地 stdio 条目在 `mcp_config.json` 中的字段形状（本机仅有远程 `serverUrl` 条目，故 Antigravity 走 `agy mcp add` 而非文件合入）。

**红线自检**：本评审未触碰 `DEC-02`（SQLite 单向事实源、绝不反向授信）、`DEC-04`（代码强执行边界、非交互绝不偷改全局、高危修改有预览 / 备份 / 确认）、`DEC-06`（`staticPrefixSha256` 稳定、零 `project.toml` 破坏性新键）、`DEC-07`（质量零退化）、`NO-02/04/05/06`。

---

## 六、三方交叉裁决与最终锁定方案（2026-12-16 主脑实测核验后拍板）

> **主脑现场实测复核（消除三方报告间的 2 处事实分歧）**：
> 1. **`node:sqlite` `backup()` 导出**：实测本机 Node v26.13.1 `import("node:sqlite")` 顶层**确实导出 `backup` 函数**（`typeof m.backup === "function"`），验证 Codex + DeepSeek 结论准确（GLM 仅检了 `DatabaseSync.prototype`）；且 `node:sqlite` `backup()` 属 Node 24+ 官方 API，天然免 SQL 路径拼接转义。
> 2. **4 个宿主原生 MCP CLI**：实测本机 `codex mcp`、`opencode mcp`、`agy mcp`、`pi mcp` **4/4 均原生支持 `add/remove/list`**（`omp` 无 `mcp` 子命令），验证 GLM 的关键架构发现准确——全局宿主 MCP 走**宿主原生 CLI + 写前 `list/get` 冲突预检 + 写前备份**，彻底免除自写 TOML / JSONC / 多 schema 合并器。
> 3. **本机真实 `state.db` 版本核验**：实测 `~/.agentcarry/projects/*/state.db` 共 4 库，**2 库为 Schema v8、2 库仍为 Schema v7，且 4/4 均存在活动 `-wal` 文件**，验证 GLM 发现准确——升级本机全局 `ac` 前**必须先跑一致性备份（`ac backup`）**，防止 v7→v8 不可逆迁移无后悔药。

### 1. 3:0 强共识采纳项（全部锁定）

1. **总方向 3:0 通过**：用「1 命令安全初始化 + 本机多宿主先行进入 Dogfooding」替代重文档流程；AC 首要价值是自动简化使用体验，不制造第二套项目管理流程税。
2. **反膨胀 3:0 砍掉项**：
   - 直接砍掉 `ac onboard` 顶层命令（能力收敛到 `ac setup`）；
   - 直接砍掉 `ac export-docs`、默认 7 文档脚手架模板、默认 `ac doctor` 缺文档/占位符检查、强制项目自建文档门禁脚本（与 `NO-06` 及单人克制原则一致，`PROC-02` 正式降级为可选重治理参考）；
   - 死守 **MCP 7 工具上限**，砍掉 `TASKS.md:114` 的第 8 工具 `carry_memory_search`（检索继续走 CLI `ac memory search`）；
   - 绝不自写 TOML / JSONC / YAML 万能配置解析器；
   - 绝不在 `ac prime` 或 Hook 中隐式自动绑定新分支（守住 `mem_dec_readonly_secret` 只读不变量，新分支维持显式 `ac init` / `ac setup` 并优化 1 行提示）。
3. **两层 `AGENTS.md` 分工 3:0 成立**：全局 `AGENTS.md` 与 AC 通用桥接绝不写死项目 `.md` 读序；项目级 `AGENTS.md` 唯一声明本仓真实存在的 `.md`、启动顺序（`ac prime --changed` 第 1 步 → `.md` 按需路由表）与使用规则。
4. **必须堵死的高危实现红线（三方叠加去重）**：
   - **权限与密钥安全（Blocker）**：全局配置文件含第三方 API Key（`0600`），预览**绝不打全文件 diff**，`--json` 不含原文；备份目录 `0700`、文件 `0600`、严禁落入任何 Git 工作树；`replaceExistingFileUnderRoot` 必须保留原文件 `mode`（禁止放宽到 `0644`）。
   - **无损合入 + 安全卸载（Blocker）**：仓库内 `AGENTS.md` 用受控标记块（兼容旧版无标记桥接防重复追加），并修复 `maybeAddAgentsBridge` 漏过 `claude-code`/`cursor` 分支的缺陷；仓库内 3 个固定 JSON（`.claude/settings.local.json`、`.cursor/mcp.json`、`.gemini/settings.json`）仅在**严格可解析 JSON（无注释/尾逗号）**时精确合入 `agentcarry` 节点并 CAS 替换，否则 fail-closed；`--uninstall` 只按标记/节点精确摘除 + `<host> mcp remove agentcarry`，**绝不拿旧备份整文件回灌覆盖用户后续编辑**。
   - **全局宿主走原生 CLI + 冲突预检（High）**：`codex`/`opencode`/`agy`/`pi` 第一批走原生 `<host> mcp add/list/remove`，执行前必先 `list/get` 检查同名 `agentcarry` 避免静默覆盖，`opencode` 显式加 `--global`；`OMP`/`Hermes`/`OpenClaw` 仅探测 + 单条命令提示；状态分层诚实标注（`已配置` ≠ `宿主已验证`）。
   - **本机 `DOGFOOD-14D` 分段与版本辨识（High）**：升级前记录旧 `ac` 路径/版本与 4 库 `schema_migrations max`；本地候选构建明确标识版本/commit digest；`DOGFOOD-14D` 按 `v1.4.1` 历史基线 vs `v1.5+` 候选期明确分段，不混算样本。

### 2. 分歧点与主脑裁决（附 `origin_why`）

| 分歧点 | 立场分布 | 主脑最终裁决 | `origin_why` |
| :--- | :--- | :--- | :--- |
| **1. `ac backup` 实现引擎** | Cdx + DS：`node:sqlite` 原生 `backup()`；GLM：`VACUUM INTO` | **采用 Node 24+ 原生 `node:sqlite` `backup()`** | 实测 `import("node:sqlite").backup` 确实存在且为函数；原生路径参数免 SQL 字符串拼接转义，安全面更小；先写入受限临时目录 (`0700`/`0600`) → `integrity_check` → 写 manifest SHA-256 → 原子发布 |
| **2. `ac restore` 是否与 `ac backup` 同期交付** | GLM + DS：先交付 `ac backup`（+ 隔离恢复验证单测），跨进程维护锁 `ac restore` 后置；Cdx：同期交付 | **采纳 2:1 共识：B-min 先交付 `ac backup` + 只读 `ac backup verify`** | 本机升级前最刚需的是一致性快照（保住 2 个 v7 库 + 2 个 v8 库）；跨进程维护锁 `ac restore`（覆盖 `ac ui`/`ac mcp`/旧客户端）复杂度高，后置至本机跑起 Dogfooding 后的 `B2`，不拖慢本机上线 |
| **3. 裸 `ac setup` 在 TTY 下的默认行为** | Cdx + DS：TTY 下预览 + 一步 `y/N`（默认 `N`）向导，非 TTY / `--json` 严格只读；GLM：裸命令继续只读，`--apply --global` 走 TTY `APPROVE` | **折中融合：TTY 下裸 `ac setup` 显示完整预览后提供一步 `[y/N]`（默认 `N`，回车即零写入退出）确认；非 TTY / `--json` 100% 严格只读；同时保留 `--apply`（仅仓库内，兼容既有测试与脚本）与 `--apply --global`（须 TTY 确认，非 TTY 拒绝）** | 既达成用户“1 条命令 `ac setup` 搞定”的首分钟体验，又 100% 向后兼容现有非交互单测、CI 与安全红线（回车默认 N 零写入、非 TTY 绝不改全局） |
| **4. 本仓 `CANDIDATE_STATIC_ROUTES` 与 `INDEX.md`** | GLM：删 `CANDIDATE_STATIC_ROUTES` 中 `INDEX.md`/`TASKS.md`；DS：保留静态路由防 `staticPrefixSha256` 漂移 | **采纳 DS：严禁改动 `CANDIDATE_STATIC_ROUTES`** | 遵守 `DEC-06` 与已批准 L1 规则 `mem_dec_manifest_prefix`，保持 `staticPrefixSha256` 逐字节不变；本仓保留 `INDEX.md` 但瘦身为 3 行静态指针（去掉过期的 `v1.0.1` 阶段栏） |
| **5. `ac doctor` 本机绝对路径检查** | GLM：对公开文档默认报 `error`；Cdx + DS：放 `--strict` 或显式发布检查，防外部仓库噪音 | **采纳 Cdx + DS：默认 `ac doctor` 不增噪音扫描** | 严守 84 仓降噪原则，只加高置信 AC 自身问题（如 AC 受控标记块损坏/重复），本机绝对路径扫描仅在发布前检查或显式选项触发 |

### 3. 最终锁定执行顺序（最快让本机跑起来进入 Dogfooding）

1. **Step 0：文档减负与干净基线（经授权分批本地提交，不 `push`）**
   - 脱敏 `docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md:16` 本机路径；
   - `PROC-02` 正式降级为可选重治理参考（同步改 `PROJECT_SUMMARY.md:29,34`、`AGENTS.md` §5、`docs/project-management-standard.md` 头部、`TASKS.md:114-116` 并删 `carry_memory_search`/`ac export-docs`/`ac onboard`）；
   - 重整本仓 `AGENTS.md`（`ac prime --changed` 提到第 1 步 + 按需 `.md` 使用表）、`INDEX.md` 瘦身为静态指针、更新 `TASKS.md:112`（`133/133` + OpenAI R6 `PASS`）与 `HANDOFF.md`；
   - 验证 `staticPrefixSha256` 逐字节不变、`git diff --check`、`ac doctor` `0/0/0`、零本机路径。
2. **Step 1（B-min）：最小状态安全网 `ac backup` + `ac backup verify`**
   - 基于 Node 24+ `node:sqlite` 原生 `backup()` 导出单文件一致性快照 + manifest（`projectId`/`schemaVersion`/`acVersion`/`scopes`/`sha256`/`createdAt`），目录 `0700` / 文件 `0600`，拒绝落入任何 Git 工作树；
   - 隔离单测覆盖 WAL 并发读取、`integrity_check`、跨项目校验、模式位 `0600`、防覆写与恢复演练；
   - **实跑备份本机全部 4 个真实 `state.db` 并记录各库 `schema_migrations max`**。
3. **Step 2（A1 + A2）：升级 `ac setup` 一键安全初始化与本机多宿主全自动适配**
   - **A1（仓库内无损合入 + `--uninstall`）**：修复 `maybeAddAgentsBridge` 覆盖 `claude-code`/`cursor`；`AGENTS.md` 受控标记块（带 legacy 检测防重复追加）；`.claude/settings.local.json`、`.cursor/mcp.json`、`.gemini/settings.json` 严格 JSON 无损合入 + 写前备份（`~/.agentcarry/backups/setup/<run-id>/`，`0700`/`0600`，原文件 `mode` 逐位保留）+ `replaceExistingFileUnderRoot` CAS；`--uninstall` 精确移除受控块/节点；
   - **A2（本机全局多宿主原生 CLI + TTY 一步确认 + 自检）**：新增 `src/adapters/host-native-mcp.ts`，对 `codex` / `opencode` / `agy` / `pi` 走原生 `<host> mcp add/list/remove`（写前 `list/get` 防同名覆盖、`opencode` 显式 `--global`、修复 Antigravity/Pi 探测路径）；`OMP`/`Hermes`/`OpenClaw` 诚实标注基础接入 + 精确提示；TTY 裸 `ac setup` 一步 `[y/N]` 预览确认（默认 `N`），非 TTY / `--json` 严格只读，`--apply --global` 需 TTY 确认；配后自动跑 `ac prime --changed` + `ac doctor` + 配置结构回读，诚实区分「已配置 / 基础可用 / 需手动」。
4. **Step 3：升级本机全局 `ac` + 5 宿主冷启动实测 → 正式启动 `DOGFOOD-14D` 新基线段**
   - 完成 4 库 `ac backup` 后，安装带版本/commit 标识的新构建并验证旧任务/交接/规则全部可读；
   - 实跑新 `ac setup` 配通本机主力宿主，验证双仓库冷启动隔离、跨宿主零复制交接与 `--uninstall` 幂等回退；
   - 封存 `1.4.1` 历史样本，开启固定候选构建的真实 Dogfooding 观察环。
5. **Step 4（后置，按数据驱动）**：
   - **B2**：跨进程维护锁 `ac restore` + 完善 `SECURITY.md` 威胁模型；
   - **C**：真模型 `S12–S15 four-cell --strict` 门禁 → 双语文档更新 → 正式发版；
   - **D**：`V16-M3`（事件型防腐烂）与 `V16-M4`（不含 `carry_memory_search`）。
