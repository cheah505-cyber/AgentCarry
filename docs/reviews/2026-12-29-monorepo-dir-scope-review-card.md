# 多视角独立审查任务卡：Monorepo 目录级作用域隔离、子包 Lockfile 与 Sparse-Checkout 边界设计（`ADOPTION-RISK-P1-P3` 阶段 2）

> **适用说明**：本任务卡供独立外部审查模型（如 GPT / Kimi 等）执行**只读、双盲、多视角独立审查**。内容基于当前仓库真实源码事实，**刻意不含提案倾向或预设结论，完全脱敏且不含本机路径或凭据**。

---

你现在是一名独立的外部首席架构师、安全红队评审专家与大型 Monorepo 工程化专家，受邀对开源本地优先 AI Agent 连续性与治理引擎 **AgentCarry (`ac`)** 的下一阶段核心架构议题——**Monorepo 目录级作用域隔离、子包 lockfile 覆盖与 sparse-checkout 验证边界**——进行**只读、多视角独立设计审查**。

## 一、背景与当前仓库事实基线

- **当前版本与提交基线**：`main@77e9a21`（在 `v1.6.2` `9e41803` 之上刚落地大仓底座加固：`PERF-SCALE-01` R4 Batch A1–A3，297/297 单测 + evals + eval-gates 全绿，尚未发版）。
- **前置底座现状（已落地）**：
  - 合并 `git ls-files -v --stage -z` 纯 `Buffer` 游标扫描（`128 MiB`）、64 KiB 钉扎 fd 流式文件哈希 `hashRegularFileUnderRoot`、干净树 lockfile/config 哈希上限 `32 MiB`、`ac prime --changed` 单次 `git status` 反向投影与 reflog `16 MiB / 350 ms` 子预算已合入。
- **请直接对照以下仓库磁盘源码核实每一条架构前提，切勿轻信转述**：
  - 治理与红线：`AGENTS.md`、`PROJECT_SUMMARY.md`、`SECURITY.md`、`TASKS.md`、`docs/ac-adoption-risk-register.md`
  - 作用域绑定与清单校验：`src/core/scope/git-scope.ts`（`deriveScopeId` L288–L307、`resolveGitContext` L225–L280）、`src/core/scope/manifest.ts`（`ALLOWED_MANIFEST_KEYS` L40–L47、`assertNoNestedManifestAmbiguity` L471–L496）、`src/core/scope/init.ts`（`resolveBoundScope` L635–L735）
  - 数据库 Schema 与备份兼容：`src/core/db/migrations.ts`（`SCHEMA_VERSION = 10` L21、`scopes` 表定义与唯一键 L59–L74）、`src/core/backup/restore.ts`（`RESTORE_SCHEMA_TOO_NEW` L729–L734、L1322–L1327）
  - 路径级 L2 规则匹配：`src/core/memory/path-glob.ts`（`compilePathGlob`、`matchPathGlob` L143–L310）
  - 验证快照、受保护路径与锁文件：`src/core/verify/policy.ts`（`PROTECTED_BASENAMES`、`PROTECTED_PATH_RES`、`isProtectedTestOrConfigPath` L552–L615）、`src/core/verify/verifier.ts`（`ECOSYSTEM_LOCKFILE_PATHS` L57–L73、`parseLsFilesVerboseStageZ`、`readEcosystemLockDigests` L486–L500、`computeWorktreeContentSnapshot`）
  - MCP 安全隔离边界：`src/mcp/server.ts`（`FORBIDDEN_MCP_ARG_KEYS` L69–L77、L448–L457，7 工具上限）
  - 上一轮交叉裁决记录：`docs/reviews/2026-12-29-perf-scale-and-monorepo-sequencing-decision-card.md`

