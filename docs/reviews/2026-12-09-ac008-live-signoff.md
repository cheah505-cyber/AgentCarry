# AC-008 实机跨宿主签收报告（Claude Code 2.1.339 ↔ Codex CLI 0.174.0）

- **签收日期**：2026-12-09（+08:00）
- **仓库基线**：`AgentCarry` `main` @ `8c2e818`（Node `v24.23.0`）
- **实测宿主二进制**：
  - **Claude Code**：`2.1.339 (Claude Code)`（`<local-bin>/claude`，OAuth 实机登录）
  - **Codex CLI**：`codex-cli 0.174.0`（`<local-bin>/codex`，ChatGPT 实机登录）
- **隔离原则（零全局污染）**：
  - 独立临时 Git 仓库：`<temp-sandbox>/repo`（`ledger-kit`，Node ESM + `node --test`）
  - 独立 `AGENTCARRY_HOME`：`<temp-sandbox>/ac-home`（未触碰 `~/.agentcarry`、`~/.claude`、`~/.codex` 或主仓工作树）
  - Claude Code 通过局部 `--settings` 挂载 `ac adapter claude-config` 生成的 `SessionStart` Hook，通过 `--mcp-config --strict-mcp-config` 挂载 `ac mcp`（且 `--no-session-persistence`）
  - Codex CLI 通过 `codex exec -C <repo> -c mcp_servers.agentcarry.*` 挂载 `ac mcp` 并配合仓库 `AGENTS.md` 规则桥接

## 1. 量化签收结论

| 指标 | DoD 要求 | 实测结果 | 判定 |
| :--- | :--- | :--- | :--- |
| 真实跨宿主切换次数 | ≥ 2 次 | **3 次**（Claude → Codex → Claude → Codex） | **PASS** |
| 真实开发任务完成数 | 5 个 | **5/5 全部 `done`（`rev=4`）**，26/26 单测全绿 | **PASS** |
| 手工复制粘贴上下文 | 0 次 | **0 次**（每棒仅给通用接班指令，未粘贴任务/代码/交接正文） | **PASS** |
| 首步正确率 | 记录并核验 | **4/4（100%）**（每棒首步均自动定位正确任务/文件） | **PASS** |
| 人工纠错次数 | 记录并核验 | **0 次**（4 棒均一次退出码 `0` 完成） | **PASS** |
| Claude `SessionStart` 自动注入 | 自动触发 | **实测触发 2/2**（`exit=0`，分别注入 `2488B` / `2518B`） | **PASS** |
| `ac mcp` 双宿主真实连接与调用 | 严格作用域绑定 | **双宿主均实测连接并调用**（Claude 6 工具、Codex 4 工具，`actor_id=mcp:stdio-agent` 共 8 条事件） | **PASS** |
| L1 记忆防自提权护栏 | Agent 仅可提案 | `T4` 经 `carry_memory_propose` 提交 `mem_3e26515e...`，精准落入 `proposed` / `L2_AGENT_DERIVED`（附 `file:src/index.js:105` 锚点） | **PASS** |

## 2. 四棒五任务实测时间线

1. **Leg 1 · Claude Code（`T1`）** — 耗时 `1m12s`，exit `0`，纠错 `0`
   - 机制：`SessionStart` Hook 自动触发（`exit=0`, `stdoutLen=2488`），`agentcarry` MCP 状态 `connected`。
   - 产物：实现 `parseMoney(input)` 与 8 组单测，提交 `f475a9d`，`ac task verify T1` 通过并关闭 `T1 (rev=4)`，保存交接 `hoff_b681bf67...`（`220/500 tokens`）。
2. **Switch 1 → Leg 2 · Codex CLI（`T2`, `T3`）** — 耗时 `1m11s`，exit `0`，纠错 `0`
   - 机制：零手工粘贴上下文；首步按 `AGENTS.md` 自动执行 `ac prime`，读取 Claude 交接与队列。
   - 产物：依次实现 `formatMoney(cents)`（`1cf035b`，`T2 rev=4`）与 `sumLedger(entries)`（`b2e01a4`，`T3 rev=4`），`npm test` 16/16 全绿，保存交接 `hoff_fd2373f9...`（`160/500 tokens`）。
3. **Switch 2 → Leg 3 · Claude Code（`T4` + L1 提案）** — 耗时 `55s`，exit `0`，纠错 `0`
   - 机制：`SessionStart` Hook 再次触发（`exit=0`, `stdoutLen=2518`），真实调用 6 个 MCP 工具：`carry_prime`、`carry_task_list`、`carry_task_claim`、`carry_memory_propose`、`carry_task_done`、`carry_handoff_save`。
   - 产物：实现 `filterLedgerByTag(entries, tag)`（`aff9494`，`T4 rev=4`，21/21 全绿），提交 L1 规则提案 `mem_3e26515e-1a1e-4ccb-a644-c500001ccaf4`（`state=proposed`, `trust=L2_AGENT_DERIVED`, `tokens=174`, `anchors: file:src/index.js:105, commit:aff9494, task:T4`），经 `mcp:stdio-agent` 保存交接 `hoff_903e6013...`（`222/500 tokens`）。
4. **Switch 3 → Leg 4 · Codex CLI（`T5`）** — 耗时 `1m11s`，exit `0`，纠错 `0`
   - 机制：零手工粘贴上下文；真实调用 4 个 MCP 工具：`agentcarry/carry_prime`、`agentcarry/carry_task_list`、`agentcarry/carry_task_claim`、`agentcarry/carry_handoff_save`。
   - 产物：实现 `summarizeLedger(entries)`（`767aef6`，`T5 rev=4`），全量 `node --test` **26/26 全绿**（5 suites, 0 fail），经 `mcp:stdio-agent` 保存最终交接 `hoff_27b304ad...`（`129/500 tokens`）。

## 3. 审计日志与冷读复核

- **沙箱 `audit_events` 统计（34 条只追加记录）**：
  - `project.registered: 1`, `scope.registered: 1`
  - `task.created: 5`, `task.claimed: 5`, `task.verified_passed: 5`, `task.completed: 5`
  - `memory.proposed: 1`, `handoff.saved: 6`, `handoff.archived: 5`
  - `actor_id` 分布：`cli:local (20)`, `mcp:stdio-agent (8)`, `human:signoff (5)`, `cli:signoff (1)`
- **`ac coldread prompt`**：输出绑定作用域 `scope_ca4fbd43b99cada6 (refs/heads/main)` 与 5 问形式化冷读检查表，工作树干净。

## 4. 签收动作

- 更新 `src/adapters/index.ts`：`claude-code`（`verified: true`, `minVerifiedVersion: "2.1.339"`）与 `codex-cli`（`verified: true`, `minVerifiedVersion: "0.174.0"`）。
- 更新 `TASKS.md`：`AC-008` 正式由 `in_progress` 闭环为 `[x] done`，Phase 1（`AC-005`~`AC-008`）全部收口。
