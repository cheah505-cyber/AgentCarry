# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-13 14:31 (+08:00)
- **Stage**: **`@agentcarry/cli@1.3.0` 双端正式发布（3-OS CI 全绿）；`2026-12-13` 社区巡检收口；本机 `[DOGFOOD-14D]` 已重开并批准 4 条 L1/L2 规则**
- **Branch / Commit**: `main`（`2f53e46` / tag `v1.3.0` @ `1dd8bc5`）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-11 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **`[ROADMAP-V1.3]` 开工前双盲设计复核与收敛定稿（`docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md`）**：
   - 经 Codex + GLM 隔离实测裁决：坚决否决 `project.toml` 新键、`ac prime` 写入统计、Git Hook、FTS5 中文迁移与 `done → archived`；延后 `ac stats`（至 `v1.4.0`，待 14 天样本与 `completeTask` 拒绝事件落盘）、`ac memory demote` 与 L2 扩容；聚焦 **M0-A + M0-B + P1** 最小闭环。
2. **`v1.3.0` 落地实施与开工后双盲代码审计 12/12 清零（`docs/reviews/2026-12-11-v1.3.0-code-audit-card.md`）**：
   - **WP-1（M0-A）**：`项目摘要.md` 瘦身并重命名为 `PROJECT_SUMMARY.md`（30 行 / ~1140 tokens，彻底剥离高频进度与待办）；`doctor.ts` `DOC-06` 独立扫描 `PROJECT_SUMMARY.md` 与 `项目摘要.md` 全部存在候选（密钥/死链/双阈值 `>120 行 || >2500 tokens` 均不漏扫，并存时发 `info` 提示），严守不动 `CANDIDATE_STATIC_ROUTES`（静态前缀零漂移）。
   - **WP-2（M0-B）**：只读冷检索 `ac memory search <query>`（SQLite 参数化 `LIKE ... ESCAPE '\'`、拒 `\0` 防截断、Unicode 码点上限 256、匹配 `title`/`body`/`origin_why`/`trigger_cond`、默认仅查 `active`/`superseded` 排除 `quarantined`/`proposed`、共享 `sanitizeTerminalInline` 含 Bidi 剥除、零迁移只读库兼容）。
   - **WP-3（P1）**：仓储层彻底封堵 `in_progress → ready/archived` 与直传 `status: "archived"`；`updateTask` 支持归一化 `adrRef` 并通过前置密钥扫描与回调钩子实现「密钥零回显阻断 + 删文件后幂等重放」；新增 `cancelTask` / `ac task cancel --reason`（独立 `task.cancelled` 审计事件，保留历史行与证据兼容 `provenance log`）；`ac task list` 默认隐藏 `done`/`archived` 并提示隐藏数量（保留 `listScopedTasks()` 与 MCP `carry_task_list` 100% 兼容）。
   - 同步更新 `AGENTS.md`、`INDEX.md`、`TASKS.md` 与 `docs/reviews/TEMPLATE-stage-audit-card.md`。
3. **`v1.3.0` 双端正式上线（2026-12-11 / 2026-12-13 巡检核验）**：
   - `npm view @agentcarry/cli dist-tags` → `{ latest: '1.3.0' }`；GitHub Release `v1.3.0`（`https://github.com/cheah505-cyber/AgentCarry/releases/tag/v1.3.0`）已发布为 `Latest`；
   - **3-OS GitHub Actions CI（`1dd8bc5` `#48702831542` & `c18fd5a` `#48705783045`）**：`ubuntu-latest` / `macos-latest` / `windows-latest` **全部 PASS**。
4. **前序已完成里程碑摘要**：`v1.2.1`（`[VERIFY-01..03]` + `[MEM-COEXIST-01]`）已双端发布至 npmjs 与 GitHub Release，3-OS CI 全绿。

## 最近验证
- `npm view @agentcarry/cli dist-tags` → `{ latest: '1.3.0' }`；本机 `ac --version` → `1.3.0`
- **3-OS GitHub Actions CI（`#48702831542` / `#48705783045`）**：`ubuntu-latest` / `macos-latest` / `windows-latest` **全部 PASS**
- `npm run typecheck && npm run build` → exit 0
- `npm test` → exit 0（**85/85 PASS**，14 suites，0 fail / 0 skipped，含 12 项双盲审计全套回归）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀哈希一致，`staticPrefixSha256` 升级零漂移）
- `npm run demo` → exit 0（All 5 Scenes Verified Live）
- `node dist/cli/index.js doctor --skip-global-configs --strict --json` → exit 0（`0 error / 0 warn / 0 info`，注：若本地 `PROJECT_INDEX.md` 因上游同步滞后出现 `DOC-05` 警告，确认后可按需刷新）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 公开仓库提交严守零本机路径纪律（不写入用户主目录绝对路径或私有控制目录路径）。
- 零 Schema 迁移（保持 Schema v7）、零 `project.toml` 未知新键、严守 `DEC-02`/`DEC-04`/`DEC-06`。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 推进 `[DOGFOOD-14D]` 前 5 天纯基线观察（记录仓外本地样本表），5 天后复盘真实摩擦再推进 `V14-STATS-AUDIT` 与 `V14-L2-SCALE`。
2. 跟进 Reddit `r/ClaudeAI` 版主对 `1yh3fbt` Modmail 的审核回应，并按 [monitor-targets.json](docs/launch/monitor-targets.json) 定期巡检各平台。
3. 待 `[DOGFOOD-14D]` 跑稳后，按 [2026-12-09-workspace-migration-plan.md](docs/reviews/2026-12-09-workspace-migration-plan.md) 依次执行 `WS-M2-SHIFTGATE`、`WS-M2-NETSEC` 与 `WS-M3-CONTROL-RETIRE`。