### 当前代码对 Monorepo 的客观现状（待核实）
1. **作用域粒度**：`deriveScopeId` 仅绑定 `(projectId, cloneInstanceId, worktreeInstanceId, cloneRootPath, worktreePath, gitRef)`，同一 Git worktree 与分支下所有子目录共享唯一的 `scope_id`（同一任务队列、唯一活跃 Handoff、唯一 Recovery Checkpoint）。
2. **清单与兼容性**：`ALLOWED_MANIFEST_KEYS` 固定 6 键（含 `verify_input_paths`、`verify_runtime_probes`），未知键会触发旧版 `ac` 客户端抛 `UNKNOWN_MANIFEST_KEY`；`assertNoNestedManifestAmbiguity` 拒绝 `cwd` 到 `worktreePath` 路径上存在任何嵌套 `.agentcarry/project.toml`。
3. **备份/恢复版本兼容**：`restore.ts` 对高于自身 `SCHEMA_VERSION`（当前 `10`）的备份抛 `RESTORE_SCHEMA_TOO_NEW`。
4. **L2 规则与受保护路径**：L2 记忆已支持按 `path_globs` 过滤分发；`PROTECTED_BASENAMES` 与 `PROTECTED_PATH_RES` 已覆盖根及子目录的配置文件（如 `packages/*/package.json`、`packages/*/tsconfig.json` 等）。
5. **Lockfile 摘要覆盖**：`ECOSYSTEM_LOCKFILE_PATHS` 仅自动检查 worktree 根目录的 lockfile；子包目录内的 lockfile 不会自动哈希，需通过 `verify_input_paths` 显式声明。
6. **Sparse-Checkout 边界**：`parseLsFilesVerboseStageZ` 对所有 `S`（`skip-worktree`）与小写标记严格 fail-closed，因此含 `skip-worktree` 标志的 sparse-checkout 工作树目前无法通过 `ac verify`（`ac prime` 与 `ac memory lint` 可正常只读运行）。
7. **MCP 参数禁令**：`FORBIDDEN_MCP_ARG_KEYS` 禁止模型传入 `project_id`/`scope_id`/`cwd`/`home`，所有作用域绑定均在服务端按进程工作目录确定。

---

## 二、待评审方案空间（中立等权列举，不预设倾向）

### 维度 1：Monorepo 目录级作用域模型（`M0`–`M4`）

| 方案 | 概要（中性陈述） |
| :--- | :--- |
| **`M0`（维持单 worktree scope，不引入目录级 scope）** | 保持 `scope_id`、Schema v10、6 键 manifest 与全仓验证契约不变；Monorepo 依靠既有 L2 `path_globs`、多 worktree 分支、以及 `verify_input_paths` 声明子包输入来运作，仅补齐文档与最佳实践剧本。 |
| **`M1`（同一项目内新增显式子目录/包级 scope 维度）** | 保留根 `.agentcarry/project.toml` 单一 `project_id`，在 `scopes` 表与 `deriveScopeId` 中引入可选目录/子包维度（如绑定已注册的包路径或稳定包身份），使各子包拥有独立的任务队列、Handoff 与 Checkpoint，同时共享项目级 L1/L2 记忆。 |
| **`M2`（显式允许嵌套 `.agentcarry/project.toml` 独立项目）** | 放宽或重构 `assertNoNestedManifestAmbiguity`，允许在显式声明机制下为 Monorepo 子目录初始化独立的 `.agentcarry/project.toml` 与独立 `project_id` / `state.db`，按最近祖先清单绑定。 |
| **`M3`（单 scope 存储 + 轻量路径前缀/包过滤视图）** | 不改变 `scope_id`、Schema 唯一键与全仓验证语义；仅在任务元数据与 `ac prime` / `ac task list` 上提供可选的路径前缀或子包标签过滤，减少同一分支多目录并发时的视觉干扰。 |
| **`M4`（目录级局部 `verify` 证据闭包）** | 独立讨论验证证据边界：在子包内执行 `ac verify` 时，是否允许仅绑定“目标子包目录 + 显式共享根配置闭包”的局部 `contentTreeDigest`，或必须维持全工作树 `contentTreeDigest`。 |

### 维度 2：子包 Lockfile 与跨包依赖覆盖（`L1`–`L3`）

| 方案 | 概要（中性陈述） |
| :--- | :--- |
| **`L1`（继续使用既有 `verify_input_paths` 显式声明）** | 不新增自动发现逻辑，由维护者在根 `.agentcarry/project.toml` 的 `verify_input_paths` 中显式列出需要纳入哈希的子包 lockfile 或共享配置。 |
| **`L2`（从当前子目录向上回溯至根的确定性 lockfile 发现）** | 仅沿 `cwd` 所在目录逐级向上至 `worktreePath` 检查固定白名单 lockfile，自动纳入摘要（不递归扫描无关兄弟子包）。 |
| **`L3`（解析工作区清单自动发现依赖图）** | 解析 `pnpm-workspace.yaml`、`package.json#workspaces`、`Cargo.toml`、`go.work` 等生态文件，自动计算当前子包及其内部 workspace 依赖的 lockfile 与配置文件闭包。 |

