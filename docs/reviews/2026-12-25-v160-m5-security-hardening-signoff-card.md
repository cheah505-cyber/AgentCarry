# 安全硬门槛第二拍收口与高危模块人工签核卡（v1.6.0 M5）

- **日期**：2026-12-25
- **前置基线**：`M0`（`fb5677a`）、`M1`（`0922a79`，Schema v9）、`M2`（`e11fc47`，Schema v10）、`M3`（`b00181b`）、`M4`（`bde4da0`）均已本地提交并独立复核签收。
- **关联决策卡**：`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（决策 5：安全打磨硬门槛第二拍收口）。
- **状态**：工程交付、双独立只读审计（R5 PASS）、高危模块人工签核（2026-12-25）与 3-OS GitHub Actions CI + CodeQL（Run `51714860520` / `51714860504`）均已通过；**待完成 `DOGFOOD-14D` 复验及显式授权后打标发布 `v1.6.0`**。

---

## 一、12 个 `node:child_process` 模块全量核查清单（已人工签核，2026-12-25）

> 决策卡编写于 `v1.5.0` 时仓内含 8 个 `child_process` 文件；随 `M1`（`approval-dialog.ts`）、`M2`（`recovery.ts`）、`M4`（`local-exclude.ts`）与 `anti-rot.ts` 纳入，当前 `src/` 实测共 **12** 个文件导入 `node:child_process`，全仓零 `shell: true`。

| # | 模块路径 | API | 调用目标 | `shell` | 超时 | 环境变量隔离 | 参数安全与核查结论 |
| :---: | :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| 1 | `src/adapters/host-native-mcp.ts` | `spawnSync` | 已验签宿主 CLI 路径（`O_NOFOLLOW` + `(dev,ino,size,mtime)`） | `false` | `10s` | `buildVerifiedHostChildEnv`（拦截 9 类重定向变量并锁定 `HOME`/`USERPROFILE`） | `validateSetupCommand` 禁前导 `-`/空白/控制符/`..`/密钥；6/8 宿主加 `--` —— **PASS** |
| 2 | `src/adapters/setup.ts` | `spawnSync` | `git`（`ls-files -z`、`check-ignore -z --stdin`） | `false` | `3s` | `buildSanitizedGitEnv()` + `LC_ALL=C`/`LANG=C` | `--` 分隔路径 + NUL stdin —— **PASS** |
| 3 | `src/cli/approval-dialog.ts` | `spawnSync` | 解析后 `zenity`（仅 Linux；显式排除 `kdialog`） | `false`（冻结对象） | `60s` | 继承用户桌面会话 env | 固定 argv `--no-markup --default-cancel`（默认聚焦拒绝）；正文前置密钥扫描 —— **PASS** |
| 4 | `src/core/backup/backup.ts` | `spawnSync` | `git rev-parse`（仓库边界探测） | `false` | `5s` | `buildSanitizedGitEnv()` + `LC_ALL=C`/`LANG=C` | 仅固定字面量参数 —— **PASS** |
| 5 | `src/core/capsule/workflow.ts` | `execFileSync` | `git rev-parse` / `status --porcelain=v1 -z` | `false`（默认） | `5s` | `buildSanitizedGitEnv()` | 仅固定字面量参数 —— **PASS** |
| 6 | `src/core/doctor/doctor.ts` | `execFileSync` | `git`（只读状态与分支同步检查） | `false`（默认） | `5s` | `buildSanitizedGitEnv()` | 所有调用方均为固定字面量参数 —— **PASS** |
| 7 | `src/core/memory/anti-rot.ts` | `execFileSync` | `git ls-files -z` | `false`（默认） | `5s`（**M5 补齐**） | `buildSanitizedGitEnv()`（**M5 修复**） | 本轮审计发现原缺 `buildSanitizedGitEnv` 与超时，已在 M5 加固（加 `-c gc.auto=0`） —— **PASS** |
| 8 | `src/core/prime/recovery.ts` | `execFileSync` | `git`（只读恢复指纹与分支检查） | `false` | 单调预算 `2s`/`1.5s` | `buildSanitizedGitEnv()` | `refs/heads/` + `--` 保护；SHA 正则校验 —— **PASS** |
| 9 | `src/core/provenance/provenance.ts` | `execFileSync` | `git log` / `rev-parse`（只读溯源） | `false`（默认） | `5s` | `buildSanitizedGitEnv()` | `limit` 限制 `1..200`，无用户位置参数 —— **PASS** |
| 10 | `src/core/scope/git-scope.ts` | `execFileSync` | `git`（工作树/分支/变更路径探测） | `false`（默认） | `5s`（或剩余预算） | `buildSanitizedGitEnv()` | 仅固定字面量参数 —— **PASS** |
| 11 | `src/core/scope/local-exclude.ts` | `spawnSync` | `git`（`ls-files -z`、`check-ignore --no-index -z --stdin`） | `false` | `5s` | `buildSanitizedGitEnv()` + `LC_ALL=C`/`LANG=C` | `--` 分隔 `.agentcarry` + NUL stdin —— **PASS** |
| 12 | `src/core/verify/verifier.ts` | `execFileSync` / `spawnSync` | `git`；14 个白名单运行时探针；人工审批验收命令（`/bin/sh` / `cmd.exe`） | `false`（L1204 为明确人工审批验收边界） | `10s` / `3s` / `120s+SIGKILL` | `buildSanitizedGitEnv()`；运行时探针锁定 `cwd: tmpdir()` + `shell: false`（**M5 加固防 Windows CWD 劫持**） | 验收命令受 `SG-03` 黑名单、人工审批与快照/基线绑定约束 —— **PASS**（Windows `.cmd`/ConPTY 待 3-OS CI 实演） |

---

## 二、M1–M4 高危写入面核查摘要

| 写入面 | 核心文件 | 关键确定性门禁 | 历史审计签收 |
| :--- | :--- | :--- | :--- |
| **异步审批票据队列 + CLI/Dialog** | `src/core/db/approval-repo.ts`、`src/cli/pending-approval.ts`、`src/cli/approval-dialog.ts` | 5 分钟 TTL、`action_hash` + `revision` 单事务 CAS、强制 `actorType === "human"`、非 TTY 仅挂票据并返非 0、Linux `zenity --no-markup --default-cancel` | `2026-12-23-v160-m1-approval-queue-audit-signoff.md` |
| **本地 Web UI 审批** | `src/ui/server.ts`、`src/ui/html.ts` | 严格 `127.0.0.1`、带外终端 secret（不入 HTML/JS）、`Host`/`Origin`/CSRF 校验、乐观锁 `revision` + `content_hash`/`action_hash`、无浏览器 `prompt()` | 同上 |
| **确定性恢复与 Claude Hook** | `src/core/prime/recovery.ts`、`src/core/capsule/checkpoint.ts`、`src/adapters/claude-code.ts` | `ac prime` 零业务行/仓内文件写入（WAL 读者可能触碰 `~/.agentcarry/` 下瞬态 `-shm`/`-wal`）、`staticPrefixSha256` 逐字节不变、1 分钟幂等节流、独立槽位绝不覆盖正式 handoff | `2026-12-23-v160-m2-interrupt-recovery-audit-signoff.md` |
| **极简安全 `ac restore`** | `src/core/backup/restore.ts`、`src/cli/commands/restore-command.ts` | SHA-256 验签 + 规范 `CORE_MIGRATIONS` 表/索引/触发器/FK/单项目核验、`.ac-restore.lock`、入口一次性选项快照、默认 `RESTORE_TARGET_EXISTS` 拒覆写、`--force` 需交互 TTY 确认并展示与强绑定目标项目/HOME/`state.db` 身份（`expectedTarget` 在加锁前/加锁后/交换前/实际读取后/移动至隔离槽后发布前全链防漂移 `RESTORE_TARGET_DRIFT`，SDK 需 `forceApproved: true`，禁 `--force --json`）+ 强制前置备份与所有权核验无覆盖回滚 | `2026-12-23-v160-m3-restore-and-setup-transparency` + 多轮增量复核加固 |
| **`ac setup` 与 `.git/info/exclude`** | `src/adapters/setup.ts`、`src/core/scope/local-exclude.ts`、`src/core/scope/init.ts` | 共享 Skill 非交互 fail-closed（交互单项确认防中途新增仓内写入）、`--global` 需交互 TTY、入口一次性选项与 `approvedPlan` 深快照、`approvedPlan` 全量绑定（意图/profile/严格宿主集/选项/含写入内容摘要与预期快照及二进制身份的动作签名/实时重推校验/实时 Git 态）、全模式 `ac init` 共享 `<commonGitDir>/.ac-local-only.lock`（仅回收死 PID 锁、绝不抢占活锁、回滚前复核锁所有权）+ 全 `check-ignore` 与公开 SDK 入口 FIFO/软链/UTF-8 预检 + 发布直返身份验签回滚 + 跨主/子工作树真实路径（POSIX 保留字面反斜杠）DB/WAL/SHM/备份 HOME 守卫 | `2026-12-25-v160-m4-local-only-profile-audit-signoff.md` + 三轮增量复核加固 |

---

## 三、M5 安全交付实测证据

1. **一页威胁模型 + L0–L3 放行表 + Windows ConPTY 边界**：已更新至 `SECURITY.md`（同步移除过期的 `ac restore` 延后表述，准确披露仅支持 `zenity` 排除 `kdialog`）。
2. **反向变异负面测试（`test/v160-m5-security-hardening.test.ts`）**：在仓外隔离临时副本复制 `dist/`（并隔离 probe 的 `HOME`/`GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM`）执行，**6/6 变异 100% 转红且精确命中各自唯一的 `[MUTATION_TARGET_ASSERTION:<name>]` `AssertionError`**（零改工作区），其中 **4 项直接验证安全不变量被破坏、2 项验证主门禁错误码契约**（生产代码保留双层纵深防御）：
   - `scope-mcp-forbidden-args`（移除 `FORBIDDEN_MCP_ARG_KEYS`）→ **RED**（**主门禁错误码契约**：验证 `FORBIDDEN_MCP_ARGUMENT`；下游 `TOOL_ALLOWED_KEYS`/`additionalProperties: false` 提供纵深防御 `UNKNOWN_MCP_ARGUMENT`）
   - `scope-bound-ref-check`（移除 `resolveBoundScope` 未绑定分支检查）→ **RED**（**安全不变量**：未绑定分支不可解析作用域）
   - `approval-setup-global-gate`（移除 `applySetup` 顶层 `globalWriteApproved` 门禁）→ **RED**（**主门禁错误码契约**：验证 `GLOBAL_WRITE_NOT_APPROVED`；执行层逐动作 `globalWriteApproved` 检查提供第二层纵深防御阻止外部宿主 CLI 执行）
   - `approval-ticket-human-actor-gate`（移除 `approval-repo` `actorType !== "human"` 门禁）→ **RED**（**安全不变量**：经公开 `store.resolveApprovalRequest` 提交非人类 `decision: "reject"`，证明移除后 SQLite 中 `approval_requests.state` 被非法篡改为 `rejected`，同时核验 `UNTRUSTED_APPROVAL_RESOLUTION`）
   - `approval-restore-force-gate`（移除 `restore.ts` `force && !forceApproved` 门禁）→ **RED**（**安全不变量**：先核验现网 handoff 未被覆盖，证明移除后未授权强覆写直接破坏现网 DB，同时核验 `RESTORE_FORCE_NOT_APPROVED`）
   - `post-verify-stale-gate`（移除 `task-repo` `staleReasons.length > 0` 失效门禁）→ **RED**（**安全不变量**：验收后篡改源文件不得关闭任务）
3. **扩充 `src/security/secret-scanner.ts`**：新增/扩展 `API_SECRET_KEY`、`STRIPE_KEY`、`GITLAB_TOKEN`、`PYPI_TOKEN`（收紧至 `pypi-AgE` 防安全文件名误报）、`HUGGINGFACE_TOKEN`、`GROQ_API_KEY`、`XAI_API_KEY`、`SENDGRID_API_KEY`、`SLACK_WEBHOOK_URL`、`DISCORD_WEBHOOK_URL`（含 `/api/vN/webhooks/`）、`TELEGRAM_BOT_TOKEN`（含标准 `/bot<token>` 与 `/file/bot<token>` API URL）、`PRIVATE_KEY_HEADER`（含 `PGP PRIVATE KEY BLOCK`）、`URL_EMBEDDED_CREDENTIALS`（完整 authority 解析防分号/反引号/尖括号截断且不吞并相邻 URL scheme，用户名扩至 256 字符、无密码 8/256 上下限、严格 RFC 1035 §2.3.1 首字母主机标签与 1–65535 端口校验、IPv4/IPv6 回环独立识别、支持 IPv6 zone-id、逗号多主机含非法段一律 fail-closed 不豁免，验收输出脱敏连同回环隧道短/长密码 URL 一并遮蔽），并在 `scanTextForSecrets`/`sanitizeSafeErrorMessage`/`projectSafeVerificationOutput` 中共享带精确原文下标映射的多视图去混淆复扫（覆盖 `\t`+零宽、ESC/C1 CSI/OSC/DCS/APC、ECMA-35 `ESC ( B` 族、畸形无终结字节 CSI/DCS 引导符含数字首凭据与 `DCS(首字节)+内嵌CSI` 组合、边界+全前缀含 `sk_` 内部转义，以及验收输出行内替换前的精确原文位置区间覆盖校验防同值/异值跨位置抵消与尾段残留）。
4. **Linux 候选包干净安装与回滚实演**：
   - `npm pack` 生成隔离 tarball（`639,931` bytes）→ 独立前缀 `npm install` → 干净 Git 仓执行 `ac setup --apply --profile minimal --no-skill`（`git status --porcelain` 为 `""`）→ `ac handoff save` → `ac backup` + `ac backup verify`（`valid=true`）→ 篡改备份被 `ac restore --force` 拒绝（exit `1`）→ 无 `--force` 默认拒覆写（exit `1`）→ `ac restore --force` 成功回滚至基线交接（`preBackupKind=consistent_snapshot`）→ `ac prime --changed` + `ac doctor --strict`（`0/0/0`）→ `FINAL_GIT_STATUS=""`：**ALL_PASS**。
5. **依赖安全检查**：`npm audit --omit=dev --audit-level=high` exit `0`（0 Critical / 0 High / 0 Moderate；仅 1 条传递依赖 `hono` AWS Lambda 适配器 Low 级别告警，与本地 `127.0.0.1` `node:http` 无关）。

---

## 四、人工签核与发布前待办（需项目作者确认）

- [x] **高危模块人工签核**（2026-12-25 项目作者确认）：已审阅上方 12 个 `child_process` 文件与 M1–M4 写入面核查结果。
- [x] **授权推送触发 3-OS GitHub Actions CI**（Run `51714860520` / CodeQL Run `51714860504` 已全绿）：`ubuntu-latest` / `macos-latest` / `windows-latest` 三平台 `ci.yml`（含 M5 反向变异测试、`security-hygiene` 与 `npm pack --dry-run`）及 `codeql.yml` 全部 PASS。
- [ ] **自用 Dogfooding 复验**：按 `DOGFOOD-14D` 周期（`2026-12-21..2027-01-03`，due `2027-01-04`）完成自用观察后再择机定版发布 `v1.6.0`（同步升级 `package.json` 版本号与双语 README/CAPABILITIES）。
