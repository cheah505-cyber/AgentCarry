# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-15 09:05 (+08:00)
- **Stage**: **`@agentcarry/cli@1.4.0` 发布收口（`DEC-07` 质量零退化红线 + 双语完整能力手册 + P0 质量与安全效率闭环经 2 轮 Codex/GLM 双盲审计全绿）**
- **Branch / Commit**: `main`（功能合入 `8947b4e`，准备打标 `v1.4.0`）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-15 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **架构红线与公开文档升级（`dbc66e2`）**：
   - 确立并落盘 **`DEC-07`（Quality-First 质量零退化前提）**于 `AGENTS.md`、`PROJECT_SUMMARY.md` 及本机活跃 `L1_HOT` 规则 `mem_dec_quality_first`。
   - 新增经 Codex/GLM 双盲复核收口的双语完整能力手册 `docs/CAPABILITIES.md` / `docs/CAPABILITIES.zh-CN.md` 并精炼 `README.md` / `README.zh-CN.md` 首屏动线与诚实保障矩阵。
2. **`v1.4.0` P0 质量与安全效率闭环（`8947b4e`，2 轮双盲审计终审收口 `docs/reviews/2026-12-15-p0-quality-token-code-audit-card.md`）**：
   - **WP-1（`VERIFY-SAFE-OUTPUT`）**：`projectSafeVerificationOutput()` 先对完整流执行 PEM 整块脱敏与高置信度密钥替换，剥离 ANSI/OSC/单行 DCS-APC/Bidi/6 种不可见格式字符与 TAB，二次无空格复扫 fail-closed；`buildOutputSnippet`（≤1024 B）与 `buildVerifyFailureDisplaySnippet`（≤60 行 / ≤4096 B）采用首尾平衡窗口（Head+Tail）保留首行与尾行根因、优先 `stderr` 且不饿死 `stdout`、保留 1–15 B 完整短流；`ac verify --json` 保留 `scope` 并默认 `outputOmitted: true`（显式 `--show-output` 输出原始流），失败展示 `ev.signal` 与门禁 `catch` 脱敏摘要。
   - **WP-2（`MCP-PRIME-DEDUP`）**：MCP `carry_prime`（`changed: true`）显式白名单剔除重复的 `staticPrefix` / `dynamicSuffix`，仅保留单份 `fullText` 及全部元数据（零质量损失、显著降低协议传输体积）。
   - **WP-3**：`renderClaudeCodeHookConfig()` 补全 `startup|resume|compact|clear|fork` matcher；顶层 `ac --help` 的 `memory` 摘要补齐 `search`。
   - **WP-4（`STATS-BUDGET`）**：`getScopedStats()` 在同一 `BEGIN DEFERRED ... ROLLBACK` 只读事务内复用纯 `compilePrimeContext()` 与 `bound.tokenBudget`，新增 `primeBudget`（`ok` / `over_budget` / `not_applicable` / `not_available`），统一 `sqlite_master` 缺表守卫与 `l2ScopedActive` 复用，零写入兼容 pre-v4/pre-v6 旧库。

## 最近验证
- `npm run typecheck && npm run build` → exit 0
- `npm test` → exit 0（**101/101 PASS**，15 suites，0 fail / 0 skipped，含真实 stdio MCP、PEM 整块与 11 种分隔符拆分、首尾根因、短流、旧库精确断言与三表缺失回归）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀哈希一致，835 vs 1,033）
- `npm run demo` → exit 0（All 5 Scenes Verified Live）
- `node dist/cli/index.js doctor` → exit 0（`0 error / 0 warn / 0 info`）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 严守 **`DEC-07`（Quality-First 质量零退化前提）**、零 Schema 迁移（保持 Schema v7）、零 `project.toml` 未知新键、`DEC-02`/`DEC-04`/`DEC-06` 与公开仓库零本机路径纪律。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 完成 `v1.4.0` 3-OS GitHub Actions CI 验证、npm 发布、GitHub Release 与本机全局 `ac` 升级验证。
2. 按 [2026-12-15-benchmark-token-compliance-review-card.md](docs/reviews/2026-12-15-benchmark-token-compliance-review-card.md) 裁决推进 P1：`evals/agent-bench/` 独立验收协议与单宿主 8 场景冒烟试点。
3. 在日常三仓 Dogfooding 中继续用 `ac stats` 观察真实验收通过率、拒绝原因分布与 `Prime Budget` 水位，后续按需接入 `ac ui` 统计卡片。
