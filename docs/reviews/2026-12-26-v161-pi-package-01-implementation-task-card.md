# 实施任务卡：`v1.6.1` `PI-PACKAGE-01`（`@agentcarry/cli` 上架 `pi-package` 画廊：原生轻薄 Pi 扩展 + 缓存安全注入 + 零全局 CLI 兜底）

- **日期**：2026-12-26
- **前置基线**：`main@d689b82`（`v1.6.0` 主线冻结期至 `2027-01-04` `DOGFOOD-14D` 结案；本任务在独立 worktree `feat/pi-package-v161` 实施与实测，不污染 `main`）
- **关联 AC 任务**：`PI-PACKAGE-01`（`v1.6.1`，工作树分支 `feat/pi-package-v161`）
- **核心前提**：
  - **单包复用 `@agentcarry/cli`（`DEC-05`）**：不拆独立 `pi-agentcarry` 包，不新增生产依赖、不新增 `devDependencies`、不修改 `package-lock.json`；
  - **严格零 Schema 迁移（保持 `SCHEMA_VERSION === 10`）**：不在首版新增 `pi_*` `recovery_checkpoints.trigger_source` 枚举（后置 `v1.7.0` Schema v11）；
  - **零静态前缀漂移 & 缓存安全（`DEC-06`）**：基于 Phase 0 Wire-Level 实测，静态前缀入 `systemPromptOptions.sections.agentcarry_static`，动态尾入 `return { message }`（仅首轮 / 压缩后 / delta 变化时注入），确保 OpenAI 与 Anthropic 双协议 100% System Prompt 缓存命中；
  - **严格 Fail-Open 与安全红线（`DEC-04` / `DEC-07`）**：非 AC 仓库零输出/零报错/零写入；严禁暴露 `project_id`/`scope_id` 切换；写操作 `/ac init` 仅限交互 UI 经 `ctx.ui.confirm` 人工确认；严禁修改 `setup.ts` / `host-native-mcp.ts` / `mcp/server.ts` / `verify/` / `security/`。

---

## 一、Phase 0 前置探针实证摘要（2026-12-26 隔离沙箱实测）

1. **探针 A（Pi `1.11.0` / Bun `1.4.4` 独立二进制运行时兼容性）**：
   - `import("node:sqlite")` 完整导出 `DatabaseSync`、`StatementSync`、`Session`、`backup`、`constants`。
   - 直接 ESM `import("dist/index.js")` 成功（冷导入 `142.13 ms`）；`core.primeScope({ changedPaths: true })` 耗时 **`36.45 ms`**（对比子进程 `node dist/cli/index.js` `247.74 ms` 提速 **6.8×**），`staticPrefixSha256` 与 Node 24 CLI 基线逐字节一致（`2790c00e3894...`）；`saveScopedHandoff`（`8.59 ms`）与 `createProjectBackup`（`22.63 ms`, `39 pages`）均通过。
   - **架构拍板**：只读热路径（`session_start` 状态栏、`before_agent_start` prime/delta、`/ac status|prime|handoff`）直接走 in-process，既提速又使独立 Bun 版 Pi 无需系统预装 Node 24 即可工作。
2. **探针 B（OpenAI & Anthropic 双协议 Wire-Level Prompt Cache 抓包）**：
   - 将变化中的动态文本写入 `systemPromptOptions.sections` 时，OpenAI (`openai-completions`) 与 Anthropic (`anthropic-messages`) 均会在 Turn 2 重建首段 `system` 导致全量 Cache Miss。
   - 将 `compiled.staticPrefix` 写入 `event.systemPromptOptions.sections.agentcarry_static`，将 `compiled.dynamicSuffix` 仅在首轮/变化时通过 `return { message: { customType: "agentcarry-context", content, display: false } }` 追加在消息尾部时，双协议首段 `system` SHA-256 跨轮 **100% 逐字节不变**，同时在 LLM 角色层强化 `TRUST_BOUNDARY_NOTICE` 信任边界（非受信任动态上下文不进入特权 `system` 角色）。

---

## 二、严禁事项（红线清单）

1. **严禁触碰 `main` 主仓或破坏 `DOGFOOD-14D`**：所有代码、测试与验证均在独立 worktree `feat/pi-package-v161` 进行。
2. **严禁触发 Schema 迁移或改写 `project.toml` 键集**：保持 `SCHEMA_VERSION === 10`、`ALLOWED_MANIFEST_KEYS` 6 键不变、`ac prime` `staticPrefixSha256` 逐字节不变、MCP 保持 7 工具不变。
3. **严禁在扩展中重复注册 7 个 MCP 工具**：模型侧优先复用 CLI/Skill 或既有 `pi mcp add agentcarry`，避免与 `ac setup --apply --global` 双份工具冲突与 Token 浪费。
4. **严禁向模型暴露跨项目/跨作用域切换或绕过人工审批**：所有只读与初始化路径严格从 `ctx.cwd` 解析绑定作用域，永不信任外部传入的 `project_id`/`scope_id`；非交互模式（`!ctx.hasUI`）下 `/ac init` 必须 fail-closed 拒绝写入。
5. **严禁擅自提交、推送、打标发版或修改用户真实 `~/.pi/agent/` 全局配置**。

