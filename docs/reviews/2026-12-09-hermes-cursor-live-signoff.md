# Hermes Agent ↔ Cursor CLI 实机跨宿主签收报告（2026-12-09）

- **签收日期**：2026-12-09
- **AgentCarry 版本**：`@agentcarry/cli@1.2.0`（含 `ac setup --apply` 一键接入）
- **实测宿主与二进制版本**：
  - **Hermes Agent**：`hermes v0.21.1`
  - **Cursor CLI**：`cursor-agent 2026.12.04-3564be9`
- **隔离沙箱**：临时目录 `<sandbox>/math-kit` + 独立 `AGENTCARRY_HOME=<sandbox>/ac-home`（对真实工作区零污染，验毕已删除）

## 1. 签收结论：**PASS**

| 验收指标 | 结果 | 依据 |
| :--- | :--- | :--- |
| `ac setup --apply` 自动接入 | **PASS** | 一键生成 `.agentcarry/project.toml`、`AGENTS.md`、`.cursor/mcp.json`、`.cursor/rules/agentcarry.mdc` |
| 真实跨宿主切换次数 | **1 次**（Hermes → Cursor CLI） | 零手工复制粘贴上下文 |
| 任务完成闭环 | **2/2 `done`**（`T1`, `T2`） | 均经 `ac verify` 强验收通过后 `ac task done` |
| 首步正确率 / 人工纠错 | **2/2（100%）/ 0 次** | 双宿主首步均准确运行 `ac prime --path src/stats.mjs` |
| v1.1 路径作用域 L2 规则命中 | **PASS** | 双宿主均复用 `assertFiniteNonEmptyArray` 并对空数组/非有限数抛 `RangeError` |
| v1.1 Commit Provenance | **PASS** | `T1` (`86ca0fc0c2059913`)、`T2` (`340f6f8c0bc3184c`) 均生成有效 16 位 hex 摘要 |
| 低信任防自提权门禁 | **PASS** | Cursor CLI 提案的 `test/stats.test.mjs` L2 规则停留在 `proposed`（`trust=L2_AGENT_DERIVED`） |
| 独立复跑单测 | **16/16 PASS**（0 fail） | `node --test test/stats.test.mjs` |

## 2. 实跑时间线

1. **沙箱种子化**：在临时 Git 仓库 `math-kit` 中执行 `ac setup --host hermes --host cursor --no-skill --apply`，批准 1 条针对 `src/stats.mjs` 的路径作用域 L2 规则，创建 `T1`（`mean(nums)`）与 `T2`（`median(nums)`），验收命令为 `node --test test/stats.test.mjs`。
2. **Session 1 — Hermes Agent `v0.21.1`**（耗时 `42s`）：
   - 首步执行 `ac prime --path src/stats.mjs` 命中 L2 规则，认领 `T1`（不碰 `T2`）。
   - 实现 `assertFiniteNonEmptyArray` 与 `mean(nums)`，补充 8 条单测并提交受保护测试文件 `test/stats.test.mjs`（`8982daf`）。
   - 执行 `ac verify T1 --actor-id hermes`（`PASSED`, tree=`86ca0fc0c2059913`）→ `ac task done T1`（`rev=4`）→ `ac provenance trailer --task T1` → `ac handoff save --actor-id hermes`（`168/500 tokens`）。
3. **Session 2 — Cursor CLI `2026.12.04-3564be9`**（耗时 `1m40s`，零手工复制粘贴）：
   - 首步读取 Hermes 交接棒与 L2 规则，认领 `T2`，复用 `assertFiniteNonEmptyArray` 实现 `median(nums)`（不修改原数组），补充 8 条单测并提交 `test/stats.test.mjs`（`a007763`）。
   - 执行 `ac verify T2`（`PASSED`, tree=`340f6f8c0bc3184c`）→ `ac task done T2`（`rev=4`）→ 提交 L2 规则提案（`proposed`, `trust=L2_AGENT_DERIVED`）→ 保存最终交接。

## 3. 独立复核原始输出摘录

```text
[done][P1] T1 (rev=4) Implement mean(nums) in src/stats.mjs with unit tests
[done][P1] T2 (rev=4) Implement median(nums) in src/stats.mjs with unit tests
[L2_WARM][proposed][convention] mem_28c86856-be00-4ef1-aefd-c0646aa80175 (rev=1, trust=L2_AGENT_DERIVED, tokens=127): Mirror validation cases for each stats export
[L2_WARM][active][convention] mem_d7fa4c14-2c83-4fea-aac6-be5b5045198c (rev=2, trust=L4_HUMAN_VERIFIED, tokens=68): Reject empty arrays and non-finite inputs
AgentCarry-Task: T1
AgentCarry-Verify: 86ca0fc0c2059913
AgentCarry-Task: T2
AgentCarry-Verify: 340f6f8c0bc3184c
ℹ tests 16 | pass 16 | fail 0
```
