# AgentCarry（智续）结构化待办队列（TASKS）

> **治理规范**：本文件是项目阶段性路线图与里程碑验收账本（与 `PROJECT_SUMMARY.md` 解耦）；**动态运行态唯一以 AC SQLite（`ac task list --all`）为准**，本文件在里程碑变化时同步更新。
> - **历史边界说明**：本机重建后的 AC 新库仅含 `2026-12-21` 起事件（`done=0`）；此前已勾选 `[x]` 历史任务以 Git 历史与 `docs/reviews/` 签收卡为证据，不补造 `verify` 事件。
> - 状态枚举：`ready` | `in_progress` | `suspended` | `done` | `archived`
> - **验收铁律**：任务从 `in_progress` → `done` 必须满足对应 `DoD` 并留验证证据。
> - **防膨胀规则**：历史里程碑记录留存于本文件与 Git 历史，不重复维护第二套实时动态状态。
> - **枝节分流（Tangent Deflection）**：开发中发现的非主线问题写入文末 `Backlog / Tangents` 并注明 `discovered_from`，禁止发散污染当前任务。

---

## Phase 0：骨架与底座（2026-12-08 — v0.1a 起步）

- [x] **`AC-001`** | status: `done` | priority: `P0` | depends_on: `-`
  - **目标**：完成 Pre-Phase 0 双盲评审收敛，拍板首版技术栈（`TypeScript + Node 24 LTS + 单包模块化 + 薄 DbAdapter(node:sqlite) + 官方 TS MCP SDK`）、单向事实源边界与两段式 MVP 范围（首次 `git commit` 授权独立确认）。
  - **DoD**：决策已写入 `PROJECT_SUMMARY.md`（`DEC-02` ~ `DEC-06`）与 `docs/reviews/2026-12-08-codex-pre-phase0-review.md`。

- [x] **`AC-002`** | status: `done` | priority: `P0` | depends_on: `AC-001`
  - **目标**：初始化单包模块化 TypeScript 骨架（`src/core`, `src/security`, `src/adapters`, `src/mcp`, `src/cli`，不预建空 `web-ui` / `evals` 包）与 `typecheck` / `test` / CLI 可执行入口。
  - **DoD**：安装依赖后 `typecheck`、`test` 及 `ac --help` 均零报错退出（exit code 0）。（已验证：5/5 单测通过，含 `node:sqlite` 探针与 CLI 入口测试）

- [x] **`AC-003`** | status: `done` | priority: `P0` | depends_on: `AC-002`
  - **目标**：实现薄 `DbAdapter`（默认 `node:sqlite`，WAL + 有限忙等待短事务）与 v0.1a 极简核心表（`projects` / `scopes`、`tasks`、`handoffs`、`audit_events`），业务变更与事件同事务落盘（State-First，延后 `hlc_ts`、`capsules`、完整 `task_deps` DAG 与哈希链硬门槛）。
  - **DoD**：迁移可幂等重复执行；通过重复请求幂等、并发认领防重、失败回滚与旧 `revision` 拒绝单测。（已验证：11/11 全绿，含双连接及多工作线程 WAL 竞态、中断回滚、旧修订拒绝、作用域隔离与只追加审计触发器）

- [x] **`AC-004`** | status: `done` | priority: `P0` | depends_on: `AC-003`
  - **目标**：实现 `realpath` + Git 根 / Worktree 路由解析器与 `ac init`（生成 `.agentcarry/project.toml` 稳定 UUID，DB 落在 `~/.agentcarry/projects/<project_id>/state.db`，按 `clone + worktree + branch` 绑定 `scope_id`，不覆盖既有文件、不自动修改宿主全局配置）。
  - **DoD**：通过子目录启动、软链接、出根软链拒绝、双 worktree 现场隔离与新克隆初始化单测。（已验证：18/18 全绿，另覆盖 Manifest 软链逃逸、恶意 `project_id` 穿越、嵌套 Marker 歧义、Detached HEAD 与 `ac init --json`）

---

## Phase 1：MVP v0.1 自用闭环（2026-12-08 — 两段式收敛）

### v0.1a（跨宿主接班与版本化验收闭环）

- [x] **`AC-005`** | status: `done` | priority: `P0` | depends_on: `AC-004`
  - **目标**：实现 `ac prime` 与单向只读导出 `PROJECT_INDEX.md`（静态稳定前缀 + 动态现场后缀，保护 Prompt Cache；按确定性优先级选材，内置中英文保守 Token 估算器 ASCII `0.25` / 非 ASCII `1.8`；禁用启动反向同步，导出目标被手改时提示差异不静默覆盖）。
  - **DoD**：同一状态多次执行 `ac prime` 静态前缀字节一致；超预算可复现裁剪或红线超限显式失败；导出不覆盖用户手改文件。（已验证：28/28 全绿，含 6 组 `AC-005` 专项测试覆盖前缀缓存稳定、中英预算裁剪/红线超限报错、Worktree 硬隔离、CRLF 保留、手改/BOM/软链/TOCTOU 拒绝与零反向写回）

- [x] **`AC-006`** | status: `done` | priority: `P0` | depends_on: `AC-003, AC-004`
  - **目标**：实现 `ac handoff save/show`（≤500 tokens，按 `scope_id` 隔离）与最小任务状态机（`claim / add / suspend / resume / verify / done`，ADR 先引用已有 Git 文档，支持 `--discovered-from` 枝节分流）；`ac verify` 执行受信验收命令并将证据绑定受验内容树/diff 及命令版本，代码或测试变动后旧证据自动失效。
  - **DoD**：未通过验证、测试/配置存在未预期脏改动、或验收后又改代码再调 `done` 均被确定性拒绝；并发重复 `claim` 被拒绝。（已验证：32/32 全绿，含 4 组 `AC-006` 红队单测覆盖 Worktree 交接隔离、≤500 tokens 硬拦截、生命周期/空操作黑名单、ADR 软链拒绝、重复认领拒绝、测试/配置未预期脏改动拦截、验收后改代码失效与命令自篡改测试拦截）

