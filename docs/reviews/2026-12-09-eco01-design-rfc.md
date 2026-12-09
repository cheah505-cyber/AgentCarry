# v1.1 `[ECO-01]` 设计 RFC（v3 · 外部双盲裁决最终定稿）

- **日期**：2026-12-09
- **状态**：Approved for Implementation（已吸收本地双视角 + Codex/GLM 外部双盲复核全部 Blocker/High/Medium 裁决）
- **关联任务**：`TASKS.md` → `[ECO-01]`
- **红线约束**：严格遵守 `DEC-01 ~ DEC-06`、`NO-01 ~ NO-03`、`SG-01 ~ SG-04`；零新增第三方运行时依赖；零本机路径泄漏。

---

## 1. 目标与非目标

### 目标
1. **Part A · Path-Scoped L2 Rules**：以 SQLite `memory_entries` 为唯一受控事实源，对带 `pathGlobs` 的人工审批（`L4_HUMAN_VERIFIED`）`L2_WARM` 规则实现按路径按需注入，位于 `DYNAMIC_BOUNDARY_MARKER` 之后、`TRUST_BOUNDARY_NOTICE` 之前，100% 保护 Prompt Cache 静态前缀。
2. **Part B · Commit Provenance Trailers**：以纯只读、零侵入方式提供 `ac provenance trailer` 与 `ac provenance log`，实现基于 2 键标准 Git Trailer 的历史验收弱绑定溯源。

### 非目标
- 不直接信任磁盘未审批 Markdown（如 `.claude/rules/*.md`）注入上下文（`DEC-02`）。
- 不将路径规则写入 `ac prime` Static Prefix（`DEC-06`）。
- 不安装侵入式 Git hooks，不自动改写 commit，不把 commit message 视作授权源。
- 不新增 MCP 工具数量（保持 7 工具）；`ac hook delta` v1.1 保持原协议不接路径（输出标明 `pathScopedRulesChecked: false`）。
- 不提供 `AgentCarry-Event`、不提供 `--target-tier`、不递归扫描 `.claude/rules/` 子目录、UI 首版不做 L2 置换（留给 CLI）。

---

## 2. Part A：路径作用域 L2 规则

### 2.1 Schema（Migration v6，`SCHEMA_VERSION = 6`）与混版本写保护
- `SCHEMA_VERSION` 升级为 **`6`**（同步更新 `test/capsule-hibernate-wake.test.ts` 中对 `SCHEMA_VERSION` 的基线断言）。
- **Migration v6（`v11_memory_path_globs`）**：
  1. 幂等检查 `PRAGMA table_info(memory_entries)` 后执行 `ALTER TABLE memory_entries ADD COLUMN path_globs_json TEXT NOT NULL DEFAULT '[]';`。
  2. 新增两条零重建 SQLite `BEFORE UPDATE` 触发器，从存储引擎层挡死旧版（v1.0.1）写入端破坏 v6 规则：
     - `trg_memory_entries_scoped_must_be_l2`：`WHEN NEW.path_globs_json <> '[]' AND NEW.tier <> 'L2_WARM'` → `RAISE(ABORT, 'scoped memory rules must remain L2_WARM')`。
     - `trg_memory_entries_no_legacy_quarantine_l4_scoped`：`WHEN OLD.path_globs_json <> '[]' AND OLD.trust_level = 'L4_HUMAN_VERIFIED' AND NEW.state = 'quarantined' AND NEW.schema_version < 6` → `RAISE(ABORT, 'legacy client cannot quarantine L4 scoped L2 rule')`。
- **未迁移只读 v5 DB 兼容**：所有只读查询使用 `SELECT *`，不在 SQL `WHERE` 中直接引用 `path_globs_json`；`mapMemoryEntryRow` 对 `row.path_globs_json == null` 或非法 JSON 安全回退 `[]`。
- **`content_hash` 与幂等重放兼容**：
  - `pathGlobs.length === 0` 时省略 `pathGlobsJson` 键（`stableJson` 自动忽略 `undefined`），保证 v5 存量条目哈希与旧无 glob 幂等请求 100% 兼容；历史 `after_json` 重放缺失 `pathGlobs` 时补 `[]`。
  - `pathGlobs.length > 0` 时，规范化去重排序后的 `pathGlobsJson` 统一纳入所有 `computeMemoryEntryContentHash` 调用点（`add`/`promote`/`quarantine`/`supersede`）。

