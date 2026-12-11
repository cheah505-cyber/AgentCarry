# Pre-Implementation 双盲设计评审任务卡：AgentCarry `[MEM-COEXIST-01]` 内置/外挂记忆分层共存与治理收编（Codex / GLM 通用）

> **使用说明**：将「二、给评审模型的只读设计复核指令」连同「一、待审设计提案」分别发给 **Codex** 与 **GLM** 做**开工前双盲只读设计复核**（支持分别启用文末推荐的互补侧重视角），收回两份完整报告归档至三/四节并完成交叉裁决后，再进入编码实现。
> **纪律提示**：本文档严格遵循仓内零本机路径纪律与中性工程表述；严禁评审阶段修改仓库内任何文件。

---

## 0. 本次评审范围

- **提案编号**：`[MEM-COEXIST-01]`（对应架构决策：备选 2「分层共存 + 治理收编」，不强制关闭/卸载用户原有记忆系统，也不引入双向同步）
- **评审类型**：开工前方案与接口设计双盲复核（Pre-Implementation Design Review）
- **当前代码基线**：`main`（`1125eca` 之后，Schema v7，75/75 单测、`6/6` evals、3-OS CI 全绿）
- **重点对照源码**：
  - `src/adapters/codex-cli.ts`（`renderAgentsRulesBridge`）
  - `src/adapters/ecosystem-hosts.ts`（`renderCursorRulesMdc` 等生态宿主配置）
  - `src/adapters/claude-code.ts`（`SessionStart` Hook 注入）
  - `src/adapters/setup.ts`（只读环境探测与接入向导）
  - `src/core/doctor/doctor.ts`（`DOC-01..06` / `WS-01..03` 只读体检与降噪策略）
  - `src/core/memory/distill-import.ts`（规则导入与密钥/信任门禁管线）
  - `src/mcp/server.ts`（7 工具 stdio MCP 与参数边界）
  - `skills/agentcarry/SKILL.md`、`README.md`、`README.zh-CN.md`
- **不变量前提（不可静默违反）**：
  - `DEC-02`：单向事实源，严禁反向写回外部记忆或与外部记忆做双向同步；
  - `DEC-04`：治理护栏不自动修改宿主全局配置（`~/.claude/`、`~/.codex/`、`~/.cursor/` 等），写前密钥零明文、低信任来源不直写 active L1；
  - `DEC-06`：保护多厂商 Prompt Cache 静态前缀与常驻 Token 预算；
  - `NO-01` / `NO-02` / `NO-03`：不做通用向量记忆中间件、不引入重型依赖、不向模型暴露 `project_id` / `scope_id`。

---

## 一、待审设计提案（备选 2：`[MEM-COEXIST-01]` RFC 草案）

### 1.1 问题背景与核心定位

越来越多开发者在 Claude Code、Cursor、Antigravity、Codex CLI、OpenCode 等宿主中已开启内置记忆（如 Claude Code Auto-Memory `MEMORY.md`、Cursor Memories、Antigravity Knowledge），或安装了外挂记忆 MCP（如 Mem0、Hindsight、Zep、Supermemory、basic-memory）。

如果两类系统在同一平面并发读写，会出现 5 类典型问题：
1. **规则优先级冲突**：已标记 `superseded` 的旧规范仍从内置/外挂记忆注入或召回，覆盖 `ac prime`；
2. **治理门禁旁路**：Agent 无法自晋升 AC L1 时，转而把未审批规则写入宿主自动记忆或外部记忆，下次自动生效；
3. **跨项目 / 跨分支串味**：外部记忆多按用户桶或语义相似度召回，不感知 Git worktree 与分支切换；
4. **MCP 工具路由竞争**：外挂记忆宽泛的 `add_memory`/`retain` 描述容易截流 `carry_memory_propose` 与 `carry_handoff_save`，导致跨宿主切换断层；
5. **缓存稳定性损耗与噪音**：动态前置注入损耗 Prompt Cache，多套记忆增加上下文税。

**本提案核心设计原则（双平面正交分工）**：
- **Memory Plane（个人与模糊回忆层）**：留给宿主内置记忆与 Mem0/Hindsight，限定为**跨项目个人偏好与 L3 只读背景参考**。
- **Governance & Continuity Plane（项目执行与事实源层）**：由 AgentCarry 独占，负责**经人类审批的项目硬规范（L1/L2）、分支/Worktree 隔离任务状态、版本化验收门禁与跨宿主交接**。

