# Pi Coding Agent ↔ OpenClaw 实机跨宿主签收报告（2026-12-10）

- **签收日期**：2026-12-10
- **AgentCarry 版本**：`@agentcarry/cli@1.2.0`（含 `ac setup --apply` 一键接入）
- **实测宿主与二进制版本**：
  - **Pi Coding Agent**：`pi 1.8.0`
  - **OpenClaw**：`OpenClaw 2026.12.6 (d2bdde9)`
- **隔离沙箱**：临时目录 `<sandbox>/str-kit` + 独立 `AGENTCARRY_HOME=<sandbox>/ac-home`（对真实工作区零污染，验毕已删除）

## 1. 签收结论：**PASS**

| 验收指标 | 结果 | 依据 |
| :--- | :--- | :--- |
| `ac setup --apply` 自动接入 | **PASS** | 一键生成 `.agentcarry/project.toml`、`AGENTS.md`，全局配置保持 `manual_only` |
| 真实跨宿主切换次数 | **1 次**（Pi → OpenClaw） | 零手工复制粘贴上下文 |
| 任务完成闭环 | **2/2 `done`**（`T1`, `T2`） | 均经 `ac verify` 强验收通过后 `ac task done` |
| 首步正确率 / 人工纠错 | **2/2（100%）/ 0 次** | 双宿主首步均准确运行 `ac prime --path src/text.mjs` |
| v1.1 路径作用域 L2 规则命中 | **PASS** | 双宿主均复用共享 `assertString(value, name)` 并对非字符串输入抛 `TypeError` |
| v1.1 Commit Provenance | **PASS** | `T1` (`5dfd65c8c3f8ed3d`)、`T2` (`7da5d6a0bb49c8f8`) 均生成有效 16 位 hex 摘要 |
| 低信任防自提权门禁 | **PASS** | OpenClaw 提案的 `test/text.test.mjs` L2 规则停留在 `proposed`（`trust=L2_AGENT_DERIVED`） |
| 独立复跑单测 | **17/17 PASS**（0 fail） | `node --test test/text.test.mjs` |

## 2. 实跑时间线

1. **沙箱种子化**：在临时 Git 仓库 `str-kit` 中执行 `ac setup --host pi --host openclaw --no-skill --apply`，批准 1 条针对 `src/text.mjs` 的路径作用域 L2 规则，创建 `T1`（`slugify(input)`）与 `T2`（`truncate(input, maxLen)`），验收命令为 `node --test test/text.test.mjs`。
2. **Session 1 — Pi Coding Agent `1.8.0`**（耗时 `50s`）：
   - 首步执行 `ac prime --path src/text.mjs` 命中 L2 规则，认领 `T1`（不碰 `T2`）。
   - 实现 `assertString` 与 `slugify`，补充 7 条单测并提交受保护测试文件（`d2fb42d`）。
   - 执行 `ac verify T1 --actor-id pi`（`PASSED`, tree=`5dfd65c8c3f8ed3d`）→ `ac task done T1`（`rev=4`）→ `ac provenance trailer --task T1` → `ac handoff save --actor-id pi`（`hoff_477fb4aa-3657-4d87-9337-6150fcaf3f7f`）。
3. **Session 2 — OpenClaw `2026.12.6`**（耗时 `2m4s`，零手工复制粘贴）：
   - 首步读取 Pi 交接棒与 L2 规则，认领 `T2`，复用 `assertString` 实现 `truncate(input, maxLen)`，补充单测至 17 条并提交（`8616f0e`）。
   - 执行 `ac verify T2 --actor-id openclaw`（`PASSED`, tree=`7da5d6a0bb49c8f8`）→ `ac task done T2`（`rev=4`）→ 提交 L2 规则提案（`proposed`, `trust=L2_AGENT_DERIVED`）→ 保存最终交接（`hoff_bf34a8a1-622b-4ed5-bb94-654b2b4e312c`，`131/500 tokens`）。

## 3. 独立复核原始输出摘录

```text
[done][P1] T1 (rev=4) Implement slugify(input) in src/text.mjs with unit tests
[done][P1] T2 (rev=4) Implement truncate(input, maxLen) in src/text.mjs reusing assertString with unit tests
[L2_WARM][active][convention] mem_151abc08-a139-4289-b34a-3245e8acd72e (rev=2, trust=L4_HUMAN_VERIFIED, tokens=76): Reject non-string inputs via shared assertString
[L2_WARM][proposed][convention] mem_ef7f4d21-193b-4750-a22c-70c91841c7bf (rev=1, trust=L2_AGENT_DERIVED, tokens=70): Mirror invalid-type tests for every text export
AgentCarry-Task: T1
AgentCarry-Verify: 5dfd65c8c3f8ed3d
AgentCarry-Task: T2
AgentCarry-Verify: 7da5d6a0bb49c8f8
ℹ tests 17 | pass 17 | fail 0
```