### 维度 3：Monorepo `sparse-checkout` 与 `skip-worktree`（`SP1`–`SP3`）

| 方案 | 概要（中性陈述） |
| :--- | :--- |
| **`SP1`（维持现行 fail-closed 边界）** | `ac verify` 继续拒绝任何 `S`（`skip-worktree`）索引标志；在文档中明确 sparse-checkout 仅支持只读 `ac prime` / `ac memory lint`。 |
| **`SP2`（严格 cone 模式有条件豁免）** | 仅当 Git 确认 `core.sparseCheckoutCone=true`、读取 `.git/info/sparse-checkout` 规则并纳入 `contentTreeDigest`、且验证所有带 `S` 的路径均位于 cone 之外且磁盘上不存在对应文件/软链时，允许 `ac verify`。 |
| **`SP3`（强制经 `--isolated-worktree` 全量检出验收）** | 保持工作树本地 `S` 拒绝不变，但为 sparse-checkout 仓提供或要求经 `--isolated-worktree` 在全量检出的临时 worktree 中执行 `ac verify`。 |

---

## 三、审查纪律与不可违反红线

1. **严格独立与反从众**：不要迁就上述方案编号或切分方式；如存在更优组合或未列出的方案（请记为 `M5+` / `L4+` / `SP4+`），请直接提出。
2. **证据优先**：每一项架构冲突、安全绕过、兼容破坏或运维隐患须附精确 `file:line` 锚点与触发条件；若为推断请显式标明。
3. **严格只读**：本次审查仅输出评估意见，不修改任何仓库文件、Git 状态或本地 SQLite 状态。
4. **必须逐项校验既定红线**：
   - **`DEC-03`**：核心业务表保留稳定 ID、作用域（`workspace_id`/`project_id`/`scope_id`）、`revision`、事件格式版本与 `content_hash`，操作者与来源同事务落 `audit_events`；
   - **`DEC-04`**：安全边界由代码强制，禁暴露 `project_id`/`scope_id` 跨项目/跨作用域模型参数切换（`NO-03`），非交互禁自提权，读路径（`ac prime`/`search`）零写入零临时文件；
   - **`DEC-06`**：`ac prime` `staticPrefixSha256` 逐字节稳定、`.agentcarry/project.toml` 对旧客户端零破坏性新键（或明确兼容/迁移窗口）、MCP 严格 7 工具上限、零万能外部格式解析器与重型基础设施；
   - **`DEC-07`**：质量零退化硬前提（不得为 Monorepo 便利削弱防篡改严格度、验证证据可靠性或跨包变更检测能力）。

---

## 四、请从以下 5 个独立视角深审

1. **视角 A — 安全红队与隔离边界（Security & Tamper Red-Team）**
   - 重点构造攻击链：嵌套 manifest 劫持（`M2`）、子目录改名/移动导致的 scope 孤儿或身份碰撞（`M1`）、通过编辑子包外共享根配置（如根 `tsconfig.base.json`、`vitest.workspace.ts`、共享工具库 `packages/shared/`）稀释子包验收语义（`M4`）、sparse-checkout cone 外落地未跟踪文件或篡改 `.git/info/sparse-checkout`（`SP2`）、以及 MCP 服务端绑定 `cwd` 后在 Monorepo 内跨子包操作时的越权/静默切换风险。
2. **视角 B — 数据模型、Schema 迁移与向后兼容（Data Model & Compatibility）**
   - 逐项核查各方案对 `SCHEMA_VERSION`（当前 `10`）、`scopes` 表唯一键、`ac backup` / `ac restore`（`RESTORE_SCHEMA_TOO_NEW`）、`ALLOWED_MANIFEST_KEYS` 6 键（旧二进制 `UNKNOWN_MANIFEST_KEY`）、`staticPrefixSha256`、`contentTreeDigest` 与 `provenance` 的冲击。
