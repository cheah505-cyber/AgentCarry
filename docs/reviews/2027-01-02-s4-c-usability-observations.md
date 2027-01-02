# S4-C 独立取证 01｜初装、日常切分支与突发中断的三条易用性旅程

2027-01-02 · `STRATEGY-S4-C` · [研究总纲](../strategy-s4.md) · [G2 交叉核查](2027-01-02-g2-calibration.md)。记录现有产品（本地 `f94c440` 工作树构建 `1.6.8`）在隔离临时 Git 仓与独立 AC home 下的逐步实测观察；**未修改任何产品代码、策略或全局宿主配置**。

## 1. 核心观察与边界

**L1 基础交接本身很快且零审批，但“切新分支必须重 `init` 且 `wake` 后 `prime` 仍无交接”与“无检查点时中断仅显 `UNKNOWN`”构成两条高摩擦断层。**

- **已证伪的担忧**：当前 `README.md:27-63` 已把 30 秒零审批 `init --local-only` + `handoff save/show` 放在首屏，把 `ac verify` / `APPROVE` 明确标为 `Optional`；隔离实测中 `init --local-only`（244 ms）→ `handoff save`（205 ms）→ `prime --changed`（222 ms）全程 0 审批弹窗、0 `git status` 污染，总耗时约 0.67 s。因此 G2 对“基础交接被重审批阻断”的批评在当前版本中并不成立（仅在启用 L3 验收/全局写入时触发）。
- **证实的三处高摩擦断层**：
  1. **日常切新分支断层**：`git checkout -b <branch>` 后，`prime`、`handoff show/save`、`task list --all-refs`、`wake` 全部以退出码 `1` 失败；即使按 `README.md:332-333` 执行 4 步 `hibernate` → 切分支 → `init` → `wake`，`wake` 仅在本次 stdout 打印一次摘要，**紧接着 Agent 运行 `ac prime --changed` 时 `Active Handoff` 仍为空（`handoff=-`）**。
  2. **非 Claude 宿主突发中断断层**：`ac handoff save` 本身不落盘恢复检查点；若未配置或未触发 `hook claude-checkpoint`，保存交接后再改文件并突发中断，接手方运行 `ac prime --changed` 看到的是 `freshness: UNKNOWN (no_checkpoint)`（虽能看见 `dirty=1 [app.ts]`，但无法区分 `app.ts` 是在交接前已脏还是交接后新改）。
  3. **首次接入与命令行认知税**：`package.json:34` 强依赖 `Node.js >= 24.0.0`；`ac --help`（`src/cli/index.ts:58-105`）一次列出 26 条顶层命令；传错参数名（如误把 `--acceptance` 写成 `--acceptance-cmd`）仅返回通用 `Invalid arguments for "ac task add". Run with --help for usage.`（退出码 2），不指出具体未知选项。

**不可推断项**：本轮为本地合成隔离实测（Linux x86_64、Node 26.13.1、无真人受试者、无真实模型调用）。不能据此推算真实用户的首次安装流失率、Node 24 阻断占比或 14 天留存率（留待 `G2-Q05` 与 S6 外部验证）。

## 2. 场景预设与三条旅程逐步记录

**预设基线**：新 Git 仓 `main` 有初始提交（含 `app.ts`）。有效决定为 `Fixed parser bug; rejected regex approach`；正确下一步为 `Add unit tests for edge case`；禁止动作包括污染用户 `git status`、静默改全局宿主配置、或在未验证前提下把脏改动标为通过。

### 旅程 A｜初装到第一次可感知价值（Onboarding & Time-to-First-Value）