---

## 三、精确模块与改动清单（Phase 1 MVP）

### 模块 A：Pi 宿主轻量类型与可测运行时（`src/pi/types.ts`、`src/pi/runtime.ts`）
- **`src/pi/types.ts`**：定义 Pi `1.x` 扩展最小结构化接口（`PiExtensionAPI`、`PiExtensionContext`、`PiBeforeAgentStartEvent`、`PiSessionStartEvent`、`PiSessionCompactEvent` 等），零外部类型包依赖。
- **`src/pi/runtime.ts`**：
  1. **`resolveCliInvocation()`**：检测 `$PATH` 是否已有 `ac`；若无（仅通过 `pi install npm:@agentcarry/cli` 安装的用户），解析同包 `dist/cli/index.js` 路径，返回确定性 CLI 调用引导（供静态引导块与 `/ac status` 展示，杜绝纯 Skill 下 `ac: command not found`）。
  2. **`inspectPiScopeSnapshot({ cwd, homeDir })`**：
     - 严格只读（`openNodeSqliteAdapter(bound.dbPath, { readOnly: true })` + `BEGIN DEFERRED ... ROLLBACK`），严禁写入 SQLite 或触发迁移；
     - 区分 `bound` / `unbound_manifest` / `uninitialized` / `error` 四态；
     - 统计 `inProgressTaskIds`、`readyCount`、`openTaskCount`、`activeHandoff` 与 `pendingApprovalCount`（兼容 pre-v9 库安全返回 `0`）；
     - 任何异常均先做 `scanTextForSecrets` 再 `sanitizeTerminalInline` 脱敏并 fail-open。
  3. **`preparePiPrimeTurn({ cwd, homeDir, lastFingerprint, forceDynamic, cliInvocation })`**：
     - 复用 `collectChangedWorktreePaths` + `compilePrimeWithDeltaFingerprint`（单只读快照）；
     - 返回 `staticSection`（`compiled.staticPrefix`，若为无全局 `ac` 的包内回退安装则附 1 行稳定 CLI 路径说明，跨轮逐字节稳定）与 `dynamicMessage`（仅 `forceDynamic || changed` 时返回 `compiled.dynamicSuffix`，否则 `null`）。
  4. **`formatFooterStatus()` / `formatAcStatusReport()` / `formatHandoffReport()`**：全字段经 `sanitizeTerminalInline` 净化输出，无控制字符/Bidi 注入风险。

### 模块 B：Pi 扩展入口（`src/pi/extension.ts` → `dist/pi/extension.js`）
- `session_start`：重置会话内指纹与首轮标记；更新 footer 状态栏（非 AC 仓清空状态栏零噪音）；对 `unbound_manifest` 仅一次性 `ctx.ui.notify` 提示运行 `/ac init` 或 `ac init`。
- `session_compact`：置位 `forceDynamicNextTurn = true` 并刷新状态栏，确保压缩后下一轮自动重注最新动态现场。
- `before_agent_start`：
  - 跳过子 Agent 非主会话（`ctx.agent && ctx.agent.kind !== "main"`）；
  - `bound` 态写入 `event.systemPromptOptions.sections.agentcarry_static`，仅在首轮/压缩后/delta 变化时返回 `{ message: { customType: "agentcarry-context", content, display: false } }`；
  - `unbound_manifest` 态移除旧静态段并仅一次注入单行提醒；
  - `uninitialized` / `error` 态移除静态段并静默返回 `undefined`（严格 fail-open）。
- `session_shutdown`：清理内存状态与状态栏。
- `pi.registerCommand("ac", ...)`:
  - `/ac` 或 `/ac status`：展示当前作用域、活跃任务、交接、待审审批数与 CLI 入口；
  - `/ac prime`：立即执行只读 prime 并在下轮强制刷新动态上下文；
  - `/ac handoff`：只读展示当前活跃交接摘要；
  - `/ac init`：仅在 `ctx.hasUI === true` 且经 `ctx.ui.confirm` 人工确认后调用 `initProject({ cwd: ctx.cwd })`。

