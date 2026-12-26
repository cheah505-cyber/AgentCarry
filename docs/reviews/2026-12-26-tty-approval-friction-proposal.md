# 解决方案策划书（中立提案稿）：消除 AgentCarry 手动 TTY 审批摩擦

- **日期**：2026-12-26
- **状态**：`DRAFT / FOR INDEPENDENT MULTI-PERSPECTIVE REVIEW`（待多方独立审查后决策）
- **代码基线**：`main@de01bc9`（`package.json` 暂留 `1.5.0`，`main` 含 `Schema v9–v10` 与 M1–M5；待 `DOGFOOD-14D` 观察期结束后发 `v1.6.0`）
- **文档边界声明**：本策划书仅整理代码库现状事实、问题拆解、候选方案空间、安全边界分析与待裁决分歧点，**不包含任何提案方倾向、推荐排序或预选结论**。所有选型、组合或否决决定均留待独立审查后作出。

---

## 一、背景与现有机制事实基线

### 1.1 现有 L3 人工审批门禁全景

根据当前代码实现，所有需要人工确认的高权限动作分为两类：

1. **已纳入 M1 异步审批票据队列的 10 类动作**（`APPROVAL_ACTIONS`，见 `src/core/db/types.ts:79-90`）：
   - 任务验收策略：`task.add.acceptance_command`、`task.set_policy.acceptance_command`
   - 记忆治理：`memory.add.l1_active`、`memory.promote.l1_active`、`memory.promote.l2_scoped_active`、`memory.quarantine.l1_active`、`memory.revise.l1_active`、`memory.revise.l2_scoped_active`、`memory.confirm.review`、`memory.retire.active`
   - 非交互调用行为（`src/cli/shared.ts:466-481`、`src/cli/pending-approval.ts:41-124`）：不直接放行，而是向本地 `state.db` 的 `approval_requests` 表（Schema v9，`src/core/db/migrations.ts:398-438`）写入一条绑定 `action_hash` 与目标 `revision` 的待审批票据（默认 TTL 5 分钟，上限 15 分钟，`src/core/db/types.ts:93-95`），向 `stderr` 打印 6 位短码通知，随后**非零退出**。

2. **故意排除在异步队列之外、强制同步交互 TTY 的 4 类高危动作**（`src/cli/shared.ts:53-70`、`src/core/db/types.ts:75-77`）：
   - `task.verify.allow_dirty_protected_paths`（`src/cli/commands/workflow-commands.ts:536-545`）
   - `setup.apply.global` / `setup.uninstall.global`（`src/cli/commands/setup-command.ts:508,708`）
   - `restore.force`（`src/cli/commands/restore-command.ts:146-151`）

### 1.2 现有 3 条审批通道实现与硬约束

| 通道 | 入口与源码锚点 | 现状硬约束 |
| :--- | :--- | :--- |
| **同步控制终端 TTY** | `hasControllingTty()`（`src/cli/shared.ts:114-137`）、`defaultConfirmHumanApproval()`（`src/cli/shared.ts:141-265`） | 要求 `isatty(0) && isatty(2)`，且 POSIX 必须可打开 `/dev/tty`；要求输入精确词 `APPROVE` + 回车。 |
| **CLI 票据审批 / 桌面弹窗监控** | `ac approve <code>`、`ac approvals watch [--dialog]`（`src/cli/commands/approval-commands.ts:363-568`、`src/cli/approval-dialog.ts:1-185`） | ① `approve` / `reject` / `watch` 启动均强制 `hasControllingTty()`；<br>② `watch` 绑定单个 `bound.projectId`（按当前 `cwd` 解析）；<br>③ `--dialog` 仅支持 Linux `zenity`（固定 `--no-markup --default-cancel`，焦点默认 `[Reject]`；显式排除 `kdialog`），macOS/Windows 退回终端提示。 |
| **本地 Web 控制台** | `ac ui --enable-approvals`（`src/cli/commands/ui-command.ts:115-174`、`src/ui/server.ts:178-241`） | ① 严格绑定 `127.0.0.1`，校验 `Host`/`Origin`/CSRF token 与 out-of-band `approvalSecret`；<br>② 启用 `--enable-approvals` 时启动本身强制 `hasControllingTty()`（向 `/dev/tty` 打印临时秘钥）；<br>③ 服务重启后秘钥轮换，需人工在浏览器重新粘贴。 |