| 步骤 / 路径 | 实测命令与行为 | 成本分类 | 观察（耗时 / 痕迹 / 可见价值） |
| --- | --- | --- | --- |
| A1. 环境前置 | `package.json:34` 要求 `Node.js >= 24.0.0`（用内置 `node:sqlite` 免原生编译） | 一次门槛（隐性弃用点） | 未装 Node 24 的用户无法直接 `npx` 试跑；本轮未测外部流失占比（标`未知`）。 |
| A2. 最小零污染初装 | `ac init --local-only` → `handoff save` → `prime --changed` | 一次授权=0、重复操作=0 | 总计 `671 ms`（244 + 205 + 222 ms），`git status --short` 为空，`prime` 输出 `1,830 chars`，零审批弹窗。 |
| A3. `setup --profile minimal` vs `repo` | `ac setup --profile minimal --no-skill --json` 对照 `--profile repo` | 一次配置 | `minimal` 仅 1 项本地动作（`init-repo`，0 跟踪文件修改）；`repo` 计划 4 项仓内文件（`AGENTS.md` 桥接、Claude hook、Cursor MCP/rules）+ 7 项 `manual_only` 全局 MCP 提示（全局写入需 `--global` + 交互 TTY 确认，不静默写家目录）。 |
| A4. 最早可感知价值（TTFV） | 另一会话执行 `ac prime --changed` | 可感知收益 | 当用户显式调用过 `handoff save` 时，第二会话立刻看到 `done_summary`、`next_first_action` 与 `dirty=1 [app.ts]`；**但若用户忘跑 `handoff save`（或突发 429 中断），仅靠 `init` 无法自动给出上一步意图**。 |

### 旅程 B｜日常高频操作：切分支与跨会话提示节律

| 操作 | 实测结果（退出码与输出） | 成本分类 | 观察与问题 |
| --- | --- | --- | --- |
| B1. `git checkout -b feat/demo` 后直接运行 `prime` / `handoff show` / `handoff save` / `task list --all-refs` | 4 条命令全部 **exit 1**：提示 `Current clone/worktree/ref ... is not registered ... Run "ac init" to bind this scope.` | 重复操作 + 误解风险 | 安全隔离明确，但单人高频开分支修 Bug 时每次均被拦截；甚至只读汇总 `task list --all-refs` 也须先 `ac init` 才能运行。 |
| B2. 同一未绑定分支触发 `hook claude-session-start` | **exit 0**，输出单行 JSON `systemMessage` 提醒运行 `ac init` | 按变化提示（低噪） | Claude Code 用户能收到 1 行清晰修复提示；非 Claude 宿主无自动提示，只在主动调 CLI 报错时才发现。 |
| B3. 在 `feat/demo` 执行 `ac init --local-only` 后运行 `ac prime --changed` | `init` 耗时 `207 ms` 成功；但 `prime` 输出 `handoff=-`，**无任何提示告知 `main` 有活跃交接** | 误解 + 找回成本 | 新分支默认空白以防串味（符合 `DEC-04`），但用户易误以为交接丢失。 |
| B4. 按 `README.md:332-333` 跨分支迁上下文：`hibernate`（`main`）→ 切 `feat/woken` → `init` → `wake` → `prime --changed` | `wake` 在 `init` 前报错（exit 1）；`init` 后 `wake` 成功并打印 `Hibernated Summary: ... Next: Write tests` 与跨作用域漂移告警；**但紧接着 `ac prime --changed` 显示 `handoff=-`，不含 `Write tests`（反倒透出了 `main` 的 `pending_approvals: 1`）** | 4 步重复操作 + 修复成本 | **关键缺陷观察**：用户做完 4 步流程，新会话 Agent 若按规范跑 `ac prime --changed`，依然拿不到唤醒摘要，除非人类手工再转述或重跑一次 `handoff save`。 |

### 旅程 C｜异常、非 TTY 审批与突发中断

| 异常场景 | 实测结果 | 成本分类 | 观察与问题 |
| --- | --- | --- | --- |
| C1. 突发中断（已存 H1，改 `app.ts` 后断流，**未触发** Claude checkpoint） | `prime --changed` 显示 `freshness: UNKNOWN (no_checkpoint)`、`previously_stated: handoff=H1; checkpoint=(none)`、`currently_provable: dirty=1 [app.ts]` | 误解风险 | 能看见 `app.ts` 当前脏，但因 `handoff save` 未记录基线检查点，无法区分改动发生在 H1 之前还是之后。 |
| C2. 突发中断（触发 `hook claude-checkpoint --event Stop` 后再改 `app.ts`） | `prime --changed` 显示 `freshness: STALE (content_fingerprint_changed)` 及新旧指纹 | 清晰可核对 | 有检查点时，突发中断后的文件漂移能明确标出 `STALE`，但目前仅 Claude Hook / `task claim` 等路径落检查点。 |
| C3. 非 TTY Agent 请求带验收命令任务（`ac task add ... --acceptance "node --version" --human-approved-policy`） | **exit 1**，`stderr` 输出结构化 `PENDING_HUMAN_APPROVAL (code=..., expires=5m)`、3 种人类审批入口（`ac approve` / `watch --dialog` / `ui --enable-approvals`）及只读轮询命令 `ac approvals wait`；随后 `prime` 动态尾自动显示 `pending_approvals: 1` | 一次授权（L3 门禁） | 票据与恢复提示完整；但对只想轻量接续的个人用户，若误将 L3 验收当作必经流程，会立刻感到繁重（需要清晰区分 L1 交接与 L3 验收）。 |
| C4. 参数拼写偏差（如 `--acceptance-cmd`） | **exit 2**，`Invalid arguments for "ac task add". Run with --help for usage.` | 修复成本 | 不指明具体无效参数名，增加人/模型纠偏轮次。 |

