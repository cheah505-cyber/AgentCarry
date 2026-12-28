# 方案策划书（中立提案稿）：AgentCarry 桌面弹窗审批、MCP/Skill/Bridge 收敛与文档防膨胀治理

- **日期**：2026-12-28
- **状态**：`DRAFT / FOR INDEPENDENT MULTI-PERSPECTIVE REVIEW`（待 GLM / GPT 多视角独立审查后决策）
- **代码基线**：`main@d722fb6`（已发布 `v1.6.0`，`Schema v10`，`284/284` 单测、`6/6` evals、`3-OS CI 52241170633 4/4 PASS`）
- **工作区现状说明**：当前本地工作区存在尚未提交的局部草案改动（`HANDOFF.md`、`TASKS.md`、`docs/archive/tasks-v0.1-v1.6.md`、`skills/agentcarry/SKILL.md`、`src/adapters/setup.ts` 1 行旧版 Skill 哈希、`.agentcarry/PROJECT_INDEX.md` 重导出）。独立审查方应将上述未提交改动一并视作**待审草案**，可采纳、修改或整体否决。
- **文档边界声明**：本策划书仅整理代码库实测事实、问题拆解、候选方案空间、安全与兼容性影响面以及开放待裁决问题，**不包含任何提案方决定、推荐排序或预选结论**。

---

## 一、既有治理红线与约束基线

所有候选方案均须对照以下仓库既定约束接受核验（来源：`PROJECT_SUMMARY.md`、`AGENTS.md`、`SECURITY.md`）：

- **`DEC-01`（双通道分工）**：CLI 一等入口，MCP 按需查询，Hooks 与轻量面板补充。
- **`DEC-02`（单向事实源）**：SQLite 为动态事实源，Git Markdown 导出（`.agentcarry/PROJECT_INDEX.md`）仅单向只读投影，永不反向授信。
- **`DEC-03`（Day 1 预留）**：核心表保留稳定 ID、作用域（`workspace_id`/`project_id`/`scope_id`）、`revision`、事件格式版本与 `content_hash`，操作者与来源同事务落 `audit_events`。
- **`DEC-04`（确定性安全）**：安全边界由代码强制，不依赖 Prompt 软约束；禁暴露 `project_id` 跨项目切换；非交互调用不得静默自提权为 `actorType="human"`；非交互环境禁静默修改全局宿主配置。同时遵循 `SECURITY.md` 诚实边界：AC 是本地治理护栏而非 OS 沙箱。
- **`DEC-06`（防膨胀与兼容性）**：`ac prime` `staticPrefixSha256` 逐字节稳定；`.agentcarry/project.toml` 零破坏性新键（`ALLOWED_MANIFEST_KEYS`，`src/core/scope/manifest.ts:39-46`）；严守 MCP 7 工具上限（除非经审查明确修订该决策）；不引入重型基础设施。
- **`DEC-07`（质量零退化）**：所有功能演进与 Token/篇幅压缩均以工作质量为硬前提，禁止以牺牲正确性、规则语义完整性、验收严格度或排错可读性换取便利或省耗。
- **`NO-04` / `NO-06`**：不引入后台常驻 LLM Observer 或内置模型 API Key；导出只读视图永不作为 `ac import` 来源、永不进入静态前缀；无实证不建多页 Wiki 或默认持久目录投影。
- **`PROC-01` / `PROC-02`**：改及 `host-native-mcp.ts`、`setup*.ts`、Hook `protocolOutput`、`mcp/server.ts`、Schema 迁移、`verify/`、`security/` 或 `write-gate.ts` 须在发版前过独立双盲审计；多文档强治理（`PROC-02`）仅作可选参考，不作为 AC 默认接入流程税。

---

## 二、主题 T1：TTY 与桌面全自动弹窗审批

