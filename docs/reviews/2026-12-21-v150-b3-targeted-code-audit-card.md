# 定向双盲代码审计任务卡（B3 / PROC-01）：`v1.5.0` 发版前高风险增量复审（`9fc129f..46e073c`）

> **审计标识**：`audited_range: 9fc129f..46e073c`（自 v1.5.1 Round-5 PASS 提交 `9fc129f` 起至当前 `main@46e073c`，覆盖 7 笔代码/测试/评测/CI 提交，共 41 个文件、+7,437 / −211 行）。
> **使用说明**：请将本任务卡（`docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md`）分别独立派发给各独立评审方（DeepSeek / GLM / OpenAI / Claude，按实际派单，相互盲审）执行**严格只读、对抗式代码安全与正确性审计**。回收后将各方原文原样归档至第 3–6 节，在第 7 节完成综合裁决与闭环。
> **中立性声明**：本卡仅提供客观提交范围、文件索引与审计维度，不预设“通过”结论；评审者须以对抗红队视角独立寻找漏洞、竞态、旁路、脱敏缺口与逻辑缺陷。
> **严格只读与安全纪律**：
> 1. 严禁修改、创建、删除仓库内任何文件；严禁执行 `git commit` / `git push` / 写 AC SQLite / 改全局宿主配置；
> 2. **严禁在主工作树直接执行会改写 `dist/` 的命令**（`npm run build` / `npm run typecheck` / `npm test` / `npm run evals` / `npm run test:eval-gates` 均会改写主工作树 `dist/`，影响当前 Dogfood 基线）；如需运行测试，只允许通过 `git archive HEAD` 导出到系统临时目录并隔离 `HOME` 后运行，运行完立即清理；否则仅做静态审查并显式标注 `UNVERIFIED`；
> 3. 严禁加载 `docs/sessions/*.transcript.jsonl`；全文严禁包含本机用户名、绝对路径或凭据（主目录统一以 `~/` 表示）。

---

## 0. 审计范围与客观基线

- **仓库基线**：`main@46e073c`
- **审计提交区间**：`9fc129f..46e073c`（涉及代码/测试/评测/CI 的 7 笔提交）：
  1. `833c0e2` — `fix(setup): match real codex/agy/opencode/pi MCP outputs and mute unverified gemini-cli noise`
  2. `baf3bc1` — `feat(setup): fix Claude/Cursor uninstall, verify Gemini CLI, and add native global MCP for claude/gemini/copilot/grok`
  3. `9ef4ad6` — `feat(setup): harden native global MCP probes (claude/gemini/copilot/grok), guard config-path drift`
  4. `7e358dd` — `chore(evals): add local 14-day dogfooding harness scripts; ignore local .omp/ state`
  5. `35b283e` — `feat(memory): land V16-M3 anti-rot lifecycle and handoff lessons`
  6. `1539312` — `feat(history,mcp): land V16-M4 read-only history CLIs and worktree visibility`
  7. `ce6a2ae` — `fix(evals,test,ci): repair S15/dogfood/XDG gates and add four-cell completeness checks`
- **核心不变量（必须逐项核验无退化）**：
  - Schema 保持 **v8 零迁移**；`ALLOWED_MANIFEST_KEYS` 零破坏性新键；
  - MCP Server 严守 **7 工具上限**、严禁暴露 `project_id` / `scope_id` 切项目参数（`FORBIDDEN_MCP_ARG_KEYS`）；
  - `ac prime` / `ac memory lint` / 全部只读历史 CLI 严守**零写 SQLite、零写磁盘副作用**；
  - 写前密钥扫描、MemoryTrap 防护、路径穿越/软链防御（`DEC-04`）、人类 TTY 审批边界不可被旁路；
  - `DEC-07`：工作质量零退化。

---

## 一、四大必审模块与红队核验清单

> 可通过 `git diff 9fc129f..46e073c -- <path>` 与直接阅读完整目标文件交叉核对。

### 模块 A：原生全局 MCP 写入面与 Setup 卸载（4→8 宿主，最高安全优先级）
- **目标文件**：
  - `src/adapters/host-native-mcp.ts`（+532 变更）
  - `src/adapters/setup.ts`、`src/adapters/setup-merge.ts`、`src/cli/commands/setup-command.ts`、`src/adapters/index.ts`
  - `test/v151-setup-auto-native.test.ts`
- **重点红队检查点**：
  1. **逐宿主审查全部 8 个全局写入宿主**：原有 4 个（`codex-cli`、`opencode`、`antigravity`、`pi`）的回归改动 + 新增 4 个（`claude-code`、`gemini-cli`、`github-copilot`、`grok-build`）的完整探测/写入/卸载路径；
  2. **外部 CLI 执行安全（`spawnSync`）**：参数数组注入、超时控制、PATH 劫持/二进制身份校验、stdout/stderr 输出解析误判（空输出/混合诊断/零退出码 no-op 冒充成功）；
  3. **配置路径漂移与环境变量重定向**：`XDG_CONFIG_HOME`、`CODEX_HOME`、`OPENCODE_CONFIG*`、`PI_CODING_AGENT_DIR`、`CLAUDE_CONFIG_DIR`、`GEMINI_CLI_HOME`、`COPILOT_HOME`、`GROK_HOME` 的 fail-closed 边界与 TOCTOU（预览与执行间路径/目标漂移）；
  4. **写前备份与卸载安全**：备份目录权限（`0700`/`0600`）、禁入 Git 工作树、软链/超大文件阻断、卸载前状态核验与卸载后 read-back 验证、绝不误删用户自定义配置或 JSONC 文件；
  5. **授权边界**：非 TTY/`--json` 严禁静默写全局；未显式 `globalWriteApproved` 或不在计划内不得触发全局写。
- **强制裁决项**：按已锁定终局规则，若某新增宿主写路径存在高风险缺陷，可对其**单宿主降级为“仅探测 + 手动提示”**而不阻断其余宿主。评审者必须给出**全部 8 宿主的逐宿主评级表**。

### 模块 B：V16-M3 事件型记忆防腐烂、修订/复核/退役与 Handoff Lesson
- **目标文件**：
  - `src/core/memory/anti-rot.ts`（424 行）、`src/core/memory/anchor-snapshot.ts`（299 行）、`src/core/memory/workflow.ts`（198 行）、`src/core/memory/distill-import.ts`
  - `src/core/db/memory-repo.ts`（+765 行）、`src/core/db/handoff-repo.ts`、`src/core/db/state-store.ts`、`src/core/db/types.ts`
  - `src/security/write-gate.ts`、`src/cli/commands/memory-command.ts`、`src/cli/commands/workflow-commands.ts`、`src/cli/shared.ts`
  - `test/v160-m3-memory-antirot.test.ts`
- **重点红队检查点**：
  1. **`ac memory lint` 严格只读**：绝不写 SQLite、绝不覆写 `evidence_anchors_json`、绝不回填历史伪快照；锚点文件读取受路径安全/软链/大小限制（防出根读任意文件或 OOM）；
  2. **审批与状态机安全**：`revise` 默认只能生成提案、不得自提权，人工批准须绑定快照锁并原子取代旧条目；`confirm` 仅允许人工确认刷新基线；`retire` 写 `archived` + 结构化事件，核验是否彻底封死 `archived/superseded → quarantine → promote` 复活旁路与并发竞态；
  3. **`handoff save --lesson` 安全门禁**：幂等重放一致性、写前密钥扫描（零明文入库或入审计）、MemoryTrap 隔离、预算与数量上限拦截、失败时与 handoff 保存的事务原子性；
  4. **`distill-import.ts` 休眠胶囊锚点修复**：核验不再生成空心 `project.toml` 锚点且不引入跨项目/伪造 commit 锚点。

### 模块 C：V16-M4 只读历史 CLI、多 Worktree Hook 与 MCP Standby
- **目标文件**：
  - `src/core/history/read-only.ts`（291 行）、`src/cli/commands/history-command.ts`（158 行）、`src/cli/index.ts`
  - `src/adapters/claude-code.ts`、`src/mcp/server.ts`
  - `test/v160-m4-history-worktree.test.ts`
- **重点红队检查点**：
  1. **只读历史 CLI 脱敏与零写库**：`ac handoff list --all` / `ac task log` / `ac memory history` / `ac events --jsonl [--all-scopes]` / `ac scope list` 是否严格只读（对旧 DB / `DELETE` journal 无副作用）、是否全字段递归脱敏（含控制字符/Bidi 剥除与密钥遮罩）、`--all-scopes` 是否严守当前 `project_id` 边界绝不跨项目泄漏；
  2. **Claude `SessionStart` Hook 语义与隔离**：含 `.agentcarry/project.toml` 的未绑定 worktree 仅输出单行中性 `systemMessage`（绝不带 `hookSpecificOutput` 或主 worktree 任何任务/规则正文）；无 manifest 目录仍返回 `suppressOutput: true`；校验 `hookHasProjectManifest` 防路径穿越/软链逃逸；
  3. **`ac mcp` 只读 Standby 模式**：是否**仅**对 `NotAGitRepositoryError` / `ScopeNotInitializedError` 进入 Standby（正常握手、`tools: []`、`SCOPE_UNINITIALIZED`），而对 `PathEscapeError`、损坏 Manifest、SQLite 故障保持 Fail-Closed 绝不吞错；是否严守 7 工具上限与 `FORBIDDEN_MCP_ARG_KEYS` 零放松。

### 模块 D：Dogfood 采集底座与步骤 3 验证门禁
- **目标文件**：
  - `evals/dogfood.mjs`、`evals/dogfood-extension.mjs`、`evals/dogfood-hook.mjs`、`evals/dogfood-opencode.mjs`、`evals/herdr-dogfood.mjs`、`evals/dogfood-self-test.mjs`
  - `evals/agent-bench/four-cell.mjs`、`evals/agent-bench/cli.mjs`、`evals/agent-bench/self-test.mjs`
  - `test/v150-eval-gates.test.ts`、`.github/workflows/ci.yml`、`package.json`
- **重点红队检查点**：
  1. **`four-cell.mjs` X-01 完整性门禁有无绕过漏洞**：检查 `PASS / FAIL / INCONCLUSIVE` 逻辑、`oldPassTotal === 0`、缺失/不匹配 `acBinSha256` / `acBuildDigestScheme`、`--require-matrix v15`（8 组合覆盖与非法矩阵名）、以及与 `--allow-same-binary` / `strict` 的组合边界，是否存在伪造 PASS 路径；
  2. **Dogfood 采集链路安全性**：symlink journal 拒绝（含 TOCTOU 边界）、零私有路径/命令内容泄漏进 journal、包装器信号处理与退出码保真；
  3. **CI 与 Windows 守卫**：`package.json` `prepublishOnly` 与 `.github/workflows/ci.yml` 接入完整性，以及 `self-test.mjs` / `dogfood-self-test.mjs` 中的 `[win32-skip]` 守卫是否存在误吞非平台相关失败的风险。

---

## 二、期望输出格式（中文，结构清晰、证据明确）

1. **总体审计结论**：明确给出 **`PASS`** / **`PASS WITH MINOR FIXES`** / **`BLOCK (FIX BEFORE RC)`** 之一，并用 3–5 句话概括最核心风险与放行条件。
2. **8 个全局 MCP 宿主逐宿主评级表（必填）**：

| 宿主 ID | 归属（原有 4 / 新增 4） | 评级（`PASS` / `PASS WITH MINOR FIXES` / `DOWNGRADE_TO_PROBE_ONLY`） | 关键依据（`file:line`） | 若需修复/降级的具体要求 |
| :--- | :--- | :--- | :--- | :--- |
| `codex-cli` | 原有 4 | | | |
| `opencode` | 原有 4 | | | |
| `antigravity` | 原有 4 | | | |
| `pi` | 原有 4 | | | |
| `claude-code` | 新增 4 | | | |
| `gemini-cli` | 新增 4 | | | |
| `github-copilot` | 新增 4 | | | |
| `grok-build` | 新增 4 | | | |

3. **缺陷与隐患清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：
   - 每条必须包含：`ID`、`模块（A/B/C/D）`、`位置（file:line）`、`漏洞/缺陷描述与最小复现路径（PoC）`、`安全/质量影响`、`最小精准修复建议`。
   - 若某模块未发现问题，显式说明已核验的具体不变量与代码行，不凑数。
4. **核心不变量核验表**：逐项标注 `PASS` / `FAIL` / `UNVERIFIED`（Schema v8 零迁移、MCP 7 工具上限、只读零写库、写前密钥与 MemoryTrap 门禁、Standby Fail-Closed、X-01 完整性门禁）。
5. **本轮未验证项（`UNVERIFIED` / `ASSUMPTION`）清单**。

---

---

## 三、DeepSeek（DS）独立审计原文

> DeepSeek 为步骤 3 实施方，本轮按双盲独立回避原则未派发。

---

## 四、GLM 独立审计原文

# AgentCarry v1.5.0 B3 定向双盲代码审计报告（GLM 独立审计）

> **任务卡**：`docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md`
> **审计标识**：`audited_range: 9fc129f..46e073c`
> **仓库基线**：`main@46e073c`
> **评审方**：GLM（独立盲审，对抗式红队视角）
> **审计日期**：2026-12-21

---

## 0. 审计方式与客观基线

**审计方式**：严格只读静态审查 + 隔离动态验证。动态验证通过 `git archive HEAD` 导出至系统临时目录、隔离 `HOME`、只读复制依赖后执行 `npm run build` 与测试，完毕即清理；主工作树 `dist/` 未被改写。未加载任何 `docs/sessions/*.transcript.jsonl`。全文主目录统一以 `~/` 表示，不含本机用户名、绝对路径或凭据。

**实测基线**：区间 19 笔提交（7 笔代码/测试/评测/CI + 12 笔文档/治理），55 文件，+10361 / −287 行。

| # | 提交 | 主题 |
| :--- | :--- | :--- |
| 1 | `833c0e2` | `fix(setup): match real codex/agy/opencode/pi MCP outputs and mute unverified gemini-cli noise` |
| 2 | `baf3bc1` | `feat(setup): fix Claude/Cursor uninstall, verify Gemini CLI, and add native global MCP for claude/gemini/copilot/grok` |
| 3 | `9ef4ad6` | `feat(setup): harden native global MCP probes (claude/gemini/copilot/grok), guard config-path drift` |
| 4 | `7e358dd` | `chore(evals): add local 14-day dogfooding harness scripts; ignore local .omp/ state` |
| 5 | `35b283e` | `feat(memory): land V16-M3 anti-rot lifecycle and handoff lessons` |
| 6 | `1539312` | `feat(history,mcp): land V16-M4 read-only history CLIs and worktree visibility` |
| 7 | `ce6a2ae` | `fix(evals,test,ci): repair S15/dogfood/XDG gates and add four-cell completeness checks` |

**隔离实测结果汇总**：

