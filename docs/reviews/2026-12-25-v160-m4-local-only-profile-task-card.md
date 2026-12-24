# 实施任务卡：v1.6.0 M4 零污染本地接入（`ac init --local-only` + `ac setup --apply --profile minimal|repo`）

- **日期**：2026-12-25
- **前置基线**：`M0`（`fb5677a`）、`M1`（`0922a79`，Schema v9）、`M2`（`e11fc47`，Schema v10）、`M3`（`b00181b`，极简安全 `ac restore` + `ac setup` 路径透明化 + 共享 Skill 边界）已完工并签核（`npm test` 231/231、`evals` 6/6、`eval-gates` 11/11 + 10/10）。
- **关联决策卡**：`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（决策 3：部署边界与仓库零污染；执行顺序 M4）。
- **严禁事项**：
  - 严禁引入新生产依赖（保持仅 `@modelcontextprotocol/sdk`）；
  - 严禁新增或修改 SQLite Schema 版本（M4 保持 Schema v10，零迁移）；
  - 严禁破坏 `staticPrefixSha256`、`ALLOWED_MANIFEST_KEYS` 或 MCP 7 工具上限（M4 为 CLI/SDK 能力，不新增 MCP 工具）；
  - 严禁任何子进程调用使用 `shell: true` 或拼接 Shell 命令字符串；
  - 严禁在 `ac prime` / `ac setup` 只读探查路径写入任何文件或 SQLite；
  - 严禁在 `.git/info/exclude` 写入过程中覆盖/丢失用户既有规则、绕过软链逃逸检查，或对已追踪文件静默执行 `git rm --cached`。

---

## 一、目标与核心交付

面向已有团队/存量仓库（brownfield）提供「零仓库污染」可选接入路径，在不违背 `DEC-02`/`DEC-04`/`DEC-06` 的前提下交付两项收尾能力：

1. **`ac init --local-only`**：
   - 将受管的 `/.agentcarry/` 忽略块安全写入 `<commonGitDir>/info/exclude`（兼容主仓库与 `git worktree` 派生工作树），再初始化 `.agentcarry/project.toml` 并绑定当前作用域；
   - 已有干净仓库执行 `ac init --local-only` 后，`git status --porcelain` 保持完全为空，且 `ac prime` / `ac handoff` / `ac task` / `ac verify`（含 `--isolated-worktree`）/ `ac task done` / `ac export-index` / `ac doctor` / `ac backup` / `ac restore` 全链路正常通过；
   - 若 `.agentcarry/` 下文件已被 Git 追踪或暂存，或被仓库 `.gitignore` 的反向规则（如 `!/.agentcarry/project.toml`）覆盖，必须确定性 **fail-closed** 拒绝并给出清晰指引，绝不静默退化或谎报成功。
2. **`ac setup [--apply] --profile minimal|repo`**：
   - 显式分层部署配置：`repo`（默认，100% 保持现有行为）与 `minimal`（最小零污染模式）；
   - `--profile minimal` 仅规划/执行 `init-repo`（以 `localOnly: true` 写 `.git/info/exclude`）+ 可选用户级共享 Skill（严守 M3 fail-closed 规则：非交互默认跳过，须 `--with-skill` 或交互 TTY `[Y/n]`）+ 可选 `--global`（仅显式传入 `--global` 且过交互 TTY 确认），**跳过全部仓内托管/桥接文件**（`AGENTS.md`、`.claude/settings.local.json`、`.cursor/*`、`.gemini/settings.json`）；
   - 执行 `ac setup --apply --profile minimal` 后，`git status --porcelain` 保持为空，且所有只读预览 / `--apply` / `--json` / `approvedPlan` 均严格绑定 `profile` 防漂移。

---

## 二、精确架构与代码改动清单

### 1. `ac init --local-only`（`src/core/scope/local-exclude.ts` + `src/core/scope/init.ts` + `src/cli/commands/core-commands.ts`）

#### 1.1 受管 `.git/info/exclude` 模块（新增 `src/core/scope/local-exclude.ts`，经 `src/core/index.ts` 导出）
- **常量与错误类型**：
  - `LOCAL_ONLY_EXCLUDE_START_MARKER = "# agentcarry:local-only:start"`
  - `LOCAL_ONLY_EXCLUDE_END_MARKER = "# agentcarry:local-only:end"`
  - `LOCAL_ONLY_EXCLUDE_PATTERN = "/.agentcarry/"`
  - `MAX_GIT_EXCLUDE_BYTES = 512 * 1024`
  - `LocalOnlyExcludeError`（带稳定错误码 `LOCAL_ONLY_TRACKED_CONFLICT` | `LOCAL_ONLY_EXCLUDE_OVERRIDDEN` | `LOCAL_ONLY_EXCLUDE_UNSAFE` | `LOCAL_ONLY_GIT_PROBE_FAILED`）
- **只读探测函数 `inspectLocalOnlyGitState(worktreePath: string)`**：
  - 使用 `buildSanitizedGitEnv()`、`shell: false`、`-c core.fsmonitor=false`、`timeout: 5000`：
    1. `git ls-files -z -- .agentcarry`：返回当前工作树索引中已追踪/暂存的 `.agentcarry` 路径列表 `trackedPaths`；若 git 探针失败抛 `LOCAL_ONLY_GIT_PROBE_FAILED`。
    2. `git check-ignore --no-index -z --stdin`（输入 `.agentcarry/project.toml\0.agentcarry/PROJECT_INDEX.md\0`）：检查两个核心路径是否均已被 Git 忽略（`ignoredByGit: boolean`；注意 `status === 0 || status === 1` 为正常退出码，其余视为探测失败）。
- **安全写入函数 `ensureLocalOnlyGitExclude(git: ResolvedGitContext)`**：
  1. 先执行 `inspectLocalOnlyGitState(git.worktreePath)`：
     - 若 `trackedPaths.length > 0`：立即抛出 `LocalOnlyExcludeError("LOCAL_ONLY_TRACKED_CONFLICT", ...)`（零写入），提示用户若确实希望切换为本地模式需自行执行 `git rm --cached`。
     - 若 `ignoredByGit === true`：直接幂等返回 `{ excludePath: join(git.commonGitDir, "info", "exclude"), updated: false, alreadyIgnored: true }`（零写入）。
  2. 目标路径严格限定在 `authorizedRootPath: git.commonGitDir`、`relativeTarget: "info/exclude"`（支持普通仓与 linked worktree）：
     - 若文件不存在：使用 `publishFileExclusiveUnderRoot` 原子创建（`fileMode: 0o644, dirMode: 0o755`），遇 `EEXIST` 时回退重读并走更新分支；
     - 若文件已存在：使用 `readSmallRegularBytesUnderRoot(git.commonGitDir, "info/exclude", MAX_GIT_EXCLUDE_BYTES, { allowEmpty: true })` 读取并拒绝 NUL 字节/非普通文件/软链逃逸；
       - 若文件已含 `LOCAL_ONLY_EXCLUDE_START_MARKER` 但上一步 `ignoredByGit === false`（说明后续反向规则或 `.gitignore` 覆盖了忽略）：拒绝重复追加并抛出 `LOCAL_ONLY_EXCLUDE_OVERRIDDEN`；
       - 否则保留原有内容、检测原有换行风格（`\r\n` vs `\n`）、在缺失末尾换行时先补齐换行，追加受管块并用 `replaceExistingFileUnderRoot`（绑定 `dev/ino/contentSha256` 防并发覆盖）原子替换。
  3. **写后确定性终检**：再次调用 `inspectLocalOnlyGitState(git.worktreePath)`：
     - 若 `ignoredByGit !== true`（例如仓库 `.gitignore` 存在 `!/.agentcarry/project.toml` 反向放行规则）：立即尽力回滚刚刚写入的 `.git/info/exclude`（新建则安全删除，修改则按快照还原）并抛出 `LocalOnlyExcludeError("LOCAL_ONLY_EXCLUDE_OVERRIDDEN", ...)`，绝不静默声称 `--local-only` 已生效。

#### 1.2 `initProject` 扩展（`src/core/scope/init.ts`）
- `InitProjectOptions` 新增：`readonly localOnly?: boolean;`
- `InitProjectResult` 新增可选字段（仅 `localOnly === true` 时赋值，或明确标注）：
  - `readonly localOnly?: boolean;`
  - `readonly gitExcludePath?: string;`
  - `readonly gitExcludeUpdated?: boolean;`
- 执行顺序（当 `options.localOnly === true`）：
  1. 完成 `resolveGitContext(cwd)` 与 `assertNoNestedManifestAmbiguity(...)`；
  2. 先做 `.agentcarry/project.toml` 存在性与安全预检（`readExistingManifest`），再调用 `ensureLocalOnlyGitExclude(git)`——确保在创建 `.agentcarry/project.toml` 之前 `.git/info/exclude` 已生效，若冲突或软链异常则不会在工作树残留未追踪 `.agentcarry/project.toml`；
  3. 再执行原有的 `createManifestExclusive`、`ensureLocalInstanceIdentity` 与 SQLite 注册事务。

#### 1.3 CLI 入口（`src/cli/commands/core-commands.ts`）
- `ac init` 新增布尔选项 `--local-only`（默认 `false`），更新 `INIT_HELP_TEXT`。
- 文本输出在启用 `--local-only` 时追加一行：`Local-only: enabled (updated|already ignored; exclude=<gitExcludePath>)`（经脱敏处理）；`--json` 原样输出 `localOnly`、`gitExcludePath`、`gitExcludeUpdated`。
- 密钥前置扫描：`--cwd`、`--home`、`--slug` 如含高置信密钥模式，先阻断（exit 2）不回显原文。

---

### 2. `ac setup --apply --profile minimal|repo`（`src/adapters/setup.ts` + `src/adapters/index.ts` + `src/cli/commands/setup-command.ts`）

#### 2.1 Profile 契约与校验（`src/adapters/setup.ts`）
- 导出常量与类型：
  - `export const SUPPORTED_SETUP_PROFILES = ["minimal", "repo"] as const;`
  - `export type SetupProfile = (typeof SUPPORTED_SETUP_PROFILES)[number];`
  - `export function validateSetupProfile(raw?: string): SetupProfile`（`undefined` 默认 `"repo"`；非法值抛明确错误）。
- `SetupOptions` 新增：`readonly profile?: SetupProfile;`
- `SetupInspectResult` 新增：`readonly profile: SetupProfile;`；`planBinding` 新增：`readonly profile: SetupProfile;`
- `SetupPlanAction` 新增内部字段（`sanitizeSetupInspectForJson` 必须剥离，不泄露到 JSON）：`readonly localOnlyInit?: boolean;`
- `sanitizeSetupInspectForJson` 输出保留 `profile: inspect.profile`。

#### 2.2 `inspectSetup` 与 `applySetup` 行为矩阵
- **`profile === "repo"`（默认）**：100% 保持既有行为。
- **`profile === "minimal"`**：
  1. `init-repo`（`includeInit === true`）：
     - 非 Git 仓 → `blocked`；
     - 调用只读 `inspectLocalOnlyGitState(repository.repoRoot)`：
       - 若 `trackedPaths.length > 0` → `status: "blocked"`（`pathVisibility: "git-tracked"`），明确提示 `.agentcarry/` 已被 Git 追踪，无法走 `--profile minimal`（须自行 `git rm --cached` 或改用 `--profile repo`）；
       - 若 `repository.initialized && repository.scopeBound && ignoredByGit` → `status: "already_configured"`（`localOnlyInit: true`，`pathVisibility: "local-only"`）；
       - 否则 → `status: "ready_to_apply"`（`localOnlyInit: true`，`pathVisibility: "local-only"`，`manualCommand: "ac init --local-only"`）。
  2. **仓内宿主与桥接文件**：全部跳过，不生成 `repo-agents-bridge`、`host-claude-hook`、`host-cursor-mcp`、`host-cursor-rules`、`host-gemini-mcp` 等任何仓内配置动作。
  3. **用户级共享 Skill（`includeSkill`）**：保持 M3 语义不变（只读预览标 `[local-only]`；非交互/SDK 默认 `skillWriteApproved !== true` 时 fail-closed 跳过，须 `--with-skill` 或交互 TTY `[Y/n]`）。
  4. **全局宿主 MCP（`includeGlobal` / `probeGlobalHosts`）**：仅在显式开启 `includeGlobal` / `probeGlobalHosts` 时探测与规划；未传 `--global` 时不输出多余的 `manual_host_config` 噪音项。
  5. **`approvedPlan` 防漂移绑定**：`applySetup` 严格校验 `binding.profile === profile`，阻断 `minimal` 预览被冒用为 `repo` 执行（及反向漂移）。
  6. **`applySetup` 执行 `init_repo`**：当 `action.localOnlyInit === true || inspect.profile === "minimal"` 时调用 `initProject({ ..., localOnly: true })`。

#### 2.3 CLI 参数与交互保护（`src/cli/commands/setup-command.ts`）
- 新增选项 `--profile <minimal|repo>`，更新 `SETUP_HELP`。
- 校验顺序：先对 `--profile` 做密钥扫描与非空检查，再校验是否为 `minimal` 或 `repo`（非法值脱敏报错并返回 exit `2`）。
- 禁止 `--profile` 与 `--uninstall` 联用（返回 exit `2`）。
- 交互 TTY 下无 `--apply` 的裸 `ac setup --profile minimal`：若用户未显式传 `--global`，保持 `includeGlobal: false, probeGlobalHosts: false`，绝不擅自探测或修改全局宿主配置。
- `formatInspectText` 显式展示 `Profile: minimal|repo`，并在 Next step 中带出匹配当前 profile 的命令建议。

---

## 三、验证与验收标准（DoD）

1. **新增专项单测 `test/v160-m4-local-only-and-profile.test.ts`**，覆盖：
   - `ac init --local-only`（SDK + CLI + `--json`）：干净已有仓初始化后 `git status --porcelain` 为空；`.git/info/exclude` 保留原有规则（含无尾换行/CRLF/空文件）；重复执行幂等不重复写块；
   - 核心全链路在 `--local-only` 仓全通：`ac prime --changed`（`staticPrefixSha256` 稳定）、`ac handoff save/show`、`ac task add/claim`、`ac verify`（含验后改代码与篡改 `.agentcarry/project.toml` 均正确失效！）、`ac verify --isolated-worktree`、`ac task done`、`ac export-index`（导出后 `git status --porcelain` 仍为空）、`ac doctor --strict`（0 errors/0 warnings）、`ac backup` + `ac restore`；
   - Linked `git worktree` 中执行 `ac init --local-only` 正确写入 `<commonGitDir>/info/exclude` 且 `git status --porcelain` 为空；
   - 负面安全测试：已追踪 `.agentcarry/project.toml` 报 `LOCAL_ONLY_TRACKED_CONFLICT` 且零副作用；`.gitignore` 含 `!/.agentcarry/project.toml` 报 `LOCAL_ONLY_EXCLUDE_OVERRIDDEN` 并回滚 `.git/info/exclude`；`.git/info` 或 `.git/info/exclude` 为软链逃逸时被拦截；含 NUL 字节或超大 `.git/info/exclude` 被拒绝；
   - `ac setup --profile minimal` 与 `--profile repo`（只读 / `--apply` / `--json` / 交互 TTY）：
     - `--profile minimal` 落盘后 `git status --porcelain` 为空，零 `AGENTS.md`/`.claude`/`.cursor`/`.gemini` 文件创建，非交互零写用户 Skill（`--with-skill` 时才写）；
     - 重复执行 `ac setup --apply --profile minimal` 幂等（`appliedCount === 0`）；
     - 已追踪 `.agentcarry/project.toml` 仓执行 `--profile minimal` fail-closed `blocked`；
     - `--profile repo` 保持与无 `--profile` 行为一致；
     - `approvedPlan` 跨 profile 篡改触发 `APPROVED_PLAN_MISMATCH`；
     - 非法 `--profile`、含密钥 `--profile`、`--profile` + `--uninstall` 均返回 exit 2 且无密钥回显。
2. **全量确定性检查**：
   - `npm run build`
   - `npm run typecheck`
   - `npm test`（全部测试全绿）
   - `npm run evals`（6/6 PASS，`staticPrefixSha256` 逐字节稳定）
   - `npm run test:eval-gates`（11/11 + 10/10 PASS）
3. **独立代码审计收口**：完成实现后，由独立只读评审检查全量 diff、安全不变量与边界条件，清零所有 High/Medium 缺陷。
