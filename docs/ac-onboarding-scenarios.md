# AC 接入场景：大型项目中途接入与新项目从零部署

> **状态标注（`superseded` 部分条款 · 2026-12-16 裁决 / 2026-12-22 B5 收口）**：
> 本文保留为历史场景分析与未落地风险参考；其中关于 **默认 7 个根级文档脚手架、`ac onboard`、`ac export-docs`、`ac doctor` 默认缺文档门禁** 的产品方向已在 2026-12-16 三方交叉裁决（`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §6，`NO-06`）中正式 **`superseded`（否决）**。
> 当前标准默认接入路径为：`.agentcarry/project.toml` + 轻量 `AGENTS.md` 桥接 + `ac setup [--apply] [--global]`（7 个已审计自动写入宿主 + `grok-build` 仅探测），以及 `ac backup` / `ac backup verify` + 离线恢复手册（[docs/offline-backup-restore.md](offline-backup-restore.md)）。
>
> 这是 AgentCarry（AC）产品需要解决的核心采用问题，不是要求用户先成为 AC 专家后再手工拼流程。两个场景都必须做到：可预览、可回滚、不破坏既有工程、不静默改全局配置、不伪造完成或批准证据。

## 场景 A：大型项目正在开发中，中途接入 AC

**目标**：在已有代码、CI、Issue、文档、团队约定和未提交改动并存的情况下，低风险建立 AC 的项目级连续性、任务验收和交接；不要求重写历史，不强制迁移全部文档，不停止现有开发。

**推荐接入流程**：

1. **预检与范围确认（先只读）**
   - 在目标 clone/worktree 运行只读盘点：Git 状态/分支/未提交改动、已有 `AGENTS.md`/README/CI/测试命令/发版规则、敏感文件与受保护配置。
   - 明确本次接入的范围：哪个仓库、worktree、分支、AGENTS 入口和负责人；跨仓库/多工作树不要复制 `project_id` 或状态库。
   - 先回答“哪些现有系统继续做事实源”：Issue 跟踪器、CI、设计文档、既有记忆文件分别由谁负责；AC 只接管明确范围内的任务、交接和验证证据。

2. **保护现状，建立干净基线**
   - 不丢弃用户未提交改动：在用户授权下把待保留工作放入明确基线提交或临时 worktree；不要用 `git reset`/覆盖操作清理现场。
   - 在选定范围执行 `ac init --slug <项目名>`，确认 `.agentcarry/project.toml` 被正确绑定。
   - 执行 `ac setup` 时先看计划再决定是否 `--apply`；检查 AGENTS 变更、全局宿主配置绝不静默写入。新增 `.agentcarry/` 与入口改动应作为独立基线提交，并说明它为何先于 `ac verify` 发生。

3. **盘点并收敛现有文档**
   - 列出现有规范/接手文档，选定唯一权威路径：根级 `AGENTS.md`、`PROJECT_SUMMARY.md`、`HANDOFF.md`、`TASKS.md`、`INDEX.md`、`SECURITY.md`；旧文档保留为链接或归档，标记只读，禁止根目录与 `docs/` 双写副本。
   - 把长期稳定事实写入项目地图，把当前状态写入 AC 任务/交接；不把原 Issue/README 中的未核验文字直接当作已验证事实。
   - 现有任务只迁入活跃且值得验收的部分；可在 `adr_ref` 关联原 Issue/PR 编号，先保留原跟踪器，不声称自动双向同步。

4. **接入真实验收命令**
   - 从项目已有测试/检查中选最小可靠命令，如 `npm test`、`pytest`、构建检查；把受保护测试/配置先提交干净。
   - 首任务只做“接入基线 + 一次真实小任务 + 文档/状态检查”，不要同时做大规模重构和规则清理。
   - 人工在 TTY 中批准验收政策；执行 `ac verify`、`ac task done`，再 `ac handoff save`、`ac export-index`、`ac doctor`。
   - 文档检查（必需入口、断链、占位符、越时状态）必须进入验收或收口清单；`ac doctor` 通过不等于文档交付合格。

5. **渐进启用宿主能力**
   - 先以 `ac prime`、手工 task/verify、`AGENTS.md` 桥接运行一个完整周期；再经用户授权评估 `ac mcp`、宿主 Hooks、Team/多 worktree 可见性。
   - 每启用一项能力记录“已配置/已实测/不支持/待授权”，不把产品文档能力等同于当前项目已启用。
   - 保留退出路径：移除项目级 `.agentcarry` 与 AGENTS 接入即可停止使用，不修改宿主源码、不把 AC 状态作为唯一业务数据。

**验收标准**：首个真实任务在干净基线上通过验收并有可追溯证据；根级文档与 AC 快照一致；未提交改动有明确去向；无凭据/真实会话 ID 进入 Git；`ac doctor` 与项目文档门禁通过；回滚步骤可执行。

## 场景 B：用户创建新项目，从第一步部署 AC

**目标**：用户从空目录开始，不需要记忆全部文件与命令，就能得到结构一致、事实源清晰、可验证、可继续演进的 AC 项目。

1. 创建 Git 仓库与首个提交前目录结构：`git init -b main`，建立 `.gitignore`（忽略 AC `state/`、SQLite、`.env`、锁和敏感文件）。
2. 初始化绑定：`ac init --slug <项目名>`，再 `ac setup` 查看计划；确认后 `ac setup --apply`，保留用户已有 `AGENTS.md` 内容（如存在）。
3. 生成/补齐项目入口：`AGENTS.md`（入口与授权红线）、`README.md`、`PROJECT_SUMMARY.md`、`INDEX.md`、`HANDOFF.md`、`TASKS.md`、`SECURITY.md`；docs/ 只放专题、不留根级重复副本。
4. 在首次会话运行 `ac prime --changed` / `ac doctor`，确认项目、scope、分支与空任务/交接状态。
5. 做一次干净的初始化提交（包括 `.agentcarry/project.toml` 和受保护配置）；建立第一个 bootstrap 任务，验收命令至少包含项目真实测试与文档检查。
6. 人工 TTY 批准验收政策，运行 `ac verify`、`ac task done`，再 `ac handoff save` 与 `ac export-index`；确认 `ac doctor` 无警告。
7. 之后每个任务按 `ac prime` → `ac task add/claim` → 实现 → 同步文档 →（受保护文件先提交）→ 人工批准政策 → `ac verify` → `ac task done` → `ac handoff save` → `ac export-index` 执行。
8. 真实实验、安装全局宿主、接入 MCP/Hooks、提交/推送都作为独立任务和独立授权；文档更新后重新检查，不能让旧证据冒充最终树证据。

**验收标准**：新仓库只凭文档即可启动；首条任务验收通过且证据绑定当前树；根级文档、任务快照、自动索引三方一致；关键不足进入 backlog 而不是藏起来。

## AC 产品必须补齐的能力（历史提案 — 以下条目已于 2026-12-16 裁决 `superseded` / 否决）

> **裁决说明（`superseded`）**：`ac onboard`、默认 7 文档根级模板生成、`ac export-docs` 与 `ac doctor` 默认缺文档噪音门禁均已按 `NO-06` 正式否决，不再作为默认产品路线；接入体验由已落地的 `ac setup [--apply] [--global] [--uninstall]` 与分级宿主矩阵承接。以下原列表仅作历史溯源保留：

- ~~`ac onboard --dry-run` / 受控 apply~~（`superseded`：由 `ac setup` + `--apply` / `--global` / `--uninstall` 替代）
- ~~新项目根级文档模板生成与唯一路径检查~~（`superseded`：否决默认 7 文档流程税）
- ~~大型项目现有文档/Issue/任务映射报告~~（延后评估，不默认生成流程税）
- 提交前受保护路径与干净基线提示、人工 TTY 政策流程、验证证据与最终收口树的差异提示（保留）
- ~~根级快照导出/同步（如 `ac export-docs`）、`ac doctor` 默认缺文档门禁~~（`superseded`：按 `NO-06` 否决）
- OpenCode/宿主确定性入口接入建议与兼容矩阵，明确哪些能力是软约束（已落地分级宿主矩阵，见 `README.md` 与 `docs/CAPABILITIES.md`）
- 所有接入动作可回滚、无凭据泄露、项目间 scope 隔离（已落地 `ac setup` 仓外备份与 `XDG_CONFIG_HOME` fail-closed，详见 `SECURITY.md`）

**两类场景共同的成功标准**：用户只提出“我要在已有大项目接入”或“我要开新项目”，AC 就能给出可解释的计划、受控变更、验证证据和退出路径；产品能力补齐前，文档必须明确标注当前人工步骤，不能伪装成已经自动完成。

## 补充：还未覆盖的采用风险与建议（2026-12-16 二轮检查）

以下是当前接入剧本尚未完全覆盖、容易在新项目或大型项目落地时踩到的风险，应在产品化 onboarding 中一并解决：

1. **AC 状态在 Git 之外，默认不可随 clone 迁移**：任务、交接、验证证据和审计事件保存在本机 `~/.agentcarry/.../state.db`，新机器或 CI clone 后看不到；需要明确本地备份/导出/恢复流程，CI 只能跑项目测试与文档门禁，不能假装持有 AC 证据。不要把 SQLite 或真实会话 ID 提交进仓库。
2. **空仓库 Git 身份与首次提交前置条件**：新项目可能没有 `user.name`/`user.email`，提交会失败；只在仓库本地配置身份（不要静默改全局），并在首任务前建立包含 `.agentcarry/project.toml`、受保护测试/配置的干净基线提交，否则 `ac verify` 会被未跟踪/脏路径阻断。
3. **会话目录迁移不等于新建会话**：把宿主会话迁入新项目目录后，AC 作用域会自动绑定新工作目录，但会话仍携带旧上下文/旧系统提示；必须重新 `ac prime --changed`、确认新 `AGENTS.md` 与 scope，必要时用全新会话，不能把旧项目结论或 handoff 当新项目证据。
4. **多 Agent/并发任务的冲突边界**：多个 Agent 同时在同一 worktree 工作会竞争任务 claim、编辑文件、归档文档和 handoff；onboarding 必须说明并行时使用独立 worktree/分支、先读 `ac task list --all` 和 `git status`，处理 stale claim、避免覆盖他人未提交改动，并把冲突失败当作正常状态而非覆盖。
5. **中断或崩溃后的脏工作树恢复**：会话中断可能留下未提交代码、未完成 task 和旧 handoff；恢复时先只读检查 `git status`、`git diff`、`ac task list --all`、`ac handoff show`，禁止 `reset --hard` 或自动覆盖，先确认保留/继续/回滚路径再行动。
6. **上下文预算与静态前缀膨胀**：AC 默认 L1 budget（如 2400）不代表项目根文档越大越好；`AGENTS.md` 和 `PROJECT_SUMMARY.md` 应保持地图而非领土，长分析留在 `docs/` 按需读，`ac prime` 实测 `totalTokens`/static prefix，避免接入后把工具上下文窗口挤爆；新项目应选择最小文档档位，大型项目按需增加。
7. **工具版本/宿主兼容与升级回滚**：AC CLI、宿主（OpenCode/Pi/OMP/Codex）和运行时版本会影响宿主的 Hook/MCP 能力；接入时记录版本与已验证矩阵，升级作为单独任务，保留旧版本/配置备份和回滚；不要把某宿主验证过的 Hook/MCP 假设推广到所有宿主。
8. **验收命令的可靠性、耗时与边界**：`ac verify` 绑定命令版本与内容，不应把整条慢速/易抖动 CI 作为唯一本地门禁；先定义稳定、可重复、可接受时长的最小验收，CI 负责全量检查；验收命令不得包含 `ac init`/`handoff`/`prime` 等生命周期命令，避免自证循环。
9. **外部 Issue/PR 与 AC 任务的双轨冲突**：大型项目已有 Jira/GitHub Issues/PR 工作流，不能声称 AC 自动双向同步；先决定唯一事实源，AC 任务只承载约定范围内的执行链，原 Issue 通过 `adr_ref`/文档关联，禁止双写冲突或静默关闭原工单。
10. **验证输出与敏感信息**：`ac verify --show-output` 的原始 stdout/stderr 可能包含环境变量、令牌或客户数据；接入规范需默认脱敏、限制日志留存，失败证据只保存必要片段，发现泄露按 SECURITY 流程停止使用并轮换。
11. **产物与归档的体量/权限管理**：接入时应 `.gitignore` 排除 `node_modules`、缓存、临时会话 `state/`、日志、数据库、归档压缩包；状态目录设最小权限并定期备份；大型项目把证据归档放受控存储，仓库只保留校验和/小样本，避免 Git 膨胀。
12. **完成后的 handoff/任务清理与多版本证据**：任务 done 后应保存覆盖该阶段的新 handoff、清除或归档旧交接，执行 `ac export-index` 并同步根级快照；验收证据绑定的是当时的提交/树，若之后又提交文档同步，必须用后续任务复验或用明确的提交职责说明，不能把旧证据冒充最终有效树。
13. **最小可用档位与退出路径**：不是所有小项目都需要七个根级文档和自定义文档门禁；应提供最小档位（AGENTS + README + AC task/handoff）与标准档位（完整文档 + check tool），并写清停止使用的退出方式：移除项目级 `.agentcarry`/AGENTS 接入与宿主配置，绝不修改宿主源码或全局配置。

建议将以上条款并入 `DOC-ONBOARD-01`（新项目/文档同步）与 `ONBOARD-BROWNFIELD-01`（大型项目接入）的验收清单，在 `ac onboard --dry-run` 中逐项显示：版本检查、基线方案、并发与暂停点、文档档位、备份/恢复、验收命令、退出路径。

## AC 产品能力补齐后的回归验收（双路径）

当 AC 推进补上文档脚手架、根级快照导出、`ac doctor` 文档漂移检查、`ac onboard` 或宿主 MCP/Hook 接入等能力后，**不能只在 AC 自己仓库单测通过就宣布可用**，必须把已有真实项目与新项目各跑一次，留下独立证据：

1. **升前准备**：记录 AC/宿主/运行时版本与发布提交；确认当前 Git 工作树干净；备份 `~/.agentcarry/projects/<project_id>/state.db`、`.agentcarry/project.toml` 和相关配置；写明回滚步骤、授权与不触碰的全局配置。
2. **brownfield 回归（oc-new）**：
   - 在干净提交/允许的工作树运行新版本 AC 的 `ac prime --changed`、`ac doctor`、`ac task list --all`、`ac handoff show`、`ac export-index`；
   - 核对已有 task/handoff/证据仍可读且 scope 未被破坏，验证旧数据可升级或明确需要迁移；
   - 运行项目门禁 `python tools/verify.py`、`python tools/check_docs.py`、`python test_local.py`；
   - 按 `OC-005`（MCP/Hooks/Memory/UI/Hibernate/Wake/Provenance/Coldread/Import/多作用域）与 `OC-006`（13 项采用/运维边界）逐项验证，记录“已接入/已验证/不支持/待授权”；
   - 失败或不可回滚即停止并恢复备份，不覆盖旧数据库。
3. **greenfield 回归（临时新目录）**：
   - 另建临时 Git 项目验证从零部署：`git init`、`ac init`、`ac setup`、文档脚手架、首次干净提交、首个 bootstrap 任务；
   - 人工 TTY 批准验收政策后运行 `ac verify`、`ac task done`、`ac handoff save`、`ac export-index`、`ac doctor`；
   - 验证新项目不需要手工拼文档、不会覆盖已有文件、退出/回滚路径可行，不污染现有 oc-new 仓库或状态库。
4. **证据与收口**：升级验证使用新建独立任务（如 oc-new 的 `OC-007`）和干净提交，不复用已完成任务；验收命令绑定当前/约定的树，记录备份位置与恢复演练；若产品仍缺能力，更新能力矩阵和 backlog，不把未测能力写成已支持。

**验收底线**：旧数据无丢失且无需手工修库（或迁移有明确回滚）；项目门禁与 `ac doctor` 通过；宿主 MCP/Hook 行为按矩阵记录；人工 TTY、受保护路径与证据树边界仍 fail-closed；不泄露凭据、真实会话 ID 或数据库。

多视角安全、状态迁移、大型项目 scope、协作、验证质量、UX、规则冲突和原型成熟度风险另见 `docs/ac-adoption-risk-register.md`，不得把当前规范当作这些产品能力已完成的声明。