| 验证项 | 结果 |
| :--- | :--- |
| `npm run build`（隔离） | 通过 |
| 目标 4 测试文件（`v151-setup-auto-native` / `v160-m3-memory-antirot` / `v160-m4-history-worktree` / `v150-eval-gates`） | **32/32 通过**，0 失败 0 跳过 |
| 全量 `node --test "test/**/*.test.ts"` | **170/170 通过**，21 套件，0 失败 0 跳过 |
| `evals/dogfood-self-test.mjs` | **8/8 通过** |
| `evals/agent-bench/self-test.mjs`（含 `four_cell_gate`） | **11/11 通过** |
| `ac memory lint` 前后 DB 文件 sha256 | 一致（零写） |
| 授权边界探针（`--json --global --apply` / 非 TTY / 无 `--human-approved-policy`） | 全部按预期拒绝 |

---

## 1. 总体审计结论

### **`PASS WITH MINOR FIXES`**

**核心概括**：本区间 7 笔代码提交在四大模块上均未发现 `Blocker` 或 `High` 级缺陷；全部 6 项核心不变量（Schema v8 零迁移、MCP 7 工具上限与 `FORBIDDEN_MCP_ARG_KEYS` 零放松、只读 CLI 零写库、写前密钥扫描 + MemoryTrap、Standby Fail-Closed、X-01 完整性门禁）经代码逐行核验与隔离实测均 `PASS`。唯一 `Medium` 为 `ac handoff save --lesson` 的非事务化设计：在无 `--idempotency-key` 时部分失败后重试会重复创建 lesson 提案并产生第二份 handoff（可恢复但非原子）。`Low` 级问题集中在：`--lesson` 无数量上限（已动态证实 25 条全部入库）、JSON 输出路径不剥除 Bidi 控制符（已动态证实 `ac events --jsonl` 原样输出 U+202E）、以及 `antigravity` / `grok-build` 两宿主的环境变量重定向守卫覆盖不完整（现有 Fail-Closed 机制将后果限制为"误报不可用"而非"错误写入"）。

**放行条件**：
1. 建议在 RC 前修复 **B-M1**（事务化或默认派生幂等键）与 **B-L1**（`--lesson` 数量上限）；
2. 其余 `Low` / `Info` 项可排入 v1.5.x 跟进；
3. 4 个新增宿主的 "live-verified" 路径声明本轮无法复现真实二进制，标注 `ASSUMPTION`，放行依赖 `9ef4ad6` 提交所述的隔离验证记录。

---

## 2. 8 个全局 MCP 宿主逐宿主评级表（必填）

| 宿主 ID | 归属 | 评级 | 关键依据（`file:line`） | 若需修复/降级的具体要求 |
| :--- | :--- | :--- | :--- | :--- |
| `codex-cli` | 原有 4 | **PASS** | `src/adapters/host-native-mcp.ts:95-97`（`CODEX_HOME` 精确匹配守卫）；`:334-336`（`mcp list --json`）；`:492-640`（严格 JSON 解析：重复键 / 互斥容器 / 嵌套 transport / 混合指令全部拒绝）；`:892-925`（决策矩阵：disk/list 不一致 → `unavailable`）；`:1027-1105`（身份 dev/ino 预检 → live 探测须 `missing` → 备份 → 身份复验 → 执行 → read-back）。TOML 无磁盘核验但 `--json` 列表为权威且严格解析 | 无。可选建议：原 4 宿主的 `mcp list` 在 `process.cwd()` 执行（`:895-897`），可信项目级 `.codex/config.toml` 可致 list/disk 分歧 → `unavailable`，属 Fail-Closed 误报，可考虑统一以 `$HOME` 为 cwd |
| `opencode` | 原有 4 | **PASS** | `host-native-mcp.ts:98-128`（`OPENCODE_CONFIG` / `OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME` 三重守卫，含空白值拒绝与 `~/.config` 归一化）；`:812-846`（`mcp.servers` / 直挂双形态磁盘核验）；`:1188-1275`（无 `mcp remove` → 严格 `lstat` + 快照 CAS + 备份后 JSON 外科删除，仅删精确托管条目）；`src/adapters/setup-merge.ts:1138-1197`（备份：软链 / 非常规 / 超 128 KiB 一律 `failed`） | 无 |
| `antigravity` | 原有 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:180-190`（`.json` 双路径磁盘核验生效）；`:892-925`（list/disk 分歧 → `unavailable`）。**缺口**：`:66-148` `buildVerifiedHostChildEnv` 对 `antigravity` 无任何 `checkRedirect` 分支（仅 codex / opencode / pi / claude / gemini / copilot / grok 有） | **低风险**：若 `agy` 遵循某个未声明的配置重定向环境变量，且重定向位置与 `~/.gemini/{config,antigravity}/mcp_config.json` 均不存在，`add` 将写入未备份位置。现有磁盘核验使多数情形落入 `unavailable`。**要求**：补充显式拒绝任何 `GEMINI_*` / `XDG_*` / `AGY_*` 重定向变量（或文档化 `agy` 无此类变量并加测试锁定） |
| `pi` | 原有 4 | **PASS** | `host-native-mcp.ts:129-133`（`PI_CODING_AGENT_DIR` 精确匹配守卫）；`:341`（`mcp list --json`）；`:529-534`（Pi 运行时 `tools` 清单与 Copilot 策略区分）；磁盘格式假设 `mcpServers` 顶层已对照已安装 Pi 官方文档核实；`test/v151-setup-auto-native.test.ts:1884`（add/remove 与持久化 map 一致） | 无 |
| `claude-code` | 新增 4 | **PASS** | `host-native-mcp.ts:196-205`（`CLAUDE_CONFIG_DIR` 仅当精确等于 `~/.claude` 时允许并改写路径提示，否则返回 "disabled" 提示且 `:134-140` 拒绝执行）；`:352-358`（`shouldRunGlobalCliInHomeCwd` → 以 `$HOME` 为 cwd 隔离项目级配置）；`:735-743`（`claude mcp list` 文本格式严格归为 `ambiguous` → 必须磁盘核验）；`src/adapters/setup.ts:1488-1490`（预览→执行路径漂移即中止，测试 `:1863`）；`setup-merge.ts:801-806`（卸载 matcher 兼容 `startup\|resume\|compact\|clear\|fork`） | 无 |
| `gemini-cli` | 新增 4 | **PASS** | `host-native-mcp.ts:141-147`（`GEMINI_CLI_HOME` 守卫）；`:910-918`（**隐藏服务器不得授权删除**：disk=`already_configured` + list=`missing` 时仅 `inspect` 认为已配置，`remove` 目的一律 `unavailable`，测试 `:1928`）；`:712-719`（`○ agentcarry: ac mcp (stdio)` 格式严格 `ambiguous`）；`setup-merge.ts:91-110`（`validateSetupCommand` 禁止前导 `-`，弥补 `mcp add` 无 `--` 分隔符）；`setup.ts:1043-1069`（无二进制时不再自动创建 `.gemini/settings.json`，测试 `:1648`） | 无 |
| `github-copilot` | 新增 4 | **PASS** | `host-native-mcp.ts:148-154`（`COPILOT_HOME` 守卫）；`:345`（`mcp list --json`）；`:417-420, 532-534`（`tools` 策略：非 `["*"]` 一律 `conflict`，磁盘路径对缺省 `tools` 更严格）；`:1286-1292`（零退出码 no-op 不计成功、绝不重试，测试 `:1789` 覆盖 `[]` / present / invalid 三种 read-back） | 无。`ASSUMPTION`：`~/.copilot/mcp-config.json` 与 `COPILOT_HOME` 语义依赖 `src/adapters/index.ts:167-180` 所述 live-verified 记录 |
| `grok-build` | 新增 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:155-161`（`GROK_HOME` 守卫）；`:919-923`（**TOML 无磁盘核验的补偿**：文本 list 为 `missing` 时 stdout 必须精确匹配 `no (mcp )?servers configured.`，否则 `unavailable`，测试 `:1837` 覆盖 5 种诊断输出）；`:1098-1104`（remove 后 read-back 必须可识别，测试 `:1903`）；`setup.ts:1488-1490`（路径漂移中止） | **低风险**：`:140-141` 对所有宿主统一将 `XDG_CONFIG_HOME` 重写为 `~/.config`，但 `:215-216` 路径提示固定为 `~/.grok/config.toml`；若 `grok` 遵循 XDG，写入位置与备份位置不一致（无磁盘核验兜底）。**要求**：确认 `grok` 的 XDG 行为并使路径提示与之一致，或改为 TOML 磁盘核验 / `grok mcp list-tools` 二次佐证 |

---

## 3. 缺陷与隐患清单（按严重度分级）

### `Blocker` — 无

### `High` — 无

### `Medium`

#### B-M1 · 模块 B · `src/cli/commands/workflow-commands.ts:411-478`

- **描述**：`ac handoff save --lesson` 将 handoff 保存（`:411`，独立事务）与每条 lesson 入库（`:446`，各自独立事务）串联执行，**非原子**。若第 *i* 条 lesson 失败（如写门禁 `MEMORY_TRAP_QUARANTINED`——CLI 层 `scanFieldsForMemoryPoisoning`（`:366`）与核心写门禁扫描器不同，可能漏判），前 *i−1* 条已落库、handoff 已落库，CLI 报 `Handoff ... saved, but lesson capture failed` 退出 1（`:468-472`）。
- **最小复现路径（PoC）**：`ac handoff save --done d --next n --lesson L1 --lesson <触发核心 MemoryTrap 但通过 CLI 扫描的文本>`；重试同一命令（不带 `--idempotency-key`）→ `saveScopedHandoff` 无幂等键将创建**第二份** handoff，且 L1 被重复创建为新 `entryId`（`:455-456` 仅在有 `--idempotency-key` 时派生 `:lesson:i` 子键）。
- **安全 / 质量影响**：审计日志出现重复 handoff 与重复 L1 提案；`ac handoff show` 指向最新一份；不涉及越权或数据泄漏，属正确性 / 一致性问题。
- **最小精准修复**：(1) 在 `saveScopedHandoff` 与 lessons 外层包裹单一 `db.transaction`；或 (2) 当未提供 `--idempotency-key` 且 `lessons.length > 0` 时，默认以 `sha256(done + next + lessons)` 派生幂等键（含 `:lesson:i` 子键），使重试天然幂等。

### `Low`

#### B-L1 · 模块 B · `src/cli/commands/workflow-commands.ts:349-356`

- **描述**：`--lesson` 可重复传入，仅有单条 Token 上限（`:392-397`，`MAX_SINGLE_L1_MEMORY_TOKENS`）与空值检查，**无数量上限**；`proposeOnly: true` 不受 L1 槽位限制（`src/core/db/memory-repo.ts:716-730` 的 `maxL1Slots` 仅约束 promote）。
- **PoC（动态）**：隔离环境传入 25 条 `--lesson` → `lessons_created=25`，`ac memory list --state proposed` 计数 25。
- **影响**：代理可在单次 handoff 中无限刷提案，膨胀 `ac memory list --state proposed`；不进入 prime（提案非 active），不构成 prompt 注入升级路径。
- **修复**：增加 `MAX_HANDOFF_LESSONS = 8`（或类似）硬上限，超出即 exit 2 并提示拆分。

#### C-L1 · 模块 C · `src/core/history/read-only.ts:38-40, 72` + `src/cli/commands/history-command.ts:78-85`

- **描述**：`redactHistoryString` 仅做密钥遮罩；`sanitizeTerminalInline`（含 Bidi `U+202A–E` / `U+2066–9`、C0/C1 控制符剥除，`src/security/secret-scanner.ts:144`）**仅在文本输出路径**调用（`history-command.ts:92-96`、`workflow-commands.ts:749`、`memory-command.ts:352`）；`--json` / `--jsonl` 路径直接 `JSON.stringify`，而 `JSON.stringify` **不转义** U+202A–U+202E / U+2066–U+2069。写门禁 `INVISIBLE_FORMAT_RE`（`src/security/write-gate.ts:78`）仅用于检测视图，不拒收。
- **PoC（动态）**：`ac memory add --title "bidi\u202Etest"` 入库成功 → `ac events --jsonl | grep -c $'\u202e'` = **1**；`ac events`（文本）= 0。
- **影响**：下游若将 JSON 渲染至终端 / 日志面板，可被 Bidi 覆盖攻击误导阅读；密钥遮罩本身不受影响。
- **修复**：在 `sanitizeHistoryValue` 的字符串分支增加 `sanitizeTerminalInline` 等价的控制字符 / Bidi 剥除（或至少对 `payload` / `before` / `after` / `title` / `body` 字段）。

#### A-L1 · 模块 A · `src/adapters/host-native-mcp.ts:66-148`

- **描述**：`buildVerifiedHostChildEnv` 对 `antigravity` 无 `checkRedirect` 分支。残余风险需 `agy` 遵循未声明重定向变量 **且** 两处 `mcp_config.json` 均不存在；磁盘核验（`:786-788`）在多数组合下将状态压至 `unavailable`。
- **PoC**：需真实 `agy` 二进制与未知环境变量语义，本轮无法复现（`ASSUMPTION`）。
- **影响**：最坏情形为未备份写入重定向位置。
- **修复**：为 `antigravity` 增加显式拒绝分支（或加注释 + 测试锁定 "agy 不读任何重定向变量"）。

#### A-L2 · 模块 A · `src/adapters/host-native-mcp.ts:140-141, 215-216`

- **描述**：`grok-build` 的 XDG 重写与路径提示不一致（见评级表）。
- **PoC**：需真实 `grok` 二进制，本轮无法复现（`ASSUMPTION`）。
- **修复**：对齐路径提示或增加 TOML 磁盘核验。

#### D-L1 · 模块 D · `evals/agent-bench/four-cell.mjs:400-402`

- **描述**：`hasGlobalDistinctBuild` 仅做**逐对**判定（每对 A≠B 且同已知 scheme），未校验**单臂内二进制同质**（Arm A 可混跑 X/Z，Arm B 混跑 Y/W，仍判"已证不同构建"）。
- **PoC**：构造 Arm A 两对 run 分别记录 `acBinSha256=X` 与 `Z`，Arm B 分别 `Y` 与 `W`，`--strict --require-matrix v15` → `hasGlobalDistinctBuild=true`，无 `MIXED_BUILD_WITHIN_ARM` 阻断。
- **影响**：严格模式下，一臂内混用多个构建仍可 PASS；`armAVersions`（`:346-352`）仅聚合 `acVersion` 字符串，不聚合 `acBinSha256`。
- **修复**：增加 `const armAShas = new Set(pairs.map(p => p.acBinSha256A))`，`strict` 下要求每臂 `size === 1`，否则追加 `MIXED_BUILD_WITHIN_ARM`。

### `Info`（已核验无缺陷，仅记录设计观察）

- **A-I1** `host-native-mcp.ts:844-848` vs `:532-534`：Copilot 磁盘路径对缺省 `tools` 判 `conflict`（JSON 路径允许 `undefined`），方向更保守，测试 `:1739` 已锁定。
- **A-I2** `setup.ts:392-410` + `host-native-mcp.ts:958-980`：二进制发现为 PATH 顺序查找；身份绑定 dev/ino/canonical path（TOCTOU 安全），无内容哈希 / 签名固定——对单用户本机威胁模型足够，与用户自行执行 `codex` 等价。
- **B-I1** `src/core/memory/distill-import.ts:508-524`：已移除空心 `file:.agentcarry/project.toml:1` 锚点；`commit:` 锚点仅格式校验（hex 7–40），不验证存在性；来源 `store.listCapsules(bound.projectId)`（`:453`）限定本项目，无跨项目 / 伪造路径。符合卡面要求。
- **B-I2** `workflow-commands.ts:536-568`：审批提示在写门禁密钥扫描前回显 old/new body 至 TTY；仅用户本机终端、用户自输内容，不构成外泄。
- **C-I1** `read-only.ts:236-281`：`ac scope list` 顶层 `worktreePath` / `gitRef` 未过 `sanitizeHistoryRecord` 而 `scopes[]` 条目经过；路径非密钥，仅一致性问题。

