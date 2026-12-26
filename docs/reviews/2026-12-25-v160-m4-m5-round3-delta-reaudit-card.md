# 增量复核任务卡（第三轮极简只读验关）：AgentCarry v1.6.0 M4 + M5 残余项闭环

> **使用说明**：本卡仅聚焦第二轮两份独立复核报告（均裁决 `BLOCK`）所提全部残余问题（2 Blocker / 5 High / 8 Medium / 5 Low·Nit）的修复闭环验关；采用纯客观事实与中性工程措辞（零本机路径、零真实凭据）。已关闭的 `F-01`（标准 Telegram `/bot` URL）与已拍板设计基线（1A/2A-精化/3B）无需重复展开。

---

## 0. 本轮验关基线

- **基线提交**：`HEAD = bde4da0`（`main`，未提交工作树增量）
- **已跟踪增量 SHA-256**（`git diff HEAD`，不含未跟踪文件）：`2b5a352e51a52d5ccdcc96af3be3986bd32930fcef04a7d4be5b302fa86a5257`
- **本轮聚焦修改文件**：
  - `src/security/secret-scanner.ts`
  - `src/core/scope/path-safety.ts`
  - `src/core/scope/manifest.ts`
  - `src/core/scope/local-exclude.ts`
  - `src/core/scope/init.ts`
  - `src/core/index.ts`
  - `src/core/backup/restore.ts`
  - `src/cli/commands/restore-command.ts`
  - `src/adapters/setup.ts`
  - `src/cli/commands/setup-command.ts`
  - `SECURITY.md`
  - `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`
  - `test/v151-setup-auto-native.test.ts`
  - `test/v160-m3-restore-and-setup-transparency.test.ts`
  - `test/v160-m4-local-only-and-profile.test.ts`
  - `test/v160-m5-security-hardening.test.ts`

---

## 一、第二轮问题逐项验关清单（R3-01～R3-12）

