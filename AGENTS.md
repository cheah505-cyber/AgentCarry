# AgentCarry（智续）仓库 Agent 规范

> 遵循“地图而非领土”原则：本文件严控篇幅，仅放全局红线与文档路由指针，细则按需查阅对应文件。

## 1. 会话启动必读顺序
1. `AGENTS.md`（本文件：规范与红线）
2. `项目摘要.md`（L1 热区总地图：定位、已定决策与禁区、文档路由、活跃焦点）
3. `HANDOFF.md`（L0 瞬时交接棒：当前进度、未决问题与下一步第一动作）
4. 执行具体开发任务时按需读取 `TASKS.md`（待办状态机与验收标准）

## 2. 项目一句话定位
**AgentCarry（智续）** 是本地优先（Local-First）、跨工具中立、安全优先的 AI Agent 项目连续性与治理引擎（CLI `ac` + MCP + Hooks + 轻量本地 Web/TUI 控制台），解决长会话/跨项目漂移、摘要膨胀、多项目挂起切换与持久化记忆投毒。

## 3. 核心架构与研发红线（不可静默违反）
- **单人项目克制原则**：MVP Phase 1 严禁引入重型基础设施（无向量库、无云端强依赖），坚持 `SQLite WAL + Append-Only Event Log + Git Markdown 投影` 混合双态。
- **Day 1 预留铁律**：所有核心业务表必须保留 `workspace_id`, `project_id`, `actor_type`, `actor_id`, `trust_level`, `provenance_event_id`, `hlc_ts`, `content_hash`，支撑未来多机同步与多租户演进。
- **确定性安全优先**：安全边界由代码与 Hook 强制执行，绝不依赖 Prompt 软约束；绝不把 `project_id` 暴露给模型自由跨项目切换。
- **防膨胀铁律**：写入摘要/规则必须附带 `origin_why`（触发原因/失败来源）与 `trigger_cond`（触发场景）；已废弃决策只标记 `superseded`，不静默覆盖。
- **验证闭环**：声称任务完成前必须跑通确定性测试/检查并给出原始输出；不可逆操作（删除、覆写、提交、推送）前须向用户确认。

## 4. 关键文档指针
- L1 项目总地图：`项目摘要.md`
- 结构化待办与验收：`TASKS.md`
- 详细项目策划书：`docs/project_proposal.md`
- 全网调研与痛点报告：`docs/research_report.md`
- 立项会话完整纪要：`docs/sessions/2026-12-08-kickoff.md`