### v0.1b（防膨胀写入门禁、核心安全防线与跨宿主 MCP/能力适配）

- [x] **`AC-007`** | status: `done` | priority: `P0` | depends_on: `AC-005, AC-006`
  - **目标**：增量补齐 L1 `memory_entries`（强制 `origin_why` 附带可解析结构化证据锚点 + L1 槽位零和置换）与核心确定性安全不变量验证（`project_id`/`scope_id` 硬隔离、写前密钥扫描、低信任来源禁直写 L1/策略、污染标记隔离后重导出；诚实声明治理护栏 ≠ OS 沙箱，不做通用 Shell 拦截器）。
  - **DoD**：模拟低信任/MemoryTrap 写入 100% 阻断晋升并留痕，正常安全文档仍可保存；缺证据锚点的持久规则被拒绝进 L1；被隔离条目不回注。（已验证：44/44 全绿，含 `v0.1b` 双盲审计 C1–C8 全部红队回归：覆盖 `extraAnchors`/`idempotencyKey`/`actorId`/`reason`/`tasks` 全字段密钥扫描零明文落盘、反 `example` 尾缀洗白、8 类 MemoryTrap 绕过 PoC 与折叠行/零宽字符复扫、中文全角标点锚点、审批内容展示与 `revision`+`content_hash` 快照绑定、L4 规则隔离权限门禁与幂等 `supersededEntryIds` 还原）

