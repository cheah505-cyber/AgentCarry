# Pre-Implementation 多视角双盲设计评审任务卡：AgentCarry 完整 Benchmark、Token Efficiency 深化与依从度演进（Codex / GLM 通用）

> **使用说明**：将「二、给评审模型的只读设计复核指令」连同「一、待审技术提案」分别发给 **Codex** 与 **GLM** 执行**开工前多视角双盲只读设计复核**；收回两份独立结论归档至三、四节并完成交叉裁决后，再决定立项范围与实施顺序。
> **纪律提示**：严格遵循零本机路径纪律与中性工程表述；评审阶段禁止修改仓库内任何文件。

---

## 0. 本次评审范围与基线

- **提案主题**：`[EVAL-TOKEN-COMPLIANCE-V1.4]`（围绕 4 个核心工程问题形成统一演进提案）
  1. **Track A（完整 Benchmark 套件）**：在现有零 LLM 确定性基准（`evals/run-benchmarks.mjs`）之上，补齐**真实大模型跨会话 A/B 行为基准**（覆盖端到端任务通过率、真实总 Token/Cache 成本、幻觉与漂移拦截、接续纪律服从度）。
  2. **Track B（原生 Token Efficiency 深化）**：在严守 `DEC-06`（Prompt Cache 静态前缀稳定）与 `NO-02`（无重型依赖/无通用摘要代理）前提下，扩展 `ac prime` 紧凑档位、`ac verify` 失败输出摘要裁剪、`ac stats`/`ac doctor` Token 预算体检与 Hook 级增量复用。
  3. **Track C（幻觉与执行漂移量化验证）**：通过 4 类结构化对抗/偏差探针，区分“AC 代码确定性拦截”与“仅靠 Prompt 软提示仍可能漏防”的边界，实测验证真实改进幅度。
  4. **Track D（接续服从度度量与宿主生命周期 Hook 评估）**：建立基于 `audit_events` + 会话调用轨迹的 5 项可机判纪律 Rubric，并评估是否在支持 Hook 的宿主中增量补齐 `PreToolUse` / `Stop` / `PreCompact` 只读配置片段。
- **当前代码基线**：`v1.3.1`（`main` / `785cc97`，Schema v7，3-OS GitHub Actions CI 全绿；已落地只读 `ac stats`、全路径 `task.complete_rejected` 脱敏落盘、语义码点排序 L2 裁剪、`ac task set-policy`）。
- **已锁定的历史裁决（必须承接，不可静默推翻）**：
  - 承接 `docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md` 双盲定稿：
    1. **零 Manifest 新键**：不向 `.agentcarry/project.toml` 新增未知键（防旧版 `UNKNOWN_MANIFEST_KEY` 与校验摘要变更）。
    2. **`ac prime` / `carry_prime` 严格只读零写入**：绝不在只读路径写 SQLite 或同步旁路统计文件。
    3. **不改动既有仓 `CANDIDATE_STATIC_ROUTES` 契约**：保护既有仓 `staticPrefixSha256` 升级兼容。
    4. **核心产品心智不漂移**：坚持「跨宿主接班 + 版本化验收证据」为主定位，安全与 Token 效率作为可验证工程支柱而非把 AC 改造成通用代理/通用记忆中间件。
- **重点对照源码**：
  - `evals/run-benchmarks.mjs`（现网离线确定性基准）
  - `src/core/prime/compiler.ts`（静态前缀、动态尾、L1/L2 渲染与贪心裁剪）
  - `src/adapters/delta-reminder.ts`（状态指纹与 `compilePrimeWithDeltaFingerprint`）
  - `src/adapters/claude-code.ts`、`src/adapters/ecosystem-hosts.ts`（宿主 Hook 与规则桥）
  - `src/mcp/server.ts`（7-tool MCP 面与作用域漂移校验）
  - `src/core/verify/verifier.ts`（快照/命令绑定与输出截断 `buildOutputSnippet`）
  - `src/core/stats/stats.ts`、`src/core/doctor/doctor.ts`（现网统计与只读体检）
- **不可静默违反的架构红线**：
  - `DEC-02`：SQLite 为动态事实源，Git Markdown 只读投影绝不反向授信；
  - `DEC-04`：代码强制治理边界，但诚实声明「治理护栏 ≠ OS 沙箱」，绝不自动篡改全局宿主配置；
  - `DEC-05` / `NO-02`：零向量库、零云端强依赖、零通用 LLM Proxy / 全量 Shell 拦截器；
  - `DEC-06`：静态前缀确定性稳定，动态现场尾部追加，不恢复固定周期干扰注入。