### 2.1 代码事实基线
1. **已入队异步白名单（10 类动作）**：`APPROVAL_ACTIONS`（`src/core/db/types.ts:79-90`）包含任务验收策略 2 类与 L1/L2 记忆治理 8 类。非交互调用传入 `--human-approved-policy` 时，通过 `enqueuePendingApproval()`（`src/cli/pending-approval.ts:45-148`）写入 `approval_requests`（TTL 默认 5 分钟、上限 15 分钟、每项目活跃待批上限 32），打印 `PENDING_HUMAN_APPROVAL` 回执并**非零退出**；调用方可用只读 `ac approvals wait <apr_...> --timeout-sec 20 --json` 轮询结果（退出码 `0/1/2/3/4/5`，`src/cli/commands/approval-commands.ts:873-950`）。
2. **未入队同步高危动作（4 类）**：`task.verify.allow_dirty_protected_paths`、`setup.apply.global`、`setup.uninstall.global`、`restore.force`（`src/cli/shared.ts:53-70`），强制同步控制终端 TTY 确认。
3. **现有桌面弹窗实现**：`src/cli/approval-dialog.ts:1-186` 与 `src/cli/commands/approval-commands.ts:533-618`：
   - 仅支持 Linux `zenity`（`shell: false`、固定 argv `--question --no-markup --default-cancel --ok-label Approve --cancel-label Reject`、60s 超时、焦点默认 Reject、显式排除 `kdialog`）；
   - `ac approvals watch --dialog` 启动强制 `hasControllingTty()`，且仅绑定当前工作目录对应的**单个** `bound.projectId`；
   - 跨项目聚合审批目前仅存在于本地 Web 控制台 `ac ui --enable-approvals`（`src/ui/server.ts:360-420`，遍历 `~/.agentcarry/projects/`），无桌面弹窗；
   - 当人类在真实 TTY 直接运行 `--human-approved-policy` 时，`defaultConfirmHumanApproval()`（`src/cli/shared.ts:141-265`）要求键入完整词 `APPROVE` + 回车，不会触发弹窗。

### 2.2 痛点拆解
- 多项目并行时，`ac approvals watch --dialog` 无法跨项目监听，需按仓库分别开终端运行。
- 用户在真实 TTY 执行本地审批时必须手敲 `APPROVE`，无法一键弹窗选择。
- 桌面环境下用户希望无需手动切换终端或输入 `ac approve <code>`，仅在弹窗出现时点击确认/拒绝。

### 2.3 候选方案空间（T1-A 至 T1-D，可部分组合）

| 方案 | 核心机制 | 涉及模块与影响面 | 已知安全/运维风险点 |
| :--- | :--- | :--- | :--- |
| **T1-A（基线不变）** | 维持现有单项目 `ac approvals watch --dialog` + 跨项目 `ac ui --enable-approvals`；不新增 CLI 标志或后台形态 | 零代码变更 | 保留多项目手动开多终端与 TTY 手敲 `APPROVE` 的操作摩擦 |
| **T1-B（跨项目桌面守望 `watch --all --dialog`）** | 复用 `ac ui` 跨项目目录扫描逻辑，新增 `ac approvals watch --all --dialog`，轮询 `~/.agentcarry/projects/` 下全部已注册项目的 pending 票据；弹窗文本强制标注项目 slug、绝对/规范路径、绑定动作、`action_hash` 与过期倒计时；可选提供用户态桌面自启文档（如 Linux `systemd --user` / 桌面自启脚本） | `src/cli/commands/approval-commands.ts`、`src/cli/approval-dialog.ts`、可能抽公共只读跨项目发现模块（`src/core/` 或 `src/ui/`）；文档说明 | ① 脱离终端启动（如 `systemd --user` 无 `/dev/tty`）会触碰现有 `watch` 强制 `hasControllingTty()` 门禁，需明确信任模型（如何区分“用户显式启动的桌面守望进程”与“非交互 Agent 擅自拉起的后台守望”）；<br>② 多项目并发新票据时的弹窗排队、焦点抢占、误点击与 60s 阻塞超时；<br>③ 跨项目库升级/损坏/权限异常（如 pre-v9 旧库或 WAL 锁争用）时的只读容错 |
| **T1-C（同步 TTY 可选弹窗开关）** | 在 `defaultConfirmHumanApproval()`（`src/cli/shared.ts`）中支持显式开关（如 `--dialog` 或环境变量 `AC_APPROVAL_DIALOG=1`）：仅当 `hasControllingTty()` 为真、存在图形会话且检测到 `zenity` 时，改用 `zenity --default-cancel` 弹窗替代手敲 `APPROVE`；非 TTY 调用绝不走弹窗路径（仍 fail-closed 或入队） | `src/cli/shared.ts`、`src/cli/approval-dialog.ts`、各命令参数解析（若暴露 CLI flag） | ① 环境变量 `AC_APPROVAL_DIALOG=1` 若被子进程继承，需保证仅在 `hasControllingTty() === true` 时生效，防止非交互 Agent 借环境变量绕过入队；<br>② 对 4 类未入队高危动作（`setup.*.global`、`restore.force`、`allow_dirty_protected_paths`）是否允许用“点一下 Approve”替代手敲 `APPROVE`（摩擦降级 vs 误点风险） |
| **T1-D（跨平台桌面弹窗扩展）** | 在 `src/cli/approval-dialog.ts` 扩展 macOS（如 `osascript` 带 `default button "Reject"` 且严格防 AppleScript 注入）及/或 Windows 桌面确认后端；无桌面会话时保持退回终端提示 | `src/cli/approval-dialog.ts` + 跨平台 CI 契约测试 | 需确保无 shell 拼接、无富文本/脚本注入、默认焦点严格锁定 Reject、超时 fail-closed；跨 OS 行为差异与测试覆盖成本 |