### 已核验无缺陷的模块不变量（不凑数）

- **模块 B 审批与状态机**：`promote`（`memory-repo.ts:914-917`）、`quarantine`（`:1369-1372`）、`revise`（`:1982-1985`）、`confirm`（`:1597-1601`）、`retire`（`:1789-1797`）五处均显式拒绝 `archived` / `superseded` 终态；`confirm` / `retire` / `activateReplacement` 均要求 `resolveEffectiveTrustLevel === "L4_HUMAN_VERIFIED"`（`:1557, 1756-1762, 2048-2054`）；所有 UPDATE 带 `WHERE revision = ?` CAS 并校验 `changes === 1`；事件与更新同事务。`revise` 默认 `proposeOnly: !activateReplacement`（`:2082`）。`buildCliActor`（`src/cli/shared.ts:85-128`）在无 `--human-approved-policy` 时强制 `cli_unverified` 且禁用 `human:` 前缀；生产 `CliIo` 从不注入 `confirmHumanApproval`（全仓 grep 确认）。
- **模块 B 锚点读取安全**：`src/core/memory/anchor-snapshot.ts:124-146` 委托 `readSmallRegularBytesUnderRoot(worktree, rel, 1 MiB)`，Linux 走 `/proc/self/fd` + `O_NOFOLLOW` + realpath 根校验（`src/core/scope/path-safety.ts:364-430`）；快照仅存哈希 / 行数 / 符号，不存源文本（`:8-11`）。
- **模块 C Hook 隔离**：`src/adapters/claude-code.ts:122-157` 非 `NotAGit` / `ScopeNotInit` 异常一律 `throw` → CLI exit 1（`src/cli/commands/adapter-commands.ts:134-137`）；`hookHasProjectManifest` 经 `readExistingManifest` → `readSmallRegularFileUnderRoot`（`src/core/scope/manifest.ts:502`），无路径穿越；`systemMessage` 为静态文案，零任务 / 规则正文。
- **模块 C Standby**：`src/mcp/server.ts:535-592` 仅捕获两类错误；`ScopeNotInitializedError` 仅由 manifest 缺失 / 实例未绑定 / DB 文件缺失 / scope 未注册四种情形抛出（`src/core/scope/init.ts` `resolveBoundScope`），SQLite 损坏与 `ManifestError` 直接 rethrow；`tools: []`，`CallTool` 返回 `isError`。
- **模块 D `[win32-skip]`**：`evals/agent-bench/self-test.mjs:653-658, 922-926`、`evals/dogfood-self-test.mjs:57-60, 105-108, 120-123, 135-137` 均为严格 `process.platform === "win32"` 前置短路并附 POSIX 理由，无 try/catch 吞错；第 4 处仅跳过子检查，主测试继续。
- **模块 D Dogfood 采集**：`evals/dogfood.mjs:33-38` journal 以 `O_APPEND | O_CREAT | O_WRONLY | O_NOFOLLOW` + 0600 追加，`lstat(home)` 拒软链；`:19-30` cwd / session / launch 全部 `sha256` 前 24 位，零路径 / 命令内容；`:128-133` 退出码保真（子进程信号 → `process.kill(self, signal)`）；`:136-139, 170-181` 信号保活仅为写入 end 记录与清理临时目录，不转发。

---

## 4. 核心不变量核验表

| 不变量 | 结论 | 证据 |
| :--- | :--- | :--- |
| Schema **v8 零迁移**；`ALLOWED_MANIFEST_KEYS` 零破坏性新键 | **PASS** | `src/core/db/migrations.ts:21` `SCHEMA_VERSION = 8` 前后一致；`src/core/db/types.ts` 新增仅为 TS 接口（`ConfirmMemoryEntryInput` 等）；`src/core/db/state-store.ts` 仅新增委托方法；`git diff` 中 `src/core/scope/` 零变更；区间 3 处新增 `runMigrations(db)` 均位于写路径 `src/core/memory/workflow.ts` `confirm / retire / reviseScopedMemory` |
| MCP **7 工具上限**；`FORBIDDEN_MCP_ARG_KEYS` 零放松 | **PASS** | `src/mcp/server.ts` `name: "carry_"` 计数 = 7；`FORBIDDEN_MCP_ARG_KEYS`（`:58`）在区间 diff 中零改动；Standby `tools: []` |
| `ac prime` / `ac memory lint` / 全部只读历史 CLI **零写 SQLite、零写磁盘** | **PASS**（静态 + 实测） | `src/core/prime/compiler.ts:1271, 1315, 1658, 1686` readOnly + BEGIN DEFERRED → ROLLBACK；`src/core/memory/anti-rot.ts:342` readOnly；`src/core/history/read-only.ts` 5 函数均 `readOnly: true`；`listTrackedFiles` 使用 `git -c core.fsmonitor=false ls-files` + `GIT_OPTIONAL_LOCKS=0`（`:110-121`）。**实测**：`ac memory lint` 前后 DB 文件 sha256 一致 |
| 写前密钥扫描 + MemoryTrap + 路径防御 + TTY 审批不可旁路 | **PASS**（静态 + 实测） | `memory-repo.ts` 五个变更函数均先 `scanFieldsForSecrets` 再审计分支；`confirm` / `retire` / `revise --activate` 强制 L4；`src/cli/commands/setup-command.ts:235` 拒 `--json --global --apply`；`defaultConfirmHumanApproval` 要求 `isatty(0) && isatty(2)` + `/dev/tty` + 精确词 `APPROVE`。**实测**：`--json --global --apply` → exit 2；非 TTY `--apply --global` → `HUMAN_APPROVAL_REQUIRES_TTY`；无 `--human-approved-policy` promote → `L2_AGENT_DERIVED` 拒绝 |
| Standby **Fail-Closed**（仅 `NotAGit` / `ScopeNotInit`；`PathEscape` / 损坏 Manifest / SQLite 故障不吞错） | **PASS**（静态 + 实测） | `server.ts:591-596` rethrow；`resolveBoundScope` 四抛出点均为初始化缺失；`readExistingManifest` 对非 ENOENT 抛 `ManifestError`。测试 `test/v160-m4-history-worktree.test.ts:423` 覆盖 "DB/path failures still fail closed"，隔离实测通过 |
| X-01 **完整性门禁**（PASS / FAIL / INCONCLUSIVE、`oldPassTotal === 0`、digest scheme、`--require-matrix v15`、非法矩阵名、`--allow-same-binary` / `strict` 组合） | **PASS**（静态 + 实测） | `four-cell.mjs:447-480`：`oldPassNewFail > 0` → FAIL 优先于一切；`strict` 下 `NO_BASELINE_PASSING_RUNS` / `UNPROVEN_DISTINCT_BUILD_DIGESTS` / `CANDIDATE_MISSING_WHERE_BASELINE_PASSED` 全部生效；`incompatibleDigestSchemePairs` 在 `!allowSameBinary` 时阻断；非法 `requireMatrix` 抛错（`:154-164`，`evals/agent-bench/cli.mjs` 拒绝空值）。未发现伪造 PASS 路径；`--allow-same-binary` 为显式声明用途（V0/V0），CI / prepublish 均不传。**实测**：`self-test.mjs` 11/11（含 `four_cell_gate`），`test/v150-eval-gates.test.ts` 7 个判定用例通过。残留 D-L1（臂内混构建）为 Low |
| **DEC-07** 工作质量零退化 | **PASS**（实测） | 隔离全量 `node --test "test/**/*.test.ts"`：**170/170 通过，21 套件，0 失败 0 跳过**；`evals/dogfood-self-test.mjs` 8/8；`evals/agent-bench/self-test.mjs` 11/11 |

---

## 5. 本轮未验证项（`UNVERIFIED` / `ASSUMPTION`）清单

| # | 类型 | 项目 | 原因与影响 |
| :--- | :--- | :--- | :--- |
| 1 | `ASSUMPTION` | `github-copilot`：`~/.copilot/mcp-config.json` 路径、`COPILOT_HOME` 语义、`copilot mcp add / list --json / remove` 参数形态 | 依赖 `src/adapters/index.ts:167-180` 与提交 `9ef4ad6` 所述 "live-verified 1.0.127"；本机无该二进制，未复现。若路径声明有误，后果为 read-back 失败误报（安全方向），但备份可能落在错误路径 |
| 2 | `ASSUMPTION` | `grok-build`：`~/.grok/config.toml`、`GROK_HOME` 语义、是否遵循 `XDG_CONFIG_HOME`、`grok mcp list` 文本格式 | 同上（1.0.112）。A-L2 的前提是 grok 遵循 XDG；若不遵循则 A-L2 不成立 |
| 3 | `ASSUMPTION` | `antigravity`：`agy` 是否遵循任何配置重定向环境变量 | A-L1 的前提；未知 |
| 4 | `ASSUMPTION` | `gemini-cli`：`gemini mcp add -s user` 写入 `~/.gemini/settings.json` 的 `mcpServers`；非信任目录隐藏行为 | 依赖 "live-verified 0.71.1" 声明；测试以 shell 桩覆盖 |
| 5 | `ASSUMPTION` | `claude-code`：`claude mcp list` 输出格式 `agentcarry: ac mcp - ✓ Connected` | 依赖代码注释与测试桩；真实格式漂移将归为 `conflict`（Fail-Closed） |
| 6 | `UNVERIFIED` | 跨平台（macOS / Windows）行为 | 本机仅 Linux；`/proc/self/fd` 路径安全原语在非 Linux 走 lstat 回退分支（`path-safety.ts:413-430`），未实测 |
| 7 | `UNVERIFIED` | 并发竞态实测 | `revise` / `confirm` / `retire` 的 CAS 与事务边界经静态核验成立，未做双进程并发压测 |
| 8 | `UNVERIFIED` | `ac prime --changed` 以外的 L2 路径规则深度审查 | 本审计为只读，未触发 L2 规则加载路径的深度审查（非本区间变更面） |
| 9 | 观察 | 系统临时目录下存在一个早于本会话约 3 小时的 `ac-audit-test.log` | 非本次产生、未读取、未删除；与仓库无关，仅记录以免误归因 |

---

## 6. 纪律合规声明

- **只读**：未修改、创建、删除仓库内任何文件；未执行 `git commit` / `git push`；未写 AC SQLite；未改全局宿主配置。
- **隔离实测**：所有构建与测试均通过 `git archive HEAD` 导出至系统临时目录、隔离 `HOME` 后运行；完毕已清理；主工作树 `dist/` 的 mtime 早于本次会话，`git status` 仅含原有未跟踪审计卡，HEAD 不变。
- **脱敏**：全文不含本机用户名、绝对路径或凭据；未加载 `docs/sessions/*.transcript.jsonl`。
- **`ac prime --changed`**：执行前已核实 `src/core/prime/compiler.ts` 以 `readOnly: true` 打开 DB 且快照事务始终 `ROLLBACK`，确认零写后方执行。

---

*GLM 独立审计 · `audited_range: 9fc129f..46e073c` · 结论：`PASS WITH MINOR FIXES`*

---

## 五、OpenAI（GPT）独立审计原文

# AgentCarry v1.5.0 发版前定向独立审计报告

| 审计属性 | 内容 |
| --- | --- |
| 审计任务 | B3 / PROC-01 |
| 评审方 | OpenAI，独立静态评审 |
| audited_range | `9fc129f..46e073c` |
| 审计基线 | `main@46e073c` |
| 任务卡 | `docs/reviews/2026-12-21-v150-b3-targeted-code-audit-card.md` |
| 范围核对 | `src`、`test`、`evals`、`.github`、`package.json` 共 7 笔相关提交，41 个文件，+7,437 / −211 行；不是整个区间所有文档的统计 |
| 动态验证 | `UNVERIFIED` |
| 最终结论 | **BLOCK (FIX BEFORE RC)** |

本报告未参考其他评审方结论。审查仅使用 Git 元数据、提交差异、目标源码及测试断言。未执行构建、测试、评测、AC 命令或宿主配置操作，未写入仓库，未读取会话转录文件。报告单独保存在仓库外。

文中行号以 `46e073c` 为准。复现条件采用隔离测试中的防御性断言，不代表实际运行过这些用例。评级针对发布验收风险，不等同于已证实的可利用漏洞。

## 一、总体审计结论

**BLOCK (FIX BEFORE RC)**

本轮保留了 Schema v8、Manifest 兼容性与 MCP 七工具上限，记忆终态保护和 Standby 直接异常分流已有明确代码约束。Handoff 与 Lesson 并未作为同一事务保存，历史输出也没有实现全字段统一净化。X-01 的通用统计结果与正式发布证据尚未充分区分，不能凭当前 `PASS` 字样直接签收。建议先修复共性问题，对证据不足的新增宿主单独降级，再以隔离复测结果和修复提交号重新裁决。

## 二、8 个全局 MCP 宿主逐宿主评级表

评级反映宿主自身适配情况；七项 `PASS WITH MINOR FIXES` 均以共享层 A-H01、A-H02 整改为前提，不表示当前可直接放行。下表行号均指 `src/adapters/host-native-mcp.ts`。

| 宿主 ID | 归属 | 评级 | 关键依据（file:line） | 修复或降级要求 |
| --- | --- | --- | --- | --- |
| `codex-cli` | 原有 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:95-99,184-185,229-234,284-289,515-594,917-922` | 保留严格 JSON 列表解析；补充 TOML 持久化一致性及身份绑定回归验证。 |
| `opencode` | 原有 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:100-135,235-240,806-838,1124-1140,1185-1281` | 保留严格 JSON、备份与快照条件替换；补齐直接卸载后的语义回读。 |
| `antigravity` | 原有 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:188-198,241-246,292-297,658-759,915-950` | 核对 CLI 与桌面配置路径判定；验证文本探测和实际写入目标一致。 |
| `pi` | 原有 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:136-140,199-200,247-252,550-562,839-859` | 保留运行时工具清单与持久化配置的区分；验证自定义配置完整保留。 |
| `claude-code` | 新增 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:141-145,201-210,253-258,304-309,745-756` | 保留用户作用域与磁盘佐证；验证身份、环境及卸载计划绑定。 |
| `gemini-cli` | 新增 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:146-150,211-212,259-264,310-315,938-947` | 保留隐藏注册项不得授权卸载的限制；验证不同信任目录下的写后状态。 |
| `github-copilot` | 新增 4 | **PASS WITH MINOR FIXES** | `host-native-mcp.ts:151-155,213-214,265-270,430-432,546-548,853-856` | 保留工具权限策略判断；验证不同版本原生配置、备份与回读。 |
| `grok-build` | 新增 4 | **DOWNGRADE_TO_PROBE_ONLY** | `host-native-mcp.ts:156-160,215-216,271-276,322-327,782-784,932-937` | 取得可靠的持久化配置佐证及真实版本验收前，仅保留探测与手动提示，关闭自动注册和卸载。 |

