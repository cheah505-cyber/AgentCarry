# 多视角独立只读审查任务卡：AgentCarry 全周期演进与历史审计（DeepSeek / GLM / OpenAI / Claude 四方归档与裁决）

> **使用说明**：请将本文件（`docs/reviews/2026-12-20-full-history-audit-review-card.md`）分别派发给 **DeepSeek（DS）**、**GLM** 与 **OpenAI** 执行**独立、严格只读**的多视角审查。各评审方完成后将原文原样归档（最终回收 4 份：DeepSeek / GLM / OpenAI / Claude，分别归档至第 2–5 节），并在第 6 节完成四方综合交叉讨论与最终裁决。
> **中立性声明**：本任务卡**不包含起草者的主观结论、倾向性判断或推荐方案**；所有事实基线均须由评审者对照仓库磁盘、Git 历史与只读命令自行核验。
> **措辞与安全纪律**：严禁包含本机用户名、绝对路径或凭据；评审期间**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push` / 全局安装或写入宿主配置；统一使用中性工程表述。

---

## 0. 审查范围与客观基线

- **仓库基线**：分支 `main`，`HEAD` = `5297029`（统计区间：`2026-12-08` `e44b734` → `2026-12-20` `5297029`，含根提交共 **102 commits**、**10 tags**：`v1.0.0` ~ `v1.4.1`）。
- **待审查对象**：
  1. AgentCarry 从立项（`2026-12-08`）至今（`2026-12-20`）的**全部开发流程、变更、优化、新增功能、简化/取消/降级/挂起决策**；
  2. 项目当前的**文档、状态库（AC SQLite）、Git 历史、源码实现、测试与发布版本**之间的一致性与合理性；
  3. 存在的**遗漏工作、潜在盲区、结构不合理之处、长期风险或技术债**。
- **核心核验入口（严格只读，按需查阅，勿盲信二手摘要）**：
  - 入口与治理文档：`AGENTS.md`、`PROJECT_SUMMARY.md`、`INDEX.md`、`TASKS.md`、`HANDOFF.md`、`SECURITY.md`、`package.json`
  - 专题与规划文档：`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md`
  - 立项与评审档案：`docs/sessions/2026-12-08-kickoff.md`（**勿加载 `*.transcript.jsonl`**）、`docs/project_proposal.md`、`docs/research_report.md`、`docs/reviews/*.md`（含 40+ 份历史评审/审计/签收卡）
  - 代码与测试目录：`src/`、`test/`（23 个 `*.test.ts` 文件）、`evals/`
  - 只读命令参考：`git log --oneline --decorate --reverse`、`git tag -l`、`git status -sb`、`ac --version`、`ac prime --changed`、`ac task list --all`、`ac handoff show`、`ac doctor --json`

---

## 一、给评审模型（DS / GLM / OpenAI）的独立只读审查指令

### 1. 角色与纪律
你是一名独立评审者，负责从**全周期项目复盘与工程审计**角度，审视 AgentCarry 从立项第一天至今的全部演进过程、现状与遗留问题。

- **严格只读**：禁止修改、创建、删除仓库内任何文件；禁止执行 `git commit` / `git push` 或修改宿主/全局环境。
- **证据优先**：每一条判断必须附带可核验的证据（`file:line`、commit hash、tag 或只读命令输出）；无法在本地直接验证的推断必须显式标注 `UNVERIFIED` 或 `ASSUMPTION`。
- **独立视角**：不要假设当前仓库中任何文档的结论或“已完成”表述自动正确；请自行交叉核对代码、Git 历史、文档与 `ac` 运行态输出。
- **禁止客套**：直接给出事实、问题、遗漏项、分歧点与建议，不写泛泛肯定。

### 2. 建议审查维度（覆盖但不限于以下 6 项）

1. **流程与决策链路合理性**
   - 从立项（`2026-12-08`）到当前（`2026-12-20`）的阶段划分、里程碑节奏、双盲审计机制（`PROC-01`）、Dogfooding 设计及规范演化（含 `DEC-01..07`、`NO-01..06`、`PROC-02`）是否连贯合理？
   - 中途**新增**、**取消**、**降级**或**挂起**的功能与决策，其触发依据和取舍是否站得住脚？是否存在遗漏的反向权衡或前后矛盾？

2. **事实源与状态一致性（文档 / SQLite / Git / 发布版本）**
   - 核对 `package.json` 版本、Git tags、已合入 `main` 的代码、`TASKS.md`、`HANDOFF.md`、`PROJECT_SUMMARY.md`、`INDEX.md`、`.agentcarry/PROJECT_INDEX.md` 与 `ac task list --all` / `ac handoff show` / `ac doctor --json` 之间是否存在漂移、矛盾或陈旧信息。
   - 核对专题文档（如 `docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/reviews/*.md`）与最新代码/决策之间是否存在口径冲突。

3. **功能完整度与遗漏工作排查**
   - 站在真实用户（新项目 / 大型老项目 / 多宿主切换 / 故障恢复 / 跨平台）视角，哪些承诺过或关键必需的能力尚未落地、只做了一半、或缺少端到端验证？
   - 哪些已有“规划/任务卡片/代码”之间脱节（例如部分实现已合入但任务未拆解或未验收）？

4. **架构复杂度与过度工程 / 简化评估**
   - 检查项目在 12 天高频迭代（102 commits）后，是否在源码规模、测试体量与维护成本、CLI 参数面、MCP/Hook 边界、文档数量或流程规则上出现过度设计、职责重叠或隐性负担？
   - 评估已做过的“简化/做减法”是否足够，或是否误砍了本该保留的能力。

5. **安全、可靠性与验证真实性**
   - 核验核心安全不变量与边界声明（`DEC-04`、`SECURITY.md`、本地 SQLite 并发与备份恢复、密钥扫描/脱敏、Hook/MCP 权限面、审批身份边界）是否存在盲区或夸大表述。
   - 检查验证与发布门禁（单测、evals、3-OS CI、真模型回归、Dogfooding、版本发布）是否存在未闭环环节。

6. **历史演进记录完整性**
   - 检查从立项至今的决策、变更、审计归档与取消/挂起原因是否可完整追溯；是否有重要过程仅停留在口头/临时会话/单一未跟踪文件中而缺少可靠记录。

### 3. 期望输出格式（中文，结构清晰、证据明确）

1. **总体评估（3–5 句话）**：基于实测事实概括项目当前健康度与最需要关注的核心风险。
2. **发现清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：
   - 每条包含：`ID`、`类别`、`位置/证据（file:line 或 commit/命令）`、`事实描述`、`影响`、`可选处理方向（如有多种权衡请并列说明）`。
3. **中途“加入 / 取消 / 降级 / 挂起”决策复评表**：

| 对象 | 实际动作 | 是否有充分证据支撑 | 你的独立评价（合理 / 有隐患 / 需补证） | 依据 |
| :--- | :--- | :--- | :--- | :--- |
| `<对象名>` | `<加入/取消/降级/挂起>` | `<是/否/部分>` | `<评价>` | `<file:line 或 commit>` |

4. **遗漏工作清单**：按紧迫度排序，明确区分“必须在下次发版前完成”“可在 Dogfooding 期间/后完成”“可长期挂起/不做”。
5. **需要三方综合讨论的分歧/开放问题（3–5 条）**：列出没有唯一标准答案、适合在后续多 Agent 交叉讨论中权衡的产品/架构/治理问题。

---

---

## 二、DeepSeek（DS）独立审查原文

# AgentCarry 全周期演进与历史审计报告（DeepSeek 独立只读审查）

- **审查日期**：2026-12-20
- **审查基线**：分支 `main`，`HEAD=5297029`（区间 `e44b734..5297029`，10 tags `v1.0.0`–`v1.4.1`）
- **审查方式**：严格只读核对仓库磁盘、Git 历史、`ac` 只读命令、`package.json`/文档/测试/源码；未加载 `docs/sessions/*.transcript.jsonl`；未修改、创建、删除仓库内文件，未执行提交、推送或宿主配置变更。
- **验证说明**：未运行会写入 `dist/` 的 `npm run build` / `npm test`；仓库内 `168/168 PASS` 等测试结论来自 `HANDOFF.md` 与既有审计卡，当前树上的测试复跑结果标为 `UNVERIFIED`。`ac doctor`、`ac task list --all`、`ac handoff show`、`ac task show`、`ac scope list`、`ac stats`、`ac events --jsonl`、`ac prime --changed --json` 均以只读方式实测。

## 1. 总体评估

AgentCarry 在 12 天内完成了从立项到 10 个 tag、102 次提交的高密度演进，核心治理机制（SQLite 单一事实源、版本绑定验收、双盲审计流程、路径作用域 L2、写前安全门禁）在代码层与审计档案中都有实质证据，工程基线整体扎实，跟踪文件中未发现本机绝对路径、用户名或凭据泄露，会话原始转写文件从未进入 Git 历史。
但当前最突出的风险不是单点代码缺陷，而是**治理与事实源已出现可见漂移**：2026-12-16 三方最终裁决明确将 `V16-M3/M4` 标记为“延期，等待真实使用证据”，四天后两项却已合入并标记 `done`，且缺少对应的双盲审计归档；同时 `package.json` 仍为 `1.4.1`，而 `main` 自 `v1.4.1` 以来已有 32 个提交、约 2.46 万行新增，本机 PATH 中的 `ac` 已直接指向含 v1.6 命令的仓库构建却仍报告 `1.4.1`。
状态一致性方面，`ac doctor --json` 当前明确报告 `DOC-05` 索引过期（`PROJECT_INDEX.md` 指向旧 handoff），`HANDOFF.md` 仍声称未 push、HEAD 为 `1539312` 且 doctor 为 `0/0/0`，与 Git 和 AC 运行态均不一致；`TASKS.md` 对 V16 任务未勾选、AC 已 `done`，而已实现并通过审计的 `ONBOARD-BROWNFIELD-01` / `ADOPTION-RISK-01` 部分仍停在 `ready`。
流程效率与质量投入都很高（42 份评审文档、多轮对抗审计、3-OS CI），但单文件规模与文档体量已明显上升（`src` 约 3.96 万行、`memory-repo.ts` 2,509 行、`docs/reviews` 约 748 KB），后续若继续按当前速度叠加新功能，维护与漂移成本会高于新增收益。

## 2. 发现清单

### Blocker

**B-01｜流程与决策链路｜已锁定的延期裁决被反向执行且无解禁与审计记录**
- **证据**：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md:976`（`V16-M3/M4` → `延期，等待真实使用证据`）、同文件 `:1136-1139`（Step 4 后置，C 发版后再 D）；提交 `35b283e`、`1539312`（2026-12-20）已落地并标记完成；`ac task list --all` 显示 V16-M3（rev=6）、V16-M4（rev=7）均为 `done`；`docs/reviews/` 下检索不到 V16 的代码审计卡；`TASKS.md:113-114` 仍为 `[ ]`。
- **事实描述**：2026-12-16 三方评审最终裁决明确要求 V16-M3/M4 延期等待真实使用证据；2026-12-20 两项在无新裁决记录、无 PROC-01 双盲审计归档的情况下直接实现并完成验收，累计约 4.7k 行代码/测试变更（`35b283e` +3,430 行、`1539312` +1,278 行）。
- **影响**：违反明确锁定的三方裁决与 `PROC-01` 阶段收尾审计纪律；未经独立审计的功能进入 `DOGFOOD-14D` 基线，后续数据无法区分“已审基线”与“未审特性”的影响；削弱“决策可追溯”的项目核心承诺。
- **可选处理方向**：
  1. 补记录用户授权的解禁裁决 + 立即安排 V16-M3/M4 独立双盲代码审计卡，并同步 `TASKS.md`/`HANDOFF.md`；或
  2. 将 V16 两份提交移出 `main`（独立分支/回退），恢复 2026-12-16 锁定状态，待真实使用数据满足条件后再按流程解挂。

**B-02｜版本与发布事实源｜未发布代码与 `1.4.1` 共用版本号，发布门禁未关闭**
- **证据**：`package.json` 版本为 `1.4.1`；`git tag` 共 10 个且止于 `v1.4.1`（`913a054`）；`git rev-list --count 913a054..HEAD` = 32；`git diff --stat 913a054..HEAD` = 81 files changed, +24,625 / −1,095；CLI `--help` 已暴露 v1.5/v1.5.1/v1.6 命令（`backup`、`memory lint/revise/confirm/retire`、`scope list`、`events`），但 `--version` 仍输出 `1.4.1`；本机 PATH 中的 `ac` 为指向仓库 `dist/cli/index.js` 的符号链接；`HANDOFF.md:6` 记 Runtime `ac` v1.4.1；`HANDOFF.md:30` 仍写 v1.5 真模型 `four-cell --strict` 门禁待安排；路线图 `:975` 明确 `v1.5` 真模型发布门禁“保留”；`README.md:333-337`、`docs/CAPABILITIES.md:1-11` 仍只描述 v1.4.1。
- **事实描述**：当前运行态二进制包含 v1.5、v1.5.1、v1.6 全部未发布功能，但版本号、tag、文档和 npm 发布基线仍是 `1.4.1`；明确保留的发布门禁尚未执行，后续版本已在其之上叠加。
- **影响**：版本绑定验证、问题回溯、回滚与用户支持无法区分“已发布 1.4.1”与“未发候选构建”；`DOGFOOD-14D` 样本的版本归属失真；发布门禁事实上被绕过；npm 用户与本地 symlink 行为不一致。
- **可选处理方向**：在继续 Dogfooding 或发布前确定版本策略（独立候选版本号/RC 通道 + 构建摘要），补跑并归档 `four-cell --strict` 结果（或由用户显式修改该门禁裁决），同步更新 README/CAPABILITIES/changelog；避免用指向工作树的符号链接充当“已安装版本”。

### High

**H-01｜状态一致性｜`ac doctor` 报告索引过期，`HANDOFF.md` 与 Git/AC 事实源多处矛盾**
- **证据**：只读 `ac doctor --json` 当前返回 `DOC-05`：`Stale PROJECT_INDEX.md export(s) detected (1/1)`，`warnCount=1`；`.agentcarry/PROJECT_INDEX.md:28` 记录的 handoff 为 `hoff_d22cc6e7-...`，而 `ac handoff show` 活动 handoff 为 `hoff_6690e197-...`；`HANDOFF.md:5` 写 HEAD 为 `1539312`“本地领先 origin/main，尚未 git push”，实际 `HEAD=5297029` 且 `git status -sb` 显示与 `origin/main` 同步；`HANDOFF.md:16,29` 仍写“未授权 git push”，而 AC 活动 handoff 已记录成功 push `7e358dd..5297029`；`HANDOFF.md:24-25` 声称 `ac doctor` 0/0/0 与 `ac export-index` 已同步。
- **事实描述**：`HANDOFF.md` 是上一次会话的旧快照，未反映后续 push、平台巡检、handoff 保存和索引变化；`PROJECT_INDEX.md` 也落后于当前活动 handoff。
- **影响**：下一次会话若按 `HANDOFF.md` 行动，会误判提交/推送状态与 doctor 状态，甚至重复申请已经完成的授权；`ac doctor` 自身告警与交接声明直接冲突。
- **可选处理方向**：重新执行 `ac export-index` 消除 DOC-05；用 `ac handoff show` 刷新 `HANDOFF.md`，或按 PROC-02 降级方向将其改为“只读指针 + 以 AC 为准”，不再承载易漂移的提交状态。

**H-02｜文档与决策一致性｜两份采用风险/剧本文档仍要求已否决的能力，与最终裁决冲突**
- **证据**：`docs/ac-onboarding-scenarios.md:54-62` 仍把 `ac onboard --dry-run`、新项目根级文档模板、`ac export-docs`、`ac doctor` 文档门禁列为“必须补齐”；`docs/ac-adoption-risk-register.md:95` 仍要求“每一项产品化能力都必须遵循 `PROC-02`：……文档门禁……”；与 `docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md:967-970`（否决默认七文档、`PROC-02` 降级为可选、否决 `ac onboard` / `ac export-docs`）、`PROJECT_SUMMARY.md:29`、`TASKS.md:115` 直接冲突。
- **事实描述**：两份文档写于裁决前后但未随裁决收窄，仍保留旧方案作为产品必备项。
- **影响**：后续 `DOC-ONBOARD-01` / `ONBOARD-BROWNFIELD-01` / `ADOPTION-RISK-01` 的执行者会收到两套矛盾要求，可能重新引入已明确砍掉的 7 文档流程税与命令面。
- **可选处理方向**：在两份文档顶部加裁决引用与状态标注，将 `ac onboard` / `ac export-docs` / 七文档模板 / doctor 文档门禁明确标为“已否决/历史建议”；风险登记项保留但归口到现有 P2 任务，不再以 PROC-02 作为统一强制前置。

**H-03｜任务账本完整性｜`TASKS.md`、AC SQLite、已合入代码三方状态脱节**
- **证据**：`TASKS.md:113-114` 的 V16-M3/M4 为 `[ ]`，但 `ac task list --all` 与 `HANDOFF.md:21-22` 均为 `done`；`TASKS.md:111-112` 的 V15-M1/M2 为 `[x]`，但 `ac task list --all` 中不存在（全部仅 8 个任务：2 done、1 in_progress、4 ready、1 suspended）；`ONBOARD-BROWNFIELD-01`（`TASKS.md:116`，AC `ready`）与 `ADOPTION-RISK-01` 的 B-min 备份部分（`TASKS.md:118`，AC `ready`）核心能力已由 `bce071d`、`baf3bc1`、`833c0e2`、`9ef4ad6`、`75f6cf2` 实现，且 `docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:136` 已记录 PASS；`TASKS.md:6` 规定的归档路径 `docs/archive/tasks-archive.md` 在磁盘上不存在。
- **事实描述**：项目同时维护 TASKS Markdown 账本与 AC SQLite 两个状态源，但两者已经出现勾选项相反、任务缺失、已实现任务未 claim/verify/done 的情况；自身防膨胀归档规则指向不存在的文件。
- **影响**：无法依靠任一账本准确判断真实完成度；已实现工作缺少 `ac verify` / `ac task done` 证据绑定；审计时会出现“代码已过审、任务仍 ready”的悬空状态。
- **可选处理方向**：明确单一权威账本（按仓库规范以 AC SQLite 为准，`TASKS.md` 降为静态快照/地图并同步现状）；对已实现范围拆分任务并补齐 claim/verify/done，剩余未实现项显式列出；创建归档文件或删除死规则。

**H-04｜验证与实验真实性｜`DOGFOOD-14D` 验收脚本在仓外且未绑定基线/尝试次数/版本分段**
- **证据**：`ac task show DOGFOOD-14D --json`：`acceptanceCommand` 为 `node ~/.agentcarry/d14.mjs`，`maxVerifyAttempts=null`，`baselineGitHeadSha=null`，`allowedProtectedPaths=[]`；仓库内无 `d14.mjs`；路线图 `:1132-1135` 要求升级前记录版本/commit、安装带标识的候选构建、封存 `1.4.1` 历史样本并开启固定候选构建观察环；当前 PATH `ac` 指向包含 v1.6 功能的仓库 `dist`，但版本仍报 `1.4.1`；`HANDOFF.md:14` 未记录版本分段样本。
- **事实描述**：P0 Dogfooding 任务的验收逻辑位于版本控制之外的用户主目录，且没有固定基线提交、无尝试次数上限、无候选构建标识；样本期从 2026-12-20 开始，但运行代码版本标识与候选期划分均未固化。
- **影响**：Dogfooding 证据不可复现、不可审计；若未来改动该外部脚本无需仓库记录；版本身份混淆会导致基线期数据归因错误；`maxVerifyAttempts=null` 也无法实现防重试洗绿。
- **可选处理方向**：将验收脚本纳入仓库受审路径并记录固定摘要；在任务策略中设置 `baselineGitHeadSha` 与合理的 `maxVerifyAttempts`；显式记录候选构建版本/commit/digest，并将 v1.4.1 历史样本与候选期样本分开统计。

**H-05｜审计闭环｜v1.5.1 审计 PASS 之后仍有多笔安全敏感代码提交未复审，v1.6 亦无审计卡**
- **证据**：`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:136` 于提交 `9fc129f`（2026-12-16）归档 Round-5 PASS；其后 `833c0e2`（host-native-mcp +144 / setup +44 / tests +199）、`baf3bc1`（host-native-mcp +173 / setup +54 / tests +307 等）、`9ef4ad6`（host-native-mcp 改写 239 行 / tests +283）继续修改全局宿主配置写入与探测逻辑（涉及额外宿主），`docs/reviews/` 无对应复审卡；`evals/agent-bench/self-test.mjs` 与 `evals/dogfood-self-test.mjs` 不在 `.github/workflows/ci.yml:25-28` 或 `package.json:64` 的 `evals` 脚本中，但多次被审计卡引用为 11/11、8/8 证据。
- **事实描述**：安全敏感的全局配置写入/卸载和原生 MCP 探测逻辑在最近一次双盲 PASS 之后又有约 1.3k 行新增/改动，未见新的独立复审记录；关键自测夹具未进入 CI 门禁。
- **影响**：最新状态的实际审计状态不明确；若后续回归或宿主探测边界退化，CI 不会报错，只能依赖人工记得运行自测，削弱 `DEC-07` 质量零退化前提与审计结论的时效性。
- **可选处理方向**：对 `9fc129f..HEAD` 之间的 setup/host-native-mcp 改动补一次定向只读复审；把确定性的 `agent-bench/self-test.mjs` 与 `dogfood-self-test.mjs` 纳入 CI 或 `npm run evals` 的离线门禁（真模型四格表仍可保持手动并归档结果）。

### Medium

**M-01｜安全与恢复｜P0 备份/恢复安全网只完成一半，`SECURITY.md` 未覆盖新增攻击面**
- **证据**：`docs/ac-adoption-risk-register.md:9,90` 将“威胁模型与不保证事项、状态备份/恢复/迁移与删除、人工审批身份”列为 P0；`SECURITY.md` 最后修改于 `5df0c2a`（v1.1.0，2026-12-09），当前内容未覆盖 `ac setup` 全局配置备份/合入/卸载、`ac backup`/恢复、MCP Standby、`memory revise/confirm/retire` 等新写入面；`ac --help` 无 `restore` 命令；路线图 `:1137` 把 `ac restore` 与 SECURITY 威胁模型放在后置 B2；`TASKS.md:118` / AC 任务 `ADOPTION-RISK-01` 仍为 `ready`。
- **事实描述**：备份能力已交付并通过审计，但恢复命令与恢复演练、威胁模型补全均未完成，属于已裁决延后项而非静默遗漏。
- **影响**：备份存在但缺少产品化恢复路径和故障演练；安全声明落后于实际新增的全局写入与状态变更能力，对外发布时容易形成过度承诺或安全说明缺口。
- **可选处理方向**：在下次公开发版前至少完成 `ac restore` 受控实现（按已锁定约束：活动连接自动恢复被否决）与 `SECURITY.md` 威胁模型/不保证事项更新，并记录一次恢复演练证据；若继续延后，应在 README/SECURITY 中显式标注当前恢复路径为手动流程。

**M-02｜架构复杂度与维护成本｜功能面与文件体量持续集中增长，文档与流程负担偏重**
- **证据**：12 天共 102 commits；`src` 合计 39,584 行，体量前列为 `src/core/db/memory-repo.ts` 2,509、`src/adapters/setup.ts` 2,045、`src/core/prime/compiler.ts` 1,694、`src/cli/commands/workflow-commands.ts` 1,581、`src/core/doctor/memory-coexistence.ts` 1,345、`src/adapters/host-native-mcp.ts` 1,331、`src/core/verify/verifier.ts` 1,321、`src/core/backup/backup.ts` 1,269；`test` 合计 21,383 行（23 个测试文件）；`docs/reviews` 42 份约 748 KB（单份 107 KB）；`TASKS.md` 约 29 KB，双语 README 合计约 58 KB。
- **事实描述**：项目在极短时间内叠加了 CLI、MCP、Hooks、UI、evals、setup 合入、备份、记忆生命周期、历史查询等多层能力，单模块体量与文档量已进入单人维护的高负担区；已经做过若干减法（砍 `ac onboard`、`ac export-docs`、第 8 工具、PROC-02 降级），但整体仍在净扩张。
- **影响**：评审、定位回归与文档同步成本上升（本轮已实际出现多份文档失同步）；新人/新会话理解成本高；未来每次变更诱发跨文档漂移的概率继续增加。
- **可选处理方向**：在 Dogfooding 期间冻结新功能面，只修缺陷与文档漂移；对超过千行的核心模块做边界拆分/提取纯函数；将 `docs/reviews` 做索引与摘要分层；把易漂移的根级快照改为生成物或指针。

**M-03｜真实用户能力缺口｜采用剧本中的多项关键能力仍停留在风险登记/P2 待办**
- **证据**：`docs/ac-onboarding-scenarios.md:68-100` 列出 13 项未覆盖采用风险；`docs/ac-adoption-risk-register.md:34-86` 指出缺少目录级/monorepo scope、10k+ 文件性能基准、规则源冲突检测、团队身份/共享、数据生命周期删除、首次使用指标等；`ac scope list` 显示当前 scope 仍以 clone/worktree/ref 为单位；`TASKS.md:115-118` 四个 P2 任务仍为 `ready`；`docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md` 仅覆盖单用户 Linux 跨项目交接。
- **事实描述**：对大型老项目、monorepo、多机器/团队与故障恢复等真实场景，产品承诺与已实测范围仍有明显距离；现有文档已诚实登记这些缺口，但尚无排期闭环。
- **影响**：对外若以“完整采用能力”宣传容易超出实测范围；大型项目接入时可能在路径规模、规则冲突与升级回归上暴雷。
- **可选处理方向**：按真实用户反馈对 P1/P2 风险排序；优先补大仓性能实测与升级回归脚本（`UPGRADE-REGRESSION-01`）；在 README/CAPABILITIES 中维护与审计一致的“已验证/有限支持/不支持”能力矩阵；团队协作与 Pro 云同步继续挂起。

**M-04｜文档/发布覆盖｜v1.5–v1.6 新功能缺少面向用户的文档与发布说明**
- **证据**：`README.md:333-337`、`docs/CAPABILITIES.md:1-11,116-118` 仍以 v1.4.1 为基线；新增命令 `ac backup`、`ac scope list`、`ac handoff list --all`、`ac task log`、`ac memory history`、`ac events`、`ac memory lint/revise/confirm/retire` 仅出现在 `HANDOFF.md`/`TASKS.md`/审计卡中；`README.md:345` 明确声明 v1.4.1 未包含后续特性。
- **事实描述**：未发布功能没有面向用户的说明、升级指南与已知限制更新；虽然与 `package.json` 仍为 1.4.1 的事实一致，但与“Stage v1.6 已完成”的项目内部状态不匹配。
- **影响**：一旦发版需临时补齐大量文档；当前仓库内外对“到底有哪些已交付能力”的认知不一致。
- **可选处理方向**：随 B-02 版本策略一并规划：确定 v1.5/v1.5.1/v1.6 的发布切分，统一更新 README/CAPABILITIES/变更日志；在发版前明确哪些能力进入公开矩阵、哪些仍标实验/未验证。

### Low

**L-01｜审查基线表述｜任务卡的提交计数与区间口径存在 off-by-one**
- **证据**：任务卡 §0 写“`2026-12-08 e44b734` → `2026-12-20 5297029`，共 102 commits”；实测 `git rev-list --count e44b734..5297029` = 101，`git rev-list --count HEAD` = 102（含根提交 `e44b734`）；其余基线（10 tags、23 个 `*.test.ts`、42 份 `docs/reviews` 文档对应“40+”）与磁盘一致。
- **影响**：无实际工程影响，但说明历史统计需要明确“含/不含起点提交”的口径。
- **可选处理方向**：在后续审查卡中注明区间计数口径，或统一用 `HEAD` 总数。

**L-02｜仓库卫生与流程细节｜根级快照与自动投影的一致性依赖人工维护**
- **证据**：`.agentcarry/PROJECT_INDEX.md` 是自动生成物，但 `HANDOFF.md` 与 `TASKS.md` 仍靠人工快照，当前已出现 H-01/H-03 的漂移；`docs/reviews/2026-12-16-oc-new-ac-onboarding-notes.md:11-12` 也明确记录“`ac doctor` 可报 DOC-05，但不检查根级文档内容/断链/状态语义”“任务 done 后根级快照残留旧语句”；`ac doctor` 当前只产出 1 条 DOC-05 而无法发现更严重的 `HANDOFF.md`/`TASKS.md` 语义失配。
- **影响**：即使修复本轮 DOC-05，仍会周期性复发；依赖人工记忆同步多份根级快照不可持续。
- **可选处理方向**：按已裁决方向将根级快照降为指针/自动生成，或将“根文档与 AC 一致性”作为可选重治理项目的自建检查项，而不是 AC 默认 doctor 规则。

## 3. 中途“加入 / 取消 / 降级 / 挂起”决策复评表

| 对象 | 实际动作 | 是否有充分证据支撑 | 你的独立评价 | 依据 |
| :--- | :--- | :--- | :--- | :--- |
| `SIM-DOGFOOD-14D` 纵向模拟压测 | 取消（3:0 选“不做”，不进 v1.5 关键路径） | 是 | 合理：模型评审证据充分，避免伪重复与额外实验复杂度；但取消后改为真人 14 天，排期风险与证据缺口应补管理 | `docs/reviews/2026-12-15-sim-dogfood-14d-feasibility-review-card.md:142-160` |
| `PROC-02` 默认重治理流程 / 7 文档模板 | 降级（PROC-02 可选）、取消默认文档税 | 部分 | 有隐患：核心文档已改，但 `docs/ac-onboarding-scenarios.md` 与 `docs/ac-adoption-risk-register.md` 仍要求旧方案，降级不彻底 | roadmap `:967-970`；`PROJECT_SUMMARY.md:29`；`docs/ac-onboarding-scenarios.md:58-62`；`docs/ac-adoption-risk-register.md:95` |
| `ac onboard` / `ac export-docs` / 默认 `ac doctor` 文档门禁 | 取消（明确否决，能力收敛到 `ac setup`） | 是（裁决）；实现侧未发现回归 | 合理：避免第二套项目管理系统；但需同步清理仍引用它们的文档与任务描述 | roadmap `:967-970`；`TASKS.md:115` |
| 第 8 个 MCP 工具 `carry_memory_search` | 取消（维持 7 工具上限） | 是 | 合理：实测 `src/mcp/server.ts:120-243` 仅登记 7 个工具，检索保留 CLI `ac memory search` | roadmap `:973`；`TASKS.md:114` |
| `ac backup` / `ac backup verify`（v1.5.1 B-min） | 加入并落地 | 是 | 合理且证据较充分：WAL 一致备份、manifest、多轮审计 PASS；但缺少恢复闭环 | `75f6cf2`；`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:136`；`TASKS.md:118` |
| `ac setup` 无损合入 + 原生宿主 CLI 全局 MCP | 加入并已实现 | 是（实现/审计），但台账未闭环 | 有隐患：功能与 v1.5.1 审计卡对应，但 `ONBOARD-BROWNFIELD-01` 仍 `ready`，且审计 PASS 后 `833c0e2`/`baf3bc1`/`9ef4ad6` 的后续修改无复审卡 | `bce071d`/`baf3bc1`；`TASKS.md:116`；`ac task list --all`；H-05 |
| `ac restore`（B2）与 `SECURITY.md` 威胁模型补全 | 挂起/延后至后续阶段 | 是 | 合理但需明确期限：P0 风险仍开放，备份无产品化恢复/演练，SECURITY 文档落后 | roadmap `:1137`；`docs/ac-adoption-risk-register.md:90`；`SECURITY.md`（最后更新 `5df0c2a`） |
| `V16-M3/M4`（记忆防腐烂、只读历史/多 Worktree） | 2026-12-16 挂起/延期 → 2026-12-20 落地并 `done`（未记录解挂） | 否/缺记录 | 需补证且有隐患：直接逆转锁定裁决，缺少新裁决与 PROC-01 审计卡，且 TASKS 仍 `[ ]` | roadmap `:976,1139`；`35b283e`、`1539312`；`ac task list --all`；`TASKS.md:113-114` |
| `DOGFOOD-14D` 个人 14 天基线 | 加入/重启（in_progress P0） | 部分 | 有隐患：验收脚本在仓外、无 baseline/attempts、未记录候选构建与版本分段，证据可复现性不足 | `ac task show DOGFOOD-14D --json`；roadmap `:1132-1135`；H-04 |
| `AC-014` AgentCarry Pro E2EE 云同步 + 订阅支付 | 挂起 | 是 | 合理：当前无用户规模/付费/跨机刚需证据，唤醒门槛清晰；继续观望 | `TASKS.md` AC-014；`ac task list --all`；`HANDOFF.md` 活动交接 |
| `HANDOFF.md` 每次交接强制双写 | 降级为阶段性快照/指针 | 部分 | 有隐患：已按方向降级，但当前 `HANDOFF.md` 仍承载过期提交/推送/doctor 状态，说明“半降级”比纯自动生成更易漂移 | 2026-12-16 评审 DeepSeek 原文（`HANDOFF.md 取消每次交接强制双写`）；H-01 |
| `PreToolUse 2C` / 宿主动态 Hooks | 挂起，等待实测数据 | 是 | 合理：符合无实证不扩 Hook 面、质量优先原则 | `TASKS.md:114`；`README.md:348` |
| `v1.5` 真模型 `four-cell --strict` 发布门禁 | 保留决定，但实际尚未执行（事实延后） | 否（未执行） | 有隐患/需补证：保留门禁未关闭，后续 v1.5.1/v1.6 已叠加其上，发布条件失效 | roadmap `:975`；`HANDOFF.md:30`；B-02 |

## 4. 遗漏工作清单

### 必须在下次发版前完成
1. **版本与发布身份收口**：确定 v1.5 / v1.5.1 / v1.6 的版本切分或候选标识，消除“二进制为 v1.6 但 `--version` 报 1.4.1”的状态；补跑并归档 v1.5 真模型 `four-cell --strict` 门禁结果（或取得用户显式裁决）；同步更新 README / CAPABILITIES / 变更说明（B-02、M-04）。
2. **V16-M3/M4 治理闭环**：补充用户授权解禁记录与 PROC-01 双盲审计卡，或将两份提交移出主线；对 v1.5.1 审计 PASS 后落地的 `833c0e2`、`baf3bc1`、`9ef4ad6` 补定向复审（B-01、H-05）。
3. **P0 状态安全网收尾**：实现受控 `ac restore`（遵守已否决“活动连接自动恢复”的边界）并完成一次恢复演练记录；补全 `SECURITY.md` 威胁模型/不保证事项，覆盖 setup 全局写入、backup/restore、MCP Standby 与 memory 生命周期新写入面（M-01）。
4. **事实源修复**：重新导出 `.agentcarry/PROJECT_INDEX.md` 消除 DOC-05；刷新或降级 `HANDOFF.md`；修正 `HANDOFF.md` 的 commit/push/doctor 状态；同步 `TASKS.md` 与 AC SQLite（V16 状态、已实现的 `ONBOARD-BROWNFIELD-01` / `ADOPTION-RISK-01` B-min 子项经 claim/verify/done 关闭或拆分剩余范围）（H-01、H-03）。
5. **文档裁决对齐**：修订 `docs/ac-onboarding-scenarios.md` 与 `docs/ac-adoption-risk-register.md`，移除/标注已否决的 `ac onboard`、`ac export-docs`、七文档模板与默认 doctor 文档门禁，统一到 2026-12-16 裁决（H-02）。
6. **CI 门禁补强**：把确定性的 `evals/agent-bench/self-test.mjs` 与 `evals/dogfood-self-test.mjs` 接入 CI 或 `npm run evals` 离线脚本，避免审计依赖的夹具静默回归（H-05）。

### 可在 Dogfooding 期间 / 后完成
1. **DOGFOOD-14D 证据规范化**：在基线窗口结束前将 `d14.mjs` 纳入版本控制（或记录固定摘要与版本），补充 `baselineGitHeadSha`、`maxVerifyAttempts` 策略与候选构建标识，明确 v1.4.1 历史样本与候选期分段（H-04）。
2. **P2 采用与升级任务**：推进 `DOC-ONBOARD-01`（残留收口）、`ONBOARD-BROWNFIELD-01`（剩余验收/边界）、`UPGRADE-REGRESSION-01`（brownfield/greenfield 升级双路径回归）、`ADOPTION-RISK-01`（P1/P2 风险按实测收敛）。
3. **真实场景缺口验证**：为 10k+ 文件仓库/多 worktree 补性能基准与超时降级；补充规则源冲突清单与优先级说明；补首次使用成功率/人工介入次数等可观测指标；扩展跨平台/宿主矩阵的诚实边界（M-03）。
4. **维护债清理**：实现或删除 `TASKS.md:6` 指向的归档规则；拆分超千行核心模块（`memory-repo.ts`、`setup.ts`、`compiler.ts` 等）；为 `docs/reviews` 增加摘要索引并归档过长历史讨论（M-02）。

### 可长期挂起 / 不做
1. `AC-014` AgentCarry Pro E2EE 云同步与订阅支付：保持 `suspended`，直到满足既定的 Stars/下载/真实用户询问/付费意愿门槛。
2. 团队协作/共享本地 SQLite/多人身份与权限：按风险登记 P2 明确不把本地 SQLite 伪装为团队审计，另行设计后再立项。
3. 已否决项：`ac onboard`、`ac export-docs`、默认 7 文档脚手架、默认 `ac doctor` 文档门禁、第 8 个 MCP 工具 `carry_memory_search`；不作为 backlog 保留。
4. 自动分支绑定、自动 Hook 隐式写配置、PreToolUse/Stop 扩展 Hook、备份加密/保留策略/自动调度：坚持当前边界，等待真实使用数据验证收益后再议。

## 5. 需要三方综合讨论的分歧/开放问题

1. **V16-M3/M4 与“等待真实使用证据”的裁决冲突如何收口**：是承认 2026-12-20 的实际落地并发起“用户授权解禁 + 补审”以保留在主线，还是回退到 2026-12-16 锁定基线，等 `DOGFOOD-14D` 或真实用户证据后再重新解挂？两种选择对当前正在采集的 Dogfooding 样本影响不同。
2. **版本与发布节奏如何设计**：当前 `1.4.1` 上堆叠 v1.5、v1.5.1、v1.6 三波未发布变更，且保留 `four-cell --strict` 发布门禁。应拆成多版本/RC 顺序发布、合并为一个 v1.6.0，还是先冻结 v1.6 只发 v1.5.x？候选构建在 Dogfooding 期间应如何标识，才能与已发布 npm 版本严格区分，同时不破坏 `DEC-06` 的静态前缀稳定约定？
3. **根级快照文档（`HANDOFF.md` / `TASKS.md`）的最终定位**：既然 2026-12-16 已把 `PROC-02` 降为可选并否决默认七文档，是否应彻底把根级 `HANDOFF.md`/`TASKS.md` 降为指针/生成物（仅保留 `.agentcarry/PROJECT_INDEX.md` 单向投影），还是保留人工快照并增加确定性一致性检查？如何避免当前这种“文档写着 0/0/0、实际 doctor 有告警”的漂移复发？
4. **P0 安全与恢复能力的发布门槛**：考虑 npm 升级可能触发不可逆 Schema 迁移，`ac restore`、恢复演练、`SECURITY.md` 威胁模型与数据删除/保留策略是否应作为下一次公开发布的 Blocker，而不是继续排在 `ADOPTION-RISK-01` 的后续阶段？单人本地场景下“威胁模型补全”的最小可接受范围是什么？
5. **Dogfooding 与评测证据的充分性标准**：单人 14 天、无对照组、且验收脚本在仓外的观察，能否作为 v1.5/v1.6 与后续 P2 能力的放行依据？是否需要把 `four-cell --strict`、仓内可复现脚本和真实用户采用数据组成组合门禁，并事先定义触发 AC-014 解挂或暂停功能扩张的量化阈值？

---

## 三、GLM 独立审查原文

# GLM 独立只读审查报告：AgentCarry 全周期演进与历史审计

> **评审方**：GLM（独立只读评审者）· **日期**：2026-12-21
> **任务卡**：`docs/reviews/2026-12-20-full-history-audit-review-card.md`
> **基线**：`main@5297029`（根提交 `e44b734`，共 102 提交 / 10 tags，与任务卡一致）
> **纪律声明**：全程只读——未执行 build（`npm test` 会先写 `dist/` 且本机 `ac` 软链至该文件），测试以 `node --test "test/**/*.test.ts"` 直接对与 HEAD 内容一致的 `dist` 运行；未 `git commit` / `git push` / 改宿主配置；未加载 `docs/sessions/*.transcript.jsonl`。审查结束后 `git status --porcelain` 仍仅有预期的 2 条本地改动，仓库零新增/修改文件，HEAD 不变。全文不含本机用户名、绝对路径或凭据（home 目录以 `~/` 表示）。

