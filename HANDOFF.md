# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-08
- **Stage**: Phase 1 / v0.1a（`AC-005` + `AC-006` + Codex/GLM 双盲体检闭环修复）已验收并提交至本地 `main`（32/32 全绿） → 准备启动 `v0.1b`（`AC-007`）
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

6. 完成 **`AC-002`** 单包模块化 TypeScript 骨架搭建，完成本仓双提交（`3231e39`、`548a865`）并建立私有 GitHub 仓 `https://github.com/cheah505-cyber/AgentCarry` 完成推送。
7. 完成 **`AC-003`** 数据库底座：`src/core/db/node-sqlite-adapter.ts`、`src/core/db/migrations.ts`、`src/core/db/state-store.ts` 及 `test/state-store.test.ts`（幂等迁移、WAL 并发认领竞态、事务回滚、旧修订拒绝、审计只追加）。
8. 完成 **`AC-004`** 作用域与初始化底座：`src/core/scope/{path-safety,git-scope,manifest,init}.ts`、`ac init` CLI 接入与 `test/scope-init.test.ts`（18/18 全绿，覆盖子目录、外部软链、出根软链与 Manifest 软链逃逸、恶意 `project_id` 穿越、嵌套 Marker、双 Worktree 隔离、新克隆空初始化与克隆间硬隔离、Detached HEAD）。
9. 完成 **Phase 0 双盲代码体检 + Codex 终检全部闭环修复**（`docs/reviews/2026-12-08-phase0-audit.md`）：关闭双形态 `v1 → v2` 迁移升级、`O_NONBLOCK` 防 FIFO 挂死、Linux `/proc/self/fd/<dirFd>` 锚定目录句柄防根目录/子目录替换读写、可撤销作用域 `tx` + 原生 Promise 隔离 + 违规写锁定防异步/自定义 thenable 漏写，22/22 测试全绿。
10. 完成 **ShiftGate 资产审阅 + 2026 御三家/开源竞品佐证归档**（`docs/reviews/2026-12-08-shiftgate-and-ecosystem-benchmark.md`），确定暂停 ShiftGate 并将精华按阶段吸收进 AgentCarry。
11. 完成 **`AC-005`**（含 `[SG-01]`/`[SG-02]`）：`src/core/prime/compiler.ts`、`src/core/prime/export-index.ts`、`src/core/scope/git-scope.ts` 只读禁锁加固、`src/core/scope/path-safety.ts` 字节读与 inode 锚定原子替换、`ac prime` / `ac export-index` CLI 接入与 `test/prime-export.test.ts`（28/28 全绿）。
12. 完成 **`AC-006`**（含 `[SG-03]`）与 **`v0.1a` Codex + GLM-5.4 双盲只读代码体检全部闭环修复**（`docs/reviews/2026-12-08-v01a-audit.md`）：修复验中改源码放行（`mutatedDuringVerify` 阻断）、`--human-approved-policy` 强制真实交互 TTY 审批、导出同 inode 原地编辑内容哈希校验与 UTF-8 BOM/1 MiB 门禁、`git ls-files -v` 防 `skip-worktree`/`assume-unchanged`、`GIT_CONFIG_*` 全量剥离、安全有界指纹读取、子目录测试/配置保护、实体 ID 注入防线、12 条黑名单对抗加固、当前认领时间下限与公历校验，复测 `npm run typecheck` 零报错、`npm test` 32/32 全绿。

## 关键已否决事项（What NOT to Do）
- ❌ **不做纯通用记忆中间件**（如 Mem0 模式，易被大厂原生记忆吞噬）。
- ❌ **MVP Phase 1 不做向量数据库、不做重型前端、不做云同步、不做通用 Shell 拦截器、不建 7 包空 Monorepo**。
- ❌ **彻底禁止 Markdown 哈希变化自动写回 SQLite 并授人类信任**，绝不向模型暴露可自由切换 `project_id` 的参数。
- ❌ **不靠 Prompt 软约束充当安全边界**，且明确声明 Hook/MCP 为治理护栏而非 OS 沙箱。
- ❌ **已排除重名**：`AgentContextGuard`/`ContextGuard`、`AgentRelay`、`AgentBaton`、`Cairn`、`Waymark`、`Binnacle`、`Keelgate`、`续境` 等。

## 待确认项（Open Questions）
- *暂无阻塞项*

## 下一步第一动作（Next First Action）
认领 `TASKS.md` 中的 `AC-007`（L1 `memory_entries` 结构化证据锚点 + 零和置换 + 写前安全不变量），启动 `v0.1b`（后续双盲体检仅出任务卡，由用户手动指派 Codex/GLM；按需确认是否将本地 `main` 推送至 `origin/main`）。