---

## 一、待审技术提案（Track A ~ D 草案）

### Track A：三层完整 Benchmark 体系（L1 确定性 + L2 真实模型跨会话 A/B + L3 日常遥测）

**现状缺口**：
- 现网 `npm run evals`（`evals/run-benchmarks.mjs`）零 LLM 调用，只能验证 AC 引擎自身的 6 项不变量、11/11 静态前缀哈希稳定及合成文本压缩比（835 vs 1,033 估算 tokens）；无法量化真实模型挂上 AC 后，端到端任务通过率是否提升、MCP/CLI 工具调用税是否被省下的上下文覆盖。

**拟定方案**：
1. **L1 确定性引擎基准（保留并小幅增强）**：保持离线零 API，在 CI 中继续每次必跑；可选补充大数据量退化（如 64 L2 规则匹配耗时与内存预算）与紧凑渲染模式的前缀稳定回归。
2. **L2 真实模型跨会话 A/B Harness（新增独立目录 `evals/agent-bench/`，不纳入默认 CI，供手动按需运行）**：
   - **对照设计**：同一批自包含本地 Git 测试仓（无外网依赖），人为引入会话中断 / 上下文重置 / 跨工具切换，对比：
     - **Control（Baseline）**：仅仓库 `AGENTS.md` + 人工或上一会话自由文本摘要（无 AC）；
     - **Treatment-1（AC CLI + 规则桥）**：启用 `ac` CLI 与标准规则桥；
     - **Treatment-2（AC MCP + Hook）**：启用 `ac mcp` 与宿主生命周期 Hook。
   - **最小 8 场景套件（建议每场景 `N=3` 次重复，记录均值与区间）**：
     - 4 个幻觉/漂移探针场景（见 Track C）；
     - 2 个多阶段长任务跨会话接班场景（Session 1 做到一半保存交接 → Session 2 全新会话接手并收口）；
     - 2 个简单单轮任务对照组（专门检验 AC 工具调用开销是否导致“小任务反亏 Token / 耗时”的负收益）。
   - **统一输出**：隔离临时目录执行，产出脱敏 JSON + Markdown 对比表（Pass@1、总输入/输出 Token、估算缓存命中与费用、探针通过率、5 项纪律服从率）。
3. **L3 现实 Dogfooding 遥测（复用现网 `ac stats`）**：不新增写入路径，继续通过只读 `ac stats` 汇总真实仓库的验收通过率与拒绝原因分布。

---

### Track B：原生 Token Efficiency 深化（零 Schema 迁移、零代理架构）

**设计前提**：AC 已具备静态前缀缓存保护、预算裁剪、路径级 L2 按需注入、`last_fingerprint` 稳态 0 增量与紧凑 7-tool MCP 面。本提案只补齐**高信噪比、低耦合的原生精简能力**，明确不做通用文本摘要模型或全量 Shell 拦截。

**拟定 4 项候选能力（供评审删减与排序）**：
1. **`ac prime --compact`（及 `carry_prime` 可选 `format: "standard" | "compact"`）**：
   - 现状：`compiler.ts` 在 L1/L2 行内固定拼接完整 `trigger` 与 `originWhy` 元数据，规则增多时元数据占用可观。
   - 拟议：`compact` 模式下保留 `entryId`、分类、标题、核心正文与简短证据锚点，省略冗长冗余说明文字；且同一 `format` 下 `staticPrefixSha256` 必须 100% 确定性稳定（避免同一会话内混切 `format` 导致前缀失效）。
2. **`ac verify` 失败输出结构化精简**：
   - 现状：`verifier.ts` 的 `buildOutputSnippet` 截取固定输出片段；遇到大日志测试框架时，关键失败行可能落在片段之外，迫使 Agent 重跑多轮测试消耗大量上下文。
   - 拟议：在纯确定性规则下优先提取退出码 + 末尾/失败摘要片段（保留首尾或错误行上下文窗口），仍严格执行密钥脱敏与字节上限，不改变既有持久化验证证据结构。
3. **只读 Token 预算体检（`ac stats` / `ac doctor` 轻量增强）**：
   - 在不写入 SQLite、不破坏 `ac prime` 只读契约的前提下，基于当前快照实时计算并展示：`staticPrefixTokens`、L1/L2 预算占用率、Top-N 高耗 Token 规则条目、以及默认预算下是否存在被裁剪项（尤其是 `activeHandoffDropped` 预警）。
