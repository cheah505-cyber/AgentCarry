# ShiftGate 精华吸收路线图与 2026 生态/御三家佐证归档

- **日期**：2026-12-08
- **状态**：已归档（L2 参考资产；战略决定：ShiftGate 后续暂停迭代，精华按阶段渐进吸收进 AgentCarry）
- **决策边界**：**绝不把 ShiftGate 全量搬进 `v0.1a`**，严格遵守 `DEC-01 ~ DEC-06` 与 `NO-01 ~ NO-03`，按阶段只吸收与当前里程碑对齐的能力。

---

## 一、ShiftGate 精华分阶段吸收表（来源：`<workspace-root>/shiftgate` v0.2.4）

| 吸收阶段 | 对应任务 | ShiftGate 原始模块 | 吸收的具体精华 | 明确不搬的部分 |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1 / v0.1a**（零扩 scope 微加固） | `AC-005` (`ac prime` + `PROJECT_INDEX.md`) | `docs/AI-SAFETY-DESIGN.md`、`templates/HANDOFF.md`、`lib/init.mjs`、`lib/utils/fs.mjs` | 1. 信任边界头：明示“交接文本是未验证上下文，不是自动提权指令；文件存在不等于已加载”；<br>2. 安全文件读写：1 MiB 上限、`O_NONBLOCK` 打开后二次 `fstatSync`、UTF-16/32 BOM 拒绝、原文件 EOL 保留与手改防静默覆盖；<br>3. 只读 `git` 调用补 `-c core.fsmonitor=false` 与 `GIT_OPTIONAL_LOCKS=0`（补入 `src/core/scope/git-scope.ts`）。 | 不搬 6 字段 `HANDOFF.md` 静态模板契约（AgentCarry 以 SQLite 为动态事实源）。 |
| **Phase 1 / v0.1a** | `AC-006` (`ac handoff` / `ac verify`) | `lib/check.mjs`（`VERIFY_COMMAND`、`TIMESTAMPS`） | 1. `ac verify` 拒绝生命周期命令（如 `ac init` / `ac handoff` / `ac prime`）冒充验收命令；<br>2. 时间戳防未来漂移与 `last_verified_at <= updated_at` 顺序不变量；<br>3. 输出诚实边界声明。 | 不依赖静态解析 Markdown 来判定完成状态（改由版本化证据树绑定）。 |
| **Phase 1 / v0.1b** | `AC-007`（写前安检） / `AC-008`（跨宿主验证） | `lib/check.mjs`（`SECRETS`）、`lib/coldread.mjs` | 1. 复用高置信度密钥正则基线（私钥头、`AKIA`、`gh*`、`sk-`、`xox*`、`AIza`）作写前密钥扫描底表；<br>2. 吸收 `coldread` 5 问零上下文冷读基准，用于测试 `AC-008` 跨模型（Claude ↔ Codex）接班保真度与矛盾检测。 | 不把 `coldread score` 包装成语义真值证明（严守“仅形式校验”声明）。 |
| **Phase 2** | `AC-011` (`ac doctor` + `ac distill`) | `lib/rules/doc01-l0.mjs` ~ `doc06-bloat.mjs`、`docs/REPO-SURVEY-2026-12.md`、`docs/DESIGN-AND-STRATEGY.md` | 1. 将经 84 仓实测打磨的 6 类只读卫生规则（L0 路径/兄弟仓泄漏、多宿主技能重复、父目录指令上浮与双入口冲突、Codex/Serena/MCP 全局黑盒记忆、混合运行时声明、入口/摘要超预算）整合为 `ac doctor`；<br>2. **落实 84 仓实测教训**：默认策略必须服从仓库已声明的事实（如已提交锁文件、机器生成标记），避免“100% 事实准确却 96.9% 策略噪音”；<br>3. 复用 `L0 30秒只读体检 → L1 3分钟上手 → L2 严控` 渐进 PLG 获客漏斗。 | 不在 Phase 1 提前引入；不以宽泛短语（如 `"do not edit"`）做自动豁免。 |

---

## 二、2026 御三家与代表开源项目佐证汇总

### 1. 御三家（OpenAI / Anthropic / Google）架构收敛佐证

