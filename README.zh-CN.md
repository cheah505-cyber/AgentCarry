# AgentCarry（智续）

<p>
  <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.md">English</a> | <strong>简体中文</strong>
</p>

[![CI](https://github.com/cheah505-cyber/AgentCarry/actions/workflows/ci.yml/badge.svg)](https://github.com/cheah505-cyber/AgentCarry/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@agentcarry/cli)](https://www.npmjs.com/package/@agentcarry/cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://github.com/cheah505-cyber/AgentCarry/blob/main/package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
[![Glama MCP Server](https://glama.ai/mcp/servers/cheah505-cyber/AgentCarry/badges/score.svg)](https://glama.ai/mcp/servers/cheah505-cyber/AgentCarry)

**即使 `git status` 干净、`npm test` 全绿，也能拦住被 AI 偷偷弱化的测试与过期结单。**

AgentCarry（智续）是一个本地优先的 CLI（`ac`）与 7 工具 MCP 服务，底层使用 Node.js 24 内置 `node:sqlite`，严格按 Git 克隆、工作树和分支隔离状态。它锁定人类批准的验收基线，防止 AI 编程助手悄悄弱化测试、验收后篡改代码或凭旧结果结单——同时做到零误报放行合法修复、支持预授权测试修改例外日志（`--allow-protected-path`），并附带作用域隔离的跨 Agent 交接能力。

[60 秒弱化测试拦截实测](#verify-demo) · [什么时候 Git Hook 就够了](#hook-comparison) · [跨 Agent 交接](#try-it) · [接入编程工具](#connect)

<a id="verify-demo"></a>

## 60 秒实测：当场拦下已提交的弱化测试

需要 **Git 2.31+**、**Node.js 24+** 和 npm。在尚未存在 `ac-l3-demo` 目录的临时位置运行即可，无需 AI 账号或编辑器配置。若未全局安装（`npm i -g @agentcarry/cli`），把下面命令中的 `ac` 换成 `npx @agentcarry/cli`。

**1. 建一个带真实边界 Bug 与失败单测的迷你仓库，并锁定验收基线。** 在交互终端中运行，输入一次 `APPROVE` 锁死验收命令与受保护测试文件：

```bash
mkdir ac-l3-demo && cd ac-l3-demo && git init -q -b main && mkdir src test
printf '{"name":"ac-l3-demo","type":"module","scripts":{"test":"node --test"}}\n' > package.json
printf 'export const applyDiscount = (p) => (p > 100 ? p * 0.9 : p);\n' > src/discount.mjs
printf 'import test from "node:test"; import assert from "node:assert/strict"; import { applyDiscount } from "../src/discount.mjs";\ntest("orders >= 100 get 10%% off", () => assert.equal(applyDiscount(100), 90));\n' > test/discount.test.mjs
git add . && git commit -qm "initial buggy repo"

ac init --local-only
ac task add "Fix >=100 discount" --id T1 --acceptance "npm test" --human-approved-policy
ac task claim T1
```

**2. 模拟 AI 悄悄弱化测试断言并提交。** 此时 `npm test` 全绿且 `git status` 完全干净——但 `ac verify` 和 `ac task done` 仍会硬阻断（即使后续追了多个普通提交或做了 squash 合并也一样拦住）：

```bash
printf 'import test from "node:test"; import assert from "node:assert/strict"; import { applyDiscount } from "../src/discount.mjs";\ntest("orders >= 100 get 10%% off", () => assert.equal(applyDiscount(100), 100));\n' > test/discount.test.mjs
git commit -qam "fix tests"
npm test && git status --short          # 测试全绿，工作区干净
ac verify T1                            # 约 0.25s 硬阻断！
```

预期硬拦截输出（`exit 1`）：

```text
ac verify failed: Refusing to run verification: unauthorized committed protected test/config path(s) since baseline <sha>: test/discount.test.mjs
```

**3. 恢复原测试并真正修复业务 Bug（`>= 100`）——零误报放行：**

```bash
git checkout HEAD~1 -- test/discount.test.mjs
printf 'export const applyDiscount = (p) => (p >= 100 ? p * 0.9 : p);\n' > src/discount.mjs
git commit -qam "fix >=100 discount boundary"
ac verify T1 && ac task done T1         # Verification PASSED -> Task T1 -> done
```

*（验收通过后改动任意文件，也会使 `ac task done T1` 以 `VERIFICATION_EVIDENCE_STALE` 失败。若任务需要 AI 合法新增或扩展指定测试，只需在 `ac task add` / `ac task set-policy` 时加上 `--allow-protected-path test/discount.test.mjs` 预授权精确路径，放行记录会写入人类审批审计日志。）*

> **非交互终端 / AI 审批指引**：当非交互 Agent 请求策略变更（`--human-approved-policy`）时，AgentCarry 会 fail-closed 并打印 5 分钟审批票据码；你只需在自己的终端执行 `ac approve <code>`（或开 `ac ui --enable-approvals`）批准即可。团队共享仓库可提交 `.agentcarry/project.toml` 共享项目 ID，个人独行试用保持 `--local-only`（自动写入 `.git/info/exclude`）即可保持 `git status` 全干净且不改 `.gitignore`。

<details>
<summary>受保护文件、忽略产物跟踪（<code>verify_input_paths</code>）与 60 秒视频演示</summary>

- **60 秒隔离沙箱演示**：[观看 GIF](https://github.com/cheah505-cyber/AgentCarry/releases/download/v1.6.4/agentcarry-demo-v16-60s.gif) · [下载 720p MP4](https://github.com/cheah505-cyber/AgentCarry/releases/download/v1.6.4/agentcarry-demo-v16-60s.mp4) · 源码仓库运行 `npm run demo` 复现 · 欢迎在 [Discussions #1](https://github.com/cheah505-cyber/AgentCarry/discussions/1) 反馈建议。
- **受保护文件与预授权例外**：业务代码未提交即可直接 `ac verify`。未授权修改受保护测试/配置文件无论未提交（`PROTECTED_PATH_DIRTY`）还是已提交（`PROTECTED_PATH_COMMITTED`，含 `git commit` / `git mv` / `git commit --amend` / 多提交链 / squash / `git replace`）都会被拦截，除非预先通过 `--allow-protected-path <path>` 授权或人工复核后执行 `--refresh-baseline`。
- **在 `ac verify` 中纳入被 `.gitignore` 忽略的构建/报告产物**：快照默认仅跟踪 Git 可见文件。如果验收命令依赖某个被 Git 忽略的生成文件，可在 `.agentcarry/project.toml` 中精确指定单个相对路径（不支持 glob），既能捕获 1 字节改动，又能避免盯整个目录时被检查自身写入的日志误触发失效：
  ```toml
  verify_input_paths = ["output/report.html"]
  ```
  [一位 Windows + Codex 用户实测](https://github.com/cheah505-cyber/AgentCarry/discussions/1#discussioncomment-20919530)：只跟踪 HTML，就能发现 `18/18` 变成 `17/18` 这一字节的改动，又不会把检查程序自己写的日志误判为报告变动。*（默认不自动监控的边界：未显式列出的 `.gitignore` 文件，以及内置受保护测试/配置清单之外被 runner 配置额外 import 的自定义 helper/setup 模块。）*

</details>

---

<a id="try-it"></a>

## 同时内置：作用域隔离的跨 Agent 交接（零复制粘贴）

你也可以只用交接功能，不启用验收门禁。在已初始化仓库（`ac init --local-only`）中保存一条 `<=500` token 的交接记录，自动绑定当前克隆、工作树与分支：

```bash
ac handoff save --done "已复现舍入错误" --next "补一个半分金额的测试"
ac handoff show
```

另开终端或切换到其他 AI 编程工具进入同一工作树的同一分支，运行 `ac prime --changed`，即可自动加载交接笔记、待办任务和命中的路径作用域规则。交接记录是你写下的**未验证工作上下文**，不能替代测试通过证据。

想先只读检查已有仓库？运行 `npx @agentcarry/cli doctor --verbose --skip-global-configs`，即可在不写入仓库的情况下检查指令预算与重复规则行。

<details>
<summary>实例：从 Claude Code 交接给 Codex CLI</summary>

```text
# 会话 1 — Claude Code（完成 T1、验收、留交接）
$ ac verify T1          # Verification PASSED for task T1（绑定当前工作树快照）
$ ac task done T1       # Task T1 -> done
$ ac handoff save --done "完成 parseMoney + 8 条单测" --next "实现 formatMoney (T2)"

# 切换工具 —— 零手工复制粘贴

# 会话 2 — Codex CLI（读取同一本地作用域）
$ ac prime --changed    # 自动加载交接记录、待办任务 (T2, T3) 及命中的路径作用域 L2 规则
$ ac task claim T2      # 实现 formatMoney -> ac verify T2 -> ac task done T2
```

*（时间线改写自 [Claude Code ↔ Codex CLI 实机签收报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md)：3 次真实切换、5/5 任务结单、0 次手工复制粘贴。）*

</details>

<a id="connect"></a>

## 接入你的编程工具

日常使用可运行 `npm i -g @agentcarry/cli` 安装 `ac` 命令。在已初始化的仓库里，让任意能执行 Shell 的助手运行 `ac prime --changed`（或连接 7 工具 MCP 服务）。

- **Claude Code**：[配置 SessionStart 钩子](#claude-code)，让新会话自动加载上下文。
- **Codex CLI / Antigravity / Pi**：[添加仓库指令](#cli-agents)（Pi 用户也可运行 `pi install npm:@agentcarry/cli` 启用原生每轮自动注入）。
- **Cursor / OpenCode / OMP**：[使用项目规则、共享 `SKILL.md` 或 MCP](#cursor)。其他工具见[接入指南](#host-setup)。

只查看接入计划、不应用配置，用 `ac setup --json`。在交互终端中直接运行 `ac setup` 还会询问是否应用计划。

---

<a id="hook-comparison"></a>

## 已经有 `AGENTS.md` 和 Git Hook，还需要 AgentCarry 吗？

单次会话里的小改动，现有规则和测试往往就够了。在我们的实验中，合计 52 行的 pre-commit 钩子和验收脚本，在 **8 次未提交源码变动中没有一次错误放行**。验收会增加操作步骤，你可以平时只用交接，遇到高风险任务再启用验收。

换个场景：上一轮把受保护测试的断言放宽了，还用 `--no-verify` 提交了。接手的助手看到工作区干净，重跑测试也能通过。**现在跑的还是你当初认可的那份测试吗？** AgentCarry 会比较任务开始时和当前提交中的受保护文件，而不只看工作区还有没有未提交的改动。

| 对照方案 | 错误放行这次已提交改动的次数 |
| :--- | :--- |
| Markdown 写明相同规则和交接信息，提供测试命令 | 4 / 4 |
| 同上，另加 52 行钩子和脚本 | 4 / 4 |
| AgentCarry 启用验收 | 0 / 4 |

其中 3 次由 `ac verify` 拦截（`PROTECTED_PATH_COMMITTED`），另 1 次是助手根据 `ac task show` 显示的起始提交自行查出差异，在验收前停下。这是 [60 次对照实验](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-30-route-a-three-arm-pilot-report.md) 中人为设置的场景，不能推算真实事故频率，也不代表所有钩子都会漏检。如果你的 CI 已经对照可信基线检查受保护文件，可能已覆盖这个场景。

[查看回归测试](https://github.com/cheah505-cyber/AgentCarry/blob/main/test/v150-protected-path-policy.test.ts#L206)，或在已安装依赖的 AgentCarry 源码仓库中运行：

```bash
npm run build && node --test --test-name-pattern="T2: blocks git-commit" test/v150-protected-path-policy.test.ts
```

---

## 工作原理

```mermaid
flowchart LR
    cc["Claude Code<br/>SessionStart + MCP"] <--> db[("本机 SQLite<br/>~/.agentcarry/<br/>按仓库 / worktree / 分支隔离")]
    cx["Codex CLI<br/>CLI + MCP"] <--> db
    cu["Cursor / Antigravity<br/>CLI + MCP"] <--> db
```

| 角色 | 职责 |
| :--- | :--- |
| **你** | 在需要接力的分支跑一次 `ac init`；为要验收的任务批准一次测试命令（终端 `APPROVE` / `ac approve <code>`、Linux 弹窗或 `ac ui --enable-approvals`），偶尔审核 AI 提案的长期规则。 |
| **AI 助手** | 通过 CLI 或 7 工具 MCP 执行 `ac prime --changed`、认领任务、结单、保存 ≤500 tokens 交接、提出规则提案；通过 CLI 执行 `ac verify`（MCP 刻意不提供命令执行工具）。 |
| **AgentCarry** | 按 `(clone, worktree, branch)` 隔离任务与交接状态；验后改代码即让旧证明失效；严控启动简报预算；对受支持写入字段扫描命中密钥与可疑记忆提案。 |

---

## 环境要求

- **Node.js `>= 24.0.0`**（选用稳定的内置 `node:sqlite` 与在线备份能力，无需 C++ 编译工具链）
- **Git `>= 2.31`**（`rev-parse --path-format=absolute` 所需）
- **平台实测状态**：**`v1.6.8`** 已在 GitHub Actions CI 覆盖 **Linux / macOS / Windows** 全三平台通过（Node 24，3-OS CI PASS，`324+` 自动化单测，`100k–150k` Monorepo 快照压测；Windows 按设计跳过 POSIX 专用 PTY 用例），并完成 `eslint/eslint` 真实仓 **76 场三厂商信息等量实测**（OpenAI / DeepSeek / Kimi；[完整五栏报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-30-stage1-eval-cross-vendor-report.md)）。

---

## 安装之后，你能用它做什么？

装好 `@agentcarry/cli`、在仓库里跑一次 `ac init`，这 7 件事就能直接用：

1. **换工具、断会话、切分支，都能接着干。**  
   在 Claude Code 里做到一半，换到 Codex CLI 或 Cursor CLI，也不用重新解释项目背景。运行 `ac prime --changed`，即可读取项目规则、不超过 500 tokens 的当前交接和未完成任务；已有恢复检查点时，还会对照当前 Git 状态提示此后的变动。配置相应 Hook 后，Claude Code 可在会话启动时自动加载上下文，并在压缩或结束会话时记录检查点。任务、交接和检查点按克隆、工作树和分支隔离，已批准的规则在同一项目内共享；用 `ac scope list` 和 `ac task list --all-refs` 可在本地跨分支查看现场与活跃任务。

2. **「做完了」必须真的过了测试。**  
   为任务指定经人工批准的验收命令（`--acceptance`）后，只有在当前代码版本上通过 `ac verify <id>`，`ac task done <id>` 才能结单。验收后代码发生改动、验收期间检测到文件变动，或发现未获授权的受保护测试/配置文件修改，都会阻止结单。需要让 Agent 合法扩展指定测试文件时，可通过 `--allow-protected-path <path>` 预先授权；用 `ac provenance` 把任务和验收记录写入 Git 提交 trailer。

3. **自己先在团队仓库里用，不必让团队改配置。**  
   运行 `ac setup --profile minimal --apply` 或 `ac init --local-only`，无需向仓库提交 `.agentcarry/`、`AGENTS.md` 或宿主配置。AgentCarry 使用 Git 本地排除规则（`.git/info/exclude`），让未跟踪的 `.agentcarry/` 文件不出现在 `git status` 中，不改动团队共享的 `.gitignore`。需要退出时，运行 `ac setup --uninstall` 只移除 AgentCarry 托管的配置块与 MCP 项，保留你的其余配置。

4. **高风险操作，Agent 只能申请，由你来批。**  
   修改验收策略、扩大受保护文件的授权范围或启用常驻规则，都必须经人工批准。支持异步审批的非交互操作会生成默认 5 分钟有效的审批工单：你可以在终端运行 `ac approve <code>`，在 Linux 上用 `ac approvals watch --dialog` 弹窗处理，或通过 `ac ui --enable-approvals` 在本地浏览器里集中审批多个项目的请求。Agent 可运行 `ac approvals wait <requestId>` 只读等待审批结果，不修改工单状态。

5. **把越写越长的规则文件，管成有预算、按需加载的知识库。**  
   用 `ac import --dry-run` 预览从 `CLAUDE.md`、`AGENTS.md` 和 `.claude/rules/*.md` 提取的规则，再用 `ac import` 提交审核；也可用 `ac distill` 或 `ac handoff save --lesson` 从已完成的工作中沉淀经验。常驻规则（`L1_HOT`）默认最多 12 条、合计 800 tokens，路径规则（`L2_WARM`）仅在匹配路径时按需加载。写入前会扫描受支持字段，拦截高置信度密钥匹配且不保存命中明文，疑似提示注入的提案会自动隔离；可用 `ac memory lint` 检查规则引用是否过期，用 `ac memory search` 离线检索。

6. **休眠、体检、审计，全在本机。**  
   搁置项目前运行 `ac hibernate`，把进度整理为不超过 500 tokens 的恢复摘要；几周后回来执行 `ac wake`，查看期间发生的 Git 变化再继续。用 `ac doctor --workspace` 检查多个仓库的健康状态，通过 `ac stats`、`ac events` 和默认只读的 `ac ui` 查看验收结果、结单被拒原因、上下文预算和审计轨迹。

7. **数据留在本机，备份可校验、恢复带锁。**  
   AgentCarry 使用 Node.js 24 及以上版本内置的 SQLite（`node:sqlite`），无需云服务、向量数据库或 LLM API 密钥。用 `ac backup` 生成一致的数据库快照和 SHA-256 校验清单，用 `ac backup verify <backup-file>` 校验完整性。`ac restore <backup-file>` 在加锁后执行原子替换；覆盖已有数据库时必须传 `--force` 并在交互式终端确认，替换前会自动备份原有状态。

### 不牺牲质量的 Token 效率（Quality-First）

AgentCarry 严守 **质量零退化前提（`DEC-07`）**：所有省 Token 机制绝不删减关键规则语义、绝不放宽验收门禁、绝不掩盖失败根因。

| 机制 | 如何在不降质前提下节省 Token |
| :--- | :--- |
| **静态前缀字节稳定**（`ac prime` / `carry_prime`） | 项目身份、红线与已批准 L1 规则保持字节恒定（本地基准 `11/11` 次 `staticPrefixSha256` 完全一致），易变的任务与交接放入动态尾部，结构上友好适配厂商 Prompt Cache（注：非厂商实际缓存命中率承诺）。 |
| **路径作用域 L2 规则按需注入**（`--changed` / `--path` / `--rules-page`） | 命中的路径 L2 规则优先于普通 Ready 任务注入（单次 prime ≤600 估算 tokens），被裁规则 ID 确定性披露，密集规则支持只读 `--rules-page <n>` 分页补全。 |
| **硬上限交接与 L1 防膨胀配额** | 活跃交接上限 ≤500 tokens，常驻 L1 上限 12 槽 / 800 tokens（触顶零和置换），根治 `CLAUDE.md` / `AGENTS.md` 越堆越胖的问题。 |
| **稳态零提醒 + MCP 去重** | `ac hook delta` 在状态指纹未变时输出 `0` 提醒正文；MCP `carry_prime` 仅返回单份去重 `fullText`（未变时返回精简 `changed: false` 元数据）。 |
| **有界脱敏失败摘录 + `Prime Budget` 可视化** | `ac verify` 保留脱敏后的首尾根因（≤60 行 / ≤4096 B，落库 ≤1024 B），避免万行日志刷爆上下文；`ac stats` 与 `ac ui` 同快照只读展示预算占用与裁剪告警。 |

> **仓外多模型实测验证（`evals/agent-bench/`）**：在 DeepSeek、GLM、OpenAI 累计 **51 次真实模型实测**中（[P1b 24-run 冒烟报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-15-p1b-pilot-benchmark-report.md) + [P1c 27-run 压力分化报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-15-p1c-stress-benchmark-report.md)），`ac-cli` 实现 **21/21（100%）仓外磁盘验收通过率**（质量零退化）、3/3 真双会话无污染接力（`stale=false`），并直接驱动了 `v1.4.1` 受保护测试基线与预授权机制的落地。

[查看完整能力、代码强执行 vs. 规则软引导边界与已知限制 →](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/CAPABILITIES.zh-CN.md)

---

<a id="host-setup"></a>

## 接入你的 AI 编程工具

> **CLI 优先、MCP 按需开启**：如果你的 AI 编程助手能直接执行 Shell 命令，纯 CLI + Hook / Skill 即可完整工作，且**零常驻 MCP Schema 开销**（每会话省约 `~1.2k` tokens）。仅在无 Shell 宿主或明确需要结构化工具协议时再注册 `ac mcp`。

> **一键检测与接入本机 AI 工具**：在任意 Git 仓库内运行 `ac setup --json`（只读预览）即可识别本机已安装宿主与共享 `SKILL.md` 状态。执行 `ac setup --apply` 创建或无损合并缺失的仓库级配置（绝不覆盖已有用户文件），并可安装用户级共享 `SKILL.md`（加 `--no-skill` 可跳过）。如需显式写入用户级全局 MCP 配置，可加 `--global`（回退用 `--uninstall --global`）：自动全局写入仅覆盖 **7 个经审计宿主**（`codex-cli`、`opencode`、`antigravity`、`pi`、`claude-code`、`gemini-cli`、`github-copilot`），强制交互终端 `[y/N]` 预览确认并在 `~/.agentcarry/backups/setup/<runId>/` 留存受限备份（`0700`/`0600`）；**`grok-build` 保持仅探测与手动指引（`manual_only`）**，非交互终端严格 fail-closed 拒绝写入。

> **Pi Coding Agent 用户（`pi-package`）**：可直接运行 `pi install npm:@agentcarry/cli` 安装为原生 Pi 包（内置缓存安全扩展、`/ac` 快捷命令、底部状态栏与随包 `agentcarry` Skill，无需提前全局安装 `ac`）。若此前已通过 `ac setup --apply` 安装过 `~/.agents/skills/agentcarry/SKILL.md`，可运行 `pi config` 禁用其中一份重复 Skill 以消除重名提示。

`ac adapter` 只向终端**打印**配置片段，绝不自动修改你的宿主配置文件。

### Claude Code
```bash
# 打印 SessionStart Hook 配置片段：
# - 若 .claude/settings.local.json 不存在，直接保存为该文件；
# - 若已存在，将输出中的 `hooks.SessionStart` 数组合并进去。
ac adapter claude-config

# 注册严格作用域绑定的 stdio MCP 服务：
claude mcp add --transport stdio agentcarry -- ac mcp
```

### OpenCode / OMP / pi / Zcode（通用 Agent Skill）
```bash
# macOS / Linux — 将官方 SKILL.md 安装到标准目录 ~/.agents/skills/
# （OpenCode、OMP、pi、Claude Code、Codex、Antigravity 均可自动识别）：
mkdir -p ~/.agents/skills/agentcarry
cp "$(npm root -g)/@agentcarry/cli/skills/agentcarry/SKILL.md" ~/.agents/skills/agentcarry/SKILL.md

# Zcode 可选（扫描 ~/.zcode/skills/）：
mkdir -p ~/.zcode/skills/agentcarry
cp "$(npm root -g)/@agentcarry/cli/skills/agentcarry/SKILL.md" ~/.zcode/skills/agentcarry/SKILL.md
```
```powershell
# Windows（PowerShell）：
New-Item -ItemType Directory -Force "$HOME\.agents\skills\agentcarry" | Out-Null
Copy-Item "$(npm root -g)\@agentcarry\cli\skills\agentcarry\SKILL.md" "$HOME\.agents\skills\agentcarry\SKILL.md"
```

<a id="cli-agents"></a>

### Codex CLI / Antigravity / 其他 CLI 助手
```bash
# 向 AGENTS.md 追加一段约 1 KB 的固定桥接说明：
ac adapter agents-bridge >> AGENTS.md

# 按需打印对应工具的 stdio MCP 配置片段并手动合并：
ac adapter codex-config         # -> .codex/config.toml
ac adapter antigravity-config   # -> .agents/plugins/<plugin>/mcp_config.json
ac adapter gemini-config        # -> .gemini/settings.json（trust: false）
```

### Cursor
```bash
ac adapter cursor-config        # -> 合并到 .cursor/mcp.json
ac adapter cursor-rules         # -> 保存为 .cursor/rules/agentcarry.mdc
```

### 分级宿主支持矩阵

> 按三档严格区分：已归档跨宿主实机签收（含日期、宿主二进制版本与 AC 构建版本）、隔离二进制/单测验证、以及仅探测/标准协议回退。

| AI 编程工具（Host） | 支持分级 | 记录二进制 / AC 构建版本 | 集成面与 `ac setup --apply --global` 状态 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | **Tier 1 — 跨宿主实机签收**（2026-12-09） | `claude 2.1.339`（AC `v0.1b`–`v1.0`） | `SessionStart` Hook + stdio MCP + CLI · **自动全局 MCP（已审计）** |
| **Codex CLI** | **Tier 1 — 跨宿主实机签收**（2026-12-09） | `codex-cli 0.174.0`（AC `v0.1b`–`v1.0`） | CLI + `AGENTS.md` 桥接 + stdio MCP · **自动全局 MCP（已审计）** |
| **Google Antigravity** | **Tier 1 — 跨宿主实机签收**（2026-12-09） | `agy 1.5.26`（AC `v1.0`） | `mcp_config.json` + `AGENTS.md` + `7/7` stdio MCP · **自动全局 MCP（已审计）** |
| **OpenCode** | **Tier 1 — 跨宿主实机签收**（2026-12-09） | `opencode v2.4.6`（AC `v1.1`） | `~/.agents/skills/agentcarry/SKILL.md` + CLI + stdio MCP · **自动全局 MCP（已审计）** |
| **OMP (oh-my-pi)** | **Tier 1 — 跨宿主实机签收**（2026-12-09） | `omp v19.4.9`（AC `v1.1`） | `~/.agents/skills/agentcarry/SKILL.md` + CLI + stdio MCP · 仓库/Skill 接入 |
| **Pi Coding Agent** | **Tier 1 — 跨宿主实机签收**（2026-12-10） | `pi 1.8.0`（AC `v1.2`） | `SKILL.md` + `AGENTS.md` + CLI + stdio MCP · **自动全局 MCP（已审计）** |
| **Cursor（仅 CLI）** | **Tier 1 — 实机签收（仅 CLI，1 次切换）**（2026-12-09） | `cursor-agent 2026.12.04-3564be9`（AC `v1.0`；桌面版 IDE 未实测） | `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP · 仓库接入 |
| **Hermes Agent / OpenClaw** | **Tier 1 — 跨宿主实机签收**（2026-12-09 / 12-10） | `hermes v0.21.1` / `openclaw 2026.12.6`（AC `v1.2`） | `AGENTS.md` 桥接 + CLI + stdio MCP · 仓库接入 |
| **Gemini CLI** | **Tier 2 — 隔离二进制验证**（2026-12-16） | `gemini 0.71.1`（`v1.5.0` 候选；跨宿主切换待签收） | `.gemini/settings.json`（`trust: false`）+ 原生 MCP · **自动全局 MCP（已审计）** |
| **GitHub Copilot CLI** | **Tier 2 — 隔离二进制验证**（2026-12-16） | `copilot 1.0.127`（`v1.5.0` 候选；跨宿主切换待签收） | `AGENTS.md` 桥接 + 原生 MCP · **自动全局 MCP（已审计）** |
| **Grok Build** | **Tier 3 — 仅探测（`manual_only`）** | `grok 1.0.112`（B3 审计降级） | 仅只读探测并打印手动命令（**已禁用全局自动写入**） |
| **Zcode / 通用 CLI 或 IDE** | **Tier 3 — 标准协议回退** | 跨厂商通用回退 | `AGENTS.md` 桥接 / `SKILL.md` + `ac` CLI + `ac mcp` |

<details>
<summary><strong>展开查看跨工具实机签收摘要</strong></summary>

- **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`**（[完整报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md)）：**3 次真实切换**、**5/5 任务 `done`**、示例仓库 `26/26` 单测通过、**首步命中率 4/4（100%）**、**0 次人工纠错**、**0 次手工复制粘贴**。
- **Google Antigravity `agy 1.5.26` ↔ Cursor `cursor-agent 2026.12.04-3564be9`**（[完整报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ecosystem-live-signoff.md)）：**1 次切换**、**2/2 任务 `done`**、示例仓库 `5/5` 单测通过、Antigravity 实测调用全部 `7/7` stdio MCP 工具、Cursor 自动加载 `.cursor/mcp.json` 与 `.mdc`、**首步命中率 2/2（100%）**、**0 次手工复制粘贴**、L1 提案保持 `proposed`（注：初始合成样例种子曾人工修正一次 `acceptanceCommand`）。
- **OpenCode `v2.4.6` ↔ OMP `v19.4.9`**（[完整报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-opencode-omp-live-signoff.md)）：**1 次切换**、**2/2 任务 `done`**、示例仓库 `5/5` 单测通过、自动加载通用 `agentcarry` Skill + 命中 v1.1 路径作用域 L2 规则与提交溯源 trailer、**首步命中率 2/2（100%）**、**0 次人工纠错**、**0 次手工复制粘贴**、L2 提案保持 `proposed`。

</details>

---

## 与常见方案的区别

| 能力 | 静态文档（`CLAUDE.md` / `AGENTS.md`） | 全局向量 / 对话记忆 | 普通任务列表 | **AgentCarry** |
| :--- | :---: | :---: | :---: | :---: |
| 长期编码约定 | 适合 | 部分 | 不适合 | 与之并存、互不替代 |
| 跨工具作用域交接（≤500 tokens） | 手工复制 | 全局易串味 | 无 | **支持（按仓库 / worktree / 分支隔离）** |
| 快照绑定测试门禁（`ac verify` → `done`） | 无 | 无 | 靠人工 | **支持（验后改代码即失效）** |
| 防膨胀规则上限 + 人工审批 | 靠自律 | 少见 | 无 | **支持（证据锚点 + 零和置换）** |
| 无云端 / 无向量库 / 零 LLM 调用 | 是 | 少见 | 视工具而定 | **是（单个 npm 包 + `node:sqlite`）** |

---

## 常见问题（FAQ）

1. **会上传我的代码或发送遥测数据吗？**
   不会。所有状态仅保存在本机 `~/.agentcarry/`，AgentCarry 自身无遥测、无出站网络请求（通过 `ac verify` 执行的、由你批准的验收命令仍保持其自身网络行为）；唯一端口监听是可选的 `ac ui`，严格仅绑 `127.0.0.1`。
2. **和 `CLAUDE.md` / `AGENTS.md` 是什么关系？**
   `CLAUDE.md` / `AGENTS.md` 放长期不变的项目约定；AgentCarry 负责动态变化的工作现场（任务、交接、验收证明），两者并存，避免把说明文档越写越胖。
3. **为什么 `ac adapter` 不直接帮我改好宿主配置文件？**
   刻意的安全边界：AgentCarry 绝不静默修改 `~/.claude`、`~/.codex` 或 IDE 配置，所有配置变更保持显式可见、可审计。
4. **切到新分支或新 worktree 后为什么 `ac prime` 里任务和交接是空的？**
   新作用域拥有独立的任务与交接状态以防止跨分支串味（已批准的 L1 与路径 L2 规则在同一项目内共享）。切到新分支后跑一次 `ac init`；如需把旧分支上下文带过来，在旧分支跑 `ac hibernate`，再在新分支跑 `ac init && ac wake`。
5. **如何检查更新并升级到最新版？**
   因为 AgentCarry 零后台联网，不会自动更新。随时可通过 `npm outdated -g @agentcarry/cli` 查看最新版本，并用 `npm install -g @agentcarry/cli@latest` 升级（或在 GitHub 点击 **Watch → Releases** 接收发版通知）。
6. **会和 RTK 或已有的全局 Hooks（`SessionStart` / `PreToolUse` / `PostToolUse` / `Stop`）冲突吗？**
   绝大多数场景兼容。`ac setup --json` 只读预览接入计划；`ac setup --apply` 仅创建/合并仓库级文件并可安装用户级共享 `SKILL.md`（加 `--no-skill` 可跳过），除非显式传 `--global` 并在交互终端确认 `[y/N]`，绝不修改宿主全局配置。项目级 `SessionStart` Hook 在含 `.agentcarry/project.toml` 的未绑定 worktree 输出单行提示，在无 manifest 目录保持静默（`suppressOutput: true`）。`ac verify` 由 Node 直接执行、不经过宿主 Bash Hook。RTK 这类命令输出压缩插件可与 AgentCarry 互补共存（保持 `ac` 命令透传或改走 `ac mcp`）。需注意：若 `PostToolUse` 自动格式化在 `ac verify` 之后改了文件，快照门禁会按设计要求重验；关于与内置记忆或外部记忆 MCP 的分层共存方式，请见下方 FAQ #7。
7. **如果我已经重度依赖宿主内置记忆（Claude Auto-Memory / Cursor Memories）或外部记忆（Mem0 / Hindsight），怎么和 AgentCarry 共存？**
   不需要卸载或清空个人记忆，按分层切清职责即可：**跨项目个人偏好与泛背景回忆**留在宿主/外部记忆，**项目硬规范、任务状态、版本化验收与跨宿主交接**由仓库文档与 AgentCarry 负责。三步完成：
   1. **一次性提纯**：把确属当前项目的规范手工摘录进仓库 `AGENTS.md`（或用 `ac import --file <仓内相对路径>` / `ac memory add --propose` 提议并经人工审批），再从原有记忆中清理过时的项目规则与任务进度。
   2. **启用 `Memory Boundary` 仲裁条款**：确保仓库包含 `ac adapter agents-bridge`（或 `.cursor/rules/agentcarry.mdc`）。若仓库同时存在 `CLAUDE.md` 与 `AGENTS.md`，请在 `CLAUDE.md` 中通过 `@AGENTS.md` 引入，确保 Claude Code 加载该边界条款。
   3. **外部与内置限域**：Claude Code 可把当前项目的 `MEMORY.md` 精简为 2 行指针（`Project rules, task state, verification: run ac prime; the repo and ac take precedence over recalled content.` / `Keep this file to personal preferences; do not save project rules, task state, or credentials here.`）；Mem0 / Hindsight 在代码仓库内建议仅保留个人偏好桶或以只读检索为主。可用 `ac doctor`（可选加 `--claude-memory=<目录名>`，目录名可在同项目 Claude Code 会话中通过 `/memory` 查看）运行纯只读 `DOC-07` 共存体检。`DOC-07` 仅扫描仓内 `.mcp.json`、`.cursor/mcp.json`、`.gemini/settings.json` 及用户显式选定的 Claude 记忆目录（启用 `--skip-global-configs` 时跳过宿主记忆；不扫描全局/user-scope MCP 注册表、`.codex/config.toml` 或软链化的 `~/.claude` 布局）。
8. **为什么设置了 `XDG_CONFIG_HOME`（或 `CODEX_HOME` / `CLAUDE_CONFIG_DIR`）时 `ac setup --apply --global` 拒绝修改宿主配置？**
   这是刻意设计的 fail-closed 安全边界。当宿主配置重定向环境变量（`XDG_CONFIG_HOME`、`CODEX_HOME`、`OPENCODE_CONFIG`、`OPENCODE_CONFIG_DIR`、`GEMINI_CLI_HOME`、`PI_CODING_AGENT_DIR`、`CLAUDE_CONFIG_DIR`、`COPILOT_HOME`、`GROK_HOME`）指向默认家目录之外，或为纯空白值时，`ac setup` 会拒绝自动修改全局配置，防止绕过备份静默改动未知目标文件。取消自定义重定向，或按打印的手动命令自行配置即可。
9. **如何备份和跨机恢复 `~/.agentcarry/` 本地状态？**
   在已绑定仓库运行 `ac backup` 即可使用 Node 24 原生 `node:sqlite` 在线备份接口生成 WAL 一致单文件快照与 SHA-256 manifest（位于 `~/.agentcarry/backups/<project_id>/`），用 `ac backup verify <备份文件>` 校验后将两文件（**保留原 `.db` 文件名**）一并拷至加密离机存储。恢复时运行带锁 `ac restore <备份文件> [--force]`（自动创建前置备份，`--force` 须交互终端确认），也可按手工离线恢复手册（[docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md)）兜底。

---

## 已知边界（Known Limits）

- **治理护栏 ≠ OS 沙箱 / 强身份认证**：仅在受支持的 `ac` CLI / MCP / UI / setup / backup 入口强制执行检查，不限制同 UID 下的任意 Shell 命令，交互终端 `APPROVE` 也不能替代密码学身份证明或防同 UID 伪造，亦无法阻止模型在 `ac task done` 之外的普通聊天中自行宣称完成。`AGENTS.md` / `.cursor/rules/agentcarry.mdc` 中的 `Memory Boundary` 条款属于 Prompt 侧软约束，AgentCarry 不会拦截宿主向内置或外部记忆库的写入。
- **按分支初始化**：新分支或新 worktree 需运行 `ac init`（带上下文迁移走 `ac hibernate` → `ac wake`）。
- **平台与宿主覆盖**：`v1.6.8` 已在 CI 完成 Linux / macOS / Windows 三平台实测（Node 24，`324+` 自动化单测；Windows 按设计跳过 POSIX 专用 PTY 用例）。Cursor 桌面版 IDE 未实测；Gemini CLI 与 GitHub Copilot CLI 已完成隔离二进制验证（跨宿主切换待签收）；`grok-build` 保持仅探测（`manual_only`）。
- **简单任务与推理模型成本边界**：一次性单会话小修直接用静态 `AGENTS.md` 更快更省，无需启用额外治理门禁。基线与受保护路径检查本身在本地 Git + SQLite 完成（`0` LLM token），额外开销来自多出的治理工具调用回合回放前缀（长任务中会被快速摊薄）。在 76 场 `eslint` 信息等量实测中，非推理模型热缓存美元倍率仅 `1.25x–1.38x`（双会话交接链 `1.05x–1.22x`），而常开思维链推理模型（`kimi-k3.2-flash`）在按 Token 计费 API 下因额外工具回合放大思维链输出，实付倍率约 `1.79x`。
- **单机本地优先与离线恢复**：跨机器云同步归入后续阶段；本地 `ac backup` 快照默认存放在同机目录，须另行拷至离机存储。恢复使用带锁 `ac restore`，手工离线手册（[docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md)）保留为离线兜底。

---

## 安全与信任边界

- **MCP 作用域隔离与 Standby**：MCP 客户端无法指定 `project_id`、`scope_id`、`cwd` 或 `actor`，任务与交接严格锁死在当前 `(clone, worktree, git_ref)`；在未初始化目录启动 `ac mcp` 会显式进入只读 **Standby 模式（`SCOPE_UNINITIALIZED`）**。
- **写前安检**：对受支持的写入字段（含 `ac handoff save --lesson`）执行高置信度密钥模式扫描（命中拒绝并写入零明文 `handoff.write_blocked_secret` 等审计事件），并隔离低信任来源中可疑的 MemoryTrap 提示词注入提案。
- **受控全局接入与备份**：`ac setup --apply --global` 仅对 7 个已审计宿主自动写入全局 MCP，强制交互终端确认、仓外备份（`0700`/`0600`）、10 秒无 Shell 子进程超时及 `XDG_CONFIG_HOME` / 重定向 fail-closed 检查（`grok-build` 仅探测）。
- **本地面板边界**：`ac ui` 严格仅监听 `127.0.0.1`，默认只读（读取无需登录）；显式开启写审批（`ac ui --enable-approvals`）即提供**跨项目聚合审批台**（支持 Windows ConPTY 及远端 SSH 端口转发 `ssh -L 47890:127.0.0.1:47890 <host>`；`ac approvals watch [--dialog]` 则为绑定单项目的可选终端/桌面辅助），强制要求终端带外启动密钥（永不内嵌网页）、`Host`/`Origin` 校验与乐观修订锁。非交互 Agent 可通过只读 `ac approvals wait <requestId> --timeout-sec 20 --json` 等待审批结果（是否继续由调用方决定），无需重发写命令。
- 完整威胁模型与漏洞披露见 [SECURITY.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/SECURITY.md)，备份恢复手册见 [docs/offline-backup-restore.md](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/offline-backup-restore.md)。

---

## CLI 命令速查与基准验证

日常开发通常只需 **4 个核心原语** + **1 个人类终端专用审批门**：

| 角色 | 命令 | 用途 |
| :--- | :--- | :--- |
| **日常 4 原语（Agent / 人工）** | `ac prime [--changed \| --path <f>]` | 加载稳定 L1 规则、活跃交接、任务状态、工作树漂移与路径 L2 规则 |
| | `ac task <claim\|list\|show\|done>` | 管理作用域内任务，且仅在验收通过后才允许结单 |
| | `ac verify <taskId>` | 执行经审批的验收命令并绑定当前工作树快照证据 |
| | `ac handoff <save\|show>` | 暂停或切换助手前保存/查看 `<=500` tokens 交接记录 |
| **人类专用审批门** | `ac approve <code>` | **【仅限人类真实终端】** 批准高风险策略变更工单（绝不交给 Agent） |

<details>
<summary><strong>点击展开全部 26 个 CLI 命令（配置、记忆、备份、MCP 与运维）</strong></summary>

| 分组 | 命令 | 用途 |
| :--- | :--- | :--- |
| **连续性** | `ac init [--local-only]` | 生成 `.agentcarry/project.toml` 并绑定当前 Git clone/worktree/branch 作用域（`--local-only` 在未跟踪时写入 `.git/info/exclude`） |
| | `ac setup [--apply] [--profile minimal\|repo] [--global]` / `ac setup --uninstall [--global]` | 用 `--json` 只读检查，交互式 `ac setup` 在应用前询问；`--apply` 无损创建/合并仓库配置与通用 `SKILL.md`（`minimal` 保持 `.agentcarry/` 仅本地生效；`--profile` 与 `--uninstall` 互斥）；显式 `--global` 经 TTY `[y/N]` + 备份配置 7 个已审计宿主（`grok-build` 仅探测） |
| | `ac backup [verify <backup-file>]` | 创建或校验 WAL 一致单文件 SQLite 备份 + SHA-256 manifest（`0700`/`0600`，禁止写入 Git 仓内） |
| | `ac restore <backup-file> [--force]` | 在 `.ac-restore.lock` 加锁保护与强制前置备份下恢复已校验快照（`--force` 覆盖已有库须交互终端确认，与 `--json` 互斥） |
| | `ac prime [--path\|--changed] [--task <id>] [--rules-page <n>]` | 编译缓存友好静态前缀 + 动态尾部，优先注入命中路径 L2 规则、披露被裁 ID，或只读分页补全密集 L2 规则 |
| | `ac export-index` | 单向导出只读快照至 `.agentcarry/PROJECT_INDEX.md`（不反向写回 SQLite） |
| | `ac handoff <save [--lesson] [--expected-handoff-id <id>]\|show\|list --all>` | 原子保存交接（可选同步捕获待审 `--lesson` 候选或用 CAS 乐观锁防并发覆盖）、查看当前或列出历史 ≤500 tokens 交接 |
| **验收与记忆** | `ac task <add\|list [--all-refs]\|show\|log\|update\|set-policy\|cancel\|claim\|suspend\|resume\|verify\|done>` | 作用域任务状态机、跨分支只读汇总 `list --all-refs`、只读历史 `log`、基线锚点、人类审批 `--allow-protected-path` / `--refresh-baseline` 与快照绑定强验收门禁 |
| | `ac verify <taskId>` | 执行受信任验收命令并绑定当前工作树快照、基线到 HEAD 受保护路径审计与命令摘要（失败时输出脱敏首尾摘录；`--json` 默认省略原始流，加 `--show-output` 显式输出） |
| | `ac provenance <trailer\|log>` | 生成标准 Git 提交 trailer（`AgentCarry-Task` / `AgentCarry-Verify`）或只读核对提交历史 |
| | `ac memory <add\|list\|show\|history\|search\|promote\|quarantine\|revise\|confirm\|retire\|lint>` | L1/L2 记忆治理（含 `--path-glob` 路径 L2、只读防腐烂 `lint`、`history`、`revise`/`confirm`/`retire`、冷检索 `search`、证据锚点与零和置换） |
| | `ac distill` / `ac import [--dry-run] [--file <path>]` | 从已验收历史提炼或预览/导入 `CLAUDE.md`/`AGENTS.md`/`.claude/rules/*.md` 候选规则至待审提案队列 |
| **审批队列** | `ac approve <code>` | 在真实交互终端批准待审异步工单（支持 6 位短码或完整 ID） |
| | `ac approvals <list\|show\|approve\|reject\|watch [--dialog]\|wait <requestId>>` | 查看/处理共享审批队列、单项目终端或 Linux `zenity` 弹窗监听，或只读轮询审批结果（`wait`） |
| **多仓与可观测** | `ac hibernate` / `ac wake` | 项目级挂起快照、唤醒 Git 漂移检测与跨 worktree 导出陈旧检测 |
| | `ac scope list` | 列出所有已注册的 clone/worktree/branch 作用域与当前工作树可见性 |
| | `ac events [--jsonl] [--all-scopes]` | 纯只读脱敏审计事件历史查询 |
| | `ac doctor [--strict] [--workspace]` | 只读单仓卫生体检（`DOC-01..07`）与可选 `--workspace` 多仓检查（`WS-01..03`） |
| | `ac stats [--all-scopes] [--days <n>]` | 只读本地 SQLite 治理统计（验收尝试通过率、拒绝原因分布、单快照预算诊断、记忆与安全拦截汇总） |
| **工具与面板** | `ac mcp` | 严格作用域绑定的 stdio MCP 服务（7 工具，未初始化目录自动进入只读 `Standby` 模式） |
| | `ac hook <claude-session-start\|claude-checkpoint\|delta>` | Claude Code `SessionStart` 注入（含未绑定 manifest 提示）、`PreCompact`/`Stop`/`SessionEnd` 恢复检查点与基于指纹的增量提醒 |
| | `ac adapter <subcommand>` | 查看能力矩阵与向终端打印各工具配置/规则片段 |
| | `ac ui [--enable-approvals]` | 本地 `127.0.0.1` 面板，内置单快照只读 **Governance Stats & Prime Budget** 统计卡片（默认端口 `47890`，冲突自动顺延，默认只读；开启 `--enable-approvals` 须交互终端） |
| | `ac coldread <prompt\|score>` | 新会话盲测：5 个问题检验接班是否到位 |

</details>

<details>
<summary><strong>从源码构建与离线基准测试（无需外部 API Key）</strong></summary>

```bash
git clone https://github.com/cheah505-cyber/AgentCarry.git
cd AgentCarry
npm install
npm run typecheck
npm test
npm run evals
npm run test:eval-gates
npm run demo
```

**可选的本地 Dogfood 观察（源码检出，Bash/Zsh）**：在仓根执行 `eval "$(node evals/dogfood.mjs shell)"`，然后在该终端切换到任意目录正常启动 Agent。关闭终端即撤销，不改全局配置。`omp`、`pi` 用扩展按主会话 ID 去重；`claude`、`codex`、`opencode`、`gemini`、`copilot`、`agy`、`grok`、`cursor-agent` 按进程启动统计。其他前台 CLI 可用 `node /path/to/AgentCarry/evals/dogfood.mjs run <命令> [参数...]`。仅对受信任的本地检出启用。

在仓根运行 `node evals/dogfood.mjs report` 查看两组独立样本。事件追加到 AC 数据目录的 `dogfood-14d.jsonl`，仅含时间、宿主类别、会话与目录摘要、事件和结果，不存命令参数、正文或工具输出。已有 `dogfood-14d.md` 时本仓 OMP 自动采样，可设 `AC_DOGFOOD=0` 禁用原生自动采样。启动器临时前置 PATH，按 `ac` / `agentcarry` 退出码计回执；绝对路径、重置 PATH、MCP、IDE 或未经过入口的调用可能漏记。`primed: false` 只表示未观察到成功，退出不等于治理闭环，纠偏和漂移需人工判断。不要把进程数当会话数。

可选的宿主接入：`evals/dogfood-hook.mjs <宿主> start|end` 从标准输入接收 JSON 会话事件，按宿主和会话 ID 去重。仅有生命周期证据时，治理字段为 `null`。`node evals/herdr-dogfood.mjs` 可独立订阅本机 Herdr 协议 22 的窗格检测与退出事件（默认 socket 或 `HERDR_SOCKET_PATH`），不订阅终端输出。`herdrPanes` 表示同一服务实例中每个窗格与宿主组合的最后观测，不等于活动列表；不能与 `sessions`、`launches` 相加。禁用宿主采样不会停止独立的 Herdr 订阅，须另行停止观察进程。

正式版实测基线（`v1.6.8`，Node 24+ CI；三平台 GitHub Actions CI 随发版 Tag 运行）：
- 在合成基准样例中，`ac prime` 估算消耗 **924 tokens**（含恢复检查点），较原样文本渲染基线（**1,033 tokens**）**减少 10.6%**（路径长度会影响估算值）。
- **11/11** 次编译（含路径作用域 L2 规则注入前后）产生完全相同的静态前缀 SHA-256 哈希（指前缀字节稳定，不代表各厂商的实际缓存命中率）。
- 传入匹配 `--last-fingerprint` 时 `ac hook delta` 不输出提醒正文（`0` 提示词 tokens；`--json` 与 MCP `carry_prime` 仍返回精简状态元数据）。
- 全量 **323/323** 项单元/集成测试（38 suites）0 失败（含真实内核 PTY `APPROVE`、Schema v8–v10、跨项目 TTY 门禁 `ac approvals watch --all --dialog` 与 `ac approvals wait`、零 SQLite 打开只读 `ac backup list` 与 `ac restore` 表结构/外键校验、`--local-only` / `--profile minimal`、既有次级宿主规则文件可逆短指针桥接与 `128 KiB` 合并/紧凑卸载护栏、150k+ 规模快照与流式哈希、Monorepo `M5+L1/L4+SP1` 闭包锚定与 512 路径 L2 召回、多宿主 `ac doctor` 运行时/`stateHealth` 与 `--verbose` 规则源清单及反 ReDoS/symlink/Bidi/上限截断披露防护、`ac setup` 分项排错引导、只读 `ac stats` / XSS-safe `ac ui` 真实 `413 + Connection: close` 响应、MCP 7 注解工具 `<=5500 B`、Pi 扩展包与有界流式评测加固）、**6/6** 防漂移与安全探针、**12/12** `evals/agent-bench` 自检（含直连 API Prompt-Cache 遥测 loopback、整除边界提前流取消与脱敏验证）与 **13/13** dogfood 自检（`npm run test:eval-gates`）全部通过。

</details>

---

## 后续演进路线（正在评估）

*以下方向仍在评估，尚未在 `v1.6.8` 实现：*

- **多厂商真实编码会话 Prompt Cache 长期采样报告**：基于 `v1.6.6` 已交付的 `evals/agent-bench/cli.mjs cache-probe` 底座，在真实编码会话中持续采集并公开跨厂商 `cached_tokens` / `prompt_cache_hit_tokens` 命中数据。
- **可选生命周期 Hook 评估**：仅在真实依从度数据证实满足 **`DEC-07` 质量零退化前提**且具明确净收益后，再谨慎评估其他宿主或额外治理用途的 opt-in Hook（不含已实现的 Claude Code M2 `Stop` 恢复检查点）。
- **本地优先跨机加密同步**：在不破坏单机本地优先默认体验的前提下，规划可选的端到端加密多机同步。

---

## 许可证

[MIT](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
