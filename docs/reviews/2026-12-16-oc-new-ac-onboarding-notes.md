# 2026-12-16 oc-new 建库与 AC 使用讨论记录

## 背景

用户将 `oc-new` 建为独立项目并要求使用 AgentCarry 管理。过程中暴露的问题、处理决定和后续 backlog 记录如下，供 AC 产品化与后续新项目复用；本记录不改 AC 产品代码，也不作为运行时事实源（任务/交接/验证仍以项目 scope 的 AC SQLite 为准）。

## 讨论得出的问题与教训

1. **脚手架缺口**：`ac init`/`ac setup` 只创建 `.agentcarry/project.toml` 与 `AGENTS.md` 桥接，不生成 `README/PROJECT_SUMMARY/INDEX/HANDOFF/TASKS/SECURITY`，新项目容易漏文档。
2. **重复路径与状态分叉**：初期 `HANDOFF.md`、`PROJECT_SUMMARY.md` 先放 `docs/` 后放根目录，出现旧副本和旧引用；后续统一为根级唯一权威路径。
3. **导出范围有限**：`ac export-index` 只写 `.agentcarry/PROJECT_INDEX.md`；`ac task`/`ac handoff save` 不自动更新根级快照。`ac doctor` 可报 `DOC-05` 索引漂移，但不检查根级文档内容、断链、占位符与状态语义。
4. **状态快照滞后**：任务 done 后，根级 `HANDOFF.md`/`TASKS.md`/`INDEX.md`/`PROJECT_SUMMARY.md` 仍残留 `in_progress`/“待提交”等旧语句；技术验收通过不代表文档交付合格。
5. **文档门禁必须显式**：后来为 oc-new 增加 `tools/check_docs.py`，检查必需入口、链接、占位符、真实会话 ID、`TASKS.md` 与 AC 任务、`HANDOFF.md` 与活动交接及 `ac doctor`；并将其纳入新任务 `OC-004` 验收命令。
6. **受保护路径与提交顺序**：未提交 `.agentcarry/project.toml` 导致 `ac verify` 以 unexpected dirty test/config path 拒绝。必须先有干净基线提交；之后若补同步文档又需提交，容易破坏用户一次提交预期。流程上必须提前向用户说明提交职责和次数。
7. **人工审批的 TTY 边界**：`ac task set-policy --human-approved-policy` 在非交互 Agent 调用中报 `HUMAN_APPROVAL_REQUIRES_TTY`。Agent 不能伪造终端确认，应输出精确命令由人执行；批准后核对 `--expected-revision` 再 verify/done。
8. **验证证据树差异**：`ac verify` 证据绑定 `gitHeadSha`/`contentTreeDigest`。任务完成后的文档同步提交与验证时树不同，不能把旧证据冒充最终树已验证；需要明确区分，必要时新建任务重新验证最终树。
9. **宿主接入边界**：当前 OpenCode 侧主要依赖 `AGENTS.md` 桥接与技能提示，没有确定性 SessionStart/delta Hook 保证 Agent 每次自动执行 `ac prime`/claim/verify；因此必须用显式验收命令、人工审批和项目文档门禁兜底，不能假设 AC 调用自动发生。
10. **功能完整性不能混同产品宣称**：oc-new 只实测了核心治理 CLI（init/setup 识别、prime、task、人工 policy、verify、done、handoff、export-index、doctor、stats）。MCP `carry_*`、OpenCode 确定性 Hook、Memory 实际增改查/审批、UI、hibernate/wake、provenance、coldread、distill/import、多宿主/工作树完整矩阵尚未在该项目接入或验证；后续以 `OC-005`（oc-new 待办）分步补齐并记录不支持项。
11. **规范与产品分离**：先在项目文档/`PROC-02` 固化行为约束和 backlog，再由 AC 产品按授权实现；不在项目内私改 AC 产品代码，也不把未提交规范当已发布。
12. **归档边界**：历史脚本的硬编码临时路径、真实会话 ID、凭据与活动状态不得进入 Git 归档；归档保持只读并有校验和。

## 已落地的 AC 项目记录

- `AGENTS.md`：加入 `PROC-02` 启动与文档同步红线、宿主软约束兜底原则。
- `docs/project-management-standard.md`：完整规范与 12 条实操教训清单。
- `PROJECT_SUMMARY.md`：登记 `PROC-02`。
- `INDEX.md`：加入规范与本文档路由。
- `TASKS.md`：登记 `[DOC-ONBOARD-01]` backlog。
- AC SQLite 任务 `DOC-ONBOARD-01`（P2，`ready`）：模板脚手架、根级文档导出、`ac doctor` 文档漂移检查、`ac task done` 后索引刷新提示等产品化候选。

## 二轮补充（采用场景风险）

`docs/ac-onboarding-scenarios.md` 已补充尚未覆盖的采用风险与建议：AC 状态外部存储/备份与 CI 边界、空仓库 Git 身份与首提、会话目录迁移的旧上下文、并发 Agent/worktree 冲突、崩溃后脏树恢复、静态前缀/预算膨胀、版本兼容升级回滚、验收稳定性与 CI 分工、外部 Issue 双轨、verify 输出脱敏、归档体量权限、旧 handoff/证据树、最小档位与退出路径。它们应并入 `DOC-ONBOARD-01` / `ONBOARD-BROWNFIELD-01` 的验收清单。

## 升级后的回归要求

AC 产品能力补齐后，必须在已有 `oc-new`（brownfield）和临时新项目（greenfield）各跑一次升级回归：升前备份 state/配置与版本记录、旧任务/交接/证据可读、项目门禁与 `ac doctor` 通过、按 OC-005/OC-006 能力清单逐项验证、独立任务/提交留证并记录回滚与不支持项；详细步骤见 `docs/ac-onboarding-scenarios.md` 新增章节与 `UPGRADE-REGRESSION-01`。

## 交接验证记录要求

本次讨论确认：交接不是仅调用 `ac handoff save`，而是验收一环。保存后必须验证 `state=active`、`tokenCount<=500`、project/scope 匹配、done/next 非空、`HANDOFF.md` 与 `nextFirstAction` 同步、`TASKS.md` 与 AC 任务一致、`ac export-index`/`ac doctor`/项目文档检查/离线测试通过，并可由 `ac prime --changed` 冷启动读回。规范见 `docs/project-management-standard.md` 第 10 节；失败或存在未说明的未提交变更时不得宣称交接完成。

## 多视角风险登记

二轮视角补充（安全威胁模型/审批身份、状态备份迁移与删除、Monorepo/多 worktree/跨平台、团队协作、验证质量与覆盖、UX/最小档位/指标、规则冲突、`oc-new` 原型成熟度）已单独登记在 `docs/ac-adoption-risk-register.md`，归口 `ADOPTION-RISK-01`；不将这些未实现能力误写为现有保障。

## 后续解决清单（不自动执行）

- AC 产品化：按 `DOC-ONBOARD-01` 设计并评审（需产品任务与测试），不依赖特定宿主。
- oc-new：按 `OC-005` 逐项接入 MCP、Hook、Memory、UI、Hibernate/Wake、Provenance、Coldread、Import、跨作用域隔离，并以新任务/提交验证最终树与文档门禁。
- 每次新项目启动必须执行 `PROC-02`，至少运行 `ac doctor`、项目文档检查和当前任务验收命令；若流程需要额外提交，先取得用户明确授权。
