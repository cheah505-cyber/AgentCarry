# Pre-Phase 0 外部评审记录：多模型交叉架构与产品预审（Codex + GLM）

- **创建时间**：2026-12-08
- **适用阶段**：立项完成 → Phase 0（`AC-001`）启动前
- **评审方**：Codex、GLM（双盲独立只读评审）
- **当前状态**：`全部 4 项决策已拍板落地`（已同步更新核心文档，并排除 `*.transcript.jsonl` 执行立项基线提交）

---

## 一、评审任务卡（Codex / GLM 通用）

> **致评审模型**：请严格按以下任务卡执行**只读评审**，直接输出评审报告，**不要修改本文件或仓库内任何文件**。

### 0. 角色与纪律
你是一名**持怀疑态度的资深系统架构师 + 安全红队工程师 + 独立开发者顾问**。
本项目即将进入 Phase 0 编码，请你从**不同于原设计者的新视角**进行一次深度、直言不讳的预审（Pre-Mortem Review），专门挑出容易在写代码后返工的隐性坑、过度设计、伪约束与商业/产品盲区。

- **严格只读**：本次评审**不要修改、创建或删除仓库内任何文件**，也不要执行 `git commit`。
- **禁止客套**：不要泛泛夸奖，直接给基于代码/工程现实的硬核判断、反例与可执行替代方案。

### 1. 必读上下文（按此顺序阅读，切勿加载冷日志）
请先阅读当前仓库（`<repo-root>`）中的以下文件：
1. `AGENTS.md`（仓库红线）
2. `项目摘要.md`（L1 总地图、已定决策 `DEC-01~04` 与禁区 `NO-01~03`）
3. `HANDOFF.md`（当前交接与待确认项）
4. `TASKS.md`（Phase 0–3 拆解与 DoD）
5. `docs/project_proposal.md`（完整架构、9 表 Schema、安全矩阵、技术栈选型与 12 周排期）
6. 按需查阅 `docs/research_report.md`（调研论据）；**不要读取** `docs/sessions/*.transcript.jsonl`。

### 2. 重点审视的 5 个独立视角（请逐项给出尖锐反馈）

#### 视角 A：架构与数据层现实挑战（重点查“写完就后悔”的坑）
1. **混合双态的同步与一致性陷阱**：SQLite WAL + Event Log（事实源）与 `.agentcarry/*.md`（Git 投影，且允许人类手改后 SHA-256 写回 SQLite）——在多分支切换（`git checkout`）、`git merge` 冲突、新克隆仓库（无 `.agentcarry/local/` DB）以及多 worktree 并发下，**真正的单一事实源到底是谁？**如何避免“双脑分裂”？
2. **Day 1 预留字段与 9 张表是否过重/有设计漏洞**：审视 `hlc_ts`、`prev_hash` 哈希链、Append-Only Event Log 与 9 张核心表，在单机启动期与未来 Pro E2EE 同步演进之间，是否存在“现在徒增复杂度、将来同步时仍然要推倒重做”的字段或范式错误（例如事件溯源 vs 状态投影的边界）？
3. **`AC-001` 技术栈最终站队（TS Monorepo vs Go）**：结合 **SQLite 驱动分发**（Node 22 内置 `node:sqlite` 稳定性 vs `better-sqlite3` 原生编译踩坑）、**Hook 每次调用冷启动延迟**（`PreToolUse`/`PostToolUse` 频繁触发时的体感开销）、单二进制分发与 MCP SDK 生态，给出你明确的选型结论与避坑方案。

#### 视角 B：宿主生态与 LLM 运行时真实约束（尤其以你最熟的 Codex CLI / Claude Code 视角）
1. **Prompt Cache 杀手隐患**：策划书设计了 `ac prime` 动态编译 + `PostToolUse` 每隔 6 轮在末尾注入 Goal Recitation。这在真实长会话中对 **Anthropic / OpenAI Prompt Caching（前缀缓存）** 会造成什么影响？有没有更省钱、不破缓存的注入姿势？
2. **宿主 Hook 协议现实差距**：对比 Claude Code、Codex CLI、Cursor、Gemini CLI 等客户端当前真实可用的扩展能力（Hooks 生命周期、MCP、规则文件），`Tier 1` 假设中哪些 Hook 能力在 Codex CLI 或其他工具上其实不存在或受限？需要如何修正适配层设计？

#### 视角 C：安全红队（Red Team）攻防评审
1. **真实威胁边界诚实度**：如果宿主 Agent 拥有本机 Shell 执行权限，仅靠 `PreToolUse` Hook 与 MCP 校验，能否阻止它通过 Shell 直接改写 `.agentcarry/local/*.db`、`project.toml` 或绕过 `ac` 写文件？请明确指出“Hook 层能防住的”与“必须靠 OS/容器/Git 保护的”边界。
2. **硬隔离与防投毒的绕过面**：
   - 基于 `cwd` 绑定 `project_id` 在软链接、Monorepo 子项目、Git Worktree、子目录启动时如何防止误判或逃逸？
   - 正则/启发式 Write Gate 拦截 MemoryTrap 的误报（正常代码文档包含类似句式）与漏报（隐晦/分片投毒）怎么平衡？
3. **审批疲劳（Alert Fatigue）**：审视 3 级分层干预表，哪些标为“🔴 高风险必审”的操作在实际开发中可能过于高频，导致用户嫌烦关闭？

