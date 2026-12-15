# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-15 15:10 (+08:00)
- **Stage**: **`@agentcarry/cli@1.4.1` 发布闭环（Schema v8 任务基线锚点 + 人类授权 `allowedProtectedPaths` + `ac ui` 只读统计与 `Prime Budget` 面板 + Round-1 & Round-2 双盲安全审计全量修复完成）**
- **Branch / Commit**: `main`（tag `v1.4.1`）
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
3. **Round-1 & Round-2 双盲安全审计裁决与归档**：
   - 归档于 `docs/reviews/2026-12-15-v150-protected-path-ui-audit-card.md`，Round-1 与 Round-2（含 `R2-H1`、`R2-H2`、`R2-M1`、`R2-M2` 及 Low 项）已全量修复并补齐 `T7–T17` 与 `local-ui` 回归测试。

## 最近验证
- `npm run prepublishOnly` → exit 0（`typecheck` + **120/120 PASS**, 16 suites + **6/6 evals PASS**）
- `node evals/agent-bench/self-test.mjs` → exit 0（ALL 6/6 CHECKS PASSED）
- `npm run demo` → exit 0（5/5 Scenes Verified Live）
- `node dist/cli/index.js doctor` → OK（`errors=0, warnings=1 [DOC-05]`）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 严守 **`DEC-07`（Quality-First 质量零退化前提）**、Schema v8（向下只读兼容 v4–v7，无未知 `project.toml` 键）、`DEC-02`/`DEC-04`/`DEC-06` 与公开仓库零本机路径纪律。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 关注 GitHub Actions 3-OS CI 对 `v1.4.1` 的验证结果，按需发布 `@agentcarry/cli@1.4.1` 至 npm。
2. 按需由用户在配置真实 API Key 后运行 `<temp-dir>/ac-api-cache-smoke/` 采集 Prompt Cache 实测样本。