### 1.2 拟定交付拆解（Part A / Part B / Part C）

#### Part A（P1 · 规则桥权威仲裁 + Skill + 双语 FAQ）
1. **规则桥增补（低 Token 增量，目标 ≤ 2 行）**：
   - 更新 `src/adapters/codex-cli.ts`（`renderAgentsRulesBridge`）、`src/adapters/ecosystem-hosts.ts`（`renderCursorRulesMdc`）与 `skills/agentcarry/SKILL.md`：
   - 增加一条简短的 **Authority & External Memory Boundary** 条款：
     - **读仲裁**：当宿主内置记忆或外部记忆 MCP（如 Mem0、Hindsight）与 `ac prime`、`ac task`、`ac verify` 或当前仓库文件冲突时，以 AgentCarry 和当前仓库文件为唯一权威；
     - **写分流**：项目规范只能通过 `ac memory add --propose` / `carry_memory_propose` 提议，交接状态只能通过 `ac handoff save` 保存；不得向宿主内置记忆或外部记忆写入项目级规范、任务状态、验收结论或凭据；
     - **外部记忆定位**：仅将内置/外挂记忆视作只读个人偏好与跨项目背景参考。
2. **双语 FAQ 与用户共存模板**：
   - 在 `README.md` 与 `README.zh-CN.md` 新增 FAQ #7，给出 3 步无痛共存做法：
     1. 一次性提纯切分（项目硬规范迁入 AC，原有记忆仅留个人偏好）；
     2. 规则桥权威仲裁与写分流；
     3. 按宿主/外挂限域（如 Claude 项目 `MEMORY.md` 保留 2 行 `ac prime` 指针、Mem0/Hindsight 在编码仓库中“读留写收”或独立个人桶）。

#### Part B（P2 · `ac doctor` 新增 `DOC-07` 并发记忆源纯只读探测）
在 `src/core/doctor/doctor.ts` 新增纯只读诊断规则 **`DOC-07`**（零写入、有界读取、遵循 `skipDefaultGlobalConfigs` 与可注入探测路径以便单测完全隔离）：
1. **内置记忆文件探测（首版聚焦高确定性路径）**：
   - 探测当前仓库对应的宿主内置项目记忆文件（首版重点评估 Claude Code `~/.claude/projects/<encoded-path>/memory/MEMORY.md` 及仓库内常见本地记忆文件）。
   - **降噪设计**：若文件不存在、为空，或内容已显式包含 `ac prime` / `AgentCarry` 指针且体积很小（如 ≤ 10 行），降级为静音或 `info`；仅当存在实质性非指针内容时输出 `warn`（或 `info`，待评审定级）。
2. **并发外部记忆 MCP 探测**：
   - 只读扫描项目级 MCP 配置（`.mcp.json`、`.cursor/mcp.json`、`.codex/config.toml`、`.gemini/settings.json`）及可选的宿主全局 MCP 配置（受 `skipDefaultGlobalConfigs` 控制）。
   - 识别常见并发记忆型 MCP Server（仅匹配 server 键名、command 或包名标识，如 `mem0`、`hindsight`、`zep`、`supermemory`、`basic-memory`、`letta`、`mcp-memory-service`、`server-memory` 等）。
   - 命中时输出 `DOC-07` 提示，建议划清「个人回忆 vs 项目治理」职责并检查规则桥是否包含权威仲裁条款。
3. **隐私、安全与容错边界**：
   - 复用小文件有界读与符号链接安全校验（绝不读取超大文件、不跟随逃逸软链、文件不可读或畸形 JSON/TOML 容错降级不中断 `ac doctor`）。
   - **零内容回显**：`DOC-07` 的 `detail` **严禁**回显记忆文件正文或 MCP 配置中的 `env` / 参数敏感值，仅输出脱敏后的命中类型、文件路径与最小建议。

#### Part C（P3 · 待评审裁决：是否纳入单向外部记忆提纯导入）
- 评估是否在 `src/core/memory/distill-import.ts` 扩展显式单向导入（例如用户手动执行 `ac import --external-memory <file>` 将已导出的 `MEMORY.md` 或外部记忆 Markdown 快照提纯为 `proposed` 候选，严禁自动扫外部目录、严禁反向写回、强制经过密钥扫描 + 预算裁剪 + 人工 `--human-approved-policy` 晋升）。
- **待裁决问题**：Part C 应该与 Part A/B 同批落地，还是明确延后至 P3（待真实社区反馈触发），避免过早扩张非仓内文件读取面？