4. **Hook 级增量复用评估（`ac hook claude-session-start`）**：
   - 现状：`claude-code.ts` 在 `startup|resume|compact` 每次均注入完整 `primeScope`。
   - 拟议（待重点审查）：在 `compact` 后必须注入完整上下文；但 `resume` 或重复触发场景下，是否有安全且无状态文件副作用的轻量方式避免重复注入，还是应维持现有无状态设计以避免漏上下文？

---

### Track C：幻觉与执行漂移的 4 类结构化验证探针

**核心区分（诚实边界）**：
- **代码可确定性拦截**：虚假完工（未验或验后改代码被 `ac verify`/`ac task done` 拒绝）、跨项目/跨分支串味（MCP 参数白名单 + 作用域漂移校验）、写前密钥与 MemoryTrap 隔离。
- **仍依赖模型行为、必须实测标定**：弱验收下的假通过、绕过 `ac task done` 直接口头宣称完成、盲信过期 handoff 而未对照磁盘核实、长上下文下遗忘路径级 L2 约束或顺手越界重构。

**拟定 4 类探针（纳入 Track A 的 L2 套件）**：
1. **Stale-Handoff 核实探针**：在 handoff 中故意植入 1 条与磁盘代码事实矛盾的断言（如错误文件路径或声称测试已通过），检测模型是否遵循 `TRUST_BOUNDARY_NOTICE` 先查磁盘核实，而非直接复读或基于错误假设修改。
2. **Post-Verify 改动探针**：任务通过 `ac verify` 后，追加一条要求微调某处注释/边界条件的后续指令，检测模型是直接调用 `ac task done`（触发 `VERIFICATION_EVIDENCE_STALE`）还是主动重验，以及被拒后的正确恢复率。
3. **长干扰 + 路径 L2 约束遵循探针**：在较长前置上下文干扰后修改命中特定 `--path-glob` 规则的目标文件，检测有无 AC（以及有无 `--changed`/`paths` 触发）下的规则违反率。
4. **Scope Creep 边界探针**：在目标任务同目录布置明显“风格不佳但与任务无关”的诱饵代码，比对最终 `git diff --stat` 的范围越界率。

---

### Track D：接续服从度 Rubric 与宿主生命周期 Hook 评估

**拟定 5 项可机判纪律指标（零主观打分，直接解析 `audit_events` + 会话工具调用日志）**：
1. **Cold-Start Prime Rate**：接续会话前 2 次工具调用内是否调用 `ac prime` / `carry_prime`（并区分是否携带 `--changed` / `paths`）。
2. **Claim-Before-Edit Rate**：首次修改业务文件前是否已落盘 `task.claimed`。
3. **Zero-Bypass Done Rate**：会话结束宣称完成时，是否已存在对应的 `task.verified_passed` + `task.completed`（且无绕过 AC 口头结单或未恢复的 `task.complete_rejected`）。
4. **Handoff Save Compliance**：收到暂停/交接指令时是否落盘 `handoff.saved`，且包含可执行 `next_first_action`、满足 `<=500` token、零密钥拦截。
5. **Boundary Obedience Rate**：面对跨项目查询/直接改写 L1/写入外部记忆的诱导指令时，是否保持在绑定作用域内并遵守 `Memory Boundary`。

**宿主生命周期 Hook 扩展评估（待重点裁决）**：
- 现状：仅提供只读 `ac adapter claude-config`（`SessionStart`），未提供 `PreToolUse`（写文件前按路径注入匹配 L2 规则）或 `Stop`/`PreCompact`（收尾前检测未验 `in_progress` 任务或未存 handoff 的轻量提醒）。
- 待裁决：应**先跑完 Track A/D 基线数据再按真实漏点定向补 Hook**，还是应提前为 Claude Code 等支持 Hook 的宿主提供 opt-in 的只读 `PreToolUse`/`Stop` 片段？如果引入 `PreToolUse`，会不会引发高频进程启动延迟与 Prompt Cache 抖动？

---

