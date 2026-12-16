# 阶段代码审计任务卡：`v1.5.1` 最小安全网（`ac backup`）与 1 命令全自动安全初始化（`ac setup` A1+A2）（Codex / GLM 通用）

> **使用说明**：请将本文件（`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md`）分别派发给 **Codex** 与 **GLM**（按需可加 DeepSeek）执行**独立双盲、严格只读**的代码复核，回收报告归档至第 2–4 节并收敛修复后，再执行本地提交与本机升级（遵循 `PROC-01`）。
> **措辞与安全纪律**：全程中性工程表述、严禁含本机用户名或绝对路径；评审期间**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push` / 全局安装或写入宿主配置。

---

## 0. 本阶段检测范围

- **阶段名称**：`v1.5.1` P0 状态备份安全网（`ac backup` / `ac backup verify`）+ 1 命令安全初始化与多宿主原生 CLI 适配（`ac setup` A1+A2）+ `ac doctor` 降噪修正
- **设计依据**：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §6（三方交叉裁决锁定方案）
- **代码与测试范围（基线 `afbaaa0..WORKING_TREE`，共 14 个变更/新增文件，未提交）**：
  - **Step 1（`ac backup` + `ac backup verify`）**：
    - 新增：`src/core/backup/backup.ts`
    - 新增：`src/cli/commands/backup-command.ts`
    - 修改：`src/core/index.ts`、`src/cli/index.ts`
    - 新增单测：`test/v151-backup.test.ts`
  - **Step 2（`ac setup` A1+A2 + `doctor` 降噪）**：
    - 新增：`src/adapters/setup-merge.ts`
    - 新增：`src/adapters/host-native-mcp.ts`
    - 修改：`src/adapters/setup.ts`、`src/adapters/index.ts`、`src/cli/commands/setup-command.ts`、`src/cli/shared.ts`、`src/core/doctor/doctor.ts`
    - 修改/新增单测：`test/setup.test.ts`、`test/v151-setup-auto-native.test.ts`
- **已通过的本地基线验证（可供评审复现核对）**：
  - `npm run typecheck` → exit 0
  - `npm test` → **138/138 PASS**（18 suites，0 fail，0 skipped）
  - `npm run evals` → **6/6 PASS**（`CACHE_PREFIX_STABILITY` 100%）
  - `node evals/agent-bench/self-test.mjs` → **ALL 11/11 CHECKS PASSED**
  - `node dist/cli/index.js prime --changed --json` → `staticPrefixSha256` = `37f672f98be3978fe5dea8bf0726c6dbd9df90dff47c05ecd78b716a5d8040e9`（逐字节不变）
  - `node dist/cli/index.js doctor` → `OK`（`errors=0, warnings=0, info=0`）
  - 红线零变动：`git diff afbaaa0 --name-only src/core/db/migrations.ts src/core/scope/manifest.ts package.json package-lock.json` 为空；MCP 工具数保持 7 个不变；`git diff --check` exit 0；`src/` 与 `test/` 零本机路径。
- **本阶段 5 项重点追问（请逐一实查源码 `file:line`）**：
  1. **`ac backup` 并发、隔离与校验边界（`src/core/backup/backup.ts`）**：
     - `node:sqlite` `backup()` 遇高并发写锁/超时时的错误处理与资源清理是否完备？
     - 将 staging 快照改 `PRAGMA journal_mode = DELETE;` 再 `linkSync` 发布时，在跨平台、已有目标竞争、中途失败清理与权限（`0700`/`0600`）上是否有漏洞？
     - `isPathInsideAnyGitWorktree`、`assertNoSymlinkPrefix`、`findNearestExistingDirectory` 是否存在漏拦情况（如相对路径、嵌套/linked worktree、根路径、`--out` 含控制字符/密钥回显）？
     - `verifyProjectBackup` 对篡改 manifest、空库、跨 `project_id`、伪造 `schemaVersion` 或非定期文件是否 100% fail-closed？
  2. **无损合入、词法校验与安全卸载（`src/adapters/setup-merge.ts`）**：
     - `parseStrictJsonObjectNoDuplicates` 对转义字符（`\"`、`\\`、`\uXXXX`）、嵌套重复键、注释（`//`/`/*`）、尾逗号、非法数值与原型键（`__proto__`/`constructor`/`prototype`）是否存在漏检或误拒？
     - `inspectAgentsMdMerge` / `inspectAgentsMdUninstall` 在代码块/注释内出现伪标记、legacy 无标记旧桥接、CRLF 保留、以及用户安装后修改自身内容时是否保证零破坏？
     - `replaceFileSafelyWithBackup` 与 `recordSetupBackupFile` 是否严格保留原文件 `fileMode`（含受 `umask` 影响检查）、执行 CAS `(dev,ino,sha256)` 校验、且绝不在仓库内留下 `.bak`/`.tmp` 或泄露原文件密钥？
  3. **全局宿主原生 CLI 适配与参数安全（`src/adapters/host-native-mcp.ts`）**：
     - 4 宿主（`codex` / `opencode` / `agy` / `pi`）的 `add`/`list`/`remove` 命令参数与冲突预检（`inspectJsonMcpList` / `inspectTextMcpList` / `probeConfigFileFallback`）是否存在假阳性/假阴性或同名自定义条目误覆写？
     - `--command <cmd>` 传入异常值（如带空白、`-` 前缀选项如 `--url`、控制字符、路径或密钥）时，传入原生 CLI 或写进 JSON 配置是否存在参数混淆、静默失配或密钥回显？
     - `opencode` 无 `mcp remove` 时退回改 `~/.config/opencode/opencode.json` 的路径安全（含软链/父目录/权限保留/非严格 JSON 降级）是否严密？
  4. **交互门禁、计划漂移与半失败行为（`src/adapters/setup.ts`、`src/cli/commands/setup-command.ts`、`src/cli/shared.ts`）**：
     - 裸 `ac setup`（TTY 一步 `[y/N]`）、`--apply --global` 与 `--uninstall --global` 的非 TTY 拒绝门禁是否存在绕过路径？预览后重新 `applySetup` 若出现文件/宿主计划变化，是否存在“确认后计划漂移”风险？
     - 当 `init_repo` 或前置步骤失败时，后续全局宿主配置是否会继续执行造成半成功状态？
     - `--json` / stdout / stderr / `manifest.json` 是否严格零原文件内容与密钥泄露？
  5. **`doctor.ts` 降噪与测试真实性（Anti-Mock-Theater）**：
     - `src/core/doctor/doctor.ts` 的 `getDefaultGlobalConfigPaths()` `realpathSync.native` 去重在缺失/损坏软链与多宿主场景下是否无副作用？
     - `test/v151-backup.test.ts` 与 `test/v151-setup-auto-native.test.ts` 是否存在漏测的高风险边界用例？请列出至少 3 个可直接补进单测的具体用例。