---

## 三、主题 T2：MCP 严格 7 工具上限复审

### 3.1 代码事实基线
- 当前 MCP 工具数固定为 **7 个**（`src/mcp/server.ts:120-327`）：
  - 只读（3 个）：`carry_prime`、`carry_handoff_show`、`carry_task_list`
  - 写入（4 个）：`carry_handoff_save`、`carry_task_claim`、`carry_task_done`、`carry_memory_propose`
- 实测 `AGENTCARRY_MCP_TOOLS` 导出数组体积：**`5,158 bytes`**（包在 `{ tools: [...] }` 外壳时 `5,168 bytes`；现行测试门禁 `<= 5500B` 与 `< 6144B`，见 `test/v161-hygiene-wave-b.test.ts:70`、`test/v161-approval-wait-and-policy.test.ts:1265`）。
- 明确不在 MCP 中暴露的能力：`ac verify`（禁止 MCP 执行 shell）、`ac task add`/`set-policy`、`ac approve`/`approvals wait`、`ac setup`/`backup`/`restore`/`doctor`/`import`。

### 3.2 候选方案空间（T2-A 至 T2-C）

| 方案 | 核心机制 | 权衡维度 |
| :--- | :--- | :--- |
| **T2-A（继续严守 7 工具）** | 保持 `AGENTCARRY_MCP_TOOLS.length === 7` 与 `<= 5500B` 门禁不变；CLI 继续承担执行、建任务、审批等待与运维命令 | 优点：零额外每轮工具上下文税、避免非 Lazy-load 宿主工具膨胀、维持 MCP 零 shell / 零审批提权边界。<br>局限：无 Shell 能力的纯 MCP 宿主无法建任务或查询审批状态。 |
| **T2-B（维持 7 工具，在现有只读返回中追加摘要字段）** | 不新增第 8 个工具；在 `carry_prime` 动态尾或 `carry_task_list` 输出中附带轻量只读摘要（如当前项目 `pending_approvals_count` 或待批短码列表，严格脱敏） | 优点：保持 7 工具与 schema 零膨胀，提升 MCP-only 场景可见性。<br>局限：需评估对 `carry_prime` Token 预算、`staticPrefixSha256`（仅能放动态尾）及旧库兼容的影响。 |
| **T2-C（放宽 7 工具上限，新增第 8+ 工具）** | 修改 `DEC-06` 门禁，按需新增只读审批查询（如 `carry_approvals_list`）或任务创建（如 `carry_task_add`）工具 | 优点：纯 MCP 宿主闭环更完整。<br>局限：突破 `DEC-06` 与 6 处既有单测硬断言；增加所有非 Lazy-load 宿主每轮 schema Token；需过 `PROC-01` MCP 安全双盲审计。 |

