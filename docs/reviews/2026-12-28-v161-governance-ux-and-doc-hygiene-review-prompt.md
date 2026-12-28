# 多视角独立审查任务卡（供 GLM / GPT 独立盲审）

> **使用说明**：本任务卡可直接原样分别发送给 **GLM** 与 **GPT**（独立会话、互不透题），用于审查策划书 `docs/reviews/2026-12-28-v161-governance-ux-and-doc-hygiene-proposal.md` 的**完整性与可行性**。本文件完全脱敏，且**不包含任何提案方决定或倾向性建议**。

---

你现在是一名独立的外部首席架构师、安全红队专家兼开发者体验顾问，受邀对开源本地优先 AI Agent 连续性与治理引擎 **AgentCarry (`ac`)** 的一份中立策划书进行**只读、多视角、独立审查**。

## 一、待审材料与必须核实的仓库事实源

- **待审策划书**：`docs/reviews/2026-12-28-v161-governance-ux-and-doc-hygiene-proposal.md`
- **请直接对照以下仓库磁盘源码与文档核实每一条前提（切勿轻信策划书转述；如涉及当前工作区未提交草案，可一并检查 `git diff` 并独立决定采纳、修改或推翻）**：
  - 治理红线与威胁模型：`PROJECT_SUMMARY.md`、`AGENTS.md`、`SECURITY.md`、`INDEX.md`
  - 审批门禁与桌面弹窗：`src/cli/shared.ts`、`src/cli/pending-approval.ts`、`src/cli/approval-dialog.ts`、`src/cli/commands/approval-commands.ts`、`src/core/db/types.ts`、`src/ui/server.ts`
  - MCP 工具面与预算门禁：`src/mcp/server.ts`、`test/v161-hygiene-wave-b.test.ts`、`test/v161-approval-wait-and-policy.test.ts`
  - Skill 与 Bridge 升级/兼容：`skills/agentcarry/SKILL.md`、`src/adapters/setup.ts`（特别是 `LEGACY_BUNDLED_SKILL_SHA256S`）、`src/adapters/codex-cli.ts`、`src/adapters/ecosystem-hosts.ts`、`.cursor/rules/agentcarry.mdc`、`test/memory-coexistence.test.ts`
  - 静态路由、导出与防膨胀体检：`src/core/prime/compiler.ts`（`CANDIDATE_STATIC_ROUTES`）、`src/core/prime/export-index.ts`、`src/core/doctor/doctor.ts`（`DOC-04`/`DOC-05`/`DOC-06`）、`HANDOFF.md`、`TASKS.md`、`docs/archive/tasks-v0.1-v1.6.md`

## 二、审查纪律（严格遵守）

1. **严格独立、反从众、不默认现状**：策划书刻意不含提案者决定或推荐。你必须独立审查 **T1–T5 全部主题及工作区未提交草案** 的**完整性**（漏了什么关键场景、边界、风险或依赖）与**可行性**（工程复杂度、安全边界、兼容性、投入产出比）。如果你认为某方案不可行、过度设计，或存在策划书未覆盖的更优方案（记为 `T*-X`），请直接指出并论证。
2. **证据优先**：每一项阻断缺陷、兼容性隐患、绕过路径或误报风险，须尽量给出精确 `file:line` 锚点与触发条件；若在无仓库访问环境中审阅，请显式标明为“基于策划书文本的推断”。
3. **严格只读**：本次审查仅输出评估报告，不修改任何仓库文件或执行写入命令。
4. **逐条对照既有红线**：所有裁决均须显式核验是否触犯：
   - `DEC-01`（CLI 一等入口 / MCP 按需）与 `DEC-02`（SQLite 唯一动态事实源 / Markdown 单向只读）；
   - `DEC-03`（稳定 ID、作用域、`revision`、`content_hash`、同事务 `audit_events`）；
   - `DEC-04`（代码强制安全边界、非交互不得自提权、禁暴露跨项目切换、非交互禁静默改全局宿主配置）；
   - `DEC-06`（`staticPrefixSha256` 逐字节稳定、零 `project.toml` 破坏性新键、MCP 7 工具上限、零重型基础设施）；
   - `DEC-07`（质量零退化硬前提：不以牺牲正确性、规则语义完整性、验收严格度或排错可读性换取省耗或便利）；
   - `PROC-01`（高风险 `src/` 路径发版前独立双盲审计）与 `PROC-02`（多文档强治理仅作可选参考，不作为 AC 默认流程税）。

