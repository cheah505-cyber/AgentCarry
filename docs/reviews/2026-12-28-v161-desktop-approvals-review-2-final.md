audited_range=d722fb6..05a62d6

# AgentCarry（智续）PROC-01 独立红队审计报告

- 审计范围：`d722fb6..05a62d6`（核心 diff 9 文件，590 行变更；全量 diff 21 文件，含文档/测试/归档）
- 审计对象：`<repo-root>`
- 审计方式：只读静态逐行审查 + 最小只读实测（未修改仓库文件、未执行 git 写入）
- 审计时间：2026-12-28

## ① 终局裁决

**CONDITIONAL_PASS（条件通过）**

- **Blocker / High / Medium：无。**
- 审批写入面（`ac approvals watch --all --dialog`、弹窗/终端卡片、`prime` 待审批提示、`doctor` 低噪声诊断）的确定性安全不变量全部成立：无非 TTY 绕过、无跨项目 fail-open、无弹窗注入/密钥明文、静态前缀零漂移、MCP 7 工具 5158B ≤ 5500B、Schema/`project.toml` 零破坏性变更、45/45 旧 `[x]` 项归档完整。
- 存在 **3 项 Low 级缺陷/偏差**（见 ②），均不构成安全放行或数据损坏；建议在后续小版本修复 `doctor` 读取异常隔离与 `--all` 极端公平性调度后再收紧为无条件 PASS。

## ② 发现清单

### Blocker
无

### High
无

### Medium
无

### Low

1. **`ac doctor` 用户级 `SKILL.md` 读取缺少异常隔离，不可读文件会中止整份诊断报告**
   - 证据：`src/core/doctor/doctor.ts:736-741` 在 `lstatSync` 预检后直接调用 `readSmallRegularFileNoFollow(currentPath, 64 * 1024)`，未包 `try/catch`；该函数在 `openSync`/`readBoundedFromFd` 失败时抛异常（`src/core/scope/path-safety.ts:145-170, 344-355`）。且 `skillContent !== null` 为死分支（返回类型恒为 `string`）。
   - 实测复现：临时 HOME 下创建 `chmod 000` 的 `~/.agents/skills/agentcarry/SKILL.md`，直接调用 `runDoctor()` 抛出 `EACCES: permission denied`；CLI 外层 `try/catch`（`src/cli/commands/governance-commands.ts:181-186`）会直接 stderr 输出错误并返回 1，`--json` 也无法产出报告。同文件内全局配置读取已有 `readSmallExternalFileSafe`（`doctor.ts:83-89`）做隔离，二者不一致。
   - 影响：权限异常或 lstat→open 之间的删除/替换竞争会让整份 `ac doctor` 失败；属于本地诊断健壮性缺陷，不涉及提权或 fail-open。
   - 建议：包裹 `try/catch` 将读取失败视为“跳过/不可检查”，删除死 `null` 判空；如需防中间目录竞态，可复用受根目录钉住的读取路径。

2. **`--all` 瞬时退避在极端“永久瞬时失败项目”数量下可饱和轮询槽位，饿死后续健康项目**
   - 证据：`src/cli/commands/approval-commands.ts:750` 每轮仅取排序后前 `maxPerPoll` 个候选；`deferTransient`（`:760-767`）对每个 key 独立指数退避，上限 `TRANSIENT_MAX_BACKOFF_POLLS = 16`（`:665`）；`discoverPendingTicketsAcrossProjects` 按目录名排序（`:575-577`）。
   - 条件：`T` 个排序靠前且永久处于 `transient`（如 manifest 持续缺失/TOML 损坏）的项目，成熟退避后每个项目约每 16 轮占用 1 个槽位；当 `T > maxPerPoll * 16`（默认 `maxPerPoll=5` 时 `T≥81`，`--max-per-poll 1` 时 `T≥17`）时槽位容量被永久饱和，后续正常项目永不获得提示。篡改 `project_id` 已归类 `mismatch` 并 `markSeen()`（`:778-780, :848-851`），不触发该问题。
   - 影响：仅审批可见性/提示饥饿，全程 fail-closed（永不误批准、不写错项目），需本地构造大量异常项目才会触发。建议增加全局轮转游标或每轮公平配额。