### 1.3 既有不可违反的治理红线（约束条件）

任何新方案均须对照以下既有约束接受检验：
- **`DEC-03`（Day 1 预留）**：核心业务表保留稳定 ID、作用域（`workspace_id`/`project_id`/`scope_id`）、`revision`、事件格式版本与 `content_hash`，操作者与来源同事务落 `audit_events`。
- **`DEC-04`（确定性安全）**：安全边界由代码强制，不依赖 Prompt 软约束；禁暴露 `project_id` 跨项目切换；非交互调用不得静默自提权为 `actorType="human"`；非交互环境禁静默修改全局宿主配置。
- **`SECURITY.md` 威胁模型诚实边界**：AgentCarry 是本地优先治理护栏，**不是 OS 沙箱，也不是密码学不可抵赖系统**——同 UID 进程本身可直接读写 `~/.agentcarry/` SQLite 或分配伪 PTY，现行 TTY 门禁的真实作用是阻止非交互 Agent/CI 静默自提权，而非抵御恶意同 UID 进程。
- **`DEC-06`（防膨胀与兼容性）**：严守 `ac prime` `staticPrefixSha256` 逐字节稳定；不引入破坏旧二进制的 `.agentcarry/project.toml` 未知键（`ALLOWED_MANIFEST_KEYS`，`src/core/scope/manifest.ts:39-46`）；严守 MCP 7 工具上限（`src/mcp/server.ts`）；不引入重型基础设施。
- **`DEC-07`（质量零退化）**：任何体验优化不得削弱正确性、规则语义完整性、验收严格度或排错可读性。

---

## 二、手动 TTY 摩擦的结构性拆解

当前在 IDE / CLI Coding Agent（Claude Code、Codex CLI、Cursor、OpenCode、Antigravity 等非 TTY 子进程环境）中使用 AgentCarry 时，人工介入痛点由 4 个不同层面的问题叠加形成：

1. **高频重复审批（频次问题）**：
   - 同一仓库绝大多数任务共享相同的标准测试/检查命令（例如 `npm run typecheck && npm test` 或 `pytest`）。
   - 当前验收命令逐任务绑定且无项目级复用机制，导致每新建一个任务或执行 `set-policy` 均需重新触发一次人工审批。
2. **审批接收器自身强绑终端 TTY 且单项目孤立（常驻与作用域问题）**：
   - `ac approvals watch --dialog` 与 `ac ui --enable-approvals` 都需要用户手动打开一个终端窗口并保持存活；电脑重启或关闭终端后失效。
   - `ac approvals watch` 按当前目录绑定单一 `project_id`，多项目并行开发时需维护多个 watcher 进程。
3. **异步中断导致多轮上下文切换（交互闭环问题）**：
   - Agent 触发非 TTY 队列化命令后，命令立即以非零退出并输出短码；Agent 停下转述短码 → 用户切到外部终端执行 `ac approve <code>` → 输入 `y` → 切回对话通知 Agent 继续 → Agent 重跑 `ac verify`。
4. **跨平台与无桌面环境断层（环境覆盖问题）**：
   - 桌面弹窗仅覆盖带 GUI 的 Linux（且需安装 `zenity`）；macOS / Windows 无原生弹窗；纯 SSH 远端开发、容器、WSL 无 GUI 或 CI 环境无法使用桌面弹窗。
   - 4 类未入队的高危同步动作（尤其是开发中途修改了测试文件时的 `allow_dirty_protected_paths`）完全依赖同步 TTY。

---

## 三、候选方案空间（按正交维度平铺，无排序倾向）

下列 **S0–S5** 覆盖“基准对照”、“源头降频”、“通道与交互重构”、“鉴权强度升级”、“浏览器持久配对”与“宿主原生通道”六种路径。部分方案彼此正交可组合，部分存在架构张力。

---

### 方案 S0：基线保持 + 仅做文档与提示优化（对照组）

