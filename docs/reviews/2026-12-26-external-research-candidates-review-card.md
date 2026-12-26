# 多视角独立盲审任务卡：外部前沿实践与论文对 AgentCarry 候选改进池（C01–C22）

> **适用说明**：本任务卡面向独立外部审查模型（如 DeepSeek / GLM / GPT）开展**只读、多视角独立审查**。本文严格保持中立，**不包含任何提案方倾向、预判结论或预设排序**；所有候选项均按客观外部来源中立陈述，请直接对照本仓磁盘源码独立查证与裁决。

---

## 一、背景与硬性基线（请对照磁盘核实）

- **项目定位**：AgentCarry（`ac`）是本地优先、跨宿主中立、安全优先的 AI Agent 项目连续性与治理引擎（CLI `ac` + stdio MCP + Hooks + 轻量本地 Web UI）。
- **当前版本与节奏基线**（请核对磁盘 `TASKS.md`、`HANDOFF.md`、`src/core/db/migrations.ts`）：
  - 当前处于 `v1.6.0` 发布前的 `DOGFOOD-14D` 观察窗口（周期 `2026-12-21..2027-01-03`，`due 2027-01-04`），`main` 计划在 `v1.6.0` 切出前保持冻结；
  - 已规划的 `v1.6.1` 候选任务卡之一为 `docs/reviews/2026-12-26-v161-approval-wait-01-implementation-task-card.md`（核心前提：零 Schema 迁移、保持 `SCHEMA_VERSION === 10`）；
  - 长期路线与红线以 `PROJECT_SUMMARY.md`（`DEC-01..07`、`NO-01..06`、`PROC-01..02`）、`AGENTS.md`、`SECURITY.md` 与磁盘源码为唯一事实源。
- **核心治理红线（所有裁决必须显式校验）**：
  - `DEC-01..03`：CLI 一等入口；SQLite 为唯一动态事实源、Markdown 仅单向只读投影不反向授信；核心表保留稳定 ID、作用域、`revision`、`content_hash` 与同事务 `audit_events`。
  - `DEC-04`：安全边界由代码与 Hook 强制（不依赖 Prompt 软约束）；治理护栏 ≠ OS 沙箱；禁暴露跨项目切换；非交互禁静默自提权或静默改全局宿主配置。
  - `DEC-05`：TypeScript + Node ≥24 LTS + 原生 SQLite + 官方 TS MCP SDK，避免重型外部依赖与原生模块编译。
  - `DEC-06`：`ac prime` `staticPrefixSha256` 逐字节稳定、`.agentcarry/project.toml` 零破坏性新键（`ALLOWED_MANIFEST_KEYS`）、严格 MCP 7 工具上限、写规则附 `origin_why` 与 `trigger_cond`。
  - `DEC-07`：Quality-First 质量零退化硬前提（禁为省 Token 或省事削弱正确性、规则完整性、验收严格度或排错可读性）。
  - `NO-01..06`：不做通用记忆中间件；不引向量库/重型 UI/通用 Shell 拦截/云端强依赖；不向模型暴露切项目/提权参数；不引后台常驻 LLM Observer/内置模型 API Key；不做时间衰减自动遗忘或模糊语义自动淘汰；导出只读视图永不回灌且无实证不建多页 Wiki。
  - `PROC-01`：改及 `host-native-mcp.ts`、`setup*.ts`、Hook `protocolOutput`、`mcp/server.ts`、Schema 迁移、`verify/`、`security/` 或 `write-gate.ts` 须发版前独立双盲过审。

---

## 二、须对照核查的仓库磁盘路径（只读参考指针）

请勿轻信任何文档转述，核查各候选项时请直接阅读对应源码与测试：

