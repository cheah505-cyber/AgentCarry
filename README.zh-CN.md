# AgentCarry（智续）

<p>
  <a href="https://github.com/cheah505-cyber/AgentCarry/blob/main/README.md">English</a> | <strong>简体中文</strong>
</p>

[![npm version](https://img.shields.io/npm/v/@agentcarry/cli)](https://www.npmjs.com/package/@agentcarry/cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)](https://github.com/cheah505-cyber/AgentCarry/blob/main/package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)

**让 AI 编程助手换工具、开新会话也不失忆——本地优先，单个 npm 包，MIT 开源。**

保留 `CLAUDE.md` / `AGENTS.md` 存放长期不变的约定，把动态任务、测试验收证明和 ≤500 tokens 的交接记录交给本机 SQLite（Node 24 内置 `node:sqlite` WAL + 只追加审计日志），并严格按 Git 仓库、worktree 和分支隔离。无论你在 **Claude Code**、**Codex CLI**、**Cursor**、**Google Antigravity** 之间切换，还是经历长会话压缩，下一个 AI 都能直接接着干——不用手工复制上下文，也不怕跳过测试验收。

```mermaid
flowchart LR
    init["ac init<br/>绑定 Git worktree 与分支"] --> prime["ac prime<br/>输出缓存友好的启动简报"]
    prime --> task["ac task claim → ac verify → ac task done<br/>内容快照绑定的强验收门禁"]
    task --> handoff["ac handoff save<br/>保存 ≤500 tokens 交接包"]
    handoff -->|"切换工具或新开会话"| next["下一个 Agent 自动接班<br/>零手工复制粘贴"]
```

---

## 它解决了什么问题？

1. **换工具 / 压缩上下文就失忆**：切模型或新开对话时反复复制背景与文件路径，AI 重新摸索半天，甚至重复做完的步骤。
2. **规则文件越写越长、前缀频繁变动**：把进度和临时备忘都塞进 `CLAUDE.md` / `AGENTS.md`，上下文越堆越重，频繁改文件头部还会破坏 Prompt Cache 前缀稳定。
3. **AI 嘴上说“改好了”却没过测**：没跑测试、测试文件被改脏、或者测完又改了代码，旧的退出码 `0` 被当成验收通过。
4. **多项目 / 多分支串味与记忆污染**：共享全局记忆导致仓库间上下文串台，或未受信任的输出、密钥混入持久规则。

---

## 核心优势

- **跨工具零复制接班**：通过 ≤500 估算 tokens 的作用域交接包与确定性 `ac prime`，让 Claude Code、Codex CLI、Cursor、Antigravity 从上一个工具停下的地方直接继续。
- **Token 有预算上限，不随历史膨胀**：`ac prime` 严格受预算约束；在 Linux 合成基准样例中，估算消耗 **835 tokens**，比原样堆叠同一份合成任务与交接历史的文本（**1,033 tokens**）**少用 19.2%**；`9/9` 次编译的静态前缀 SHA-256 哈希完全一致；调用方回传匹配的 `--last-fingerprint` 时，`ac hook delta` 注入 **0 tokens**（`--json` 仍输出状态元数据）。
- **清晰的人机分工，免日常繁琐维护**：每个 `(仓库, worktree, 分支)` 作用域只需跑一次 `ac init`（**新开分支或 worktree 后需要再跑一次**，新作用域默认为空以防串味；想把上下文带过去：原分支 `ac hibernate` → 新分支 `ac init && ac wake`）。**你只做一件事**：每个要验收的任务，花几秒在终端批准一条测试命令（以及偶尔批准 AI 提案的长期规则）。其余——`prime`、认领、验收、结单、保存交接、提出规则提案——全由 AI 通过 CLI（全量）或 MCP（7 个核心工具）完成。
- **验收不作假**：`ac verify` 将测试结果绑定到当前工作树快照及验收命令/配置摘要；验收后再改代码或测试，旧证据自动失效（`VERIFICATION_EVIDENCE_STALE`），阻止提前 `ac task done`。
- **长期规则不膨胀**：进入 `L1_HOT` 的长期规则必须附带结构化证据锚点（`task:`、`adr:`、`commit:`、`file:<path>:<line>`）并经人工批准；名额或预算满了必须替换旧规则，总量不会无限增长。
- **本地优先、零基础设施、零篡改**：单个 npm 包 + Node 24 内置 `node:sqlite`，无需 C++ 编译工具链、Docker、向量库、云账号或常驻后台进程。核心初始化只在仓内新增约 200 字节的 `.agentcarry/project.toml`（可选导出只读的 `PROJECT_INDEX.md`），动态状态全在本机 `~/.agentcarry/`，`ac adapter` 绝不修改你的全局工具配置。

---

## ⚡ 快速开始

### 环境要求
- **Node.js `>= 24.0.0`**（使用内置 `node:sqlite`）
- **Git**

### 安装

```bash
# 方式 A：通过 npm 安装
npm install -g @agentcarry/cli
ac --version

# 方式 B：从源码构建
git clone https://github.com/cheah505-cyber/AgentCarry.git
cd AgentCarry
npm install && npm run build
npm link   # 将 `ac` 与 `agentcarry` 暴露到 PATH（也可不全局链接，直接用 `npm run ac -- --help`）
```

### 1. 初始化当前分支作用域

在任意已有 Git 仓库中运行：

```bash
ac init    # 生成 .agentcarry/project.toml 并绑定当前 (clone, worktree, branch) 作用域
ac prime   # 输出固定不变的规则前缀 + 当前分支 / 任务 / 交接
```

### 2. 让你的 AI 工具自动用它（二选一）

```bash
# Claude Code：仅生成 SessionStart Hook（合并进 .claude/settings.local.json）
ac adapter claude-config
# Claude Code 挂载 MCP 需单独执行：
claude mcp add --transport stdio agentcarry -- ac mcp

# Codex CLI / Cursor / Antigravity / 其他：向 AGENTS.md 追加一段约 1 KB 的固定桥接说明
ac adapter agents-bridge >> AGENTS.md

# 提交项目清单文件，让协作者和其他 worktree 共享同一个 project UUID
git add .agentcarry/project.toml && git commit -m "chore: add agentcarry manifest"
```

### 3. 强验收任务与交接闭环

```bash
# 【由你本人在真实终端执行】创建带受信任验收命令的任务
# ⚠️ 这一步 AI 无法代劳（刻意的安全设计）：命令会展示要跑的测试命令，核对无误后键入 APPROVE 回车
# （示例假设当前仓库有可用的 `npm test` 脚本）
ac task add "实现解析器" --id T1 --acceptance "npm test" --human-approved-policy

# 【由 AI 或你执行】认领 → 编写代码与测试 → 验收（业务代码未提交也可直接验收；
# 若修改了受保护的测试或配置文件，请先提交再验收）→ 结单
ac task claim T1
ac verify T1
ac task done T1

# 切换工具或结束会话前保存 ≤500 tokens 交接记录：
ac handoff save --done "已完成 T1 解析器" --next "补充往返测试"
```

### 可选：多仓挂起恢复、卫生体检与本地面板

```bash
# 挂起当前项目，之后回到已初始化的作用域恢复并查看 Git 漂移
ac hibernate --reason "切去处理线上故障仓" --resume-condition "复盘完成后恢复"
ac wake

# 只读仓库卫生体检（加 --workspace /path/to/workspace 可扫描多仓）
ac doctor

# 启动本地只读治理面板（严格监听 127.0.0.1，打开终端打印的 URL；Ctrl+C 停止）
# 默认端口 47890，未显式指定 --port 时冲突自动顺延；传 --port 0 可使用随机空闲端口
ac ui
```

---

## AI 编程工具接入与实测矩阵

`ac adapter` 只把配置片段**打印到终端**，不会自动写入或改写任何工具配置文件，按需合并到对应文件即可：

```bash
ac adapter matrix               # 查看工具能力矩阵
ac adapter claude-config        # 仅 SessionStart Hook -> 合并到 .claude/settings.local.json
ac adapter codex-config         # stdio MCP 配置 -> 合并到 .codex/config.toml
ac adapter antigravity-config   # stdio MCP 配置 -> 实测路径 .agents/plugins/<plugin>/mcp_config.json
ac adapter cursor-config        # stdio MCP 配置 -> 合并到 .cursor/mcp.json
ac adapter cursor-rules         # Cursor 规则桥接 -> .cursor/rules/agentcarry.mdc
ac adapter gemini-config        # stdio MCP 配置（trust: false）-> 合并到 .gemini/settings.json
ac adapter agents-bridge        # 打印固定桥接段落，手动追加到 AGENTS.md
```

| AI 编程工具（Host） | 实测状态 | 实测二进制 / 版本 | 集成方式 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | **实测通过**（2026-12-09） | `claude 2.1.339` | `SessionStart` Hook + stdio MCP (`ac mcp`) + CLI |
| **Codex CLI** | **实测通过**（2026-12-09） | `codex-cli 0.174.0` | 显式 CLI + `AGENTS.md` 桥接 + stdio MCP (`ac mcp`) |
| **Google Antigravity** | **实测通过**（2026-12-09） | `agy 1.5.26` | `mcp_config.json` + `AGENTS.md` 桥接 + stdio MCP（`7/7` 工具） |
| **Cursor** | **实测通过**（2026-12-09） | `cursor-agent 2026.12.04-3564be9`（Cursor CLI；桌面版 IDE 未实测） | `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP |
| **通用 CLI / IDE Agent** | **通用回退** | 跨厂商通用回退（无全工具认证承诺） | `AGENTS.md` 桥接 + `ac` CLI + stdio MCP |
| **Gemini CLI** | **未实测** | 已有配置生成器；独立 CLI 二进制尚未实测 | `.gemini/settings.json` (`trust: false`) + `AGENTS.md` 桥接 |

**跨工具实测记录：**
- **Claude Code `2.1.339` ↔ Codex CLI `0.174.0`**（[完整报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ac008-live-signoff.md)）：**3 次真实切换**、**5/5 任务 `done`**、示例仓库 `26/26` 单测通过、**首步命中率 4/4（100%）**、**0 次人工纠错**、**0 次手工复制粘贴**。
- **Google Antigravity `agy 1.5.26` ↔ Cursor `cursor-agent 2026.12.04-3564be9`**（[完整报告](https://github.com/cheah505-cyber/AgentCarry/blob/main/docs/reviews/2026-12-09-ecosystem-live-signoff.md)）：**1 次切换**、**2/2 任务 `done`**、示例仓库 `5/5` 单测通过、Antigravity 实测调用全部 `7/7` stdio MCP 工具、Cursor 自动加载 `.cursor/mcp.json` 与 `.mdc`（`cursor-agent -p --force --approve-mcps`）、**首步命中率 2/2（100%）**、**0 次手工复制粘贴**、L1 提案保持 `proposed`（注：初始合成基准样例的种子字段曾人工修正一次 `acceptanceCommand`）。

---

## CLI 命令速查

<details>
<summary><strong>点击展开全部 17 个 CLI 命令</strong></summary>

| 分组 | 命令 | 用途 |
| :--- | :--- | :--- |
| **连续性** | `ac init` | 生成 `.agentcarry/project.toml` 并绑定当前 Git clone/worktree/branch 作用域 |
| | `ac prime` | 在预算内输出缓存友好的固定规则前缀 + 当前分支 / 任务 / 交接 |
| | `ac export-index` | 单向导出只读快照至 `.agentcarry/PROJECT_INDEX.md`（不反向写回 SQLite） |
| | `ac handoff <save\|show>` | 保存或查看作用域隔离的 ≤500 tokens 交接记录 |
| **验收与记忆** | `ac task <add\|list\|show\|claim\|suspend\|resume\|verify\|done>` | 作用域任务状态机与快照绑定的强验收门禁 |
| | `ac verify <taskId>` | 执行受信任验收命令并绑定当前工作树快照与命令摘要 |
| | `ac memory <add\|list\|show\|promote\|quarantine>` | L1/L2 记忆治理（写前安检、证据锚点、名额满了必须替换旧规则） |
| | `ac distill` / `ac import` | 从已验收历史提炼或从 `CLAUDE.md`/`AGENTS.md` 导入候选规则至待审提案队列（绝不自动晋升） |
| **多仓与体检** | `ac hibernate` / `ac wake` | 项目级挂起快照、唤醒 Git 漂移检测与跨 worktree 导出陈旧检测 |
| | `ac doctor` | 只读单仓卫生体检与可选多仓工作区检查 |
| **工具与面板** | `ac mcp` | 严格作用域绑定的 stdio MCP 服务（7 工具，调用方不可指定 `project_id`/`scope_id`） |
| | `ac hook <claude-session-start\|delta>` | Claude Code `SessionStart` 注入 + 基于指纹的增量提醒（指纹未变时注入 `0` tokens） |
| | `ac adapter <subcommand>` | 查看能力矩阵与向终端打印各工具配置/规则片段 |
| | `ac ui` | 本地 `127.0.0.1` 面板（默认端口 `47890`，未指定 `--port` 时自动顺延，默认只读） |
| | `ac coldread <prompt\|score>` | 新会话盲测：5 个问题检验接班是否到位 |

</details>

---

## 可复现基准与验证

在源码目录安装依赖后，可本地一键运行全量测试与离线防漂移基准（无需外部 API Key）：

```bash
npm install
npm run typecheck
npm test
npm run evals
```

已记录本地基线（Node `v24.23.0`，Linux 实测；**macOS / Windows 未实测**）：

> 在 Linux 合成基准样例中，`ac prime` 估算消耗 **835 tokens**，较同一合成任务与交接历史的文本渲染基线（**1,033 tokens**）**减少 19.2%**（路径长度会影响估算值）；`9/9` 次编译产生完全相同的静态前缀 SHA-256 哈希（仅指前缀稳定，不代表各厂商的实际缓存命中率）；传入匹配 `--last-fingerprint` 时 `ac hook delta` 注入 **0 tokens**（`--json` 仍输出状态元数据）；全量单元与集成测试（含真实内核 PTY 键入 `APPROVE` 回归）及 **6/6** 本地防漂移与安全探针全部通过。

---

## 安全与信任边界

- **治理护栏 ≠ OS 沙箱**：AgentCarry 在受控 CLI / MCP / UI 入口上强制执行确定性规则，**不宣称**能隔离同 UID 下的任意 Shell 命令。
- **MCP 作用域隔离**：MCP 客户端无法指定 `project_id` 或 `scope_id`；任务与交接按 `(clone, worktree, git_ref)` 隔离，已批准的 `L1_HOT` 规则在项目内共享。
- **写前安检**：受控写入入口扫描已知高置信度密钥模式（被拒绝的内容不会以明文写入审计日志），并对低信任来源中的 MemoryTrap 提示词注入载荷执行隔离。
- **本地面板边界**：`ac ui` 只监听 `127.0.0.1`，**打开即可读，不需要登录**；写操作（`promote` / `quarantine`）默认关闭，开启需显式加 `--enable-approvals`，并用启动时只打印在终端里的确认密钥放行（密钥不经过浏览器）；同时校验 `Host` / `Origin`，并拒绝基于过期页面的审批。

---

## 许可证

[MIT](https://github.com/cheah505-cyber/AgentCarry/blob/main/LICENSE)