---

## 0. 独立复核事实（供后文引用）

| 核验项 | 实测结果 |
| :--- | :--- |
| 单测 | `node --test` → **168 tests / 20 suites / 168 pass / 0 fail**（≈10 s），与 `HANDOFF.md:20` 声明一致；静态计数 `test()`=168、`describe()`=20、文件 23 |
| 版本链 | `package.json`=1.4.1 = `ac --version` = npm `latest`（已发布 1.0.0–1.4.1，另有 `0.0.0-stage`）；10 个 tag 与 tag 处 `package.json` 版本 10/10 一致；全部为 annotated tag；0 merge commit |
| 未发版增量 | `v1.4.1..HEAD` **32 提交**（12-15 15:12 → 12-20 09:14），含 backup / setup 全局写 / V15-M1,M2 / V16-M3,M4 |
| `ac` 运行态 | `ac task list --all` → **No tasks**；`ac handoff show` → **无活跃交接**；`ac stats --json` → `l1ActiveSlots: 0`、tasks.total 0；`ac events --jsonl --all-scopes` → **仅 2 条**（project/scope.registered）；`ac doctor --json` → **DOC-05 warn CONTENT_DRIFT** |
| `ac prime --changed` | 动态区仅剩 scope/ref/worktree 三行：**0 条 L1、0 任务、0 交接** |
| Provenance | `ac provenance log` 全部 `[no_trailer]`；全史 **0/102** 提交带 `AgentCarry-Task`/`AgentCarry-Verify`（`src/core/provenance/provenance.ts:38-39`） |
| 构建产物 | `dist/` 含 V16-M3/M4、backup 符号，67 个 `.js` 对应 67 个 `.ts`，与 HEAD 一致 |
| 远端 CI | 本机无 `gh`，HEAD 的 3-OS CI 结论 **UNVERIFIED** |
| 仓外报告 | 本机 `~/Documents` 有 3 个 agent 相关文件（仅计数），是否为历史审计原文 **UNVERIFIED** |