- **核心机制**：不新增任何代码机制、Schema 或后台进程；维持现有 M1 队列 + 手动启动 `ac approvals watch --dialog` / `ac ui --enable-approvals` / `ac approve <code>`，仅通过文档和错误文案引导用户形成手动开 watcher 的使用习惯。
- **覆盖的摩擦维度**：无结构性消除，仅降低认知门槛。
- **未覆盖场景**：重复审批频次、手动起 TTY 进程、多项目 watcher 碎片化、4 次上下文切换与跨平台缺口均保留。
- **数据/Schema/兼容性影响**：零变更。
- **安全边界与新增攻击面**：零新增攻击面；现有已审计防线完整保留。
- **对既有约束的张力**：完全符合 `DEC-03/04/06/07`，但可能导致真实日常使用中用户因摩擦过高而绕过或停用 AC 验收闭环。
- **跨平台与维护成本**：零增量成本。

---

### 方案 S1：项目级「已审批验收命令预设」（Approved Acceptance Presets / Standing Policy）

- **核心机制**：
  - 允许人类为单个项目一次性审批一组**精确字面量**验收命令预设（如 `default`、`full`、`quick`），持久化在本地 `state.db`（带 `human` 审批审计事件、`revision` 与 `content_hash`，不写入 `.agentcarry/project.toml`）。
  - 预设的管理操作（`add` / `update` / `remove` / 设默认）属于 L3，必须经人工审批（支持现有 TTY / M1 票据队列）。
  - 非交互 Agent 在 `ac task add` 或 `ac task set-policy` 时，通过引用预设名（如 `--acceptance-preset <name>`）或提交与已批预设**逐字节完全一致**的命令文本，可免再次人工确认直接绑定该任务的 `acceptanceCommand`。
  - 任何不在已批预设集合中的新命令、任何参数拼接、任何放宽受保护路径（`--allow-protected-path`）或 L1/L2 记忆晋升，仍强制进入人工审批。
- **覆盖的摩擦维度**：主要解决 **维度 1（高频重复审批）**；对日常常规研发任务可大幅压缩人工确认次数。
- **未覆盖场景**：无法解决 L1/L2 记忆晋升、临时一次性新验收命令、放宽受保护路径、全局 `setup` 或 `restore --force` 的审批体验。
- **数据/Schema/兼容性影响**：
  - 需要本地状态持久化（候选实现 A：Schema v11 新增 `project_acceptance_presets` 表；候选实现 B：复用受保护记录，但需评估语义耦合）；
  - 不改 `.agentcarry/project.toml` 键集（守 `DEC-06`），不改 `ac prime` 静态前缀，不增 MCP 工具数。
- **安全边界与新增攻击面**：
  - **严格前提**：必须禁止预设携带动态参数插值或通配符，防止命令注入（如 `npm test -- --eval ...`）。
  - **间接篡改面**：若预设命令调用仓内脚本（如 `npm test`），恶意 Agent 可能修改 `package.json` 或 `test/*.test.ts` 稀释测试语义；该风险高度依赖现有 `PROTECTED_PATH_DIRTY` / `PROTECTED_PATH_COMMITTED` 与 `baselineGitHeadSha` 门禁的完整性。
  - **作用域漂移面**：预设须严格绑定 `project_id`（不可跨项目复用）；从旧库恢复或备份迁移时须纳入完整性校验。
- **对既有约束的张力**：需论证“预批准项目级命令目录”是否仍满足 `DEC-04`（人类未逐任务确认该命令是否充分覆盖当前任务需求，可能弱化 `ac-adoption-risk-register.md` §5 中“acceptanceCommand 必须由人审查其充分性”的要求——参见 `DEC-07`）。
- **跨平台与维护成本**：全平台一致（Linux/macOS/Windows/SSH/CI 零外部依赖）；实现与测试复杂度中等偏低。

---

### 方案 S2：跨项目用户级审批守护 + 原生桌面弹窗 + 可选阻塞等待（`--wait-approval`）