### 2.2 零依赖线性 Glob 匹配器（`src/core/memory/path-glob.ts`）
- **语法白名单**：仅支持 `*`（单段非 `/`）、`**`（仅作为完整路径段，零或多级目录）、`?`（单码点非 `/`），POSIX 大小写敏感。拒绝 `{a,b}`、`!`、`[a-z]`、`a**b`、前导 `/`、尾随 `/`、驱动器前缀（`C:`）、`.`/`..`、`//`、控制字符/空白/反引号/NUL、空串、单条 > 200 字符、单条记忆 > 32 条。
- **防 L1 预算绕过（`DEC-06`）**：每条 glob **必须至少包含 1 个字面量路径段**（不含 `*`/`?` 的段），彻底禁止 `**`、`*`、`**/*` 等全匹配通配符冒充免槽位全局 L1。
- **彻底防 Glob-DoS**：预折叠连续 `**`、限制单条通配符数 ≤ 8，采用段级 DP 线性匹配 $O(P \times T)$；报错不回显原 glob 原文（防密钥泄漏进日志）。
- **匹配特异性评分**：用于排序——优先按命中 glob 的字面量段数降序，再按 `(category, entryId)` 确定性排序。

### 2.3 生命周期、配额、审批与隔离
- **统一提案激活路径（无直建绕过）**：
  - 非空 `pathGlobs` **仅允许 `tier === "L2_WARM"`**（`L1_HOT` 与 `L3_COLD` 传入非空 `pathGlobs` 直接拒绝）。
  - 带非空 `pathGlobs` 的条目**一律先入 `proposed`**（包含人类 `L4` 写入），全部经同一个 `promoteMemoryEntry` 事务激活（统一校验 `validateL1Provenance` 证据锚点、独立 L2 配额、同 tier 置换、快照锁与内容哈希）。
  - 无 `pathGlobs` 的现有 `L2_WARM` 备注保持原语义不变（兼容既有 MCP/CLI 行为），且不占用 scoped L2 配额。
- **独立 Scoped L2 配额与置换隔离**：
  - 仅统计 `tier='L2_WARM' AND state='active' AND trust_level='L4_HUMAN_VERIFIED' AND pathGlobs.length > 0`（单条 ≤200 tokens 含 globs，单项目 ≤64 条，按项目跨 worktree 共享，不占 L1 槽位与 `reservedPrimeBaseTokens`）。
  - `replaceEntryIds` 严格按目标 tier + scoped 谓词隔离，严禁 L2 与 L1 跨 tier 混替；拒绝重复晋升已激活的 L4 scoped L2（`ALREADY_ACTIVE_L2`）。
- **隔离守卫收紧**：`quarantineMemoryEntry` 保护**所有 `trustLevel === "L4_HUMAN_VERIFIED"` 条目**（含 L1/L2/L3），非 L4 拒绝并记 `memory.quarantine_denied`（使用独立中性原因码 `LOW_TRUST_L4_QUARANTINE_BLOCKED`）。
- **审批透明性（CLI + `ac ui`）**：CLI 审批预读与 `ac ui` 均显示 `sourceTier → targetTier` 与完整规范化 `pathGlobs`；`ac ui` 首版仅开放有空位时的 L2 审批（满配额需置换时提示使用 CLI）。

### 2.4 `ac prime` 动态注入、宿主触发与增量指纹
- **入口**：
  - CLI：`ac prime --path <p>`（可重复，最多 64 条）与 `ac prime --changed`（互斥；复用抽至 `src/core/scope/git-scope.ts` 的 `parsePorcelainZ` 保留原始 POSIX 文件名不改写 `\`，rename `R  new\0old\0` 新旧路径均参与匹配；git 失败或超时安全降级为无路径模式并记录提示；超限时去重排序截断并回报 `truncatedPathCount`）。
  - MCP：`carry_prime` 新增可选 `paths?: string[]`（`maxItems: 32`, `maxLength: 260`，空数组归一化为 `undefined`）；`carry_memory_propose` 新增可选 `path_globs?: string[]`（`maxItems: 32`, `maxLength: 200`）。
  - 宿主触发：Claude Code `SessionStart` Hook 默认启用带超时降级的 `changedPaths: true`；`AGENTS.md` / Cursor `.mdc` 桥接模板与 `carry_prime` 描述提示编辑前传 `paths` 或跑 `ac prime --changed`。
- **渲染位置、顺序与子预算**：
  - 严格位于 `DYNAMIC_BOUNDARY_MARKER` 之后、**`TRUST_BOUNDARY_NOTICE` 之前**，使用独立标题 `### Verified Path-Scoped L2 Rules`（标明 L4 人类已审，不落入“未验证上下文”之下，同时 `staticPrefixSha256` 100% 字节不变）。
  - 动态区预算顺序：`active_handoff` → `in_progress_task` → `ready_task` → **`scoped_l2_rule`（独立子预算 ≤ 600 tokens，按匹配特异性降序）** → `suspended_task`；发生裁剪时在提示中明确指出裁掉的路径规则数。
