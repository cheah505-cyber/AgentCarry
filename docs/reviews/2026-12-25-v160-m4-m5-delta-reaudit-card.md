# 增量复核任务卡（第二轮只读验关）：AgentCarry v1.6.0 M4 + M5 修复闭环

> **使用说明**：本卡用于首轮双盲审计后（OpenAI `BLOCK` / GLM `PASS WITH MINOR FIXES`）的**轻量聚焦增量复核**，采用纯客观事实与中性工程措辞（零本机路径、零凭据）。请评审模型以严格只读模式核验所有修复项是否真正闭环且未引入新回归。

---

## 0. 本轮增量复核范围

- **基线提交**：`HEAD = bde4da0`（M4 本地提交）
- **本轮变更位置**：当前工作树 `git diff HEAD` + 未跟踪测试与文档文件
- **已拍板的设计边界（作为验收基线，无需重复讨论方向）**：
  1. **L0 只读语义（1A）**：保留 SQLite `readOnly: true` 与 WAL 读者协议（允许 `~/.agentcarry/` 下产生瞬态 `-shm`/`-wal` 以保证并发写者可见性），同步修正 `SECURITY.md` 与签收卡表述。
  2. **URL 凭证扫描（2A 精化版）**：写入门禁豁免 RFC 2606 保留域（`*.example.com/.org/.net`、`*.invalid`、`*.test`）与本地回环，不豁免任意主机弱口令词典；验收输出脱敏（`projectSafeVerificationOutput`）连同回环隧道 URL 一并遮蔽。
  3. **覆盖恢复分级（3B）**：`ac restore --force` 升级为交互 TTY 确认门禁（非 TTY 返 `HUMAN_APPROVAL_REQUIRES_TTY` 退出码 `1`，禁止 `--force --json` 退出码 `2`，SDK 强制要求 `forceApproved: true` 否则抛 `RESTORE_FORCE_NOT_APPROVED`）；空库无 `--force` 冷恢复保持不变。
- **本轮核心修改文件清单**：
  - `src/security/secret-scanner.ts`
  - `src/core/scope/path-safety.ts`
  - `src/core/scope/local-exclude.ts`
  - `src/core/scope/init.ts`
  - `src/core/index.ts`
  - `src/core/backup/backup.ts`
  - `src/core/backup/restore.ts`
  - `src/cli/shared.ts`
  - `src/cli/commands/restore-command.ts`
  - `src/adapters/setup.ts`
  - `src/cli/commands/setup-command.ts`
  - `SECURITY.md`
  - `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`
  - `test/v160-m3-restore-and-setup-transparency.test.ts`
  - `test/v160-m4-local-only-and-profile.test.ts`
  - `test/v160-m5-security-hardening.test.ts`

---

## 一、待逐项验关的修复清单