---

## 二、给评审模型的只读设计复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统架构师 + 防御性工程评审 + 测试架构师**。请对照本仓库现网代码，对上方「一、待审设计提案」执行**严格只读**的开工前设计复核，重点排查架构冲突、跨平台边界、隐蔽误报/漏报、隐私与输入隔离缺口以及过度设计。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line` 或提案章节号、触发条件、后果与最小修改建议；无法从代码确认的宿主外部路径细节须显式标注 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出结论与证据。

### 2. 必读上下文（按此顺序）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与 `DEC-01~06` / `NO-01~03`）
3. 本文档「一、待审设计提案」
4. 第 0 节列出的关键 `src/`、`skills/` 与 `README*.md` 文件。

### 3. 五大必检维度

#### 维度 1：架构红线与既有不变量核验
- 对照 `DEC-01 ~ DEC-06`、`NO-01 ~ NO-03`，核查 Part A/B/C 是否存在静默违背（单向事实源、不改宿主全局配置、不引入外部依赖、Prompt Cache 静态前缀与常驻 Token 预算、不暴露跨项目标识）。
- 核查 `ac doctor` 新增 `DOC-07` 对现有 `DoctorReport` / JSON 结构 / `ok`（仅由 `errorCount === 0` 决定）及既有 `test/doctor-distill-import.test.ts` 的兼容性影响。

#### 维度 2：跨平台路径探测、解析容错与隐私脱敏（高优先级）
- **Claude Code 项目记忆路径映射**：在不同 OS（Linux / macOS / Windows 盘符、符号链接、worktree、大小写、含空格/中文路径）下，如何构造或探测对应项目的 `MEMORY.md` 才不会误命中无关项目或大量漏检？是否存在官方稳定映射规范，还是需要保守降级策略？
- **MCP 配置解析健壮性与防敏感回显**：`.mcp.json`、`.cursor/mcp.json`、`.codex/config.toml`、`.gemini/settings.json` 及 Antigravity/OpenCode 配置可能含 JSONC 注释、尾逗号、复杂 TOML 表结构、软链或含密钥的 `env` 字段。只读解析如何做到零误报、不崩溃、不因正则误匹配注释/环境变量而误报，且 `DOC-07` 输出与 `--json` 绝不泄露凭据或隐私内容？

#### 维度 3：规则桥有效性与多宿主 UX 降噪
- 审视 Part A 拟增补的“读仲裁 + 写分流”条款：在真实多宿主（Claude Code / Codex / Cursor / Antigravity / OpenCode）叠加 Mem0/Hindsight 时，措辞是否过于笼统或过长？是否会误伤用户正当的个人偏好记忆使用？
- 审视 `DOC-07` 的严重级别（`warn` vs `info`）与降噪规则：对于**已经按推荐方案配置好分层共存**的用户（例如 `MEMORY.md` 仅放指针、或 Mem0 仅做个人只读库），如何确保 `ac doctor` 不产生持续性告警疲劳（对齐 `AC-011` 降噪原则）？
- 评估 `ac setup` 是否需要联动显示并发记忆提示，还是严格收口在 `ac doctor` 以保持职责单一。

#### 维度 4：边界安全与 Part C 范围裁决
- 若允许 Part C（`--external-memory <file>` 读取仓库外文件），核查其与 `src/core/scope/path-safety.ts`、`src/core/memory/distill-import.ts` 现有仓内根路径边界、`origin_why` / `file:` 锚点格式（禁止写入本机绝对路径）及非受信外部来源分类（`external:`）之间的冲突。
- 明确给出 **Part C 纳入本轮 vs 延后至 P3** 的裁决建议与理由。

#### 维度 5：测试策略与反过度设计
- 列出 **至少 4 条高风险边界测试用例**（跨平台路径/软链、JSONC/TOML 注释与密钥脱敏、指针降噪、并发记忆 MCP 命中与零真实宿主目录触碰）。
- 指出提案中任何可进一步精简或应剔除的设计点。

### 4. 互补侧重视角建议（派单时可选附）