- **同快照实际交付指纹**：
  - MCP `carry_prime` 在**同一次只读 DB 连接**内完成编译、裁剪与增量指纹计算：
    - 当 `paths` 为空且使用默认预算时，沿用 v1.0.1 完全一致的指纹算法；
    - 当传入非空 `paths` 或自定义预算时，指纹纳入**实际入选交付的 L2 规则 `[{id, rev}]`** + 有效 `tokenBudget` + `pathsProvided`，确保小预算裁掉规则后恢复预算时不会误短路，且并发窗口为零。

### 2.5 `ac import` 兼容 `.claude/rules/*.md`
- 仅平铺扫 `.claude/rules/*.md` 一层（最多 32 文件，按 code-point 排序），目录不存在静默跳过；先 `assertNoSymlinkSegments` + `lstatSync` 校验目录非软链，跳过软链文件，逐文件有界读。
- **失败保持收窄**：仅接受头部 `---...---` frontmatter 中成功解析且**非空合法** `paths:`（支持单行字符串、`[a, b]` 或 `- item` 列表）的文件；解析失败、空值、或含非法 glob 的整文件进 `rejected` 并给脱敏原因（绝不回退为无 glob 提案误升 L1！）。
- 先剥离 frontmatter 再按原行号解析正文，标题优先取 frontmatter `description` / H1 / 文件名；文件名、锚点与预览字段均经密钥脱敏；按 `(source, title, normalizedGlobs)` 去重。

---

## 3. Part B：Commit Trailer 弱绑定溯源

### 3.1 2 键 Trailer 契约 & `SG-03` 黑名单
- `AgentCarry-Task: <task_id>`
- `AgentCarry-Verify: <16-char lowercase hex | unverified>`（严格对应 `VerificationEvidence.contentTreeDigest.slice(0, 16)`）
- `src/core/verify/policy.ts` 的 `LIFECYCLE_CLI_PATTERNS` 补全 `provenance` 及全部 `ac` 治理子命令（`doctor`/`memory`/`adapter`/`hook`/`mcp`/`ui`/`distill`/`import`/`hibernate`/`wake`），杜绝任何 `ac` 子命令冒充验收命令。

### 3.2 `ac provenance trailer`（只读）
- `--task <id>`（过 `validateEntityId`；未传时选当前 scope 唯一 `in_progress` 任务，0 或 >1 个报错）、`--value-only`（仅输出 `AgentCarry-Verify` 值便于内联 `git commit --trailer`）、`--json`。
- **资格判定**：
  - `status === "done"`：读取该任务已归档通过证据（来自 `task.completed` / `tasks.verificationEvidence`）的 `contentTreeDigest.slice(0, 16)`。
  - `status === "in_progress"`：复用与 `completeTask` 同源的共享只读资格判定（`passed === true`、`exitCode === 0`、`!mutatedDuringVerify`、命令版本摘要、时间戳与实时快照一致），全部满足才输出 16 位前缀，否则诚实输出 `unverified` 并返回非零退出码（exit 2）。
- 推荐提交流程：`git add → ac verify <id> → ac task done <id> → ac provenance trailer --task <id> → git commit`。

### 3.3 `ac provenance log`（只读）
- 从 `.agentcarry/project.toml` 绑定 `project_id`（不强制当前分支/detached HEAD 已 `ac init`，使合并到 `main` 或 rebase 状态下仍可查询；若当前已绑定 scope 则同步标出 `currentScopeId`）。
- 只读执行 `git -c core.fsmonitor=false -c log.showSignature=false --no-mailmap log --max-count=<1..200> --format=%x1e%H%x1f%aI%x1f%s%x1f%(trailers:key=AgentCarry-Task,key=AgentCarry-Verify,separator=%x00)`（`-c` 严格在子命令之前，复用 `buildSanitizedGitEnv()`；仅确认 unborn HEAD 时返回 `[]`，其余 git 错误显式报错）。
- **逐组解析**：键名大小写不敏感，摘要转小写后校验 `/^[0-9a-f]{16}$/`；按顺序将每条 `AgentCarry-Task` 与紧随的 `AgentCarry-Verify` 配对，孤立/重复键判 `verify_mismatch`。
- **项目内跨 scope 只读核对**：在 `(project_id, entity_id)` 下查询 `tasks` 及历史所有 `audit_events`（`event_type IN ('task.verified_passed', 'task.completed')`）中的 `payload.contentTreeDigest` 前 16 位，输出 `taskScopeId`、`inCurrentScope` 及诚实状态：
  - `evidence_matched`（当前 scope 历史账本命中）
  - `evidence_matched_other_scope`（同项目其他分支/scope 历史账本命中）
  - `unverified` / `verify_mismatch` / `task_not_found` / `no_trailer`
- 显式声明：仅表示账本中存在该任务的历史验收证据，不证明目标 commit 文件树在提交瞬间未经修改，绝不反向改写 SQLite 状态或授信。