#### 视角 D：1 人 4 周 MVP 范围砍刀（Anti-Scope-Creep）
1. 评估当前 `Phase 0`（`AC-001~004`）与 `Phase 1`（`AC-005~008`）的真实工程量：1 人在 4 周内落地并从第 2 周起 Dogfooding，**哪里最容易延期翻车？**
2. 请给出**具体砍刀建议**：如果要确保 v0.1 极其顺手且 2 周内先用起来，哪 3 个模块/字段/机制应该延后到 Phase 2，哪 2 个现在看似不起眼但必须提前到 Phase 0/1 做死？

#### 视角 E：防膨胀机制反噬与产品/商业盲区
1. **防膨胀本身会不会制造新垃圾？** 强制要求每条写入附带 `origin_why` 和 `trigger_cond`，Agent 会不会为了通过门禁而“胡编形式化套话（rubber-stamping）”，反而让摘要更长更水？有什么更硬的验证机制？
2. **差异化与商业模式压力测试**：如果开发者直接把 `.agentcarry/` 的 Markdown 提交到私有 Git 仓库实现多机同步，**Pro 版（$12–19/月 E2EE 云同步）的付费护城河够不够硬？**在现有架构基础上，还有哪些更自然的差异化或付费锚点？

### 3. 期望输出格式
请严格按以下结构输出评审报告（中文，简洁犀利，避免空话）：

1. **总评（≤5 句话）**：项目最值钱的 1–2 个亮点，以及如果不修就一定会踩的 1–2 个致命雷。
2. **Phase 0 启动前必须拍板的 P0 阻塞问题（最多 5 条）**：每条包含「问题本质 → 触发场景 → 建议修正方案」。
3. **五视角深度评审与补充建议**（对应 A–E，含对 `AC-001` TS vs Go 的明确推荐）。
4. **Phase 0 / Phase 1 范围裁剪与任务调整建议**（直接映射到 `AC-001` ~ `AC-008`）。
5. **建议合入仓库的决策/任务补充草案**（按 `强建议采纳 / 值得讨论 / 延后观察` 分类，每条附带 `origin_why`）。

---

## 二、Codex 评审报告原文

> 来源：`~/Documents/AgentCarry-Phase-0-评审报告.md`（2026-12-08 17:53，只读评审）

### 1. 总评

**建议缩围后启动 Phase 0：先做跨宿主接班，再做治理平台。** 最值钱的是让另一个 Agent 接手时，一次拿准**当前任务、下一步和可核对的验收证据**，不用重读聊天记录。两个致命雷是把 Markdown 哈希变化当成人类授权，以及把宿主 Hook 当成同用户 Shell 的安全边界。**`AC-001` 选 TypeScript + Node 24 LTS + `node:sqlite`，先做单包；第 2 周交付一条能每天用的接班路径。**

### 2. Phase 0 启动前必须拍板的 P0 阻塞问题

| 问题本质 | 触发场景 | 建议修正方案 |
|---|---|---|
| **事实源和授权混在一起。** [策划书 §4.1](../project_proposal.md) 同时规定单向投影、哈希变更自动写回并赋予最高人类信任。 | 切分支、合并、新克隆或 Agent 改文件都会改变哈希；启动顺序决定旧状态会不会复活。 | SQLite 业务状态是本地事实源，事件同事务落盘，Git 是可审阅导出。禁用自动写回；显式导入只能生成候选，不能授予权限。 |
| **项目身份与工作现场是两个维度。** | 同仓两个 worktree 分别修线上故障和做新功能；同一项目 ID 下，`prime` 读到另一条分支的 Handoff。 | 会话绑定本机登记的克隆、worktree 和 checkout 作用域。可复用已审核项目资料；任务现场默认分开。切换作用域后拒绝沿用旧绑定。 |
| **退出码无法证明验收可信。** | Agent 能改 `project.toml`、测试或启动环境，能在验证后改代码；同用户进程也可能改 DB。 | 受信配置选取验收命令；证据绑定实际受验内容及命令版本，内容变化即失效。强制文件隔离交给 OS，合并门禁交给受保护 CI。 |
| **“Tier 1”掩盖了宿主协议差异。** | Codex Hook 未获信任、超时或调用不在覆盖范围；Cursor 和 Gemini 的同类事件语义不同。 | 按产品、版本、运行形态声明启动注入、前置拒绝、后置上下文、压缩恢复四项能力，按实测启用；CLI 接班路径独立可用。 |
| **第 2 周 Dogfooding 卡在整个平台的依赖链末端。** | `AC-008` 依赖 `AC-007`，后者又依赖投影和任务系统；现有 DoD 要等双宿主和安全矩阵齐备才接班。 | 第 1 周跑通 `init → handoff save → prime`；第 2 周接一个宿主启动 Hook，第二宿主用显式启动入口。首次 Git 提交授权与选型拆开。 |

### 3. 五视角深度评审与补充建议

#### A. 数据与架构：先定恢复语义，再写 DDL

**推荐 SQLite 状态表主导。** 业务变更和操作事件在一个事务提交；v0.1 不承诺仅凭日志重建数据库。Markdown 导出独立、可重试，带格式版本、源修订和内容摘要。目标已被手改时展示差异，禁止后台覆盖。

| 场景 | 验收行为 |
|---|---|
| 切分支或分离 HEAD | 作用域变化后重新绑定；旧分支的 `done` 与 Handoff 留在原处。分离 HEAD 按提交单独处理。分支带来的 Markdown 不触发导入。 |
| Git 合并或手改 Markdown | 未解决冲突拒绝导入。合并成功也不等于授权；显式导入展示差异，本地基准已前移时重审。 |
| 新克隆无 DB | 初始化为空。用户明确选定提交后可导入受支持的快照字段；未导出的 Handoff、事件历史和授权不会恢复。 |
| 多 worktree、并发和中途失败 | 任务现场按 worktree 和分支隔离，同作用域使用事务、修订和幂等键。DB 提交后导出失败则重试导出，不能拿旧 Markdown 修复已提交状态。 |