---

## 四、主题 T3：AgentCarry `SKILL.md` 精简与本机同步治理

### 4.1 代码事实基线
1. **文本体量对比**：
   - `main@d722fb6`（`v1.6.0` 官方版 `skills/agentcarry/SKILL.md`）：`101` 行 / `5,883 B`（估算 `~1,681` tokens）。
   - 当前本地工作区未提交精简草案（`skills/agentcarry/SKILL.md`）：`76` 行 / `4,923 B`（减少 25 行 / `-16.3%` 字节），变化包括：压缩 `Core Invariants #3` 中的人类 SSH `-L` / ConPTY 运维说明、新增 `MCP vs CLI Split` 小节、压缩多行 bash 示例、补充 `ac status` / `ac doctor --strict` 入口、逐字保留 `#6 Memory boundary`（满足 `test/memory-coexistence.test.ts:165` `<= 80 tokens` 硬断言）。
2. **本机全局 Skill 漂移事实**：
   - 本次检查前，用户本机 `~/.agents/skills/agentcarry/SKILL.md` 仍停留在 `v1.5.0` 旧版（`4,287 B`，缺少 `v1.6.0` 的 `ac approvals wait` 退出码语义与 `expected_handoff_id` 交接规范）。
   - `src/adapters/setup.ts:711-717` 通过 `LEGACY_BUNDLED_SKILL_SHA256S`（基于 `normalizeLineEndings` 即 CRLF 转 LF 后 `trim()` 的 SHA-256）识别旧版官方 Skill，在用户运行 `ac setup --apply --with-skill` 时先备份再原地无损升级；若用户手工改过 Skill 则 fail-closed 返回 `manual_required`。
   - 当前 `ac doctor` 不检测 `~/.agents/skills/agentcarry/SKILL.md` 是否落后于当前运行的 `ac` 版本。

### 4.2 候选方案空间（T3-A 至 T3-C）

| 方案 | 核心机制 | 权衡维度 |
| :--- | :--- | :--- |
| **T3-A（保持 `v1.6.0` 原文不变）** | 回退 `skills/agentcarry/SKILL.md` 与 `setup.ts` 草案，保留 `101` 行 / `5,883 B` 完整说明，仅同步本机全局 Skill 至 `v1.6.0` | 零变更风险；保留 SSH/ConPTY 人类提示；但单次触发消耗 ~1.7k tokens 且缺 MCP/CLI 分工与 `ac doctor` 入口。 |
| **T3-B（适度精简 + 补分工/排障 + 登记 `v1.6.0` 历史哈希）** | 采用当前工作区 ~76 行 / `4.9 KB` 精简方向，同步将 `v1.6.0` 官方 Skill 的 normalized SHA-256 登记入 `LEGACY_BUNDLED_SKILL_SHA256S`（注意 `src/adapters/setup.ts` 属于 `PROC-01` 审计路径） | 降耗 ~16% 且信息结构更清晰；需核实删去 SSH/ConPTY 提示是否违背 `DEC-07` 或削弱远程用户引导。 |
| **T3-C（进一步压缩 + `ac doctor` 过期探测）** | 在 T3-B 基础上进一步精简 `SKILL.md`（目标 ≤60 行 / ~3.5 KB），并在 `ac doctor`（只读 `info` 级别）探测全局 `~/.agents/skills/agentcarry/SKILL.md` 若命中 `LEGACY_BUNDLED_SKILL_SHA256S` 时提示可运行 `ac setup --apply --with-skill` 升级 | 解决“升级了全局 `ac` 但全局 Skill 悄悄停在旧版”的盲区；需注意不破坏 `ac doctor --strict` 默认行为（`info` 不阻断 `--strict`）及不增加隐私/目录越界风险。 |

---

## 五、主题 T4：项目 Bridge 模板对齐