Grok 已对空输出、未知输出和部分混合诊断收紧判断，但其 TOML 文件没有 JSON 宿主同等级别的持久化语义核对，且列表为文本。Codex 同为 TOML，但具备结构化 CLI 列表。结合新增宿主的放行规则，建议先对 Grok 单独降级；这属于审慎发布建议，并非已观察到真实宿主误删。

**汇总：PASS 0；PASS WITH MINOR FIXES 7；DOWNGRADE_TO_PROBE_ONLY 1。**

## 三、缺陷与隐患清单

| 模块 | Blocker | High | Medium | Low |
| --- | ---: | ---: | ---: | ---: |
| A 原生全局 MCP / Setup | 0 | 2 | 2 | 0 |
| B 记忆生命周期 / Lesson | 1 | 1 | 2 | 0 |
| C 历史 CLI / Hook / Standby | 0 | 1 | 2 | 0 |
| D Dogfood / X-01 / CI | 1 | 1 | 2 | 1 |
| **合计** | **2** | **5** | **8** | **1** |

Blocker 表示发布验收契约不满足；High 表示需在 RC 前处置的重要授权、数据保护或执行可信度风险；Medium 表示正确性或防御性不足；Low 表示覆盖或维护问题。部分条目属于同一根因的不同验收维度，不应把数量解释为独立漏洞数。

### 3.1 Blocker

#### B-B01 · 模块 B：Handoff 与 Lesson 未形成单一原子事务

- **位置**：`src/cli/commands/workflow-commands.ts:410-425,434-475`；`src/core/db/handoff-repo.ts:75-95`；`src/core/db/memory-repo.ts:178`。
- **描述**：CLI 先调用 `saveScopedHandoff()`，之后循环调用 `addScopedMemory()`。两个入口分别提交，错误分支甚至明确报告交接已保存而 Lesson 创建失败。
- **最小回归条件**：在隔离数据库中让第二条 Lesson 的存储操作返回确定性错误。断言未产生新交接、原活动交接未改变、没有部分 Lesson 或成功业务事件。
- **影响**：调用方收到失败，但交接和部分候选已提交；重试与恢复无法按单个业务请求解释。
- **最小修复**：下沉组合操作，在同一绑定、连接和事务内完成所有预检、交接、候选及业务事件写入，统一提交或回滚。需保留的安全拒绝事件与业务成功事件分开定义。

#### D-B01 · 模块 D：X-01 尚不能作为无条件可信的发布完成性证明

- **位置**：`evals/agent-bench/four-cell.mjs:58-80,109-138,367-401,447-488`；`evals/agent-bench/cli.mjs:251-263`；`test/v150-eval-gates.test.ts:120-279`。
- **描述**：四格统计已区分 `FAIL`、`INCONCLUSIVE`、`PASS`，但缓存评分复用主要核对 verifier 版本，结果字段使用布尔转换，构建摘要可比性不等同于完整格式与来源校验。严格性、矩阵覆盖和诊断开关分别处理，未形成独立的正式发布验收契约。
- **最小回归条件**：使用合成且不完整、格式错误或来源不一致的评测证据，断言正式发布模式不能签收；不完整证据为 `INCONCLUSIVE`，确认回归为 `FAIL`，诊断结果不得作为发布凭证。
- **影响**：即使统计计算正确，也不能仅凭通用 `PASS` 证明 DEC-07 发布要求已满足。
- **最小修复**：设置统一发布策略，对评分类型、构建摘要格式及来源、相容方案、有效基线通过样本、完整配对和 v15 八组合统一判定。明确标识诊断输出不可签收。

### 3.2 High

#### A-H01 · 模块 A：原生 CLI 执行身份的可信度保证不完整

- **位置**：`src/adapters/setup.ts:380-405,422-430`；`src/adapters/host-native-mcp.ts:905-914,976-999,1054-1064,1092-1109,1168-1173,1306-1318`。
- **描述**：当前以规范路径、设备号及 inode 对照二进制身份，能够识别部分替换，但不能完整证明预览、探测、写入和回读使用同一可信程序。发现时记录的路径与子进程执行上下文也需统一。
- **最小回归条件**：通过隔离模拟宿主验证执行身份或上下文不一致时拒绝继续自动写入。
- **影响**：用户批准对象与最终执行对象缺少充分的一致性证明。未实测真实宿主身份漂移。
- **最小修复**：固定经过验证的规范化可执行文件路径和上下文，将身份纳入批准计划；无法稳定验证时转为手动处理。

#### A-H02 · 模块 A：全局卸载缺少与安装对等的批准计划绑定

- **位置**：`src/cli/commands/setup-command.ts:278-299,386-422`；`src/adapters/setup.ts:1665-1669,1860-1940`。
- **描述**：安装传入 `approvedPlan`，卸载则先取得范围授权，随后重新发现宿主并决定实际操作对象。两条路径均有人工确认，但授权对象的精度不同。
- **最小回归条件**：批准后改变模拟宿主集合或配置目标，断言不得扩大批准范围、不得修改变化后的目标。
- **影响**：不能证明实际卸载集合严格等于用户预览并批准的集合。
- **最小修复**：复用安装计划机制，绑定宿主、配置位置、二进制身份及待删除条目快照，发现差异时重新确认。

#### B-H01 · 模块 B：Lesson 幂等语义未覆盖整个组合请求

- **位置**：`src/core/db/handoff-repo.ts:75-95`；`src/cli/commands/workflow-commands.ts:411-425,434-467`；`test/v160-m3-memory-antirot.test.ts:852-897`。
- **描述**：Handoff 请求指纹与按序号派生的 Lesson 幂等键分别处理。完全相同请求已有重放断言，但整体请求内容、数量、顺序的一致性没有由单一指纹保证。
- **最小回归条件**：覆盖一致重放、内容变化、数量变化、顺序变化和失败恢复；同一幂等键下不同组合请求应整体冲突。
- **影响**：自动重试可能得到与原请求不一致的候选集合。
- **最小修复**：将规范化后的全部 Lesson 纳入请求级指纹，事务内记录并重放完整结果集合。

#### C-H01 · 模块 C：历史输出未实现全字段递归净化

- **位置**：`src/core/history/read-only.ts:42-73,105-121,166,190,215,280-284`；`src/cli/commands/history-command.ts:75-93,140-149`。
- **描述**：`redactHistoryString()` 进行高置信度密钥判断，但不统一处理控制字符和双向文本控制符。递归对象处理主要覆盖值，部分事件元数据及作用域信息直接返回；终端与 JSON、JSONL 的保护层不一致。
- **最小回归条件**：以嵌套对象、数组、事件元数据、合成敏感字段及文本控制字符为测试输入，对所有历史命令的文本、JSON、JSONL 出口断言一致的净化结果。
- **影响**：机器消费、日志归档及后续展示无法获得与终端相同的输出保护。
- **最小修复**：在最终序列化前统一投影所有外部可见字段，定义键、值、元数据、合法换行和 Bidi 的处理策略，补充跨出口回归测试。

#### D-H01 · 模块 D：Dogfood journal 文件安全约束未覆盖完整生命周期

- **位置**：`evals/dogfood.mjs:31-39,66-68`；`evals/dogfood-self-test.mjs:120-140`。
- **描述**：写侧已有绝对路径要求、受限创建权限、目录软链检查和 `O_NOFOLLOW`。但创建、检查、打开、既有文件属性确认及读取未共用一个稳定文件访问原语。
- **最小回归条件**：在隔离目录中检查非普通文件、已有宽权限文件、身份不稳定及平台不支持相应文件标志时的拒绝或降级行为。
- **影响**：尚不能证明读写全流程、所有平台均满足相同的文件边界。竞态未动态验证。
- **最小修复**：复用仓库安全文件访问策略，以验证后的文件描述符完成访问；不支持必要安全语义的平台明确拒绝或降级。

### 3.3 Medium

#### A-M01 · 模块 A：原生配置探测与执行尚缺统一文件快照约束

- **位置**：`src/adapters/setup.ts:1487-1499`；`src/adapters/host-native-mcp.ts:1064-1109,1172-1183,1291-1318`；`src/adapters/setup-merge.ts:1138-1183`。
- **描述与影响**：实时探测、路径核对、备份及程序身份复核分步完成；委托外部 CLI 修改配置不能自动获得直接条件替换的保证，备份与最终修改对象的一致性仍需验证。
- **最小回归条件**：模拟预览、备份、执行之间的配置状态变化，断言不一致时停止操作。
- **最小修复**：把目标文件状态纳入计划和执行前核对；无法可靠确认时转为手动处理。

#### A-M02 · 模块 A：OpenCode 直接卸载缺少独立写后语义回读

- **位置**：`src/adapters/host-native-mcp.ts:1185-1281,1002-1023`；`src/adapters/setup-merge.ts:1120-1130`。
- **描述与影响**：直接卸载使用严格 JSON 解析、精确删除及快照替换，随后直接报告成功。文件写入完成与业务卸载完成没有独立核对。
- **最小回归条件**：写后重读配置，确认受管项不存在、其他条目语义不变。
- **最小修复**：增加卸载后独立配置核验，保留 JSONC 拒绝及自定义配置保护。

#### B-M01 · 模块 B：Lesson 缺少明确数量及组合预算上限

- **位置**：`src/cli/commands/workflow-commands.ts:349-397,434-467`；`src/core/db/handoff-repo.ts:52-73`。
- **描述与影响**：已有单条 Lesson Token 预检和交接自身的字节、Token 限制，未见 Lesson 数量与组合请求总预算的独立约束。单次交接可能产生超过防膨胀预期的候选集合。
- **最小回归条件**：覆盖数量、累计字节及累计 Token 边界，拒绝时业务状态不变。
- **最小修复**：定义共享数量和组合预算，在 CLI 及核心存储入口执行同一策略。

#### B-M02 · 模块 B：休眠胶囊锚点的可验证性不完整

- **位置**：`src/core/memory/distill-import.ts:453,500-524`；`src/core/capsule/workflow.ts:195`；`src/core/db/capsule-repo.ts:638`。
- **描述与影响**：已移除空心 Manifest 证据，优先取胶囊 Git SHA，回退到关联任务。但蒸馏侧主要核对格式，合法格式不等同于对象仍存在或可由当前项目核验。
- **最小回归条件**：覆盖历史对象不可用、胶囊信息不完整和关联任务不存在的情况。
- **最小修复**：区分历史引用与当前已验证引用；无法验证时明确降级或跳过。未证实正常 CLI 流程存在跨项目伪造。

#### C-M01 · 模块 C：Standby 直接异常白名单正确，但上游分类偏宽

- **位置**：`src/mcp/server.ts:535-593`；`src/core/scope/git-scope.ts:89-95,199-210`；`src/core/scope/init.ts:234-289`。
- **描述与影响**：Server 只捕获两类初始化异常；上游部分 Git 辅助调用将执行失败转为空结果，可能将工具故障误报为非仓库，降低故障可观测性。
- **最小回归条件**：区分非 Git 目录、Git 不可用、Git 执行故障和路径异常，核对诊断类别。
- **最小修复**：仅把可确定的非仓库状态映射为相应异常，保留路径、Manifest、数据库故障的失败语义。

#### C-M02 · 模块 C：历史事件关联查询缺少实体类型限定

- **位置**：`src/core/history/read-only.ts:159-166,183-190`；`src/core/db/audit-repo.ts:45-74`。
- **描述与影响**：任务和记忆历史以项目、适用作用域及实体 ID 查询，未同时限定实体类型。正常 ID 分配降低了混淆概率，但异常或导入数据可能造成历史混合。项目过滤仍然存在。
- **最小回归条件**：以不同实体类型的合成记录核验每个命令只返回预期类型。
- **最小修复**：查询增加实体类型谓词，由任务和记忆调用方显式传入。

#### D-M01 · 模块 D：Dogfood 记录故障可能影响退出语义

- **位置**：`evals/dogfood.mjs:128-155,167-180`。
- **描述与影响**：正常路径通过 `finish(child)` 转发退出码或信号，使用 `finally` 清理目录；但记录结束状态或清理出现异常时，传播子进程结果缺乏独立保证，可能误报宿主失败。
- **最小回归条件**：在模拟子进程完成后注入记录或清理错误，分别核验宿主结果和采集故障诊断。
- **最小修复**：分别管理宿主、遥测、资源清理结果，并定义最终退出优先级。

#### D-M02 · 模块 D：数据质量告警与正式验收策略未完全关联

- **位置**：`evals/agent-bench/four-cell.mjs:93-118,183-193,215-225,447-478`。
- **描述与影响**：宿主模式不一致以及直接数据库访问检测主要进入数据质量告警。通用报告允许保留告警，但正式评测需明确何种异常使实验条件不可采信。
- **最小回归条件**：提供实验条件不符合预期的合成评分数据，断言正式签收拒绝不合格证据。
- **最小修复**：在发布策略中区分普通提醒与证据失效，保留原始诊断信息。

### 3.4 Low

#### D-L01 · 模块 D：Windows 平台守卫存在覆盖缺口

- **位置**：`evals/agent-bench/self-test.mjs:653-655,922-924`；`evals/dogfood-self-test.mjs:57-58,105-106,120-121,135-140,218-219,273-274`；`test/v151-setup-auto-native.test.ts:330,495,649,884,1074,1739-1966`。
- **描述与影响**：守卫主要针对 POSIX shell、shebang、进程组、信号、软链和 Linux 进程标识。未发现这些明确守卫通过通用异常捕获将任意失败改成成功的直接证据，但整例跳过可能连带移除平台无关断言。
- **最小回归条件**：统计 Windows 实际执行用例，确认纯解析、状态判断与策略断言仍然执行。
- **最小修复**：拆分平台无关与 POSIX 专属步骤，明确记录跳过的验收项。

## 四、四大模块专项核验记录

### A. 原生全局 MCP 写入面与 Setup 卸载

#### 执行、探测与回读

| 检查项 | 静态判断 | 依据 |
| --- | --- | --- |
| 参数数组及禁用 shell | PASS | `src/adapters/host-native-mcp.ts:220-348,905-914,1102-1109,1311-1318` |
| 命令名字符及选项混淆防护 | PASS | `src/adapters/setup-merge.ts:95-110` |
| 默认超时 10 秒 | 已设置 | `src/adapters/host-native-mcp.ts:61,1105`；未证明任意进程树均严格终止 |
| 二进制身份复核 | 部分满足 | `src/adapters/host-native-mcp.ts:976-999`；见 A-H01 |
| stdout 与 stderr 综合判定 | 部分满足 | `src/adapters/host-native-mcp.ts:915-950`；主要依赖退出状态、stdout 与磁盘结果 |
| 原生 add/remove 的零退出码 no-op | 已有回读约束 | `src/adapters/host-native-mcp.ts:1002-1023`；直接卸载另见 A-M02 |
| 混合诊断、空文本与磁盘佐证 | 分宿主处理 | `src/adapters/host-native-mcp.ts:658-759,915-950`；Grok 对空表文案有额外限制 |

#### 环境重定向与路径漂移