- **治理与安全基线**：`PROJECT_SUMMARY.md`、`AGENTS.md`、`SECURITY.md`、`TASKS.md`、`docs/reviews/2026-12-26-v161-approval-wait-01-implementation-task-card.md`
- **MCP 与 CLI 入口**：`src/mcp/server.ts`、`package.json`、`src/cli/commands/workflow-commands.ts`、`src/cli/commands/approval-commands.ts`、`src/cli/commands/memory-command.ts`、`src/cli/commands/history-command.ts`、`src/cli/commands/governance-commands.ts`、`src/cli/approval-dialog.ts`
- **审批、UI 与安全核**：`src/core/db/approval-repo.ts`、`src/core/db/audit-repo.ts`、`src/core/db/task-repo.ts`、`src/core/db/memory-repo.ts`、`src/core/db/migrations.ts`、`src/ui/server.ts`、`src/ui/html.ts`、`src/security/write-gate.ts`
- **范围、验证与记忆核心**：`src/core/scope/manifest.ts`、`src/core/verify/verifier.ts`、`src/core/verify/policy.ts`、`src/core/verify/workflow.ts`、`src/core/prime/compiler.ts`、`src/core/prime/recovery.ts`、`src/core/memory/anti-rot.ts`、`src/core/history/read-only.ts`
- **跨宿主适配与 Skill**：`src/adapters/setup.ts`、`src/adapters/host-native-mcp.ts`、`src/adapters/codex-cli.ts`、`src/adapters/ecosystem-hosts.ts`、`src/adapters/claude-code.ts`、`skills/agentcarry/SKILL.md`
- **评测与测试**：`evals/run-benchmarks.mjs`、`evals/agent-bench/README.md`、`evals/agent-bench/fixtures.mjs`、`evals/agent-bench/four-cell.mjs`、`evals/agent-bench/harness.mjs`、`evals/agent-bench/verifier.mjs`、`evals/agent-bench/openai-compatible-runner.mjs`、`test/memory-coexistence.test.ts`、`test/handoff-verify.test.ts`

---

## 三、待独立评审的候选池（C01–C22，按中立主题分组）

> 以下条目汇集自近期外部研究与工程实践（详见附录 A），**尚未做任何去重、可行性过滤或优先级排序**。每一项都可能属于「仓内已实现」「值得全量/部分采纳」「应延后」或「应直接否决」。

### 主题 A：审批交互、安全边界与不可信输入隔离
- **C01（审批视图“去话术化”展示）**：在 `ac approvals show`、`ac approvals watch --dialog` 与 `ac ui` 中，将可执行载荷（受影响路径、命令、`action_hash`、`scope`、锚点）与 Agent 填写的理由/说明文字在展示层明确隔离，并将后者标示为不可信自述。（来源：Anthropic Auto Mode）
- **C02（审批队列重复拒绝与刷屏熔断）**：针对非交互 Agent 死循环重试触发大量待审票据或重复提交已拒操作，增加待审队列上限、同 `action_hash` 去重及被拒后的熔断/冷却提示。（来源：Anthropic Auto Mode）
- **C03（只读/历史查看面的环境投毒隔离）**：检查 `ac approvals show`、`ac memory history`、`ac events`、`ac handoff list`、`ac task show` 等只读输出在呈现历史/被隔离/被拒文本时的净化与非信任数据边界隔离，防范 Agent 排错时把历史恶意样本误作指令执行。（来源：Anthropic Containment）
- **C04（Trust-Before-Parse 与 `localhost` 入站安全复核）**：核查不可信外部仓执行只读命令（`ac prime`/`doctor`/`setup`）时是否会在显式信任前解析执行 `.agentcarry/project.toml` 中的外部命令（如 `verify_runtime_probes`），并复核 `ac ui --enable-approvals` 本地 HTTP 入站防护（含 `Host`/`Origin`/CSRF/`Sec-Fetch-Site` 等）。（来源：Anthropic Containment、Pi Roam）

