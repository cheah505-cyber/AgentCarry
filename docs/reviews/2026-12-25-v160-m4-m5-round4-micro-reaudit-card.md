# 极简微验关任务卡（第四轮只读终验）：AgentCarry v1.6.0 M4 + M5 第三轮残余闭环

> **使用说明**：本卡仅针对第三轮两份独立复核报告所提残余项（3 Blocker / 5 High / 3 Medium / 3 Low）做**聚焦微验关**；采用纯客观事实与中性工程措辞（零本机路径、零真实凭据）。前两轮已关闭项（`F-01`、`R3-05` 及已拍板 1A/2A-精化/3B 基线）无需重复展开。

---

## 0. 本轮验关基线

- **基线提交**：`HEAD = bde4da0`（`main`，未提交工作树增量）
- **已跟踪增量 SHA-256**（`git diff HEAD`，不含未跟踪文件）：`d39a7ed14cad54c69bbb5a8b8e023ee3caffb0f729a9b423de6fd522d87da5fa`
- **本轮聚焦改动文件**：
  - `src/security/secret-scanner.ts`
  - `src/core/scope/local-exclude.ts`
  - `src/core/scope/init.ts`
  - `src/core/backup/backup.ts`
  - `src/core/backup/restore.ts`
  - `src/cli/commands/restore-command.ts`
  - `src/core/index.ts`
  - `src/adapters/setup.ts`
  - `src/cli/commands/setup-command.ts`
  - `SECURITY.md`
  - `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`
  - `test/v160-m3-restore-and-setup-transparency.test.ts`
  - `test/v160-m4-local-only-and-profile.test.ts`
  - `test/v160-m5-security-hardening.test.ts`

---

## 一、第三轮残余项逐项微验关清单（R4-01～R4-10）