- **核心机制**：
  - **跨项目监听**：扩展 `ac approvals watch` 支持 `--all-projects`（扫描 `~/.agentcarry/projects/*/state.db` 或轻量用户级事件通知目录），单进程覆盖本机全部 AC 项目。
  - **脱离终端 TTY 的用户级托管运行**：允许用户通过一次性交互 TTY 命令（如 `ac approvals daemon install`）注册 OS 用户会话服务（Linux `systemd --user`、macOS `launchd`、Windows 登录启动任务），在用户图形会话内常驻监听而不占用可见终端标签页。
  - **跨平台原生弹窗**：在现有 Linux `zenity` 基础上，按平台评估原生确认对话框（macOS `osascript` / 原生 helper、Windows WinRT/PowerShell 原生对话框），均须强制默认焦点在 `[Reject]` 且禁止富文本/标记注入。
  - **可选阻塞等待（`--wait-approval [sec]`）**：非交互 Agent 在调用队列化 L3 命令时可附加 `--wait-approval`；命令挂起票据后在有界超时内轮询票据状态，一旦人类通过弹窗/CLI/Web UI 批准，原命令直接以 exit 0 返回执行结果，省去手动中转短码与重发命令。
- **覆盖的摩擦维度**：解决 **维度 2（手动起 TTY + 单项目孤立）**、**维度 3（4 次上下文切换）** 与部分 **维度 4（macOS/Windows 桌面弹窗）**。
- **未覆盖场景**：纯 SSH 无图形会话、Docker 容器、Headless Linux 服务器、无 GUI 的 WSL 无法弹出桌面框；也未减少审批总次数（若单用 S2，每建任务仍会弹窗）。
- **数据/Schema/兼容性影响**：
  - 无需修改核心业务表（可沿用 Schema v9 `approval_requests`），但需定义跨项目发现/唤醒机制（轮询周期 vs 文件系统通知/唤醒信号文件）与服务生命周期管理（安装/状态/卸载/升级重启）。
  - 不改 `.agentcarry/project.toml`、不改 `ac prime`、不增 MCP 工具数。
- **安全边界与新增攻击面**：
  - **脱离 TTY 后的伪造与提权面**：若 `watch --dialog` 允许无控制终端运行，须防止非交互 Agent 直接以恶意 `PATH`（含假 `zenity` 脚本直接 `exit 0`）启动后台 watcher 自批！必须评估防护手段（如安装时锁定系统绝对路径与二进制身份 `(dev, ino, sha256)`、强制只接受系统受信任目录的弹窗二进制、或通过服务单元环境隔离）。
  - **弹窗轰炸与点击疲劳（Approval Fatigue）**：恶意或失控 Agent 短时间连发多条请求可能诱使人类误点同意，或覆盖用户正在输入焦点的窗口（焦点劫持误触空格/回车）。
  - **CLI 阻塞超时副作用**：`--wait-approval` 会占用 Agent 工具执行槽位，在宿主工具超时（如 30s–120s）后可能被宿主强杀而票据仍处于 pending，存在“超时后用户误点批准导致迟到生效”的竞态。
- **对既有约束的张力**：引入长期后台守护进程与 OS 服务管理器集成（`systemd`/`launchd`/Windows Task Scheduler），与仓库一贯“零重型基础设施、最小维护面”原则（`DEC-06`）存在张力；需评估跨平台兼容与卸载清理可靠性。
- **跨平台与维护成本**：跨 3-OS 的服务托管与原生弹窗维护成本中高，CI 自动化覆盖 GUI 弹窗行为难度较高。

---

### 方案 S3：OS 原生人机在场鉴权 / 硬件密钥签名 Provider

- **核心机制**：
  - 定义可插拔的本地人类在场证明接口（`ApprovalProvider`），使非交互进程触发 L3 审批时，转由操作系统特权鉴权代理或硬件密钥完成人机确认：
    - **Linux**：Polkit 鉴权代理（系统级对话框，支持指纹/系统密码，由桌面环境或 systemd Polkit agent 承载）；
    - **macOS**：LocalAuthentication（Touch ID / Apple Watch / 系统密码）；
    - **Windows**：Windows Hello / CredUI；
    - **跨平台通用加密路径**：SSH Agent + FIDO2 硬件密钥（`ssh-keygen -Y sign` + `sk` 密钥物理触摸），对规范化消息 `(project_id, scope_id, request_id, action_hash, revision, expires_at)` 生成密码学签名，`ac` 本地验签后直接放行。
