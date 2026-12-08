# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-08
- **Stage**: Phase 0 进行中（`AC-001`、`AC-002` 已完成并推送至私有仓 `cheah505-cyber/AgentCarry` → 启动 `AC-003`）
- **Branch / Workspace**: `<repo-root>`

## 已完成（Done）
1. 完成全网深度调研 → `docs/research_report.md`。
2. 完成正式定名（`AgentCarry` / 智续，CLI `agentcarry` / `ac`）与项目策划书（已修订至 v1.2）→ `docs/project_proposal.md`。
3. 建立 Day 0 狗粮治理文档：`项目摘要.md`、`TASKS.md`、`docs/sessions/`。
4. 完成 **Codex + GLM 双盲独立 Pre-Phase 0 评审**并归档交叉裁决 → `docs/reviews/2026-12-08-codex-pre-phase0-review.md`。
5. 完成 **`AC-001` 全部核心拍板**并回写 `项目摘要.md`（`DEC-02` ~ `DEC-06`）与 `TASKS.md`：
   - 技术栈：`TypeScript + Node 24 LTS + 单包模块化目录 + 薄 DbAdapter(node:sqlite) + 官方 TS MCP SDK(stdio)`，禁用 `better-sqlite3`。
   - 数据边界：SQLite 存 `~/.agentcarry/projects/<project_id>/state.db`（按 `worktree/branch` 隔离现场）为动态事实源；Git 放 `project.toml`/ADR/只读 `PROJECT_INDEX.md`，**彻底禁止 Markdown 自动反向写回**。
   - 范围收敛：Phase 0/1 按 v0.1a（第 1–2 周极速打穿接班与版本化验收闭环）→ v0.1b（第 3–4 周叠加 L1 零和防膨胀、核心安全与 MCP）两段式推进。

6. 完成 **`AC-002`** 单包模块化 TypeScript 骨架搭建（`package.json`、`tsconfig.json`、`src/{core,security,adapters,mcp,cli}`、`test/cli.test.ts`），已在 Node `v24.23.0` 上通过 `typecheck`、`test`（5/5）与 `ac --help` 验证；已将 `docs/sessions/*.transcript.jsonl` 写入 `.gitignore`。

## 关键已否决事项（What NOT to Do）
- ❌ **不做纯通用记忆中间件**（如 Mem0 模式，易被大厂原生记忆吞噬）。
- ❌ **MVP Phase 1 不做向量数据库、不做重型前端、不做云同步、不做通用 Shell 拦截器、不建 7 包空 Monorepo**。
- ❌ **彻底禁止 Markdown 哈希变化自动写回 SQLite 并授人类信任**，绝不向模型暴露可自由切换 `project_id` 的参数。
- ❌ **不靠 Prompt 软约束充当安全边界**，且明确声明 Hook/MCP 为治理护栏而非 OS 沙箱。
- ❌ **已排除重名**：`AgentContextGuard`/`ContextGuard`、`AgentRelay`、`AgentBaton`、`Cairn`、`Waymark`、`Binnacle`、`Keelgate`、`续境` 等。

## 待确认项（Open Questions）
- *暂无阻塞项*

## 下一步第一动作（Next First Action）
认领 `TASKS.md` 中的 `AC-003`：落地薄 `DbAdapter(node:sqlite)` 与 v0.1a 极简 SQLite WAL Schema（`projects` / `scopes` / `tasks` / `handoffs` / `audit_events`）及同事务事件日志。
