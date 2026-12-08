# AC-012 生态宿主实机跨宿主签收报告（Google Antigravity ↔ Cursor）

- **签收日期**：2026-12-09
- **测试环境**：Linux（隔离临时沙箱 `<temp-sandbox>`，独立 `AGENTCARRY_HOME=<temp-sandbox>/.ac-home`，零污染全局宿主目录与 `~/.agentcarry`）
- **实机宿主版本**：
  - **Google Antigravity**：`agy 1.5.26`（`<host-binary>`）
  - **Cursor**：`cursor-agent 2026.12.04-3564be9`（`<host-binary>`，CLI；桌面 IDE 未单独签收）
  - **Gemini CLI (`@google/gemini-cli`)**：本机未安装独立二进制，保持 `verified: false`（`UNVERIFIED`）

---

## 1. 签收结果摘要

| 指标 | 实测结果 |
| :--- | :--- |
| 实机跨宿主切换 | **1 次**（Antigravity `T1` → Cursor `T2`，零手工复制粘贴上下文） |
| 完成任务数 | **2 / 2 `done`**（`T1: parseRange`、`T2: formatBytes`） |
| 首步命中率 | **2 / 2（100%）** |
| 人工纠错次数 | **0 次 Agent 纠错**（注：初始化夹具种子字段曾人工修正一次 `acceptanceCommand`） |
| 沙箱单元测试 | **5 / 5 PASS**（`node --test test/*.test.mjs`） |
| L1 提案防自提权 | **PASS**（`mem_cd5eae66-d57c-4a34-a3ad-a552ae66a4c5` 保持 `state=proposed`，未自提权） |
| 审计轨迹 | **16 条**只追加 `audit_events`，3 条 handoff 完整流转（2 `archived` + 1 `active`） |

---

## 2. 逐回合实测明细

### 回合 1：Google Antigravity（`agy 1.5.26`）
- **配置来源**：原样使用 `ac adapter antigravity-config` 输出至项目级 `.agents/plugins/agentcarry-signoff/mcp_config.json`，并加载 `ac adapter agents-bridge` 写入的 `AGENTS.md`。
- **自动发现与 MCP 调用**：Antigravity 自动发现并实机调用**全部 7 个** AgentCarry stdio MCP 工具：
  `carry_prime`、`carry_handoff_show`、`carry_task_list`、`carry_task_claim`、`carry_task_done`、`carry_memory_propose`、`carry_handoff_save`。
- **实测行为**：
  - 零任务提示下一次命中 `task_3871285a-8331-4f04-bc2e-67794329cd87`（`parseRange`），实现代码与单测（3/3 PASS）并提交 `aacecad`。
  - 种子化脚本初版误拼 `acceptanceCmd` 导致任务无 `acceptanceCommand` 时，`ac verify` 与 `carry_task_done` 现场触发 `MISSING_ACCEPTANCE_COMMAND` 治理拦截，Antigravity 如实回报 `BLOCKED` 且未绕过或篡改 `state.db`。
  - 通过 `carry_memory_propose` 提交带结构化证据锚点的 L1 约定提案（`mem_cd5eae66-d57c-4a34-a3ad-a552ae66a4c5`，状态 `proposed`），并保存 handoff（`hoff_984fbd66-9a08-46a9-aeff-b2933b155075`）指向 `T2`。
  - 人工修正种子任务 `acceptanceCommand = "npm test"` 后，`ac verify`（`exit=0, 181ms`）与 `ac task done` 正常将 `T1` 结单（`rev=4`）。

### 回合 2：Cursor（`cursor-agent 2026.12.04-3564be9`）
- **配置来源**：原样使用 `ac adapter cursor-config`（`.cursor/mcp.json`）与 `ac adapter cursor-rules`（`.cursor/rules/agentcarry.mdc`），通过 `cursor-agent -p --force --approve-mcps` 冷启动接班。
- **自动发现与 MCP/CLI 调用**：
  - MCP：`carry_prime`、`carry_task_claim`、`carry_handoff_save`
  - CLI：`prime`、`task list`、`handoff show`、`task show`、`verify`、`task done`
- **实测行为**（耗时 43s，exit 0）：
  - 零手工粘贴上下文一次命中 `task_ae5502eb-4af1-4a66-8b8a-52686f66276a`（`formatBytes`），实现功能与单测（5/5 PASS），按“实现 → 提交 `80cae8e` → `ac verify` → `ac task done` → `carry_handoff_save`”完整闭环结单（`rev=4`）。

---

## 3. 能力矩阵更新与清理结论
- `src/adapters/index.ts` 中 `antigravity`（`minVerifiedVersion: "1.5.26"`）与 `cursor`（`minVerifiedVersion: "2026.12.04"`）更新为 `verified: true`。
- `gemini-cli` 诚实保持 `verified: false`（本机未安装独立 `@google/gemini-cli` 二进制）。
- 临时沙箱 `<temp-sandbox>` 已在采集完 SQLite 证据后彻底清理。