| 编号 | 对应第二轮问题 | 本轮修复要点与核查文件 |
| :--- | :--- | :--- |
| **R3-01** | `B2-01` / `B-01` / `M-08`（DB URL 短密码、超长密码与多主机豁免绕过） | `src/security/secret-scanner.ts`：移除 URL 密码 `{8,256}` 长度截断，改为完整逗号分隔主机列表 `isExemptDatabaseUrl(rawMatch, mode)`（写入门禁仅当全部主机均属 RFC 2606 保留域或回环时豁免；展示/验收投影仅当全部主机均属 RFC 2606 保留域时豁免）。回归覆盖默认文本/JSON/`tasks`/`audit_events` 四输出面（`test/v160-m5-security-hardening.test.ts`） |
| **R3-02** | `H2-05` / `H-05`（`\t`+零宽、C1 CSI `\u009b`、ANSI+零宽组合漏检） | `src/security/secret-scanner.ts`：全量清理函数补齐 C1 CSI/OSC/DCS/APC 等转义；新增共享 `collectSecretScanViews`（含保留 `\t`/`\n` 去零宽视图与 ANSI 转空格去零宽视图），写入门禁、错误脱敏与验收输出投影共用 |
| **R3-03** | `B2-02` / `B-02`（混合初始化回滚误删他人采用/替换 manifest） | `src/core/scope/path-safety.ts` + `manifest.ts` + `init.ts`：新增 `publishFileExclusiveUnderRootWithIdentity` 在 `fstatSync` 阶段直返 `(dev, ino, contentSha256)` 消除发布后重读竞态；普通与 `--local-only` 全部 `initProject` 统一串行化于 `<commonGitDir>/.ac-local-only.lock` 并加进程内重入拒斥；预检 `<home>/projects` 非目录；回滚无法确认所有权时保留文件并报告补偿未完成 |
| **R3-04** | `M-07` + `L2-01` / `L-01`（陈旧锁恢复 + 发布失败空 `info/` 残留） | `src/core/scope/local-exclude.ts`：`EEXIST` 竞争路径通过 `lstat` + 有界读取检验死 PID / 超期陈旧锁并按 `(dev, ino)` 验签回收；`info/` 新建后发布失败路径补齐空目录 `rmdirSync` 清理 |
| **R3-05** | `M2-03` / `M-03`（portable fallback `linkSync EEXIST` 残留 `.tmp`） | `src/core/scope/path-safety.ts`：非 Linux 分支改用 `openSync(O_WRONLY\|O_CREAT\|O_EXCL)` 区分建临时文件失败与 `linkSync` 发布失败，成功建出的临时文件在 `finally` 恒清理 |
| **R3-06** | `H2-04` / `H-04`（虚构 `ac-probe` 路径、仅 `*.db` 放行 `-wal`/`-shm`、linked worktree 指向主工作树 HOME） | `src/core/scope/init.ts` + `local-exclude.ts` + `setup.ts`：探测 `canonicalHome` 所在任意 Git 工作树（含主工作树与当前工作树），拒 `ls-files` 有跟踪文件，并以真实 `projectId` + 随机 UUID 批量校验 `state.db`/`-wal`/`-shm`/`-journal`/`backups/` 全部被忽略 |
| **R3-07** | `M2-02` / `M-02`（FIFO `info/exclude` 在仓内 HOME 与 minimal 预览路径超时） | `src/core/scope/local-exclude.ts` + `src/adapters/setup.ts`：`arePathsIgnoredByGit`/`isPathIgnoredByGit` 与 `probeGitPathVisibility` 在所有 `check-ignore` 前统一预检 `info/exclude`；`annotateSetupActions` 跳过 `blocked` 动作的可见性探针 |
| **R3-08** | `H2-01` / `H-01`（卸载接受 `apply` 计划、省略 `hosts` 扩大范围） | `src/adapters/setup.ts`：`uninstallSetup` 强制 `binding.intent === "uninstall"`，并以 `sameStringArray(binding.explicitHosts, normalizedExplicitHosts)` 严格比较（区分 `undefined`/`[]`/显式列表） |
| **R3-09** | `H2-02` / `H-02`（动作签名未覆盖写入载荷/快照/二进制身份，直接消费可变计划） | `src/adapters/setup.ts`：`computeSetupActionSignature` 纳入 `contentToWrite` SHA-256、`expectedSnapshot`、`nativeBinaryPath`/`nativeBinaryIdentity` 与 `manualCommand`；`applySetup` 执行本地/Skill 文件写入前从实时盘态重新推导并核对完全一致，消费实时可信动作 |
| **R3-10** | `H2-03` / `H-03` + `M2-04` / `M-04`（Skill 单项确认重规划新增仓内写入 + `Next step` 缺参数） | `src/cli/commands/setup-command.ts`：Skill 单项确认后重查若出现任何非 Skill `ready_to_apply` 动作或目标变更立即报错退出（零写入）；`Next step` 安全重建 `--cwd`/`--home`/`--global`（无法安全引用时回退为提示原命令追加 `--apply`） |
| **R3-11** | `M2-01` / `M-01` + `M2-06` / `M-06`（SDK 动态 `options.force` 重复读取 + TTY 确认缺覆盖目标） | `src/core/backup/restore.ts` 入口一次性快照 `force`/`forceApproved` 与路径选项；`src/cli/commands/restore-command.ts` 确认前只读解析并展示规范化目标项目、HOME 与 `state.db` 路径，执行绑定同一目标 |
| **R3-12** | `M2-05` + `L2-02`/`L-05` + `L2-03`/`N2-01`（变异测试不变量 vs 契约区分、隔离环境、文档同步） | `test/v160-m5-security-hardening.test.ts` 校验仓外 `tmpdir`、隔离 probe `HOME`/`GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM`，先采集回调与 DB 状态再断言安全不变量与错误码契约；同步 `SECURITY.md` 与 `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`（6/6 变异明确标注不变量/契约边界） |

---

## 二、可直接复制给评审模型的第三轮极简只读验关提示词

```text
请以严格只读模式对当前 AgentCarry 仓库执行第三轮极简聚焦增量复核（对应 `docs/reviews/2026-12-25-v160-m4-m5-round3-delta-reaudit-card.md`）：
1. 禁止修改、创建或删除原仓库任何文件，禁止执行 git commit / git push 或修改全局宿主配置；如需编译或运行探针，请在隔离临时副本执行。
2. 仅聚焦核验任务卡中 R3-01 至 R3-12（第二轮两份报告所提 2 Blocker / 5 High / 8 Medium / 5 Low·Nit）是否已全部真实闭环且未引入新回归，并核对当前 `git diff HEAD` SHA-256 与任务卡一致。
3. 输出简洁结构化结果：
   - 总评裁决：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK`
   - R3-01..R3-12 逐项闭环表（`CLOSED` / `PARTIAL` / `OPEN` + `file:line` 证据）
   - 若仍有残余或新引入问题，按 `Blocker / High / Medium / Low / Nit` 给出精确 `file:line`、复现条件与最小修复（未实测平台/场景标 `UNVERIFIED`）。
```