- [x] **`AC-008`** | status: `done` | priority: `P0` | depends_on: `AC-005, AC-006`
  - **目标**：按「宿主 × 版本 × 能力矩阵」落地适配：第 2 周先跑通 1 个自动启动注入宿主（Claude Code `SessionStart`）+ 1 个显式 CLI 启动入口（Codex / 通用宿主）；第 3–4 周补齐标准 stdio MCP Server（严禁暴露 `project_id` 切项目参数）、`AGENTS.md` 规则桥接与状态变化按需增量提醒（取消固定每 6 轮注入）。
  - **DoD**：在 Claude Code 与 Codex CLI（或第二模型宿主）间切换至少 2 次完成 5 个真实开发任务，零手工复制粘贴上下文无缝接续，记录首步正确率与人工纠错次数。
  - **验收证据（全部 PASS）**：
    - **工程实现与协议自动化验收**：官方 `@modelcontextprotocol/sdk` 7 工具 stdio MCP（含原型键/漂移/预算/空白幂等键/`extra_anchors`/不可变 `boundScope` 透传防护）、Claude `SessionStart` Hook + 真分块有界 stdin、`ac hook delta`（含静态路由）、`ac adapter`（TOML 注入已封堵）、`[SG-04]` `ac coldread`（`O_NOFOLLOW` + 有界读）全部实测通过（47/47 全绿）。
    - **实机跨宿主签收（2026-12-09 PASS）**：在隔离沙箱仓（`ledger-kit`）实测 **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`** 完成 **3 次真实跨宿主切换**、**5/5 真实开发任务**（26/26 单测全绿，34 条只追加审计事件，零手工复制粘贴上下文），**首步正确率 4/4（100%）**、**人工纠错 0 次**，`SessionStart` 自动注入与双宿主 stdio MCP 调用（含 `T4` L1 提案防自提权）均实测通过；能力矩阵已更新 `verified: true`，详见 `docs/reviews/2026-12-09-ac008-live-signoff.md`。

---

## Phase 2 & Phase 3 里程碑锚点（2026-12-09 — v1.0 开源闭环与长期演进）

- [x] **`AC-009`** | status: `done` | priority: `P0` | depends_on: `AC-005, AC-006, AC-007`
  - **目标**：实现项目级 `ac hibernate / ac wake` 冷启动休眠胶囊、跨 worktree 陈旧 `PROJECT_INDEX.md` 导出检测与多项目零串味验证。
  - **DoD**：休眠/唤醒原子流转并留只追加审计记录；重复休眠旧胶囊标记 `superseded` 不静默覆盖；写前密钥零明文落盘；跨 worktree 陈旧导出可检出且绝不静默覆写；双项目切换零串味。（已验证：50/50 全绿，含 `Migration v5` `capsules` 表升级、休眠→取代→唤醒→幂等重放、Git HEAD/脏树漂移报告、双 worktree `SOURCE_REV_STALE` 检出与 `proj-alpha`/`proj-beta` CLI 零串味回归）
- [x] **`AC-010`** | status: `done` | priority: `P0` | depends_on: `AC-007, AC-009, AC-011`
  - **目标**：实现轻量本地 Web 控制台（`ac ui`：多项目总控、Proposal 一键审批、健康度、安全审计回滚）。
  - **DoD**：零重型前端依赖（Node 原生 `node:http` + 单文件内联仪表盘），严格仅绑定 `127.0.0.1`，防 DNS Rebinding / CSRF，写操作强制快照锁（`expectedRevision` + `expectedContentHash`）与精确 `APPROVE` 确认并写只追加审计日志。（已验证：55/55 全绿，含多项目总览、Doctor 接口、伪造 `Host`/跨站 `Origin`/无令牌/错哈希 `403`/`409` 拦截及真实一键晋升+隔离回滚闭环）
- [x] **`AC-011`** | status: `done` | priority: `P0` | depends_on: `AC-007, AC-009`
  - **目标**：实现 `ac doctor`（吸收原 ShiftGate `SG-DOC-01..06` 跨宿主污染/膨胀/混合运行时/死链体检，遵循 84 仓调研“服从仓库自身声明”降噪原则；同时吸收 `~/Projects/_control` 工作区级 3 项护栏：跨项目脏树对照、L0 全局配置专名串味扫描与远端 `0/0` 同步门禁，为未来平滑接管多项目工作区零退化铺路）、`ac distill`（借鉴 Auto Dream / Gemini Auto Memory 不可变输入 → 候选收件箱 → 人工审核晋升）与 `ac import`（从 `CLAUDE.md`/`AGENTS.md` 一键迁移）。
  - **DoD**：只读 `ac doctor` 检出 6 类单仓卫生项与 3 项工作区护栏且不静默改文件；`ac distill`/`ac import` 全部强制 `proposeOnly: true` 落入 `proposed` 收件箱，经完整密钥拦截与 MemoryTrap 隔离。（已验证：54/54 全绿，含 `DOC-01..06`、`packageManager` 降噪、`WS-01..03`、`distill` 预览/去重与 `import` 密钥拒绝/投毒隔离回归）
- [x] **`AC-012`** | status: `done` | priority: `P0` | depends_on: `AC-008, AC-009, AC-011`
  - **目标**：补齐 Cursor / Antigravity / Gemini CLI 适配，跑通 `evals/` 公开防漂移与 Token 节省基准测试。
  - **DoD**：3 个生态宿主只读配置生成器与能力矩阵条目（诚实标 `verified: false` 待实机签收）全通过单测；`npm run evals` 在隔离沙箱稳定复现 100% 缓存前缀稳定、正向 Token 节省与 6/6 防漂移/安全探针全通过。（已验证：57/57 全绿，`npm run evals` 6/6 PASS，缓存前缀 100% 稳定，`ac prime` 节省 36.4%，稳态增量节省 100%）
- [x] **`AC-013`** | status: `done` | priority: `P0` | depends_on: `AC-009, AC-010, AC-011, AC-012`
  - **目标**：开源 v1.0 发布（`LICENSE`、`README.md` / `README.zh-CN.md`、`npm pack` 打包验证 + GitHub Release + `npm publish` + 宣发资产）。
  - **验收证据**：`@agentcarry/cli@1.0.0` 已上线 npmjs（`bin: ac, agentcarry` 正常）；完成两轮 Codex + GLM 双盲文档与实跑复核并 100% 收口（含根治 `src/cli/shared.ts` 真实内核 PTY `APPROVE` `EAGAIN` 缺陷、统一单一版本源 `src/version.ts`、中英独立 README 与脱敏签收报告），以 **`v1.0.1`** 推送并发布 GitHub Release + 同步 GitHub About/Topics/Homepage（61/61 全绿，`evals` 6/6 PASS）。
- [ ] **`AC-014`** | status: `suspended` | priority: `P1` | depends_on: `AC-013`
  - **目标**：[Phase 3] 上线 `AgentCarry Pro` 端到端加密云同步（Event Log E2EE Sync：方案 A 加密增量 Relay + Cloudflare Workers/D1/R2；不同步裸 `state.db`，按实体分治冲突——Handoff/Checkpoint/Audit 纯追加并存、Task/Verify 标 `conflict_review` 不伪造通过、L1/L2 规则冲突入 `proposed` 由人 `ac approve` 裁决，先落地无服务端 `ac sync export/import` 验证重放器与幂等性）与订阅支付闭环（LemonSqueezy / Stripe）。
  - **唤醒门槛（满足任一即启动）**：① GitHub Stars 突破 300–500 或 npm 周下载稳定起量；② 社区 Issue/Discussion 出现 ≥5 个真实用户主动询问跨设备同步或团队共享；③ 收到种子用户明确付费意愿或本人进入重度多机切换刚需。

---

## v1.2 开源体验与冷启动迭代（社区验证优先）

- [x] **`AC-015`** | status: `done` | priority: `P0` | depends_on: `AC-013`
  - **目标**：实现 `ac setup` 一键环境检测与接入向导（默认只读扫描当前仓库初始化状态、本机已安装宿主 CLI/目录与通用 `SKILL.md` 状态，输出精准最小接入计划；支持 `--apply` 经显式安全约束创建缺失的仓库配置/安装随包 `SKILL.md`，严禁静默覆盖既有用户配置或宿主全局配置文件）。
  - **DoD**：`ac setup` 默认严格只读且支持 `--json`；可准确识别 Claude Code / Codex CLI / Cursor / Antigravity / OpenCode / OMP / Gemini CLI 及通用 `SKILL.md` 状态（含外部软链只读识别 `linked`）；`--apply` 复用 `publishFileExclusiveUnderRoot` 防软链逃逸与防覆写（已有文件标 `already_configured` 或 `manual_merge_required`）。（已验证：72/72 全绿，`evals` 6/6 PASS，`doctor` `0/0/0`，覆盖只读检测、幂等 `--apply`、自定义文件零覆写、仓库内软链拦截与 CLI 参数校验）

- [x] **`AC-016`** | status: `done` | priority: `P0` | depends_on: `AC-015`
  - **目标**：交付 v1.2 可复现 60 秒一镜到底隔离沙箱演示脚本（`evals/demo-60s.mjs` + `npm run demo`，支持 `--slow` 录屏节奏）与中英社区冷启动首发包（`docs/launch/v1.2-launch-kit.md`：Show HN / Reddit / 中文社区首发稿 + 录屏分镜 + Pro/Team 需求测温）。
  - **DoD**：`npm run demo` 在完全隔离临时目录与独立 `AGENTCARRY_HOME` 下跑通全部 5 幕（初始化与路径 L2 规则、假完成与验后改代码双拦截、跨宿主零复制接班、多项目休眠唤醒零串味、MemoryTrap 隔离与密钥写前拦截）并自动清理；宣发包指标与实测基线 100% 一致且零本机路径残留。（已验证：`npm run demo` exit 0 全 5 幕实跑通过，`doctor` `0/0/0`）

---

## Suspended（已挂起任务）
- `AC-014` [唤醒条件：GitHub Stars ≥300–500 或 npm 周下载稳定起量 / ≥5 位真实用户询问跨机同步或团队共享 / 明确付费意愿或重度多机自用刚需] -> 见本文件 Phase 3 `AC-014`

## Backlog / Tangents（探索中发现的新枝节）
- [x] `[SG-01]` 只读 `git` 调用统一追加 `-c core.fsmonitor=false` 与 `GIT_OPTIONAL_LOCKS=0`（已随 `AC-005` 加固 `src/core/scope/git-scope.ts`） | discovered_from: ShiftGate-Audit
- [x] `[SG-02]` `AC-005` `ac prime` 动态区加信任边界头（上下文≠自动提权指令），默认输出严控预算，导出 `PROJECT_INDEX.md` 复用 BOM/EOL 与非覆盖保护（已随 `AC-005` 落地） | discovered_from: ShiftGate-Audit
- [x] `[SG-03]` `AC-006` `ac verify` 加入生命周期命令黑名单（防用 `ac init`/`handoff`/`prime` 冒充验收命令）与时间戳防倒挂/未来漂移检查（已随 `AC-006` 落地 `src/core/verify/policy.ts`） | discovered_from: ShiftGate-Audit
- [x] `[SG-04]` 复用 ShiftGate 高置信度密钥正则基线（`src/security/secret-scanner.ts`）+ `coldread` 5 问形式回归基准（`src/adapters/coldread.ts` + `ac coldread`），已随 `AC-007`/`AC-008` 落地 | discovered_from: ShiftGate-Audit
- [x] `[ECO-01]` v1.1 路径作用域 L2 规则按需注入（Migration v6 `path_globs_json` + `human_seal` 触发器 + 线性 DP glob + 64 槽零和配额 + `ac prime --path/--changed` + MCP 单快照 + `.claude/rules/*.md` 严格导入）与 Commit Provenance Trailers（`ac provenance trailer/log` + SG-03 增强），已过 Codex + GLM 开工前设计复核与实现后代码双盲复审并 100% 闭环（68/68 全绿，`evals` 6/6 PASS，归档 `docs/reviews/2026-12-09-v1.1-eco01-audit.md`） | discovered_from: Ecosystem-Benchmark-2026
- [x] `[DOC-FAQ-01]` 在双语 README（`README.md` / `README.zh-CN.md`）合适时机补 3–4 行 FAQ，说明与 RTK 及现有 `SessionStart`/`PreToolUse`/`PostToolUse`/`Stop` Hooks 共存的边界与注意事项（已补入双语 README FAQ #6） | discovered_from: Launch-Prep-2026-12-10
- [x] `[VERIFY-01]` **防重试洗绿（Flakiness / `attempts` 门禁）**：在 `ac verify` 证据与审计事件中按内容快照摘要记录尝试次数（`attempts`）及可选测试 seed，并支持验收型任务配置 `attempts == 1` 严格模式，防止 Agent 对 flaky 测试反复重跑洗绿（已落地 Migration v7 `max_verify_attempts` + 基于 append-only `audit_events` 按 `(contentTreeDigest, commandVersionDigest)` 原子计数 + `--strict-first-pass`/`--max-attempts`/`--seed` + 写前密钥拦截 + `completeTask`/`provenance` 一致性门禁，73/73 全绿） | discovered_from: Dev.to-@autocatsol-2026-12-10
- [x] `[VERIFY-02]` **输入闭包扩展（ignored 文件 / 多生态 lockfile / 运行时版本）**：在 `.agentcarry/project.toml` 中支持可选输入闭包清单，将 `.env`、ignored `dist/` 等关键产物、非 Node 生态 lockfile 及运行时版本指纹纳入 `computeWorktreeContentSnapshot` 哈希，并评估可选 `--isolated-worktree`（`git worktree add`）不可变树严格验收模式（已落地 `manifest.ts` `verify_input_paths`/`verify_runtime_probes` 白名单解析 + 13 类非 Node 生态 lockfile 自动摘要 + ignored 文件/目录仅存 SHA-256 闭包 + `ac verify --isolated-worktree` 临时 detached worktree 不可变树验收与自动清理，75/75 全绿） | discovered_from: Dev.to-@autocatsol-2026-12-10
- [x] `[VERIFY-03]` **Submodule 递归摘要与 `ac wake` 漂移严格门禁**：补齐 Git submodules 递归内容摘要（不再仅依赖 porcelain 目录条目）；为 `ac wake` 增加严格漂移门禁，当工作树 `HEAD` 已相对休眠胶囊移动时拒绝静默唤醒，要求显式确认或 rebase 后继续（已落地 `verifier.ts` `160000` gitlink 递归内容摘要+隐藏索引标记 fail-closed+32MiB 共享预算，与 `wakeScopedProject`/`ac wake --allow-drift` `WakeDriftBlockedError` 严格门禁，74/74 全绿） | discovered_from: Dev.to-@autocatsol-2026-12-10
- [x] `[MEM-COEXIST-01]` **内置记忆 / 外挂记忆分层共存与治理收编（Part A + Part B）**：经 Codex + GLM 开工前双盲设计复核定稿（`docs/reviews/2026-12-11-memory-coexistence-review-card.md`），统一导出共享 `Memory Boundary` 条款（71 tokens ≤ 80 tokens）接入 `AGENTS.md`/`.cursor/rules/agentcarry.mdc`/`SKILL.md` 与 `ac setup` 识别、补强 MCP `carry_handoff_save`/`carry_memory_propose` 权威渠道提示、`DOC-02` 优先推 `@AGENTS.md`、更新双语 README FAQ #6/#7 与 Known Limits，并落地 `ac doctor` `DOC-07` 纯只读并发记忆源探测（零依赖递归下降 JSON/JSONC 扫描 3 类仓内 MCP 声明 + 显式 `--claude-memory <dir>` 单安全段根隔离有界读 + 严格指针白名单降噪 + 全字段脱敏 + 仅聚合 `info` 不影响 `--strict`，79/79 全绿；Part C 外部记忆单向导入按双盲共识延后至 P3） | discovered_from: Memory-Coexistence-Audit-2026-12-11
- [x] `[ROADMAP-V1.3]` **v1.3.0 最小高价值闭环（M0-A + M0-B + P1）**：经 Codex + GLM 开工前双盲设计复核（`docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md`）收敛，零 Schema 迁移、零 `project.toml` 新键、静态前缀零漂移；落地 `PROJECT_SUMMARY.md` 通用命名去双写瘦身与 `DOC-06` 双文件全量安全/双阈值（>120 行 || >2500 tokens）诊断、只读冷检索 `ac memory search`（参数化 `LIKE ... ESCAPE '\'`、Unicode 码点上限、防 NUL 截断、匹配 `title`/`body`/`origin_why`/`trigger_cond`、默认排除 `quarantined`/`proposed`、共享 `sanitizeTerminalInline` 含 Bidi 剥除）、以及 P1 任务生命周期加固（仓储层封堵 `in_progress → ready/archived` 与直传 `status: "archived"`、`adrRef` 密钥前置阻断与删文件后幂等重放、`ac task list` 默认隐藏 `done`/`archived` 及隐藏数提示、`ac task update`、`ac task cancel --reason` 留存历史证据兼容 `provenance log`）；经 GLM + 冷启动 Codex 双盲代码审计 12/12 项清零（`docs/reviews/2026-12-11-v1.3.0-code-audit-card.md`），85/85 单测 + 6/6 evals + 5 幕 demo + `doctor --strict` 0/0/0 全绿 | discovered_from: Roadmap-Review-2026-12-11
- [x] `[DOGFOOD-14D]` **14 天个人 Dogfooding 依从度观察（7D 实测完成并经用户授权诚实取消归档，不再阻塞 `v1.6.0` 发版）**：2026-12-28 7 天检查点已归档 `docs/reviews/2026-12-28-dogfood-7d-checkpoint.md`（连续 8 天、466 条样本、0 畸形），已校准 `C02`/`C09`/`C20` 并挖出 `handoff save` 两项报错 UX 改进；已通过 `ac task suspend` → `ac task cancel` 诚实归档（不造假通过），改为直接发布完整 `v1.6.0` 获取外部真实用户反馈 | discovered_from: Roadmap-Review-2026-12-11
- [x] `[WS-MIGRATE-01]` **工作区兄弟仓接入与遗留控制仓退役**（见 `docs/reviews/2026-12-09-workspace-migration-plan.md`）：已完成 `shiftgate`（`ffcefcf`，9/9 `check --strict` + 96/96 单测全绿）与 `网安`（`d8720bd`，`check-memory` 0 FAIL）解耦与 `ac` 接入；确认远端归档 `0/0` 同步后本地移除旧控制目录，全工作区 3 仓由 `ac doctor --workspace` 统一巡检并通过 `0/0/0` | discovered_from: Workspace-Migration-2026-12-13
- [x] `[V131-STATS-L2-POLICY]` **`v1.3.1` 治理统计、L2 语义排序与人类审批策略入口（`V14-STATS-AUDIT` + `V14-L2-SCALE` + `ac task set-policy`）**：零 Schema 迁移（保持 Schema v7）、零 `project.toml` 新键、静态前缀零漂移；落地全路径脱敏 `task.complete_rejected` 审计与只读 `ac stats [--all-scopes] [--days <n>] [--json]`、纯语义 `compareScopedL2Candidates` 确定性排序、独立人类审批 `ac task set-policy`（含审批前后 5 项 scope 绑定、事务级 `approvalRevision` 锁与共享重试预检），以及 CLI/MCP 统一脱敏净化与单一事实来源枚举；经 6 轮双盲代码复核收敛（Codex 第 6 轮 `PASS`，归档 `docs/reviews/2026-12-14-v1.4.0-code-audit-card.md`），93/93 单测 + 6/6 evals + 5 幕 demo + 3-OS CI（`49236602830` / `49237108429`）全绿，已双端发布 `@agentcarry/cli@1.3.1` 与 GitHub Release `v1.3.1` | discovered_from: Accelerated-Dogfooding-2026-12-14
- [x] `[V15-M1-COUNTERFACTUAL-EVAL]` **`v1.5` 评测底座排雷与反事实回归基线（Schema v8 零迁移，仅改 `evals/agent-bench/`，不动 `src/`）**：① 修复 5 颗 runner/harness 真雷（`run_command` 白名单 `env` + 独立临时 `HOME` + 执行期隐藏 `oracle/` 含 `EXDEV` 安全回退、`AC_BIN` 定版防 A/B 串线、精准首写含 `git status -z` 重命名解析与“早于首写轮次返回完整未截断规则正文”判定、删幻影 `carry_verify` 与自然发现模式去剧透、`wallTimeMs` + HTTP 429/5xx 有限重试 + `infraError` 分账 + `hook` 注入前置保缓存）；② 落地 3 个可重放高龄 DB 种子配方（`R1` 拥挤队列含移除 Ready 消融翻转且不阻断 M2、`R2` 超 600 子预算长尾、`R3` 过期/漂移交接）与 `S12–S15` 反事实夹具；③ 落地 `cli.mjs four-cell` 四格表门禁，历史签收基线（`c150f56`）`self-test` 11/11 PASS（当前 HEAD 需于 Phase B 修复 `self-test.mjs:1277` 与 X-01 完整性检查）；详见 `docs/reviews/2026-12-15-v15-m1-implementation-task-card.md` | discovered_from: Memory-Arch-9-Report-Adjudication-2026-12-15
- [x] `[V15-M2-FIRST-EDIT-L2]` **`v1.5` 首写前 L2 交付闭环（Schema v8 零迁移，零 `project.toml` 新键，MCP 保持 7 工具不变）**：精确重排 `ac prime` 动态区选择次序（保护 `active_handoff`、`in_progress`、显式焦点任务 `--task`/`handoff.taskId` 与 Top-1 Ready 保底，将匹配 L4 `scoped_l2` 提至普通 Ready 之前）、剪枝通告披露被裁 L2/Ready ID（含 `full`/`compact`/`none` 临界降级且可选诊断不挤占真实条目）、新增单目标只读规则补全页（`compileScopedL2RulesPage`/`primeScopedL2RulesPage`，`--path <file> --rules-page <n> [--rules-cursor <digest>]` 与 MCP `carry_prime` 等价契约、快照摘要防篡改、单条超大 `SINGLE_RULE_EXCEEDS_PAGE_BUDGET`）、新增有条件单行存在性提示（`2A′`，无 L2 输出 0 字节，支持 `--no-l2-hint`/`include_l2_hint: false`）并扩展 `delta-reminder` 指纹（含 `prunedScopedL2: [{id, rev}]`、`activeScopedL2Count`、`unmatchedL2HintShown`、`focusTaskId`）；已通过 GLM-5.4（第 2 轮残余清零）与 OpenAI（第 6 轮 `117416c`）`PROC-01` 双盲代码审计正式 **`PASS`**（133/133 单测，17 suites，含 13 组 M2 专项与 v3–v8 旧库零迁移回归；真模型 `four-cell --strict` 按 2026-12-21 四方终审锁定为 `v1.5.0-rc.1 → v1.5.0` 双通道门禁：`latest` 晋升须过 S12–S15 最小配对 + X-01 完整性检查）；详见 `docs/reviews/2026-12-15-v15-m2-implementation-task-card.md` 与 `docs/reviews/2026-12-15-v15-m1-m2-code-audit-review-card.md` | discovered_from: Memory-Arch-9-Report-Adjudication-2026-12-15
- [x] `[V16-M3-ANTIROT-1A-PRIME]` **`v1.6` 内部里程碑：事件型记忆防腐烂与高频捕获（`1A′` Schema v8 零迁移，提交 `35b283e`）**：已修复 `src/core/memory/distill-import.ts:508` 休眠胶囊空心锚点；已落地只读 `ac memory lint`（新机 3 条 L1 实测 `checked=3, findings=0`）、`ac memory revise / confirm / retire`（封死 `quarantine` 复活旁路）与 `ac handoff save --lesson`（旧库验证证据随旧机丢失，完成状态以 Git 提交与 7 组单测为准；已于 2026-12-21 四方终审前向追认保留并随 `v1.5.0` 发布，须先过 B3 定向 `PROC-01` 审计） | discovered_from: Memory-Arch-9-Report-Adjudication-2026-12-15
- [x] `[V16-M4-HISTORY-WORKTREE]` **`v1.6` 内部里程碑：只读历史 CLI 与多 Worktree 治理可见性（严守 MCP 7 工具上限，提交 `1539312`）**：已落地只读脱敏 CLI（`ac handoff list --all` / `ac task log <id>` / `ac memory history <id>` / `ac events --jsonl`）、`ac scope list`、含 `.agentcarry/project.toml` 未绑定 worktree 的 Claude `SessionStart` 单行 `systemMessage` 提示与 `ac mcp` 只读待命（Standby）模式（旧库验证证据随旧机丢失，完成状态以 Git 提交与 4 组单测为准；已于 2026-12-21 四方终审前向追认保留并随 `v1.5.0` 发布，须先在 Phase B 修复 `self-test.mjs:1277` 并过 B3 定向 `PROC-01` 审计；`PreToolUse` Hook `2C` 仍以实测数据为立项前提） | discovered_from: Memory-Arch-9-Report-Adjudication-2026-12-15
- [x] `[DOC-ONBOARD-01]` **去复杂度与 `PROC-02` 可选重治理收敛（已通过 AC 人工审批策略与版本绑定验收闭环）**：已交付（`afbaaa0`/`5d4dae4` + Step 5），已于 `7215577` 经 `ac verify DOC-ONBOARD-01`（`node --test test/doctor-distill-import.test.ts`，exit 0，Tree `a75e9054ad86e309`）验证并 `ac task done` 关闭 | discovered_from: oc-new-onboarding-2026-12-16
- [x] `[ONBOARD-BROWNFIELD-01]` **1 命令全自动安全 `ac setup` 与本机多宿主一键适配（已通过 AC 人工审批策略与版本绑定验收闭环）**：已交付（`bce071d`/`833c0e2`/`baf3bc1`/`9ef4ad6` + B3 `4647e64` + `9deafab` + Step 5 + `docs/reviews/2026-12-22-v150-rc1-upgrade-regression-report.md`），已于 `7215577` 经 `ac verify ONBOARD-BROWNFIELD-01`（`node --test test/v151-setup-auto-native.test.ts`，exit 0，Tree `a75e9054ad86e309`）验证并 `ac task done` 关闭 | discovered_from: oc-new-onboarding-2026-12-16
- [x] `[UPGRADE-REGRESSION-01]` **AC 升级回归与双路径验收（`v1.5.0-rc.1` 合成 v7→v8 + brownfield + greenfield 3/3 归档并经 AC 验收闭环）**：已在 `v1.5.0-rc.1`（`bc53b49`）完成三路径实测并归档 [docs/reviews/2026-12-22-v150-rc1-upgrade-regression-report.md](docs/reviews/2026-12-22-v150-rc1-upgrade-regression-report.md)，已于 `7215577` 经 `ac verify UPGRADE-REGRESSION-01`（`node --test test/v151-setup-auto-native.test.ts test/v15-m2-first-edit-l2.test.ts`，exit 0，Tree `a75e9054ad86e309`）验证并 `ac task done` 关闭 | discovered_from: oc-new-onboarding-2026-12-16
- [x] `[ADOPTION-RISK-01]` **AC 采用安全与 P0/M1–M5 风险收口（已于 `7deff6f` 经 AC 人工审批策略与版本绑定验收闭环；P1–P3 长期演进已拆出至 `ADOPTION-RISK-P1-P3`）**：**已交付**：`SECURITY.md` 威胁模型与 L0–L3 放行表、`ac backup` / `ac backup verify` + 离线恢复手册（`docs/offline-backup-restore.md`）、`v1.6.0` M3 跨进程维护锁 `ac restore`（`.ac-restore.lock` + `--force` TTY 门禁）、M5 6/6 反向变异负面测试与密钥扫描扩展、M1 异步审批队列 + 2026-12-26 双盲 TTY 审批裁决（`APPROVAL-WAIT-01`）、三档宿主矩阵，以及 10k 文件合成 Monorepo 性能实测基线（`ac prime --changed` `230–357ms`、`ac doctor` `200–269ms`，见 `docs/ac-adoption-risk-register.md` §3）与最新校验通过的本地快照（待用户自行离机拷贝）；已于 `7deff6f` 经 `ac verify ADOPTION-RISK-01`（`npm run typecheck && node --test test/v151-backup.test.ts test/v160-m3-restore-and-setup-transparency.test.ts test/v160-m5-security-hardening.test.ts`，exit 0，Tree `d5be771d266ba2ca`）验证并 `ac task done` 关闭 | discovered_from: oc-new-onboarding-2026-12-16
- [ ] `[ADOPTION-RISK-P1-P3]` **P1–P3 长期采用风险按实测数据推进（从 `ADOPTION-RISK-01` 拆出，后置 `v1.7.0+`）**：Monorepo 目录级作用域隔离、100k+ 文件/海量脏树/慢速 FS 压测、多人协作与团队级外部审批身份（与 `AC-014` 协同）、以及 `oc-new` 实验原型成熟度与长期真实工程评测（详见 `docs/ac-adoption-risk-register.md` §3–§8） | discovered_from: ADOPTION-RISK-01
- [x] `[BRIDGE-COMPACT-01]` **精简 `AGENTS.md` 通用 Bridge 模板（已于 `7deff6f` 经 AC 人工审批策略与版本绑定验收闭环）**：在严格保留标记块、`## AgentCarry Continuity & Governance Bridge` 标题与 `DOC-07` `Memory Boundary` 锚点的前提下，将 `renderAgentsRulesBridge()` 精简至 119 words / 234 tokens（省 41.1% words / 37.4% tokens，`AGENTS_MEMORY_BOUNDARY_RULE` 71 → 49 tokens），实现旧版官方托管块无损原地升级与直接卸载（自定义编辑保持 fail-closed）；已于 `7deff6f` 经 `ac verify BRIDGE-COMPACT-01`（`npm run typecheck && node --test test/memory-coexistence.test.ts test/v151-setup-auto-native.test.ts && npm run test:eval-gates`，exit 0，Tree `d5be771d266ba2ca`）验证并 `ac task done` 关闭，且已在隔离临时目录完成真模型 `evals/agent-bench` `four-cell --strict` 对照（`b92e220` 旧 202w vs `383a888` 新 119w，`hostMode=bridge`，`S12–S15`，`deepseek-flash` repeat=1：**`PASS`**，`bothPass=4/4`、`oldPassNewFail=0`、`infraError=0`） | discovered_from: User-Review-2026-12-25
- [x] `[APPROVAL-WAIT-01]` **消除手动 TTY 审批中转摩擦、受保护路径补盲与 MCP 交接 CAS 对齐（已于 `main@66a9b2c` 通过 R1/R2 正式双盲复核签收并完成隔离全量验收闭环 `Tree=1267829f36c1964e`，`ac task done` 已结单）**：基于双盲独立审查裁决（`docs/reviews/2026-12-26-tty-approval-friction-decision-card.md`）与实现任务卡（`docs/reviews/2026-12-26-v161-approval-wait-01-implementation-task-card.md`），严守 Schema v10 零迁移、零 `project.toml` 新键、MCP 严格 7 工具（`< 6144B`）与 `staticPrefixSha256` 逐字节稳定；已落地：① `S0` 文档与 `SKILL.md` 纠偏（明示 `ac ui --enable-approvals` 为跨项目聚合审批台并支持 SSH `-L` / Windows ConPTY，`ac approvals watch [--dialog]` 为单项目可选增强，同步阶段性交接规范与历史官方 `SKILL.md` 原地备份升级、`.cursor/rules/agentcarry.mdc` 消漂移 `C25`）；② 非交互入队回执附 `request_id`/`action_hash` 与独立只读 `ac approvals wait <requestId> [--timeout-sec 1..60] [--interval-ms 100..5000] [--action-hash <sha256>] [--json]`（退出码 `0/1/2/3/4/5`，短只读连接零写入，基于 `approval.consumed` 事件校验提取脱敏 `execution`，覆盖第 122 秒长审批三路径恢复，R1 输出脱敏与 R2 机器可读错误 JSON 已由评审 B 于 `c84e6e7..53f10e4` 正式签收 `PASS`）；③ `ac ui` 顶栏跨项目总待批计数与一键跳转待批项目（兼容 pre-v9 旧库返回 `0`）；④ `PROTECTED_PATH_RES` 精准补盲（`*_test.go`/`conftest.py`/`vite.config.*`/`turbo.json`/`nx.json`，不误伤 `scripts/`）；⑤ MCP `carry_handoff_save` 补齐 `expected_handoff_id`（含 `"none"` CAS，`C23`）与 `C26` 严格 7 工具断言（已于 `main@66a9b2c` 经 `ac verify APPROVAL-WAIT-01 --timeout-ms 240000` 隔离全量实测：`typecheck`、`261/261` 单测、`6/6` evals、`11/11 + 13/13` eval-gates、5 幕 demo 全绿，`ac task done` 结单） | discovered_from: Dual-Blind-TTY-Approval-Review-2026-12-26
- [x] `[V161-HYGIENE-01]` **`v1.6.0` 治理卫生与 MCP/CLI 体验收口（已合入 `main`，经双盲 + R1–R9 增量复核正式签收 `PASS`，零 Schema 迁移，MCP 守 `=== 7` 工具且 `5158B <= 5500B`）**：落地 `docs/reviews/2026-12-26-external-research-four-way-decision-card.md` §四包 2（MCP 合批 `C05 + C06(裁) + C07(裁)`、`C01`/`C02(上限 32 + action_hash 复用)`/`C08`/`C19`/`C20`/`C24`/`C10`/`C21`/`C28`；`C09` 按 7D 实测 `0/8` 永久裁撤）及 DOGFOOD-7D `handoff save` 体验优化：① 常用 CJK/标点校准为 `1.2 tokens/字` 并在超 500-token 报错时输出 `done/next/blockers/questions` 拆分；② `parseArgs` 失败时脱敏透出具体非法/未知 flag 名（签收归档 `docs/reviews/2026-12-28-v161-hygiene-01-signoff.md`） | discovered_from: External-Research-Four-Way-Decision-2026-12-26, DOGFOOD-7D-Audit-2026-12-28
- [x] `[EVAL-HARDEN-01]` **`v1.6.0` 评测底座加固与性能基准（已合入 `main`，随 `v1.6.0` 交付）**：新增 `evals/agent-bench` `pass@k`/`pass^k` 与 `infraErrorRate` 分账、`evals/perf-benchmark.mjs` p50/p95 基准及 `C04`/`C15–C19`/`C21`/`C27` 验证套件（合流后已对齐 `C02` 32 并发上限并全绿） | discovered_from: External-Research-Four-Way-Decision-2026-12-26
- [x] `[PI-PACKAGE-01]` **`v1.6.0` Pi Coding Agent 原生扩展包（已合入 `main`，随 `v1.6.0` 交付）**：新增缓存安全 Pi 扩展（`src/pi/` → `dist/pi/extension.js`）、`/ac` 命令、`package.json` `pi` 清单、`CHANGELOG.md` 与 16:9 gallery 封面 `assets/pi-preview.png`（详见 `docs/reviews/2026-12-26-v161-pi-package-01-implementation-task-card.md`） | discovered_from: Pi-Package-Distribution-2026-12-26
- [x] `[DOC-README-V160-01]` **`v1.6.0` 双语 README「安装后能做什么」原位替换、26 条 CLI 速查表同步、`ac --help` 缺口修复与 v1.6 宣发包（已合入 `main`）**：完成双报告交叉复核并原位替换双语 README 7 条工作流（保留 `Token Efficiency` 表、严守 R-01~R-07）、CLI 速查表 23 → 26 条同步、修复 `src/cli/index.ts:93` `HELP_TEXT` 补齐 `claude-checkpoint` 并补烟测断言，以及落地 `docs/launch/v1.6-launch-kit.md` | discovered_from: Dual-Blind-README-Review-2026-12-28
- [x] `[HANDOFF-CAS-01]` **同机同分支 `handoff save` 可选乐观锁防覆盖（已合入 `main` `4322a81`，随 `v1.6.0` 交付）**：在既有 worktree 隔离、SQLite `BEGIN IMMEDIATE` 与任务/记忆/审批 `revision` CAS 基础上，为 CLI `ac handoff save` 增加可选 `--expected-handoff-id` 并发覆盖保护（不破坏既有默认用法）；跨机多端写入同步冲突统一归口挂起项 `AC-014`（`v1.7.0+` Event Log 增量同步 + 按实体分治冲突） | discovered_from: User-Review-2026-12-25
- [x] `[AUDIT-2026-12-20-PRE-RELEASE]` **四方交叉复核终局锁定清债指针（`v1.5.0` 正式发版全部 8 步收官 ✅）**：见 `docs/reviews/2026-12-21-full-history-audit-cross-review-card.md` §7.4 8 步终局序列——① **已完成**（人工 TTY 已确认 `mem_dec_readonly_secret` `lint=0/0/0`、为 `DOGFOOD-14D` 配置 `maxVerifyAttempts=1`、并验收关闭 `DOC-ONBOARD-01`/`ONBOARD-BROWNFIELD-01`/`UPGRADE-REGRESSION-01`）；② **已完成**（全局 `ac` 已钉住至仓外固定目录脱离主仓 `dist/`，最新 `ac backup` 已校验 `valid=true`）；③ **已完成**（Step 3 验证底座修复 + `test:eval-gates` 接入 CI/`prepublishOnly`）；④ **已完成**（B3 3 轮双盲审计 `4647e64` PASS 签收，`b457e6d` 归档）；⑤ **已完成**（`bfc1e56`/`a6218ed`：3 项 R3 Low + B4 + B5）；⑥ **已完成**（`bc53b49`，3-OS CI `51042707943` 3/3 PASS，Git tag + GitHub Pre-release + npm `@agentcarry/cli@1.5.0-rc.1` `next`，`UPGRADE-REGRESSION-01` 3/3 PASS）；⑦ **已完成（`PASS`）**（`docs/reviews/2026-12-22-v150-rc1-step7-four-cell-report.md`：48 次真模型执行 0/16 回归，`four-cell --strict --require-matrix v15` 原生 `PASS` exit 0）；⑧ **已完成（`v1.5.0` 正式发版）**（`6f78323`，与 `v1.5.0-rc.1` 零 `src/`/`test/` 差异，3-OS CI Run `51059715892` 3/3 PASS，Git tag `v1.5.0` + GitHub Release `latest` + npm `@agentcarry/cli@1.5.0` `latest` 已发布，后续推进 `DOGFOOD-14D` 2027-01-04 结案与 `B2`/`C2`） | discovered_from: Full-History-Audit-Cross-Review-2026-12-21