3. **归档文件 1 行链接相对路径改写（语义无损，非逐字一致）**
   - 证据：`docs/archive/tasks-v0.1-v1.6.md:108` 将旧 `TASKS.md` 中 `[UPGRADE-REGRESSION-01]` 的 `docs/reviews/2026-12-22-v150-rc1-upgrade-regression-report.md` 改为 `../reviews/2026-12-22-v150-rc1-upgrade-regression-report.md`。
   - 核验：旧 `TASKS.md` 共 45 条 `[x]`，归档 45 条，除该行链接目标为适配目录移动而重写外，其余 44 条逐字一致，无内容删减/摘要覆写；该改写保证归档后链接仍可解析，属合理修正。旧 2 条 `[ ]` 活跃/挂起项仍保留在 `TASKS.md:10,17`（格式重排）。

## ③ H1–H6 逐条结论与证据

### H1 非 TTY 绕过 — PASS

- `runWatchFlow` 入口在任何作用域解析、`--dialog` 探测与弹窗执行之前强制 `hasControllingTty(io)`，失败直接返回 1：`src/cli/commands/approval-commands.ts:678-682`。`approve` / `reject` 同样先做 TTY 门禁：`:450-456`、`:501-507`。
- `hasControllingTty` 在 POSIX 同时要求 `isatty(0)`、`isatty(2)` 与可打开 `/dev/tty`，失败不回退 fd 0：`src/cli/shared.ts:116-140`。`io.isInteractiveTty` 仅测试注入使用，生产 `DEFAULT_IO` 未设置（`grep` 仅 `shared.ts` 定义处出现），不存在环境变量/子进程/配置开关绕过。
- 交互读取再次校验 TTY 并直接读 `/dev/tty`：`src/cli/shared.ts:272-289`。`--dialog` 无桌面环境/zenity 时回退终端提示仍位于 TTY 门禁之后（`approval-commands.ts:683-690, 806-826`）；`evaluateDialogResult` 仅干净 exit 0 视为批准，任何 error/signal/其他状态均为 skip（`src/cli/approval-dialog.ts:187-196`）。

### H2 跨项目安全与防饥饿 — PASS（含 Low #2 极端公平性备注）

- `--all` 发现阶段：目录名先经 `SAFE_PROJECT_ID_RE` 过滤，跳过非目录与符号链接（`approval-commands.ts:586`）；DB 路径经 `resolveProjectDbPath`，内部强制 `projects/<id>/state.db` 全段禁 symlink 且校验项目 ID（`src/core/scope/init.ts:101-113`，`src/core/scope/manifest.ts:89-96`）；以 `readOnly: true` 打开（`:593`），损坏/旧库/缺表/异常全部在 `try/catch` 隔离跳过（`:609-613`）；`listApprovalRequests` 纯只读 SQL 且仅取 pending（`src/core/db/approval-repo.ts:1194-1212`）。
- 弹窗前后防篡改：提示前 `rebindAndVerifyProjectScope` 以库内 `canonicalRootPath` 重新绑定并要求 `liveBound.projectId === project.projectId === record.projectId`（`:616-636`）；`ScopeNotInitializedError` 时读取现存 manifest，`project_id` 不一致判定 `mismatch`（`:638-654`），其余异常判定 `transient`，均 `continue` 不进入弹窗/决议（`:771-783`）。用户操作后、真正 `resolveTicket` 前再次重绑校验防 TOCTOU 交换（`:840-857`）；`resolveTicket` 使用已验 `targetBound` 与记录 `revision`/`actionHash` CAS（`:279-309`）。
- 零 fail-open：secret 门禁在弹窗/终端分支前无条件执行并 `markSeen` 跳过（`:796-805`）；`buildDialogText` 返回 `redacted` 或 `DIALOG_TEXT_TOO_LONG` 时仅记 skip、不弹窗（`:807-826`）；`--all` 未重绑成功或 `mismatch`/`transient` 分支均不调用 `resolveTicket`。
- 防饥饿：`mismatch` 立即 `markSeen()` 本会话不再重提示（`:778-780, :848-851`）；`transient` 指数退避 2→4→8→16 轮且上限 16（`:665, :760-767`），退避期间不占批次；ticket 消失时清理状态（`:746-753`）；`--max-per-poll` 严格限制 1..32（`:1132-1146`）。零 fail-open 成立；极端大量永久 `transient` 项目的槽位饱和见 Low #2。

