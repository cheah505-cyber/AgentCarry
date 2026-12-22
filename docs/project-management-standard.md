# AC 项目启动与文档同步规范（PROC-02 · 可选重治理参考）

> **状态标注（`superseded` 默认适用范围 · 2026-12-16 三方交叉裁决 / 2026-12-22 B5 收口）**：本规范作为“所有 AC 项目默认基线”的原定位已 **`superseded`**，降级为**可选的重治理项目参考**，**不是** AgentCarry 的默认接入要求。普通项目与大仓默认只需 `.agentcarry/project.toml` + 轻量 `AGENTS.md` 桥接 + 本地 SQLite（通过 `ac setup` 一键接入），**无需**创建 7 个根级 `.md` 或手写文档门禁脚本；第 7 节原列 `ac export-docs`、默认 7 文档模板生成与 `ac doctor` 默认缺文档门禁已正式 **`superseded`（否决）**（参见 `docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §6）。
> **适用场景**：主动选择强文档治理的项目在进行新项目 `ac init`、新会话启动、任务状态变化、交接更新、验收/关闭任务，以及根级文档或 `.agentcarry/PROJECT_INDEX.md` 变更时参考。  
> **来源**：`oc-new` 建库时发现根级文档缺失、重复副本、状态快照滞后、提交顺序返工；完整实录见 `docs/reviews/2026-12-16-oc-new-ac-onboarding-notes.md` 与 `oc-new` 归档记录。两种采用场景与产品缺口见 `docs/ac-onboarding-scenarios.md`。  
> **原则**：AC SQLite 是运行时事实源；根级 Markdown 是地图/快照；任何状态变化都必须有明确的同步动作和验证证据，不能依赖记忆。

## 1. 必要文件与唯一路径

新项目根目录至少具备：

| 文件 | 责任 |
|---|---|
| `AGENTS.md` | 会话入口、操作红线、文档路由、授权边界 |
| `README.md` | 面向使用者的定位、安装/试用、验证 |
| `PROJECT_SUMMARY.md` | 低频项目地图、证据边界、长期决策 |
| `INDEX.md` | 文档、代码、数据、证据导航 |
| `HANDOFF.md` | 当前交接快照；运行时以 `ac handoff show` 为准 |
| `TASKS.md` | 待办/验收快照；运行时以 `ac task list --all` 为准 |
| `SECURITY.md` | 信任边界、敏感数据、事故处理 |
| `.agentcarry/project.toml` | AC 项目身份，提交到 Git |
| `.agentcarry/PROJECT_INDEX.md` | 仅由 `ac export-index` 生成的只读投影 |

规则：同一职责只保留一个权威路径；`docs/` 放研究与专题，不再放根级文件的重复副本。若保留专题副本，必须显式标为归档/只读并避免状态分叉。

## 2. 事实源与快照边界

1. **任务、交接、验证证据、事件和写入门禁**：以 AC SQLite 和 `ac` CLI 查询为准。
2. **自动导出索引**：`.agentcarry/PROJECT_INDEX.md` 只读、单向 `ac export-index`；不可手改或反向授信。
3. **根级 `HANDOFF.md` / `TASKS.md`**：可读快照，必须标注生成/核对时间及“以 AC 为准”；状态变化后更新快照，不得把快照当作审批或完成证据。
4. **`PROJECT_SUMMARY.md`**：只放低频稳定定位、边界、决策与路由，不放瞬时任务状态。
5. **研究/实验数据**：保留原始失败、冷读、缺测与来源；新实验独立编号，不覆盖历史证据。

## 3. 新项目初始化顺序

```bash
mkdir <project> && cd <project>
git init -b main
ac init --slug <project>
ac setup --apply                 # 创建 AGENTS.md 桥接（若项目未自备入口）
# 补齐根级模板：README/PROJECT_SUMMARY/INDEX/HANDOFF/TASKS/SECURITY
ac prime --changed
ac doctor
```

- 初始化后先做一份干净的基线提交，尤其包含 `.agentcarry/project.toml`、受保护测试/配置文件；否则 `ac verify` 会因未跟踪/脏的受保护路径阻断。
- 新项目第一个任务通常用于“归档/脚手架/验收入口”，需写清验收命令并包含文档检查；不要把脚手架、归档和未知真实实验混在同一任务。
- 真实线上实验、凭据、安装全局宿主、改写历史、提交/推送均须单独明确授权；验收政策必须由人在交互 TTY 中确认，Agent 不得自动确认或绕过。

## 4. 每个会话的规范流程

```bash
ac prime --changed
ac doctor
ac task list --all
ac handoff show
```

随后按 `AGENTS.md` → `PROJECT_SUMMARY.md` → `HANDOFF.md` → 当前任务相关文件读取。开始具体工作前：

1. 建立或认领任务，明确范围、验收命令、预算/样本和暂停点。
2. 先核对当前工作树和文档状态，保留已有用户改动。
3. 修改代码/数据/文档；不得把运行中的 `state/`、数据库、真实 ID 或凭据加入仓库。
4. 状态变化后同步根级快照与 `.agentcarry/PROJECT_INDEX.md`。

## 5. 任务状态变化后的同步清单

以下任一事件都会让快照可能过期：`task add/claim/suspend/resume/verify/done/cancel`、`handoff save`、`export-index`、受保护配置/模型/安装状态变化。

完成后至少执行：

```bash
ac export-index
ac doctor
```

并检查：

- `ac task list --all` 与 `TASKS.md` 一致；
- `ac handoff show` 与 `HANDOFF.md` 一致；
- `INDEX.md` / `PROJECT_SUMMARY.md` 不含“尚未提交”“待批准”“in_progress”等过期状态；
- 根级文档不存在重复副本、断链、空章节、TODO/占位符；
- `git status` 与预期提交边界一致，区分已授权提交与未提交改动。

若项目尚未提供自动导出，需运行项目自己的文档检查脚本或人工逐项核对；验收命令宜包含该检查，否则技术测试通过不代表文档交付物一致。

## 6. 提交与验收顺序（避免返工）

1. 若受保护文件尚未干净提交，先做经授权的最小基线提交（只包含必要受保护配置/初始归档）。
2. 在交互终端由人批准任务验收政策。
3. 运行 `ac verify <id>`，确认退出码、证据绑定内容和验证期间无改动；再执行 `ac task done <id>`。
4. 执行 `ac export-index` 并同步根级快照；根据授权提交文档/索引同步。
5. **不得**把一次提交授权解释为多次提交、改写历史或推送授权；若流程预计需要两次提交，应在开始前告知用户并拆清这两次提交的职责。

## 7. 产品化改进 backlog（历史提案 — 下列默认文档脚手架与导出项已于 2026-12-16 裁决 `superseded`）

> **裁决说明（`superseded`）**：按 2026-12-16 裁决（`NO-06`），以下前 3 项已否决不再进入默认产品实现，仅作历史溯源留存：

- ~~`ac init` / `ac setup` 可选生成根级 7 文档模板~~（`superseded`）
- ~~`ac export-index` 增加根级快照导出或 `ac export-docs`~~（`superseded`）
- ~~`ac doctor` 增加根级入口文档缺失与占位符默认噪音门禁~~（`superseded`）
- `ac task done` 后明确提示 `.agentcarry/PROJECT_INDEX.md` 过期（保留观察）
- 与 `oc-new` 等具体项目解耦，产品能力不依赖某一个宿主/模型缓存实现（已落实）

## 8. oc-new 建库实操教训清单（必须预防）

1. **根级文档不是 AC 生成物**：`ac init`/`ac setup` 只建立项目绑定与 `AGENTS.md` 桥接；`README/PROJECT_SUMMARY/INDEX/HANDOFF/TASKS/SECURITY` 必须显式建模板并检查，否则首次任务就缺入口。
2. **不要把同一文档放两份**：初版把 `HANDOFF.md`/`PROJECT_SUMMARY.md` 留在 `docs/` 后又复制到根目录，旧路径和旧状态产生分叉；统一根级唯一权威路径，专题文档放 `docs/`。
3. **`ac export-index` 只写 `PROJECT_INDEX.md`**：任务或交接变化后不会自动更新根级 `HANDOFF.md`/`TASKS.md`/`INDEX.md`，必须手动或脚本同步；未同步时 `ac doctor` 会报 `DOC-05` 过期索引，但不会检查根级文档内容。
4. **`ac doctor` 通过不等于文档交付合格**：它检查 AC 自身规则与导出索引；不会检查根级必需文件、断链、占位符、过时状态或验收命令覆盖范围。需要项目级文档门禁（如 `tools/check_docs.py`）并纳入验收。
5. **受保护路径导致验证前提交**：未提交/未跟踪的 `.agentcarry/project.toml` 或受保护测试/配置会让 `ac verify` 以“unexpected dirty test/config path”拒绝；必须先建立干净基线提交。若随后又要提交文档同步，会产生第二次提交，必须提前向用户说清并取得每次授权。
6. **人工政策不能非交互绕过**：`ac task set-policy --human-approved-policy` 在 Agent 非交互调用中报 `HUMAN_APPROVAL_REQUIRES_TTY`；Agent 不应伪造 TTY，应输出精确命令由人在交互终端确认，并核对 `--expected-revision`。批准后才 `ac verify`、`ac task done`。
7. **`ac task done` 不自动同步根文档**：完成后要 `ac export-index`、更新 `TASKS.md`/`HANDOFF.md`/`INDEX.md`/`PROJECT_SUMMARY.md` 的状态并重跑文档门禁；否则会出现“任务 done、文档仍写 in_progress/待提交”的漂移。
8. **证据绑定验证时的树**：`ac verify` 证据包含 `gitHeadSha` 与 `contentTreeDigest`；验证后改文档、同步提交会产生不同的 HEAD/树，不得把旧树证据说成当前最终树已验证。需要区分并明确最终收口提交，必要时对新文档/新工具建立后续任务重新验证。
9. **宿主软约束不是硬门禁**：当前 OpenCode 侧通过 `AGENTS.md` 桥接与技能引导，未看到可保证每次 session-start 自动执行 `ac prime`/`ac task claim`/`ac verify` 的确定性 Hook；不能假设 Agent 一定遵守，必须用明确的验收命令、人工审批与检查脚本兜底。
10. **验收命令覆盖面就是证据边界**：`OC-001` 的技术验收通过时，根级文档仍有“未提交/待批准”过期描述；后续新增文档门禁后，才应把 `check_docs` 纳入新任务验收。任何未被 acceptanceCommand 覆盖的交付物都不可声称已由 AC 验证。
11. **规范化规范本身也要进入待办**：规范、文档模板和产品能力分离：本次先落 `docs/project-management-standard.md` 与 backlog `DOC-ONBOARD-01`，不在项目中偷偷改 AC 产品代码；后续产品化再按任务与审批实施。
12. **归档脚本不等于可复现入口**：旧临时路径、真实会话 ID、活动 `state/` 与凭据不得进入 Git 或归档；历史证据只读并在导航中标明边界。

## 9. 最小验收示例

```bash
python tools/verify.py && python test_local.py
ac doctor
ac export-index
```

若项目有 `tools/check_docs.py`（或其他文档一致性检查），应把它加入验收命令或任务完成清单；本规范要求的是可验证一致性，不要求所有项目使用同一种脚本语言。

## 10. 交接完整性与冷启动验证（验收的一环）

暂停、切换主机或开始新会话前，必须把交接当作可验证交付物，而不是只执行一次 `ac handoff save`：

1. **保存内容完整**：`doneSummary`、`nextFirstAction`、未决问题/阻塞、当前任务/分支/scope、未提交改动有明确说明；`ac handoff show --json` 确认 `state=active`、`tokenCount<=500`、project/scope 与当前目录匹配、done/next 非空，且不包含密钥/真实会话 ID。
2. **快照同步**：`HANDOFF.md` 包含与 AC handoff 一致的 `nextFirstAction` 原文和任务状态，`TASKS.md` 与 `ac task list --all` 一致，执行 `ac export-index`。
3. **冷启动读回**：新会话/新 Agent 仅凭 `ac prime --changed`、`HANDOFF.md`、`TASKS.md` 能判断下一步；确认 prime 输出包含 active handoff；可选用 `ac coldread prompt` 做跨宿主冷读回归。
4. **门禁验证**：运行项目文档检查（如 `tools/check_docs.py`，需检查 handoff 的 state/token/scope/next 与 HANDOFF 一致性）、项目测试/离线校验、`ac doctor`；这些应与任务验收命令或收尾清单一起执行。
5. **记录结果**：在交接/验收记录中写明命令、退出码、token 数、通过项与未通过/阻塞项；失败不得宣称交接完成。`git status` 未提交变更必须明确列出并标明是否已获提交授权；禁止用旧验证证据冒充最终树。

以上验证属于交付验收的一环（`PROC-02`），适用于新项目、brownfield、升级回归和日常暂停；未验证的 handoff 不得作为跨会话继续工作的依据。本次跨项目交接与新项目首次交接的实际验证记录见 `docs/reviews/2026-12-16-cross-project-and-first-handoff-dogfood.md`。
