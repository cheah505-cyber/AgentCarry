# 2026-12-16 跨项目交接与新项目首次交接 Dogfood 验证

## 验证范围

本次记录两种真实场景，作为 `DOGFOOD-14D` 与 `PROC-02` 交接验收的数据点；不把单次通过外推为所有宿主/长期稳定保证。

| 场景 | 起点 | 终点 | 目的 |
|---|---|---|---|
| A 跨项目交接 | AgentCarry 主仓长期审计/实现会话 | 独立项目 `oc-new` | 验证会话目录迁移后 AC scope 隔离、交接不串库、原仓改动不被覆盖 |
| B 新项目首次交接 | `oc-new` 从空仓库 `ac init`/`ac setup` | 首次保存 handoff 并准备休眠 | 验证新建 AC 项目的任务/验收/文档门禁/交接闭环 |

## A. 跨项目交接验证

环境与动作：

- 会话工作目录由 `<workspace-root>/AgentCarry` 迁移到 `<workspace-root>/oc-new`；会话上下文仍保留旧讨论，因此必须重新 `ac prime --changed` 并读取新项目入口。
- 两个仓库分别拥有独立 `.agentcarry/project.toml`、独立 AC project/scope 和独立 SQLite 状态；未复制或切换 project_id，未复制原仓 SQLite、tasks 或 handoff。
- 原 AgentCarry 仓库既有的未提交审查卡/HANDOFF 改动保留不动；新项目只接收独立建库与归档内容。

验证结果：

- `AgentCarry` handoff：`state=active`、token `388/500`、project/scope 与当前目录匹配、done/next 非空；`ac doctor` 0/0。
- `oc-new` handoff：`state=active`、token `294/500`、project/scope 与当前目录匹配、done/next 非空；`ac doctor` 0/0。
- 两个项目 `TASKS.md` 各自对应本 scope 的 AC 任务；`ac prime --changed` 各自输出本 scope/active handoff，未混入对方任务或 handoff。
- 双方均有未提交文档变更：不跨项目暂存、不自动提交、不推送；各自 handoff 明确列出变更与待授权项。

**结论**：跨项目交接的 scope 边界和状态隔离通过；未验证真实多用户/多机同步（本机单人环境），该缺口已登记。

## B. 新项目首次交接验证（oc-new）

实际闭环：

1. `git init -b main` + `ac init --slug oc-new` + `ac setup --apply` 建立项目绑定与 AGENTS 入口。
2. 归档历史研究/原型/数据，建立 `AGENTS/README/INDEX/PROJECT_SUMMARY/HANDOFF/TASKS/SECURITY` 与 `docs/` 专题。
3. 首次受保护路径干净提交后创建 `OC-001`；人工在交互 TTY 批准验收政策；`ac verify OC-001` 退出 0，`ac task done OC-001`。
4. 为避免文档过期，新增 `OC-004` 与 `tools/check_docs.py`，将文档/任务/交接/`ac doctor` 检查纳入验收；`ac verify OC-004` 退出 0，`ac task done OC-004`。
5. 登记 `OC-002/003/005/006/007/008` 待办；保存 active handoff 并同步 `HANDOFF.md` 的 `nextFirstAction`、`TASKS.md` 和 `.agentcarry/PROJECT_INDEX.md`。
6. 执行交接验证：
   - `ac handoff show --json`：`active`、token `294/500`、scope/project 匹配、done/next 非空；
   - `ac prime --changed`：输出包含 active handoff；
   - `python tools/check_docs.py`：15 个 Markdown、10 个必需入口、链接/占位符/敏感 ID/任务快照/handoff 同步/doctor 全部 PASS；
   - `python tools/verify.py`：PASS；`python test_local.py`：PASS；`ac doctor`：0 errors / 0 warnings；
   - 本地提交 `0cf7e3e`、`27c5e77`、`5393e1c`、`ae6bdce` 为历史分阶段提交，当前后续文档/工具变更尚未提交，handoff 已明确该边界。

**结论**：新项目首次交接闭环可用，但依赖人工执行 `ac handoff save`、`ac export-index` 与文档同步；在缺少确定性宿主 Hook 的 OpenCode 上仍属于 AGENTS 软约束。验收证据与最终文档同步树差异仍需后续任务覆盖。

## Dogfood 结论与后续

- 本次验证证明 `PROC-02` 的“交接完整性与冷启动验证”可操作，并应作为每次暂停/升级回归的验收环。
- 仍需补齐：备份/恢复演练、真实跨宿主冷读（`ac coldread`）、多 Agent 并发交接、团队/跨机状态同步、自动文档/索引同步、确定性宿主 Hook。归口 `DOC-ONBOARD-01`、`ONBOARD-BROWNFIELD-01`、`ADOPTION-RISK-01` 与 `UPGRADE-REGRESSION-01`。
- 本次没有修改 AC 产品代码，没有跨项目复制状态，没有提交或推送；后续提交须按各项目独立授权。