### H3 弹窗注入与密钥 — PASS（附残余备注）

- 终端卡片 `renderApprovalCard` 对项目 `slug`/`canonicalRootPath` 及 `action`/`shortCode`/`details`/`summary`/`requested_by` 全部 `escapeVisibleControlChars` 转义（`approval-commands.ts:155-178`）；该函数将 `\n`/`\r`/`\t`/C0/C1/Bidi/行分隔符转为可见 `\n`/`\r`/`\xNN`/`\uNNNN`（`src/core/db/approval-repo.ts:67-78`），阻断换行伪造与 Bidi 欺骗。
- Linux 弹窗 `buildDialogText`：`projectLine` 与全部字段共同进入 raw/escaped/deobfuscated 三重密钥扫描（`approval-dialog.ts:149-158`），命中则返回 `redacted: true`，watch 层直接跳过且不展示弹窗（`approval-commands.ts:807-826`）；正常文本经 `escapeVisibleControlChars` 全量转义（`:152`），长度超过 2000 字符返回 `DIALOG_TEXT_TOO_LONG` 而非截断（`:172-174`）；zenity 固定 argv、`--no-markup`、`--default-cancel`、`shell: false`（`:102-122, :16-24, :65-67`）。
- 记录创建边界已有上限与密钥门禁：`summary` 1..512、`details` ≤64 行且每行 ≤4096、payload ≤32KiB（`approval-repo.ts:49-54, :871-892`），写入前全字段密钥扫描（`:868-912` 等），`recordContainsSecret` 在 watch 分支前再次拦截（`approval-commands.ts:796-805`）。
- 残余备注（非发现）：`renderApprovalCard` 对 `projectContext` 仅转义不做密钥扫描；该值来自本地 manifest/DB 元数据而非票据内容，弹窗路径已纳入密钥扫描并 fail-closed，风险极低。

### H4 缓存与预算（DEC-06/07） — PASS

- `pending_approvals` 严格位于 `DYNAMIC_BOUNDARY_MARKER` 之后：`joinPrimeDocument` 固定拼接 `staticPrefix + marker + dynamicSuffix`（`src/core/prime/compiler.ts:746`），`pendingApprovalNotice` 追加在动态段 `dynamicHeader` 之后（`:650-653`）；不进入 `staticPrefix`，静态前缀哈希零漂移（测试 T5-X 断言通过）。
- 计数 0 时零字节：计数仅接受安全正整数否则归 0（`:1138-1146`）；通知仅在 `includePendingApprovals === true` 时参与动态后缀组装（`:1168-1170`），且仅 `pendingApprovalNotice !== undefined` 时才会调用该分支（`:1211-1219`）；为 0 时所有渲染路径与改动前逐字节一致（测试断言通过）。
- 低预算不挤占 `active_handoff`：`pendingApprovalNotice` 在既有 `finalRendered` 基线上“仅当完整渲染 ≤ tokenBudget”才替换（`:1211-1219`），不会替换/删除已选中的 `active_handoff` 或其他受保护项；基础选择与预算裁剪逻辑未被修改（`:1030-1136`）。测试含低 `tokenBudget` 场景通过。
- 只读合规：`primeScope` 以 `readOnly: true` 打开 DB（`:1358`），`pendingApprovalCount` 通过只读 `listApprovalRequests` 计算且 `try/catch` 对 pre-v9/缺表归 0（`:1381-1388`）。

### H5 诊断与 Skill 升级 — PASS（含 Low #1）

