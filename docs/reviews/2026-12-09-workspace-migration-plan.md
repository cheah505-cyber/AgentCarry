# `~/Projects/` 工作区接管与 `_control` 退役迁移方案卡

- **制定日期**：2026-12-09（+08:00）
- **前置条件核验**：`AC-009`（`ac hibernate/wake`）与 `AC-011`（`ac doctor --workspace`）均已交付并全绿；2026-12-09 对 `<workspace-root>` 实测只读 `ac doctor --workspace <workspace-root>` 已扫描全部 4 个 Git 仓库，返回 `errors=0, warnings=0`。
- **执行纪律**：**本文档为待审批迁移方案，未获用户逐阶段明确确认前，严禁改动 `~/Projects/_control`、`~/Projects/网安`、`~/Projects/shiftgate` 或 `~/.claude`/`~/.codex` 全局配置。**

---

## 1. 能力对照矩阵（确认零退化）

| 原 `~/Projects/_control` 护栏 | AgentCarry 对应替代能力 | 零退化验收状态 |
| :--- | :--- | :--- |
| 1. 跨项目脏树对照 | `ac doctor --workspace ~/Projects`（`WS-01`） | **已实现并实测通过**（扫描 4 仓） |
| 2. 远端 `0/0` 同步门禁 | `ac doctor --workspace ~/Projects`（`WS-02`） | **已实现并实测通过** |
| 3. L0 全局配置专名串味扫描 | `ac doctor --workspace ~/Projects`（`WS-01/WS-03` + `DOC-01`） | **已实现并实测通过** |
| 4. `项目摘要.md` §0–§4 防膨胀与 120 行硬上限 | `ac doctor`（`DOC-06`）+ `ac prime` + 单向只读 `ac export-index` | **已实现并实测通过** |
| 5. 多项目挂起/切换防串味 | `ac hibernate` / `ac wake` + 独立 `state.db` 按 `project_id`/`scope_id` 隔离 | **已实现并实测通过** |

---

## 2. 三阶段渐进迁移步骤（可随时中止/回滚）

### 阶段 M1：本仓（`AgentCarry`）率先 Dogfooding（风险：极低）
1. 在 `<repo-root>` 运行 `ac init --slug agentcarry`，生成 `.agentcarry/project.toml` 并提交。
2. 运行 `ac import --dry-run` 预览从 `AGENTS.md` 提取的规则，按需导入为 `proposed` 并经 `ac ui` 或 CLI 审核晋升核心 L1 规则。
3. 将 `ac` 链接为全局可用命令（`npm link` 或写入 `~/.local/bin/ac` 包装脚本），确保任意项目目录下可直接运行 `ac doctor --workspace ~/Projects`。
- **验收标准**：`ac prime`、`ac doctor --workspace ~/Projects`、`ac ui` 在本仓均零报错通过。

### 阶段 M2：活跃兄弟仓逐一接入（`网安`、`shiftgate`；风险：低）
> 逐仓执行，**每仓独立确认**，不批量脚本改写。
1. 对目标仓先跑只读 `git status -sb` 与 `ac doctor --cwd <repo>` 确认基线干净。
2. 在目标仓执行 `ac init`（仅新建 `.agentcarry/project.toml`，**不覆盖**已有 `AGENTS.md`/`项目摘要.md`/`HANDOFF.md`）。
3. 可选在目标仓 `AGENTS.md` 末尾追加 `ac adapter agents-bridge` 输出的桥接段落，并运行 `ac export-index` 验证单向快照导出。
4. 切出该仓前运行 `ac hibernate --reason "..."`；切回时运行 `ac wake`，验证跨仓零串味。
- **验收标准**：`ac doctor --workspace ~/Projects` 全部仓 `initialized=true` 且 `errors=0`；`ac ui` 多项目总览正确列出全部已接入项目。

### 阶段 M3：`_control` 只读归档与退役（风险：低，可逆）
1. 连续 1 周使用 `ac doctor --workspace ~/Projects` + `ac hibernate/wake` + `ac ui` 替代 `_control` 手工巡检且无任何缺失能力。
2. 将 `~/Projects/_control` 标记为只读历史归档（在 `_control/README.md` 顶部加“已由 AgentCarry 接管，本目录仅作历史参考”说明），**不物理删除**直至确认完全不再查阅。
- **验收标准**：日常多项目切换与健康巡检 100% 由 `ac` 完成，零手工复制粘贴上下文。

---

## 3. 回滚方案（零数据损失）

- **单仓回滚**：删除该仓 `.agentcarry/` 目录并从 `AGENTS.md` 移除桥接段落即可；原有 `项目摘要.md`、`HANDOFF.md`、`TASKS.md` 与 Git 历史完全未受破坏（`~/.agentcarry/projects/<id>/state.db` 保留只读备份，随时可删除）。
- **工作区回滚**：因阶段 M3 仅将 `~/Projects/_control` 标为历史归档而不物理删除，随时可直接恢复原 `_control` 巡检流程。