| 编号 | 对应首轮问题 | 本轮修复要点与核查文件 |
| :--- | :--- | :--- |
| **F-01** | OpenAI `B-01`（Telegram API URL 凭证落盘） | `src/security/secret-scanner.ts` 调整 `TELEGRAM_BOT_TOKEN` 前置边界为 `(?<![0-9])`，端到端覆盖 `/bot<token>/...` 与 `/file/bot<token>/...`；新增 `test/v160-m5-security-hardening.test.ts` 验证文本/默认 JSON/`tasks`/`audit_events` 全零残留 |
| **F-02** | OpenAI `B-02` + `H-02` + `L-03` + `M-01` + GLM `L-2` | `src/core/scope/local-exclude.ts` 与 `src/core/scope/init.ts` 引入 `<commonGitDir>/.ac-local-only.lock`（`O_CREAT|O_EXCL|O_NOFOLLOW` + 身份校验释放 + 进程内可重入）串行化跨 linked worktree 的检查/写入/后置探针/manifest 创建/回滚；前置校验 `info/exclude` 拦截 FIFO/软链/非 UTF-8；后置探针纳入 `try/catch` 回滚并复查 `trackedPaths`；fresh-create 回滚清理新建空 `info/` 目录；删除死导出 `ensureLocalOnlyGitExclude` |
| **F-03** | OpenAI `H-03` + `H-07` | `src/core/scope/path-safety.ts` 将 `publishFileExclusiveUnderRoot` 临时文件清理覆盖至写入阶段（防 `ENOSPC` 残留 `.tmp`）；`src/core/scope/init.ts` 新增 `assertValidAgentCarryHomeForInit` 预检非目录 `homeDir` 及 `--local-only` 下指向 Git 工作树内未忽略路径（含经软链解析）的 `--home`，并在后半段失败时验签回滚新建 manifest 与 exclude |
| **F-04** | OpenAI `H-01` + `H-08` + `M-03` + `M-04` + `L-05` + GLM `L-1` + `N-5` | `src/adapters/setup.ts` 与 `src/cli/commands/setup-command.ts` 扩展 `planBinding`（绑定 `intent`/规范化 `explicitHosts`/`includeInit`/`includeSkill`/`includeGlobal`/`actionSignature` 及 `minimal` 实时 Git 态），执行层硬拒绝 `minimal` 仓内配置动作，卸载层拒绝 `minimal` 计划与宿主越权；`repoInitFailed` 阻断后续依赖写动作；预览展示 `State Home` 与 `minimal --host` 跳过提示；`Next step` 保留原参数；失败/`--no-init` 不再建议删整目录 `.agentcarry/`；复用 `validateSetupProfile` |
| **F-05** | OpenAI `H-04` + `H-05` + `L-01` + GLM `L-3` | `src/security/secret-scanner.ts` 补齐 `PGP PRIVATE KEY BLOCK`、末尾 `-` 边界 `(?![A-Za-z0-9_-])`、Discord `/api/vN/webhooks/`、URL 大小写/密码 `$`/256 上限、收紧 `PYPI_TOKEN` 至 `pypi-AgE` 消除 `docs/pypi-dependency-management-reproducibility-guide.md` 误报、RFC 2606 保留域豁免与输出脱敏回环遮蔽；`scanTextForSecrets` 与 `sanitizeSafeErrorMessage` 增加多视图去混淆复扫 |
| **F-06** | 决策 3B（`ac restore --force` 交互 TTY 门禁） | `src/core/backup/restore.ts` 增加 `forceApproved?: boolean`（未授权抛 `RESTORE_FORCE_NOT_APPROVED`）；`src/cli/commands/restore-command.ts` 拒绝 `--force --json`（exit 2），非 TTY 返 `HUMAN_APPROVAL_REQUIRES_TTY`（exit 1），TTY 需显式人工确认 |
| **F-07** | OpenAI `M-06` + `M-07` + `L-04` + 文档对齐（`H-06`/GLM `M-1`/`L-4`/`N-4`） | `test/v160-m5-security-hardening.test.ts` 升级为 6 项变异（含 `approval-restore-force-gate`），强制唯一锚点、净化 Git 环境、校验 `[MUTATION_TARGET_ASSERTION]` 专用断言与审批 DB 状态；`SECURITY.md` 与 M5 签收卡按实测代码逐项修正 |

---

## 二、可直接复制给 OpenAI / GLM 的只读增量复核提示词

```text
请以严格只读模式对当前 AgentCarry 仓库执行第二轮聚焦增量代码复核（对应 `docs/reviews/2026-12-25-v160-m4-m5-delta-reaudit-card.md`）：
1. 禁止修改、创建或删除仓库内任何文件，禁止执行 git commit / git push 或修改全局宿主配置。
2. 逐项核对任务卡中的 F-01 至 F-07（直接阅读 `git diff HEAD` 及清单所列源码、测试与 `SECURITY.md`），确认首轮报告中的 Blocker/High 与共识项是否均已真正关闭、新引入的跨 worktree 互斥锁（`.ac-local-only.lock`）、`approvedPlan` 绑定、`ac restore --force` TTY/SDK 门禁及多视图密钥扫描是否存在新的边界缺陷或回归。
3. 结合只读验证（类型检查、相关单测/边界探针）输出简洁结构化结果：
   - 总评裁决：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK`
   - F-01..F-07 逐项闭环表（`CLOSED` / `PARTIAL` / `OPEN` + `file:line` 证据）
   - 若仍有残余或新引入问题，按 `Blocker / High / Medium / Low / Nit` 给出精确 `file:line`、触发条件与最小修复方案（未实测项标 `UNVERIFIED`）。
```