> 两位评审仍须覆盖全部 5 个维度，以下侧重点用于拉大双盲视角差异：
> - **派给 Codex 时建议侧重**：维度 2（跨平台路径编码、JSON/JSONC/TOML 只读解析边界、符号链接与大文件有界读、隐私脱敏与异常容错）+ 维度 4（`distill-import.ts` 根边界与安全不变量）+ 精确代码接口改动面。
> - **派给 GLM 时建议侧重**：维度 1 & 维度 3（多宿主真实 Prompt 路由冲突、规则桥精炼措辞与 Token 预算、`DOC-07` 降噪与告警疲劳控制、与 `ac setup` / `ac ui` 的职责边界）+ 维度 5（产品范围收敛与 Part C 去留裁决）。

### 5. 期望输出格式（中文，简洁犀利）

1. **放行结论（三选一）**：`APPROVE` / `APPROVE WITH MINOR REVISIONS` / `REVISE BEFORE IMPLEMENTATION` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(提案章节或 file:line)` → `触发场景与后果` → `最小修改方案`。
3. **关键裁决建议（逐项明确回答）**：
   - `DOC-07` 严重级别与降噪机制怎么定？
   - Claude Code `MEMORY.md` 路径探测与各宿主 MCP 配置扫描范围怎么划定才跨平台可靠？
   - `ac setup` 是否联动？
   - Part C（外部记忆单向导入）本轮纳入还是延后？
4. **建议补充的高风险边界测试用例**（≤6 条，可直接转化为 `test/` 单测）。
5. **可进一步精简项**（≤3 条）。

---

## 三、Codex 复核报告原文（2026-12-11，结论：`REVISE BEFORE IMPLEMENTATION`）

- **放行结论**：`REVISE BEFORE IMPLEMENTATION`。Part A 可独立落地；Part B 应先收窄为仓内配置声明检测和用户明确选定的 Claude 记忆文件，并固定只读边界与输出契约；Part C 延后至 P3（现有门禁会把 `external:` 来源送入 `quarantined`，早于 `proposeOnly` 分支）。
- **Blocker**：
  - `B1`（维度 4）：`external:` 来源经 `write-gate.ts:466-493` 会先判 `L1_UNTRUSTED_EXTERNAL` 并强制 `quarantine`，与 Part C“进入 `proposed`”自相矛盾；应本轮移出，P3 如立项须走独立外部入口、隔离态与 `--allow-from-quarantine` 人工复核。
  - `B2`（维度 2）：Claude 官方未承诺跨版本 `<project>` 目录编码规范，按当前 worktree 路径猜测或遍历 `projects/` 存在漏检与碰撞读错其他仓的风险；首版不应自动推导，只支持用户在当前 Claude 会话经 `/memory` 确认后显式选定单个安全目录段（`--claude-memory <dir>`）。
- **High**：
  - `H1`（维度 2）：`readSmallRegularFileNoFollow` 仅护末端不护祖先目录软链/Windows junction，`DOC-07` 须走 `readSmallRegularBytesUnderRoot`（拒绝祖先及末端链接、有界读取、异常逐文件跳过；Windows junction 须进验收矩阵）。
  - `H2`（维度 2）：裸文本/表头正则会误报注释、示例和 `env` 凭据，且现有 `manifest.ts` TOML 解析器不支持 `[table]`；首版仅用结构化 JSON/JSONC 扫描器读取顶层 `mcpServers` 自有键与白名单包/可执行名位，跳过注释/`env`/`headers`/任意参数，`.codex/config.toml` 延至完整 TOML 表解析验收后再接入。
  - `H3`（维度 2）：CLI JSON 与 UI `/api/doctor` 直接序列化报告，`DOC-07` 须全字段脱敏——仅用固定宿主标签、类别与静态文案，仓内只给白名单相对路径，宿主文件省略 `path`，禁止透传原始异常。
  - `H4`（维度 4）：仓内 `--file`、外部文件根授权、`file:` 证据锚点与 `quarantined` 预览/审计留存是不同安全门，P3 必须独立入口与独立评审。
- **Medium / Low**：
  - `M1`：规则桥须区分“仓库规范/已审批规则”与“AC 任务/验收/交接状态”，避免与 `TRUST_BOUNDARY_NOTICE` 冲突；覆盖 CLI+MCP 双路径，增量 ≤ 80 tokens，保留 Claude Hook 原样输出。
  - `M2`：配置存在不证明冲突，`warn` 会让 `--strict` 退出 1；首版仅 `info`（最多 1 条汇总），不复用 `globalConfigPaths` 与 `--home`。
  - `M3`：沿用 `DEC/NO` 实际边界，不增 MCP 工具/参数/表，`DOC-07` 不进 `prime` 或 Hook。
  - `L1`：双语 README FAQ #6 与 #7 同步消歧并交叉链接。
- **核心裁决与精简建议**：`DOC-07` 仅 `info`；Claude `MEMORY.md` 改显式 `--claude-memory <dir>`（单安全段 + `--skip-global-configs` 门控）；首版只扫 3 个仓内 JSON/JSONC（`.mcp.json`、`.cursor/mcp.json`、`.gemini/settings.json`），不扫 `~/.claude.json` 或其他全局配置；`ac setup` 不联动；删除本轮 Part C 一切 CLI/类型/存储预留。

---

## 四、GLM 复核报告原文（2026-12-11，结论：`REVISE BEFORE IMPLEMENTATION`）

- **放行结论**：`REVISE BEFORE IMPLEMENTATION`。双平面正交方向成立且符合 `DEC-02/04` 与 `NO-01~03`；但存量用户桥接升级路径、Claude Code `CLAUDE.md` 投递盲区、`DOC-07` 定级与 `--strict` 回归、`homeDir` 语义陷阱及 Part C 与 `write-gate` 冲突须先修订，Part A 可独立先行。
- **Blocker**：
  - `B-1`（维度 3）：Claude Code 自动记忆默认开启，若 `DOC-07` 默认报 `warn`，会造成永久告警并让 `ac doctor --strict` 升级误红；永不 `error`，每次至多 1 条聚合 finding。
- **High**：
  - `H-1`（维度 1/3）：`setup.ts` 仅凭 `/AgentCarry|ac prime/i` 判定 `already_configured`，存量桥接用户拿不到新条款；应把新条款抽成单一导出常量以便准确识别。
  - `H-2`（维度 3）：Claude Code 在存在 `CLAUDE.md` 时忽略 `AGENTS.md`，且 `SessionStart` 只注 `ac prime`；`DOC-02` remediation 应优先推荐 `@AGENTS.md` import，FAQ #7 写明该步骤（不动 `prime` 静态前缀以防缓存失效）。
  - `H-3`（维度 2/1）：`RunDoctorOptions.homeDir` 是 `~/.agentcarry` 根而非 OS `homedir()`；必须新增专用测试注入项，并为 `test/doctor-distill-import.test.ts` 未传 `skipDefaultGlobalConfigs` 的 3 处补齐隔离。
  - `H-4`（维度 3/1）：按原三点展开约 +162 tok（+55%）且“唯一权威”与 `TRUST_BOUNDARY_NOTICE` 冲突；应收敛为单条 ≤ 80 tok（整桥 ≤ 375 tok）、不点名厂商、明确区分项目状态与个人偏好。
  - `H-5`（维度 2）：Claude/Codex 多数 MCP 注册在 `~/.claude.json` / `~/.codex/config.toml`（user/local scope）；v1 只扫项目级文件并在 README 与 remediation 如实声明“不扫 user-scope/全局注册”。
  - `H-6`（维度 4）：`external:` 来源被 `write-gate` 直接隔离且 `file:` 锚点拒绝对路径/`~`，标题还内嵌 `[${relPath}]`；Part C 按字面实现自相矛盾，应延后至 P3。
- **Medium / Low**：
  - `M-1`：Claude `<project>` 目录编码无官方稳定规范且有损，应限读 64 KiB / 前 200 行，不枚举 `~/.claude/projects/*`。
  - `M-2`：零依赖解析不能用裸正则，排除注释/`env`/`headers`/任意字符串，文件上限取 `MAX_CONFIG_PROBE_BYTES`（128 KiB），解析失败静默跳过。
  - `M-3`：FAQ #6 与 #7 消歧；Known Limits 补“规则桥是 Prompt 软约束，AC 不拦截对其他记忆的写入”。
  - `M-4`：删除无界启发式的“仓库内常见本地记忆文件”。
  - `M-5`（可选，~15 tok）：在 `carry_memory_propose` 与 `carry_handoff_save` 工具描述各加一句权威渠道提示，贴近模型选工具的决策点。
  - `L-1..L-4`：回显路径脱敏不引正文；对齐 CLI 帮助文案（`DOC-01..07`）；说明已停用 server 行为。
- **核心精简建议**：**删除 `skills/agentcarry/SKILL.md` 改动**（避免导致所有已安装副本在 `ac setup` 翻成 `custom_or_outdated`）；Part B 不扫仓内未定义本地记忆与全局 MCP；Part C 整体移出本轮。

---

## 五、交叉裁决与定稿记录（2026-12-11 已定稿，准备进入实现）

### 5.1 共识吸收（100% 一致项，全部采纳）
1. **Part C 整体延后至 P3**：本轮零 CLI/类型/存储预留；FAQ 第 1 步指引用户人工摘取项目规则后使用现有 `ac import --file <relPath>` 或 `ac memory add --propose`。
2. **规则桥精炼重拟与 Token 预算硬线**：抽取单一导出常量 `MEMORY_BOUNDARY_RULE_MARKER` / 条款文本，仅增 1 条、实测增量 **≤ 80 tokens**、不点名厂商、避免与 `TRUST_BOUNDARY_NOTICE` 冲突、覆盖 CLI 与 MCP 双路径，明确个人偏好可留原记忆。
3. **MCP 工具描述轻量化增强（采纳 GLM `M-5`）**：在 `carry_memory_propose` 与 `carry_handoff_save` 描述中各增 1 句极短权威渠道声明（~15 tokens，不增工具数、不改 schema/响应），贴近工具路由决策点。
4. **双语 README 消歧与诚实边界**：FAQ #6 末句改为指向 FAQ #7；新增 FAQ #7（双平面分工、3 步切分、Claude `CLAUDE.md` `@AGENTS.md` 提示与 2 行带仲裁指针、不扫 user-scope/全局 MCP 声明）；Known Limits 明确“规则桥为 Prompt 软约束，护栏 ≠ OS 沙箱”。
5. **`DOC-07` 安全/脱敏/隔离底线**：永不 `error`、每次最多 1 条聚合 finding、绝不扫描 `~/.claude.json` 等全局 MCP 配置、绝不扫描未定义仓内本地记忆文件、不复用 `RunDoctorOptions.homeDir` / `globalConfigPaths`（新增仅测试用 `memoryHostHome` 注入项）、全字段脱敏零正文/零 `env`/零原始异常回显；补齐 `test/doctor-distill-import.test.ts` 中 3 处 `skipDefaultGlobalConfigs: true` 隔离。
6. **`ac setup` 不联动诊断动作、`ac ui` 自动消费 `/api/doctor`**（保持 `skipDefaultGlobalConfigs: true` 且不暴露宿主路径输入）。

### 5.2 分歧辨析与最终裁决（附 `origin_why`）

| 分歧点 | Codex 立场 | GLM 立场 | 最终裁决 | `origin_why` |
| :--- | :--- | :--- | :--- | :--- |
| **`DOC-07` 严重级别** | 首版仅 `info` | 未缓解 `warn` / 已缓解 `info` | **采纳 Codex：首版仅 `info`**（但在 `detail`/`remediation` 标明仓库规则桥是否已含 `Memory Boundary` 条款） | 配置存在不等于真实冲突（如个人只读库）；输出 `warn` 会导致启用 `ac doctor --strict` 的用户升级后立即退出 1，破坏向后兼容与 `AC-011` 降噪原则。 |
| **Claude `MEMORY.md` 探测** | 显式 `--claude-memory <dir>`（单安全段） | 自动构造主仓/worktree 多候选路径 | **采纳 Codex：显式 `--claude-memory <dir>`**（单安全段校验 + `readSmallRegularBytesUnderRoot` + 64 KiB / 前 200 行 + `--skip-global-configs` 门控） | Claude `<project>` 编码无官方跨版本契约且有损（`/`、`.`、`-` 同像），自动猜测存在跨项目碰撞误读风险，违背 `NO-03` 隔离底线；显式单段参数零猜测且 3-OS 确定性可测。 |
| **仓内 MCP 扫描格式** | 仅 3 个 JSON/JSONC，`.codex/config.toml` 延后 | 含 `.codex/config.toml` 线性扫描器 + `opencode.json(c)` | **采纳 Codex：首版仅 3 个已确认 JSON/JSONC**（`.mcp.json`、`.cursor/mcp.json`、`.gemini/settings.json`），结构化解析顶层 `mcpServers` 并跳过禁用项与注释/`env`；`.codex/config.toml` 延后至独立 TOML 表解析器验收后接入 | 现有 `manifest.ts` 解析器不支持 TOML 表/引号键/多行/行内表，仅为 `info` 诊断自写不完整 TOML 解析器易引入漏误报与维护负担。 |
| **`SKILL.md` 是否改动** | 同步更新 | 删掉改动（避存量 `outdated`） | **按用户确认（无存量外部用户，仅本机刷新）：同步更新 `skills/agentcarry/SKILL.md`** | 用户确认当前无历史存量用户包袱，四处常驻/技能入口（`AGENTS.md`、`.cursor/rules/agentcarry.mdc`、MCP 描述、`SKILL.md`）保持同一口径，落地后刷新本机安装即可。 |
| **存量旧桥接 & Claude 投递盲区** | 保持 `setup` 现状，用户手工更新 | 改 `setup` matcher 为 `manual_merge_required` + 改 `DOC-02` 推 `@AGENTS.md` | **全部采纳 GLM `H-1` + `H-2`**：① `setup.ts` 要求包含 `MEMORY_BOUNDARY_RULE_MARKER` 才判 `already_configured`，缺条款旧桥标 `manual_merge_required`；② `DOC-02` 优先推荐 `@AGENTS.md`；③ `DOC-07` 同步报告桥接状态 | 无历史存量噪音顾虑，直接闭合 `setup` 升级提示、Claude `CLAUDE.md` 投递盲区与 `DOC-07` 定向修复闭环。 |

### 5.3 定稿实施清单（已一次性完成 Part A + Part B，零 Schema 变更）
- **Part A（规则桥 + MCP 描述 + `SKILL.md` + `setup.ts` + `DOC-02` + 双语 README）**：
  1. `src/adapters/codex-cli.ts`、`src/adapters/ecosystem-hosts.ts`、`src/adapters/index.ts`：导出共享常量 `MEMORY_BOUNDARY_RULE_MARKER` 与 `AGENTS_MEMORY_BOUNDARY_RULE`（单条实测 ≤ 80 tokens），纳入 `renderAgentsRulesBridge()` 与 `renderCursorRulesMdc()`；
  2. `src/adapters/setup.ts`：`AGENTS.md` / `.cursor/rules/agentcarry.mdc` 判定加入 `MEMORY_BOUNDARY_RULE_MARKER` 检查；
  3. `src/mcp/server.ts`：`carry_memory_propose` / `carry_handoff_save` 描述追加简短权威渠道句；
  4. `skills/agentcarry/SKILL.md`：`Core Invariants` 补齐第 6 条 `Memory boundary`；
  5. `src/core/doctor/doctor.ts`：`DOC-02` remediation 优先建议 `@AGENTS.md`；
  6. `README.md`、`README.zh-CN.md`：FAQ #6/#7 消歧与分层共存指南、Known Limits 补充软约束边界；CLI 帮助更新为 `DOC-01..07`。
- **Part B（`DOC-07` 纯只读并发记忆源探测）**：
  1. `src/core/doctor/memory-coexistence.ts`：零依赖递归下降 JSON/JSONC 严格解析器（128 KiB / 深度 32 / 节点 4096 / 重复键拒绝 / 跳过禁用项与注释/`env`/`headers`/任意参数）+ 显式 `--claude-memory <dir>` 单安全段校验与 `readSmallRegularBytesUnderRoot` 根隔离有界读（64 KiB / 前 200 行 / 严格整份指针白名单降噪 / `--skip-global-configs` 硬门控）；
  2. `src/core/doctor/doctor.ts`、`src/core/index.ts`：已初始化单仓分支接入 `DOC-07`（仅 `info`、至多 1 条聚合 finding、全字段脱敏）；
  3. `src/cli/commands/governance-commands.ts`、`src/cli/index.ts`：支持 `--claude-memory <dir>`（非法参数退出码 2）与帮助文案；
  4. `test/memory-coexistence.test.ts` & `test/doctor-distill-import.test.ts`：全套高风险边界单测 + 修复既有测试 3 处全局配置隔离。