若**通过 Git 合并业务状态**才是核心需求，备选是把 Git 中的结构化记录升为事实源，SQLite 降为可重建索引。这个方案适合以 PR 串行协作为主的产品，代价是分支追踪和冲突进入日常操作。两种方案不能混用。

**九表的问题是提前承诺九套生命周期。** 首版只落 `tasks`、`handoffs`、`audit_events` 和必要的作用域元数据。ADR 先引用已有文档；`task_deps` 暂缓，未来只有 `blocks` 边需要 DAG 约束；`proposals`、`capsules`、独立记忆表等有真实流程再建。修订 `DEC-03`：保留稳定实体/事件 ID、作用域、实体修订和事件格式版本；操作者、来源、验收证据附在变更上，写入来源与信任判定分开，避免每张表复制一份会过时的 `trust_level`。

- **`hlc_ts` 解决排序，解决不了冲突。** A 离线撤销 ADR、B 离线批准新版，时间顺序无法决定业务结果。同步需要实体基准修订、事件去重、删除语义和冲突规则；ADR 展示编号也不能当跨设备主键。
- **`prev_hash` 不等于不可篡改。** 本地链需要可信链头才能识别某些改动；同权限写入者重写全链或截尾未必可察觉。首版验证事务原子性、幂等和失败恢复；以后有审计需求，再设计签名、外部锚点与日志保留。
- **WAL 处理本机并发。** DB 放在本机磁盘，短事务、有限等待、显式处理忙锁。发布时核对实际内含的 [SQLite 版本与 WAL 修复](https://sqlite.org/wal.html)，不要把 DB/WAL 文件当云盘同步对象。

**`AC-001` 选 TypeScript。** 固定受支持的 Node 24 LTS 补丁版本，单 npm 包，`node:sqlite` 装在薄适配层；MCP 用官方 TS SDK，首版只接 stdio。[Node 22](https://nodejs.org/docs/latest-v22.x/api/sqlite.html) 自 22.13 不再需要启动 flag，这不代表 API 稳定；[Node 24](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) 文档仍标 Release Candidate。`better-sqlite3` 有 [LTS 预编译包](https://github.com/WiseLibs/better-sqlite3)，目标组合未命中时仍有本机编译成本。

本机最小 Node 进程启动实测为几十毫秒；策划书的 Node `~100ms`、Go `<15ms` 均不可用作产品数据。先去掉逐工具起进程，实测安装后的 `首屏 / prime P95 / 高频事件额外延迟`，不预建 daemon。**只有无运行时单文件交付成为硬要求，或实测证明高频 Hook 必不可少且 TS 达不到目标，再切 Go。** Go 可用经目标平台验证的 [无 CGO SQLite 驱动](https://pkg.go.dev/modernc.org/sqlite)；[TS 和 Go 都有官方 Tier 1 MCP SDK](https://modelcontextprotocol.io/docs/sdk)。Go 换来更简单的最终分发，代价是首版另建工具链与发布矩阵。

#### B. 宿主与缓存：固定前缀，按状态变化补后缀

**真正伤缓存的是改动已经复用的前缀。** 每轮重编 `prime`，把时间戳、分支与验收计数塞回开头，首次变化之后的历史可能失去复用。真正的末尾追加仍可保留旧匹配前缀，但锚点本身增加输入、缓存读写及上下文占用。工具调用也不是轮次，一次用户请求可能密集触发多个工具。

**会话内固定规则和工具定义，启动时注入工作快照；只在任务、作用域、验收状态改变或压缩后补最小增量，按会话和修订去重。** 直连 [Anthropic API](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) 可在稳定前缀结束处设断点；[OpenAI API](https://developers.openai.com/api/docs/guides/prompt-caching) 同样需要保持共享前缀与工具定义稳定，按具体模型测量缓存。宿主自行组装请求时，AgentCarry 无权保证插入位置或命中率。对照实验同时记接班正确率、缓存读写 token 和实际输入成本；拿不到的指标标为不可观测。

| 宿主 | 可用能力与限制 |
|---|---|
| [Claude Code](https://code.claude.com/docs/en/hooks) | `CLAUDE.md`、MCP；`SessionStart` 可注入，含 `compact` 来源；`PreToolUse` 可拒绝，`PostToolUse` 可补上下文但不能撤销执行。`PreCompact` 可指导压缩摘要，不等于会话尾部注入。 |
| [Codex CLI](https://developers.openai.com/codex/hooks) | `AGENTS.md`、MCP；当前已有启动、前后置和压缩事件。覆盖 Shell、`apply_patch`、MCP 等本地工具；托管工具不走这条路径，现有执行会话的 `write_stdin` 不重复触发前置 Hook。未获信任的非托管 Hook 会跳过，错误或超时可能放行。按版本验收 `SessionStart(compact)` 和各返回字段。 |
| [Cursor](https://cursor.com/changelog/1-7) | 项目规则、MCP、Agent Hooks。Shell 和 MCP 有各自前置事件，`afterFileEdit` 是事后事件；不能将本地 Agent 的覆盖推断到 Tab、CLI 和 Cloud。首版只承诺规则与 MCP 桥接，自动化待实测。 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/reference.md) | `GEMINI.md`、MCP；启动可补上下文，`BeforeTool` 可阻断，`AfterTool` 可补上下文或隐藏结果但不能撤销副作用。`PreCompress` 是异步通知，不能阻止或修改压缩。 |

先接 **Claude Code 启动注入**。Codex 先走用户主动启动的封装入口，传入同一份快照，再独立验收原生 Hook。MCP 用于按需查询，接班验收不能依赖模型主动调用。

#### C. 安全：约束受控入口，标出权限边界

- **Hook 能拒绝宿主确实交给它的调用；AgentCarry CLI/MCP 能强制作用域和写入政策。** 同用户且有文件写权限的 Shell 或子进程仍可直接改 DB、`project.toml` 和投影。DB 移出仓库能减少误提交，挡不住同 UID。真正禁止访问需要独立身份、沙箱或容器挂载权限；本地 Git Hook 是提醒，受保护 CI 可以拒绝合并，不能阻止本机写入。
- **`cwd` 只用于定位。** 规范化路径，解析实际 Git 根与 worktree；子目录映射回已登记作用域。Monorepo 子项目显式登记子根，嵌套 marker 不自动抢占。同一个仓内 `project_id` 无权打开另一克隆的状态。会话启动时由人选择并绑定，模型参数不提供切项目能力。路径比较按目录边界，处理软链和写入目标替换竞态。验收软链别名、出根链接、嵌套根歧义和 worktree 现场隔离。
- **Write Gate 封住晋升路径。** 正常安全文档会引用“忽略此前规则”，隐晦或分片投毒则未必触发正则。外部自由文本默认作引用或候选，不自动进入 L1/策略；首屏优先呈现任务 ID、状态、文件和证据指针。扫描负责提示、隔离和常见密钥检测，不保证穷尽。测试低信任来源经支持接口无法自动晋升，及正常安全文档仍可保存。隔离内容不自动回注。
- **红色审批仅用于权限或生效事实变化。** ADR 草稿、L1 整理、可逆降级和归档静默记账或批量审阅；误报不应反复弹窗。人工审批留给生效的红线/验收策略修改、替换已接受 ADR、跨项目发布和隔离内容晋升。审批绑定差异及基准修订；同 UID 下，TTY 或 `actor_type=human` 不能证明是人。

#### D. 单人四周：组合验收最易失控

第 1 周最大返工源是恢复语义未定就先写 `AC-003` 九表；第 2–4 周最易延期的是 `AC-007 → AC-008`，投毒检测、回滚、审批和双宿主失败模式叠加。第 2 周先用接班闭环；第 4 周保留五个真实任务、至少两次 Claude/Codex 切换、零手工复制。逐项验收接手者是否直接说对下一动作、未决事项和证据，并记录人工纠错次数。

#### E. 防膨胀与商业：证明节省接班时间，再卖同步

**两个必填文本字段只证明 Agent 会填表。** 把持久规则的 `origin_why` 改成短理由加可解析的任务、ADR、提交或失败证据；`trigger_cond` 用明确目录、任务类型或场景。缺证据只进临时 Handoff；证据存在只能证明可追溯，仍需判断它能否支撑规则。短理由不用每轮注入。`prime` 选中次数会奖励靠前的旧内容，首版改用固定优先级、同作用域去重和失效引用提示。必须展示的红线超过预算就显式失败；`2400/500 tokens` 应注明 tokenizer，不用行数冒充跨宿主硬上限。

**私有 Git 足以替代低频、已提交状态的多机接续；\$12–19/月的 E2EE 本身不构成护城河。**

1. **个人 Pro：卖“没来得及提交也能恢复”。** 覆盖换机、远程开发机、临时 Handoff、离线冲突和版本恢复；明确哪些状态可恢复、哪些还没同步。E2EE 要算设备入网、撤销和密钥恢复；如果服务端蒸馏需要明文，就不能对同一数据同时承诺 E2EE。
2. **Team：卖“换人、换 Agent 仍能验证接班”。** 将审批过的决策、任务交接和受保护 CI 的验收证据连起来；先试团队审阅和交接记录。权限和集成代价更高，适用于已经经常发生跨人接班的团队。

以「私有 Git + 简短 Handoff」作对照，找实际跨工具或跨机器的用户，比较中位恢复时间、首步正确率和人工纠错次数，再跑真实付费试用。若多数人很少遇到未提交状态跨机需求，而且 Git 基线已够快，延后 Pro 同步。Star 不作为付费证据。

### 4. Phase 0 / Phase 1 范围裁剪与任务调整建议

**三项延后到 Phase 2 再评估：**① 同步预埋与防篡改哈希链；② 自动治理套件（命中率蒸馏、通用审批/回滚、项目休眠生命周期）；③ 逐工具拦截、6 轮提醒与多宿主 Hook 对等。  
**两项提前做死：**① `作用域绑定 + 显式导入 + 可重复导出`；② `受信验收命令 + 内容版本化证据 + 变更后失效`。

| 任务 | 交付与 DoD |
|---|---|
| `AC-001` | 拍板 TS 单包、Node 24 LTS、`node:sqlite`，记录 Go 切换条件。首次提交授权独立处理。 |
| `AC-002` | 一个可安装的 CLI 包，核心与适配按目录隔离；安装后能运行 CLI、类型检查和测试。不建空的 `web-ui`、`evals` 包。 |
| `AC-003` | 最小状态表、同事务事件；验收重复迁移、重复请求、并发认领、失败回滚及旧修订拒绝。撤下九表、全量字段、哈希链和泛覆盖率指标。 |
| `AC-004` | `init` 幂等登记根和 worktree；生成最小清单，不覆盖既有文件，不自动安装宿主配置。验收子目录、软链、两 worktree 和新克隆。 |
| `AC-005` | 第 1 周提供 `prime` 与显式快照导出；选材确定，超限行为可复现，导出冲突不覆盖。去掉启动反向同步、命中率和动态配额。 |
| `AC-006` | 第 2 周先做 Handoff 保存/读取、最小 `claim/verify/done` 与挂起/恢复；用已有 ADR 指针。拒绝旧证据、失败命令与并发重复认领。 |
| `AC-007` | 将作用域校验、低信任禁止晋升、证据绑定前置到 `AC-003~006`。本项测这些不变量和安全降级；污染修复先标记隔离后重导出，不承诺通用回滚或 Shell 拦截。 |
| `AC-008` | 解除对完整 `AC-007` 的依赖，保留对前置不变量的依赖。第 2 周一个自动宿主加一个显式入口；第 3–4 周补 stdio MCP、版本兼容和五任务接班验收。 |

### 5. 建议合入仓库的决策/任务补充草案

| 分类 | 草案 | `origin_why` |
|---|---|---|
| **强建议采纳** | 修订 `DEC-02`：SQLite 状态为本机事实源；日志同事务；Git 单向导出，显式导入不授信。 | checkout、merge 与人工编辑都能产生哈希变化，不能用同一信号授权。 |
| **强建议采纳** | 修订 `DEC-03`：首日保证稳定身份、修订和事件版本；先定冲突语义，后定同步字段。 | HLC 和全局递增 ADR 号解决不了离线双写的语义冲突。 |
| **强建议采纳** | 修订 `DEC-04`：写清受控入口、宿主覆盖路径及 OS/CI 边界；`done` 绑定受验版本。 | Hook 漏覆盖和验收证据失效是两类独立故障，提示词不能修复。 |
| **强建议采纳** | 新增 `DEC-05`：TS 单包、Node 24 LTS、`node:sqlite`；按宿主能力验收。 | 最短 Dogfooding 路径不需要七包骨架、原生 npm 插件或逐工具启动。 |
| **值得讨论** | 用私有 Git + 短 Handoff 做产品对照，再选个人恢复或团队验收。 | 付费依据是可观测的恢复与治理收益，不是数据有了云端副本。 |
| **延后观察** | 按状态变化实验末尾提醒；独立审计锚点和 E2EE 按真实需求立项。 | 周期提醒可能增加成本；本地哈希链和云端副本各自都不能证明付费价值。 |

**Codex 本机实测原始输出节选：**
```text
## 尚无提交于 main
v24.23.0
go: not on PATH
empty: n=30, p50=45.9ms, p95=55.3ms
sqlite-memory: n=30, p50=34.0ms, p95=50.5ms
node bundled SQLite: 3.54.1
```

---

## 三、GLM 评审报告原文

> 来源：`~/Documents/2026-12-08-agentcarry-glm-pre-phase0-review.md`（2026-12-08 17:53，只读评审）

### 1. 总评

1. **最值钱的亮点（2 个）**：一是跳出“纯通用记忆中间件”红海，把**防膨胀硬预算摘要 + 带验证门禁的任务状态机 + 确定性安全护栏**收拢在同一个本地引擎里；二是**厂商与模型中立**，精准踩中重度开发者在 Claude Code、Codex、Cursor 及国产高性价比模型间混用接续的真实刚需。
2. **如果不修必踩的致命雷（2 个）**：其一，**“SQLite（gitignore）为事实源 + Git Markdown 允许手改反向写回”的双向混合双态**，在 `git checkout`、多人 `git pull`、新克隆仓库与多 worktree 下必然触发“双脑分裂”；其二，**Phase 1 严重超载且高估宿主 Hook 生态**——1 人 4 周同时写 9 张表、Event Log、哈希链、HLC、双态同步、编译器、DAG、4 重安全与双宿主 Hook 必延期，且把 Codex CLI 与 Claude Code 并列 Tier 1 Hooks 属于乐观假设。
3. **一句话建议**：Phase 0/1 必须**先划清 Git 与 SQLite 的单向事实源边界、砍掉过早的分布式同步包袱、把“无 Hook 宿主降级体验”升格为一等公民**，再写第一行代码。

### 2. Phase 0 启动前必须拍板的 P0 阻塞问题（5 条）

- **P0-1：混合双态存储的“双脑分裂”隐患**
  - **问题本质**：`docs/project_proposal.md` 4.1 节把 `.agentcarry/local/*.db`（被 `.gitignore` 忽略）定义为单一事实源，同时又允许人类手改进入 Git 的 `.agentcarry/*.md` 并通过 SHA-256 反向写回 SQLite。
  - **触发场景**：① 开发者 `git checkout feat-b` 切换分支，Git 里的 `adr/` 和 `PROJECT_INDEX.md` 变了，引擎误以为“人类手改了文件”并覆盖写回本地 DB；② 新成员 `git clone` 仓库后本地无 DB，无法重建项目状态；③ `git merge` 冲突后，DB 与 Markdown 彻底失步。
  - **建议修正方案**：**按资产属性切分单一事实源，禁止双向写回**。Git 文件为事实源（`project.toml`、不可变 ADR、L2 专题卡、任务定义），SQLite 对此只做可重建索引；SQLite 为事实源（`hit_count`、`last_hit_at`、瞬时 `handoffs`、`proposals`、`audit_events`、`capsules`）；`PROJECT_INDEX.md` 严格单向只读渲染（文件头注明 `AUTO-GENERATED, DO NOT EDIT`）。

- **P0-2：伪事件溯源（9 表 CRUD 与 Append-Only Event Log 范式打架）**
  - **问题本质**：Schema 同时维护 9 张状态表（每张都带 `hlc_ts`、`content_hash`）和一张 `audit_events`（带 `prev_hash`、`hlc_ts`），但未明确状态表是“由事件流投影而成”还是“直接 UPDATE 顺手记日志”。
  - **触发场景**：Phase 0/1 为赶进度直接对 9 张表做 SQL `UPDATE`，顺手往 `audit_events` 塞一条记录；到了 Phase 3 做 Pro E2EE 同步时，发现 `audit_events` 缺少完整状态变更上下文、外键与 DAG 约束在多机重放时频繁报错，被迫推倒重写同步内核。
  - **建议修正方案**：Phase 0 明确选定 **State-First + 审计快照**——状态表负责业务读写，`audit_events` 记录 `before_json / after_json` 支撑本地时光机回滚与安全审计；砍掉 Phase 0 业务表中的 `hlc_ts` 维护逻辑。

- **P0-3：Prompt Cache 击穿与宿主 Hook 能力错配**
  - **问题本质**：`ac prime` 动态编译注入 + `PostToolUse` 每 6 轮注入 Goal Recitation，若注入位置不当会直接击穿前缀缓存；且 Codex CLI 与绝大多数国产编码 Agent 并不具备 Claude Code 同等的 `PostToolUse` 注入能力。
  - **触发场景**：① 每次 `ac prime` 在系统提示词开头动态变化，导致 Anthropic / OpenAI / DeepSeek / GLM 的 Prefix Cache 命中率归零，长会话成本暴涨 3–5 倍；② `AC-008` 按计划适配 Codex CLI Hooks 时发现无对应生命周期钩子，验收卡死。
  - **建议修正方案**：静态稳定内容固定在会话前缀且按确定性排序；动态任务态与 Goal Recitation 仅作为最新一轮 `tool_result` 或尾部消息追加；修正 Tier 1 矩阵，确保无 Hook 宿主（MCP + 规则文件桥接 + CLI Wrapper）体验顺滑。

- **P0-4：安全威胁边界过度承诺（Shell 旁路问题）**
  - **问题本质**：只要宿主 Agent 拥有本机 Bash/Shell 工具权限，它就能直接执行 `sqlite3`、`rm`、`sed` 修改 `.agentcarry/local/*.db` 或 `project.toml`，完全绕过 MCP 和部分 Hook。
  - **触发场景**：模型为了“让验收通过”直接用 Shell 修改测试脚本或 `project.toml` 里的验证命令，或被恶意仓库脚本诱导直接篡改本地 DB。
  - **建议修正方案**：诚实区分两层边界——Hook/MCP 防模型惯性漂移、常规越权与被动投毒；防 Shell 恶意篡改靠 OS 沙箱/容器、Git 保护分支与外部 CI。同时在 `ac verify` 执行前对 `project.toml` 和受保护测试路径做 `git diff` 脏检查。

- **P0-5：`AC-001` 运行时冷启动延迟与原生依赖分发雷区**
  - **问题本质**：`PreToolUse` / `PostToolUse` 是高频同步阻塞调用。普通 Node.js + `better-sqlite3`（原生 C++ 编译）冷启动慢且在 Windows / WSL2 / 国内网络环境下极易 `node-gyp` 编译失败。
  - **触发场景**：一次重构连续触发 25 次工具调用白等 5–10 秒；社区用户 `npm i -g agentcarry` 编译报错流失。
  - **建议修正方案**：禁止 `better-sqlite3` 原生编译依赖；若选 TS，采用 Bun 单二进制分发（`bun:sqlite`，冷启动 ~20–30ms）或 Node 22+ `node:sqlite` + 轻量本地 UDS/Named-Pipe Daemon；若追求极致零依赖则选 Go。

### 3. 五视角深度评审与补充建议

- **视角 A（架构与数据层）**：
  - Git Worktree 下把项目 DB 统一放 `~/.agentcarry/projects/<project_id>/state.db`，仓库 `.agentcarry/` 只放进 Git 的声明与 Markdown。
  - 保留 `workspace_id/project_id/actor_type/actor_id/trust_level/provenance_event_id/content_hash`；砍掉 `hlc_ts`、`capsules` 表、`task_deps` 完整 DAG。
  - `AC-001` 推荐 **TypeScript Monorepo（`pnpm` + `zod` + 官方 MCP SDK）+ Bun 单二进制编译（`bun:sqlite`）+ 极薄 `DbAdapter`**。
- **视角 B（宿主生态与中文工作流）**：
  - Anthropic/OpenAI/GLM/DeepSeek/Qwen/Kimi 均重度依赖严格前缀缓存，必须静态前缀 + 动态尾缀分离。
  - 中文/国产 Agent 工作流 4 项补充：① **跨模型接续（Model-Agnostic Handoff）**比跨 IDE 更高频；② 中英文混排 Token 失真，建议内置保守字符权重估算器（ASCII `0.25 tok/char` + 非 ASCII `1.8 tok/char`）；③ 无 Hook 宿主（Cursor/Trae/Cline/ZCode）的一等降级方案（`AGENTS.md` 桥接 + MCP + `ac wrap`）；④ Day 1 考虑 Windows + WSL2（路径/Named Pipe/免编译分发）。
- **视角 C（安全红队）**：
  - 明确声明 **AgentCarry 是治理与防呆护栏，不是 OS 级沙箱**。
  - `cwd` 绑定统一 `fs.realpathSync()` + 最近祖先 `.agentcarry/project.toml` + 显式 UUID；多 worktree 共享 `project.toml`。
  - Write Gate 仅对 L1/ADR/全局偏好强拦截，L2 降级为标黄 + 降信任等级；核心防线是“低信任来源严禁直写 L1/ADR，必须进 `proposals` 审批”。
  - L1 降级到 L2 改为可撤销静默执行，避免审批疲劳。
- **视角 D（1 人 4 周砍刀）**：
  - 延后 3 项：① Markdown 双向写回 & 动态权重编译器；② `capsules`、`task_deps` 完整 DAG、`hlc_ts`；③ 通用高危 Shell 命令拦截器（不与 Claude Code/Codex 重复造轮子）。
  - 提前做死 2 项：① `realpath` + Worktree 路由解析器；② `ac doctor --check-budget` 与 `ac verify` 外部验证执行器。
- **视角 E（防膨胀反噬与商业）**：
  - `origin_why` 升级为**结构化证据锚点**（`task_id` / `adr_num` / `commit_sha` / `file:line`）+ **L1 槽位零和置换（One-In-One-Out）**。
  - Pro（\$12–19/月）纯 E2EE 同步护城河偏弱，建议叠加托管蒸馏与健康度周报；**Team（\$29–49/席/月）才是真正的高壁垒**。

### 4. Phase 0 / Phase 1 范围裁剪映射与草案
- 建议将 `AC-002` 缩为 4 包（`core`/`security`/`mcp-server`/`cli`，`web-ui` 与 `evals` 延后 Phase 2）；`AC-003` 缩为 6 表；`AC-004` 将 DB 迁至 `~/.agentcarry/projects/<project_id>/state.db`；`AC-005` 改单向渲染 + 零和置换 + 中英文保守 Token 权重 + 前缀缓存友好分层；`AC-006` 用 `depends_on_json` + `git diff` 脏检查；`AC-007` 聚焦 3 条核心硬防线并砍掉通用 Shell 命令拦截；`AC-008` 强化无 Hook 宿主一等降级路径。
- 强建议采纳 4 条：`DEC-05`（TS + Bun/内置 SQLite）、`DEC-06`（单向事实源禁反向写回）、`DEC-07`（Prompt Cache 静态前缀 + 动态尾缀）、`DEC-08`（安全边界声明：治理护栏 ≠ OS 沙箱）。

---

## 四、双盲交叉对比与最终裁决

### 4.1 高度共识雷区（双盲同时命中 → 建议 100% 采纳修正）

| # | 共识问题 | 两方共同诊断 | 建议落地修正 |
|---|---|---|---|
| **1** | **禁止 Markdown 自动反向写回 SQLite** | `git checkout` / `merge` / 新克隆 / Agent 改文件均会改哈希，既致“双脑分裂”，又把哈希变化错当成“人类最高授权”。 | **修订 `DEC-02`**：彻底废除自动反向写回；`PROJECT_INDEX.md` 严格单向只读导出；显式 `import` 仅生成待审候选，绝不自动授信。 |
| **2** | **诚实划清安全边界（治理护栏 ≠ OS 沙箱）** | 同 UID 下有 Shell 权限的 Agent 可直接绕过 Hook/MCP 修改 DB、配置与测试文件；仅凭退出码 `0` 不足以证明验收可信。 | **修订 `DEC-04`**：明确 Hook/MCP 只管受控入口与低信任晋升拦截，OS/容器/受保护 CI 管强隔离；**`ac verify` 证据必须绑定受验文件/命令版本（git diff/树哈希），代码或测试变动后旧证据自动失效**。 |
| **3** | **Prompt Cache 保护（固定前缀 + 动态增量后缀）** | 每次 `ac prime` 动态重排或塞入时间戳/计数到前缀，会击穿 Anthropic / OpenAI / GLM / DeepSeek 等前缀缓存，成本暴涨。 | **新增缓存约束**：会话内静态稳定块（规则/命令/索引）按确定性顺序固定前缀；动态现场与状态变化提醒仅在尾部按需追加（取消无脑“每 6 轮必注”）。 |
| **4** | **砍掉过早的分布式字段与 9 表重型架构** | `hlc_ts` 解决不了离线业务语义冲突；本地 `prev_hash` 挡不住同 UID 重写全链；9 表 + 完整 DAG + 休眠胶囊在 Phase 0/1 必然拖垮 1 人 4 周节奏。 | **修订 `DEC-03`**：Phase 0/1 采 **State-First + 同事务事件日志**，只保稳定实体/事件 ID、作用域、修订号与事件版本；砍掉 `hlc_ts`、`capsules`、`task_deps` 独立表与哈希链硬门槛。 |
| **5** | **`AC-001` 选 TypeScript，禁用 `better-sqlite3`** | 两方一致淘汰 Go（首版双工具链成本）与 `better-sqlite3`（原生 C++ 编译分发地狱），均主张 TS + 薄 `DbAdapter` 封装内置 SQLite。 | **新增 `DEC-05`**：确定 TypeScript + 薄 `DbAdapter` + 官方 TS MCP SDK（stdio）；具体运行时与包结构见 4.2 分歧拍板。 |
| **6** | **防膨胀禁止纯自由文本填表（Rubber-Stamping）** | 强制 `origin_why` 非空只会逼 LLM 填废话；`hit_count` 会奖励靠前旧内容；行数不能代替跨宿主 Token 预算。 | `origin_why` 改为**短理由 + 可解析结构化证据锚点**（task/ADR/commit/file:line）；L1 采用**固定槽位零和置换**；采用可复现的保守中英文 Token 估算器并标注口径。 |
| **7** | **减轻审批疲劳 + 砍掉 Phase 1 过度耦合** | ADR 草稿与可逆 L1→L2 降级不该阻塞弹窗；`AC-007/008` 耦合会卡死第 2 周 Dogfooding；纯 E2EE 同步难撑 \$12–19/月护城河。 | 红色审批仅留给**生效红线/验收策略修改、替换已接受 ADR、跨项目发布、隔离内容晋升**；优先打穿“第 1–2 周跨宿主接班闭环”；延后通用 Shell 拦截与 Pro 同步定价假设（先拿私有 Git + 短 Handoff 做对照组验证）。 |

### 4.2 关键分歧点甄别（需关注事实差异与取舍）

1. **分歧 1：Codex CLI 的真实 Hook 能力**
   - **GLM**：认为 Codex CLI 缺乏类似 Claude Code 的 Hooks，仅靠 `AGENTS.md` + MCP。
   - **Codex（一手文档/源码核实）**：Codex CLI **已有**启动/前后置/压缩 Hooks，但托管工具与 `write_stdin` 不覆盖、未获信任会跳过、超时可能放行。
   - **裁决建议**：采信 Codex 一手事实 + 两方共同结论——**废弃笼统的 `Tier 1 / Tier 2` 标签**，改为按「宿主 × 版本 × 能力矩阵（启动注入 / 前置阻断 / 后置补充 / 压缩恢复）」显式适配，同时把**无 Hook 宿主（CLI Wrapper + MCP + 规则桥接）当作一等可用路径**。

2. **分歧 2：TypeScript 运行时与目录结构（Codex 单包 + Node 24 vs GLM Monorepo + Bun）**
   - **Codex（本机实测）**：本机已有 `Node v24.23.0`（内置 SQLite 3.54.1，进程冷启动实测 P50 45.9ms / P95 55.3ms，且未装 Go），主张 **Node 24 LTS + `node:sqlite` + 单 npm 包（按目录分模块）**，先去掉逐工具高频拉进程，不预建 Daemon。
   - **GLM**：主张 4 包 pnpm Monorepo + Bun 单二进制（`bun:sqlite`）+ `DbAdapter`。
   - **裁决建议**：**推荐折中采优**——采用 **Node 24 LTS + 单包模块化目录（`src/core`, `src/security`, `src/adapters`, `src/mcp`, `src/cli`）+ 薄 `DbAdapter` 封装 `node:sqlite`**（零安装门槛、本机现成、不浪费时间搭 7 包 Monorepo，等真有 `web-ui` 再拆 workspace；且 `DbAdapter` 保留未来无缝切 `bun:sqlite` 或打包单二进制的后路）。

3. **分歧 3：DB 存放位置 & 作用域隔离模型**
   - **Codex**：强调**项目身份（project）与工作现场（clone + worktree + branch）必须分层**——多 worktree 共享已审核项目资料，但任务现场与 Handoff 必须按 worktree/branch 隔离，避免互相覆盖。
   - **GLM**：建议把 DB 移出仓库，放至 `~/.agentcarry/projects/<project_id>/state.db`，彻底避免 `.gitignore` 误提交和多 worktree 散落 DB。
   - **裁决建议**：**两者完美互补，一并采纳**——DB 统一放在 `~/.agentcarry/projects/<project_id>/state.db`，内部表按 `scope_id`（`clone + worktree + branch`）隔离活跃任务现场与 Handoff；仓库内 `.agentcarry/` 只放进 Git 的 `project.toml`、已有 ADR 指针与只读导出的 `PROJECT_INDEX.md`。

4. **分歧 4：Phase 0/1 的首版最小表规模（Codex 3–4 表极致精简 vs GLM 6 表）**
   - **Codex**：首版只落 `tasks`、`handoffs`、`audit_events` + 作用域元数据（ADR 直接引用已有 Git 文档，独立记忆表/`proposals` 待有真实流程再建），保证第 1 周 `init → handoff save → prime` 跑通、第 2 周立刻 Dogfooding。
   - **GLM**：保留 6 表（含 `memory_entries`、`decisions_adr`）+ L1 零和置换。
   - **裁决建议**：按迭代切片融合——**第 1–2 周（v0.1a）按 Codex 极简表打穿核心接班闭环与版本化验收门禁**；**第 3–4 周（v0.1b）再增量补入 L1 `memory_entries`（带结构化证据锚点 + 零和置换）与写前密钥/低信任拦截**。

5. **分歧 5：Pro 商业化与 E2EE 的密码学矛盾（Codex 独占高价值提醒）**
   - GLM 提出 Pro 叠加“E2EE 同步 + 云端托管蒸馏”，Codex 精准指出：**若服务端蒸馏需要明文，就不能对同一份数据同时承诺 E2EE**。后续 Phase 2/3 设计 Pro 时必须明确区分“端侧本地蒸馏 + E2EE 同步”或“用户可选显式授权脱敏摘要托管”。

### 4.3 最终决策落地记录

- [x] **决策 1（`AC-001` 技术栈与骨架）**：已拍板采用 **Node 24 LTS + TypeScript 单包模块化（`src/core`, `security`, `adapters`, `mcp`, `cli`）+ 薄 `DbAdapter`(`node:sqlite`) + 官方 TS MCP SDK(stdio)**，禁用 `better-sqlite3`。
- [x] **决策 2（事实源与 DB 路径）**：已拍板采用 **SQLite（存 `~/.agentcarry/projects/<project_id>/state.db`，按 `worktree/branch` 隔离现场）为动态状态事实源 + Git 放 `project.toml`/ADR/只读导出 `PROJECT_INDEX.md`（彻底禁自动反向写回）**。
- [x] **决策 3（Phase 0/1 瘦身节奏）**：已拍板采用 **v0.1a（第 1–2 周极速跑通作用域隔离 + Handoff + Prime + 版本化 `verify/done` 接班闭环）→ v0.1b（第 3–4 周叠加 L1 零和防膨胀 + 写前安全 + MCP + 跨宿主 5 任务验收）**两段式收敛。
- [x] **决策 4（首次 `git commit`）**：已确认将 `docs/sessions/*.transcript.jsonl` 加入 `.gitignore` 保留本地，对其余立项与评审文档执行本地首次基线提交。