3. **视角 C — 真实 Monorepo 开发者与多 Agent UX（Monorepo UX & Workflow）**
   - 对比真实 Monorepo 工作流（如根终端启动 Claude Code / Codex / Cursor、IDE 打开仓库根目录但同时修改 `packages/a` 与 `packages/shared`、跨包重构 PR、以及单仓单 Agent vs 多 worktree 并行 Agent），评估哪些模型真正减少串味与摩擦，哪些模型反而引入频繁切换 `cwd`/scope 迷失/跨包任务无法表达的新痛点。
4. **视角 D — 生态克制与跨语言工程复杂度（Anti-Bloat & Ecosystem Neutrality）**
   - 结合 `AGENTS.md` “禁引入万能外部格式解析器”原则，评估 `L1` / `L2` / `L3` 在 JS/TS（npm/pnpm/yarn/bun）、Rust（Cargo workspace）、Go（`go.work`）、Python（uv/poetry）及混合语言 Monorepo 中的维护面与误判风险。
5. **视角 E — 版本演进与阶段切分（Sequencing & Delivery）**
   - 评估在当前单人本地优先定位下，Monorepo 能力应以最小零破坏演进落地，还是拆分为多版本渐进交付，并明确每一阶段的准入门槛（例如是否需要真实 Monorepo 痛点样本驱动）。

---

## 五、开放问题 Q1–Q8（请逐项明确裁决，不得和稀泥）

- **Q1（目录作用域模型）**：在 `M0` / `M1` / `M2` / `M3`（或新方案 `M5+`）之间选哪一个（或组合）？为什么？
- **Q2（跨包修改与目录外受保护路径）**：在 Monorepo 中，一个任务同时改了 `packages/app-a/` 和共享库 `packages/shared/` 或根 `package.json` 时，作用域归属、受保护路径检查和 `ac verify` 应如何工作？
- **Q3（`M4` 验证证据闭合范围）**：子包验收的 `contentTreeDigest` 应维持全工作树绑定，还是允许局部目录闭包？若允许局部闭包，如何防止通过修改目录外文件稀释验收？
- **Q4（`project.toml` 6 键与 Schema v10 兼容红线）**：若方案需要新增配置或数据库列，如何与 `DEC-06`（不破坏旧客户端 `ALLOWED_MANIFEST_KEYS` 与 `restore.ts`）协调？是否存在零 Schema 变更、零 manifest 新键的足够好方案？
- **Q5（子包目录重命名/移动与 `scope_id` 稳定性）**：如果目录路径进入 `scope_id` 或任务归属，目录重构（`git mv packages/a packages/b`）后历史任务、Handoff、验证证据和 `provenance` 如何处理？
- **Q6（MCP 7 工具与 `cwd` 绑定）**：IDE / CLI 宿主通常在 Monorepo **根目录**启动唯一一个 `ac mcp` 进程，且 `FORBIDDEN_MCP_ARG_KEYS` 禁传 `cwd`/`scope_id`。若采用子目录 scope，MCP 通道该如何工作而不触犯 `DEC-04`/`NO-03`/`DEC-06`？
- **Q7（子包 Lockfile 策略）**：在 `L1` / `L2` / `L3`（或 `L4+`）之间选哪一个？是否会改变既有仓库的 `contentTreeDigest`？
- **Q8（Sparse-Checkout 策略）**：在 `SP1` / `SP2` / `SP3` 之间选哪一个？若选 `SP2`，需要满足哪些不可绕过的安全不变量？

---

## 六、强制输出格式

请严格按以下 6 部分输出，结论先行、简洁犀利：

1. **总体裁决摘要**（≤8 行：你独立选出的 `M*` + `L*` + `SP*` 组合、明确否决项及核心依据）
2. **备选方案独立评估矩阵**（表格：`方案 | 独立结论(采纳/有条件采纳/延后/否决) | 核心收益 | 最致命风险或硬伤 | 前置条件`）
3. **五视角关键发现清单**（表格：`严重度(Must-Fix/Should-Fix/Risk) | 视角 | 涉及方案 | 具体问题/攻击链与 file:line 锚点 | 最小必要防线`）
4. **开放问题 Q1–Q8 逐项裁决**（逐条给出明确结论 + 一句话依据）
5. **分期落地路线与否决项（Do / Don't）**（明确最小首期范围、延后项与绝不能做的事项）
6. **最小可复现验收标准（DoD）**（针对所选方案列出正面兼容性、红队负面/越界测试与跨宿主/MCP 验证门槛）
