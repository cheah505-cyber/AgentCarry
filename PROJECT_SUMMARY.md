# AgentCarry（智续）项目地图

AgentCarry 是本地优先、跨工具中立、安全优先的 AI Agent 项目连续性与治理引擎，提供 CLI、MCP、Hooks 和轻量本地控制台。

## 职责分层

- 动态状态以 SQLite（`ac handoff show` / `ac task list --all`）与自动只读投影 `.agentcarry/PROJECT_INDEX.md` 为准；`HANDOFF.md` 仅为永久导航指针，`TASKS.md` 仅存活跃路线图与里程碑索引（已结案历史无损归档于 `docs/archive/`）。
- 长期必读规则见 `AGENTS.md` 与 L1；作用域规则按需由 L2 提供。本文件仅存低频静态地图。
- 历史里程碑见 `docs/reviews/` 与 `docs/archive/`；实时交接查 `ac handoff show`。

## 长期决策与禁区

| 编号 | 决策 | origin_why | trigger_cond |
| :--- | :--- | :--- | :--- |
| DEC-01 | CLI 一等入口，MCP 按需查询，Hooks 与轻量面板补充 | 单靠 MCP 容易在长会话遗忘 | 架构与宿主适配 |
| DEC-02 | SQLite 为动态事实源，Git Markdown 只读投影，不反向授信 | 文件变化不能证明可信状态 | 数据层与 worktree 隔离 |
| DEC-03 | State-First 与同事务事件日志，保留稳定 ID、作用域、修订和内容哈希 | 避免过早引入分布式复杂度 | Schema 与迁移 |
| DEC-04 | 代码强制治理边界，验证证据绑定内容与命令版本；治理不是 OS 沙箱 | 同 UID 可绕过 Hook，验后改动会使证据失效 | 写入、验收与审批 |
| DEC-05 | TypeScript、Node ≥24 LTS（CI 为 Node 24）、SQLite 与官方 TS MCP SDK | 避免原生模块编译和过度拆包 | 技术栈与分发 |
| DEC-06 | 静态前缀确定性稳定，动态现场尾部追加；L1 有证据与预算约束；严守 MCP 7 工具上限与零 `project.toml` 破坏性新键 | 防止缓存失效、旧客户端崩坏与规则/工具面膨胀 | prime、Hook、MCP、Manifest 与 L1 |
| DEC-07 | Quality-First 质量零退化前提：所有功能改进与 Token 优化均以工作质量为前提，禁止以牺牲质量换省耗 | 防止为压低 Token 或篇幅削弱正确性、规则完整性与一次做对率 | 全部需求评审、Token 优化、Benchmark 与功能演进 |
| NO-01 | 不做通用记忆中间件 | 缺乏差异化 | 需求评审 |
| NO-02 | Phase 1 不引入向量库、重型 UI、通用 Shell 拦截或云端强依赖 | 单人项目聚焦跨宿主接班 | MVP 选型 |
| NO-03 | 不向模型暴露自由切换项目、作用域、操作者或审批覆盖 | 防跨项目串味与提权 | MCP 和 CLI 参数 |
| NO-04 | 不引入后台常驻 LLM Observer、Sleep-time Agent 或内置模型 API Key | 保持单包零 Key、可审计与确定性代码治理边界（`DEC-04`） | 自动摘要、后台整理与异步记忆评审 |
| NO-05 | 不做时间衰减自动遗忘、自动 demote、基于 `verify` 通过率自动淘汰规则或模糊语义自动判冲突 | 稳定红线长期未触发不等于失效，误删/误裁违背 `DEC-07` | 记忆生命周期、防腐烂与冲突治理评审 |
| NO-06 | 导出只读视图永不作为 `ac import` 来源、永不进入静态前缀，无实证不建多页 Wiki 或默认持久目录投影 | 防第二事实源、信任边界旁路与缓存污染（`DEC-02`/`DEC-06`） | 任何导出形态、Wiki 或历史检索提案 |
| PROC-01 | 双盲审计由用户手动派单，按风险分级触发：改及 `host-native-mcp.ts`、`setup*.ts`、Hook `protocolOutput`、`mcp/server.ts`、Schema 迁移、`verify/`、`security/`、`write-gate.ts` 或审批写入面（`approval-commands.ts`、`cli/shared.ts`、`ui/server.ts`）须在发版前独立过审，卡片头部绑定 `audited_range=<sha>..<sha>` 且原文脱敏入 `docs/reviews/`（后续高风险差异不继承旧 PASS）；2026-12-21 四方终审前向追认保留 V16-M3/M4（`35b283e`/`1539312`，不伪造历史解禁），须经 B3 定向审计 PASS 方可进正式版 | 防止安全写入面与语义变更出现审计断档或原文空心化（2026-12-21 四方交叉复核终局锁定；2026-12-28 补录审批写入面） | 阶段收尾审计、高风险代码变更与发版前检查 |
| PROC-02 | （可选重治理参考）主动选择多文档强治理的项目可按单一权威路径、事实源分层、交接验证与提交授权执行；**不作为 AC 默认接入要求** | 防止 7 文档流程税反噬 AC 零摩擦体验，同时保留重治理项目实操教训（2026-12-16 三方交叉裁决） | 强治理项目按需参考 |

## 文档路由与验证

- `AGENTS.md`：仓库规范；`HANDOFF.md`：永久交接导航指针；`TASKS.md`：活跃路线图与里程碑索引（历史归档见 `docs/archive/`）。
- `docs/project-management-standard.md`：可选重治理项目文档同步与交接参考（`PROC-02`）。
- `docs/ac-onboarding-scenarios.md`：大型项目中途接入与新项目从零部署 AC 的产品剧本及能力缺口。
- `docs/ac-adoption-risk-register.md`：AC 采用风险登记（安全/状态生命周期/大项目 scope/团队/验证/UX/原型成熟度）与优先级建议。
- `docs/project_proposal.md`：策划；`docs/research_report.md`：调研；`docs/reviews/`：历史评审。
- 最小验证：`npm run typecheck`、`npm test`；基准：`npm run evals`。
