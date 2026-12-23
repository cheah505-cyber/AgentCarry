# 实施任务卡（派单 DeepSeek）：v1.6.0 M3 极简安全版 `ac restore` + `ac setup` 部署透明化与共享 Skill 边界

- **日期**：2026-12-23
- **前置基线**：`M0`（`fb5677a`）、`M1`（`0922a79`，Schema v9）、`M2`（`e11fc47`，Schema v10）已完工并签核（`npm test` 220/220、`evals` 6/6、`eval-gates` 11/11 + 10/10）。
- **关联决策卡**：`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（决策 3：部署边界与仓库零污染；决策 5：极简安全版 `ac restore`）。
- **执行角色分工**：DeepSeek 按本卡完成代码实现、单测补齐与本地全量验证；完成后交回主脑做 diff 复核，并按 `PROC-01` 触发 2 份非作者模型只读双盲代码复核。
- **严禁事项**：
  - 严禁执行 `git commit` / `git push`、严禁修改全局宿主配置或升级本机全局 `ac`（本仓写操作统一用 `node dist/cli/index.js`，所有单测必须隔离使用临时 `homeDir` / `agentCarryHomeDir`）；
  - 严禁引入新生产依赖（保持仅 `@modelcontextprotocol/sdk`）；
  - 严禁新增或修改 SQLite Schema 版本（M3 保持 Schema v10，零迁移）；
  - 严禁破坏 `staticPrefixSha256`、`ALLOWED_MANIFEST_KEYS` 或 MCP 7 工具上限（`ac restore` 与 `ac setup` 均为 CLI-only，不新增 MCP 工具）；
  - 严禁任何子进程调用使用 `shell: true` 或拼接 Shell 命令字符串；
  - 严禁在 `ac prime` / `ac setup` 只读探查路径写入任何文件或 SQLite。

---

## 一、目标与核心交付

一次收口三个高敏感度运维与接入体验问题：
1. **极简安全版 `ac restore`**：告别纯手工 `mv/cp/rm` 离线恢复（降低误删活跃库与遗留 `-wal`/`-shm` 污染风险），提供确定性、验签先行、默认拒覆写、强制自动前置备份、同目录原子替换与落盘后完整性终检的 CLI 恢复能力；
2. **`ac setup` 部署路径透明化**：只读预览与 `--apply` 落盘前均列出完整目标路径，按真实 Git 追踪/忽略状态标注 `[git-tracked]` / `[local-only]`，并附带清晰的可逆卸载说明；
3. **共享 Skill 部署边界加固**：交互 TTY 预览 `~/.agents/skills/agentcarry/SKILL.md`（`[local-only]`）路径后单独询问 `[Y/n]`；非交互 / CI / Agent / `--json` 调用严格 **fail-closed 零写用户目录**（除非显式传入 `--with-skill`，或在交互 TTY 中确认 `--global`）。

---

## 二、精确架构与代码改动清单

### 1. 极简安全版 `ac restore`（`src/core/backup/` + `src/cli/`）

#### 1.1 核心实现（新增 `src/core/backup/restore.ts`，经 `src/core/index.ts` 导出；可复用 `src/core/backup/backup.ts` 内部已加固辅助函数）
- **错误码扩展（`BackupErrorCode` / `BackupError`）**：新增必要错误码：
  - `RESTORE_REPO_NOT_INITIALIZED`（不在 Git 仓库或缺少 `.agentcarry/project.toml`）
  - `RESTORE_TARGET_EXISTS`（目标 `state.db` 或遗留 `-wal`/`-shm`/`-journal` 已存在且未传 `--force`）
  - `RESTORE_DB_BUSY`（检测到活跃 SQLite 写入锁，拒绝在线强行替换）
  - `RESTORE_SCHEMA_TOO_NEW`（备份库 `schemaVersion > SCHEMA_VERSION`，拒绝被旧版二进制降级写入）
  - `RESTORE_PREBACKUP_FAILED`（强制前置备份失败，已中止且未触碰原库）
  - `RESTORE_FAILED`（替换或落盘后终检失败）
- **核心接口**：
  ```ts
  export interface RestoreProjectBackupOptions {
    readonly backupPath: string;
    readonly manifestPath?: string;
    readonly force?: boolean;
    readonly cwd?: string;
    readonly homeDir?: string;
  }

  export type RestorePreBackupKind = "consistent_snapshot" | "raw_quarantine";

  export interface RestoreProjectBackupResult {
    readonly restored: true;
    readonly dbPath: string;
    readonly backupPath: string;
    readonly manifestPath: string;
    readonly projectId: string;
    readonly slug: string;
    readonly schemaVersion: number;
    readonly scopeCount: number;
    readonly dbBytes: number;
    readonly dbSha256: string;
    readonly overwroteExisting: boolean;
    readonly preBackupKind?: RestorePreBackupKind;
    readonly preBackupPath?: string;
    readonly preBackupManifestPath?: string;
    readonly scopeCurrentlyBound: boolean;
  }
  ```
- **严格执行顺序（每一步失败必须 fail-closed，绝不半途污染原库）**：
  1. **输入安全与仓库绑定校验**：
     - 对 `backupPath`、`manifestPath`、`cwd`、`homeDir` 执行 `assertSafePathInput`（含密钥扫描与控制字符拦截；拒绝空串），验证 `cwd` 为已存在目录。
     - 调用 `resolveGitContext(cwd)` + `assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath)` + `readExistingManifest(git.worktreePath)`；缺少 `.agentcarry/project.toml` 时抛出 `RESTORE_REPO_NOT_INITIALIZED`（**严禁**凭备份 manifest 里的 `projectId` 向未绑定仓库盲写）。
  2. **备份完整性与归属验签**：
     - 调用 `verifyProjectBackup({ backupPath, manifestPath, cwd, homeDir, expectedProjectId: trackedManifest.manifest.projectId })`，确保 SHA-256、字节数、`dbFileName`、无 sidecar、`PRAGMA integrity_check === "ok"`、`projectId`/`slug`/`scopes` 全部一致。
     - 若 `verified.actualSchemaVersion > SCHEMA_VERSION`，抛出 `RESTORE_SCHEMA_TOO_NEW` 拒绝恢复。
  3. **目标路径安全与防自覆写**：
     - 计算目标路径 `targetDbPath = resolveProjectDbPath(trackedManifest.manifest.projectId, options.homeDir)`，并校验 `targetDir = dirname(targetDbPath)`：
       - `assertNoSymlinkPathPrefix(targetDbPath, canonicalAcHome)`；
       - `!isPathInsideAnyGitRepository(targetDir, canonicalAcHome)`；
       - **禁止自覆写**：若 `backupPath` 与 `targetDbPath` 规范路径一致、位于 `targetDir` 内部、或与已存在的 `targetDbPath` 共享 `(dev, ino)`，抛出 `BACKUP_UNSAFE_PATH`。
     - 检查目标路径与 sidecar（`state.db`, `state.db-wal`, `state.db-shm`, `state.db-journal`）：若任意一项经 `lstatSync` 为符号链接或非普通文件，立即抛出 `BACKUP_UNSAFE_PATH` 拒绝（绝不 `unlink` 符号链接或目录）。
  4. **防静默覆盖门禁**：
     - 检测 `targetDbPath` 或任意遗留 sidecar（`-wal`/`-shm`/`-journal`）是否存在：
       - 若任意一项存在且 `options.force !== true`：**立即抛出 `RESTORE_TARGET_EXISTS`**（零写入、零自动备份、零 sidecar 清理），错误信息明确告知需传 `--force`（且会先自动备份原库）。
  5. **Staging 拷贝与防 TOCTOU 二次验签（在触碰目标之前完成）**：
     - 确保 `targetDir` 目录链安全存在（仅对**新建**目录设置 `0o700`，绝不修改已存在用户目录权限）。
     - 在 `targetDir` **同目录**内创建独占临时文件 `.state.db.restore-<rand>.tmp`（`O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`, `0o600`），保证与 `state.db` 同文件系统以支持原子 `renameSync`。
     - 以 `O_RDONLY | O_NOFOLLOW` 打开 `verified.backupPath`（校验 `fstatSync(fd).isFile()`），流式拷贝到 staging fd 并**边拷贝边计算 SHA-256 与字节数**，`fchmodSync(0o600)` + `fsyncSync(fd)` 后关闭。
     - 严格比对拷贝字节数与 SHA-256 === `verified.manifest.dbBytes` / `verified.manifest.dbSha256`（彻底关闭验签与拷贝之间的 TOCTOU 窗口）；并对 staging 文件再跑一次 `inspectSqliteSnapshot(stagedPath)` + 确认无 sidecar。
  6. **活跃写锁探测 + 强制自动前置备份（仅当目标已存在且 `force === true`）**：
     - **活跃写锁探测**：若 `targetDbPath` 存在且可被 `DatabaseSync` 打开，使用 `busy_timeout = 200` 探测 `BEGIN EXCLUSIVE; ROLLBACK;` 并立即关闭连接；遇到 `SQLITE_BUSY` / locked 错误时抛出 `RESTORE_DB_BUSY`，提示先停止使用该项目的 `ac mcp` / `ac ui` / AI 宿主进程。
     - **强制前置备份**：
       - **主路径（完好活跃库）**：在 `<acHome>/backups/<project_id>/` 下生成唯一文件名 `pre-restore-<utcStamp>-<rand>.db`（加 `.manifest.json`），优先调用 `createProjectBackup({ cwd, homeDir, outPath: preBackupFilePath })`（注意：若原库虽然存在但当前 scope 未绑定，如损坏/新建 worktree 场景，直接对 `targetDbPath` 执行同规格 `sqliteBackup` + manifest 写出；统一记 `preBackupKind: "consistent_snapshot"`）。
       - **降级路径（仅限原 `state.db` 已损坏或仅有孤立 sidecar 导致 SQLite 快照失败，绝不吞掉路径/安全错误）**：流式拷贝原 `state.db` 及存在的常规 sidecar（`O_NOFOLLOW`, `0o600`, `fsync`）到 `<acHome>/backups/<project_id>/pre-restore-quarantine-<utcStamp>-<rand>/`（`0o700`）并写出含各文件 SHA-256、字节数与失败原因的 `quarantine.manifest.json`（`0o600`，`preBackupKind: "raw_quarantine"`）。
       - 若前置备份本身失败，抛出 `RESTORE_PREBACKUP_FAILED` 并立即中止（保留原 `state.db` 零改动）。
  7. **清理旧 sidecar + 原子替换 + 落盘后终检 + 失败回滚**：
     - 若原 `targetDbPath` 存在，先 `renameSync(targetDbPath, oldTempPath)`（同目录 `.state.db.pre-swap-<rand>`，用于异常回滚）。
     - 逐一复检并删除常规文件 sidecar（`state.db-wal` / `state.db-shm` / `state.db-journal`，再次 `lstatSync` 确认非 symlink 且为普通文件后 `unlinkSync`）。
     - 原子 `renameSync(stagedPath, targetDbPath)` + `chmodStrictPosix(targetDbPath, 0o600)` + POSIX 父目录 best-effort `fsync`。
     - **落盘后终检**：
       1. 确认 `targetDbPath` 旁无意外 sidecar；
       2. 对 `targetDbPath` 做流式 SHA-256 校验 === `verified.manifest.dbSha256`；
       3. 调用 `inspectSqliteSnapshot(targetDbPath)`（`PRAGMA integrity_check === "ok"` + `projectId` + `schemaVersion` + `scopeCount` 一致）；
       4. 在严格 `readOnly: true` 下探测当前 `(clone, worktree, ref)` 的 `scope_id` 是否已绑定（`scopeCurrentlyBound`），绝不开启 WAL 或改写恢复后的 `state.db`；
       5. 全部通过后删除 `oldTempPath`。
     - 任一终检或替换步骤抛错：若 `oldTempPath` 存在且 `targetDbPath` 异常，尽力 `renameSync(oldTempPath, targetDbPath)` 回滚；`finally` 清理遗留 `stagedPath`；保留前置备份供人工兜底。

#### 1.2 CLI 注册（`src/cli/commands/backup-command.ts` 或新增 `src/cli/commands/restore-command.ts` + `src/cli/index.ts`）
- 顶层命令：`ac restore <backup-file> [--manifest <path>] [--force] [--cwd <path>] [--home <path>] [--json]`
- 在 `src/cli/index.ts`：
  - `HELP_TEXT` 增加 `restore` 命令说明；
  - `runCli` 处理 `restore` 的 `--help`/参数校验错误（并提示异步入口，与 `backup` 一致）；
  - 进程入口分发 `cliArgs[0] === "restore"` 至 `runRestoreCliAsync`；
  - 导出 `parseRestoreCliArgs`、`runRestoreCliAsync`。
- 文本输出必须脱敏（`sanitizeTerminalInline` / `sanitizeCliErrorMessage`），清晰打印：
  - 目标 `dbPath`、`projectId`、`schemaVersion`、`scopeCount`、`SHA-256`；
  - 若触发了覆盖前置备份，打印 `Pre-backup (<kind>): <path>`；
  - 若 `scopeCurrentlyBound === false`（新机/新克隆 Scenario B），明确打印提示：`Next step: run "ac init" to bind this clone/worktree scope, then run "ac prime --changed".`；若为 `true`（同机同仓 Scenario A），提示运行 `ac doctor --json` / `ac prime --changed`。

---

### 2. `ac setup` 落盘路径透明化（`src/adapters/setup.ts` + `src/cli/commands/setup-command.ts`）

#### 2.1 只读 Git 追踪/忽略判定与动作元数据（`src/adapters/setup.ts`）
- 在 `SetupPlanAction` 新增必填字段（并在 `sanitizeSetupInspectForJson` 中原样保留）：
  - `readonly pathVisibility: "git-tracked" | "local-only";`
  - `readonly uninstallNote: string;`
- 在 `SetupApplyActionOutcome` 新增可选字段（供 `--apply` 文本与 `--json` 输出）：
  - `readonly pathVisibility?: "git-tracked" | "local-only";`
  - `readonly uninstallNote?: string;`
- **精确且保守的 `pathVisibility` 判定规则（严格只读、零写盘）**：
  - 仓库外路径（`scope === "user_skill"`、`scope === "global_host"`、以及仓库外 `manual` 路径如 `~/.codex/...`、`~/.omp/...`、`~/.hermes/...`、`~/.openclaw/...`）：固定为 **`"local-only"`**。
  - 仓库内路径（`scope === "repo"` 及仓内 `manual` 如 `.gemini/settings.json`）：
    - 当 `repoRoot` 存在时，批量通过只读 `git` 探测（`spawnSync("git", ["-c", "core.fsmonitor=false", ...], { cwd: repoRoot, shell: false, timeout: 3000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", LANG: "C" } })`）：
      1. `git ls-files -z -- <relPaths...>` 命中的路径（已被索引追踪）→ **`"git-tracked"`**；
      2. 否则 `git check-ignore -z --stdin` 命中的路径（被 `.gitignore` 或 `.git/info/exclude` 忽略）→ **`"local-only"`**；
      3. 未命中或 git 探测失败/超时/非 Git 目录 → 保守回退 **`"git-tracked"`**（绝不误标 `"local-only"` 误导用户提交）。
- **准确的可逆卸载说明（`uninstallNote`）**：
  - `init_repo`：`"Preserved by 'ac setup --uninstall' (keeps project identity and local SQLite state; remove .agentcarry/project.toml manually only to detach)."`
  - `write_agents_bridge` / `merge_agents_bridge` / `write_claude_hook` / `merge_claude_hook` / `write_cursor_mcp` / `merge_cursor_mcp` / `write_cursor_rules` / `write_gemini_mcp` / `merge_gemini_mcp`：`"Reversible via 'ac setup --uninstall' (surgical removal only; pre-change backup saved under ~/.agentcarry/backups/setup/)."`
  - `install_shared_skill`：`"User-home file outside Git; remove ~/.agents/skills/agentcarry/SKILL.md manually to uninstall."`
  - `register_native_global_mcp`：`"Reversible via 'ac setup --uninstall --global' (interactive TTY required; pre-change backup saved)."`
  - `manual_host_config`：`"Manual host configuration (never auto-edited by ac setup)."`

#### 2.2 输出透明化（`src/cli/commands/setup-command.ts`）
- `formatInspectText`：每条 action 行显式打印 `[git-tracked]` 或 `[local-only]` 标签、完整路径 `targetPath`、以及紧随其后的 `uninstall:` 说明（或按行缩进展示，确保人类与测试正则均清晰可读）。
- **`ac setup --apply` 落盘前清单（非 `--json`）**：
  - 在真正调用 `applySetup` 写盘**之前**，先基于预检计划向 stdout 打印将要变更的完整目标路径清单（标注 `[git-tracked]` / `[local-only]` 及可逆卸载说明），再执行 `applySetup` 并打印 Apply Summary（含可逆提示 `Undo repo changes: ac setup --uninstall`）。
  - `--json` 模式下 stdout 必须保持单一合法 JSON，不混入纯文本；`inspect.actions` 与 `outcomes` 中完整包含 `pathVisibility` 与 `uninstallNote`。

---

### 3. 共享 Skill 边界加固：交互 `[Y/n]` + 非交互 fail-closed（`src/adapters/setup.ts` + `src/cli/commands/setup-command.ts`）

#### 3.1 SDK 层 fail-closed 门禁（`src/adapters/setup.ts`）
- 在 `SetupOptions` 新增显式布尔授权项：
  ```ts
  /**
   * Explicit authorization required before `applySetup` writes the user-level shared Skill
   * (`~/.agents/skills/agentcarry/SKILL.md`). Defaults to false (fail-closed for non-interactive/SDK callers).
   */
  readonly skillWriteApproved?: boolean;
  ```
- 在 `applySetup` 执行 `action.scope === "user_skill"` 且 `action.status === "ready_to_apply"` 时：
  - 若 `options.skillWriteApproved !== true`：**绝不写入用户目录**！计入 `manualCount += 1`，写入 outcome：
    - `outcome: "manual_required"`
    - `detail: "Skipped user-level shared Skill in non-interactive/unapproved mode ([local-only] path outside repo); run interactively or pass --with-skill to install."`
    - `manualCommand: "ac setup --apply --with-skill"`
  - 若 `options.skillWriteApproved === true`：沿用现有 `publishFileExclusiveUnderRoot` 安全独占写入（仍拒绝 symlink，不覆盖已存在的自定义 `SKILL.md`）。

#### 3.2 CLI 参数与交互/非交互行为矩阵（`src/cli/commands/setup-command.ts`）
- 新增 `--with-skill` 布尔参数（更新 `SETUP_HELP`）。
- 校验互斥：`--with-skill` 与 `--no-skill` 同时传入时报错返回退出码 `2`。
- 行为矩阵（严格闭环）：
  1. **非交互 / `--json` 调用 `ac setup --apply`（未传 `--with-skill`）**：
     - `skillWriteApproved` 为 `false`；**严格 fail-closed，零写用户目录**（仓库内 `ready_to_apply` 动作正常安全落盘，`shared-skill` 输出 `manual_required` 并提示 `--with-skill`）。
  2. **非交互 / `--json` 调用 `ac setup --apply --with-skill`**：
     - 用户显式授权，`skillWriteApproved: true`，安全写入 `~/.agents/skills/agentcarry/SKILL.md`。
  3. **非交互调用 `ac setup --apply --global`（无论是否带 `--with-skill`）**：
     - 沿用现有严格 fail-closed：全局确认因非 TTY 拒绝，直接返回退出码 `1`，**零写入**（既不写全局宿主，也不写用户 Skill 或仓库文件）。
  4. **交互 TTY 调用 `ac setup --apply`（未传 `--with-skill`、未传 `--no-skill`、无 `--json`）**：
     - 先运行预检 `preview = inspectSetup(...)` 锁定 `approvedPlan`（防 TOCTOU）；
     - 落盘前展示将要写入的完整路径清单（带 `[git-tracked]` / `[local-only]` 标签与可逆卸载说明）；
     - 若 `preview.actions` 中 `shared-skill` 为 `ready_to_apply`：
       - 预览其 `[local-only]` 完整路径，调用 `readInteractiveTtyLine` 询问 `[Y/n]`：
         - `answer === null`（非 TTY/打开 `/dev/tty` 失败）→ **fail-closed (`false`)**；
         - `answer === ""`（空回车）或 `/^(y|yes)$/i.test(answer)` → `skillWriteApproved = true`；
         - 其他任意输入（如 `n`/`no`）→ `skillWriteApproved = false`（跳过共享 Skill，继续执行其余仓库动作）。
     - 调用 `applySetup({ ...setupOptions, approvedPlan: preview, skillWriteApproved })`。
  5. **交互 TTY 调用裸 `ac setup`（无 `--apply`、无 `--json`）**：
     - 预览完整计划（含 `[git-tracked]` / `[local-only]` 标签与可逆卸载说明）。
     - 若 `readyActions` 仅包含 `shared-skill`（且未传 `--with-skill`/`--no-skill`）：
       - 仅需一次 `[Y/n]` 询问共享 Skill；确认则 `applySetup({ ..., approvedPlan: preview, skillWriteApproved: true })`，拒绝则取消退出 `0`（零写入）。
     - 若 `readyActions` 包含仓库/全局动作：
       - 保持总计划确认 `[y/N]`（默认 N = 零写入退出 `0`）；用户确认 `y` 后，若 `shared-skill` 为 `ready_to_apply` 且未传 `--with-skill`/`--no-skill`，再针对共享 Skill 询问 `[Y/n]`（若用户已传 `--with-skill` 则直接 `skillWriteApproved = true`），最后用锁定的 `approvedPlan: preview` 执行 `applySetup`。
  6. **交互 TTY 调用 `ac setup --apply --global`**：
     - 保持现有 `confirmHumanApproval` 强确认门禁，并在 `details` 中包含将写入的共享 Skill 路径（若有且未传 `--no-skill`）；确认后按用户是否显式 `--with-skill` 或在 `[Y/n]` 中同意来设置 `skillWriteApproved`（若未传 `--with-skill`/`--no-skill` 且 `shared-skill` 待安装，可直接在确认中涵盖或在确认前询问 `[Y/n]`，确保用户明确知晓并同意写用户目录）。

---

## 三、既有测试同步与必补新测试（DoD）

1. **同步更新既有单测**：
   - `test/setup.test.ts`：更新直接调用 `applySetup(...)` 的用例，明确覆盖 SDK 默认 fail-closed（不传 `skillWriteApproved` 时零写用户目录）以及显式 `skillWriteApproved: true` 时安全幂等写入。
   - 检查 `test/v151-setup-auto-native.test.ts` 与 `test/v151-backup.test.ts` 保持 100% 绿灯。
2. **新增 `test/v160-m3-restore-and-setup-transparency.test.ts`**，必须覆盖以下全部场景（全部使用隔离临时目录与 `homeDir`，零触碰真实主目录）：
   - **`ac restore` 完整闭环与负面防御**：
     1. **篡改拒绝**：修改备份 `.db` 1 字节或修改 `.manifest.json` 摘要 → `ac restore` 非 0 退出（`BACKUP_SHA256_MISMATCH` / `BACKUP_MANIFEST_INVALID`），目标活跃库逐字节未变；
     2. **跨项目拒绝**：用项目 A 的合法备份在项目 B 仓库运行 `ac restore` → 拒绝（`BACKUP_PROJECT_MISMATCH`），项目 B 库未变；未初始化仓库（无 `project.toml`）运行 `ac restore` → 拒绝（`RESTORE_REPO_NOT_INITIALIZED`）；
     3. **拒绝静默覆盖活跃库**：目标 `state.db` 已存在时运行 `ac restore <backup>`（无 `--force`）→ 返回非 0（`RESTORE_TARGET_EXISTS`），原库与计数未变、且不产生冗余备份；
     4. **Scenario A（同机同仓 `--force` 覆盖恢复）**：备份 → 变更数据（新增任务/记忆/WAL 写入）→ `ac restore <backup> --force` → 自动生成 `pre-restore` 一致快照备份且该前置备份可通过 `ac backup verify` 验签；恢复后任务/记忆/handsoff 计数、内容与 `staticPrefixSha256` 完全回滚到备份点；旧 `-wal`/`-shm` 已清空且恢复库 SHA-256 与备份一致、`scopeCurrentlyBound === true`；
     5. **损坏库恢复（raw quarantine 降级）**：将现有 `state.db` 截断/写入乱码 + 遗留伪造 `-wal` → `ac restore <backup> --force` → 自动走 `raw_quarantine` 隔离保存损坏文件与 `quarantine.manifest.json`，并成功恢复干净库通过 `PRAGMA integrity_check`；
     6. **Scenario B（新克隆冷恢复）**：新克隆同一仓库（已有 `.agentcarry/project.toml`、无 `state.db`）→ 无需 `--force` 直接 `ac restore <backup>` 成功，`scopeCurrentlyBound === false` 且提示 `ac init`；运行 `ac init` 后生成新 `scope_id`、保留共享 L1 规则与审计事件、不串扰旧 scope；
     7. **安全红线**：
        - 目标路径或 `-wal` sidecar 为 symlink → 拒绝（`BACKUP_UNSAFE_PATH`），symlink 目标文件未被删除或改写；
        - 自覆写（`backupPath === targetDbPath`）→ 拒绝；
        - 未来版本库（`schemaVersion = SCHEMA_VERSION + 1` 且重签合法 manifest）→ 拒绝（`RESTORE_SCHEMA_TOO_NEW`）；
        - 活跃写锁占用（另一连接持有 `BEGIN EXCLUSIVE`）→ 拒绝（`RESTORE_DB_BUSY`），原库未损；
        - 路径含疑似密钥或控制字符 → 拦截且 stderr/stdout 不回显明文密钥。
   - **`ac setup` 路径透明化与共享 Skill 边界**：
     1. **路径标签准确性**：
        - 普通仓库下 `AGENTS.md`、`.agentcarry/project.toml`、`.cursor/mcp.json` 标注 `[git-tracked]`；
        - 将 `.claude/settings.local.json` 加入 `.gitignore`（或 `.git/info/exclude`）后，其标注自动变为 `[local-only]`；
        - `~/.agents/skills/agentcarry/SKILL.md` 及全局宿主配置始终标注 `[local-only]`；
        - `ac setup`（只读）、`ac setup --apply`（落盘前文本）与 `--json` 均包含完整路径、`pathVisibility` 与可逆卸载说明（`uninstallNote`）。
     2. **非交互 fail-closed 零写用户目录**：
        - 非交互 `ac setup --apply`（及 `--json`）未传 `--with-skill` 时：仓库内配置正常落盘，用户目录 `~/.agents/skills/agentcarry/SKILL.md` **绝对不被创建**（outcome 为 `manual_required`）；
        - 非交互 `ac setup --apply --with-skill`：成功创建 `~/.agents/skills/agentcarry/SKILL.md`（若已存在自定义文件仍拒绝覆写）；
        - `--with-skill --no-skill` 组合返回退出码 `2`。
     3. **交互 TTY `[Y/n]` 确认**：
        - 交互 TTY `ac setup --apply`：模拟输入 `""`（空回车）或 `"y"` → 安装共享 Skill；模拟输入 `"n"` → 跳过共享 Skill（零写用户目录）且仍正常落盘仓库文件；
        - 交互 TTY 裸 `ac setup`：总提示默认空回车取消（零写仓库与用户目录）；总提示输入 `"y"` + Skill 提示输入 `"n"` → 仅写仓库不写用户目录；输入 `"y"` + `""` → 同时安装共享 Skill。

3. **全量本地验证必须全绿**：
   ```bash
   npm run build && npm run typecheck && npm test && npm run evals && npm run test:eval-gates
   ```
   确认：`staticPrefixSha256` 100% 稳定、`ac prime` 零写盘、MCP 工具数仍为 7、`release-hygiene.test.ts` 全绿、`git diff --check` 零告警。

---

## 四、交回主脑复核时的交付物
完成后请输出：
1. 修改/新增文件清单与关键设计说明（尤其标注 `ac restore` 原子替换/回滚链、损坏库 quarantine 降级、`git check-ignore` 探测与 Skill 门禁细节）；
2. 上述全量验证命令的脱敏实测结果（单测总数/通过数、evals、eval-gates）；
3. 已知边界或需要主脑/双盲审计重点关注的边缘场景。
