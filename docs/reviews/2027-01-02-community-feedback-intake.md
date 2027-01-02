# 2027-01-02 社区反馈增补与历史吸取完备性复核

- **日期**：2027-01-02
- **基线**：`main` @ `46e8397`（`v1.6.8` 稳定版 + 8/8 批可靠性基线已闭环）
- **原则**：只吸取高信号工程反馈与一手工作流事实，严格映射至已有实现或既有挂起观察项，不因单条评论过早扩面（守 S9 与 `DEC-06`）。

---

## 一、历史评论吸取完备性复核（2026-12-31 – 2027-01-02 午间）

核查全部历史平台评论与既有评审文档，确认无核心工程建议漏记：

| 时期与文档 | 已完整记录的评论者与关键洞见 | 落地 / 挂起归口 |
| :--- | :--- | :--- |
| [2026-12-31 反馈归档](2026-12-31-community-feedback-synthesis.md) | `mattbaconz`（GH #1，Windows+Codex 实测 `verify_input_paths`）、`u/magoo0707`（Rulf，done 后不可变历史 + 面向 HEAD 复检）、`u/Skorupinski_Jomii`（`V17-H2` 缓存回放摩擦）、`u/AlbedoOfMissouri`（强杀面包屑）、`shoumikgoswami`、`Resident-Log-4754`、`Heinrich Neb`、掘金 `AI福利情报局` | `UX-CLAIM-HINT-01`（已落地）、`UX-VERIFY-INPUT-01`（已落地）、`TASK-REOPEN-01` / `HOST-BREADCRUMB-01` / `UX-POLICY-SURFACE-01`（挂起观察） |
| [2027-01-01 反馈增补](2027-01-01-community-feedback-intake.md) & [Stage 1 巡检](2027-01-01-stage1-patrol.md) | `u/milo_ashgrove` + `u/YieldinglyDistorted`（runner 配置 import 的自定义 helper 绕过）、`u/Zestyclose_Smoke526`（无 Shell MCP 按名触发门禁 + 中断恢复）、`u/Embarrassed-Radio319`（策略版本化 + Agent 身份与工具快照）、`Kith` 维护者 `u/Legitimate_Lime5272`（无哈希交接过期误导 + 默认隔离） | `SEC-CUSTOM-PROTECTED-01`、`MCP-NAMED-GATE-01`、`AUDIT-AGENT-IDENTITY-01`、`HANDOFF-BRANCH-01`（均挂起待真实需求唤醒） |
| [2027-01-02 24h 检查](2027-01-02-stage1-24h-check.md) | `u/lfaitanin_thor` + `u/OkStatistician9190`（Stripe 风格幂等重放不回滚新状态）、`u/Educational-Deer-70` 首轮（GRB Labs 选择性重验） | `RELIABILITY-RACE-01`（已固化重放边界与 `CM:210–212`） |
| **历史轻度遗漏补注** | X `@notvibecoded`（2027-01-01 互动回复，未产生产品缺陷或新需求） | 归档为常规社区互动，无需新开任务 |

---

## 二、2027-01-02 下午新增 5 条高信号社区反馈与实测吸取

| # | 来源与作者 | 核心观点 / 实测事实 | 对 AgentCarry 的启发与处置结论 |
| :--- | :--- | :--- | :--- |
| **1** | **GitHub `piotrwozn/cairnmind#917`**<br>`piotrwozn` + 本机 Linux 实测 `cairnmind v1.0.1` | ① 作者认同跨会话防测试弱化与“只查 `wasSuccessful()` 漏掉被跳过用例”的区分，正式同意互测并答应反向跑 AgentCarry 60s baseline demo；<br>② 本机 Linux（Python 3.14.10 / `uv 0.13.12`）实测 `uvx cairnmind try`：50 包 132ms 安装、纯内存 `:memory:` SQLite 零文件写入、3 步交互演练体验极佳；`init --backend sqlite` 在无 Ollama 时优雅降级为确定性模式；`pulse` 耗时 42ms；<br>③ 实测卡点反面教材：在已有 Node 仓执行 `check profiles` 返回空 `{}` 时缺乏内联配置指引，造成 `try` 后衔接断崖。 | **处置（记录为后续 UX 参考，暂不开新任务）**：<br>- 验证 AC 现有 `npx @agentcarry/cli init --local-only` + 60s README 演示路线正确，未来若需降低陌生人首次尝试门槛，可借鉴“零文件写入内存沙箱演练 (`ac try`)”思路；<br>- 巩固 AC `verify --help` 与空状态命令必须给可执行下一步提示的设计纪律（已在 `UX-VERIFY-INPUT-01` 落地）。 |
| **2** | **`r/AgentsOfAI`**<br>`u/Educational-Deer-70`<br>*(GRB Labs · Selective Decision Requalification)* | ① 坦承选择性重验原型无法自动发现隐式依赖或保持依赖清单常新——**维护依赖清单本身的成本可能超过保守重哈希的收益**，且过期/不完整的依赖声明会引发二次治理漂移；<br>② 明确欢迎以 AgentCarry **0.25s 哈希基线**作保守基线对照，检验何处值得付出选择性重验的维护税。 | **处置（战略背书，不改代码）**：<br>- 强力印证 AC 拒绝在核心内建跨语言隐式依赖图、坚持 `~0.25s` 保守全树哈希 fail-closed 的架构克制（`DEC-06`）；<br>- 保持与作者的保守基线对照交流，不引入复杂依赖追踪。 |
| **3** | **`r/ClaudeCode` `1yzbzpl`**<br>`u/EmptyMonitor9257`<br>*(StatusBoard 作者)* | 认可多终端并发跑多个 Agent 时，“哪个会话正卡在人工审批/通知上”是最容易漏看的状态（明确采纳审批提示动画创意），并欢迎我们在 Linux 实测 StatusBoard。 | **处置（痛点互证，不改代码）**：<br>- 侧面印证 AC 在 `v1.6.1` 落地的 `ac prime` 动态尾 `pending_approvals` 与 `ac approvals watch --all --dialog` 跨项目桌面审批队列击中了多 Agent 真实高频痛点。 |
| **4** | **`r/ClaudeCode` `1yzcegb`**<br>`u/Agreeable-Peanut2938` | 反馈在实际业务中无法彻底物理隔离产品仓与营销落地页（需要 Agent 操控产品并生成录屏），因此**显式决策清单（`COPY_DECISIONS.md`）+ 精确路径保护**比物理隔仓更贴合真实工作流。 | **处置（痛点互证，不改代码）**：<br>- 印证 AC 拒绝一刀切禁止修改、改用 `--allow-protected-path` 精确预授权 + 审计日志的设计比“拆仓硬隔离”更适应真实复杂工程流。 |
| **5** | **`r/ClaudeCode` `1yyz9np`**<br>`u/Affectionate_Cap6107` *(Kevin，96 目录业务运维)* | 分享 96 个活跃目录的真实踩坑：① Claude Code `MEMORY.md` 25 KB 静默截断路由表导致规则静默失效；② 用只读夜间审计（核实磁盘逐字引文）+ 晨间纯 Python **0-token 门控** + 原文归档 `-history.md` + 选择题人工审批替代“每 6 个月清空记忆”。 | **处置（路线互证，挂起项已覆盖）**：<br>- 一手外部案例直接验证 AC 已有与已规划的三项核心设计：`PRIME-BUDGET-01` 显式裁剪不静默截断、`DEC-04` 人类唯一审批门，以及 `DOC-STALE-PLAN-01` 的「2 时机 × 3 信号 × 0-byte-when-clean」设计（维持挂起待 ≥2 位试用者反馈唤醒）。 |
