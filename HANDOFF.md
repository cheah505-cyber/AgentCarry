# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-15 18:25 (+08:00)
- **Stage**: **`@agentcarry/cli@1.4.1` 全渠道发布与实测归档收官（进入 7–14 天真实项目 Dogfooding 阶段）**
- **Branch / Commit**: `main`（已推基线 `05426f8`，tag `v1.4.1`；工作树仅含本交接快照更新）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-15 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **`v1.5` Schema v8：任务基线锚点（`baseline_git_head_sha`）+ 人类预授权路径（`allowed_protected_paths_json`）**：
   - **架构升级原因**：由 P1c 三模型真实实测数据驱动，同步化解两大张力——① 合规 Agent 在任务范围内合法扩展测试被 `PROTECTED_PATH_DIRTY` 卡死于非 TTY 环境；② 越界 Agent 通过 `git commit` 将修改的受保护测试“洗清”绕过 `dirty` 检查。经用户拍板采用 **方案 A（Schema v7 → v8 渐进迁移）**。
   - **安全与向后兼容契约**：
     - 新增 `tasks.baseline_git_head_sha`（创建/首次为 `ready` 任务设策略时锚定 `HEAD`）与 `tasks.allowed_protected_paths_json`（仅人类 TTY 审批可写、精确 POSIX 路径、禁止通配符/遍历及 `.agentcarry/*` / `.github/workflows/*`）；
     - 严格解耦 `allowDirtyProtectedPaths`（一次性 `--allow-dirty-path`）与 `allowCommittedProtectedPaths`（仅人类持久化 `task.allowedProtectedPaths`），防止一次性标志绕过已提交受保护路径审计；
     - `buildSanitizedGitEnv()` 强制设置 `GIT_NO_REPLACE_OBJECTS=1` 并剥离 `GIT_REPLACE_REF_BASE`，阻断 `git replace` 伪造基线 diff；
     - `readLiveGitHeadSha()` 使用 `rev-parse --verify HEAD^{commit}` 验证提交对象真实存在，并结合 `symbolic-ref` + `show-ref --verify --quiet` 做语言无关真 `UNBORN` 判定，缺失对象/损坏引用/Git 超时一律 fail-closed；
     - 历史 v4–v7 DB 保持只读命令零迁移兼容（`ac task list` / `ac prime` / `ac stats` / `ac ui`），v7 历史 `audit_events.after_json`（含带 `acceptanceCommand` 的 `createTask` 事件）幂等重放经由 `defaultBaselineGitHeadSha` 指纹分离 + `normalizeReplayedTaskRecord()` 自动补齐 v8 字段且不改写只追加审计表；
     - 历史 `in_progress` 无基线任务在 `set-policy` 未传 `--refresh-baseline` 时保持 `null`（防隐式洗白），`ac verify` 显式提示基线审计未激活。
2. **`ac ui` 只读治理统计与 `Prime Budget` 面板**：
   - 导出 `computeScopedStatsInReadTx`，使 `GET /api/projects/:id` 与 `GET /api/projects/:id/stats` 在单一只读连接与单一 `BEGIN DEFERRED ... ROLLBACK` 事务快照内聚合，严格零写入、零 Schema 迁移；
   - 服务启动默认固定 `options.cwd ?? process.cwd()`，默认 scope 解析仅用纯文件系统/Git 只读推导（零额外 SQLite 连接）直接匹配已加载 `scopes`；拒绝 `allScopes=1&scopeId=...` 冲突参数（HTTP 400）；前端纯 DOM `textContent` 渲染并引入单调请求序号防乱序覆盖与明确 `Events:` 时间窗标签。
3. **全渠道发布、文档同步与真实 API 采样归档（`913a054` → `d509f7b` → `6428a2a` → `05426f8`）**：
   - **3-OS CI 全绿**：修复 `test/v141-p0-verify-mcp-stats.test.ts` Linux 管道非阻塞截断偶发问题（`process.exitCode = 1`），`#49485941339` 与 `#49487646470` 连续两轮三平台全绿（`120/120` tests + `6/6` evals）。
   - **上线与升级**：GitHub Release `v1.4.1` 与 npm `@agentcarry/cli@1.4.1` 均已发布生效，本机全局 `ac --version` 已升级至 `1.4.1`。
   - **中英文项目介绍同步**：`README.md`、`README.zh-CN.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md` 已同步 `v1.4.1` 安全能力、质量优先 Token 效率专节、`ac ui` 统计面板与 51-run 实测报告链接。
   - **DeepSeek 真实 API Prompt Cache 采样**：归档于 `docs/reviews/2026-12-15-api-cache-smoke-report.md`（`P1C-NOISY-L2-RECALL`：`ac-cli` 4/4 PASS + **92.8% 真实缓存命中** + `5/5` 轨迹覆盖 + 现场拦截模型自提权 vs `treatment0` 0/4 FAIL）；`evals/agent-bench/harness.mjs` 已同步接入 `v1.4.1` `allowedProtectedPaths`。
   - **双盲审计裁决单**：归档于 `docs/reviews/2026-12-15-v150-protected-path-ui-audit-card.md`。
4. **2026-12-15 社区平台巡检与 X `v1.4.1` 阵地同步**：
   - 全平台公开巡检完成（GitHub 1 star / 501 clones、npm 近 7 天 1,404 下载、Dev.to 6 reactions / 5 comments 无未读、掘金 45 阅读 / 1 赞、CSDN 334 阅读 / 4 赞 / 5 收藏、Reddit `r/ClaudeAI` `1yh3fbt` 仍在审核队列）；
   - X `@cheah505` 已更新 Bio 至 `v1.4.1`，完成 3 条近 24h 工程向回复（`@MasoNKai720` / `@ehizarci` / `@apple168haha`），并发布与置顶新 `v1.4.1` 线程（主推 `2132771630657179850` + 自回复 `2132771632448262637`），已同步至 `docs/launch/monitor-targets.json`。

## 最近验证
- `npm run prepublishOnly` → exit 0（`typecheck` + **120/120 PASS**, 16 suites + **6/6 evals PASS**）
- GitHub Actions 3-OS CI `#49485941339` & `#49487646470` → **3/3 OS PASS**（`ubuntu-latest` / `macos-latest` / `windows-latest`）
- `node evals/agent-bench/self-test.mjs` → exit 0（ALL 6/6 CHECKS PASSED）
- `ac --version` → `1.4.1`；`npm view @agentcarry/cli version` → `1.4.1`
- `ac doctor` → OK（`errors=0, warnings=0, info=0`）；`git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 严守 **`DEC-07`（Quality-First 质量零退化前提）**、Schema v8（向下只读兼容 v4–v7，无未知 `project.toml` 键）、`DEC-02`/`DEC-04`/`DEC-06` 与公开仓库零本机路径纪律。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 进入 **7–14 天真实项目 Dogfooding**：用 `ac@1.4.1` 与 `ac ui` 的只读统计 / `Prime Budget` 面板跑日常多工具开发，观察真实拒绝分布与预算水位。
2. 收集真实使用与社区反馈后，再数据驱动决定下一阶段立项方向（可选：Claude Code `Stop` / 限定 `PreToolUse` 防遗漏 Hook，或评估重启 `AC-014` 本地优先跨机 E2EE 同步设计）。