---

## 一、总体评估

工程底座本身是健康的：102 提交、零 merge、tag/版本/npm 三方一致、168/168 单测在新设备上一次复现，MCP 工具数与 Schema 版本等红线声明与代码一致。但**项目核心命题"SQLite 是唯一动态事实源、Markdown 只是只读投影"在真实灾备场景下已经被证伪**：换机后 AC 自身仓库的任务、交接、3 条人工晋升 L1、全部 `ac verify` 证据与 DOGFOOD-14D 样本归零，`ac prime` 对本仓输出为空，而 `ac restore` 不存在、备份默认落在同机 `~/.agentcarry/backups/`。更关键的是，这不是未预见的风险——`docs/ac-adoption-risk-register.md:26-27` 已于 12-16 将"状态不随 Git 迁移、恢复必须演练"列为 P0，5 天后仍然发生。第二大风险是**决策纪律与记录完整性的双重弱化**：12-16 三方裁决锁定的"V16-M3/M4 延期、B2→C→D 顺序"在 4 天后被无记录反转；独立审计"原文"按惯例存仓外，仓内仅剩作者摘要；验证证据从未投影到 Git（0 条 trailer）。第三是**发布门禁长期悬空**：32 个含安全相关能力的提交积压 5 天，真模型门禁依赖外部预算，`SECURITY.md` 自 12-09 起未更新。

---

## 二、发现清单（按级别）

### Blocker

**B-01 · 事实源与灾备 · SQLite 唯一事实源全量丢失且无恢复路径；当前唯一幸存投影面临被覆盖风险**

- **证据**：`ac task list --all` / `ac handoff show` / `ac stats --json` / `ac events --jsonl` 输出见 §0；`.agentcarry/PROJECT_INDEX.md:1`（`source_rev=1:1`）仍记录 `DOGFOOD-14D in_progress`、4 个 ready 任务、`AC-014`、`hoff_d22cc6e7…` 与 3 条 L1；`grep -r restore src/` → 0 命中；备份默认目录 `<acHome>/backups/setup/<runId>`（`src/adapters/setup-merge.ts:1023-1032`）与 `ac backup` 同在 `~/.agentcarry/`；`PROJECT_SUMMARY.md:16`（DEC-02）、`:20`（DEC-06）；`docs/ac-adoption-risk-register.md:26-27`（P0）。
- **事实**：HANDOFF 声称的"8 个任务已迁入、3 条 L1 人工 promote、`ac verify` PASSED Attempts 1（V16-M3/M4）"（`HANDOFF.md:12-15`）在新库中均不存在且不可复核。`doctor` 的修复建议是重跑 `ac export-index`，但新库为空——**执行即以空状态覆盖唯一幸存的 L1/交接/任务投影**。
- **影响**：AC 对自身仓库的治理运行态为空；DEC-02 的"Markdown 不授信"在灾后事实上倒置为"Markdown 是唯一恢复源"；所有历史"已验证"表述降级为 UNVERIFIED。
- **处理方向（并列）**：(a) 最小：先把 `.agentcarry/PROJECT_INDEX.md`、`TASKS.md`、`HANDOFF.md` 复制到仓外作为恢复源 → 人工重建任务/交接 → 3 条 L1 以 `propose` 重提并 TTY promote → 再 `ac export-index`；(b) 结构：交付 B2 `ac restore`（dry-run + 跨进程锁 + TTY 确认）并在 `ac doctor` 增加"备份新鲜度/目录权限"检查；(c) 制度：把必须幸存的证据（verify 结果摘要、L1 文本）做 Git 持久投影（见 H-06）。

### High

**H-01 · Dogfooding · DOGFOOD-14D 已失效，且设计本身不可灾备**