### 5.1 代码事实基线
- **`AGENTS.md` 通用 Bridge**（`renderAgentsRulesBridge()`，`src/adapters/codex-cli.ts:86-99`）：已在 `BRIDGE-COMPACT-01` 从 `1,493 B`（~427 tok）精简至 **`936 B`**（~268 tok，-37.3%），并通过 `four-cell --strict` 真模型对照（`bothPass=4/4`、`0` 回归）。
- **Cursor Bridge**（`renderCursorRulesMdc()`，`src/adapters/ecosystem-hosts.ts:68-85` -> `.cursor/rules/agentcarry.mdc`，`alwaysApply: true`）：目前仍为旧版长句风格，**`1,197 B`**（14 行，~342 tok）；`src/adapters/setup.ts:1675-1686, 2718-2730` 与 `test/v161-approval-wait-and-policy.test.ts:1196-1199` 均按全文精确相等校验该文件，目前**无** `LEGACY_CURSOR_RULES_MDC` 兼容列表。

### 5.2 候选方案空间（T4-A 与 T4-B）

| 方案 | 核心机制 | 权衡维度 |
| :--- | :--- | :--- |
| **T4-A（保持现状不动）** | `AGENTS.md` Bridge（`936 B`）与 `.cursor/rules/agentcarry.mdc`（`1,197 B`）均保持现状 | 零回归风险、零 legacy 兼容维护成本；但 Cursor 规则每轮多占 ~75 tokens 且与 `AGENTS.md` 措辞不一致。 |
| **T4-B（Cursor Bridge 对齐新版短句 + 补 legacy 兼容）** | 将 `renderCursorRulesMdc()` 6 条正文对齐为 `AGENTS.md` Bridge 同款短句（约省 ~250 B / ~75 tok），同步在 `setup.ts` 增加 `LEGACY_CURSOR_RULES_MDC` 精确识别以支持已安装用户的无损原地升级与安全卸载，并更新仓库 `.cursor/rules/agentcarry.mdc` 与测试 | 双端规则文案一致、每轮小幅省耗；但触及 `PROC-01` 路径 `setup.ts`，投入产出比需评估。 |

---

## 六、主题 T5：根目录 7 份 Markdown 防膨胀、单向事实源与项目推进工作流治理

### 6.1 根目录 7 份 Markdown 与 AC 代码的精确挂钩实测矩阵

| 文件 | `src/` 引擎代码挂钩 | `test/` 挂钩 | 删/改对 `staticPrefixSha256` 影响 | 基线 (`main@d722fb6`) 体积 |
| :--- | :--- | :--- | :--- | :--- |
| `AGENTS.md` | **强挂钩**：`ac setup` 受控 Bridge（`src/adapters/setup.ts:1431`）、`ac import`、`CANDIDATE_STATIC_ROUTES`（`src/core/prime/compiler.ts:72`）、`ac doctor` `DOC-04`/`DOC-06`（>300行或>3000tok 告警） | 多套 `setup`/`memory-coexistence`/`v161-approval-wait` | **存在性影响**（改内容不变，删文件会变） | `3,721 B` / 32 行 |
| `TASKS.md` | **中挂钩**：仅存在性进 `CANDIDATE_STATIC_ROUTES`（`src/core/prime/compiler.ts:76`）；`ac doctor` `DOC-04`/密钥扫（`src/core/doctor/doctor.ts:576`）；**无膨胀告警** | `prime`/route 相关测试 | **存在性影响**（删文件会变，改内容不变） | **`38,157 B`** / 128 行（工作区草案已减至 `3,403 B` / 36 行 + 归档 `docs/archive/tasks-v0.1-v1.6.md`） |
| `INDEX.md` | **弱挂钩**：仅存在性进 `CANDIDATE_STATIC_ROUTES`（`src/core/prime/compiler.ts:74`），不读内容 | 无直接内容断言 | **存在性影响**（删文件会变，改内容不变） | `1,264 B` / 7 行 |
| `PROJECT_SUMMARY.md` | **弱挂钩**：仅 `ac doctor` `DOC-06` 扫密钥/死链与 **>120 行或 >2500 tok** 膨胀告警（`src/core/doctor/doctor.ts:530-605`）；不在静态路由中 | `test/doctor-distill-import.test.ts:82-113` | **无影响** | `4,862 B` / 38 行 |
| `HANDOFF.md` | **极弱挂钩**：仅文件存在时 `ac doctor` 扫密钥/死链（`src/core/doctor/doctor.ts:576`）；AC 从不读它做交接 | 无 | **无影响**（删掉它对 `staticPrefixSha256` 零影响） | `5,261 B` / 32 行（基线已严重过时，停在 `v1.5.0` & 12-27；工作区草案改为 `1,329 B` / 14 行发版指针） |
| `CHANGELOG.md` | **零挂钩** | `package.json` `pi.changelogPath` 及 `test/v161-pi-package-extension.test.ts:188-206` | **无影响** | `3,799 B` |
| `SECURITY.md` | **零挂钩** | `test/release-hygiene.test.ts:26`、`test/v160-m5-security-hardening.test.ts:1289`、`test/v161-hygiene-wave-b.test.ts:570` | **无影响** | `18,939 B` |