| 编号 | 对应第三轮问题 | 修复要点与核查文件 |
| :--- | :--- | :--- |
| **R4-01** | `B3-01` + `GLM M-1` + `GLM L-1`（DB URL 主机列表截断、用户名 >64、IPv6 zone-id） | `src/security/secret-scanner.ts`：正则匹配完整 authority 且用户名扩至 `{0,256}`；`extractDatabaseUrlHosts` 对空段、百分号编码、非 ASCII、zone-id 或非法主机一律返回 `null`（fail-closed 不豁免）；端到端覆盖默认文本/JSON/`tasks`/`audit_events` 四输出面（`test/v160-m5-security-hardening.test.ts`） |
| **R4-02** | `H3-01` + `GLM H-1` + `GLM H-1b`（ECMA-35 `ESC ( B` 族、DCS 包裹、边界+内部混合转义、达最小长度后分拆残留后缀） | `src/security/secret-scanner.ts`：`stripEscapeSequences` 末尾补 `\u001b[ -/]*[0-~]`；新增 `stripStringDelimitersKeepBody`（DCS/OSC 保留正文）与 `stripEscapesKeepingPrefixBoundaries`（边界转义保分隔 + 内部转义剥离）；`projectSafeVerificationOutput` 在行内替换前比对全输入多视图匹配总长度防尾段残留 |
| **R4-03** | `B3-02` + `L3-02`（存活 PID 超期锁被回收导致回滚误删 manifest + `info/` 异常残留） | `src/core/scope/local-exclude.ts` + `init.ts`：`tryReclaimStaleLock` 严禁回收存活 PID 锁（仅 `!isPidAlive(pid)` 可回收）；`withCommonGitDirLocalOnlyLock` 传入 `isStillOwned()`，回滚前复核原锁 `(dev, ino)`，失锁即保留新建文件并报告补偿未完成；统一新建 `info/` 的 `EEXIST`/异常清理出口 |
| **R4-04** | `B3-03`（确认期间 HOME 替换为指向另一状态目录的软链导致覆盖未确认目标） | `src/core/backup/backup.ts` + `restore.ts` + `src/cli/commands/restore-command.ts`：新增 `RestoreExpectedTarget` 与 `RESTORE_TARGET_DRIFT`；`ac restore --force` 确认前捕获项目 ID、规范化 HOME、DB 路径及目录/DB `(dev, ino)`；`restoreProjectBackup` 在 `pre-lock`、`locked`、`pre-swap` 三阶段核验漂移即中止 |
| **R4-05** | `H3-02`（POSIX 含字面反斜杠 HOME 被误转 `/` 导致忽略探针与写入路径不一致） | `src/core/scope/init.ts` + `local-exclude.ts` + `src/adapters/setup.ts`：仅 `process.platform === "win32"` 时转换 `\` → `/`，POSIX 保留字面反斜杠 |
| **R4-06** | `H3-03`（SDK 动态 `options.hosts` 重读扩大卸载范围） | `src/adapters/setup.ts`：`snapshotSetupOptions` 入口一次性深快照所有 `options` 与 `hosts`，`inspectSetup`/`applySetup`/`uninstallSetup` 全程仅消费该快照 |
| **R4-07** | `H3-04`（SDK 动态 `approvedPlan.actions` 在签名校验后漂移注入未批准写入） | `src/adapters/setup.ts`：`snapshotApprovedPlan` 入口深拷贝 `actions`/`planBinding`/`expectedSnapshot`/`nativeBinaryIdentity`（含 `ctimeNs`/`contentSampleSha256`）；`applySetup` 有 `approvedPlan` 时恒构建 `trustedLiveLocalActionById`，文件写入缺失实时匹配直接抛 `APPROVED_PLAN_MISMATCH`（禁止回退消费调用方动作） |
| **R4-08** | `M3-01`（公开 SDK `inspectLocalOnlyGitState(worktreePath)` 省略 `commonGitDir` 时 FIFO 超时） | `src/core/scope/local-exclude.ts`：`inspectLocalOnlyGitState` 与 `arePathsIgnoredByGit` 在缺参时先解析 `commonGitDir` 并强制预检 `info/exclude`，解析或校验失败即中止，绝不调用 `git check-ignore` |
| **R4-09** | `M3-02`（审批与全局 setup 变异实际证明项与签收卡口径一致） | `test/v160-m5-security-hardening.test.ts` + `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`：审批变异经公开 `store.resolveApprovalRequest` 提交非人类 `reject` 直接验证 DB 状态不变量（`pending` → `rejected`）；全局 setup 变异（POSIX）验证伪造宿主 CLI 标记文件未被写入；签收卡如实标注 **5 项安全不变量 + 1 项主门禁错误码契约** |
| **R4-10** | `L3-01`（短横线开头参数如 `--home=-demo` 在 `Next step` 失去 `=` 导致不可解析） | `src/cli/commands/setup-command.ts`：`formatSafeShellFlag` 对 `-` 开头的值输出 `--flag=<value>`（如 `--home=-demo`） |

---

## 二、可直接复制给评审模型的第四轮极简只读微验关提示词

```text
请以严格只读模式对当前 AgentCarry 仓库执行第四轮极简微验关（对应 `docs/reviews/2026-12-25-v160-m4-m5-round4-micro-reaudit-card.md`）：
1. 禁止修改、创建或删除原仓库任何文件，禁止执行 git commit / git push 或修改全局宿主配置；如需编译、运行测试或边界探针，请在仓外隔离临时副本执行。
2. 核对当前 `git diff HEAD` SHA-256 与任务卡一致，并逐项验证 R4-01 至 R4-10（第三轮两份报告所提 3 Blocker / 5 High / 3 Medium / 3 Low）是否均已真正闭环且无新回归。
3. 输出简洁结构化结论：
   - 总评裁决：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK`
   - R4-01..R4-10 逐项闭环表（`CLOSED` / `PARTIAL` / `OPEN` + `file:line` 证据）
   - 若仍有残余或新回归，按 `Blocker / High / Medium / Low / Nit` 给出精确 `file:line`、复现条件与最小修复（跨平台未实测项标 `UNVERIFIED`）。
```