- **覆盖的摩擦维度**：解决 **维度 2（免开终端 TTY）**、**维度 3（可原地完成确认）**；其中 SSH-SK（配合 `SSH_AUTH_SOCK` 转发）甚至可覆盖 **维度 4（远端 SSH 无桌面环境）**。
- **未覆盖场景**：无指纹/无硬件密钥/无 Polkit 桌面代理的普通环境、以及不希望频繁输系统密码的高频小操作（未减少审批频次）。
- **数据/Schema/兼容性影响**：
  - 若落地加密签名验签，需在 `~/.agentcarry/` 存储人类信任的公钥锚点（及审批审计中记录签名指纹/验签元数据，可能涉及审计负载或 Schema 扩展）。
  - 不改 `.agentcarry/project.toml`、不改 `ac prime`、不增 MCP 工具数。
- **安全边界与新增攻击面**：
  - **显著收益**：这是唯一能从根本上突破 `SECURITY.md` 所述“同 UID 进程可伪造 TTY”边界的方案（硬件物理触摸或 OS 特权子系统无法被普通同 UID 子进程静默伪造）。
  - **新增风险与限制**：
    - 在无物理触摸保护的普通非 `sk` SSH key 上，若 SSH Agent 已解锁且无 `confirm` 约束（`ssh-add -c`），同 UID Agent 进程可直接调 Agent 自动签名，反而导致安全退化；
    - Polkit / Touch ID / Windows Hello 若仅展示简短固定提示词而无法展示完整 `action_hash` 与命令原文，会导致“盲签（Blind Approval）”风险（用户不知道自己按指纹批的是什么命令）。
- **对既有约束的张力**：Node.js 单包零原生插件（无 `node-gyp` / Swift / C++ 编译链）是当前打包与 3-OS 分发的核心优势；引入 OS 原生鉴权 API 可能破坏零原生依赖边界，除非限定为调用系统自带 CLI（如 `ssh-keygen` / `pkexec`）。
- **跨平台与维护成本**：高（3-OS 鉴权机制差异极大，且依赖用户本地硬件/桌面配置）。

---

### 方案 S4：本地 Web UI 持久配对（WebAuthn / 本地安全会话）与跨项目审批台

- **核心机制**：
  - 改进 `ac ui --enable-approvals`：不再要求每次重启都必须在 TTY 里打印并手工复制新 `approvalSecret`。
  - 通过首次交互 TTY 配对（例如绑定浏览器 WebAuthn Passkey / 平台认证器，或由浏览器持有绑定设备/用户会话的凭证），支持后续以常驻本地服务或单页审批台集中处理全部项目的 `approval_requests`（配合浏览器桌面通知或页面徽标）。
  - 结合 `ac ui` 既有的 diff 卡片渲染，适合审查较长的 L1/L2 记忆规则正文与任务策略变更。
- **覆盖的摩擦维度**：解决 **维度 2（免重复开 TTY 抄秘钥 + 跨项目聚合）** 与 **维度 4（天然跨 Linux/macOS/Windows，且可通过 SSH 端口转发支持远端开发）**。
- **未覆盖场景**：仍需用户切换到浏览器窗口操作；未降低审批频次；若不配合 `--wait-approval` 仍存在跨回合中断。
- **数据/Schema/兼容性影响**：
  - 需在 `~/.agentcarry/` 持久化配对公钥/凭证元信息（WebAuthn RP ID = `localhost` / `127.0.0.1` 兼容性需实测，因 WebAuthn 规范允许 `localhost` 但通常拒绝裸 IP `127.0.0.1`）。
  - 不改 `.agentcarry/project.toml`、不改 `ac prime`、不增 MCP 工具数。
- **安全边界与新增攻击面**：
  - 若从 `127.0.0.1` 扩展到允许 `localhost`，须严防 DNS Rebinding、同机多用户端口抢占与浏览器扩展窃取本地 Cookie/Token。
  - 若使用无生物/系统确认的持久化长效 Cookie 替代 out-of-band secret，安全性会弱于现行设计；若强制每次审批走 WebAuthn user-verification，则依赖系统平台认证器。
- **对既有约束的张力**：纯 Node `node:http` 实现完整 WebAuthn CBOR/COSE 验签会显著增加自研密码学解析复杂度（若引入外部依赖则增加供应链与包体积）。
- **跨平台与维护成本**：中等偏高（跨浏览器 WebAuthn 行为、端口冲突与守护生命周期）。