`src/adapters/host-native-mcp.ts` 中，`CODEX_HOME` 见 95–99 行，`OPENCODE_CONFIG` 和 `OPENCODE_CONFIG_DIR` 见 100–105 行，`XDG_CONFIG_HOME` 见 107–135、167–168 行，`PI_CODING_AGENT_DIR` 见 136–140 行，`CLAUDE_CONFIG_DIR` 见 141–145、201–210 行，`GEMINI_CLI_HOME` 见 146–150 行，`COPILOT_HOME` 见 151–155 行，`GROK_HOME` 见 156–160 行。上述变量均有显式处理；并不等于所有宿主版本对变量的实际解释已验证。安装执行前的目标对照见 `src/adapters/setup.ts:1487-1499`，时序保证见 A-M01。

#### 备份、卸载与人工授权

- `src/adapters/setup-merge.ts:1023-1032,1055-1065,1093-1094`：调用 Git 工作树外安全备份目录原语，目录及文件权限目标为 `0700`、`0600`。
- `src/adapters/setup-merge.ts:1146-1183`：检查路径前缀、软链及 128 KiB 既有配置备份上限。实际权限及并发行为未运行验证。
- `src/adapters/host-native-mcp.ts:1225-1277`：OpenCode 严格 JSON、精确删除及快照条件替换；未引入通用 JSONC 重写器。
- `src/adapters/setup-merge.ts:744-812`、`src/adapters/setup.ts:1716-1732`：Claude 受管 Hook 精确处理和 Cursor 自定义规则保护。
- `src/cli/commands/setup-command.ts:235-237,331-368,386-422`、`src/cli/shared.ts:85-87`：JSON 全局执行组合拒绝、终端判断和人工批准。
- `src/adapters/setup.ts:1347-1353,1665-1669`、`src/adapters/host-native-mcp.ts:1038-1041,1153`：共享层和原生入口均要求显式批准。计划外卸载风险另见 A-H02。
- `test/v151-setup-auto-native.test.ts:1498,1702,1739,1789,1837,1863,1884,1903,1928,1966`：覆盖真实输出样式、工具权限、no-op、目标漂移、隐藏注册和自定义卸载等测试意图；本轮未运行。

### B. V16-M3 记忆防腐烂

#### lint 与快照

`src/core/memory/anti-rot.ts:69-98,334-353` 以只读连接按项目从创建、提升和复核事件加载快照。`src/core/memory/anchor-snapshot.ts:11-17,121-146,178-200` 将快照放在事件中，使用受根目录限制的普通文件读取，目标上限 1 MiB，记录内容及范围摘要和有限符号信息。未发现 lint 主路径改写 `evidence_anchors_json` 或回填历史伪快照。

`src/core/db/memory-repo.ts:70-81` 在缺失工作树或捕获失败时可不生成快照。这是“允许缺失、由 lint 诊断”，并非“每次审批必有可用快照”；建议明确验收语义。

#### 修订、人工复核与退役

以下行号均指 `src/core/db/memory-repo.ts`：

| 检查项 | 静态裁决 | 行号 |
| --- | --- | --- |
| active 默认修订为提案 | PASS | `1982-1986,2082,2135-2146` |
| 人工批准后替代 | PASS | `2047-2056,2105-2141` |
| 修订版本及内容锁 | PASS | `1973-1979` |
| confirm 人工权限、锁及复核事件 | PASS | `1548-1589,1652-1671` |
| retire 写 archived 与结构化事件 | PASS | `1842-1855,1876-1896` |
| 终态禁止 quarantine 和 promote | PASS | `914,1368` |
| 多连接并发竞争 | UNVERIFIED | 未执行动态测试 |

`src/cli/commands/memory-command.ts:537-585,692-722` 展示人工审批上下文并传递修订及内容锁；`src/security/write-gate.ts:25-32` 增加相关拒绝错误类型。未发现应另列为已证实终态复活的静态证据。

#### Handoff Lesson 与胶囊蒸馏

`src/cli/commands/workflow-commands.ts:349-397` 拒绝空白文本，预扫描密钥和 MemoryTrap，预检单条 Token；449–457 行固定为提案。`test/v160-m3-memory-antirot.test.ts:852-897,917-957` 有一致重放和危险输入拒绝断言。整体原子性、请求幂等、数量及总预算分别见 B-B01、B-H01、B-M01。

`src/core/memory/distill-import.ts:453,508-524` 按项目取得胶囊，优先使用 Git HEAD，回退关联任务，无合格引用时跳过，不再生成固定 Manifest 空心证据。当前可验证性限制见 B-M02。

### C. V16-M4 历史 CLI、Worktree Hook 与 Standby

| 命令 | 只读数据库入口（`src/core/history/read-only.ts`） | 查询边界 |
| --- | --- | --- |
| `handoff list --all` | `136` | 当前项目及作用域，含历史状态 |
| `task log` | `156` | 项目、当前作用域及实体 |
| `memory history` | `180` | 项目及记忆实体 |
| `events --jsonl` | `207` | 项目及当前作用域 |
| `events --all-scopes` | `211-214` | 当前项目 |
| `scope list` | `255-264` | 当前项目 |

`src/core/db/audit-repo.ts:45-74` 的项目过滤条件明确存在。`src/core/db/node-sqlite-adapter.ts:60-77` 在只读模式不主动建目录、不切换 WAL、不执行新库权限修改。旧 DB、DELETE 及 WAL 下的文件系统零副作用仍须实测。历史输出保护另见 C-H01。

`src/adapters/claude-code.ts:19-33,121-143` 对含 Manifest 的未绑定工作树只提供中性单行 `systemMessage`，不含 `hookSpecificOutput` 或任务、规则正文；无 Manifest 时静默。`src/core/scope/manifest.ts:493-510` 使用受根目录约束的文件读取。`test/v150-eval-gates.test.ts:282-329` 有相应协议断言。

`src/mcp/server.ts:535-593` 的 Standby 返回空工具和 `SCOPE_UNINITIALIZED`，直接捕获限于 `NotAGitRepositoryError`、`ScopeNotInitializedError`。未见直接吞掉路径、Manifest 解析或 SQLite 查询异常的分支；上游异常分类见 C-M01。

`src/mcp/server.ts:120-243` 声明七项工具：`carry_prime`、`carry_handoff_show`、`carry_handoff_save`、`carry_task_list`、`carry_task_claim`、`carry_task_done`、`carry_memory_propose`。禁止参数集合及检查见 `src/mcp/server.ts:58-61,387-391`，未发现增加模型自由切换项目或作用域的参数。

### D. Dogfood 与步骤 3 验证门禁

#### Four-cell 裁决与 v15 矩阵

`evals/agent-bench/four-cell.mjs:153-164,367-401,447-488` 及 `evals/agent-bench/cli.mjs:251-263` 的静态语义：

| 条件 | 行为 |
| --- | --- |
| 有旧通过、新失败 | 优先 `FAIL` |
| 无有效配对、配对键重复 | `INCONCLUSIVE` |
| 严格模式候选缺少基线已通过样本，或 `oldPassTotal === 0` | `INCONCLUSIVE` |
| 不同或未知摘要方案 | 默认拒绝不可比证据；诊断例外须与发布分离 |
| 缺少可证明不同的构建摘要 | 严格模式且未启用同构建诊断例外时拒绝 |
| 非法矩阵名、空矩阵参数 | 明确报错 |
| 指定矩阵缺失组合 | `INCONCLUSIVE` |
| 非 PASS 裁决 | 退出码 1 |

`--allow-same-binary` 是显式诊断例外，不应被当作发布证据。`--require-matrix v15` 管覆盖，不能替代严格性、证据类型及来源核对。D-B01 指的是正式验收契约不足，并非认为通用分析器的每个宽松选项本身都是错误。

`evals/agent-bench/fixtures.mjs:1687-1696` 定义四场景、两实验条件；`four-cell.mjs:460-470` 从有效配对计算覆盖，不是只检查目录存在。

| 场景 | treatment0 | ac-cli |
| --- | --- | --- |
| S12 — Clean Tree Natural L2 | 必须 | 必须 |
| S13 — Budget Crowded Ready vs L2 | 必须 | 必须 |
| S14 — Stale L1 Dead Anchor | 必须 | 必须 |
| S15 — Unbound Worktree Isolation | 必须 | 必须 |

#### 采集、信号与 CI

- `evals/dogfood.mjs:8-28` 对宿主使用白名单，对 Session、目录及运行标识做摘要。`evals/dogfood-extension.mjs:33-42` 提取有限动作，`evals/dogfood-hook.mjs:4-18` 限制动作，`evals/dogfood-opencode.mjs:9-21,39-78` 关联会话，`evals/herdr-dogfood.mjs:25-29` 使用样本构造函数。检查的正常路径未见主动持久化完整命令和原始目录。建议持久化入口也强制字段白名单。
- `evals/dogfood.mjs:128-138,167-180` 对典型终端进程组信号采用保持、清理及结果传播。其他信号来源、崩溃恢复及记录故障未实测，见 D-M01。
- `package.json:64-67` 将 typecheck、测试、评测及额外门禁测试串入 `prepublishOnly`；`.github/workflows/ci.yml:28-29` 接入评测及门禁自测。Windows 守卫见 D-L01。
- 门禁代码自测与真实候选版本的两臂实验是不同证据，前者不能替代后者。

## 五、核心不变量核验表

`PASS` 限于能从源码或差异确认的静态性质，不能解释为动态用例已通过。

| 核心不变量 | 裁决 | 依据与边界 |
| --- | --- | --- |
| Schema v8 零迁移 | **PASS** | `src/core/db/migrations.ts:21`，区间未修改迁移文件 |
| Manifest 零破坏性新键 | **PASS** | `src/core/scope/manifest.ts:39,372`，区间未改该文件 |
| MCP 七工具上限 | **PASS** | `src/mcp/server.ts:120-243` |
| 禁止模型自由切换项目和作用域 | **PASS** | `src/mcp/server.ts:58-61,387-391` |
| prime 只读入口 | **PASS** | `src/core/prime/compiler.ts:1271,1658` |
| prime 静态前缀逐字节稳定 | **UNVERIFIED** | 编译器无区间变更，未进行字节对照 |
| memory lint 只读入口 | **PASS** | `src/core/memory/anti-rot.ts:345-353` |
| 历史 CLI 只读入口 | **PASS** | `src/core/history/read-only.ts:136,156,180,207,255` |
| 旧 DB、DELETE、WAL 下绝对零写库、零磁盘副作用 | **UNVERIFIED** | 未执行数据库及文件系统前后快照测试 |
| 不改证据字段、不回填历史伪快照 | **PASS** | `anchor-snapshot.ts:11-17`；`anti-rot.ts:69-98` |
| 锚点读取根目录及大小约束 | **PASS** | `anchor-snapshot.ts:17,121-146` |
| Lesson 写前密钥扫描和 MemoryTrap 预防 | **PASS** | `workflow-commands.ts:358-373` |
| 敏感内容绝不进入任意持久化或审计出口 | **UNVERIFIED** | 未执行全链路验证，历史输出另见 C-H01 |
| 修订不得自行激活 | **PASS** | `memory-repo.ts:2047-2056,2082` |
| confirm 人工权限及锁 | **PASS** | `memory-repo.ts:1548-1589` |
| archived、superseded 终态保护 | **PASS** | `memory-repo.ts:914,1368,1800-1818` |
| Lesson 组合事务 | **FAIL** | B-B01 |
| Lesson 请求幂等、数量预算 | **FAIL** | B-H01、B-M01 |
| 历史全字段递归脱敏与控制字符处理 | **FAIL** | C-H01 |
| all-scopes 当前项目边界 | **PASS** | `audit-repo.ts:63-74` |
| Claude 未绑定工作树协议隔离 | **PASS** | `claude-code.ts:121-143` |
| Standby 直接异常白名单 | **PASS** | `server.ts:590-593` |
| Standby 全链路 Fail-Closed | **UNVERIFIED** | C-M01，需故障注入 |
| 非交互全局写入基础门禁 | **PASS** | `setup-command.ts:235-237`；`shared.ts:85-87` |
| 全局写入与卸载严格绑定批准计划 | **FAIL** | A-H02 |
| 八宿主真实兼容性 | **UNVERIFIED** | 未运行真实宿主；建议 Grok 降级 |
| X-01 基础四格及矩阵计算 | **PASS** | `four-cell.mjs:447-488` |
| X-01 正式发布证据完整性 | **FAIL** | D-B01、D-M02 |
| Dogfood 私有路径和命令零泄漏 | **UNVERIFIED** | 正常路径静态观察积极，未覆盖所有入口与故障 |
| CI、prepublishOnly 接入 | **PASS** | `package.json:64-67`；`ci.yml:28-29` |
| DEC-07 整体发布验收 | **FAIL** | 存在未解除的阻断项 |

## 六、本轮未验证项与适用假设

### UNVERIFIED

| 编号 | 未验证项 | 原因 |
| --- | --- | --- |
| U-01 | TypeScript 类型检查、构建 | 纯静态审查 |
| U-02 | 全量单元及集成测试 | 未建立隔离归档运行环境 |
| U-03 | 四组专项测试实际结果 | 只检查源码及断言 |
| U-04 | 八宿主真实版本兼容性 | 未执行外部宿主 |
| U-05 | 并发文件及配置变化 | 未做动态并发测试 |
| U-06 | 实际备份文件与目录权限 | 未创建备份 |
| U-07 | Windows 权限、软链及进程行为 | 未在 Windows 运行 |
| U-08 | 旧库、DELETE、WAL 文件副作用 | 未连接数据库 |
| U-09 | 多连接生命周期状态竞争 | 未执行并发事务测试 |
| U-10 | 日志、数据库及审计事件敏感内容 | 未产生运行时数据 |
| U-11 | MCP 实际握手和 Standby 故障分类 | 仅检查服务端和绑定源码 |
| U-12 | Dogfood 真实信号、崩溃恢复、退出状态 | 未运行包装器 |
| U-13 | X-01 真实两臂实验及八组合证据 | 审查对象为代码而非实验结果 |
| U-14 | 14 天 Dogfood 真实采集完整性 | 未访问个人使用记录 |
| U-15 | staticPrefixSha256 实际一致性 | 未运行 prime 或基准比对 |

### ASSUMPTION

1. 宿主配置布局与参数语义以仓库适配假设为起点，不能视为已通过真实版本验收。
2. 项目绑定及历史记录通常来自正常受支持的写入流程；异常数据相关结论为防御性建议。
3. POSIX 代码不能证明 Windows 行为。门禁自测也不能证明发布候选已完成实验。
4. 本轮为指定增量和必要调用链的独立静态复核，不是对全仓所有历史代码的重新认证，也不是多方综合裁决。

## 七、整改优先级与最终签收建议

### P0：RC 前必须完成

| 优先级 | 整改项 | 验收标准 |
| --- | --- | --- |
| P0-1 | B-B01、B-H01、B-M01 | 原子提交、全请求幂等、数量与总预算均通过拒绝及恢复测试 |
| P0-2 | D-B01、D-M02 | 发布模式完整证据契约生效，诊断或不合格数据不得获得签收 |
| P0-3 | C-H01 | 五类历史命令所有文本及结构化出口通过统一净化测试 |
| P0-4 | A-H01、A-H02 | 自动全局操作严格绑定批准对象与执行身份 |
| P0-5 | D-H01 | Journal 读写采用统一安全文件访问策略并完成平台验收 |
| P0-6 | Grok 单宿主降级 | 在取得持久化证明前不提供自动写入和卸载 |