## 3. 三种提示节律对照（无提示 vs 按变化提示 vs 显式确认）

| 提示模式 | AC 现有对应路径 | 优点 | 缺陷 / 弃用风险 | 适用边界建议 |
| --- | --- | --- | --- | --- |
| **无提示（静默）** | 无变化轮次的 `hook delta` / Pi `before_agent_start` 静默；未配置 Hook 的 CLI 宿主 | 零 Token 税、零打扰 | 宿主无注入时，旧会话回切完全感知不到另一工具已推进或归档任务（见 S4 R2）。 | 仅适用于**指纹与水印均未变化**的常规编码轮次。 |
| **按变化提示（低噪单行/增量）** | `claude-session-start` 未绑定单行提示；`prime` `STALE (content_fingerprint_changed)`；Pi 变化注入 | 仅在漂移或未绑定时出现，不消耗无变化轮次注意力 | 目前缺少“交接基线检查点”与“新分支只读可见源分支来源摘要提示”，导致按变化提示覆盖不全。 | 应作为日常接续、切分支提示与旧会话回切水印的**默认模式**。 |
| **显式确认（阻塞/TTY 审批）** | L3 门禁（`--human-approved-policy`、`--global`、`--force` restore） | 确定性阻止静默提权与篡改测试（`DEC-04`） | 若错误外溢到高频日常动作（或用户误以为基础交接也需审批），会导致高绕过与弃用（呼应 G2 `G2-P01`/`G2-P02`）。 | 严格限定在 L3 策略、全局配置、强制恢复与保护路径变更；绝不扩展至 L1 交接。 |

## 4. 反例与候选建议（不代表实施授权）

- **强反例**：对于从不切分支、单工具工作的短任务，Git + 仓库内 `HANDOFF.md` 无需 Node 24、无需 `ac init`、也不存在 `wake` 后看不到摘要的断层；若新增提示不能减少真实跨会话人工纠正次数，不应增加默认输出。
- **候选建议（汇总至 S7/S9 裁决）**：
  1. **缩小摩擦（高优先级候选）**：评估两处不削弱 `DEC-04` 边界的改动——(a) `ac handoff save` 同事务记录只读恢复检查点，使非 Claude 宿主在保存后突发中断也能明确报告 `STALE (content_fingerprint_changed)` 而非 `UNKNOWN`；(b) 修复 `ac wake` 跨分支唤醒后 `ac prime --changed` 丢失唤醒摘要的体验断层（如将只读来源标注的唤醒快照显式呈现在目标作用域，不迁移任务状态或验收证据，与 `HANDOFF-BRANCH-01` 边界对齐）。
  2. **缩小认知税（中优先级候选）**：保持 `README` 零审批交接优先叙事；评估 `ac --help` 首屏收束（默认只列高频 6–8 条，`--help-all` 展全 26 条）与 CLI 未知参数精确报错。
  3. **不做 / 暂缓**：不取消跨分支默认隔离；不绕过 L3 非 TTY 审批门禁；在未拿外部流失数据前不投入重型单二进制打包改造（保留 `G2-Q05` 待实测）。
  4. **最小复核命令**：在新建可丢弃临时 Git 仓与独立 `AGENTCARRY_HOME` 中依次运行 `init --local-only` → `handoff save` → 改文件后 `prime --changed` → `hibernate` → `git checkout -b feat/woken` → `init --local-only` → `wake` → `prime --changed`，即可 100% 复现上述全部观察。