---

### 方案 S5：宿主原生审批通道集成（MCP Elicitation / IDE 扩展审批面板）

- **核心机制**：
  - 将审批交互嵌入用户正在使用的 AI 宿主界面内部：
    - 路径 5a：利用 MCP 协议的交互式表单/确认能力（如 MCP Elicitation，前提是宿主保证该交互严格面向人类 UI、模型不可拦截或代填）；
    - 路径 5b：为支持扩展的 IDE / 宿主（VS Code/Cursor/Antigravity/OpenCode 等）提供轻量审批面板或状态栏弹窗。
- **覆盖的摩擦维度**：在受支持的宿主内可实现最自然的 **维度 2/3（免切外部终端、就地确认）**。
- **未覆盖场景**：纯 CLI 宿主、尚未实现人类独占 Elicitation 的宿主、或直接在终端调用 `ac` CLI 的场景。
- **数据/Schema/兼容性影响**：
  - 若通过 MCP 暴露审批确认，需严格核查是否触犯 `DEC-06`（MCP 7 工具上限）与 `SECURITY.md`（MCP 永不自提权、永不执行 shell）。
- **安全边界与新增攻击面**：
  - **关键信任边界风险**：并非所有 MCP 宿主都保证 Elicitation 或工具交互不可被模型或外层编排器伪造；若宿主把确认请求退化回 LLM 上下文，将直接击穿 `DEC-04`。
  - 跨宿主生态碎片化极严重（当前矩阵覆盖 Claude Code / Codex / Cursor / Antigravity / OpenCode / OMP / Gemini CLI / Copilot CLI 等 8+ 宿主），极易违背“跨宿主中立”定位。
- **对既有约束的张力**：高（与“跨宿主中立、不深度绑定特定 IDE 生态”及 MCP 最小权限边界张力较大）。
- **跨平台与维护成本**：高（每宿主单独适配与跟进版本变化）。

---

## 四、方案属性横向对比（纯事实维度）

| 评估维度 | S0 基线 | S1 验收预设 | S2 跨项目守护+弹窗+Wait | S3 OS鉴权/硬件签名 | S4 Web UI 持久配对 | S5 宿主原生/IDE |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 削减日常审批频次 | 无 | **高**（仅验收命令） | 无 | 无 | 无 | 无 |
| 免手动开终端 TTY | 否 | 仅预设命中时 | 是（安装后） | 是 | 是（配对后） | 仅支持宿主内 |
| 消除短码手动中转 | 否 | 仅预设命中时 | 是（配 `--wait`） | 是 | 配 `--wait` 时 | 是（宿主内） |
| 覆盖 L1/L2 记忆审批 | 现状 | 否 | 是 | 是 | 是 | 视实现 |
| 覆盖纯 SSH / 无桌面环境 | 是 | 是 | 否（需回退） | 仅 SSH-SK 转发 | 需端口转发 | 否 |
| 突破“同 UID 可伪造 TTY” | 否 | 否 | 否 | **是**（硬件/OS） | 仅 WebAuthn UV 时 | 依赖宿主隔离 |
| 新增常驻后台进程 | 无 | 无 | 有 | 依赖 OS 已有服务 | 有（Web 服务） | 宿主进程内 |
| 需要本地 DB Schema 变更 | 否 | 大概率（v11） | 否（沿用 v9） | 可能（审计/公钥） | 否/本地配置 | 否 |
| 零原生/第三方依赖保持 | 是 | 是 | 是（调 OS 命令） | 视具体实现 | 自研复杂/或增依赖 | 多扩展维护 |

---

## 五、待独立审查裁决的开放设计问题（Open Design Questions）

以下 8 个分歧点在本策划书中**故意留白不做预判**，请独立审查方逐项给出判断与依据：

