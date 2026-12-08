# v1.0.1 公开文档与 GitHub 项目介绍定稿（双盲复核收口版）

> **定稿依据**：已 100% 吸收 Codex（英文体验 + 技术真实性）与 GLM（中文转化 + 双语一致性 + 真实 PTY 实跑）两份复核报告的所有阻断、High、Medium 与 Low 项，包括：
> - 根治 `src/cli/shared.ts` 真实终端 `APPROVE` 交互审批的 `EAGAIN` 静默失败缺陷，并新增真实内核 PTY 延迟键入自动化回归测试（`61/61 PASS`）；
> - 明确 `ac init` 按 `(clone, worktree, branch)` 绑定（新分支/worktree 需重跑，跨分支可用 `hibernate -> init -> wake`）；
> - 中英 `README.md` / `README.zh-CN.md` 结构 100% 对齐（4 痛点 + 6 优势 + 清晰人机分工 + 绝对链接防 npm 404 + 中文去黑话 + macOS/Windows 未实测披露）。

---

## 一、GitHub Repository About

- **英文主推（已选定 B 版，75 chars）**：
  > `Carry your coding agent's project state across tools — locally, zero bloat.`
- **英文精简备选（Codex 建议，70 chars）**：
  > `Local project handoffs for AI coding agents across tools and sessions.`
- **中文标语**：
  > `让 AI 编程助手换工具、开新会话也不失忆——本地优先，单个 npm 包，MIT 开源。`

---

## 二、GitHub Repository Topics（去重优化后 12 个）

```text
ai-agents, coding-agents, agent-handoff, mcp-server, local-first, git-worktree, context-engineering, developer-tools, claude-code, codex-cli, cursor, google-antigravity
```

- **Homepage URL**：`https://www.npmjs.com/package/@agentcarry/cli`

---

## 三、分平台宣发定稿（中英双语）

### 1. 中文核心版（GitHub Release / 掘金 / V2EX 引言）
> **AgentCarry（智续）** 让 AI 编程助手换工具、开新会话后直接接着干。它把“做到哪了、下一步做什么、哪些规矩必须守”从越写越长的 `CLAUDE.md` / `AGENTS.md` 里拿出来，存进本机 SQLite，并按 Git 仓库、worktree、分支隔离。在 Claude Code、Codex CLI、Cursor、Antigravity 之间切换不用复制粘贴；任务只有在你批准的测试命令通过、且验收后代码没再被改动时才能标记完成。单个 npm 包，Node ≥ 24，无云服务、无常驻进程，MIT。
>
> - **Token 有上限**：`ac prime` 按预算输出，静态前缀在 9 次编译中字节完全一致；合成基准样例中比原样堆文本少 19.2%（835 对 1,033 估算 tokens）。
> - **验收不作假**：测试证据绑定当时的工作树快照，验收后再改代码或测试就自动失效。
> - **规则不膨胀**：AI 只能提案长期规则，需要证据锚点与你的批准，名额满了必须替换旧的。
> - **仓库干净**：核心初始化只多一个约 200 字节的 `project.toml`，不改全局配置。
>
> 已知限制：Gemini CLI 只有配置生成、未实测；仅在 Linux 实测（macOS / Windows 未实测）；任务与交接按分支隔离，新开分支需重新 `ac init`。

### 2. English Core (GitHub Release / Launch Post)
> **AgentCarry** (`@agentcarry/cli`) lets your coding agent pick up where the last one stopped — across Claude Code, Codex CLI, Cursor, and Antigravity, or after context compaction — without copy-pasting context. Keep `CLAUDE.md` / `AGENTS.md` for standing rules; AgentCarry stores dynamic tasks, ≤500-token handoffs, and evidence-backed rules in a local SQLite store scoped to your Git clone, worktree, and branch. Tasks only close while your approved test command passes on the exact worktree snapshot it was verified against. One npm package, Node ≥ 24, no cloud, no daemon, MIT.
>
> - **Budgeted tokens**: `ac prime` keeps a byte-identical static prefix across 9 of 9 compiles and used 19.2% fewer estimated tokens than a raw dump of the same synthetic history (835 vs 1,033).
> - **Honest "done"**: `ac verify` binds test evidence to the worktree snapshot; edit code or tests afterwards and the proof goes stale.
> - **Rules that can't bloat**: agents can only propose long-term rules—evidence anchors, your approval, zero-sum replacement.
> - **Repo stays clean**: ~200-byte `.agentcarry/project.toml`; global host configs are never touched.
>
> Known limits: Gemini CLI is config-only (standalone CLI untested); tested on Linux only (macOS / Windows untested); tasks and handoffs are branch-scoped (re-run `ac init` after creating a branch or worktree).

### 3. 短文案（X / Hacker News）
- **X 中文**：`开源了 AgentCarry（智续）：让 Claude Code / Codex / Cursor / Antigravity 互相接班的本地 CLI。任务只有通过你批准的测试才算完成，长期规则只能提案不能自封，数据全在本机 SQLite。npm i -g @agentcarry/cli，MIT。`
- **X English**：`AgentCarry (open source, MIT): a local CLI so Claude Code, Codex, Cursor & Antigravity can hand off work without copy-pasting context. Tasks only close when your approved tests pass on the exact tree. npm i -g @agentcarry/cli. Linux-tested; Gemini CLI not yet verified.`
- **Hacker News Title**：`Show HN: AgentCarry – Coding agents hand off work without copy-pasted context`

---

## 四、Set GitHub Description & Homepage, and Add Topics

```bash
gh repo edit cheah505-cyber/AgentCarry \
  --description "Carry your coding agent's project state across tools — locally, zero bloat." \
  --homepage "https://www.npmjs.com/package/@agentcarry/cli" \
  --add-topic ai-agents --add-topic coding-agents --add-topic agent-handoff --add-topic mcp-server \
  --add-topic local-first --add-topic git-worktree --add-topic context-engineering --add-topic developer-tools \
  --add-topic claude-code --add-topic codex-cli --add-topic cursor --add-topic google-antigravity
```
