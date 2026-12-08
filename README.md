# AgentCarry（智续）

> **Cross-agent continuity, anti-bloat summary governance, and deterministic security guardrails — Local-First.**  
> 跨工具、防漂移、安全可控的 AI Agent 项目接续与治理引擎。

## 项目定位
让 Claude Code、Codex、Cursor、Antigravity、Gemini CLI 等任意 AI Coding Agent 在**长会话、跨会话、长项目与多项目并行**场景下：
- **永不失忆**：跨会话、跨工具无缝接班（结构化交接 + 不可变 ADR 决策与被否决方案账本）
- **摘要不膨胀**：L0–L3 四层冷热分层 + Token 硬预算动态编译 + 强制 `origin_why` 来源注释 + 命中率剪枝
- **多项目不串味**：一等公民级任务挂起（`suspend`）与项目休眠恢复胶囊（`hibernate / wake`），代码层硬隔离
- **执行不越权**：4 重确定性安全护栏（跨项目硬隔离、防 MemoryTrap 持久化投毒写前安检、防假完成验证门禁、高危命令拦截）

## 核心文档
- 🗺️ L1 项目摘要总图：[项目摘要.md](项目摘要.md)
- ✅ 结构化待办与验收：[TASKS.md](TASKS.md)
- 📘 详细项目策划书：[docs/project_proposal.md](docs/project_proposal.md)
- 🔎 全网调研与竞品分析：[docs/research_report.md](docs/research_report.md)
- 💬 立项研讨会话纪要：[docs/sessions/2026-12-08-kickoff.md](docs/sessions/2026-12-08-kickoff.md)
- 🧭 仓库 Agent 规范与交接：[AGENTS.md](AGENTS.md) · [HANDOFF.md](HANDOFF.md)