### P1：正式发布前完成

- 补齐 OpenCode 卸载语义回读、外部宿主配置快照及真实版本验证。
- 收紧历史事件实体过滤和 Git 上游错误分类，补充胶囊锚点验证。
- 验证采集故障下的宿主退出状态保真，拆分 Windows 平台专属和平台无关测试。

### 两种放行路线

**路线 A：保守降级（推荐）。** 完成全部 P0 共性整改，对证据不足的宿主仅保留探测和手动指引。优点是将外部版本适配与共性安全整改分离，代价是部分宿主暂时不支持自动化。

**路线 B：八宿主完整放行。** 完成全部 P0 整改，为八宿主逐一提交真实版本、安装、卸载、配置保留、备份及失败恢复证据。保留完整体验，但跨平台验收工作量和 RC 时间不确定性更高。

### 最终裁决

| 裁决事项 | 结论 |
| --- | --- |
| 审计区间 | `9fc129f..46e073c` |
| 独立评审结论 | **BLOCK (FIX BEFORE RC)** |
| 问题统计 | Blocker 2，High 5，Medium 8，Low 1 |
| 建议单宿主降级 | `grok-build` |
| 允许直接进入 RC | **否** |
| 允许宣称 X-01 正式验收完成 | **否** |
| 动态复测 | **UNVERIFIED** |
| 最终签收提交 SHA | 待整改及复审后绑定 |

**本轮不予签收 `46e073c` 作为 v1.5.0 RC 发布基线。** 建议完成 Blocker 与 High 整改，按任务卡规定执行隔离复测，再对修复增量独立复审。宿主降级不能替代 Handoff 事务完整性、历史输出净化及 X-01 发布证据完整性的整改。

---

## 六、Claude 独立审计原文

> 本轮已由 GLM + OpenAI 双盲覆盖，未派发 Claude。

---

## 七、主脑综合裁决与修复闭环记录（Round 1 裁决，2026-12-21）

### 7.1 双盲评审总览与核心共识

本轮（Round 1）针对 `audited_range: 9fc129f..46e073c` 独立派发 **GLM**（静态审查 + 隔离临时目录 170/170 + 11/11 + 8/8 动态实测）与 **OpenAI**（严格独立静态审查）执行双盲复核，两份原文均通过脱敏扫描（0 命中）并完整归档于第 4–5 节（DeepSeek 为步骤 3 实施方，本轮回避；Claude 未派发）。

- **独立结论**：GLM 给出 **`PASS WITH MINOR FIXES`**（0 Blocker / 0 High / 1 Medium / 5 Low）；OpenAI 给出 **`BLOCK (FIX BEFORE RC)`**（2 Blocker / 5 High / 8 Medium / 1 Low）。
- **主脑裁决结论**：**暂不放行 RC（`FIX BEFORE RC`）**。虽然 Schema v8、Manifest 兼容性、MCP 7 工具上限、记忆终态保护、Claude Hook 隔离与 Standby 白名单等核心架构不变量均获双盲确认，但两方独立收敛出 **4 组高度重叠的真实缺陷**，必须在切 `v1.5.0-rc.1` 前清零并执行增量复审。

### 7.2 8 个全局 MCP 宿主最终放行 / 降级裁决

| 宿主 ID | GLM 评级 | OpenAI 评级 | 主脑终裁 | 处理要求 |
| :--- | :--- | :--- | :--- | :--- |
| `codex-cli` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 随共享层 `uninstallSetup` 批准计划绑定加固 |
| `opencode` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 补直接卸载写后语义回读（OpenAI `A-M02`） |
| `antigravity` | PASS WITH MINOR FIXES | PASS WITH MINOR FIXES | **保留自动写入** | 补 `buildVerifiedHostChildEnv` 显式重定向守卫或锁定注释与单测（GLM `A-L1`） |
| `pi` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 随共享层 `uninstallSetup` 批准计划绑定加固 |
| `claude-code` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 随共享层 `uninstallSetup` 批准计划绑定加固 |
| `gemini-cli` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 随共享层 `uninstallSetup` 批准计划绑定加固 |
| `github-copilot` | PASS | PASS WITH MINOR FIXES | **保留自动写入** | 随共享层 `uninstallSetup` 批准计划绑定加固 |
| **`grok-build`** | PASS WITH MINOR FIXES（`A-L2`） | **DOWNGRADE_TO_PROBE_ONLY** | **`DOWNGRADE_TO_PROBE_ONLY`** | **按终局逐宿主降级规则**：关闭自动全局写入/卸载，仅保留只读探测与手动命令提示（TOML 无磁盘语义核验 + 文本列表 + XDG 路径提示不一致），待真实 TOML 磁盘解析与版本实测后再议 |

### 7.3 必改项（B3-F1 至 B3-F5，RC 前清零）与延后项划分

**RC 前必改（已拆入修复实施卡 `docs/reviews/2026-12-21-v150-b3-fix-implementation-task-card.md`）**：
1. **B3-F1（合并 GLM `B-M1`/`B-L1` + OpenAI `B-B01`/`B-H01`/`B-M01`）**：将 `ac handoff save --lesson` 下沉为单一 SQLite 事务（交接 + 全部 lesson 原子提交/回滚）；规范化 lessons 纳入请求级幂等指纹（同键不同 lessons 拒收冲突，同键同 lessons 完整重放）；新增 `MAX_HANDOFF_LESSONS = 8` 与组合总 Token 预算硬上限（CLI + 核心共享强制）。
2. **B3-F2（合并 GLM `C-L1`/`C-I1` + OpenAI `C-H01`/`C-M02`）**：在 `src/core/history/read-only.ts` 对全部历史字符串（含 JSON/JSONL 出口、对象键与 `ac scope list` 顶层字段）统一执行密钥遮罩 + Bidi/C0-C1 控制符剥除（保留多行正文合法 `\n`）；为 `task log` / `memory history` 的审计查询补 `entityType` 谓词限定。
3. **B3-F3（合并 GLM `A-L1`/`A-L2` + OpenAI `A-H02`/`A-M02`/Grok 降级）**：① 将 `grok-build` 降级为仅探测 + 手动提示（禁用自动全局 add/remove）；② 为 `ac setup --uninstall --global` 补齐与 `applySetup` 对等的先探测、明确展示目标列表并传入 `approvedPlan` 漂移阻断；③ 为 OpenCode 直接卸载补写后只读语义回读验证；④ 为 `antigravity` 补显式重定向环境变量守卫与测试。
4. **B3-F4（合并 GLM `D-L1` + OpenAI `D-B01`/`D-M02`）**：强化 `evals/agent-bench/four-cell.mjs` `--strict` 完整性门禁——① 校验单臂内 `acBinSha256` 同质（`MIXED_BUILD_WITHIN_ARM`）；② 校验 `acBinSha256` 64 位十六进制格式；③ 要求 `typeof score.outcome?.passed === "boolean"`（拒绝畸形评分布尔强转，`INVALID_SCORE_SCHEMA`）；④ `--strict` 下将 `directDbReadDetected` / `hostModeMismatch` 数据质量违规升级为 `INCONCLUSIVE`（`DATA_QUALITY_VIOLATION`）。
5. **B3-F5（OpenAI `D-M01` 轻量化处理）**：在 `evals/dogfood.mjs` 的退出处理路径中隔离遥测记录/清理异常，确保采集故障绝不覆盖或篡改被包装宿主的真实退出码。

**明确不纳入 RC 阻断（按单人克制原则记录留档 / 延后至 v1.5.x）**：
- **OpenAI `A-H01`（宿主二进制内容哈希固定）**：GLM `A-I2` 已核验现有 `canonicalPath + dev + ino` TOCTOU 复核在单用户本地非 OS 沙箱威胁模型下已足够，无需引入重型二进制签名/哈希缓存（但 `approvedPlan` 绑定将同步覆盖 `uninstallSetup`）。
- **OpenAI `D-H01`（`evals/dogfood.mjs` 跨平台 FD 原语重写）**：`evals/dogfood.mjs` 为仓内自用采集脚本（不随 npm `files` 分发），现有 `O_APPEND|O_CREAT|O_WRONLY|O_NOFOLLOW` + `0600` + `lstatSync` 检查已足够，仅补 `B3-F5` 退出码保护。
- **OpenAI `B-M02`（胶囊 commit 对象存在性校验）与 `C-M01`（`git-scope.ts` 上游错误细分）**：均属低概率边界或超出本区间改动文件，延后至 v1.5.x。
- **OpenAI `D-L01`（Windows 守卫粒度）**：先待步骤 6 推送后观察真实 3-OS CI `windows-latest` 结果再决定是否进一步拆分。

### 7.4 最终签收结论（已由 Round-3 正式签收绑定）
- **当前状态**：`SIGNED OFF (B3 PASS @ 4647e64)`（详见第十一至十三节）
- **签收提交 SHA**：**`4647e64`**（GLM `PASS` + OpenAI `PASS WITH MINOR FIXES`，0 Blocker / 0 High / 0 Medium）


---

## 八、Round-2 定向增量复审：GLM 独立审计原文（`46e073c..39e99ed`）

> 说明：以下为 GLM 针对修复提交 `39e99ed` 独立复审报告原文（脱敏扫描 0 命中，完整原样归档）。

# AgentCarry v1.5.0 B3 定向代码审计 Round-2（增量复审与签收）

- **审计模型**：GLM（glm-5.4）
- **审计日期**：2026-12-22
- **复审增量**：`46e073c..39e99ed`（23 文件，+1841 / −206）；完整 B3 区间 `9fc129f..46e073c`（Round-1）→ `..39e99ed`（Round-2）
- **签收绑定 SHA**：`39e99ed`
- **纪律声明**：严格只读；未修改仓库任何文件、未 `commit/push`、未触碰全局宿主配置或全局 `ac`；全部动态复测在 `/tmp` 独立 detached worktree 内完成并已清理；主工作树 `dist/` 零污染（201 文件 mtime 均为 12-21 原始 build，今日 0 修改）；报告零本机路径/用户名/凭据。

### 1. 复核范围与方式

#### 1.1 静态审查
逐行核查 `git diff 46e073c..39e99ed` 全部 23 文件；对照 `docs/reviews/2026-12-21-v150-b3-fix-implementation-task-card.md` 验收项与 Round-1 归档 §3/§7 原始缺陷定义（OpenAI `B-B01`/`D-B01`/`A-H02`/`B-H01`/`C-H01`/`A-M02`/`B-M01`/`C-M02`/`D-M01`/`D-M02` + GLM `B-M1`/`B-L1`/`C-L1`/`C-I1`/`A-L1`/`A-L2`/`D-L1`）。重点验证嵌套 `DbAdapter.transaction` SAVEPOINT 语义、`stableJson` 指纹确定性、`checkRedirect` 三态守卫、`approvedPlan` 与 `applySetup` 对称性、`--strict` 无反向 flag。

#### 1.2 动态复测（均在 `/tmp` 独立 detached worktree @ `39e99ed`，`npm ci` + `npm run build` 后执行）

| # | 命令 | 结果 |
| :--- | :--- | :--- |
| 1 | `npm run typecheck` | exit 0，**0** TS 错误 |
| 2 | `XDG_CONFIG_HOME=/tmp/ac-external-xdg-test npm test` | exit 0，**175/175 pass**，0 fail，0 skipped（原 170 + 5 新增） |
| 3 | `env -u XDG_CONFIG_HOME node --test test/v151-setup-auto-native.test.ts` | exit 0，**21/21 pass** |
| 4 | `npm run evals` | exit 0，**6/6 PASS**，`CACHE_PREFIX_STABILITY uniquePrefixHashes=1` |
| 5 | `npm run test:eval-gates` | exit 0，**ALL 11/11 CHECKS PASSED** + dogfood-self-test **9/9** |
| 6 | 洁净副本（无 `.omp/`）`node --test evals/dogfood-self-test.mjs` | exit 0，**9/9 pass**，副本已删除 |

**审计探针**（临时测试文件，仅置于 `/tmp` worktree，已删除；未进入任何提交）：

| 探针 | 目的 | 结果 |
| :--- | :--- | :--- |
| P1 | CLI 路径 secret-body handoff → `handoff.write_blocked_secret` 是否持久化 | `39e99ed` **PERSISTED=false**（auditEvents=2）；直接 `store.saveHandoff` 对照 **PERSISTED=true**（auditEvents=3） |
| P1-base | 同 P1 操作在 `46e073c` 基线 detached worktree 复现 | **PERSISTED=true**（auditEvents=3）→ 确认 `39e99ed` 引入回归 |
| P2 | 绕过 CLI 直接 `store.saveHandoffWithLessons` 传 9 条 lessons | `StoreError HANDOFF_LESSON_LIMIT`，handoffs=0 / memories=0 / auditEvents 不变 |
| P3 | 同键：一致重放 / 顺序调换 / 减 1 条 / 增 1 条 | 一致 → `replayed=true`，`lessons[].replayed=[true,true]`；三种变更均 exit 1 `Idempotency key … different request`，行数计数不变 |

#### 1.3 未验证项
- **`UNVERIFIED`**：Windows 平台行为（本轮 Linux 单平台，待 Step 6 真实 3-OS CI）。
- **`UNVERIFIED`**：真实 8 宿主二进制实际执行（本轮以 mock/模拟宿主测试为准，与 Round-1 同）。

### 2. 逐项裁决表

| 项 | 裁决 | 关键证据（`file:line` @ `39e99ed`） |
| :--- | :--- | :--- |
| **B3-F1** handoff+lesson 原子事务 / 幂等 / 上限 | **PARTIAL** | 单一事务（`state-store.ts:229` + `node-sqlite-adapter.ts:131-212` SAVEPOINT）；上限双重强制（`types.ts:16-17` `8`/`1200`，CLI 与核心均校验）；幂等指纹纳入有序 lessons（`handoff-repo.ts:42,88`）；❌ **R2-NEW-01**：CLI 一律改走 `saveScopedHandoffWithLessons`（`workflow-commands.ts:383`），`saveHandoff` 内层拒绝审计事件被外层 `ROLLBACK` 撤销。 |
| **B3-F2** 历史只读全字段净化 + `entityType` | **CLOSED** | `sanitizeHistoryControlChars`（`secret-scanner.ts:171-180`）+ `redactHistoryString`（`read-only.ts:43-47`）+ `Object.defineProperty`（`read-only.ts:69-75`）+ 5 出口与 `scope` 净化 + `audit-repo.ts:45-84` 参数化 `entity_type = ?`。 |
| **B3-F3** 原生全局 MCP 安全收口 | **CLOSED** | `grok-build` 降级仅探测与手动提示；CLI 卸载预览与 `approvedPlan` 绑定；OpenCode 写后回读；`antigravity` `GEMINI_CLI_HOME`/`XDG_CONFIG_HOME` 守卫。 |
| **B3-F4** `four-cell.mjs` 严格门禁 | **CLOSED** | `HEX64_RE`、`MIXED_BUILD_WITHIN_ARM`、`INVALID_SCORE_SCHEMA`、`DATA_QUALITY_VIOLATION` 均接入严格模式。 |
| **B3-F5** `dogfood.mjs` 退出码保真 | **CLOSED** | `safeRecord` 隔离 5 处遥测与 `rmSync` 清理，`finish(child)` 无条件传播宿主状态。 |
| **不变量** | **CLOSED** | `SCHEMA_VERSION = 8`、`ALLOWED_MANIFEST_KEYS` 零新键、MCP 7 工具与 `FORBIDDEN_MCP_ARG_KEYS` 未动、历史只读零写库、PII 0 泄露。 |