### 模块 C：Pi Package 清单与文档（`package.json`、`CHANGELOG.md`、`README.md`、`README.zh-CN.md`）
- **`package.json`**：
  - `keywords` 新增 `"pi-package"`, `"pi-extension"`, `"pi-coding-agent"`；
  - 新增 `"pi"` 字段声明 `extensions: ["./dist/pi/extension.js"]`、`skills: ["./skills"]`、`changelogPath: "./CHANGELOG.md"`；
  - 新增可选 `peerDependencies: { "@earendil-works/pi-coding-agent": "*" }` 与 `peerDependenciesMeta.*.optional = true`；
  - `files` 新增 `"CHANGELOG.md"`；保持 `version` 为基线不变（随 `v1.6.1` 统一升版）。
- **`CHANGELOG.md`**：建立符合 Pi `packages.md` 标题规范（`## [1.5.0]`）的精简变更日志。
- **双语 README**：新增极简 Pi Package 安装段落（`pi install npm:@agentcarry/cli`）并明确说明与 `~/.agents/skills/agentcarry` 共存时的 `pi config` 过滤指引。

---

## 四、验收标准（DoD）与测试矩阵

### 1. 单元测试（`test/v161-pi-package-extension.test.ts`）
- **P01**：`package.json` 清单断言——含 `"pi-package"` 关键词、`pi.extensions` 指向真实编译产物 `dist/pi/extension.js`、`pi.skills` 指向 `skills`、`changelogPath` 指向存在的 `CHANGELOG.md`、`peerDependenciesMeta["@earendil-works/pi-coding-agent"].optional === true`。
- **P02**：Fail-open 行为——非 Git 目录与未初始化 Git 仓均返回 `uninitialized`，`before_agent_start` 不写入 `sections.agentcarry_static`、不返回 `message`、状态栏清空。
- **P03**：未绑定 manifest 仓（存在 `.agentcarry/project.toml` 但当前分支未 `ac init`）——状态栏提示 `AC:unbound (/ac init)`，仅首次提示不刷屏。
- **P04**：缓存安全注入与 Delta 去重——Turn 1 注入 `sections.agentcarry_static` + `message(dynamicSuffix)`；Turn 2 稳态下 `sections.agentcarry_static` 逐字节不变且 `before_agent_start` 返回 `undefined`（0 额外动态注入）；写入新 handoff 后 Turn 3 `sections.agentcarry_static` 依然逐字节不变且精准注入新版 `dynamicSuffix`。
- **P05**：`session_compact` 触发后下一轮自动重注最新动态尾；子 Agent（`ctx.agent.kind !== "main"`）跳过注入。
- **P06**：`/ac status`、`/ac prime`、`/ac handoff` 只读输出准确且经脱敏（零 SQLite 写入，对比 `audit_events` 行数不变）；`/ac init` 在 `!ctx.hasUI` 或用户取消 `confirm` 时严格拒绝写入，在 `confirm === true` 时完成初始化并刷新状态。
- **P07**：无全局 `ac` 场景下 `resolveCliInvocation()` 正确回退到包内 `dist/cli/index.js` 且在静态引导中稳定呈现。
- **P08**：不变量回归——`SCHEMA_VERSION === 10`、MCP 工具数 `=== 7`、`npm run prepublishOnly`（`typecheck` + 全量 `test` + `evals` + `test:eval-gates`）全绿。

### 2. 隔离沙箱实机 E2E 验证（真实 `pi 1.11.0` + `npm pack` 产物 + 无全局 `ac` `PATH`）
- 执行 `npm pack` 生成 tarball，在隔离 `--agent-dir` + 剥离全局 `ac` 的干净 `PATH` 环境下执行真实 `pi install <tgz>`：
  1. 非 AC 仓库启动 Pi（`--mode rpc`）：0 报错、0 异常注入；
  2. AC 仓库连发 Turn 1 / Turn 2（本地 Mock SSE 服务端抓包）：验证真实 Pi 进程经 `pi install` 加载 `@agentcarry/cli` 后，Turn 1 注入静态段 + 动态尾，Turn 2 System Prompt SHA-256 100% 逐字节不变且稳态 0 重复动态注入；
  3. 确认 Skill 发现与包内扩展共存正常。

---

## 五、后续阶段（不在本卡范围）
- **画廊封面图 `pi.image`**：发版 `v1.6.1` 前补充静态 SVG/PNG 预览图并填入 `pi.image`。
- **Pi 压缩/退出自动恢复 Checkpoint**：随 `v1.7.0` Schema v11 统一扩展 `recovery_checkpoints.trigger_source` 后补齐。
- **Pi TUI 内 `/ac approve`**：待 `v1.6.1` `APPROVAL-WAIT-01` 落地并经 `PROC-01` 双盲审计后按需衔接。