### 6.2 四个正交治理子维度（T5.1 — T5.4）

1. **`T5.1`：`HANDOFF.md` 的存废与防漂移**
   - **`T5.1-A`（保留为极简发版指针 stub）**：保留 `HANDOFF.md`（~14 行），只写当前发布基线与指向 `ac handoff show` / `.agentcarry/PROJECT_INDEX.md` 的指针，禁止写日常交接流水。
   - **`T5.1-B`（物理删除 `HANDOFF.md`）**：直接删除根目录 `HANDOFF.md`，同步将 `AGENTS.md` / `PROJECT_SUMMARY.md` / `INDEX.md` 中的引用改指向 `ac handoff show` 与 `.agentcarry/PROJECT_INDEX.md`（物理消除双写文档；实测对 `staticPrefixSha256` 零影响）。
   - **`T5.1-C`（保持现状人工双写）**：继续人工同步 `HANDOFF.md`。

2. **`T5.2`：`TASKS.md` 的瘦身与归档机制**
   - **`T5.2-A`（保留文件 + 发版滚动归档，当前工作区草案）**：保留根目录 `TASKS.md` 以维持 `staticPrefixSha256` 稳定，仅存放「活跃/挂起队列 + 发版里程碑汇总表」（≤100 行）；已结案历史整批迁入 `docs/archive/tasks-<range>.md`（不丢失审计线索）。
   - **`T5.2-B`（保持 `TASKS.md` 单文件累积）**：不拆分归档，接受体积随版本线性增长。

3. **`T5.3`：日常项目推进与记录变更的单一入口模型（vs 过往 `PROJECT_SUMMARY.md` 中心模式）**
   - 拟定的 5 类信息唯一入口分工：
     1. 日常任务/状态/枝节 → AC SQLite（`ac task add/claim/verify/done/update/suspend/cancel`），不双写 Markdown；
     2. 阶段交接/纯讨论拍板/教训 → AC SQLite（`ac handoff save [--lesson]`）+ 按需 `ac export-index`；
     3. 模块/目录规范与全局规则变更 → AC Memory（90% 进 Path-Scoped L2 `--path-glob`，极少数全局红线进 L1；变更走 `revise`/`retire`/`lint`），不堆进 `AGENTS.md` / `PROJECT_SUMMARY.md`；
     4. 重大架构设计/评审长文档 → `docs/` 下独立冷文档，仅在新增/作废顶层 `DEC/NO` 时往 `PROJECT_SUMMARY.md` 表格改 1 行指针；外部新接入用户项目遵循 `PROC-02` 零流程税，默认无需建立 `PROJECT_SUMMARY.md`/`TASKS.md`/`HANDOFF.md`/`INDEX.md`；
     5. 对外发布变更 → 仅 `CHANGELOG.md`。
   - **待审疑问**：这套分工在团队多人协作、无 `ac` 环境冷读、以及 Git PR Review 场景下是否存在信息割裂或可见性盲区？