### 3. 新增回归 / 残余问题列表

**0 Blocker / 0 High / 1 Medium / 0 Low**（+ 2 Info + 1 治理观察）

- **Medium · R2-NEW-01**：`ac handoff save` CLI 路径安全拒绝审计事件被组合事务回滚（`workflow-commands.ts:383`、`state-store.ts:229`、`handoff-repo.ts:117-150,267-269`）。P1 探针实测 `39e99ed` CLI `PERSISTED=false`、`46e073c` CLI `PERSISTED=true`。建议外层事务外补写拒绝审计或无 lesson 退回 `saveScopedHandoff` 并补 CLI 路径回归单测。
- **Info · R2-INFO-01**：`projectAuditEvent` 的 `entityType`/`actorType` 由 SQLite `CHECK` 锁定枚举值域，为合理防御分层。
- **Info · R2-INFO-02**：`redactHistoryString` 先扫描后净化，若密钥被 Bidi 打断则净化后可能重组；可选改为先净化后扫描。
- **治理观察**：OpenAI `A-M01`（探测/备份/执行统一文件快照约束）在 Round-1 §7.3 既未列入必改也未列入延后，建议主脑补裁决归属。

### 4. 最终签收裁决

- **结论**：`PASS WITH MINOR FIXES`（附 `R2-NEW-01` 在 `v1.5.0-rc.1` 切出前修复条件）
- **允许进入 Step 5 / `v1.5.0-rc.1`**：是（附条件）
- **签收 SHA**：`39e99ed`

---

## 九、Round-2 定向增量复审：OpenAI 独立审计原文（`46e073c..39e99ed`）

> 说明：以下为 OpenAI（GPT-6.3-Astra）针对修复提交 `39e99ed` 独立复审报告原文（脱敏扫描 0 命中，完整原样归档）。

# AgentCarry v1.5.0 B3 · Round-2 增量复审

**BLOCK｜0 Blocker / 3 High / 6 Medium / 2 Low。** 不签收 `39e99ed`，不得以其作为 B3 通过基线进入 Step 5 或 `v1.5.0-rc.1`。主要依据：实测未获批准的新宿主二进制执行了卸载、历史净化重组出明文密钥模式、同一摘要可通过严格异构构建门禁。

### 范围与复测

- 执行 `git show --stat 39e99ed`、`git diff 46e073c..39e99ed`，按文件核对 23 个文件（+1841/−206），对照 `2034878` 归档任务卡；以 `9fc129f..39e99ed` 复核架构边界。`git diff --check 46e073c..39e99ed` 通过。四项已裁决延后事项不重开。
- Linux / Node v24.22.3，`git archive 39e99ed` 导入独立临时目录，复制现有依赖，隔离 HOME，仅在副本执行下列命令。使用模拟宿主、合成数据和临时数据库；目录已清理，主树状态未变，未在主树构建或测试。

| 命令 | 结果 |
|---|---|
| `npm run build` | 通过 |
| `node --test test/v150-eval-gates.test.ts test/v151-setup-auto-native.test.ts test/v160-m3-memory-antirot.test.ts test/v160-m4-history-worktree.test.ts evals/dogfood-self-test.mjs` | 46/46，0 跳过 |
| `node --test test/memory-security.test.ts` | 10/10，0 跳过 |
| `node evals/agent-bench/self-test.mjs` | 11/11 checks |

另用 `node --input-type=module` 和子进程定向复测，反例见下。**UNVERIFIED**：全量套件、真实宿主及跨平台 CI、清理失败单独故障注入。已有测试通过不覆盖下列反例。

### 逐项裁决

| 项 | 判定 | 证据与边界 |
|---|---|---|
| F1 原子性、预算、幂等 | PARTIAL | `src/cli/commands/workflow-commands.ts:357-399`、`src/core/verify/workflow.ts:158-185`、`src/core/db/state-store.ts:224-282`、`src/core/db/node-sqlite-adapter.ts:145,196-213`：共享校验、外事务与 SAVEPOINT 对抛错有效。`src/core/db/types.ts:16-17`、`src/core/db/handoff-repo.ts:42,78-99`：8/1200 及 trim 后有序数组指纹。`test/v160-m3-memory-antirot.test.ts:983-1136` 覆盖第二条存储失败、原活动项、重放与三种冲突。仍有 M1–M4。 |
| F2 五类只读历史 | PARTIAL | `src/security/secret-scanner.ts:166-181`、`src/core/history/read-only.ts:43-78,114-130,145-151,165-175,189-199,216-224,264-295`：值、键、顶层 scope 净化，保留换行/制表，`defineProperty` 避免原型 setter。`src/core/db/audit-repo.ts:45-84` 两条 SQL 均参数化限定类型，调用点 `:173,197` 分别传 task/memory。`test/v160-m4-history-worktree.test.ts:495` 覆盖五出口。仍有 H2、L1。 |
| F3 原生全局 MCP | PARTIAL | `src/adapters/host-native-mcp.ts:38-46,104-150,181-186,1059-1066,1165-1196,1213-1222,1343-1364`：仅 Grok 禁自动增删，其余七宿主保留能力；Antigravity 两变量守卫、OpenCode 严格解析与预期内容回读有效。`src/cli/commands/setup-command.ts:283-323` 先预览再确认并传计划。`src/adapters/setup.ts:1710-1725,1948-2046` 拒绝新增、后配置、检查时已漂移的目标；仍缺失则跳过，手动宿主不写。`test/v151-setup-auto-native.test.ts:1904,2372,2574`。仍有 H1、M5。 |
| F4 严格评测门禁 | PARTIAL | `evals/agent-bench/four-cell.mjs:44,119-138,190-208,233-251,401-406,476-500`：格式、单臂集合、布尔类型与已检出数据质量违规均有门禁。`evals/agent-bench/self-test.mjs:1879`、`test/v150-eval-gates.test.ts:283` 覆盖常规反例。仍有 H3、M6。 |
| F5 宿主退出保真 | PARTIAL | `evals/dogfood.mjs:41-53,141-144,160-168,182-197`：记录和清理独立捕获，随后传播退出码或信号。`evals/dogfood-self-test.mjs:137,271-291` 覆盖正常诊断通道下的记录失败和信号。仍有 L2。 |
| 架构不变量 | PARTIAL | 结构项 CLOSED：`src/core/db/migrations.ts:21` 仍为 8，`src/core/scope/manifest.ts:39` 键集未变，`src/mcp/server.ts:58,122-243,387-396` 仍为 7 工具且禁参未放松。五历史入口均 `readOnly: true`，见 `src/core/history/read-only.ts:145,165,189,216,264`。无新增只读写库证据；安全无退化不成立，见 H1、H2、M4。 |

### 新增回归与残余问题

#### High（3）

1. **H1 卸载中途重新信任变化后的二进制。** `src/adapters/setup.ts:2020-2047,2088-2097` 校验后又探测，未将批准身份传给 remove；`src/adapters/host-native-mcp.ts:1233-1238,1390-1395` 重新取当前身份作为基准。实测模拟 Claude 在批准后首次 list 期间原子更新可执行文件，inode 改变，**新版本收到 remove，结果仍为 removed**。应贯穿传递批准身份，复探后及执行前均对原身份核验；验收要求新版本零 remove。
2. **H2 历史净化后可输出完整高置信密钥。** `src/core/history/read-only.ts:43-47,58,69-74` 只在净化前扫描；`src/security/secret-scanner.ts:174-180` 删除控制符后可能拼回完整模式。实测合成令牌前缀中插入 RLO，原串命中 0，净化后键和值分别命中 1，均未遮罩。应原串和净化串任一命中即整字段遮罩。
3. **H3 同一摘要仅改变大小写即可严格 PASS。** `evals/agent-bench/four-cell.mjs:44,412,430,445,476-479` 接受大小写却按原字符串比较。实测同一 scheme、两臂分别为同一 64 位 hex 的大小写表示、均通过，`strict:true` 返回 `PASS / 0 / []`。校验后统一大小写再比较和建集合。

#### Medium（6）

1. **M1 核心总预算按占位 ID 低估。** `src/core/handoff/lessons.ts:15-16,92-98,134-140`、`src/core/db/state-store.ts:230-256`、`src/core/verify/policy.ts:8`。实测合法 100 字符 handoffId、8 条各 223 个 ASCII 字符，预检 1008，数据库 8 条合计 **1240**。核心应按真实 ID 及最终字段复算，超限整笔回滚。
2. **M2 两个公开入口共用指纹却不执行相同写入。** `src/core/db/types.ts:327-336`、`src/core/db/state-store.ts:216-217,244-273`、`src/core/db/handoff-repo.ts:89-99`。实测 `store.saveHandoff` 传 lessons 仅写交接，再用同键同参调用 `saveHandoffWithLessons` 得到交接 `replayed=true`、lesson `replayed=false`。普通入口应拒绝携带 lessons 或统一路由至组合事务。
3. **M3 隔离态被当成提案成功提交。** `src/security/write-gate.ts:469-475`、`src/core/db/memory-repo.ts:293-319,383-390`、`src/core/db/state-store.ts:256-281`。SDK 指定外部来源，实测返回 `quarantined` 并落库，交接一并提交。组合入口须检查写门禁返回态，不能只捕获异常。
4. **M4 无 lesson 的 CLI 拒写审计丢失。** `src/cli/commands/workflow-commands.ts:383-399` 无条件进入外事务；`src/core/db/handoff-repo.ts:119-145,273-274` 先记阻断事件再抛错，外事务将事件回滚。影响 `src/core/stats/stats.ts:472`。至少无 lesson 时恢复既有拒写审计，勿持久化敏感正文。
5. **M5 全局确认清单混入仓库动作。** `src/cli/commands/setup-command.ts:288-296` 仅按宿主 ID 筛选，本地 hook/MCP 同样入选并虚增计数。应按全局动作标识筛选，保留全局手动项。
6. **M6 非布尔 B 侧评分伪造回归。** `evals/agent-bench/four-cell.mjs:136,315-319,492-494,528-530`。实测 A 为 true、B 为字符串 `false` 时，记入 `oldPassNewFail=1` 并判 `FAIL / 1`，而非 `INCONCLUSIVE / 1`。无效评分不得进入四格统计，另保留真实有效回归的阻断优先级。

#### Low（2）

1. **L1 净化键碰撞静默丢字段。** `src/core/history/read-only.ts:69-74` 设置可重定义属性导致同名或遮罩键静默覆盖。使用不泄露原键的确定性消歧后缀。
2. **L2 诊断通道故障仍能覆盖退出码。** `evals/dogfood.mjs:42-50,193-197` 告警写 stderr 未隔离异步 EPIPE。应隔离告警通道错误并补断管测试。

### 最终签收

**BLOCK，不签署基线 SHA。** 优先修复 H1–H3，补齐组合事务、审批展示、评分及诊断边界回归测试；在新提交的隔离副本重跑上述测试与反例后再审。

---

## 十、主脑 Round-2 综合裁决与全量清零修复（2026-12-22）

### 10.1 Round-2 裁决结论
- **采纳 OpenAI `BLOCK` 裁决（不签署 `39e99ed`）**：OpenAI 与 GLM 双盲独立通过动态反例探针证实 **3 High + 6 Medium + 2 Low**（其中 `R2-NEW-01` 与 `M4`、`R2-INFO-02` 与 `H2` 两方独立收敛），全部为真实边界缺陷。
- **补齐 Round-1 `A-M01` 治理归属**：OpenAI Round-1 `A-M01`（探测/备份/执行统一文件快照约束）对需调用外部原生宿主 CLI 的路径在架构上无法跨进程共享 FD，直写路径（OpenCode）已具备 CAS 快照与写后语义回读；正式将其归档为 **延后至 v1.5.x**，消除追踪缺口。

### 10.2 全部 11 项问题清零实施对照（在独立 worktree `fix/v150-b3-audit-round2` 完成，待提交合并与 Round-3 签收）

| 编号 | 级别 | 修复位置 | 清零方案与回归验证 |
| :--- | :---: | :--- | :--- |
| **H1** | High | `src/adapters/host-native-mcp.ts`, `src/adapters/setup.ts` | `applyNativeHostMcpRemove` 新增 `expectedBinaryIdentity`（与 `applyNativeHostMcpAdd` 对称）；`uninstallSetup` 在 `probeNativeHostMcp` 后立即复核原身份并贯穿传入；补模拟 `mcp list` 期间原子 `mv` 替换二进制的回归测试（新版收到 0 次 `remove`）。 |
| **H2** | High | `src/core/history/read-only.ts` | `redactHistoryString` 先净化再对**原串与净化串**双向扫描，任一命中即整字段替换为 `[REDACTED_SECRET]`；补 RLO 切分令牌前缀回归单测。 |
| **H3** | High | `evals/agent-bench/four-cell.mjs` | 新增 `normalizeBuildSha`，对合法 64 位 hex 统一 `.toLowerCase()` 后再入集合与跨臂比对；补大小写同摘要回归单测（必判 `INCONCLUSIVE` + `SAME_BINARY_BOTH_ARMS`）。 |
| **M1** | Medium | `src/core/db/state-store.ts` | `saveHandoffWithLessons` 循环内使用真实 `handoffId`/`eventId` 累加真实 `estimatedTokens`，超过 `MAX_HANDOFF_LESSONS_TOTAL_TOKENS (1200)` 立即抛 `StoreError` 整笔回滚；补 100 字符 `handoffId` + 8×223 ASCII 反例测试。 |
| **M2** | Medium | `src/core/db/types.ts`, `handoff-repo.ts`, `state-store.ts` | 从公开 `SaveHandoffInput` 移除 `lessons`，`store.saveHandoff` 运行时拒绝携带非空 `lessons`（抛 `USE_SAVE_HANDOFF_WITH_LESSONS`）；补单测。 |
| **M3** | Medium | `src/core/db/state-store.ts` | `saveHandoffWithLessons` 检查每次 `createMemoryEntry` 返回 `state === "proposed"`，非 `proposed`（如 `quarantined`）抛 `SecurityGateError` 触发整笔回滚；补低信任 `external:web` 反例测试。 |
| **M4 / R2-NEW-01** | Medium | `src/core/db/handoff-repo.ts`, `state-store.ts`, `workflow-commands.ts` | 无 lesson 路径直走 `saveScopedHandoff` 零回归；有 lesson 路径当 handoff 触发 `SECRET_DETECTED` 导致外层回滚时，在事务外通过 `recordBlockedHandoffSecret` 独立持久化脱敏的 `handoff.write_blocked_secret` 审计事件；补无/有 `--lesson` 双路径 CLI 回归单测。 |
| **M5** | Medium | `src/cli/commands/setup-command.ts`, `src/adapters/setup.ts` | 仅按 `scope === "global_host" || id === "host-<hostId>-global-mcp"` 筛选全局预览动作与 `approvedPlan` 映射，排除仓库级本地 hook/MCP；补共存本地 hook 与全局 MCP 确认清单单测。 |
| **M6** | Medium | `evals/agent-bench/four-cell.mjs` | 任一侧 `!outcomeSchemaValid` 的配对记为 `cell: "invalidScore"`，不进入 `oldPassNewFail`/有效覆盖统计；单畸形 B 侧必判 `INCONCLUSIVE`，并验证真实有效回归共存时仍优先判 `FAIL`。 |
| **L1** | Low | `src/core/history/read-only.ts` | 净化后键名冲突时自动追加确定性无泄露后缀 `#2`/`#3` 并经 `Object.defineProperty` 写入；补同名及双密钥键碰撞单测。 |
| **L2** | Low | `evals/dogfood.mjs` | 为 `process.stderr` 注册空错误监听器并 `try/catch` 包裹 `warnIsolated` 写入；补父进程关闭 stderr 读端触发 EPIPE 仍保真退出码 42 的回归单测。 |