- **证据**：`HANDOFF.md:14`（journal `~/.agentcarry/dogfood-14d.jsonl`、验收脚本 `~/.agentcarry/d14.mjs`、rev=3）；本机 `ls ~/.agentcarry/dogfood* d14.mjs` → 不存在；`d14.mjs` 全仓仅 `HANDOFF.md:14` 引用，未入仓；`evals/dogfood.mjs:13` journal 固定在 AC home；`evals/dogfood.mjs:29-34` entry 字段为 `{at,host,unit,session,directory,action,result}`，**无 ac 版本/构建摘要**；`TASKS.md:108` DoD 要求"按仓外本地样本表记录"。
- **事实**：样本、验收脚本、任务记录三者皆失；基线期 12-20 样本已不可补；裁决要求的"按 v1.4.1 基线 vs v1.5+ 候选分段、不混算"（`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §六.1.4）在 journal 结构上无法满足；且本次 dogfood 实际运行的是 HEAD 构建（含 V16），却被标注为 `ac v1.4.1`（`HANDOFF.md:6`）。
- **影响**：V16-M3/M4"以实测数据为立项前提"的依据不存在；若 12-24 前不重启，14D 设计整体作废。
- **处理方向**：(a) 立即在仓内新增脱敏 journal 导出命令并每日提交/同步到仓外，验收脚本入仓 `evals/`，journal 增加 `acVersion`/`buildDigest` 字段后在 12-24 前重启；(b) 放弃 14 天人工观察，改为仓内确定性回归集 + 轻量本地统计。两者需明确裁决其一。

**H-02 · 决策链路 · 三方裁决锁定顺序被无记录反转**

- **证据**：裁决表 `v1.6 M3/M4` → **延期，等待真实使用证据**（roadmap card `:976`）；执行顺序 Step 4 "B2 → C → D"（`:1065`、`:1113`）；实际：`9262446`（12-20 08:29 启动 DOGFOOD-14D）→ `35b283e`（08:54，V16-M3，15 文件 +3430/-14）→ `1539312`（09:11，V16-M4，14 文件 +1278/-11）；B2 `ac restore` 不存在；C 未发版（`package.json` 1.4.1，npm latest 1.4.1）；全仓 grep 无任何"延期→提前"的改判记录。
- **事实**：~4,700 行在 42 分钟内"落地"，代码必然在裁决要求延期的 12-16→12-20 期间已在工作树编写；dogfood 启动 25 分钟后即合入其本应"提供立项证据"的功能。
- **影响**：PROC-01/DEC-06 要求的 `origin_why` 纪律被绕过；未发版增量从 V15 扩大到 V16；dogfood 基线语义被污染。
- **处理方向**：(a) 补记一条裁决变更（为何提前、放弃等待何种证据）；(b) 设定"未发版提交 > N 时冻结新引擎工作"的发布列车规则。

**H-03 · 任务闭环 · 4 个"ready"P2 任务的代码已合入 main，但无 claim/verify/done 记录且 TASKS.md 未更新**

- **证据**：`TASKS.md:115-118` 四项均 `[ ]`；`HANDOFF.md:31`"4 个 P2 ready 任务待开工"；但 `75f6cf2`（ac backup + verify = `ADOPTION-RISK-01` P0 首期）、`bce071d`/`833c0e2`/`baf3bc1`/`9ef4ad6`（setup 无损合入/`--uninstall`/原生 MCP CLI = `ONBOARD-BROWNFIELD-01` ①②③）、`afbaaa0`/`5d4dae4`（PROC-02 降级、红线精简 = `DOC-ONBOARD-01` 主体）均已合入；`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md` §0 明确该阶段范围即此。
- **事实**：安全写入类功能（全局宿主配置写入、备份）绕过了 `TASKS.md:6`"验收铁律"要求的 AC 任务闭环；`DOC-ONBOARD-01` 中"砍掉 `ac export-docs`"属幻影项（`grep export-docs src/` → 0，从未存在）；`UPGRADE-REGRESSION-01` 的双路径回归无任何记录。
- **影响**："以 `ac task list` 为准"的任务账本与代码脱节；用户已具备的能力在账本上显示为未开工。
- **处理方向**：按实际交付拆分——已交付部分对 HEAD 做追溯性 `ac verify`/`done`；保留 B2、brownfield/greenfield 回归为独立开放任务；删除幻影项。

**H-04 · 文档一致性 · TASKS.md / HANDOFF.md 与 Git 事实多处矛盾**

- **证据**：`TASKS.md:113-114` V16-M3/M4 为 `[ ]`，`HANDOFF.md:12-13` 却称 `ac task done`（rev=6/7），提交 `35b283e`/`1539312` 已合入；`TASKS.md` 最后修改于 `9ef4ad6`（12-18），V16 两提交未触碰；`HANDOFF.md:5`"本地领先 origin/main，尚未 push；工作树干净" vs `git status -sb` 显示与 `origin/main` 同步且存在 2 处本地改动；`HANDOFF.md:6`"Node v26.13.1" vs `PROJECT_SUMMARY.md:19`（DEC-05 Node 24 LTS）/ `ci.yml` node 24 / 本机 v24.22.3；`HANDOFF.md:6`"ac v1.4.1"实为 HEAD 构建；`README.md:220` Gemini CLI "Unverified" vs `baf3bc1`"verify Gemini CLI"。
- **影响**：SQLite 丢失后，这两份"降级读取"文档是唯一账本，却与 Git 不一致。
- **处理方向**：一次对账提交；长期让 `ac task done` 产出脱敏快照片段供粘贴，或把 TASKS.md 状态列改为"见 Git/docs"。

**H-05 · 历史记录 · 独立审计原文空心化，完整报告按惯例存仓外**

- **证据**：`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:79,85` 两节"独立审计报告原文"均为"待补录"，仅存作者书写的 5 轮裁决；`9fc129f` 在 AGENTS.md 加入"完整报告统一存至 `~/Documents/…`，仅将脱敏精简裁决同步至 `docs/reviews/`"，`5d4dae4` 又删除该行（无替代规则）；早期卡片即以 `~/Documents/…` 为原文来源（`2026-12-08-v01b-audit.md:89,128-129`、`2026-12-08-phase0-audit.md:80,97,133,139`）。
- **影响**：PROC-01 的证据基础（独立报告）不在 Git；备份/全局写入这类安全关键能力的 5 轮审计只剩单方摘要；原文若未随设备迁移则已丢失（**ASSUMPTION**）。
- **处理方向**：(a) 脱敏原文入 `docs/reviews/`；(b) 至少在卡片记录每份原文的 SHA-256 与生成时间，以证明归档完整性。

**H-06 · 验证真实性 · 验证证据从未投影到 Git**

- **证据**：`ac provenance log` 全部 `[no_trailer]`；`git log --format='%(trailers:key=AgentCarry-Task)'` 非空计数 0；trailer 功能自 `5df0c2a`（v1.1.0，ECO-01）存在。
- **影响**：DB 丢失后，任何提交"曾经 `ac verify` 通过"的陈述都无法在仓内复核；自称"可用 `ac verify` 证据绑定提交"的能力未被项目自身使用。
- **处理方向**：`ac task done` 直接输出待粘贴 trailer；对已合入的 V16 提交以 `AgentCarry-Verify: <digest>` 补标（注明追溯）。

**H-07 · 发布门禁 · 未闭环环节累积**

- **证据**：32 提交/5 天未发版；真模型 `four-cell --strict` 依赖外部预算与授权（`HANDOFF.md:30,37`）；`SECURITY.md` 最后修改 `5df0c2a`（12-09），未覆盖 v1.5.1 新攻击面——`spawnSync` 执行 PATH 上的宿主二进制（`src/adapters/host-native-mcp.ts:905,1102,1311`）、全局宿主配置写入、备份文件；`ci.yml` 不运行 `evals/agent-bench/self-test.mjs` 与 `demo`，`prepublishOnly` 同样不含；CI 仅在 push 后触发，而 12-15→12-20 期间 HANDOFF 反复声明"尚未 push"，该窗口内提交未经 3-OS CI（现在状态 UNVERIFIED）；`SECURITY.md:8`"zero outbound network calls"未讨论被拉起的宿主 CLI 自身的联网行为（**ASSUMPTION**：部分宿主 CLI 可能有更新检查）。
- **影响**：npm 用户拿不到 backup 安全网；dev/dogfood 运行的是版本号失真的构建；安全文档滞后 32 提交。
- **处理方向**：(a) 以现有确定性门禁（typecheck/test/evals/self-test + 推送后 3-OS CI）切出 v1.5.0，把真模型门禁降为"质量信号"并文档化；(b) 或立即安排预算执行真模型门禁再发版。两者都需同步更新 SECURITY.md 威胁模型与 README/CAPABILITIES。

### Medium

**M-01 · 备份安全网 · "同机同盘"假设与本机权限观察**

- **证据**：默认备份目录在 AC home（`setup-merge.ts:1023`；`backup.ts` 仅保证新建目录 0700/文件 0600）；裁决明确否决"备份加密、保留策略、自动调度"（roadmap card `:1065`）；本机观察：`~/.agentcarry` 与 `backups/` 为 0755，内含一个 0644 的 `opencode.json.<hex>.bak`（无 `<runId>` 子目录与 manifest，命名与 `setup-merge.ts:1048` 的 `NN-<base>.bak` 不符 → 非 HEAD 代码产物，来源 **UNVERIFIED**，疑为手工）。
- **影响**：换机即失效；若宿主配置含第三方密钥，手工残留备份存在暴露面。
- **处理方向**：文档化 `ac backup --out <仓外/可移动/加密位置>`；`ac doctor` 检查备份目录权限与新鲜度；明确"不做自动调度"的手动替代。

**M-02 · 节奏与计划脱节**

- **证据**：`TASKS.md` Phase 0/1/v0.1a/v0.1b 标注"第 1 周 / 第 2–4 周"，实际 Phase 0→v1.0.0 全部在根提交后 ~8.3 h 内完成（npm 1.0.0 发布 `2026-12-08T18:28Z`）；`docs/project_proposal.md:289`"第 2 周起强制 Dogfooding" vs 结构化 `DOGFOOD-14D` 于第 13 天启动（`9262446`）；10 个公开版本均先于结构化 dogfood（期间有 AC-008 实机签收与 12-16 oc-new 单次验证，但不构成依从度数据）。
- **处理方向**：TASKS.md 阶段标题改为实际日期/版本；明确"非正式自用（ac task/verify 自管）"与"结构化 DOGFOOD-14D"的区别，不再用周次表述。

**M-03 · 能力声明陈旧**

- **证据**：`README.md:212-217` 宿主"Verified (2026-12-09)"基于 v1.0.x–v1.2.x 二进制，此后 MCP prime 重排（V15-M2）、MCP Standby（V16-M4）、setup 改写均无复验记录；`README.md:77`"120 tests"对应 v1.4.1（main 为 168）；`docs/CAPABILITIES.md` 最后修改 12-15。
- **处理方向**：把宿主矩阵复验纳入 v1.5 发版确定性门禁，或标注"验证于 vX"。

**M-04 · 静态前缀取证缺口**

- **证据**：v1.5.1 审计卡引用 `staticPrefixSha256=37f672f9…`；`afbaaa0`/`5d4dae4` 重写 AGENTS.md（静态路由含 `AGENTS.md`，`src/core/prime/compiler.ts:65-72`）后现为 `30eeeb05…`（`ac stats --json`）；V16 两提交与 HANDOFF"最近验证"均未重新取证前缀稳定。
- **处理方向**：下次发版前对 HEAD 重跑前缀稳定性断言并记录哈希。

**M-05 · 复杂度集中**

- **证据**：`memory-repo.ts` 94 KB、`task-repo.ts` 66 KB、`setup.ts` 65 KB、`workflow-commands.ts` 64 KB、`compiler.ts` 60 KB（`git ls-tree -l`）；23 个顶层 CLI 命令；backup+setup 需 5 轮双盲才放行（v151 卡 §四）。
- **影响**：单人项目的审计成本随文件体量非线性上升。
- **处理方向**：不在发版前动；发版后按聚合边界拆分 repo 层，用 `ac stats`/dogfood 数据评估 `distill/coldread/ui/adapter` 等低频面是否保留。

**M-06 · TASKS.md 规则失效**

- **证据**：`TASKS.md:6`"已完成超过 14 天…归档至 `docs/archive/tasks-archive.md`"，`git ls-tree HEAD docs/` 无 `archive/`；`TASKS.md:58`"Phase 2 & Phase 3 里程碑锚点（细化拆解待 Phase 1 结案后展开）"下已挂 5 个 done 任务；Suspended 节重复 `AC-014`（`TASKS.md:75,94`）；V15/V16 路线图项置于"Backlog / Tangents"。
- **处理方向**：删除或落地归档规则（`ac export-docs` 已被否决，故只剩脚本或删除两个选项）。

### Low

- **L-01 · Node 口径**：DEC-05"Node 24 LTS"，开发机 Node 26（`HANDOFF.md:6`；roadmap card GLM 报告"实测运行时 Node v26"），CI/用户 Node 24；本机 v24.22.3 全绿，无功能风险，仅文档口径。
- **L-02 · Tag 落点**：`v1.4.0` 打在 bump 之后的 Windows 修复提交 `2e7eb9c` 而非 `9543ab5`，合理但发布说明应引用。
- **L-03 · 本机环境**：`~/.agentcarry` 为 0755（代码创建的 `projects/` 为 0700，`node-sqlite-adapter.ts:64`），非代码缺陷，但与旧机"0700"描述不同。

---

## 三、中途"加入 / 取消 / 降级 / 挂起"决策复评表

| 对象 | 实际动作 | 是否有充分证据支撑 | 独立评价 | 依据 |
| :--- | :--- | :--- | :--- | :--- |
| 固定每 6 轮上下文注入 | 取消 → `ac hook delta` 按需增量 | 是（DEC-01/06 缓存稳定） | 合理 | `TASKS.md:44`（AC-008） |
| 通用 Shell 拦截器 | 取消（MVP Phase 1） | 是（与宿主重复、治理≠沙箱） | 合理，SECURITY.md 诚实声明 | `docs/project_proposal.md:236`；`SECURITY.md:5-7` |
| `PROC-02` 重文档规范 | 降级为可选参考 | 是（3:0 共识，与 NO-06 同向） | 合理；但 `DOC-ONBOARD-01` 残留幻影项 | `PROJECT_SUMMARY.md:29`；`afbaaa0` |
| `ac onboard` / `ac export-docs` / 7 文档脚手架 / 第 8 个 MCP 工具 `carry_memory_search` | 取消 | 部分（无使用数据，dogfood 已失） | 合理但需补证：MCP-only 宿主失去检索面 | roadmap card §七、§八；`src/mcp/server.ts:122-243`（恰 7 工具） |
| `ac restore` | 降级：B-min 只做 backup，restore 后置 B2 | 部分（2:1 共识，以"升级前最刚需是快照"为由） | **有隐患**：风险登记 P0"恢复必须演练"未满足，风险已兑现 | roadmap card `:1113`；`docs/ac-adoption-risk-register.md:27` |
| 备份加密 / 保留策略 / 自动调度 / 异地 | 不做 | 否（单人克制） | **有隐患**：同机备份在换机场景等价于无备份 | roadmap card `:1065` |
| V16-M3 / V16-M4 | 延期"等待真实使用证据" → 4 天后落地 | 否（无改判记录） | **有隐患**：顺序 B2→C→D 被反转，dogfood 基线被污染 | roadmap card `:976`；`35b283e`、`1539312` |
| `v1.5` 真模型发布门禁 | 保留为硬门禁 | 部分（DEC-07 合理） | **有隐患**：造成 32 提交/5 天积压，安全能力无法到达用户 | roadmap card §八；`HANDOFF.md:30` |
| 裸 `ac setup` TTY 一步 `[y/N]` + `--apply --global` | 加入（折中 2:1） | 是（5 轮审计，19 项单测） | 合理，但显著扩大写入面，SECURITY.md 未同步 | roadmap card §六.2 分歧 3；`test/v151-setup-auto-native.test.ts` |
| `node:sqlite backup()` 取代 `VACUUM INTO` | 加入 | 是（本机 Node 24.22.3 下 `v151-backup.test.ts` 5/5 通过） | 合理 | roadmap card §六.2 分歧 1 |
| `CANDIDATE_STATIC_ROUTES` 不改 | 维持 | 是（DEC-06、L1 `mem_dec_manifest_prefix`） | 合理；但 AGENTS.md 两次重写已改前缀哈希而未重新取证 | `src/core/prime/compiler.ts:65-72`；`afbaaa0`、`5d4dae4` |
| "完整报告归档到 `~/Documents`"规则 | 加入（`9fc129f`）→ 删除（`5d4dae4`） | 否 | **有隐患**：空心化审计档案且原文易失 | `git show 9fc129f -- AGENTS.md` |
| `AC-014` Pro 云同步/订阅 | 挂起 | 是（唤醒条件可量化） | 合理 | `TASKS.md:75,94` |
| NO-05 不做自动遗忘/demote vs V16-M3 anti-rot | 加入人工驱动 revise/confirm/retire | 是（单测证实提案制、人工批准、封堵复活旁路） | 合理，与 NO-05 一致 | `HANDOFF.md:12`；`node --test` v1.6 M3 7/7 |
| MCP `carry_memory_search` 之外的 `PreToolUse` Hook 2C、外部记忆导入 Part C | 挂起（以实测数据为前提） | 是 | 合理，但前提数据已丢失，需重估 | `TASKS.md:114`；roadmap card §六.1.2 |

---

## 四、遗漏工作清单（按紧迫度）

### A. 必须在下次发版前完成

1. **状态重建（顺序不可颠倒）**：仓外复制 `.agentcarry/PROJECT_INDEX.md` / `TASKS.md` / `HANDOFF.md` → 重建任务与交接 → 3 条 L1 重提并 TTY promote → `ac backup --out <仓外>` → 最后才 `ac export-index`（否则覆盖唯一幸存投影）。
2. **TASKS.md / HANDOFF.md 对账提交**：勾选 V16-M3/M4；4 个 P2 任务按实际交付拆分收口；删除 `ac export-docs` 幻影项与不存在的归档规则；修正"未 push / 工作树干净 / Node 26"陈述。
3. **SECURITY.md 威胁模型更新**：宿主 CLI 执行、全局宿主配置写入、备份文件与 AC home 权限、`ac ui` 之外的新入口（裁决 B2 项）。
4. **发版决策与文档**：v1.5.0 切分（含 backup/setup），更新 README/CAPABILITIES（backup、Gemini CLI 状态、测试数、`scope list` / `events --jsonl` 等）；`agent-bench self-test` 与 `demo` 纳入 CI；推送后确认 3-OS CI 结果并记录；对 HEAD 重取 `staticPrefixSha256`。
5. **DOGFOOD-14D 重定义**：12-24 前决定是否重启；验收脚本入仓；journal 增加 `acVersion` / `buildDigest`；明确与 v1.4.1 历史样本的分段方式（或宣告历史样本作废）。
6. **补记 V16 提前落地的裁决变更**（H-02），并对 `35b283e` / `1539312` 补 `AgentCarry-Task` / `AgentCarry-Verify` trailer（标注追溯）。

### B. 可在 Dogfooding 期间 / 后完成

7. B2：`ac restore`（dry-run、跨进程锁、TTY 确认）+ 一次真实恢复演练（风险登记 P0）。
8. `UPGRADE-REGRESSION-01`：brownfield / greenfield 双路径回归；本机已无 Schema v7 库样本，v7→v8 迁移演练需合成夹具。
9. 宿主"Verified"矩阵在 v1.5 构建上复验；评估 MCP-only（无 shell）宿主无法 verify / search 的可接受性。
10. 审计原文归档策略落地（入仓脱敏或记录 SHA-256）。
11. `ac task done` 输出可粘贴的 TASKS / HANDOFF 快照片段，消除双写漂移。

### C. 可长期挂起 / 明确不做

12. `AC-014` Pro 云同步（唤醒条件不变）。
13. `PreToolUse` Hook 2C、外部记忆导入 Part C（待数据）。
14. 代码拆分（五个 60–94 KB 文件）与低频命令面（`distill` / `coldread` / `ui` / `adapter`）取舍——无使用数据前不动。
15. 备份加密 / 保留策略 / 自动调度——维持"不做"，但必须以文档化的手动异地备份替代。

---

## 五、需要三方综合讨论的分歧 / 开放问题

1. **"SQLite 唯一事实源"与"证据必须幸存"如何共存？** 验证结果、L1 文本是否应有 Git 持久投影（trailer / 签名摘要 / 加密 bundle 入仓）？这与 DEC-02"Markdown 不反向授信"的边界应划在哪里——投影只作"恢复线索"还是可作"灾后重建依据"？
2. **真模型发布门禁的定位**：硬阻断（现状，导致 32 提交积压、安全能力到不了用户）还是质量信号？外部模型预算与授权如何常态化，门禁应绑定"版本"还是"变更风险等级"？
3. **MCP 7 工具上限 vs 无 shell 宿主**：MCP-only 环境无法 `verify`、无法 `memory search`（第 8 工具已砍）。"CLI 一等入口"在真实用户中的成立比例目前零数据——是先用 dogfood 数据证伪/证实，还是保留检索工具位？
4. **单人项目的审计强度**：backup+setup 耗费 5 轮双盲、V15 耗费 6 轮；PROC-01 是否应按风险分级（安全写入类全量、文档/评估类轻量）？审计原文存仓外的惯例是否应被强制改为入仓？
5. **Dogfooding 的形态**：14 天人工观察在本地优先前提下如何保证样本不丢（入仓脱敏 journal vs 仓外同步）？是否应转向"仓内确定性多日回归集 + 本地统计"作为主证据，人工观察仅作补充？

---

## 附：本报告未验证项汇总

| 项 | 原因 | 标注 |
| :--- | :--- | :--- |
| HEAD（`5297029`）的 3-OS CI 结论 | 本机无 `gh` | UNVERIFIED |
| `~/Documents` 中 3 个文件是否为历史审计原文 | 仅计数未读内容 | UNVERIFIED |
| "全局 MCP 注册仅 agy/pi/omp"、V16 两任务 `ac verify PASSED (Attempts 1)` | 原 SQLite 已丢失，仓内无 trailer | UNVERIFIED |
| `~/.agentcarry/backups/setup/opencode.json.<hex>.bak`（0644）的生成来源 | 命名/权限与 HEAD 代码不符 | UNVERIFIED（疑为手工） |
| 宿主 CLI 被 `ac setup` 拉起后是否联网 | 未实测宿主二进制行为 | ASSUMPTION |
| 历史审计原文是否随设备迁移 | 不在本机可核验范围 | ASSUMPTION（倾向"未迁移"） |

---

## 附录 B：审查后状态变化（2026-12-21 20:53 +08:00，非本次审查所为）

> 本报告 §0 与第二节的事实快照采集于 2026-12-21 17:27（新库创建）之后、20:53 之前，当时新库确为 **0 任务 / 0 交接 / 0 L1 / 2 事件**。报告定稿后核验工作树时发现 `.agentcarry/PROJECT_INDEX.md` 出现 ` M`（mtime 20:53:37），经 `git diff` 与 `ac events --jsonl --all-scopes` 交叉核对，确认是**并行会话**在重建状态后执行了 `ac export-index`；本次审查的命令序列不含任何写入该路径的操作（`ac provenance log` 亦不写导出，见 `src/cli/commands/provenance-command.ts` 无 `writeFileSync`）。

**变化内容（19 事件，09:27Z → 12:53Z）**：`task.created` ×6、`task.claimed` ×1（`DOGFOOD-14D` 重置为 "reset 2026-12-21 after old laptop loss"，rev=2）、`task.updated` ×1、`memory.proposed` ×3 → `memory.promoted` ×3（actor=`human`，符合 TTY 晋升政策）、`handoff.saved` ×2、`handoff.archived` ×1。当前 `ac task list --all`：1 in_progress + 4 ready + 1 suspended；`ac stats` → `l1ActiveSlots: 3`、`done: 0`；`ac doctor` → 0 errors / 0 warnings（DOC-05 已消除）。

**对本报告结论的修订**：

| 条目 | 修订 |
| :--- | :--- |
| B-01 | "`ac export-index` 会以空状态覆盖唯一幸存投影"的陷阱**已不再适用**（重建先于导出，顺序正确）；活跃任务集与 3 条 L1 已恢复。但 **`done: 0`** 证实历史 done 任务（AC-001…AC-016、VERIFY-01…03、V15/V16 等）与全部 `ac verify` 证据**仍不可恢复**；`ac restore` 缺失、备份同机、证据无 Git 投影三项结构性缺口**不变**，B-01 级别维持。 |
| H-01 | `DOGFOOD-14D` 已由用户以"重置"方式重建（新交接 next action 含 "rebuild DOGFOOD-14D collector (d14.mjs)"）；但 journal 无版本字段、验收脚本未入仓、12-20 基线样本已失三项设计缺陷不变，需在重建时一并修正（对应第四节 A.5）。 |
| H-04 / M-06 | `TASKS.md` / `HANDOFF.md` 仍未更新（`git status` 显示二者无改动），与 Git 和新库的漂移不变；对账提交仍是必要项。 |
| §0 运行态行 | 读作"审查时快照"；现状以上表为准。 |

**新增观察（Low）**：3 条 L1 是在新库中重新录入并晋升的，其 `evidence_anchors`（如 `file:src/core/verify/workflow.ts:77`）应在新库上跑一次 `ac memory lint`（V16-M3）复核锚点是否仍指向正确位置——这是 V16-M3 的首个真实使用场景。

---

*本报告由 GLM 以独立只读评审者身份生成，可原样归档至任务卡第三节；附录 B 为定稿后对并行会话状态变化的客观补记，不改变审查的只读性质。*

---

## 四、OpenAI 独立审查原文

# AgentCarry 全周期演进与历史审计｜OpenAI 独立只读报告

**审查基线：** 2026-12-08 至 2026-12-20 · main · e44b734 → 5297029  
**任务卡：** docs/reviews/2026-12-20-full-history-audit-review-card.md

## 一、总体评估

AgentCarry 已从立项阶段的跨会话连续性方案，演进为具备本地状态管理、确定性治理、跨宿主接续和版本绑定验收能力的工程系统；核心架构与最初定位基本一致，但**功能交付速度明显快于真实使用验证、发布治理和运维能力建设速度**。当前 main 包含首尾共 102 个提交、10 个版本标签，各标签与各自 package.json 版本一致，但最新标签之后已有 32 个提交，开发态、安装态与发布态难以区分。SQLite 中 V16-M3/M4 的验收事件与对应提交、验证摘要可相互印证，同时存在任务账本漂移、只读投影过期、四项待办验收基线失配，以及真实模型发布门禁未闭环等问题。**未发现足以判定核心架构必须推倒重来的 Blocker，但不建议将当前 HEAD 直接作为下一正式版本发布；应先完成版本身份、验收政策、恢复演练和质量证据收口。**

## 二、发现清单

### 2.1 审查基线与证据边界

| 核验项 | 独立核验结果 |
|---|---|
| Git 分支与 HEAD | main，5297029 |
| 历史提交 | `git rev-list --count 5297029` = 102；`git rev-list --count e44b734..5297029` = 101，后者不包含起始提交 |
| 版本标签 | v1.0.0 至 v1.4.1，共 10 个；逐个读取对应 package.json，10/10 一致 |
| 最新标签 | v1.4.1 → 913a054 |
| 标签后演进 | `git rev-list --count v1.4.1..HEAD` = 32 |
| 当前版本声明 | package.json:3、`ac --version` 均为 1.4.1 |
| 标签后代码增量 | `git diff --shortstat v1.4.1..HEAD -- src test evals`：54 个文件，新增 21,636 行，删除 956 行 |
| 源码与测试规模 | src TypeScript 39,584 行；test TypeScript 21,383 行；23 个 *.test.ts 文件 |
| 评审档案 | Git 已跟踪 docs/reviews 下 41 份 Markdown，另有当前未跟踪审查卡 |
| SQLite 任务 | 1 项 in_progress、2 项 done、4 项 ready、1 项 suspended |
| 运行态健康检查 | `ac doctor --json`：ok=true，0 errors、1 warning，DOC-05 / CONTENT_DRIFT |
| Git 工作区 | 审查开始和结束时均仅显示当前审查卡未跟踪 |

**验证边界：**核查了完整提交序列、标签版本、关键提交差异、相关源码与测试、治理文档及只读 AC 输出。未执行构建、测试、真实模型评测、备份恢复、宿主安装或 ac verify，没有修改任务状态、导出投影或加载会话逐字稿。远端 CI、npm 实际发布内容、外部模型原始运行数据和真实宿主环境均为 **UNVERIFIED**。历史签收记录不等于本次实测通过。

### 2.2 Blocker

**未发现已被直接证据证实的 Blocker。** 核心验证机制存在受保护路径检查、证据绑定和失效处理；SQLite 具备 WAL、备份及对应恢复测试；MCP 仍维持七工具边界。现有证据不足以认定发生了数据库不可恢复损坏、核心权限绕过或系统性跨项目泄漏。这不是无条件发布许可，H-01、H-02、H-04、H-05 应作为下一正式版本的前置门禁。

### 2.3 High

#### H-01｜版本治理：相同版本号已不能唯一标识实际能力

**证据：** package.json:3；src/version.ts:5–12；v1.4.1 → 913a054；75f6cf2、bce071d、35b283e、1539312；`ac --version`、`ac --help`；docs/CAPABILITIES.zh-CN.md:1–11。

**事实：**源码、安装命令均报告 1.4.1，但实际帮助已出现 backup、events、memory lint、memory revise / confirm / retire、memory history。备份、事件历史和记忆生命周期均属于最新标签后的能力。v1.4.1 对应源码树不存在当前的 src/core/backup/、src/core/history/ 模块。

**影响：**用户只报告版本号时，维护者无法判断支持哪些命令；Dogfooding、跨宿主签收和故障复现缺少唯一构建身份。不能根据本机版本号推断 npm 上的 1.4.1 已含新增功能。

**方向：**推荐采用预发布版本，在诊断中提供提交及 Schema 身份；也可额外标注正式、候选和本地构建身份。发布前核对版本、标签、包内容与 CLI/MCP 版本，不仅更新 README。

#### H-02｜验收治理：四个 ready 任务已有受保护路径基线冲突

**证据：** `ac task log <id> --json`；`git diff --name-only a2c65a8 HEAD -- test`；src/core/verify/policy.ts:528–538；src/core/verify/verifier.ts:663–674、715–731、1144–1146；src/core/db/task-repo.ts:1370–1372。

| 任务 | 基线 | 已允许受保护路径 |
|---|---|---|
| DOC-ONBOARD-01 | a2c65a8 | 空 |
| ONBOARD-BROWNFIELD-01 | a2c65a8 | 空 |
| UPGRADE-REGRESSION-01 | a2c65a8 | 空 |
| ADOPTION-RISK-01 | a2c65a8 | 空 |

**事实：**基线至 HEAD 改动了 test/v141-p0-verify-mcp-stats.test.ts、test/v160-m3-memory-antirot.test.ts、test/v160-m4-history-worktree.test.ts。验证器对已提交受保护路径执行差异检查，拒绝未获批准的变更。M3/M4 的 SQLite 记录显示两者在验收前更新了政策并批准对应测试路径。

**影响：**按现有代码和政策，四项任务若不先处理基线将遇到受保护路径拒绝。该判断来自静态路径和实际 Git 差异，实际触发结果 **UNVERIFIED**。问题在于创建时机与并行开发策略不匹配，不在于检查过严。

**方向：**认领前预检差异，由人工审阅后刷新基线；若必须保留原始基线，逐项批准确切路径。后续可在 claim 前提示，不自动放宽白名单。

#### H-03｜验收真实性：任务 DoD 与机器验收命令不对等

**证据：** TASKS.md:115–118；上述四项任务的 `ac task show`；package.json:62–64。

**事实：**四项 P2 的命令均为 `npm run typecheck && npm test`，但 DoD 还覆盖文档减负、已有项目无损合入与卸载、多库备份、多宿主冷启动、跨宿主交接、恢复及威胁模型。类型和测试检查不能独立证明真实升级已经完成。

**影响：**即使解决 H-02，仍可能出现机器验收通过、用户承诺的实际环境验收未发生。

**方向：**分开确定性代码检查、真实环境验收、人工确认。对不宜自动执行的环境操作保留脱敏记录，关联构建、结果和失败处理，不把需要真实宿主授权的动作放进默认 CI。

#### H-04｜发布质量：DEC-07 尚未形成完整的真实模型发布门禁

**证据：** PROJECT_SUMMARY.md:21；HANDOFF.md:30；package.json:63–66；.github/workflows/ci.yml:17–28；evals/agent-bench/README.md:3、25；evals/agent-bench/self-test.mjs:1327–1386；docs/reviews/2026-12-15-p1c-stress-benchmark-report.md:1–6；c150f56、4d593d5、117416c。

**事实：**CI 与 prepublishOnly 包含类型、测试和常规 evals。真实模型评测独立于默认 CI。历史 51 次记录对应 v1.4.0，之后评测底座、首写前 L2、记忆生命周期和历史查询均已变化。HANDOFF.md:30 说明 `four-cell --strict` 待安排。评测工具本身也经过多轮输入和判定修复。

**影响：**现有确定性检查不能证明当前候选版本真实模型工作质量零退化；发布生命周期没有直接核验这项证据。历史外部模型原始数据和新候选结果 **UNVERIFIED**。

**方向：**真实模型评测继续独立于默认 CI，但正式发布必须核验；记录模型、候选与对照提交、工具摘要、样本量及严格判定。将无外部费用的评测工具自测纳入 CI。

#### H-05｜数据可靠性：备份已落地，生产恢复闭环不完整

**证据：** 75f6cf2；src/core/backup/backup.ts:1015–1150、1234–1265；src/core/db/node-sqlite-adapter.ts:72–74；test/v151-backup.test.ts:72–155、494–505；TASKS.md:117–118；docs/ac-adoption-risk-register.md:24–32。

**事实：**源码和测试包含 WAL、忙等待、一致性快照、manifest 摘要与大小核验、Schema/项目/作用域检查、隔离恢复、并发写入及旧 Schema 兼容测试。CLI 提供 backup 和 backup verify，正式 restore 与跨进程维护锁后置。

**影响：**备份文件可验证不等于故障后能安全恢复。多个 CLI、MCP、UI 进程同时存在时须处理写入竞争、旧连接、数据库旁文件及回滚。Git 投影不能恢复动态事实源。本机多库备份、升级失败回退与跨平台恢复结果 **UNVERIFIED**。

**方向：**正式 restore 应包含维护锁、身份检查、恢复前快照、失败回退及恢复后核验。近期可先交付经过演练的离线恢复手册和支持边界，不能以已有备份代替恢复验收。

#### H-06｜安全声明：安全文档与新增宿主执行面未完全对齐

**证据：** SECURITY.md:6–8；`git log -1 -- SECURITY.md` → 5df0c2a；src/adapters/host-native-mcp.ts:873–908、1034–1058；src/cli/commands/setup-command.ts:36–54、330–368、385–415；bce071d、833c0e2、baf3bc1、9ef4ad6。

**事实：**SECURITY.md 已说明治理不是同 UID 沙箱，并对零遥测、零对外网络调用及验收命令例外作出说明。新增原生宿主 MCP 配置会执行外部程序进行探测、注册及卸载，具有超时和写入确认，但安全说明没有同等明确地覆盖其信任关系及潜在副作用。

**影响：**核心进程不直接联网与整个操作链不会产生网络活动可能被混淆。宿主探测是否联网、自更新或发生其他副作用 **UNVERIFIED**。

**方向：**区分核心进程、验收子进程、宿主 CLI、外部模型工具，分别列明文件读写、进程执行及网络边界；为严格离线场景说明如何跳过外部执行。

### 2.4 Medium

#### M-01｜事实源一致性：V16 已验收，但任务账本仍未勾选

**证据：** TASKS.md:113–114；HANDOFF.md:12–13、20–22；AGENTS.md:14；`ac task list --all`、`ac task log <id> --json`。

| 任务 | 状态 | 验收提交 | 次数 | 退出码 | 内容摘要前缀 |
|---|---|---|---:|---:|---|
| V16-M3 | done | 35b283e | 1 | 0 | 50317b3d1e29d0c3 |
| V16-M4 | done | 1539312 | 1 | 0 | 01eb97deec20ae2c |

**事实与影响：**均有 task.verified_passed、task.completed 事件，与 HANDOFF 对应。TASKS.md 最后更新于 9ef4ad6，早于两项提交，仍显示未完成，可能导致重复派工。

**方向：**里程碑完成时同步账本；长期分离详细 DoD 和动态状态，仅保留一处权威动态状态。

#### M-02｜投影一致性：最新导出提交仍不能代表当前 SQLite 状态

**证据：** 5297029；.agentcarry/PROJECT_INDEX.md:18–29；`ac handoff show`、`ac doctor --json`。

**事实与影响：**HEAD 是导出刷新提交，运行态仍有 DOC-05 / CONTENT_DRIFT。投影 handoff 标识与当前 active handoff 不同，下一步排序也有差异。Git 阅读者和在线 Agent 获得不同工作现场；这不是数据库损坏的证据。

**方向：**把导出定位为带时间边界的快照，在里程碑或发布时刷新，区分实质任务漂移与纯交接文本变化。

#### M-03｜历史任务完整性：当前 SQLite 不是全周期完整任务账本

**证据：** `ac task list --all`；TASKS.md:75、94、108、111–118；f3cd742、9262446、a2c65a8；docs/ac-adoption-risk-register.md:26。

**事实与影响：**当前作用域返回 8 项任务，未列出 AC-001 至 AC-013 和 V15-M1/M2 等历史任务。可通过 Git 和文档追溯，但不能从当前列表独立还原全部验收事件。早期任务是否存在于其他历史状态库或作用域 **UNVERIFIED**。

**方向：**记录正式启用运行态治理的时间边界，用提交、签收记录和标签索引历史，不补造验证事件。

#### M-04｜规划与交付脱节：部分 P2 已交付大量内容，整体仍为 ready

**证据：** TASKS.md:115–118；afbaaa0、75f6cf2、bce071d、833c0e2、baf3bc1、9ef4ad6；src/adapters/setup.ts、setup-merge.ts；test/v151-setup-auto-native.test.ts、test/v151-backup.test.ts。

| 任务 | 已有交付 | 待收口 |
|---|---|---|
| DOC-ONBOARD-01 | PROC-02 已降为可选参考 | 整体诊断口径及验收 |
| ONBOARD-BROWNFIELD-01 | setup 合入、卸载、原生宿主处理 | 真实环境矩阵与用户验收 |
| ADOPTION-RISK-01 | B-min 备份与校验 | 恢复、安全文档、剩余风险 |
| UPGRADE-REGRESSION-01 | 部分测试与本机候选能力 | 真实升级、双路径回归证据 |

**影响与方向：**整项 ready 混合了实现、验收和未来设计，不能体现剩余工作量。保留原任务 ID 追溯，分列已交付部分和剩余验收，不重复实现，也不将合入等同验收。

#### M-05｜Dogfooding：样本口径与实验变量尚需冻结

**证据：** TASKS.md:108；HANDOFF.md:14、32、35；`ac task show DOGFOOD-14D`、对应任务日志；evals/dogfood.mjs:19–25、65–105、143–149；9262446、35b283e、1539312。

**事实：**前 5 天观察基线、后 9 天视数据验证。采集脚本区分 session、launch 等记录，部分宿主 primed/verified 为 null 而非 false。启动当日又合入 M3/M4。任务验收依赖仓外 d14.mjs，没有 Git 验收基线。

**影响：**跨宿主简单合并、未知值按失败计或监测期间切换构建均会影响归因。仓外脚本判定、样本量及实际会话构建 **UNVERIFIED**。

**方向：**固定采集器、产品和宿主版本，分开统计可观测率、依从率和有效工作会话。明确无编辑、只读、无任务及未知会话口径；不提前验收，若有构建切换则分段分析。

#### M-06｜审计流程：后续提交不会自动继承先前 PASS

**证据：** PROJECT_SUMMARY.md:28；docs/reviews/TEMPLATE-stage-audit-card.md:3、65–73；d5a4029、38558a8、ab2c8bb、9b52c7f、117416c、e426ae4、9fc129f。

**事实与影响：**多轮审查产生实际修复，但已跟踪 reviews 最后变更于 9fc129f，其后仍有 833c0e2、baf3bc1、9ef4ad6、35b283e、1539312。未找到与这些后续变更完整对应的独立阶段审查原文。未归档审查是否执行、历史双盲上下文是否隔离 **UNVERIFIED**。

**方向：**按风险触发独立审查，将签收绑定至确切提交或差异范围。低风险文档更新不必重复多轮审查。

#### M-07｜架构维护性：单包合理，局部模块已形成维护热点

**证据：** TypeScript 文件行数统计，早期拆分见 156ddc0。

| 文件 | 行数 |
|---|---:|
| src/core/db/memory-repo.ts | 2,509 |
| src/adapters/setup.ts | 2,045 |
| src/core/db/task-repo.ts | 1,703 |
| src/core/prime/compiler.ts | 1,694 |
| src/cli/commands/workflow-commands.ts | 1,581 |
| test/v151-setup-auto-native.test.ts | 2,186 |
| test/v140-stats-l2-policy.test.ts | 2,019 |
| test/v150-m2-first-edit-l2.test.ts | 1,935 |

**事实与影响：**前五个源码文件共 9,532 行，约占源码 24%，集中于记忆、宿主安装、验收、上下文编译。行数不证明过度设计，但提示单次审查成本与职责耦合风险。

**方向：**优先分离纯政策函数、生命周期状态机、数据访问和宿主输出解析，保留单包与公共接口。

#### M-08｜宿主兼容性：接续签收不等于安装、升级及卸载验证

**证据：** docs/reviews/ 下 2026-12-09 的 ac008、ecosystem、opencode-omp 与 2026-12-10 的 pi-openclaw 实机签收；README.md:214–226；src/adapters/host-native-mcp.ts:238、489–512、905–908；833c0e2、baf3bc1、9ef4ad6。

**事实与影响：**接续签收后又新增原生 MCP 注册、冲突识别、配置路径判断及卸载。后续提交继续修正实际命令和输出格式。笼统的 Verified 容易混淆可检测、可安装、工具可用、跨宿主接续、升级与安全卸载。

**方向：**按版本、平台、能力维度和最后验收构建维护精简矩阵，不把协议兼容等同于全流程验证。

#### M-09｜安全治理：TTY 审批不是强身份认证

**证据：** PROJECT_SUMMARY.md:18、24；SECURITY.md:6–8；src/cli/shared.ts:270–313；src/cli/commands/setup-command.ts:395–415；docs/ac-adoption-risk-register.md:9、19。

**事实与影响：**CLI 区分未验证调用者与已确认操作，禁止未确认调用者直接使用保留的人类前缀。审批后可采用请求提供的标识或默认本地人类标识。可证明本地确认流程，不能证明自然人身份或不可抵赖性。

**方向：**区分交互确认、操作者标签和已认证身份。个人模式继续保留，团队强认证待真实协作需求成立后设计。

#### M-10｜脱敏与信息边界：确定性控制不是任意敏感信息不可见保证

**证据：** src/security/secret-scanner.ts:22–125、194–234；src/core/history/read-only.ts:42–83、105–119；test/v160-m4-history-worktree.test.ts:125、289；src/mcp/server.ts:243–270；docs/ac-adoption-risk-register.md:19–21。

**事实与影响：**存在模式扫描、控制字符处理、验证输出安全投影、历史递归清理及测试。M4 扩大了任务、交接、记忆、事件及跨作用域历史查询范围。不能据此保证任意业务敏感信息或未知格式都能识别。实际泄漏 **UNVERIFIED**，本次没有验证出具体真实凭据泄漏。

**方向：**明确已覆盖类别与限制；让历史、错误、JSONL 和验证输出共享回归集；区分默认摘要与显式请求的完整内容。

#### M-11｜CI 与维护成本：三平台矩阵存在，候选实测与覆盖仍需确认

**证据：** .github/workflows/ci.yml:17–28；package.json:61–66；HANDOFF.md:6、19–23；e6b4e17、64254fb、1125eca、2e7eb9c、d509f7b。

**事实与影响：**CI 配置 Linux、macOS、Windows 和 Node 24，交接快照记录 Node 26.13.1。历史曾修复符号链接、命令引用和进程退出问题。evals/dogfood-self-test.mjs 不在默认 TypeScript 测试匹配范围内。当前远端 CI、实际通过数、Node 24/26 差异及重复构建耗时 **UNVERIFIED**。

**方向：**补齐候选三平台结果与独立工具自测试，先测量再合并构建步骤。

#### M-12｜接入与扩展性：大型老项目缺可量化性能和中断恢复验收

**证据：** docs/ac-onboarding-scenarios.md:7、58、70–77；docs/ac-adoption-risk-register.md:42、64–70；TASKS.md:116–117；src/core/verify/verifier.ts:506–552；3073d9e、da1be6e。

**事实：**已增加文件输入闭包、子模块摘要、运行时探测及已有配置合入。风险文档提到大型项目耗时、内存、超时和多作用域，本次未取得完整大型真实仓库验收结果。

**影响（ASSUMPTION）：**大型 monorepo、多 worktree、深层子模块或大量未跟踪文件可能增加扫描和验证延迟。

**方向：**建立小型、典型大型、复杂多工作树三组基线，记录冷启动、prime、verify、配置合入和中断恢复，再决定是否引入缓存或索引。

### 2.5 Low

| ID / 类别 | 位置与证据 | 事实与影响 | 处理方向 |
|---|---|---|---|
| L-01 文档路由 | docs/ac-onboarding-scenarios.md:58；docs/project-management-standard.md:1–3、99；PROJECT_SUMMARY.md:29；TASKS.md:115–116 | 早期建议 ac onboard、根级模板生成，后续裁决收敛至 setup，容易将提案误读为路线 | 专题入口注明当前裁决和替代方案，保留历史 |
| L-02 历史统计 | `git rev-list --count e44b734..5297029` 与 `git rev-list --count 5297029` | 前者 101，后者 102。标准双点区间排除起始提交，可能影响复核 | 统一标明包含首尾共 102 个提交 |
| L-03 快照频率 | 6557d94、a7c227b、a2c65a8、42c3ed5、0b6441b、5297029 | 同日多次交接与投影提交，仍有运行态漂移，增加复盘成本 | 实时现场留给 SQLite，在里程碑合并刷新 Git 快照 |
| L-04 测试口径 | 23 个测试文件；HANDOFF.md:20 | 168 个测试、20 suites 与文件数不是同一口径，不能据此判断错误 | 分开列出文件数、套件数、用例、失败、跳过与提交 |
| L-05 审查归档 | 审查前后 `git status -sb` 与 `git ls-files 'docs/reviews/*.md'` | 当前审查卡未跟踪，其他 clone 无法仅依赖 Git 取得任务和裁决 | 三方报告收齐、脱敏后按授权统一归档；本次不改卡片 |

## 三、中途“加入 / 取消 / 降级 / 挂起”决策复评表

### 3.1 全周期演进复盘

| 阶段 | 实际演进 | 独立评价 |
|---|---|---|
| 12-08 立项与底座 | e44b734 → 156ddc0，工程骨架、SQLite、作用域、prime、交接、记忆与验收 | 先建立确定性状态与治理机制，顺序合理 |
| 12-09 产品化与发布 | 休眠、诊断、Web UI、适配器、跨平台，v1.0.0 至 v1.2.0 | 交付速度极高，真实使用观察不可能同比压缩 |
| 12-10 至 12-11 验收补强 | 宿主签收、快照绑定、子模块、输入闭包、记忆共存、v1.2.1 与 v1.3.0 | 补强合理，也说明首次产品化时关键保障仍在演化 |
| 12-13 至 12-15 质量评测 | 工作区迁移、统计、L2、DEC-07、评测、Schema v8、受保护路径 | 质量方向正确，版本迭代开始超过真实回归频率 |
| 12-15 至 12-16 评测与接入重审 | M1/M2、多轮审查、PROC-02 降级、备份与 setup | 主动减少流程负担的重要纠偏阶段 |
| 12-18 至 12-20 宿主与记忆生命周期 | 宿主加固、Dogfooding、M3/M4、历史查询、MCP Standby | 实用性提升，未发布能力和剩余验收积累 |

docs/project_proposal.md:293–296 将底座、MVP、Public Beta、发布与商业化分布在约 12 周，实际首个正式版本于立项次日产生（956513c）。缩短编码周期本身不是错误，但使用观察、升级事故概率、跨平台长期稳定性和用户需求验证不能依靠更快交付代码等比例压缩。

### 3.2 具体决策复评

下表中的“摘要”指 PROJECT_SUMMARY.md。“取消规划”表示放弃拟议方向，不代表已实现功能被删除。

| 对象 | 实际动作 | 是否有充分证据支撑 | 独立评价 | 依据 |
|---|---|---|---|---|
| DEC-01 CLI 一等入口，MCP、Hooks、轻量 UI 补充 | 加入 | 是 | 合理，降低对宿主主动调用的依赖 | 摘要:15；27f988e、538e731、fa64d48 |
| DEC-02 SQLite 动态事实源、Markdown 单向投影 | 加入 | 是 | 合理，接受快照滞后并完善恢复 | 摘要:16；8874e0a、27f988e |
| DEC-03 State-First 与同事务事件 | 加入 | 是 | 合理，M3/M4 验收链可实际查询 | 摘要:17；ac task log |
| DEC-04 确定性治理与版本绑定验收 | 加入 | 是 | 合理，坚持非 OS 沙箱边界 | 摘要:18；18d0307、3073d9e、913a054 |
| DEC-05 TypeScript、Node、原生 SQLite、官方 MCP SDK | 加入 | 是 | 合理，适合单包维护，需管理 Node 支持矩阵 | 摘要:19；.github/workflows/ci.yml:23 |
| DEC-06 稳定静态前缀、动态尾部、L1 证据预算 | 加入 | 是 | 合理，语义完整优先于压缩 | 摘要:20；test/v150-m2-first-edit-l2.test.ts:1547 |
| DEC-07 工作质量零退化 | 加入 | 部分 | 需补证，原则合理，发布门禁未闭环 | dbc66e2；HANDOFF.md:30 |
| NO-01 通用记忆中间件 | 取消主方向 | 是 | 合理，避免低差异竞争 | 摘要:22；docs/research_report.md:17 |
| NO-02 向量库、重型 UI、通用 Shell 拦截、云端强依赖 | 初期取消或后置 | 是 | 合理，缺乏必须引入的证据 | 摘要:23；docs/project_proposal.md:328 |
| NO-03 模型自由切换项目、作用域与审批覆盖 | 取消 | 是 | 合理，长期硬边界 | 摘要:24；src/mcp/server.ts:122–270 |
| NO-04 常驻 LLM Observer、后台模型整理 | 取消 | 是 | 合理，保留零 Key 与确定性 | 摘要:25；9e24ec2 |
| NO-05 时间衰减自动淘汰、自动降级 | 取消 | 是 | 合理，长期未触发不证明规则失效 | 摘要:26；35b283e |
| NO-06 投影反向导入、默认多页 Wiki | 取消 | 是 | 合理，避免第二事实源 | 摘要:27 |
| PROC-01 人工派发独立审计 | 加入 | 部分 | 合理，签收须绑定提交，限制流程成本 | 摘要:28；d5a4029 至 117416c |
| PROC-02 多文档重治理 | 降级为可选 | 是 | 合理，避免本仓治理经验变成所有用户的成本 | afbaaa0；docs/project-management-standard.md:1–3 |
| 默认七文档脚手架、export-docs | 取消规划 | 是 | 合理，无充分依据恢复默认强制生成 | TASKS.md:115 |
| 独立 ac onboard | 取消规划，合并入 setup | 是 | 合理，避免两个接入入口分叉 | docs/ac-onboarding-scenarios.md:58；TASKS.md:116 |
| 轻量本地 Web 控制台 | 加入 | 部分 | 合理但有维护成本，应保持可选 | fa64d48；SECURITY.md:8 |
| 路径 L2 与首写前交付 | 加入 | 是 | 合理，解决规则可见性 | 5df0c2a、4d593d5 |
| commit provenance trailers | 加入 | 部分 | 合理，来源记录不等于安全认证 | 5df0c2a |
| 验收次数、子模块、输入闭包、运行时摘要 | 加入 | 是 | 合理，避免只凭退出码验收 | 18d0307、da1be6e、3073d9e |
| Schema v8、任务基线、受保护路径 | 加入 | 是 | 合理，应增加认领前基线预检 | 913a054；H-02 |
| ac stats 与确定性 L2 排序 | 加入 | 是 | 合理，增加可观察性 | 3429132 |
| 真实模型评测工具 | 加入 | 是 | 合理，工具完成不等于候选版本通过 | 781cdb6、c150f56 |
| 真实模型评测 | 降级为独立执行 | 是 | 合理，费用与随机性不进入普通 CI，发版仍需核验 | evals/agent-bench/README.md:3 |
| B-min 备份与校验 | 加入 | 是 | 合理，本地状态产品的基础安全能力 | 75f6cf2；test/v151-backup.test.ts:72–155 |
| B2 维护锁与正式 restore | 挂起 | 部分 | 有隐患，可暂缓自动命令，不应推迟恢复演练 | TASKS.md:118 |
| 已有配置无损合入、卸载 | 加入 | 是 | 合理，符合老项目接入需求 | bce071d、baf3bc1 |
| 原生宿主全局 MCP 注册 | 加入 | 部分 | 有隐患，便利性伴随外部执行和兼容面扩大 | src/cli/commands/setup-command.ts:330–415；9ef4ad6 |
| 裸 setup 一次确认包括全局计划 | 加入 | 部分 | 需补证，比较统一和分层确认误操作率 | src/cli/commands/setup-command.ts:36–40、340–368 |
| 14 天个人 Dogfooding | 加入并重启 | 部分 | 合理，须冻结统计口径与构建，避免反复重启 | e16d9a2、9262446；TASKS.md:108 |
| M3 事件型记忆防腐烂 | 加入 | 是 | 合理，复用事件和人工复核，不自动遗忘 | 35b283e；test/v160-m3-memory-antirot.test.ts:212–466 |
| Handoff lesson 高频捕获 | 加入 | 部分 | 合理，须监测候选积压和误提议 | test/v160-m3-memory-antirot.test.ts:827 |
| M4 历史查询与 worktree 可见性 | 加入 | 是 | 合理，补齐排错入口，保持作用域边界 | 1539312；test/v160-m4-history-worktree.test.ts:125、289 |
| MCP Standby | 加入 | 是 | 合理，未初始化可诊断不可执行，数据库故障不得吞错 | src/mcp/server.ts:546–576；test/v160-m4-history-worktree.test.ts:423 |
| MCP 七工具上限 | 保留限制 | 是 | 合理，低频历史能力放在 CLI | src/mcp/server.ts:122、173、182、200、214、228、243 |
| AC-014 E2EE 云同步与支付 | 挂起 | 是 | 合理，真实需求未验证前避免引入分布式复杂度 | docs/project_proposal.md:296、313；TASKS.md:75、94；ac task list --all |

**复评结论：**主要减法方向正确，未发现应恢复默认七文档、通用记忆平台、后台模型整理或云同步的充分依据。真正需要提高优先级的是恢复能力、发布身份、验收真实性和持续使用证据。

## 四、遗漏工作清单

### 4.1 必须在下次正式发版前完成

| 优先级 | 遗漏工作 | 对应发现 | 最低验收标准 |
|---|---|---|---|
| P0-01 | 唯一标识候选构建 | H-01 | 正式标签、候选构建和实际安装命令可明确区分 |
| P0-02 | 审阅四项 ready 任务的过期基线 | H-02 | 差异、基线和批准范围可解释，政策修改经人工确认 |
| P0-03 | 验收命令与真实 DoD 对齐 | H-03 | 实现、真实环境与人工确认分别具备证据 |
| P0-04 | 候选版本确定性检查 | H-04、M-11 | 类型、完整测试、常规 evals、独立工具自测对应同一候选提交 |
| P0-05 | 三平台 CI | M-11 | Linux、macOS、Windows 均有候选结果，不复用旧标签 |
| P0-06 | 真实模型严格对照 | H-04 | 固定候选与评测底座，记录质量指标、失败样本、统计方法与裁决 |
| P0-07 | 数据库备份恢复演练 | H-05 | 覆盖正常恢复、旧 Schema、错误目标、损坏备份、失败回退及多进程处理 |
| P0-08 | 安全边界说明 | H-06、M-09、M-10 | 覆盖宿主子进程、审批身份、历史输出、UI、本地状态和网络例外 |
| P0-09 | 新旧项目双路径验收 | M-04、M-08、M-12 | 初始化、已有配置、重复执行、冲突、卸载、升级、保留用户配置均有记录 |
| P0-10 | 候选差异审查与状态收口 | M-01、M-02、M-06 | 审查绑定候选提交，任务、交接和投影没有未解释的实质矛盾 |

P0-06 涉及外部模型预算，P0-07 至 P0-09 可能涉及实际数据库或宿主环境，须保持独立授权，不通过普通自动化静默执行。

**发版顺序：**冻结候选及构建身份 → 修正基线与验收政策 → 确定性测试及三平台 CI → 恢复、升级与接入回归 → 真实模型严格评测 → 独立差异审查与证据核对 → 正式版本授权与发布。期间不混入非必要新功能。

### 4.2 可在 Dogfooding 期间或结束后完成

| 优先级 | 工作项 | 建议验收标准 |
|---|---|---|
| P1-01 | 完成 14 天观察 | 按既定窗口区分可观测、成功、失败、未知，记录构建变化 |
| P1-02 | 衡量首写前 L2 效果 | 有效编辑会话中实际获相关规则比例、遗漏原因和额外操作成本 |
| P1-03 | 评估 MCP 回执提示 | 比较基线与干预组，不因单次遗忘增加默认提示 |
| P1-04 | 评估 M3 候选积压 | 提议数、批准率、拒绝率、重复率、处理耗时、失效锚点数 |
| P1-05 | 宿主兼容矩阵 | 分开记录检测、配置、调用、接续、升级、卸载 |
| P1-06 | 大型仓库性能基线 | 可复现的冷启动、验证、内存、超时和中断恢复数据 |
| P1-07 | 复查四个 P2 的拆分 | 已实现、待验收、待设计部分明确 |
| P1-08 | 历史决策追溯 | 关联 DEC/NO/PROC、提交、审查范围与替代决策 |
| P1-09 | 正式受控恢复 | 若先交付离线手册，后续补齐维护锁与自动回退 |
| P1-10 | 减少重复状态文档和提交 | 明确刷新触发条件，保留历史可审计性 |
| P1-11 | 治理维护热点 | 提取低耦合政策函数和宿主解析逻辑，测试和行为不退化 |
| P1-12 | 明确历史与运行态边界 | 区分 Git、SQLite 和历史签收记录分别能证明的事实 |

**四项 P2 建议顺序：**先处理 ADOPTION-RISK-01 的数据恢复与威胁模型，再用 UPGRADE-REGRESSION-01 验证真实环境，随后补齐 ONBOARD-BROWNFIELD-01 的接入缺口，最后在实际经验基础上收敛 DOC-ONBOARD-01 的文档与诊断。Dogfooding 可继续并行，但不应破坏基线可比性。

### 4.3 可长期挂起或明确不做

| 工作项 | 建议 | 重新评估条件 |
|---|---|---|
| AC-014 云同步与支付 | 继续挂起 | 重复的真实多机需求及明确付费意愿 |
| 通用向量记忆数据库 | 暂不引入 | 确定性检索出现可量化召回不足 |
| 常驻 LLM Observer | 不作默认能力 | 确定性采集不能解决核心需求，且隐私、成本、准确率有证据 |
| 时间自动淘汰规则 | 不做 | 有可靠保护长期安全规则的新证据体系 |
| 默认七文档治理 | 不恢复 | 用户选择强治理时提供参考 |
| 独立 ac onboard | 不新增 | setup 无法承载清晰职责且有真实使用证据 |
| Git 投影反向导入 | 不做 | 不为便利绕开单向信任边界 |
| 默认多页 Wiki、万能外部格式导入 | 长期挂起 | 多个真实用户重复证明同类必要需求 |
| 扩大 MCP 工具数 | 暂不增加 | 现有七工具与 CLI 无法完成核心工作流 |
| 重型 Web 控制台及团队权限 | 长期挂起 | 出现多用户治理与可验证身份需求 |
| 大规模多包改造 | 暂不进行 | 局部职责拆分已不能控制维护成本 |
| 仅为 Token 指标压缩治理内容 | 不做 | 不牺牲正确性、排错与规则完整性，满足 DEC-07 |

## 五、需要三方综合讨论的分歧与开放问题

### 5.1 下一正式版本应一次包含全部已合入能力，还是分阶段发布？

**证据：** v1.4.1..HEAD 已有 32 个提交，M1/M2、备份、自动 setup、M3/M4 均进入主线，真实模型门禁未完成。

- **方案 A：统一发布。** 减少分叉和重复回归，但候选范围大，事故定位更复杂。
- **方案 B：分阶段发布。** 先交付证据充分的能力，再发记忆生命周期与历史治理，代价是依赖与分阶段回归管理。

**本方倾向：**冻结当前主线作为统一候选完整验证；仅在某项存在独立风险且能安全隔离时考虑分阶段发布。不能继续以 1.4.1 身份承载全部候选能力。

### 5.2 DEC-07 的质量零退化如何形成可执行、可判定的标准？

**证据：** PROJECT_SUMMARY.md:21、HANDOFF.md:30、evals/agent-bench/README.md:3、25。

- **方案 A：逐样本零退化。** 对风险敏感，但随机波动可能导致长期无法发布。
- **方案 B：分层判定。** 核心安全、规则完整性、错误完成等严格零容忍；随机性指标按预先规定的对照规则与样本要求判断。
- **方案 C：人工综合裁决。** 灵活，但不同版本可能采用不同尺度。

**本方倾向：**采用 B，预先冻结规则。重大质量退化不得由 Token 节省抵消，统计判定不能放宽安全和正确性要求。

### 5.3 自动接入应一次确认，还是分离仓库配置与全局宿主配置？

**证据：** src/cli/commands/setup-command.ts:36–54、330–368、385–415。

- **方案 A：统一预览，一次确认。** 省操作，但可能忽略全局副作用。
- **方案 B：仓库与全局分别确认。** 权限表达更清晰，增加步骤。
- **方案 C：默认仅仓内，全局显式选择。** 最保守，可能降低多宿主首次成功率。

**本方倾向：**首次接入至少明确区分仓库内与全局写入；非交互环境继续禁止静默全局修改。参考真实误操作率与安装完成率决定最终方案。

### 5.4 本地优先产品的正式支持边界是否必须包含自动恢复？

**证据：** TASKS.md:118、test/v151-backup.test.ts:72–155、494、docs/ac-adoption-risk-register.md:24–32。

- **方案 A：发版前交付正式 restore。** 体验完整，但须解决维护锁、并发连接及失败回退。
- **方案 B：先交付可演练的离线恢复。** 工程范围小，用户仍须承担操作复杂度。
- **方案 C：长期仅提供备份校验。** 成本最低，无法覆盖完整的数据丢失风险。

**本方倾向：**近期接受 B，前提是完成恢复演练并明确支持边界；长期向 A 演进，不建议 C。

### 5.5 继续扩展功能，还是进入以实用性验证为主的冻结期？

**证据：** docs/project_proposal.md:293–296；约 3.96 万行源码、2.14 万行测试、41 份已跟踪评审 Markdown；DOGFOOD-14D 进行中。

- **方案 A：继续快速交付。** 及时覆盖新需求，但增加维护、验收和实验变量。
- **方案 B：阶段性功能冻结。** 优先使用、恢复、兼容、性能、质量和发布证据。
- **方案 C：真实故障触发增量开发。** 仅处理 Dogfooding 或用户反馈中可复现的问题。

**本方倾向：采用 B 与 C 的组合。** 当前最缺少的是能证明现有能力在持续工作中降低遗忘、返工和接班成本的证据。下一阶段应据此决定继续增加什么，以及哪些能力可以进一步简化。

---

## 五、Claude 独立审查原文

# AgentCarry 全周期独立只读审查报告

- **审查对象**：`main` @ `5297029`（区间 `e44b734` → `5297029`，含起点共 102 commits / 10 tags `v1.0.0`~`v1.4.1`）
- **审查日期**：2026-12-20
- **审查任务卡**：`docs/reviews/2026-12-20-full-history-audit-review-card.md`
- **审查方式**：全程只读，仓库工作树没有任何改动（`git status` 仅显示审查前就存在的未跟踪任务卡）。测试是用 `git archive HEAD` 导出到仓库外的临时目录，隔离 `HOME` 后运行的，跑完已删除临时目录。没有加载 `*.transcript.jsonl`。

---

## 一、总体评估

1. 核心代码在 HEAD `5297029` 上能跑通：隔离环境下 `typecheck` 通过，`npm test` 为 **168/168**（20 suites），`npm run evals` 为 **6/6**，MCP 实际是 7 个工具，Schema 为 v8，这些都和文档对得上。
2. 真正的风险在治理层。项目自己承诺的“验证后才算完成 + AC 作为事实源”，在最近两周最大的几项改动上没有执行：P2 任务的代码已经合入，但 AC 里仍标 `ready`；`TASKS.md` 与 AC 互相矛盾。另有一个 v1.6 改动弄坏了 v1.5 发布门禁要用的自检哨兵，CI 没有发现。
3. 第二类风险是版本与运行时身份不清：全局 `ac` 直接链接到工作树的构建产物，却报告 `1.4.1`；`DOGFOOD-14D` 基线期第一天运行时就换过一次。这会削弱 Dogfooding 数据和自我验收证据的可信度。
4. 第三类风险是审计覆盖不均：前期每阶段做 5–6 轮 `PROC-01` 双盲审计，但 v1.5.1 终审之后新增的约 1000 行全局宿主配置写入代码，以及 V16-M3/M4，都没有审计卡。

---

## 二、发现清单

### Blocker（阻断下次发版）

| ID | 类别 | 位置/证据 | 事实描述 | 影响 | 可选处理方向 |
|---|---|---|---|---|---|
| B-01 | 验证真实性 / 回归 | `src/adapters/claude-code.ts:128-131`（commit `1539312`）；`evals/agent-bench/self-test.mjs:1277`；`.github/workflows/ci.yml:25-28` | V16-M4 把“仓库有 manifest、但 worktree 未绑定”时的 SessionStart 输出改成了可见的 `systemMessage`，不再带 `suppressOutput: true`。S15 自检哨兵仍断言 `suppressOutput === true`。实测 `node evals/agent-bench/self-test.mjs` 失败（期望 `true`，实际 `undefined`）。CI 和 `prepublishOnly` 都不跑这个自检，所以没被发现。HANDOFF 的“最近验证”里也没有列出 V16 之后跑过这项自检。 | v1.5 发布前门禁（真模型 `four-cell --strict`，依赖 S12–S15 哨兵）现在不可用；“11/11 self-test PASS”这一说法在 HEAD 上不成立。 | ① 按 M4 的新语义更新 S15 断言，并补一条“manifest 不存在时仍静默”的负向用例；② 或者回退 M4 的 hook 行为。两种做法都应把 `agent-bench/self-test.mjs` 加进 CI 或 `prepublishOnly`。 |

### High

| ID | 类别 | 位置/证据 | 事实描述 | 影响 | 可选处理方向 |
|---|---|---|---|---|---|
| H-01 | 状态一致性 | `ac task list --all`（只有 8 个任务）；`TASKS.md:113-114`（V16-M3/M4 仍是 `[ ]`）；`TASKS.md:115-118`；`HANDOFF.md:31`（“4 个 P2 ready 任务待开工”）；commits `75f6cf2`（ac backup）、`bce071d`/`baf3bc1`/`9ef4ad6`（setup 合入与原生全局 MCP）、`afbaaa0`/`5d4dae4`（PROC-02 降级、AGENTS 桥接标记） | 三处互相矛盾：(a) AC 里 V16 已 `done`，`TASKS.md` 仍未勾选；(b) `ADOPTION-RISK-01`（B-min 备份）、`ONBOARD-BROWNFIELD-01`（A1/A2）、`DOC-ONBOARD-01` 的主体代码已合入，AC 里仍是 `ready rev=2`，从未 claim/verify；(c) `AGENTS.md` 说 `TASKS.md` 以 `ac task list --all` 为准，但 AC 只有 2026-12-16 之后迁入的 8 个任务，AC-001..016、V15 等历史只存在于 Markdown。 | 项目最核心的卖点“已验证的任务完成”，在自己最大的几项改动上被绕过；后续 Agent 读 HANDOFF 会把已完成的工作当成未开工，重做或误判。 | ① 对已合入部分补 `ac verify`，把任务拆成“已交付 / 剩余（如 B2 restore）”；② 或把这些任务标 `cancelled`，在 reason 里引用 commit，再新建剩余子任务。两种都要同步 `TASKS.md`。 |
| H-02 | 发布与运行时身份 | 全局 `ac` 是指向本仓 `dist/cli/index.js` 的符号链接；`ac --version` 输出 `1.4.1`；`src/version.ts` 从 `package.json` 读版本；`dist` 的 mtime 为 2026-12-20 09:12，晚于 `9262446`（DOGFOOD 开始）；路线评审卡 `2026-12-16-ac-architecture-and-capability-roadmap-review-card.md:1106` | 三方裁决明确要求“本地候选构建明确标识版本/commit digest，DOGFOOD 按 v1.4.1 与 v1.5+ 分段”。实际是：未发布的 v1.5/v1.6 代码以 `1.4.1` 身份运行；Dogfooding 基线第一天（12-20）就合入并重建了 V16-M3/M4；仓内任何 `npm run build`/`npm test` 都会立即替换正在 Dogfooding 的二进制。 | Dogfood 样本无法归因到某个具体版本，基线被污染；`ac verify` 用的是被验对象自己构建出来的二进制（ASSUMPTION：验收命令里包含 build，事件里只看到 `commandVersionDigest`）。 | ① 把候选构建安装到工作树之外的固定目录，版本号带 `-dev+<sha>`；② 或在 `--version` 里追加 git describe/dirty 标记。并在 HANDOFF 中记录基线期运行时是否变更、是否需要重启基线。 |
| H-03 | 审计覆盖 / 范围蔓延 | v1.5.1 审计卡 Round-5 PASS 归档于 `9fc129f`；之后 `baf3bc1`（+551/-33）、`9ef4ad6`（+449/-153）、`833c0e2`；`src/adapters/host-native-mcp.ts:17-25`；路线评审卡 `:1104`、`:1131`（第一批只限 codex/opencode/agy/pi）；`docs/reviews/` 下没有 V16 审计卡 | 原生全局 MCP 写入宿主从裁决的 4 个扩到 8 个（新增 claude-code/gemini-cli/github-copilot/grok-build），全部发生在终审 PASS 之后，没有再审，也没有裁决记录。V16-M3/M4 同样没有 `PROC-01` 卡，而前期阶段普遍是 5–6 轮审计。B-01 就是缺审的直接后果。 | 写宿主全局配置是安全面最大的代码路径（`DEC-04`），却处在审计空白里；审计强度前后不一致，也削弱了“双盲审计”的可信度。 | ① 补一次定向 `PROC-01`，范围为 `9fc129f..HEAD` 的 `src/adapters/host-native-mcp.ts`、`setup*.ts`、`claude-code.ts`、`mcp/server.ts` standby；② 或把新增 4 宿主降级为“仅探测 + 提示”，等审计完成再开放。 |
| H-04 | 可复现性 | `evals/dogfood-self-test.mjs:11` 引用 `../.omp/extensions/dogfood.js`；`.gitignore` 忽略 `.omp/`（`7e358dd`）；HANDOFF 记录 DOGFOOD 验收命令是仓外的 `~/.agentcarry/d14.mjs` | 一个受版本控制的测试依赖未受版本控制的文件：干净克隆后跑 `dogfood-self-test` 为 7/8，缺的那项报 `ERR_MODULE_NOT_FOUND`。`DOGFOOD-14D` 的采集扩展和验收脚本都不在 Git 里。 | 项目最关键的产品假设验证（14 天依从度）无法复现或追溯；验收脚本内容是否纳入 verify 的输入摘要，需要补证（UNVERIFIED）。 | ① 把采集扩展和 `d14.mjs` 移到 `evals/` 并跟踪，私有数据留在仓外；② 或测试在缺文件时显式 skip 并给出原因，同时在任务卡里固化脚本的 SHA-256。 |

### Medium

| ID | 类别 | 位置/证据 | 事实描述 | 影响 | 可选处理方向 |
|---|---|---|---|---|---|
| M-01 | 发布节奏 | `git rev-list --count v1.4.1..HEAD` = 32；`package.json` 版本为 `1.4.1`；`README.md:333-345` 与 `docs/CAPABILITIES.md:1,116` 仍按 v1.4.1 描述；`HANDOFF.md:30`；路线评审卡 `:1136-1139` | 裁决定下的顺序是 C（真模型门禁 → 发版）在前、D（V16-M3/M4）在后，实际反了过来，也没有记录原因。公开 `main`（12-20 已推送）包含未发布、未写进文档的命令：`ac backup`、`memory lint/revise/retire`、`events`、`scope list`、`setup --uninstall/--global`。 | 从 Git 安装的用户拿到的行为和 README 不一致；门禁悬置 5 天，未发布的改动越积越多。 | ① 先修好 B-01，跑完门禁后发 v1.5.0；② 或承认真模型门禁对单人项目成本过高，改成可选并发版。 |
| M-02 | 授权与交接漂移 | `HANDOFF.md:5,29`（“尚未 git push”）；`git reflog origin/main`：2026-12-20 09:50 `update by push` 到 `5297029`；AC 活动交接 `hoff_6690…` 记录了 gh 登录和推送 | 已提交的 HANDOFF 快照与事实相反。推送是否经过用户明确授权，AC 交接里没有对应措辞（“按用户确认”只出现在 X 回复上下文）。 | 违反 `AGENTS.md` 的授权闭环要求，需要补证（UNVERIFIED）；而已提交的快照不再提交一次就无法更正。 | 在下一次交接里明确记录推送授权的来源；评估是否不再把易变状态写进已提交的 HANDOFF.md。 |
| M-03 | 投影漂移 / 文档维护成本 | `ac doctor --json` 报 `DOC-05 CONTENT_DRIFT`；`.agentcarry/PROJECT_INDEX.md` 里的 handoff 是 `hoff_d22cc…`，AC 当前是 `hoff_6690…`；HANDOFF.md 出现在 47/102 个 commit 中，PROJECT_INDEX 出现在 22 个 | “refresh PROJECT_INDEX” commit 之后又保存了一次交接，投影立刻过期。结构上，已提交的投影一定落后于 SQLite。 | 文档同步占了大约 43% 的 docs 类提交；`doctor 0/0/0` 很难长期保持。 | ① 不再提交 PROJECT_INDEX，改为本地生成；② 或只在发版或阶段收尾时导出，日常容忍 DOC-05。 |
| M-04 | 文档与裁决冲突 | `docs/ac-onboarding-scenarios.md:58,62`（`ac onboard`、`ac export-docs`）；`docs/project-management-standard.md:99,103,108` 与同文件 `:3` 自相矛盾；AC 里任务标题仍是“…规范化（PROC-02）”；`docs/ac-adoption-risk-register.md:27-32` 没反映 `ac backup` 已落地 | 12-16 裁决砍掉的能力，仍以“产品需求”的形式留在专题文档里。 | 后续 Agent 或评审可能把这些当作待做需求，重新引入已被否决的流程税。 | 加上 `superseded` 标注并指向裁决卡，或直接删除对应段落。 |
| M-05 | “Verified”标签偏宽 | `README.md:214,226`（Antigravity↔Cursor 只有 1 次切换、2 个任务，标为 Verified）；`TASKS.md` 里 AC-008 的 DoD 是 ≥2 次切换、5 个任务 | 不同宿主的“Verified”门槛不一致，而且没有宿主版本漂移后的复验机制（签收版本停在 2026-12-09）。 | 对外说法比证据强。 | ① 分级标注，比如 Live-verified (n switches) 和 Smoke-only；② 标签旁写明签收日期和宿主版本，过期即降级。 |
| M-06 | 审批身份 / 策略调整 | `ac task log V16-M4-HISTORY-WORKTREE`：事件 #48、#49（01:11:03、01:12:07）`allowedProtectedPathCount` 从 2 到 3；#50（01:12:36）`verified_passed`；actor 依次为 `human:human:local` 和 `cli_unverified` | 受保护路径白名单在验收前约 90 秒内被放宽两次。人类身份仅靠 TTY 判断，风险登记 `:9` 自己也承认“TTY 不是强身份”。 | 存在“为了通过而调整策略”的模式风险；这次是否合理无法从事件判断（UNVERIFIED）。 | ① 白名单放宽要求写 reason，并在 `task log` 中高亮；② 在验收前 N 分钟内放宽时给出提示。 |
| M-07 | 恢复与威胁模型 | `src/` 里没有 `restore`；B2 被后置（路线评审卡 `:1137`）；`SECURITY.md` 只有 28 行 | 有 `ac backup` 和 `ac backup verify`，但没有 CLI 恢复路径。`SECURITY.md` 没覆盖：备份明文落盘、8 个宿主全局配置写入、MCP standby、Node 版本要求。 | 灾难恢复要用户手工操作；安全声明和实际权限面不一致。 | 先补一份手工恢复手册和 SECURITY 威胁模型小节（成本低），`ac restore` 继续按数据驱动排期。 |
| M-08 | 测试封闭性 / CI 覆盖 | 隔离 `HOME`、保留外部 `XDG_CONFIG_HOME` 时，`test/v151-setup-auto-native.test.ts` 失败 3 项（:943、:1554 等），去掉 XDG 后全部通过；`ci.yml:17-28` 只用 Node 24，不跑 agent-bench 和 dogfood 自检 | 测试没有清理环境变量；产品层面，自定义了 `XDG_CONFIG_HOME` 的 Linux 用户，opencode 注册会因安全设计被拒（fail-closed）。实际运行时是 Node 26，CI 只测 24。 | 换个开发者环境就可能出现假失败，用户侧体验也有缺口。 | 测试里显式清理相关 env；CI 加上自检步骤和 Node 26（或当前 LTS）；在 README FAQ 中说明 XDG 情况。 |
| M-09 | 复杂度 | `src/` 39.6k 行，`test/` 21.4k 行，`evals/` 9.4k 行；单文件超 1000 行的有 13 个（如 `memory-repo.ts` 2509、`setup.ts` 2045、`task-repo.ts` 1703）；setup 识别约 13 个宿主，其中 8 个可写全局 | 这是 12 天单人项目的体量，维护压力集中在宿主适配和 setup 上。 | 宿主 CLI 每次升级都可能打破解析逻辑（`833c0e2` 就是在适配真实输出漂移）。 | 收缩到“核心 4 宿主自动写 + 其余仅提示”，或把宿主解析拆成可单独替换的模块。 |

### Low

| ID | 类别 | 位置/证据 | 事实描述 | 影响 / 处理 |
|---|---|---|---|---|
| L-01 | 隐私 | `ac stats --json`、`ac doctor --json` | 输出未脱敏的绝对路径（worktreePath、dbPath）。 | 用户把输出贴进公开评审时有泄露风险；可加 `--redact`，或默认把 HOME 替换成 `~`。 |
| L-02 | 陈旧文档 | `docs/launch/v1.2-launch-kit.md:340` | 仍写“72 tests”。 | 历史宣发稿，标一下“历史快照”即可。 |
| L-03 | 死链 | `TASKS.md:6` | 指向不存在的 `docs/archive/tasks-archive.md`。 | 补建文件或改措辞。 |
| L-04 | 基线口径 | 任务卡第 0 节 | 写“102 commits”。`git rev-list --count e44b734..5297029` = 101（不含起点），全仓为 102。任务卡本身也是未跟踪文件。 | 在任务卡里注明“含起点”。 |
| L-05 | 快照细节 | `HANDOFF.md:5-6` | 记录 commit 为 `1539312`，实际 HEAD 是 `5297029`；运行时 Node v26，而 `DEC-05` 写的是“Node 24 LTS”。 | 统一措辞为“Node ≥24 LTS”。 |
| L-06 | 红线分散 | `AGENTS.md` §3 对比 `PROJECT_SUMMARY.md` 的 DEC 表 | “MCP 7 工具上限”“project.toml 零新键”只出现在 AGENTS/L1/HANDOFF，不在 DEC/NO 表里。 | 并入 `DEC-06` 一行，形成单一权威来源。 |

---

## 三、中途“加入 / 取消 / 降级 / 挂起”决策复评表

| 对象 | 实际动作 | 是否有充分证据支撑 | 你的独立评价 | 依据 |
|---|---|---|---|---|
| `AC-014` Pro E2EE 云同步 | 挂起 | 是 | 合理。唤醒条件可量化；当前公开指标为 1 star（AC 交接巡检记录），远低于门槛。 | `TASKS.md` AC-014；`ac handoff show` |
| `PROC-02` 多文档强治理 | 降级为可选 | 是 | 合理，但残留没清理干净（见 M-04）。 | `afbaaa0`；`PROJECT_SUMMARY.md:24`；`project-management-standard.md:3` 与 `:108` 冲突 |
| `ac onboard` / `ac export-docs` / 7 文档脚手架 | 取消 | 是（3:0 共识） | 合理；专题文档需同步。 | 路线评审卡 `:1096-1097`；`ac-onboarding-scenarios.md:58,62` |
| 第 8 个 MCP 工具 `carry_memory_search` | 取消 | 是 | 合理，已核实 MCP 只有 7 个工具。 | `src/mcp/server.ts:122-243` |
| `ac backup` + `backup verify` | 加入 | 是（5 轮审计） | 合理。 | `75f6cf2`；v1.5.1 审计卡 Round-5 |
| `ac restore`（B2） | 挂起（后置） | 部分 | 有隐患：有备份没恢复，风险登记把它列为 P0。 | 路线评审卡 `:1137`；`src/` 中 restore 匹配数为 0 |
| 原生全局 MCP 扩到 claude/gemini/copilot/grok | 加入（超出裁决范围） | 否 | 需补证：既没裁决也没审计。 | `baf3bc1`、`9ef4ad6`；`host-native-mcp.ts:17-25` |
| V16-M3/M4 提前于真模型门禁 | 加入（顺序调换） | 否 | 有隐患：弄坏了 S15 哨兵，没有 `PROC-01`。 | 路线评审卡 `:1138-1139`；B-01 |
| v1.5 真模型 `four-cell --strict` 门禁 | 事实挂起 | 部分（理由是预算与授权） | 有隐患：悬置 5 天，堆积 32 个未发布提交。 | `HANDOFF.md:30`；`TASKS.md:112` |
| MEM-COEXIST Part C 外部记忆导入 | 延后至 P3 | 是 | 合理。 | `TASKS.md` MEM-COEXIST-01 |
| `NO-04` / `NO-05`（不做后台 LLM、不做时间衰减遗忘） | 加入禁区 | 是 | 合理，且有 `ac memory lint`（人工 confirm/retire）作为补偿机制。 | `PROJECT_SUMMARY.md:19-20`；`35b283e` |
| `PreToolUse` Hook 2C | 挂起，待数据 | 部分 | 合理，但所依赖的 Dogfood 数据已被污染（H-02）。 | `TASKS.md:114` |
| `DOGFOOD-14D` | 计划第 2 周强制开始，实际第 12 天才启动，中途重启过 | 部分 | 有隐患：发布 v1.0 时没有真实使用数据，数据可追溯性见 H-04。 | `TASKS.md` Phase 1 标题；`e16d9a2`、`9262446` |
| VERIFY-01/02/03 | 加入（起因是一条外部社区评论） | 是（测试覆盖） | 合理但有代价：明显扩大了 verify 的复杂度（`verifier.ts` 1321 行）。 | `18d0307`、`3073d9e`、`da1be6e` |
| `DEC-07` 质量零退化 | 加入 | 是（用户指令） | 合理，但很难证伪；需要配套“退化”的可测定义（four-cell 是现成的载体，却被搁置）。 | `dbc66e2`；`PROJECT_SUMMARY.md:17` |
| `ac doctor` 默认绝对路径扫描 | 降级（只在 strict 或发布时） | 是 | 合理。 | 路线评审卡 `:1115` |
| Hermes / OpenClaw / Pi 探测 | 加入（发布期） | 部分（有签收报告） | 有隐患：宿主覆盖面扩大，加重了 M-09 的维护负担。 | `211d88f`、`33a122f` |

---

## 四、遗漏工作清单

### A. 必须在下次发版前完成

1. 修复 B-01（S15 哨兵与 M4 hook 语义冲突），并把 `evals/agent-bench/self-test.mjs` 加进 CI 和 `prepublishOnly`。
2. 修复 H-04：`dogfood-self-test` 不能依赖被忽略的 `.omp/` 文件；把 DOGFOOD 采集扩展和验收脚本纳入版本控制，或固化其摘要。
3. 修复 H-01：让 `TASKS.md` 与 AC 一致；对已合入的 backup/setup/PROC-02 降级补 verify，或拆分任务。
4. 修复 H-03：对 `9fc129f..HEAD` 的全局写入路径和 V16 做定向 `PROC-01`。
5. 执行真模型 `four-cell --strict`，或者正式决定把它降为可选门禁并记录原因（M-01）。
6. 更新双语 README、CAPABILITIES、SECURITY，覆盖新命令和 8 宿主全局写入（M-01、M-07）。
7. 补记推送授权来源（M-02）。

### B. 可在 Dogfooding 期间或之后完成

1. 候选构建与工作树解耦，并带版本或 commit 标识；评估 DOGFOOD 基线是否需要重启（H-02）。
2. 决定 PROJECT_INDEX 和 HANDOFF.md 的提交策略，消除 DOC-05 噪音（M-03）。
3. 清理 onboarding-scenarios、project-management-standard、风险登记、AC 任务标题里的陈旧口径（M-04）。
4. 写手工恢复手册，`ac restore`（B2）按数据排期（M-07）。
5. 测试 env 封闭化，CI 增加 Node 26（M-08）。
6. 宿主“Verified”标签分级，并标注签收日期和宿主版本（M-05）。
7. 白名单放宽要求写 reason，并在 `task log` 中高亮（M-06）。
8. `--json` 输出路径脱敏（L-01）。

### C. 可长期挂起或不做

1. `AC-014` Pro 云同步与付费。
2. `PreToolUse` 2C（在拿到干净的 Dogfood 数据之前）。
3. MEM-COEXIST Part C。
4. 进一步扩展宿主覆盖面（建议冻结）。
5. 大文件拆分重构（不阻塞功能，择机进行）。

---

## 五、需要三方综合讨论的分歧/开放问题

1. **双写快照是否保留**：AC SQLite 已是事实源，`HANDOFF.md`、`TASKS.md`、`PROJECT_INDEX.md` 还要不要继续进 Git？保留的好处是公开可读、新会话不依赖 `ac`；代价是 47% 的提交都在做同步，而且快照必然过期（M-02、M-03）。可选方向：只在发版时导出、改为本地生成，或者干脆删掉。
2. **发版门禁强度**：单人项目是否应该把付费的外部真模型 `four-cell --strict` 作为强制发布门禁？如果是强制的，现在已经卡住了 32 个提交；如果降为可选，`DEC-07` 就缺少可测的落地手段。
3. **宿主覆盖面与“Verified”口径**：8 个宿主的全局自动写入要不要收缩回裁决的 4 个？“Verified”是一次签收终身有效，还是随宿主版本过期？这关系到安全面、维护成本和首分钟体验之间的取舍。
4. **Dogfood 与自我验证的有效性**：要不要以固定版本的构建重启 `DOGFOOD-14D`？AC 用正在开发中的自己来验收自己（循环信任），是否需要一个外部固定版本作为“验收器”？
5. **`PROC-01` 触发条件**：哪些变更类别必须做双盲审计（比如任何宿主全局配置写入、Hook 输出语义变化、Schema 改动），哪些可以只跑测试？这样可以避免前期 5–6 轮审计、后期零审计的落差。

---

## 附：本次实测结果

测试在仓库外的隔离临时目录中运行，跑完已删除该目录。

| 检查项 | 结果 |
|---|---|
| `npm run typecheck` | PASS |
| `npm test`（清理 XDG 环境变量后） | **168/168 PASS**（20 suites） |
| `npm test`（隔离 HOME，保留外部 `XDG_CONFIG_HOME`） | 165/168：`v151-setup-auto-native` 失败 3 项，原因是环境不封闭（见 M-08） |
| `npm run evals` | **6/6 PASS**；`CACHE_PREFIX_STABILITY` 100%；`ac prime` 节省 19.2% |
| `node evals/agent-bench/self-test.mjs` | **FAIL**：S15 哨兵 `self-test.mjs:1277`（见 B-01） |
| `node --test evals/dogfood-self-test.mjs` | 7/8：缺少被 gitignore 的 `.omp/extensions/dogfood.js`（见 H-04） |
| `ac doctor --json` | 0 error / 1 warn（`DOC-05` 投影过期） |
| MCP 工具数 / Schema | 7 / v8 |
| 3-OS CI 在最新提交上的状态 | UNVERIFIED（未联网查询） |

---

## 六、四方综合交叉讨论与最终裁决（2026-12-21）

### 6.1 采集时间差与裁决前实测复核基线

四份独立只读报告均以 `main@5297029`（含根提交 `e44b734` 共 102 commits / 10 tags `v1.0.0`–`v1.4.1`）为代码基线，但在本地运行态观测窗口上存在一次真实的设备更替分界：

- **2026-12-20 窗口（DeepSeek / OpenAI / Claude）**：采集于旧开发机，当时本地 AC SQLite 含 8 条任务（V16-M3/M4 为 `done`、4 项 P2 基线为 `a2c65a8`），`ac doctor` 报 1 条 `DOC-05` 投影过期告警。
- **2026-12-21 窗口（GLM 正文 + 附录 B）**：采集于旧机遗失后的新设备；正文实证了“换机后未异地同步的本地 SQLite 全量归零”灾备缺口，附录 B 记录了并行会话按正确顺序完成状态重建（6 项任务 + 3 条人工 TTY 晋升 L1）后的变化。

在撰写本最终裁决前，对当前工作树与重建后 AC 运行态执行了独立实测核验：

| 核验项 | 2026-12-21 实测结果 | 对应报告结论核实 |
| :--- | :--- | :--- |
| `ac doctor --json` | `0 errors / 0 warnings / 0 info`（`ok: true`） | 重建并刷新投影后 `DOC-05` 已消除 |
| `ac memory lint` | `checked=3, findings=0 (error=0, warn=0, info=0)` | 回答 GLM 附录 B 遗留核查：3 条新录入 L1 锚点均有效 |
| `node evals/agent-bench/self-test.mjs` | **FAIL（exit 1）**，`self-test.mjs:1277`（期望 `suppressOutput===true`，实际 `undefined`） | **100% 坐实 Claude B-01**：V16-M4（`src/adapters/claude-code.ts:122-135`）与 S15 哨兵断言冲突，且未入 CI |
| `node --test evals/dogfood-self-test.mjs` | 本机 `8/8 PASS`，但 `evals/dogfood-self-test.mjs:11` 确引用被 `.gitignore` 忽略的 `.omp/extensions/dogfood.js` | **坐实 Claude H-04**：洁净克隆下会 7/8 失败 |
| `src/adapters/host-native-mcp.ts:17-36` | `NATIVE_GLOBAL_MCP_HOSTS` 实含 **8** 个宿主（`codex-cli`/`opencode`/`antigravity`/`pi` + `claude-code`/`gemini-cli`/`github-copilot`/`grok-build`） | **坐实 Claude H-03 / DeepSeek H-05**：v1.5.1 Round-5 PASS（`9fc129f`）后新增 4 宿主未补审 |
| 当前 SQLite 4 项 P2 任务基线 | 均 `ready`（`rev=1`），`baselineGitHeadSha=null` | OpenAI H-02 的旧库 `a2c65a8` 冲突在新库已不复存在，但“长寿命 ready 任务基线过期”预检建议仍有效 |
| 四份原文隐私/路径脱敏扫描 | 0 命中（无绝对本机路径、用户名或凭据） | 符合仓库评审归档红线 |

---

### 6.2 四方高共识项（按优先级归并）

1. **工程底座扎实、减法方向正确（4/4 共识）**：单包模块化、`node:sqlite` WAL、MCP 7 工具上限、Schema v8 零破坏演进及前期减法（取消默认 7 文档、`ac onboard`、`ac export-docs`、第 8 MCP 工具、后台 LLM Observer、时间自动遗忘，挂起 `AC-014`）均获四方认可，无架构级推倒重来 Blocker。
2. **真回归阻断与 CI 覆盖缺口（实测确认，P0）**：`evals/agent-bench/self-test.mjs:1277` 在 `HEAD` 实测失败（Claude B-01），`evals/dogfood-self-test.mjs` 强依赖被忽略文件（Claude H-04），`test/v151-setup-auto-native.test.ts` 受外部 `XDG_CONFIG_HOME` 污染（Claude M-08），且两项自检均未接入 `.github/workflows/ci.yml` 与 `prepublishOnly`（四方均指出 CI 覆面缺口）。
3. **版本身份混用与未发布积压（4/4 共识，P0）**：`package.json` 与 `ac --version` 仍报 `1.4.1`，却承载 `v1.4.1..HEAD` 32 笔提交（含 v1.5 / v1.5.1 / v1.6），且本地开发态通过符号链接直接运行仓库 `dist/`，导致发布态、候选态与 Dogfooding 基线归因失真（DeepSeek B-02、OpenAI H-01、Claude H-02、GLM H-01/H-07）。
4. **审计覆盖断裂与裁决纪律弱化（4/4 共识，P0/P1）**：v1.5.1 Round-5 PASS（`9fc129f`）之后提交的全局宿主 MCP 写入扩展（`833c0e2`/`baf3bc1`/`9ef4ad6`，4→8 宿主）及 V16-M3/M4（`35b283e`/`1539312`）均无对应 `PROC-01` 独立审计归档；V16-M3/M4 反转了 2026-12-16 锁定的“延期等待真实使用证据”顺序且未补记解禁原因（DeepSeek B-01/H-05、GLM H-02/H-05、Claude H-03、OpenAI M-06）。
5. **灾备恢复闭环与安全边界声明滞后（4/4 共识，P0/P1）**：旧机遗失事件直接验证了风险登记 P0——仅有同机 `ac backup` 不等价于可恢复灾备，缺少 `ac restore`（B2）与恢复演练，且历史 `ac verify` 证据从未通过 `ac provenance trailer` 投影到 Git（0/102）；`SECURITY.md` 自 `2026-12-09`（`5df0c2a`）起未更新，未覆盖宿主外部 CLI 执行、全局配置写入与备份文件权限边界（GLM B-01/H-06/H-07、OpenAI H-05/H-06、DeepSeek M-01、Claude M-07）。
6. **账本与专题文档多处漂移（4/4 共识，P1）**：`TASKS.md` 未勾选已合入的 V16-M3/M4、4 项 P2 仍整项标 `ready` 却已交付大量代码、残留幻影项 `ac export-docs` 与不存在的 `docs/archive/tasks-archive.md`；`HANDOFF.md` 滞后于 push 与新机重建状态；`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md` 仍残留已被 12-16 否决的旧要求；双语 `README` / `CAPABILITIES` 仍停留在 v1.4.1。
7. **进入阶段性功能冻结期（4/4 共识，P1）**：12 天 102 提交、源码约 39.6k 行、单文件超千行达 13 个，交付速度已明显快于真实使用验证与维护消化速度；下一阶段应冻结新功能扩张，优先清债、补审、发版与跑实 `DOGFOOD-14D`。

---

### 6.3 主要分歧与最终拍板裁决

| 分歧议题 | 四方观点分布 | 最终裁决 | 依据与边界 |
| :--- | :--- | :--- | :--- |
| **1. V16-M3/M4 提前落地：保留还是回退？** | DeepSeek 列出“补解禁+补审”或“移出 main”双选；GLM/Claude/OpenAI 均指出缺审与基线污染，但未发现必须回滚的架构毁损。 | **保留在 `main`，立即冻结后续引擎扩张；在此正式补记解禁说明，并在发版前补一次定向 `PROC-01` 独立审计。** | 168/168 单测与 `ac memory lint` 实测可用，回退会制造无谓历史震荡；通过补审 + 修复 `B-01` 收口风险。 |
| **2. 下一次发版策略与真模型 `four-cell --strict` 门禁** | DeepSeek/OpenAI 倾向统一候选发布并先清债；GLM/Claude 指出付费真模型硬门禁已导致 32 提交积压 5 天，建议明确是按预算跑完还是显式降级为质量信号。 | **冻结新功能、统一切出单一候选版本发版；`four-cell --strict` 不再无期限硬阻断发版，改为发版前按预算择机执行，或显式降级为“非阻断质量信号”并在发布说明中诚实披露。** | 既避免安全能力（`ac backup`/无损 `setup`）继续滞留未发版，又严守 `DEC-07` 与诚实披露原则（未跑则标未跑，绝不伪造通过）。 |
| **3. 4→8 全局 MCP 宿主写入面** | Claude 建议补定向审计或缩回首批 4 宿主；DeepSeek/OpenAI 指出安全面与兼容维护成本显著扩大。 | **暂不删除已实现宿主，但全量纳入发版前定向 `PROC-01` 审计；冻结继续新增宿主；文档将“已实机签收”与“仅代码/单测覆盖”分级标注。** | 保留已有工程成果的同时封堵无审全局写入风险，控制后续维护复杂度。 |
| **4. SQLite 唯一事实源 vs 换机灾备与证据幸存** | GLM 主张补齐 `ac restore`、异地备份与 Git provenance 投影；OpenAI 建议近期先交离线恢复手册 + 演练、长期做受控 `restore`；四方一致维护 `DEC-02` 不做反向导入。 | **坚守 `DEC-02`（Markdown 不反向授信）；分两步补齐灾备：发版前补齐离线恢复手册与异地备份说明，后续推进 `B2` 受控 `ac restore` 与 `ac doctor` 备份检查；重要任务提交逐步启用 `ac provenance trailer`。** | 不破坏单向信任边界，解决单机丢库后的恢复与验证证据可追溯问题。 |
| **5. 根级快照文档（`HANDOFF.md` / `TASKS.md`）与 `PROC-01` 强度** | Claude/DeepSeek 指出人工双写占大量提交且必漂移，建议降为里程碑快照或指针；GLM/Claude/OpenAI 建议 `PROC-01` 按风险分级，且原文必须入仓脱敏归档。 | **`HANDOFF.md` / `TASKS.md` 维持阶段性/里程碑人类快照定位（不强制日常每次微调双写），实时状态唯一以 AC SQLite 为准；`PROC-01` 按风险分级（安全写入/Hook 语义/Schema 变更必审），独立评审原文统一脱敏归档入 `docs/reviews/`。** | 消除约 40%+ 的纯同步噪音，同时杜绝审计原文“空心化”存仓外丢失问题。 |

---

### 6.4 最终确认的行动清单与优先级

#### Phase A：本轮立即执行（归档、对账与本地提交）
- [x] **A1**：将 DeepSeek / GLM / OpenAI / Claude 四份脱敏独立审查原文原样归档至本卡（第二至五节）并完成第六节联合裁决。
- [x] **A2**：对账更新 `HANDOFF.md` 与 `TASKS.md`（勾选 V16-M3/M4、拆分 4 项 P2 已交付与剩余项、清除 `ac export-docs` 幻影项与不存在的归档死链、统一 Node ≥24 与 `2026-12-21` 重建状态）。
- [x] **A3**：更新 AC 交接、刷新 `.agentcarry/PROJECT_INDEX.md`、自检 `ac doctor` / `ac memory lint` 后，按用户授权执行一次性本地 `git commit`（不含 `git push`）。

#### Phase B：下一次正式发版前必做（功能冻结期清债）
- [ ] **B1（Blocker 修复）**：修复 `evals/agent-bench/self-test.mjs:1277`（S15 哨兵对齐 V16-M4 含 manifest 未绑定 worktree 的可见 `systemMessage` 语义，并补无 manifest 仍 `suppressOutput: true` 负向用例）。
- [ ] **B2（测试封闭与 CI 加固）**：解耦 `evals/dogfood-self-test.mjs` 对被忽略 `.omp/extensions/dogfood.js` 的强依赖；在 `test/v151-setup-auto-native.test.ts` 中显式清理 `XDG_CONFIG_HOME` 环境变量；将 `evals/agent-bench/self-test.mjs` 与 `evals/dogfood-self-test.mjs` 纳入 `.github/workflows/ci.yml` 与 `prepublishOnly`。
- [ ] **B3（定向 `PROC-01` 补审）**：对 `9fc129f..HEAD` 的高风险路径（`src/adapters/host-native-mcp.ts`、`src/adapters/setup*.ts`、`src/adapters/claude-code.ts`、`src/mcp/server.ts` Standby 及 V16-M3/M4 核心改动）完成独立代码复审并原文归档。
- [ ] **B4（安全与恢复文档）**：更新 `SECURITY.md` 威胁模型（覆盖宿主外部 CLI 执行、全局配置写入、备份文件权限与同机边界），并补充经演练的离线恢复手册。
- [ ] **B5（文档与能力矩阵对齐）**：为 `docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md` 补齐 12-16 裁决 `superseded` 标注；同步更新双语 `README` / `CAPABILITIES`（新命令、测试数、宿主分级 `Verified` 矩阵与签收日期/版本）。
- [ ] **B6（版本身份与发布门禁）**：切分明确候选/正式版本号（结束 `1.4.1` 身份混用），重取 `staticPrefixSha256`，经推送后核验 3-OS CI 全绿；按预算执行 `four-cell --strict` 或按质量信号口径在发布说明中诚实标注后授权发版。

#### Phase C：Dogfooding 期间及之后推进
- [ ] **C1**：跑完重置后的 `DOGFOOD-14D`（`2026-12-21..2027-01-03`，due `2027-01-04`），将 `d14.mjs` 纳入受控路径或固化 SHA-256，并在后续采集项补充 `acVersion` / 构建摘要；建议将 `~/.agentcarry/backups/` 定期异地同步。
- [ ] **C2**：落地 `B2` 受控 `ac restore`（维护锁 + 恢复前快照 + 失败回退 + TTY 确认）及真实恢复演练；推进 `UPGRADE-REGRESSION-01` 双路径回归与大型仓库性能基线；在 `ac task claim` 前增加过期受保护路径基线提示。
- [ ] **C3**：重要任务提交启用 `ac provenance trailer`；择机拆分超千行热点模块（`memory-repo.ts`、`setup.ts`、`task-repo.ts`、`compiler.ts`），并为 `ac doctor/stats --json` 评估路径脱敏选项。

#### Phase D：继续挂起 / 明确不做
- `AC-014`（AgentCarry Pro E2EE 云同步与支付）：维持 `suspended`，满足既定唤醒条件前不启动。
- `PreToolUse` Hook `2C`、`MEM-COEXIST` Part C 外部记忆导入：待干净 Dogfooding 数据后再评估。
- 已否决项（默认 7 文档脚手架、`ac onboard`、`ac export-docs`、默认 `ac doctor` 文档门禁、第 8 MCP 工具、后台 LLM Observer、时间衰减自动淘汰、投影反向导入）与继续扩充新宿主列表：保持冻结/不做。