1. **Q1（安全边界定位）**：AgentCarry 当前阶段应将“消除手动 TTY”定位于**保持现有人机通道隔离强度但大幅降摩擦**（对应 S1/S2/S4），还是应趁机升级到**抗同 UID 伪造的强人机在场证明**（对应 S3）？或者两者应按阶段分离？
2. **Q2（S1 语义与质量张力）**：如果采用 S1（项目级验收命令预设），
   - 选项 2a：新建任务不传 `--acceptance` 时**自动继承**项目默认预设；
   - 选项 2b：必须**显式传入** `--acceptance-preset <name>`（或显式匹配精确命令）才生效；
   - 选项 2c：认为项目级预设会削弱“人工逐任务审查验收充分性”，应否决 S1。
   同时，若采纳 S1，应单建 Schema v11 表，还是有更轻量的存储方案？
3. **Q3（S1 与受保护路径的耦合风险）**：如果预设命令是 `npm test` 或 `pytest`，当 Agent 修改 `package.json` 或 `test/**` 时，现有 `PROTECTED_PATH_DIRTY` / `PROTECTED_PATH_COMMITTED` 与 `baselineGitHeadSha` 门禁能否闭合“借修改测试文件稀释预设命令”的攻击面？是否存在非受保护脚本（如自定义 `scripts/check.mjs` 或 `Makefile` 以外的构建脚本）被绕过的盲区？
4. **Q4（S2 脱离 TTY 后的信任锚问题）**：如果 `ac approvals watch --dialog` 或后台守护进程不再要求控制终端 TTY，如何从工程上防止非交互 Agent：
   - 自己篡改 `PATH` 注入假 `zenity` 并拉起 watcher 自批？
   - 恶意并发刷出大量弹窗制造点击疲劳或焦点劫持？
   - 在 `--wait-approval` 场景下，Agent 工具超时被杀后用户才点击弹窗导致“迟到生效”？
5. **Q5（`--wait-approval` 的可用性与契约影响）**：阻塞等待审批是否应引入？若引入，默认行为应是“立刻返回票据（兼容现有）”还是“自动等待”？超时上限、退出码语义及 `--json` 契约应如何定义？
6. **Q6（4 类同步高危动作的边界）**：当前排除在 `APPROVAL_ACTIONS` 之外的 4 类动作——`task.verify.allow_dirty_protected_paths`、`setup.apply.global`、`setup.uninstall.global`、`restore.force`——是应**全部维持同步 TTY 不动**，还是其中某项（例如 `allow_dirty_protected_paths`）在严格约束下允许走异步/弹窗审批？
7. **Q7（无桌面 / SSH / Windows ConPTY 最低基线）**：在无 GUI 环境（纯 SSH、容器、WSL 无桌面）和 Windows ConPTY 环境下，哪条方案组合能保证“降级后仍可用且零安全倒退”？
8. **Q8（版本与节奏边界）**：当前仓库处于 `v1.6.0` 的 `DOGFOOD-14D` 观察期（`package.json` 为 `1.5.0`，`main` 含 Schema v10 与 M1–M5）。本议题应：
   - 选项 8a：冻结 `v1.6.0`（不合入新 Schema / 守护进程），本议题排入 `v1.7.0`（或拆为 `v1.6.1` 无迁移项 + `v1.7.0`）；
   - 选项 8b：仅将最小无风险部分纳入 `v1.6.0` 之前；
   - 选项 8c：暂缓实施，先收集 `DOGFOOD-14D` 实测的“每任务人工 TTY 介入次数”数据再立项。

---

## 六、参考代码与规范索引（供审查方核实）

- 安全与威胁模型：`SECURITY.md`、`docs/ac-adoption-risk-register.md`
- 架构与红线：`AGENTS.md`、`PROJECT_SUMMARY.md`
- TTY 门禁与队列入口：`src/cli/shared.ts`、`src/cli/pending-approval.ts`、`src/cli/commands/approval-commands.ts`、`src/cli/approval-dialog.ts`
- Web UI 审批门禁：`src/cli/commands/ui-command.ts`、`src/ui/server.ts`
- 任务与策略验证：`src/cli/commands/workflow-commands.ts`、`src/core/verify/policy.ts`、`src/core/verify/verifier.ts`
- 审批仓储与 Schema：`src/core/db/types.ts`、`src/core/db/approval-repo.ts`、`src/core/db/migrations.ts`
- 项目清单约束：`src/core/scope/manifest.ts`
- 其他同步 TTY 入口：`src/cli/commands/setup-command.ts`、`src/cli/commands/restore-command.ts`
