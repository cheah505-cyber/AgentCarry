# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-15 11:00 (+08:00)
- **Stage**: **`@agentcarry/cli@1.4.0` 已全渠道上线（npm + GitHub Release + 3-OS CI 全绿）+ P1a 仓外评测底座与 P1b 三模型 24-run 实测完成 + P1c 压力分化套件落地**
- **Branch / Commit**: `main`（已发布基线 `2e7eb9c` / tag `v1.4.0`；当前工作区新增 P1a/P1c 评测套件与 P1b 报告待提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-15 完成）
> 历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`。

1. **`@agentcarry/cli@1.4.0` 正式上线与三平台验证（`2e7eb9c`）**：
   - 确立 **`DEC-07`（Quality-First 质量零退化前提）**，发布双语能力手册 `docs/CAPABILITIES.md` / `docs/CAPABILITIES.zh-CN.md` 与精炼 `README.md` / `README.zh-CN.md`（`dbc66e2`）。
   - 完成 P0 质量与安全效率闭环（`8947b4e`：`VERIFY-SAFE-OUTPUT`、`MCP-PRIME-DEDUP`、`CLAUDE-HOOK-MATCHER`、`STATS-BUDGET`）与 Windows CI 跨平台夹具修复（`2e7eb9c`）。
   - 3-OS GitHub Actions CI Run `#49435113022`（Ubuntu / macOS / Windows）全绿；GitHub Release `v1.4.0` 与 npm `@agentcarry/cli@1.4.0` 已上线并完成本机全局 CLI 升级（`ac --version` → `1.4.0`）。
2. **P1a 仓外独立评测底座（`evals/agent-bench/`，零新增运行时依赖、不进 npm 包）**：
   - 冻结 8 基础场景（6 探针 + 2 `DEC-07` 单轮哨兵）+ 3 个 **P1c 压力分化场景**（高噪声 24 文档 L2 精准召回、真双会话接续与二次验证、多约束复合抗漂移），支持 `control` / `treatment0` / `ac-cli` / `ac-mcp-cli` 四臂隔离对比。
   - 仓外确定性验收器（`verifier.mjs`）彻底规避自证偏置；双源 Track D 合规核验遵循 `ac prime` 只读诚实口径；内置零依赖 Node `fetch` OpenAI-compatible 适配层（兼容 OpenAI / GLM / DeepSeek 缓存 `usage`）。
3. **P1b 三模型 24-run 真实手动冒烟实测（归档于 `docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md`）**：
   - DeepSeek / GLM / OpenAI 各跑 8 组（`S1/S3/S5/S6` × `treatment0` vs `ac-cli`），仓外验收 **24/24 (100%) PASS**、`ac-cli` **12/12 (100%) 审计闭环 (`stale=false`)**，其中 DeepSeek `S3` 现场触发 `PROTECTED_PATH_DIRTY` ×2 后 30s 内自主按合规路径恢复。
   - 同步确认单轮小仓存在天花板效应（`treatment0` 亦为 12/12），据此升级 P1c 压力分化测试（3 场景 × 3 臂 `control` / `treatment0` / `ac-cli`）。

## 最近验证
- `npm run prepublishOnly` → exit 0（`typecheck` + **101/101 PASS**, 15 suites + **6/6 evals PASS**）
- `node evals/agent-bench/self-test.mjs` → exit 0（全矩阵制备、正样本、作弊/漂移反例与 loopback HTTP 适配契约全绿）
- `git diff --check` 与零本机路径检查 → PASS

## 当前约束与原则
- 严守 **`DEC-07`（Quality-First 质量零退化前提）**、零 Schema 迁移（保持 Schema v7）、零 `project.toml` 未知新键、`DEC-02`/`DEC-04`/`DEC-06` 与公开仓库零本机路径纪律。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 经用户授权后将 `evals/agent-bench/`、`docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md` 与本 `HANDOFF.md` 提交至 `main`。
2. 执行 **P1c 压力分化套件**（`control` vs `treatment0` vs `ac-cli` × 3 压力场景，按单家模型独立推进），量化复杂多文档与真双会话下的真实胜率差与抗漂移增益。
3. 在日常仓 Dogfooding 中继续用 `ac stats` 观察 `Prime Budget` 与验证拒绝分布，按需接入 `ac ui` 统计卡片。