## 三、请从以下 5 个独立视角全面审查

### 视角 A：安全红队与信任边界（Security Red-Team）
- 审查 **T1**（`watch --all --dialog`、桌面自启无 TTY、同步 TTY `--dialog` / `AC_APPROVAL_DIALOG=1`、跨平台后端）：构造非交互 Agent 或被 Prompt Injection 劫持的 Agent 可能利用的提权、假弹窗、焦点抢占、环境变量继承、弹窗轰炸、跨项目混批或 TOCTOU 攻击链。
- 审查 **T2 / T3 / T5**：是否引入新的密钥回显、隐私目录越界探测（如 `doctor` 扫家目录全局 Skill）、或信任边界退化。

### 视角 B：工程可行性、架构兼容性与防回归（Engineering Feasibility & Compatibility）
- 审查 **T1–T5** 对 `Schema v10`、`staticPrefixSha256`、`ac backup`/`restore`、`ac setup` 无损升级与卸载、`LEGACY_BUNDLED_SKILL_SHA256S`、跨平台（Linux X11/Wayland、macOS、Windows ConPTY、SSH/WSL/容器无 GUI）及现有 284 条单测的真实冲击。
- 重点核查：`TASKS.md` 归档迁移后，是否存在任务 `adrRef`、L1/L2 `origin_why` 代码/文档锚点、`ac memory lint` 或文档内相对链接断裂；`HANDOFF.md` 若物理删除，哪些代码、测试或文档指针会受影响。

### 视角 C：质量零退化与 Token 经济学（Quality-First `DEC-07` & Anti-Bloat）
- 审查 **T2**（MCP 7 工具策略与 `5,168 B` 现状）、**T3**（`SKILL.md` 从 `101` 行压缩到 `76` 行的信息取舍）、**T4**（Cursor Bridge 对齐省 ~75 tok 的真实 ROI）。
- 明确判断：哪些精简真正提升了信噪比，哪些精简可能让弱模型/陌生宿主遗漏关键指令（如远程 SSH 审批、超时重试不重跑写命令、CAS 防覆盖）。

### 视角 D：真实开发者工作流与人因 UX（Developer Workflow & Human Factors）
- 审查 **T1** 的真实桌面审批体验（多项目并行、单项目专注、无桌面 SSH、审批疲劳）与 **T5.3** 的“5 类项目推进记录唯一入口”工作流：
  - 日常开发不再双写 `PROJECT_SUMMARY.md` / `HANDOFF.md` / `TASKS.md` 后，在“人类同事接手 / GitHub PR 审阅 / 无 `ac` 环境的外部贡献者冷读 / 跨设备切换”场景下，工作流是否完整闭环？存在哪些断点？

### 视角 E：方案完整性、降噪原则与产品克制（Completeness, Noise Control & Scope）
- 审查 **T5.4**（`ac doctor` `DOC-06b` 扩展 `TASKS.md`/`HANDOFF.md` 告警）：对照 AC“对存量外部开源仓低噪音、服从仓库自身声明”的原则，评估该检测是否会产生大量误报。
- 识别整个策划书**遗漏的关键主题、前置依赖或更简单的高杠杆替代方案**；给出清晰的“做 / 暂缓 / 否决”边界。

## 四、强制输出格式

请严格按以下 6 个部分输出，结论先行、简洁犀利、不得和稀泥：

1. **总体完整性与可行性裁决**（≤10 行：策划书是否具备实施完整度、最大结构性缺口是什么、总体通过/有条件通过/退回重审结论）
2. **T1–T5 候选方案独立评估矩阵**（表格：`主题 | 推荐/选定选项（含自定义 T*-X） | 明确否决项 | 核心收益 | 最致命风险或可行性障碍 | 前置条件`）
3. **五视角关键发现清单**（表格：`严重度(Blocker/High/Medium/Low) | 视角(A-E) | 涉及主题 | 具体缺陷、漏项或攻击链（附 file:line 锚点） | 最小必要修正`）
4. **开放问题 Q1–Q10 逐项裁决**（逐条给出明确选项 + 1–2 句硬依据）
5. **实施先后顺序与边界清单（Do / Defer / Don't）**（明确哪些可立即落地进文档/补丁、哪些须进 `v1.6.1` 且触发 `PROC-01` 双盲审计、哪些明确不做）
6. **最小可复现验收标准（DoD）**（针对你认可的改动集合，列出必须通过的正面测试、负面红队测试与兼容性/降噪门禁）
