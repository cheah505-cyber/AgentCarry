# OpenCode ↔ OMP 实机跨宿主签收报告（2026-12-09）

- **签收日期**：2026-12-09
- **AgentCarry 版本**：`@agentcarry/cli@1.1.1`（全局 `ac 1.1.1` + 官方通用 `skills/agentcarry/SKILL.md`）
- **实测宿主与二进制版本**：
  - **OpenCode**：`opencode v2.4.6`
  - **OMP（oh-my-pi）**：`omp v19.4.9`
- **隔离沙箱**：临时目录 `<sandbox>/units-kit` + 独立 `AGENTCARRY_HOME=<sandbox>/ac-home`（对真实工作区零污染，验毕已删除）

## 1. 签收结论：**PASS**

| 验收指标 | 结果 | 依据 |
| :--- | :--- | :--- |
| 真实跨宿主切换次数 | **1 次**（OpenCode → OMP） | 零手工复制粘贴上下文 |
| 任务完成闭环 | **2/2 `done`**（`T1`, `T2`） | 均经 `ac verify` 强验收通过后 `ac task done` |
| 首步正确率 / 人工纠错 | **2/2（100%）/ 0 次** | 双宿主首步均正确执行 `ac prime --path src/units.mjs` |
| 通用 `SKILL.md` 自动加载 | **PASS** | OpenCode 自动触发 `Skill "agentcarry"` |
| v1.1 路径作用域 L2 规则命中 | **PASS** | 命中 `src/units.mjs` 规则，双宿主均实现 `Number.isFinite` + `RangeError` 守卫 |
| v1.1 Commit Provenance | **PASS** | `T1` (`39880722f7320f12`)、`T2` (`998e206d4963fea0`) 均生成有效 16 位 hex 摘要 |
| 低信任防自提权门禁 | **PASS** | OMP 提案的 `test/units.test.mjs` L2 规则停留在 `proposed`（`trust=L2_AGENT_DERIVED`） |
| 独立复跑单测 | **5/5 PASS**（0 fail） | `node --test test/units.test.mjs` |

## 2. 完整实跑时间线

1. **沙箱种子化**：初始化 `units-kit`（`ac init`），批准 1 条路径作用域 L2 规则（`src/units.mjs` 须用 `Number.isFinite` 拦截 `NaN`/`Infinity` 并抛 `RangeError`），创建 `T1`（`celsiusToFahrenheit`）与 `T2`（`fahrenheitToCelsius`），验收命令为 `node --test test/units.test.mjs`。
2. **Session 1 — OpenCode `v2.4.6`**（耗时 `1m5s`）：
   - 自动加载 `agentcarry` Skill，执行 `ac prime --path src/units.mjs` 命中 L2 规则并认领 `T1`。
   - 实现 `celsiusToFahrenheit(c)`（含 `Number.isFinite` 抛 `RangeError`）并补充单测；主动先提交受保护测试文件 `test/units.test.mjs`（`84d6052`）。
   - 执行 `ac verify T1`（`PASSED`, tree=`39880722f7320f12`）→ `ac task done T1`（`rev=4`）→ `ac provenance trailer --task T1` → `ac handoff save`（`73/500 tokens`）。
3. **Session 2 — OMP `v19.4.9`**（耗时 `1m27s`，零手工复制粘贴）：
   - 执行 `ac prime --path src/units.mjs` 读取 OpenCode 交接棒与 L2 规则，认领 `T2`。
   - 实现 `fahrenheitToCelsius(f)`（含 `Number.isFinite` 抛 `RangeError`）并补充精确值与非有限输入测试，提交 `a351119c97`。
   - 执行 `ac verify T2`（`PASSED`, tree=`998e206d4963fea0`）→ `ac task done T2`（`rev=4`）。
   - 通过 `ac memory add --tier L2_WARM --path-glob test/units.test.mjs --propose` 提交新规则提案（`proposed`, `trust=L2_AGENT_DERIVED`，未自提权），保存最终交接（`80/500 tokens`）。

## 3. 独立复核原始输出摘录

```text
[done][P1] T1 (rev=4) Implement celsiusToFahrenheit(c) with finite guard and unit tests
[done][P1] T2 (rev=4) Implement fahrenheitToCelsius(f) with finite guard and unit tests
[L2_WARM][proposed][convention] mem_468ed034-... (rev=1, trust=L2_AGENT_DERIVED, tokens=102): Conversion tests cover exact values and finite guard
[L2_WARM][active][convention] mem_78c38a05-... (rev=2, trust=L4_HUMAN_VERIFIED, tokens=66): Strict finite number guard
ℹ tests 5 | pass 5 | fail 0
AgentCarry-Task: T2
AgentCarry-Verify: 998e206d4963fea0
```