4. **`T5.4`：机器防膨胀与自动同步护栏（代码层）**
   - **`T5.4-A`（不改代码，靠规范自律）**：维持 `ac doctor` 现状，不扩展 `DOC-06b`。
   - **`T5.4-B`（扩展 `ac doctor` `DOC-06b` 阈值告警）**：在 `src/core/doctor/doctor.ts:600-619` 为 `TASKS.md`（例如 >150 行或 >3500 tok）和 `HANDOFF.md`（若存在且 >80 行或 >1500 tok）补充 `WARN` 级别膨胀检测（提示归档或交接改走 `ac handoff` / `PROJECT_INDEX.md`）。
   - **`T5.4-C`（增加 `ac handoff save --export-index` 可选联动）**：允许在保存阶段交接时顺手刷新 `.agentcarry/PROJECT_INDEX.md`，减少 `DOC-05` 陈旧告警与手动多敲一次命令。

---

## 七、开放待裁决问题清单（Q1–Q10）

以下 10 项分歧点留待多视角独立审查逐项给出明确判断：

- **Q1**：对于跨项目桌面弹窗 `ac approvals watch --all --dialog`（`T1-B`），是否应允许无 `/dev/tty` 的用户态桌面自启服务运行？若允许，如何防止非交互 Agent 在同 UID 下自行拉起恶意/伪造守望器或触发弹窗轰炸？
- **Q2**：同步 TTY 场景下的可选弹窗（`T1-C`）是否应覆盖 4 类未入队高危动作（`setup.*.global`、`restore.force`、`allow_dirty_protected_paths`），还是仅限 10 类 `APPROVAL_ACTIONS`？环境变量 `AC_APPROVAL_DIALOG=1` 是否会引入安全边界退化？
- **Q3**：在已有 `ac ui --enable-approvals`（跨项目 Web）与 `ac approvals watch --dialog`（单项目 Linux `zenity`）的前提下，投入开发 `T1-B` / `T1-C` / `T1-D` 的必要性与跨平台优先级如何切分？
- **Q4**：MCP 严格 7 工具上限（`T2-A`）在当前真实多宿主生态下是否依然最优？`T2-B`（在 `carry_prime`/`carry_task_list` 动态尾增加 pending approvals 只读计数）是否值得做，还是连这也多余？
- **Q5**：当前工作区对 `skills/agentcarry/SKILL.md` 的精简草案（`101` 行 -> `76` 行，`T3-B`）是否丢失了关键引导信息（如 SSH `-L` / Windows ConPTY 提示）从而触犯 `DEC-07`？`ac doctor` 是否应探测全局 `~/.agents/skills/agentcarry/SKILL.md` 过期（`T3-C`）？
- **Q6**：为 `Cursor` `.cursor/rules/agentcarry.mdc` 节省 ~75 tokens 而改动 `PROC-01` 高风险文件 `setup.ts` 新增 legacy 迁移列表（`T4-B`），其收益是否值得对应的审计与维护成本？
- **Q7**：根目录 `HANDOFF.md` 应保留为极简发版指针（`T5.1-A`）还是直接物理删除退役（`T5.1-B`）？删掉它对人类协作者或无 `ac` 环境的冷启动是否有负面影响？
- **Q8**：根目录 `TASKS.md` 滚动归档至 `docs/archive/`（`T5.2-A`）是否完整、可持续？是否存在历史锚点（如 L1 记忆或 `adr=TASKS.md` 任务引用）指向旧 `TASKS.md` 内容而因迁移失效的隐患？
- **Q9**：`T5.3` 提出的“5 类项目推进记录唯一入口”模型，在 Git 代码评审、无 `ac` 冷读、跨机/多协作者场景下有哪些真实缺口？`PROJECT_SUMMARY.md` 是否有必要继续保留，还是应进一步明确其与 L1 Memory 的边界？
- **Q10**：`ac doctor` `DOC-06b` 扩展对 `TASKS.md` / `HANDOFF.md` 的膨胀告警（`T5.4-B`），对外部接入 AC 的存量大型开源仓库（如本身已有 300 行 `TASKS.md` 的项目）是否会造成高误报噪音（违背 84 仓降噪原则）？