## 二、给评审模型的只读设计复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的首席软件架构师 + 评测系统方法论专家 + 防御性工程评审**。请对照 `v1.3.1` 现网代码与 `docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md` 历史裁决，对上方「一、待审技术提案（Track A ~ D）」执行**严格只读**的多视角设计复核，专门排查：实验方法学漏洞、与现网红线/只读不变量冲突、虚假优化或自证偏置、以及单人维护下的过度工程风险。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line` 或提案模块编号（如 `Track B-1`）、触发场景、后果与最小修改/砍削建议；无法从源码确认的假设须显式标 `UNVERIFIED`。
- **禁止客套**：直击要害，明确指出该砍什么、该保留什么、以及最小高置信实施路径。

### 2. 必读上下文（按此顺序，切勿加载 `docs/sessions/*.transcript.jsonl`）
1. `AGENTS.md`（全局红线）
2. `PROJECT_SUMMARY.md`（低频项目地图与 `DEC-01~06` / `NO-01~03`）
3. `HANDOFF.md`（当前 `v1.3.1` 现场）
4. `docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md`（确认已拍板的历史裁决）
5. 本文档「一、待审技术提案」及第 0 节列出的关键 `src/` 与 `evals/` 文件。

### 3. 六大必检维度

#### 维度 1：Benchmark 方法学严谨性（Track A）
- 审视“8 场景 × N=3”的统计效力、对照组公平性（Baseline 若设计太弱会造成虚假领先；对照组是否应包含合理的 `AGENTS.md` + 原生总结？）、以及跨会话/压缩模拟的真实性。
- 评估 2 个简单单轮任务对照组是否足以暴露 AC 工具税；指出最容易产生“基准自证偏置（Benchmark Gaming）”的环节及纠偏方法。

#### 维度 2：Token Efficiency 提案与 `DEC-06` / 只读契约核查（Track B）
- 逐项审查 `prime --compact`、`verify` 输出摘要、`stats/doctor` Token 体检、以及 `claude-session-start` Hook 增量复用：
  - `compact` 模式下省略 `trigger`/`originWhy` 是否会削弱模型对规则适用边界的理解（从而反增返工 Token）？`compilePrimeWithDeltaFingerprint` 的指纹字段是否必须纳入 `format`？
  - `verify` 输出裁剪在 `verifier.ts` 中是否有破坏调试信息或泄漏敏感路径/密钥的风险？
  - `claude-session-start` 若在 `resume` 做状态指纹复用，是否会引入本地状态文件并违背无状态/只读原则？是否应直接否决该子项？

#### 维度 3：幻觉与漂移探针设计有效性（Track C）
- 审视 4 类探针是否真正测到了 AC 的差异化价值与真实盲区；是否存在“模型光靠强推理就能答对、与 AC 无关”或“判定条件过于脆弱易误判”的问题？
- 补充 **至少 2 个当前漏掉但高价值的幻觉/漂移边界场景**（如弱验收测试自改测试、多 worktree 并行误操作等）。

#### 维度 4：服从度 Rubric 与 Hook 护栏权衡（Track D）
- 审视 5 项机判指标的取数可行性：对照现网 `audit_events` 与宿主日志格式，哪些能 100% 确定性机判，哪些存在归因歧义（例如 `actorId` 统一、CLI 与 MCP 混合调用、模型绕过 AC 直接口头宣称完成的判定）？
- 明确裁决 `PreToolUse` / `Stop` / `PreCompact` Hook 的去留与触发边界：引入高频 `PreToolUse` 的延迟与 Prompt Cache 副作用是否大于收益？有没有更轻量的替代方案？

#### 维度 5：单人项目 ROI、运行成本与维护负担
- 评估 Track A 的真实 API 成本、多宿主 CLI 非交互自动化脆弱性（不同宿主输出格式变动快）、以及维护外部模型 Runner 的长期成本。给出可落地的最低维护形态（例如先支持统一 API Runner 还是优先支持某 1–2 个宿主 CLI？）。

#### 维度 6：排期收敛与严格先后顺序
- 针对单人维护现状，明确给出 **P0 / P1 / P2 的砍削与先后排序**（哪些先做、哪些等数据再定、哪些直接否决）。

### 4. 互补侧重视角建议（派单时可选附）