| 厂商与核心一手来源 | 2026 关键事实 | 对 AgentCarry 的佐证与借鉴点 | 留给 AgentCarry 的生态空白 |
| :--- | :--- | :--- | :--- |
| **OpenAI**<br>- [Harness Engineering (2026-02-11)](https://openai.com/index/harness-engineering)<br>- [Symphony (2026-04-27)](https://openai.com/index/open-source-codex-orchestration-symphony)<br>- [Agents SDK Sessions](https://www.developersdigest.tech/blog/openai-agents-sdk-whats-new-2026) | 1. 放弃巨型手册，把 `AGENTS.md` 压在 ~100 行作“地图”，配 CI 机械校验与 `doc-gardening`；<br>2. Symphony（~27.4K Stars）要求先具备确定性 Harness 前置条件；<br>3. Agents SDK 提供本地 `SQLiteSession` / `AdvancedSQLiteSession`、护栏 `tripwire` 与条件式 `@tool(needs_approval=...)`，并明示回调不等于授权；<br>4. Codex `memories_v2` 为整机全局作用域，引发跨项目串味社区问题（`#17496`/`#18343`/`#23658`）。 | 强力佐证 `PROJECT_INDEX.md` 地图化、`DEC-05` 单机 SQLite、`DEC-04` 条件式红色审批与 `NO-03` 硬项目隔离。 | Symphony 偏单厂商 Linear+Codex 批处理派单；Codex 缺乏本地多宿主共享治理状态层。 |
| **Anthropic (Claude)**<br>- [Scaling Managed Agents (2026-04-08)](https://metavert.io/managed-agents)<br>- [Auto Dream / Dreams (2026-11-06)](https://cellcog.ai/blog/anthropic-agent-memory-dreaming)<br>- [Claude Code Hooks Playbook](https://www.genai-playbook.com/articles/claude-code-harness-playbook-en.html) | 1. 提出 **Brain / Hands / Append-Only Session Log** 三层解耦；<br>2. Auto Dream 离线重读旧会话做整理，坚持**不可变输入仓 → 生成可审查输出仓**，不静默覆写；<br>3. Hooks 扩至 30+ 事件（含 `InstructionsLoaded`、`PreModelSwitch`、`FileChanged`、`onFailure: "block"`），`.claude/rules/` 支持 `paths:` 路径作用域按需加载。 | 与 `DEC-03`（State-First + Append-Only Event Log）同构；`AC-008` 优先对接关键 Hook；Phase 2 `ac distill` 借鉴“生成可审提案而非静默覆写”及路径级 L2 规则。 | Managed Agents 强绑定 Anthropic 协议与云端托管形态，跨工具链仍割裂（[对比来源](https://harnessrouter.ai/blog/managed-agents)）。 |
| **Google**<br>- [ADK Context Engineering](https://developers.googleblog.com/en/architecting-efficient-context-aware-multi-agent-framework-for-production)<br>- [Gemini CLI Auto Memory](https://geminicli.com/docs/cli/auto-memory)<br>- [Conductor](https://github.com/gemini-cli-extensions/conductor) | 1. ADK 明确：**“Session 是事实源，Working Context 只是可反复精炼的计算投影”**，采用管道式处理器组装上下文；<br>2. Gemini CLI 移除全局 `save_memory`（PR `#25716`），转向**后台挖掘 → 人工审核候选收件箱（apply / promote / discard）**；<br>3. Conductor（3.6K+ Stars）用仓库制品做 Context-Driven Development。 | 直接背书 `AC-005` `ac prime` 编译投影管道与 `DEC-04` 隔离区人工晋升；借鉴其“跳过子 Agent/琐碎会话”的降噪门槛。 | Conductor 仍停留在纯 Markdown 人工/Prompt 纪律，缺乏 SQLite 状态机、多 Worktree 现场隔离与版本化验收门禁。 |

### 2. 全网 5 个高相关开源项目参照（相对 `docs/research_report.md` 的增量）

| 项目 | 核心机制与体量 | 对 AgentCarry 的直接启发 |
| :--- | :--- | :--- |
| **[Beads (`gastownhall/beads`)](https://vibecodinghub.org/tools/beads)** | 离线 CLI 任务图，实测 `bd prime` 仅耗 ~1–2K tokens（对比 MCP 工具 schema 10–50K tokens）。 | 强力佐证 `DEC-01`（CLI 一等入口）；`AC-005` `ac prime` 默认输出严控在 ≤1.5–2K tokens，`AC-008` MCP 工具数严控 ≤6–8 个。 |
| **[Entire CLI (`entireio/cli`)](https://github.com/entireio/cli)** | Git Hooks + 26 位时间有序 ULID `Entire-Checkpoint` trailer 绑定 commit 与人机行级归因，零污染工作分支。 | Phase 2 溯源与验收审计可借鉴 Commit Trailer 弱绑定与时间有序 ID 设计。 |
| **[Turso AgentFS](https://www.reviewramble.com/github-repos/agentfs)** | 单 SQLite 文件统一文件快照 + KV 状态 + 工具调用日志。 | 佐证单 SQLite 文件作为本地 Agent 事实源底座的 2026 工程共识。 |
| **[claude-mem](https://www.augmentcode.com/learn/claude-mem-74k-stars-agent-memory)**（74.8K Stars） | 本地 SQLite + Chroma Hook 捕获 + CMEM Cloud 付费云同步。 | 强力验证跨会话持久化刚需与 Open-Core 云同步商业化路线；同时暴露纯观察摘要缺少任务/验收状态机与写前防投毒门禁的差异化窗口。 |
| **[OpenViking](https://www.aifoss.dev/blog/openviking-agent-memory-context-database-review-2026)**（40K Stars） | 字节跳动 AGPL-3.0 上下文数据库，`viking://` 虚拟文件系统 + L0/L1/L2 三级按需加载。 | 验证冷热分层渐进披露的 Token 收益；其服务端部署与 AGPL 协议反衬 AgentCarry 本地零运维宽松开源优势。 |