- `HANDOFF.md` 检查仅发 `info`：`relDoc === "HANDOFF.md" && lineCount > 80` → `severity: "info"`，`ruleId: "DOC-06"`（`src/core/doctor/doctor.ts:619-629`）；不触碰 `TASKS.md`（同段 300 行阈值仅限 `AGENTS.md`/`CLAUDE.md`）。`--strict` 仅在 `errorCount>0` 或 `warnCount>0` 时非零退出，`info` 不影响退出码（`src/cli/commands/governance-commands.ts:172-178`）。
- 用户级 `SKILL.md` 检查：`!options.skipDefaultGlobalConfigs` 门控（`doctor.ts:713`）；对 `.agents`/`skills`/`agentcarry`/`SKILL.md` 逐段 `lstatSync`，任一段符号链接、非常规文件或超 64KiB 即跳过（`:714-735`）；仅精确命中 `LEGACY_BUNDLED_SKILL_SHA256S` 的归一化摘要才发 `info`（`:737-754`），自定义修改不会误报。当前仓 `skills/agentcarry/SKILL.md` 摘要 `7455a89b…` 不在旧摘要集合，v1.6.0 测试夹具 `bbb161b6…` 在集合中（`src/core/scope/skill-digests.ts:9-15`）。
- `--skip-global-configs` 正确映射到 `skipDefaultGlobalConfigs`（`governance-commands.ts:146`）。`setup` 升级与 `doctor` 共用同一摘要模块（`src/adapters/setup.ts:708, 710-712`），避免双份漂移。
- 缺陷：读取阶段缺异常隔离（Low #1，见 ②）。

### H6 红线不变量 — PASS（含 Low #3 链接改写备注）

- MCP：仍为 7 个工具（`src/mcp/server.ts:122,173,188,218,243,263,284`：`carry_prime`/`carry_handoff_show`/`carry_handoff_save`/`carry_task_list`/`carry_task_claim`/`carry_task_done`/`carry_memory_propose`）；实测 `JSON.stringify(AGENTCARRY_MCP_TOOLS).length = 5158` 字节 ≤ 5500B；`v161-hygiene-wave-b.test.ts` 的 `C05/C06/C07` 断言通过。本次范围未改 `src/mcp/`。
- Schema / `project.toml`：`d722fb6..05a62d6` 全量改动 21 文件，无 `src/core/db/` 迁移、`manifest.ts`、`init.ts` 改动；无 `project.toml` 新键或 Schema 变更。`skill-digests.ts` 仅将 v1.6.0 官方 Skill 摘要加入旧版识别集合，属无损原位升级白名单；`compiler.ts` 仅新增可选输入/输出字段 `pendingApprovalCount`，向后兼容。
- 归档：旧 `TASKS.md` 含 45 条 `[x]`，`docs/archive/tasks-v0.1-v1.6.md` 含 45 条 `[x]`，除 Low #3 所述 1 行链接相对路径改写外，其余 44 条及该行正文逐字保留；旧 2 条 `[ ]` 活跃/挂起项保留于 `TASKS.md:10,17`。`PROJECT_SUMMARY.md` 的 PROC-01 仅补录审批写入面范围条目，未改动既有决策语义。

## ④ 实测命令摘要

| 命令 | 结果 |
|:---|:---|
| `git rev-parse HEAD && git status --short && npx tsc --noEmit -p tsconfig.typecheck.json` | `HEAD=05a62d6ce11331c16f831f14352e22a0c8401c33`；`git status --short` 为空（工作区干净）；`tsc --noEmit` exit 0（无类型错误，耗时约 4.6s） |
| `node --test test/v161-desktop-approvals-and-diagnostics.test.ts test/v161-approval-wait-and-policy.test.ts test/v160-m1-approval-queue.test.ts test/v161-hygiene-wave-b.test.ts` | 4 套件、38/38 通过、0 失败、0 跳过（耗时约 8.2s） |
| 补充只读探针（非修改仓库） | MCP 工具 `7` 个、`5158` 字节；当前 `SKILL.md` 摘要不在 legacy 集合、v1.6.0 夹具在 legacy 集合；归档 45/45 `[x]` 命中（仅 1 行链接目标改写）；`/tmp` 临时 HOME 下 `chmod 000` 的 `~/.agents/skills/agentcarry/SKILL.md` 复现 `runDoctor` 抛出 `EACCES`（临时目录已清理） |

> 只读约束声明：审计期间未修改 `<repo-root>` 内任何文件，未执行任何 git 写入操作；唯一写入为本报告文件及 `/tmp` 下随即清理的只读复现临时目录。