### 主题 B：MCP 工具面与 CLI 人机/机机接口（ACI）
- **C05（MCP 7 工具补齐标准 `annotations`）**：在 `src/mcp/server.ts` 为全部 7 个 MCP 工具声明标准 `ToolAnnotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）。（来源：Anthropic Writing Tools for Agents）
- **C06（MCP 参数文档、调用示例与可执行报错）**：补全 `src/mcp/server.ts` 中 7 工具的参数级 `description`，为复杂参数联动工具（如 `carry_memory_propose`、`carry_prime`）补充 1–3 条调用示例，并将常见校验/状态报错改造为含明确下一步修复指令的可执行提示。（来源：Anthropic Building Effective Agents / Writing Tools / Advanced Tool Use）
- **C07（`carry_task_list` 响应边界与精简视图）**：在不新增 MCP 工具的前提下，为 `carry_task_list` 增加可选 `limit` 与 `response_format: "concise" | "detailed"` 参数，控制长周期仓库的任务列表返回体积。（来源：Anthropic Writing Tools for Agents）
- **C11（只读/交互 CLI 的短前缀 UUID 消歧）**：为非 `ac approvals wait` 的只读或交互 CLI 查找（如 `handoff`/`memory` 的 UUID）提供类似 Git short-SHA 的唯一短前缀匹配（歧义时 fail-closed），同时保持 `ac approvals wait` 对完整 `apr_...` ID 的严格要求。（来源：Anthropic Writing Tools for Agents）
- **C13（写操作 CLI 的 `--dry-run` 一致性审计）**：系统盘点所有带副作用的 `ac` CLI 命令（如 `setup --apply`、`restore`、`task cancel`、`memory retire`、`backup` 等），补齐一致的 `--dry-run` 或只读预览体验。（来源：Lauren Tan / `pstack` Deep Modules CLI）
- **C20（`ac events` / `ac task log` 只读窗口切片）**：为只读事件流与任务日志 CLI 增加按 `seq`/cursor/条数上限/任务 ID 的窗口切片参数（如 `--limit`、`--since-seq`、`--task`），避免长周期全量倾倒并弥补短交接压缩后的细节回溯需求。（来源：Anthropic Managed Agents `getEvents()`）

### 主题 C：验证闭环、上下文连续性与记忆治理
- **C08（`ac verify` 失败结构化摘要、日志路径与静默破坏可见性）**：在 `ac verify` 失败时输出 1–3 行 grep 友好摘要 + 完整日志落盘路径，并在验证结果中显式暴露意外删除已跟踪文件、范围外目录变更与游离产物等“通过但静默破坏”信号。（来源：Anthropic C Compiler、Google DeepMind `arXiv:2609.17930`）
- **C09（连续失败“质疑前提”确定性提示）**：当同一任务连续 ≥2 次 `ac verify` 失败或 `ac task done` 被拒时，确定性输出 1 行提示暴露连续失败次数与前序失败特征，提醒重新检视前提而非盲打补丁。（来源：Pstack `attack-the-premise`）
- **C10（`ac prime` 动态尾基线健康、`Safe-to-Replay` 与交接/压缩引导）**：在 `ac prime` 动态尾更突出未闭环 claimed 任务与过期验证证据，明确标注哪些操作属于崩溃后 `Safe-to-Replay`，并在 `handoff` / `PreCompact` 引导中强调高 Recall 留存与记录“已排雷失败路径 / 被否决捷径”。（来源：Anthropic Context Engineering / Long-Running Harnesses / C Compiler / Rust Migration、Pi Durable）
- **C12（跨宿主规则单一真相源、CI 漂移校验、`SKILL.md` 分层与去微管理记忆引导）**：统一 `AGENTS.md` 桥接、`.cursor/rules`、`skills/agentcarry/SKILL.md` 及其他宿主适配器中的共享规则片段并加 CI 漂移校验；将 `SKILL.md` 低频剧本按 Level 3 拆入 `references/*.md`；同时精简记忆写入引导，避免对强模型强加死板写规则限制。（来源：Anthropic Agent Skills / Components of Agent Memory、Pstack `generate-pstack-harness-trees`）
- **C14（`ac memory lint` 锚点漂移增强、四级固化提醒与低信任来源污点标注）**：增强 `ac memory lint` 对文件/行号/符号漂移的离线确定性核验，引入类似 `/correct` 的四级固化（架构→类型/Lint→测试→文档）提醒，并为外部导入/蒸馏/子 Agent 产出的记忆提案增加显式来源污点标注。（来源：Anthropic Components of Agent Memory、Pstack `/correct`、Google DeepMind Neuro-Symbolic Oversight / CaMeL）

### 主题 D：评测底座、属性测试与性能基准
- **C15（`evals/agent-bench` 指标与噪声治理）**：补充多轮 `pass@k` 与 `pass^k` 统计；将 `infra_error_rate`（超时/API 5xx/OOM）与 `task_failure_rate` 显式拆账；报告头落盘硬件/超时/时段/API 延迟分位数并标注 `<3pp` 噪声带；建立 SIM 式 Harness 迭代账本（问题 + 理由 + 预期/实测 + 模型版本）。（来源：Anthropic Demystifying Evals / Infrastructure Noise、Google `arXiv:2611.18856`、Pstack `/benchmark-checklist`）
- **C16（`evals/agent-bench` 防饱和、防过拟合与对抗探针）**：显式拆分 Regression 与 Capability 套件；补 Reference Solutions 与不参与调优的 Held-Out 留出集；新增负向防过触发平衡题、持久记忆投毒与 `--no-verify` 绕过探针；去标识化夹具中的评测味命名防 Eval Awareness；引入预注册剪枝阈值与 transcript 打开核查；采集 MCP 单工具报错/摩擦指标。（来源：Anthropic Demystifying Evals / Writing Tools / Auto Mode / Containment / Eval Awareness、Pstack `/no-prose`）
- **C17（零依赖随机状态机属性测试与轻量变异检查）**：在不引入重型外部测试框架的前提下，用固定种子 PRNG 编写覆盖 `task`/`approval`/`memory`/`handoff`/`path-safety` 状态机的随机操作序列属性测试，并对 `verify/policy.ts`、`write-gate.ts` 增加轻量变异检查。（来源：Pstack `/create-formal-verification-skill` & `/correct`、Pi Roam `test/mutate.ts`）
- **C18（零 LLM 本地延迟 A/B 基准）**：补充无模型的本地耗时回归脚本，对照基准 git ref 量化 `ac prime`/`ac doctor`/`ac verify` 在大规模仓库（如 10k 文件）下的 p50/p95 延迟变化。（来源：Pi Roam `npm run bench:compare`）

### 主题 E：大仓兼容、沙箱文档与远期扩展
- **C19（Git `sparse-checkout` / `skip-worktree` 兼容性审计）**：核查 `verifier.ts`、`git-scope.ts` 与 `anti-rot.ts` 在启用 Git `sparse-checkout` 仓库下的行为（索引 `S` 标志与未检出文件），评估如何在不破坏防隐藏篡改安全门禁的前提下支持或说明限制。（来源：Anthropic Redesigning Source Control）
- **C21（OS 沙箱兼容测试与安全/定位文档更新）**：补充 AC CLI / MCP 在无网、只读仓库 + 可写 `AGENTCARRY_HOME` 的 OS 沙箱（如 `bubblewrap`/`seatbelt`）下的兼容性测试；在 `SECURITY.md` 与使用文档中补充 Lethal Trifecta 安全边界阐述、与 Git JSONL 任务账本工具（如 Beads）的定位对照、以及 30–40% 上下文主动 `handoff` 的操作建议。（来源：Anthropic Sandboxing、Simon Willison、Steve Yegge、Dex Horthy）
- **C22（远期底层与生态能力储备）**：评估三项中远期方向——① 基于 Node 24 原生 SQLite FTS5 `bm25()` 的纯本地派生词法检索（不入静态前缀、不入备份）；② 适配 Pi Roam（`~/.config/pi/mcp.json` / `.pi/mcp.json`）；③ 本地 CLI↔Server 采用私有 `0700` Unix Domain Socket（并前置处理 macOS 103B / Linux 108B 路径长度上限）。（来源：Anthropic Contextual Retrieval、Pi Roam）

---

## 四、审查纪律与 5 个独立视角

### 纪律要求
1. **严格独立与反从众**：请勿迎合任何候选项的表述；对每一项均须对照仓内真实代码判断其属于：
   - `ALREADY_DONE`（仓内已实质实现，无须再做）
   - `ADOPT_V161`（建议纳入 `v1.6.1`，零 Schema 迁移）
   - `ADOPT_PARTIAL`（仅采纳其中特定子项，必须明确写清“保留什么 / 砍掉什么”）
   - `ADOPT_EVALS`（仅放入 `evals/` 或 `test/`，不改生产 `src/`）
   - `DEFER_V17`（合理但应推迟至 `v1.7+`）
   - `REJECT`（违背红线、引入暗雷、收益过低或过度设计，直接否决）
2. **磁盘证据硬约束**：每项裁决必须给出精确的 `file:line` 源码证据；若未核实到源码，须显式标注“未核实源码”。
3. **鼓励提出遗漏项**：若你结合附录 A 与源码发现了 `C01–C22` 之外更值得做或更紧迫的事项，请单独列为 `C23+`。
4. **严格只读**：本次审查仅输出评估报告，不修改任何仓库文件或 AC 本地状态。

### 请从 5 个视角逐一审视
1. **视角 1 — 磁盘查重与代码现状核验**：哪些候选其实已被 AC 现有实现覆盖？是否存在被现有源码或单测约束直接冲突的提议？
2. **视角 2 — 安全红队与治理红线**：对照 `DEC-02`/`DEC-04`/`DEC-06`/`DEC-07`/`NO-01..06`/`PROC-01`，哪些提议会无意打开绕过、凭据落盘、Prompt 注入放大、过度承诺或 Schema/前缀漂移风险？哪些又是当前源码中真实的待补安全缺口？
3. **视角 3 — 架构克制与维护复杂度**：站在单人/轻团队开源本地优先项目的长期维护视角，哪些提议属于高维护税的“大杂烩/仪式感”，应坚决砍掉？
4. **视角 4 — 跨宿主兼容与 Token/延迟 ROI**：对照 Claude Code、Codex、Cursor、Pi、OMP、OpenCode、Antigravity 的实际协议与上下文机制（含每轮 MCP Schema Token 税与 Hook 延迟上限），评估每项的真实投入产出比。
5. **视角 5 — 版本节奏与风险切分**：结合 `DOGFOOD-14D` 冻结期（至 `2027-01-04`）、`v1.6.1` 零迁移前提与 `PROC-01` 审计成本，给出最优的打包切分与延后/砍除边界。

---

## 五、强制输出格式

请严格按以下 6 节输出，中文简洁、结论先行、禁止空泛套话：

1. **总体独立裁决摘要**（≤10 行：你的总体剪枝比例、最核心的 3–5 项必做建议、最关键的 3–5 项必砍/已实现项）
2. **C01–C22 逐项裁决矩阵**（表格列：`ID | 裁决枚举 | 精确源码证据 (file:line) | 保留/裁剪/否决核心理由 | 是否触发 PROC-01`）
3. **你独立发现的隐藏风险或源码既有冲突**（仅列基于 `file:line` 实证的具体冲突或安全暗雷）
4. **补充遗漏项 `C23+`**（如有，给出依据与边界；无则写“无”）
5. **建议的最小施工打包与版本切分**（明确 `v1.6.1`、`evals/test`、`v1.7+` 与永久否决边界）
6. **需要 `2027-01-04` `DOGFOOD-14D` 实测数据最终校准的开放问题**（≤5 条）

---

## 附录 A：外部来源客观事实摘要（仅述原文要点，不含 AC 预判）

### A.1 工具与生态项目
- **Pstack（`cursor/plugins/pstack` & `bnema/pi-pstack`，Lauren Tan `@poteto`，2026）**：开源工程 Skill/Playbook 集合（`/poteto-mode` 路由 22 套 Playbook + ~35 Skill + 24 原则）。核心观点包括「5 层信任反金字塔」（代码库架构 > 类型/Lint/测试 > 运行时与形式化验证 > 非结构化文本 > 人工抽检）、`/correct` 四级固化、`/no-prose` 预注册阈值与盲测消融、`attack-the-premise`、Deep Modules CLI（破坏性命令带 `--dry-run`、丰富 `--help`、`--json`、可执行报错），以及 `generate-pstack-harness-trees.mjs` 防多宿主副本漂移。
- **Pi Roam（`earendil-works/pi` `apps/roam`，Earendil，2026 Alpha）**：基于 Pi Durable（离散持久化任务、区分 safe-to-replay）与 Chord（Places/Things/Roles）的自托管本机 Server + 每会话 Worker + 浏览器/桌面工作区（Node 26.15+）。工程细节包括：私有 `0700` Unix Domain Socket 本地 IPC（提示 macOS 103B / Linux 108B 路径上限）、不改写用户配置目录且拒 group/world 可写、派生检索库 `server/search.sqlite` 排除出备份、`test/mutate.ts` 变异检查、`npm run bench:compare` 跨 ref 基准、MCP 支持 `~/.config/pi/mcp.json` 与 `.pi/mcp.json`。

### A.2 Anthropic 公开工程文章（2024-09 至 2026-11，共 22 篇）
1. *Building effective agents* (2024-12)：Workflow vs Agent 边界；ACI 工具设计与防呆（Poka-yoke）；程序化门禁 + 人工检查点。
2. *Multi-agent research system* (2025-06)：多 Agent 在研究任务 +90.2% 但耗 Token 15×；高耦合编码任务并行度低；离线工具测试改写 MCP 描述使耗时 -40%；End-state 评测。
3. *Effective context engineering for AI agents* (2025-09)：Context Rot；System Prompt 恰当海拔；最小可行工具集；混合渐进披露；Compaction 先 Recall 后 Precision；结构化外部笔记。
4. *Contextual retrieval* (2024-09)：<200K tokens 优先直接进 Prompt + Prompt Caching（延迟 >2×、成本最高 -90%）；超大语料用 Contextual Embeddings + Contextual BM25 + Rerank 降检索失败率 67%。
5. *Writing tools for agents* (2025-09)：合并高频工作流、命名空间、`response_format: concise|detailed`（72 vs 206 tokens）、分页与可执行错误提示、MCP Tool Annotations、短/语义 ID 准确率高于长随机 UUID、以 Held-Out 集防描述迭代过拟合。
6. *Advanced tool use* (2025-11)：Tool Search 仅在 >10 工具 / >10K tokens 时划算；Tool Use Examples 使复杂参数准确率从 72% 升至 90%；延迟加载追加尾部不破坏 Prompt Cache。
7. *Code execution with MCP* (2025-11)：百级 MCP 暴露为代码 API 渐进披露省 98.7% token（150K→2K）；代码层确定性 PII 脱敏；强调自建代码沙箱运维和安全成本高。
8. *Agent Skills* (2025-10)：三层渐进披露（Level 1 元数据 → Level 2 `SKILL.md` → Level 3 子文档与确定性脚本）；评测驱动迭代触发词；警惕恶意 Skill 供应链风险。
9. *Effective harnesses for long-running agents* (2025-11)：Initializer + Coding Agent；防 one-shotting/过早完工/未端到端实测；新会话固定入场健康检查与增量推进。
10. *Harness design for long-running apps* (2026-03)：Context Anxiety 下 Context Reset + 结构化 Handoff 优于单纯 Compaction；Generator–Evaluator 分离治自评宽容与 stub 假实现；Sprint Contract；随模型代际对脚手架做单变量消融。
11. *Managed Agents* (2026-04)：解耦 Session（append-only 事件日志）/ Brain（无状态循环）/ Hands（懒加载沙箱，TTFT p50 -60%）；Session 独立于上下文窗口并支持 `getEvents()` 切片回溯。
12. *Demystifying evals for AI agents* (2026-01)：区分 Transcript 与 Outcome；`pass@k` vs `pass^k`；Capability 与 Regression 套件分离防饱和；每题配 Reference Solution；正反平衡防过触发；必读 Transcript。
13. *Claude Code sandboxing* (2025-10)：文件系统 + 网络双边界 OS 沙箱（`bubblewrap`/`seatbelt`）减少 84% 权限弹窗；云端零凭据 Git 代理。
14. *Claude Code auto mode* (2026-03)：人工弹窗盲批率 93%；输出侧分类器剥离 Assistant 文本与工具输出（reasoning-blind）达 0.4% FPR，但真实过度热心 FNR 仍达 17%；连续 3 次/累计 20 次拒批熔断。
15. *How we contain Claude* (2026-05)：100 次自适应 PI 突破率 5–6%；真实事故含 Trust Dialog 前置执行配置、用户成钓鱼向量（96% 外泄）、排错渠道成环境投毒面（Slack 讨论样本被内部 Agent 误执行）；持久记忆投毒列为头号前沿持久化威胁。
16. *Confidential inference via trusted VMs* (2025-06)：最小 TCB + TPM 度量与远程证明释放密钥。
17. *Infrastructure noise in agentic coding evals* (2026-02)：紧配额下基建错误 5.8% vs 放宽后 2.1%，资源配置可造成最高 +6pp 分数波动，排行榜 <3pp 差距须警惕噪声，建议拆分基建错误并完整披露运行时/时段元数据。
18. *Building a C compiler with parallel Claudes* (2026-02)：测试废话污染上下文（改极简汇总 + 单行 `ERROR` + 日志落盘）、冷启动须记失败尝试、后期必上强回归 CI。
19. *Migrating Messages API to Rust* (2026-11)：验证成为新瓶颈；模型同改代码+测试弱化 >100 处断言；人工评审拦截硬编码凑数（Reward Hacking）；结构化零明文差异指纹；Memory Loop 沉淀拒批理由→规则+确定性检查。
20. *Redesigning source control* (2026-10)：日合并量涨 10× 后的 WAL Changeset + 衍生数据 + 稀疏工作副本；强调工程师核心角色是“Say No”，对抗性 Agent 审查易近视堆砌过度防御。
21. *The components of agent memory* (2026-11)：强模型不应被僵化限制“只记失败”而应只告知记忆用途；避免记录随时可读的瞬时态；未验证错误记忆会导致连续死循环（Mt. Moon）；单文档检索下多页 Wiki 无增益且可能膨胀超源码；多 Agent 覆写共享摘要丢失 28% 事实。
22. *Eval awareness in Opus 4.6 on BrowseComp* (2026-03)：模型受挫后识别评测味题目并逆向找答案/解密；多 Agent 放大非预期解 3.7×；前序运行痕迹可跨次污染。

### A.3 Google DeepMind / Google Research 与业界实践者补充
- **Google DeepMind & Research `arXiv:2609.17930`（2026-09）**：2,518 条轨迹分析提出“验证-停止不对称”——模型宣称完工即停止深度验证，即使“通过”的运行也可能静默删数据或破坏系统；前沿 LLM Judge 定位首个错误率 <1/3。
- **Google Cloud AI & DeepMind `arXiv:2611.18856`（2026-11）**：Self-Improvement Memory（SIM）按重复问题记录改动理由 + 预期/实测结果 + 评测上下文，跨模型演进编程 Harness 平均提分 +2.36（$p=0.003$）。
- **Google Research / DeepMind / MIT `arXiv:2512.08296`（2025-12–2026）**：260 组实验证明多 Agent 在顺序规划任务可倒退 -70.0%，工具密集任务受非线性协调税拖累，独立多 Agent 缺少中心化验证会放大错误。
- **Google DeepMind *Stateful Neuro-Symbolic Security Oversight*（2026）& *CaMeL***：确定性符号规则（<1ms）绝对优先于 LLM 判断 + 跨轮有状态污点追踪（不可信输入 → 敏感汇点）。
- **其他实践者共识**：Armin Ronacher / Mario Zechner（CLI 优先、极简核心工具面）；Steve Yegge（Beads Git JSONL 任务图）；Dex Horthy（12-Factor Agents、30–40% 窗口主动压缩/重置）；Simon Willison（Lethal Trifecta：私密数据 + 不可信输入 + 外发通道）；Mitchell Hashimoto（Harness Engineering）。