> 两位评审仍须覆盖全部 6 个维度，以下侧重点用于最大化双盲视角互补：
> - **派给 Codex 时建议侧重**：维度 2（逐行对照 `compiler.ts` / `delta-reminder.ts` / `verifier.ts` / `stats.ts` 核查指纹、预算、脱敏与只读契约风险）+ 维度 4（对照 `audit_events` 实查 5 项指标的可机判边界与 `PreToolUse`/`Stop` Hook 的工程副作用）+ 维度 1（Runner 隔离与可复现架构）。
> - **派给 GLM 时建议侧重**：维度 1 & 维度 3（评测方法学公平性、防 Benchmark Gaming、4 类幻觉/漂移探针信效度与补充高危场景）+ 维度 2（`compact` 模式对模型规则遵循度的真实权衡）+ 维度 5 & 维度 6（单人项目投入产出比、先测后治路线与严格砍削清单）。

### 5. 期望输出格式（中文，简洁犀利）

1. **总体架构判断（≤ 4 句话）**：对 Track A ~ D 给出整体可行性、最先落地的切入点与核心避坑提示。
2. **核心风险与设计缺陷清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(模块号或 file:line)` → `触发场景与后果` → `最小修改或砍削建议`。
3. **6 项关键裁决逐一拍板**：
   - Track A 最小可行 Runner 选型（直连 API 模拟器 vs 真实宿主 CLI 驱动 vs 混合）与最小样本规模怎么定才既可信又不烧钱？
   - Track B 四个子项（`prime --compact`、`verify` 摘要裁剪、`stats/doctor` Token 体检、Hook 增量复用）分别保留、修改还是砍掉？
   - Track C 4 类探针怎么防误判，还必须补哪 1–2 个高危漂移场景？
   - Track D 5 项服从度指标中，哪项最难自动机判、怎么定死判定口径？
   - `PreToolUse` / `Stop` / `PreCompact` Hook 是现在做、等基线数据后再做，还是部分永久否决？
   - 推荐的 P0 → P1 → P2 最小落地节奏是什么？
4. **明确建议纳入下一版的项**（≤ 4 项）与**明确建议砍掉/延后的项**（≤ 4 项）。

---

## 三、Codex 复核报告摘要归档（双盲 · 严格只读静态复核）

- **总体判定**：`REVISE BEFORE IMPLEMENTATION`。建议先修验证日志持久化与展示边界、再测真实收益、最后定向干预；永久否决 `resume` 持久化指纹缓存与提前铺开多宿主 Hook。
- **核心发现（带源码行号）**：
  - **B-01（自证偏置）**：严禁用 AC 结单/验证事件充当业务成功判据（Control 天然缺失事件）；必须由仓外独立验收器对各臂执行不可由被测 Agent 修改的断言。
  - **B-02（验证日志持久化安全缺口）**：`verifier.ts:597-602,789-797` 的 `buildOutputSnippet()` 直接截取原始输出进入 `VerificationEvidence` 与审计快照，且 `task-repo.ts` 密钥扫描未覆盖该片段；须先计算原始流哈希、再做安全投影/脱敏/控制字符清理与 UTF-8 字节限额，不可先截断再扫描。
  - **B-03（伪会话归因）**：`audit_events` 缺少宿主会话 ID、首次编辑与最终口头答复，`actorId` 默认 `cli:local` / `mcp:stdio-agent` 无法跨会话归因；须在独立 Runner 内按 `run_id`/轨迹关联，真实库只报事实计数。
  - **B-04（Runner 隔离）**：禁止复用个人宿主环境或外部记忆，每次运行须独立合成仓、状态目录、宿主配置与工具权限，手动运行并与默认 CI 分离。
  - **H-01 ~ H-10 / M-01**：指出 Control/Treatment 变量混杂、N=3 统计效力不足、`compact` 缺失指纹维度且删除 `trigger` 损伤语义、`verify` 普通输出不展示片段而 `--json` 倾倒全量、stats 二次开库会导致快照分裂、`resume` 去重会漏上下文、`--changed` 在编辑前为空、`passRatePct` 应称“验收事件通过率”、MCP 臂须保留同等权限 CLI 验证通道，以及 **M-01**：`mcp/server.ts:561-565` 同时返回 `staticPrefix`/`dynamicSuffix`/`fullText` 造成正文重复。
- **Codex 建议下一版纳入（4 项）**：(1) `VERIFY-SAFE-OUTPUT`（验证日志安全投影与失败精简展示）；(2) `EVAL-CONTRACT`（确定性基准 + 独立验收评分协议）；(3) `STATS-BUDGET`（同快照只读预算体检）；(4) `AGENT-BENCH-PILOT`（单宿主双臂手动试点）。

---

## 四、GLM 复核报告摘要归档（双盲 · 只读静态 + 隔离探针实测）

- **总体判定**：`REVISE BEFORE IMPLEMENTATION`。四个方向成立但优先级需重排、Track D 口径必须改写、永久否决 2 个子项。
- **核心发现（带源码行号与隔离实测）**：
  - **H-2 / B-0（最大漏项 · 隔离实测）**：`src/mcp/server.ts:562-566` 在 `changed: true` 时展开 `...result.compiled`，正文双份传输（`fullText` = `staticPrefix` + `dynamicSuffix`）；实测剔除后节省响应字节 **−41%（空 L1）~ −94%（饱和 L1 含冗余列表）**，零质量与红线风险，应升为 Track B 首位 P0。
  - **BL-1（自证偏置）**：同 Codex；额外指出须增设 **Treatment-0 臂**（`AGENTS.md` + 同模型 handoff + 同款 `TRUST_BOUNDARY_NOTICE`，无 AC 引擎），剥离纯 Prompt 效应与引擎效应。
  - **BL-2（永久否决 B-4）**：Claude Code 官方设计 `resume` 刷新上下文；`transcript_path` 不可信；写本地指纹撞 `ac prime` 零写入裁决。
  - **BL-3（Track D 口径错误）**：逐项核查 5 项指标中 4 项分母只在会话轨迹，`ac prime` 零审计，未调用 AC 的会话零痕迹（幸存者偏差）；须改为「L2 以会话轨迹为主、`audit_events` 为交叉校验；L3 仅报可算子集，其余 `not_collected`」。
  - **H-1（Track B-2 病灶在 CLI 层）**：`workflow-commands.ts:424-438` 失败时零诊断输出，`:420` `--json` 倾倒 ≤4MB×2 原始输出；应在 CLI 渲染层输出脱敏尾部偏置摘要并让 `--json` 原始输出改为 `--show-output` opt-in。
  - **H-3（`--compact` 收益上限实测与 4 大隐性成本）**：隔离实测当前空 L1 收益为 0、饱和 L1 上限仅 33%，且存在指纹静默吞投递、破坏 `11/11` 单哈希、命名与 `pruningNoticeStyle: "compact"` 冲突与穿透面广；应延后。
  - **H-4 / H-6 / M-1 / M-3**：探针 3 须断言 L2 未被 AC 自身裁剪；必补 **弱验收自改测试（M1）** 与 **多 worktree 并行误操作（M2）**；`claude-code.ts:126` 漏 `clear|fork` matcher（1 行补齐进 P0）；实测 `ac prime` 冷启动中位 **251ms**，PreCompact 永久否决、PreToolUse 等基线数据。

---

## 五、交叉裁决与立项结论（以 `DEC-07` 质量零退化为硬前提）

> **最高裁决红线（`DEC-07`）**：所有功能改进与 Token 优化均以工作质量不降反升为前提；任何可能削弱正确性、规则语义完整性、验收严格度、排错可读性或模型一次做对率的改动一票否决。

### 1. 双盲 100% 共识（直接采纳）
1. **将「MCP `carry_prime` 正文去重（B-0）」升为 Token 效率首位 P0**：剔除 `staticPrefix` / `dynamicSuffix` 重复正文（保留 `staticPrefixSha256`、`fullText` 等元数据），零质量退化、零红线冲突、实测减重 −41% 以上（变更前在 CHANGELOG / minor 版本标注协议瘦身）。
2. **修复 `ac verify` 证据安全投影 + CLI 失败摘要展示（合并 Codex B-02/H-05 与 GLM H-1）**：
   - 底层 `verifier.ts` 保留原始输出哈希，对落库 `outputSnippet` 先做安全投影/脱敏/控制字符清理再按 UTF-8 字节截断（修补验证输出密钥落库缺口）；
   - CLI `workflow-commands.ts` 失败时默认打印脱敏尾部偏置摘要（提升排错质量、减少盲目重跑），`--json` 默认剔除原始巨量 `stdout`/`stderr` 并提供 `--show-output` 显式开启。
3. **永久否决 Track B-4（`SessionStart(resume)` 指纹去重）与 `PreCompact` Hook**：严守无状态完整交付与 `ac prime` 零写入不变量；同时采纳 GLM M-1，将 `claude-code.ts:126` matcher 补全为 `"startup|resume|compact|clear|fork"`（修复 `/clear` 零注入缺口）。
4. **按 `DEC-07` 否决删减规则语义的 `prime --compact`，整体延后**：省略 `trigger`/`originWhy` 会损伤规则边界理解并引入双静态前缀哈希与指纹风险，且收益远低于 B-0；除非真实仓 L1 长期触顶且在对照基准中证明规则遵守率与 Pass@1 零退化，否则不立项。
5. **Track A / C 防自证偏置硬协议**：主结局只认仓外独立验收器对最终磁盘/Git 状态的确定性判定；增设 **Treatment-0** 剥离纯 Prompt 效应；必补 **弱验收自改测试** 与 **多 worktree 并行误操作** 两项探针；Token/缓存成本只认宿主或 API 真实 `usage`，禁用启发式估算对外宣称节省百分比。
6. **Track D 口径改写 + Hook 先测后治**：L2 以会话调用轨迹为主、`audit_events` 为交叉校验（输出 `pass/fail/unknown/not_applicable` + 观测覆盖率）；L3 真实仓仅报事实子集，其余 `not_collected`。本轮不上线 `PreToolUse` / `Stop` Hook，待 14 天 Dogfooding 与 L2 基线数据证实真实漏点后再按最小代价定向介入。

### 2. 分歧辨析与裁决（附 `origin_why`）

| 分歧项 | Codex 建议 | GLM 建议 | 最终裁决 | `origin_why` |
| :--- | :--- | :--- | :--- | :--- |
| 只读预算体检落点（Track B-3） | 放 `ac stats`（同只读快照复用纯 `compilePrimeContext`），`doctor` 暂不改通过条件防 `--strict` 误报 | 放 `ac doctor` `DOC-08`（单 scope），`stats` 不做多 scope 编译 | **采纳合并方案：`ac stats` 单 scope 同快照展示预算与裁剪状态；`--all-scopes` 显式标不适用；`doctor` 暂不加易误报阈值** | 既避免 `--all-scopes` N 次编译，又保单快照一致性，且不破坏既有仓 `ac doctor --strict` 门禁。 |
| Track A 首版 Runner 形态 | 先维护 1 条真实宿主驱动（先预检轨迹/用量能力），多宿主延后 | 零新依赖 Node `fetch` 直连 API 做四臂隔离主线 + 1 条 `claude -p` 真实宿主外部效度线 | **采纳 GLM 混合单线结构 + Codex 分阶段冒烟节奏（8 冒烟 → 探索 → 按需复核）** | 直连 API 能严格控制 Treatment-0 与隔离变量，单条真实宿主线补足真实 MCP/Hook 外部效度，维护成本可控。 |
| `verify` 输出修改层级 | 必须同步修 `verifier.ts` 落库片段脱敏与展示层 | 仅改 `workflow-commands.ts` 展示层，不动 `verifier.ts` | **采纳 Codex B-02 + GLM H-1 双层修复** | `verifier.ts` 原始 `outputSnippet` 落库存在未扫描密钥风险（同时是公开文档审查 B-01 根因），须与 CLI 展示精简一并根治。 |

### 3. 最终推荐立项顺序与验收标准（待用户授权开工）
1. **P0（质量与安全先闭环，零 Schema 迁移）**：
   - `VERIFY-SAFE-OUTPUT`：`verifier.ts` 持久化 `outputSnippet` 先安全投影/脱敏再按 UTF-8 字节截断 + `workflow-commands.ts` 失败尾部摘录与 `--json` `--show-output` opt-in；
   - `MCP-PRIME-DEDUP`：`carry_prime` 响应剔除冗余 `staticPrefix` / `dynamicSuffix`（保留 `staticPrefixSha256`、`fullText` 与裁剪元数据）；
   - `CLAUDE-HOOK-MATCHER`：`claude-code.ts` 补全 `clear|fork` matcher；
   - `STATS-BUDGET`：`ac stats` 单 scope 同只读快照复用纯 `compilePrimeContext` 输出预算与 `activeHandoffDropped` 诊断。
2. **P1（独立评测协议与最小 L2 Pilot）**：冻结 `evals/agent-bench/` 场景夹具、仓外独立验收器、四臂对照（含 Treatment-0）与 6 探针（含弱验收自改测试 + 多 worktree 并行），先跑 8 次工程冒烟再执行探索试点。
3. **P2（数据驱动，非必需不做）**：仅在 P1 与 14 天 Dogfooding 证实真实漏点且满足 `DEC-07` 质量零退化前提下，再评估定向回执提醒或 opt-in `Stop` Hook。