---

## 一、给评审模型的严格只读代码复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统工程师 + 防御性代码评审 + 测试架构师**。请对上述 14 个变更/新增文件执行**严格只读**代码复核，重点排查功能缺陷、安全边界漏检、并发/权限/跨平台隐患、交互契约不一致以及测试盲区。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push` / 修改用户宿主配置。
- **证据优先**：每条发现必须提供精确 `file:line`、触发输入/条件、实际后果与最小修复方案；未实测验证的推断标 `UNVERIFIED`。
- **禁止客套**：直接按 `Blocker` / `High` / `Medium` / `Low` 分级列出全部问题。

### 2. 必检五大维度
1. **红线与设计裁决合规性**：对照 `PROJECT_SUMMARY.md`（`DEC-01..07`、`NO-01..06`）与 `docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §6，核验是否零 Schema 迁移、零 `project.toml` 破坏性键、零新依赖、`staticPrefixSha256` 逐字节不变、MCP 守住 7 工具上限。
2. **代码正确性与跨平台边界**：空值/非法输入、路径分隔符与软链、文件权限与 `umask`、SQLite WAL/backup/journal 清理、CRLF/BOM、资源关闭与临时目录清理。
3. **输入校验、隔离与敏感信息防护**：`--command` / `--out` / `--manifest` / `--cwd` / `--home` 的参数校验与错误脱敏、防跨项目串库、防落入 Git 工作树、防密钥进入 stdout/stderr/`--json`/manifest。
4. **测试真实性审视**：检查新增单测是否真正测到不变量与失败路径，并给出 ≥3 个高价值漏测边界用例。
5. **反过度设计与收口质量**：是否存在冗余死代码、接口耦合或不一致提示文案。

### 3. 期望输出格式（中文，简洁犀利）
1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条写清 `ID`、`位置(file:line)`、`触发场景与后果`、`最小修复方案`。
3. **5 项重点追问逐项核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 精确 `file:line` 依据。
4. **漏测高风险用例清单**（≥3 条，可直接转为单测）。

---

## 二、Codex 独立审计报告原文（待补录）

> 回收后原样归档。

---

## 三、GLM 独立审计报告原文（待补录）

> 回收后原样归档。

---

## 四、交叉裁决与修复关闭记录

### Round-1 双盲初审裁决（2026-12-16）
- **双报告结论**：Codex/DS 视角与 GLM 视角均判 **`BLOCK`**（合计去重 6 Blocker + 11 High + 核心 Medium/Low）。
- **核心共识缺陷（全部已落地修复并补齐回归单测）**：
  1. **交互门禁与计划漂移（`B-01`/`H1`/`H2`/`H-02`/`M-07`）**：`setup-command.ts` 对 `--apply --global` 无条件执行人机确认并传递不可变 `approvedPlan`；拒绝 `--json` 与 `--global` + `--apply/--uninstall` 混用；SDK 层 `applySetup`/`uninstallSetup` 新增显式 `globalWriteApproved: true` 失败关闭门禁。
  2. **备份与路径隔离（`B-02`/`B-03`/`H3`/`H-04`/`H-05`/`M12`/`L1`/`L2`）**：抽离共享 `isPathInsideAnyGitRepository`（含 bare repo）与 `ensureSafeOutOfGitBackupDir`（拒根目录、拦悬空软链、仅新建目录设 `0700` 不改已有目录权限）；`setup-merge.ts` 复用同守卫，宿配置备份改三态并在 `failed` 时立即中止原生 CLI；OpenCode 回退卸载自 `canonicalHome` 校验整条无软链路径并锁定精确受管键集。
  3. **解析器、标记与卸载精确性（`B-04`/`B-05`/`B-06`/`H-01`/`H-03`/`H-06`/`H-07`/`H-08`/`M1-M7`/`M-01..M-06`）**：原生 MCP list 解析严格 fail-closed、`unavailable` 状态禁止卸载；`AGENTS.md` 忽略 fenced code block 伪标记、拒覆写/卸载定制块、保留块外混合 EOL 字节；空文件卸载改用 `removeExistingFileUnderRoot` CAS `(dev,ino,sha256)` 校验；`init_repo` 失败短路全局注册；全链路 `--command` 校验与错误脱敏；`verifyProjectBackup` 仅捕 `NotAGitRepositoryError` 并严格交叉校验 `slug`/`scopeCount`/`scopes`/`dbFileName` 及禁伴随 `-wal`；严格 JSON 拒绝不安全整数/溢出数并保留 BOM；`doctor.ts` 改为读后 canonical 去重防软链遮蔽。
- **Round-1 修复后实测证据（待 Round-2 复审放行后再提交）**：
  - `npm run typecheck` → exit 0
  - `npm test` → **145/145 PASS**（18 suites，0 fail，0 skipped；含并发子进程 WAL 写入与 Schema v7 快照回归）
  - `npm run evals` → **6/6 PASS**（`CACHE_PREFIX_STABILITY` 100%）
  - `node evals/agent-bench/self-test.mjs` → **ALL 11/11 CHECKS PASSED**
  - `node dist/cli/index.js prime --changed --json` → `staticPrefixSha256` = `37f672f98be3978fe5dea8bf0726c6dbd9df90dff47c05ecd78b716a5d8040e9`（逐字节不变）
  - `node dist/cli/index.js doctor --json` → `errors=0, warnings=0, info=0`；`migrations.ts`/`manifest.ts`/`package.json`/`package-lock.json` 零变动；`src/` 与 `test/` 零本机路径。

### Round-2 双盲复审裁决与收敛（2026-12-16）
- **双报告结论**：GLM 判 **`PASS WITH MINOR FIXES`**（0 Blocker / 0 High），GPT-6.3 Astra 判 **`BLOCK`**（2 Blocker / 9 High）。
- **已全部闭环的 Round-2 缺陷**：
  1. **原生 MCP 解析与公开写原语（`R2-B1` / `R2-B2`）**：`host-native-mcp.ts` 改为严格分词匹配、拒绝尾随自定义 flag/参数与自定义 `env`/`cwd`、校验 JSON 数组元素结构与重复项、非零退出不信任 stdout 判 `missing`、冲突恒优先；从 `src/adapters/index.ts` 移除低层写函数并要求内部调用强制 `globalWriteApproved: true` 与写前实时重探。
  2. **计划绑定、环境一致与边界保真（`R2-H1`–`R2-H4`）**：`SetupInspectResult` 绑定 `command`/`homeDir`/`agentCarryHomeDir`；子进程钉死 `HOME`（及默认 `XDG_CONFIG_HOME`）并对自定义重定向 env 失败关闭；严格 JSON 全数值精确往返验证并保留无关 Claude 空钩子分组；Markdown 统一扫描器阻断未闭合围栏并字节级保留块外 Mixed EOL / 尾换行 / 空白原件。
  3. **灾难恢复、祖先软链与安全边界（`R2-H5`–`R2-H9` / GLM `R2-M1`–`R2-M2`）**：`verifyProjectBackup` 校验 `--cwd` 存在性并核验 Git exit 128，同时兼容 fresh-clone（tracked `project.toml` 无 `state.db` 时校验 `project_id` 返回 `manifest_only_not_initialized`）；`assertNoSymlinkPathPrefix` 兼容 OS 根级合法别名与可信 `trustedBaseDir`；manifest 与 DB 共用 `COPYFILE_EXCL` 独占发布；`--cwd`/`--home` 拦截高置信密钥且 JSON 输出全字段脱敏；`--uninstall --host` 严格按宿主过滤仓库配置；补齐确定性握手 WAL 并发与真实物理 v7 Schema 单测。
- **Round-2 修复后实测证据（待 Round-3 终审放行后本地提交）**：
  - `npm run typecheck` → exit 0；`npm test` → **146/146 PASS**（18 suites，0 fail，0 skipped）；`npm run evals` → **6/6 PASS**（100% 静态前缀稳定）；`node evals/agent-bench/self-test.mjs` → **11/11 PASS**；`staticPrefixSha256` 逐字节不变；`ac doctor` `0/0/0`。

### Round-3 终审裁决与 6 项对抗探针收口（2026-12-16）
- **双报告结论**：DeepSeek V4.1 Flash 判 **`PASS`**（本地提交与本机升级双放行，20/20 探针通过）；GPT-6.3 Astra 判 **`BLOCK`**（通过故障注入与对抗探针发现 6 项残留边界）。
- **已全部闭环的 6 项残留**：
  1. **`R2-B1`**：`host-native-mcp.ts` 改用无重复键 JSON 解析器 `parseStrictJsonValueNoDuplicates` + 严格字段白名单 + 禁止内外层混写 command/args/env + 禁止数组 command 配 `args`；文本匹配锁定 `agentcarry` 第 0 列且仅允许精确 3/4 token `<cmd> mcp`。
  2. **`R2-H6`**：`backup.ts` `publishExclusiveBinaryFile` 复制降级改用独占 `openSync(O_EXCL|O_NOFOLLOW)` 持有 `destFd`，基于 fd 身份执行 `fchmodSync`/`fsyncSync` 与验证回滚，杜绝误删替换哨兵。
  3. **`R2-H5`**：`verifyProjectBackup` 改用 `statSync(cwd).isDirectory()`，祖先含 `.git`/bare/`project.toml` 标记时拒绝降级 `standalone`，并在 `LC_ALL=C` 下核验 Git 非仓 stderr。
  4. **`R2-H1` / `R2-H2`**：`approvedPlan` 强制要求完整 `planBinding`（含 `cwd`）并绑定宿主二进制 `(canonicalPath, dev, ino)`；纯空白重定向 env var 直接 fail-closed 返回 `unavailable`。
  5. **`R2-H4`**：无尾换行非空 `AGENTS.md` 降级 `manual_merge_required`，保证自动合入 100% 字节级可逆。
  6. **`R2-H9`**：`createProjectBackup` 支持 `onProgress` 回调，`v151-backup.test.ts` 通过首个中间页双向握手确定性证明备份中途重叠 WAL 提交。
- **Round-3 修复后实测证据**：`npm run typecheck` exit 0、`npm test` **146/146 PASS**、`npm run evals` **6/6 PASS**、`agent-bench/self-test.mjs` **11/11 PASS**、`staticPrefixSha256` 逐字节不变、`ac doctor` `0/0/0`。

### Round-4 五项精细负对照最终收口（2026-12-16）
- **`R2-B1`**：`host-native-mcp.ts` 拒绝多容器并存、嵌套 `transport`、矛盾 `name/id` 与自定义超时字段。
- **`R2-H6`**：`backup.ts` 移除共享输出目录上的非原子 `lstat+unlink` 清理（失败保留不确定文件并明确报 `BACKUP_FAILED`），并在发布及返回前核验 DB 与 manifest 双路径仍指向已验证的 `(dev, ino)`。
- **`R2-H1`**：`setup.ts` 与 `host-native-mcp.ts` 覆盖预览前后、执行重探前、`spawnSync(add)` 前全链路二进制 `(canonicalPath, dev, ino)` 核验，身份缺失或变动立即拒执行。
- **`R2-H4`**：`setup-merge.ts` 卸载原样保留 `rawAfter`，彻底保真块后用户空行。
- **`R2-H9`**：`v151-backup.test.ts` 在 `onProgress` 返回前硬断言 `midDoneObservedInsideProgress === true`，延后释放 trigger 必败。
- **Round-4 修复后实测证据**：`npm run typecheck` exit 0、`npm test` **146/146 PASS**、`npm run evals` **6/6 PASS**、`agent-bench/self-test.mjs` **11/11 PASS**、`staticPrefixSha256` 逐字节不变、`ac doctor` `0/0/0`。

### Round-5 定向复测终审放行（2026-12-16）
- **终审结论**：GPT-6.3 Astra Round-5 定向复测判 **`PASS`**（5/5 组 Round-4 对抗负对照全数闭环：`R2-B1` 4/4 拒删零误调、`R2-H6` 双产物双时点故障注入零误删且双路径复检拦截、`R2-H1` 两条换 inode 轨迹零调用 B、`R2-H4` 块后空行 2/2 字节相符、`R2-H9` 迟到提交精准命中 `onProgress` 断言），连同此前 GLM（`PASS WITH MINOR FIXES` 且 `R2-M1`/`R2-M2` 已关闭）与 DeepSeek V4.1 Flash（`PASS`），三方独立审计全部收敛放行本地提交；待提交前全量门禁复跑确认后放行本机升级。
- **非阻断项顺手收口**：已同步修正 `src/core/backup/backup.ts` 中 `publishExclusiveBinaryFile` 的旧回滚注释，使其与"失败保留不确定路径、禁共享目录非原子 unlink"实现完全一致；`H6` 双产物故障注入与 `H1` 探测中换 inode 回归用例记入后续强化项。