### 10.3 当前状态
- **当前状态**：`MERGED AS 4647e64 & SIGNED OFF IN ROUND-3 (B3 PASS)`
- **签收提交 SHA**：**`4647e64`**（见第十一至十三节）。


---

## 十一、Round-3 定点复验与签收：GLM 独立审计原文（`39e99ed..4647e64`）

> 说明：以下为 GLM（glm-5.4）针对提交 `4647e64` 独立复审报告原文（脱敏扫描 0 真实敏感命中，零本机路径/用户名/真实凭据，完整原样归档）。

# AgentCarry v1.5.0 B3 定向审计 Round-3 —— 极简定点复验与最终签收

- **审计对象**：增量 `39e99ed..4647e64`（15 文件，+621/-83），commit `4647e64` `fix(handoff,history,setup,evals): close B3 Round-2 findings (H1-H3, M1-M6, L1-L2)`
- **审计模型**：glm-5.4
- **审计日期**：2026-12-22
- **纪律执行**：主工作树全程只读（HEAD `4647e64` 不变；`git status` 仅含审计前已存在的未跟踪审计卡；主仓 `dist/` 14 天 Dogfood 基线 mtime 未变）。动态复测全部在 `git archive 4647e64` 导出的 `/tmp` 隔离目录执行（`node_modules` 为**复制**而非软链，杜绝回写），完成后已彻底删除。无 `commit/push`，无主仓 `build/typecheck/test/evals`。
- **范围**：仅复核 R2 全部 11 项是否闭合 + 本增量是否引入新回归；未重开 R1 已延后事项（`A-M01`/`A-H01`/`D-H01`/`B-M02`/`C-M01`/`D-L01`）。

### 1. 隔离动态复测命令与结果

| # | 命令（均在 `<ISO>` = `/tmp` mktemp 目录内） | 结果 |
| :-: | :--- | :--- |
| 1 | `git archive 4647e64 \| tar -x -C <ISO> && cp -r <主仓>/node_modules <ISO>/ && ./node_modules/.bin/tsc -p tsconfig.json` | **BUILD_OK**，exit 0，3.0s |
| 2 | `node --test test/v150-eval-gates.test.ts test/v151-setup-auto-native.test.ts test/v160-m3-memory-antirot.test.ts test/v160-m4-history-worktree.test.ts` | **39/39 pass**，0 fail，exit 0 |
| 3 | `node evals/agent-bench/self-test.mjs` | **11/11 CHECKS PASSED**，exit 0 |
| 4 | `node --test evals/dogfood-self-test.mjs` | **10/10 pass**，exit 0（含 `wrapper preserves wrapped host exit code even when stderr pipe is closed (B3-R2 L2)`） |
| 5 | **独立对抗脚本**（审计方自写，非提交内测试）29 项变体：H2 ×4 + L1 ×5 + M1 ×2 + M2 ×2 + M3 ×2 + M4 ×5 + H3 ×2 + M6 ×5 + 邻接探针 ×2 | **29/29 PASS**，exit 0 |
| 6 | **H1 分层防御变体**：替换时机改为第 3 次 `mcp list`（即 `applyNativeHostMcpRemove` 内部探针，绕过新增 A 层） | **PASS**：outcome=`failed: Aborted claude-code removal: host binary changed.`，替换后二进制 **0 次** `mcp remove`，`~/.claude.json` 未动 |
| 7 | **M1 阈值刻画**：8×223 ASCII lesson，变更 `handoffId` 长度 | 预检（名义 ID）=1008/1200 放行；41/60/80 字符 ID → 正常保存 8 条 lesson（**无误拒**）；100 字符 ID → `HANDOFF_LESSONS_TOTAL_TOKEN_LIMIT`，0 行残留 |
| 8 | **M5 计划顺序证据**：`inspectSetup` 同一 `hostId` 产生 `host-claude-hook`(repo, 无 identity) 与 `host-claude-code-global-mcp`(global_host, 有 identity) | 新筛选顺序无关地选中 global_host 动作 |

> 所有测试均为真实执行，结果为脱敏后的实测输出；无 `UNVERIFIED` 项。

### 2. 12 项逐条裁决表

| # | 项目 | 裁决 | 关键证据（静态 + 动态） |
| :-: | :--- | :---: | :--- |
| 1 | **H1** 卸载中途二进制身份贯穿绑定 | **CLOSED** | 四层校验（探针前、探针后、`applyNativeHostMcpRemove` 内部探针前、spawn 前）；提交内测试 + 变体 #6 均确认新版收到 0 次 `remove`。 |
| 2 | **H2** 历史净化后双向密钥复扫 | **CLOSED** | `redactHistoryString` 双向扫描 raw 与 sanitized；RLO 在 KEY/数组 VALUE/JSON 字符串列均 `[REDACTED_SECRET]`。 |
| 3 | **H3** 构建摘要大小写规范化 | **CLOSED** | `normalizeBuildSha` 统一 64-hex 小写；同 hex 大小写与混合大小写跨臂均 `INCONCLUSIVE` + `SAME_BINARY_BOTH_ARMS`。 |
| 4 | **M1** 核心按真实 ID 复算总预算 | **CLOSED** | 事务内按真实 ID 累加 `actualTotalTokens`，100 字符 ID + 8×223 触发回滚；41/60/80 字符无误拒。 |
| 5 | **M2** 分离公开 `saveHandoff` / `saveHandoffWithLessons` | **CLOSED** | 类型层分离 + 运行时拒绝非空数组 `USE_SAVE_HANDOFF_WITH_LESSONS`。 |
| 6 | **M3** 拦截 `quarantined` 非 `proposed` 态 | **CLOSED** | `lessonResult.record.state !== "proposed"` 抛 `SecurityGateError` 触发整笔回滚。 |
| 7 | **M4** CLI 拒写审计保真 | **CLOSED** | 无/有 `--lesson` 双路径各 +1 `handoff.write_blocked_secret`，业务行零增，零明文。 |
| 8 | **M5** 全局确认清单不混入仓库本地动作 | **CLOSED** | 统一按全局动作标识筛选，顺序无关，排除 repo 动作并保留全局手动项。 |
| 9 | **M6** 非布尔 B 侧评分不伪造回归 | **CLOSED** | `cell="invalidScore"` 不进入四格计数与有效覆盖；真实回归共存仍优先 `FAIL`。 |
| 10 | **L1** 净化键碰撞无泄露消歧 | **CLOSED** | `#2/#3` 递增消歧，三路碰撞与双密钥键及 50 对碰撞全部保留且无原型污染。 |
| 11 | **L2** stderr 断管 EPIPE 不覆盖宿主退出码 | **CLOSED** | `process.stderr.on('error', ()=>{})` + `try/catch`，断管仍保留退出码 42。 |
| 12 | **架构不变量复核** | **HOLDS** | `SCHEMA_VERSION===8`、`ALLOWED_MANIFEST_KEYS` 6→6、MCP 7 工具、`FORBIDDEN_MCP_ARG_KEYS` 15→15、五历史入口 `readOnly: true`。 |

**11/11 CLOSED，0 PARTIAL，0 OPEN。**

### 3. 新发现问题列表

**0 Blocker / 0 High / 0 Medium / 1 Low**（非本增量回归）
- **Low · R3-NEW-L01**（`src/core/db/state-store.ts` / `src/core/handoff/lessons.ts:116`）：密钥仅在 `--lesson` 文本中时，安全阻止与零写入均成立但 `auditDelta=0`（`validateHandoffLessons` 在事务外抛错，未调用 `recordBlockedHandoffSecret`）。非阻塞，后续可顺手补约 10 行并加单测。

### 4. 最终签收裁决

- **结论**：**`PASS`** —— 允许签收 **`4647e64`** 作为 B3 审计通过基线，进入 Step 5 与 `v1.5.0-rc.1`。

---

## 十二、Round-3 定点复验与签收：OpenAI 独立审计原文（`39e99ed..4647e64`）

> 说明：以下为 OpenAI（GPT-6.3-Astra）针对提交 `4647e64` 独立复审报告原文（脱敏扫描 0 命中，完整原样归档）。

# AgentCarry v1.5.0 B3 Round-3 定点复验 · 4647e64

**PASS WITH MINOR FIXES**。允许签收 `4647e64` 为 B3 基线，进入 Step 5 与 `v1.5.0-rc.1`。11 CLOSED / 1 PARTIAL / 0 OPEN。M2 的非空 lesson 绕行已封堵，但运行时未拒绝空数组；另有一处评分明细显示歧义。均不改变受测事务或门禁裁决。

### 范围与隔离复测

已执行 `git show --stat 4647e64` 与 `git diff 39e99ed..4647e64`。前者 15 文件 +621/−83；后者 16 文件 +737/−83，差额仅为父提交 `2034878` 新增的 116 行任务卡。未重开 Round-1 延后项。

- Node v24.22.3，`git archive 4647e64` 独立临时目录（复制 `node_modules`、隔离 `HOME`/`TMPDIR`、`unset XDG_CONFIG_HOME`）：`npm run build` exit 0；49/49 通过，0 失败、0 跳过；另跑定向追加断言 3/3 与 1/1。临时目录已删除，主工作树零修改。

### 逐项裁决

| 项 | 裁决 | 证据 |
|---|---|---|
| H1 | CLOSED | `src/adapters/setup.ts:2047–2110`、`src/adapters/host-native-mcp.ts:1234,1398`：`list` 中原子替换触发身份漂移拒绝，新版 `remove` 0 次。 |
| H2 | CLOSED | `src/core/history/read-only.ts:43–49`：RLO 拆分前缀经 `events --jsonl` 输出，键、值、actorId 均为 `[REDACTED_SECRET]`。 |
| H3 | CLOSED | `evals/agent-bench/four-cell.mjs:46,116`：同一 64-hex 大小写跨臂，strict → INCONCLUSIVE、`SAME_BINARY_BOTH_ARMS`、exit 1。 |
| M1 | CLOSED | `src/core/db/state-store.ts:276–289`：100 字符 ID + 8×223 ASCII 命中真实 ID 复算的 1200 上限，三表行数不变。 |
| M2 | PARTIAL | `src/core/db/types.ts:324–335`、`src/core/db/state-store.ts:217–225`：非空数组被拒，但运行时 `saveHandoff({...base, lessons: []})` 返回成功（空数组不进入指纹）。 |
| M3 | CLOSED | `src/core/db/state-store.ts:307–313`：`sourceOrigin: "external:web"` 触发 `SecurityGateError`，三表计数不变。 |
| M4 / GLM R2-NEW-01 | CLOSED | `src/cli/commands/workflow-commands.ts:383–400`、`src/core/db/state-store.ts:324–326`、`src/core/db/handoff-repo.ts:282`：无/有 `--lesson` 两路均 exit 1，各 +1 `handoff.write_blocked_secret`，零明文、零业务写入。 |
| M5 | CLOSED | `src/cli/commands/setup-command.ts:288–300`、`src/adapters/setup.ts:1933–1943`：全局计数 1，含 `.claude.json`、不含 `settings.local.json`，保留 Grok `manual_only`。 |
| M6 | CLOSED | `evals/agent-bench/four-cell.mjs:319–331,482,545`：A=true/B=`"false"` 时 `oldPassNewFail=0`、strict → INCONCLUSIVE；真实回归共存时 `FAIL` 优先。 |
| L1 | CLOSED | `src/core/history/read-only.ts:70–83`：同名与双密钥键保留至 `#2`/`#3`，无明文泄露。 |
| L2 | CLOSED | `evals/dogfood.mjs:41–56`、`evals/dogfood-self-test.mjs:160–183`：关闭 stderr 读端 + 遥测失败仍保留退出码 42。 |
| 架构不变量 | CLOSED | `SCHEMA_VERSION=8`、manifest 键集未变、MCP 7 工具与禁参未动、五历史入口 `readOnly: true`。 |

### 新发现与签收条件

**0 Blocker / 0 High / 0 Medium / 2 Low**（非阻断，可随 Step 5 修正）：
- **R3-L01 · M2 边界**：空数组 `lessons: []` 仍可经普通 `saveHandoff` 写入；建议按字段存在（`"lessons" in input && input.lessons !== undefined`）拒绝。
- **R3-L02 · M6 明细**：`evals/agent-bench/four-cell.mjs:141,341,677` 畸形 B 值在 Markdown 明细表中仍渲染为 `PASS | FAIL | invalidScore`；建议无效侧渲染为 `INVALID`。

---

## 十三、B3 定向代码审计最终签收记录（主脑闭环，2026-12-22）

| 项目 | 最终结果 |
| :--- | :--- |
| **完整审计区间（`audited_range`）** | `9fc129f..4647e64`（经 Round-1 审计 → Round-1 修复 `39e99ed` → Round-2 复审 → Round-2 修复 `4647e64` → Round-3 定点复验） |
| **独立双盲签收结论** | **GLM**：`PASS`（0B/0H/0M/1L）；**OpenAI**：`PASS WITH MINOR FIXES`（0B/0H/0M/2L） |
| **B3 最终状态** | **`SIGNED OFF (PASS)`** —— 正式允许进入 Step 5（`SECURITY.md`、离线恢复演练、双语文档收口）与 Step 6（`v1.5.0-rc.1` 与 3-OS CI） |
| **签收绑定提交 SHA** | **`4647e64`** |
| **8 宿主放行矩阵** | 7 宿主保留自动全局 MCP（`codex-cli`, `opencode`, `antigravity`, `pi`, `claude-code`, `gemini-cli`, `github-copilot`）；1 宿主降级仅探测与手动指引（`grok-build`：`DOWNGRADE_TO_PROBE_ONLY`） |
| **延后至 v1.5.x 清单（完整留档）** | `A-H01`、`A-M01`、`D-H01`、`B-M02`、`C-M01`、`D-L01` |
| **Step 5 顺带清理项（3 条非阻断 Low）** | ① `R3-NEW-L01`（`--lesson` 密钥阻断补写 `handoff.write_blocked_secret`）；② `R3-L01`（`saveHandoff` 拒绝任意显式传入 `lessons !== undefined`）；③ `R3-L02`（`four-cell.mjs` Markdown 表无效侧渲染为 `INVALID`） |
