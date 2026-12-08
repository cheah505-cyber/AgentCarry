# 阶段检测任务卡：AgentCarry（智续）Phase 0 双盲代码与架构体检（Codex / GLM 通用）

- **创建时间**：2026-12-08
- **评审状态**：`已闭环结案并提交推送至 origin/main`（22/22 复测全绿）
- **模板来源**：`docs/reviews/TEMPLATE-stage-audit-card.md`

---

## 0. 本阶段检测范围

- **阶段名称**：`Phase 0（骨架与底座：AC-001 ~ AC-004）`
- **涵盖任务 ID**：`AC-001`、`AC-002`、`AC-003`、`AC-004`
- **代码/提交范围**：
  - 已提交基线：`3231e39`（立项文档）→ `548a865`（`AC-002` 骨架）
  - 当前工作树未提交变更（`AC-003` + `AC-004`）：
    - `src/core/db/node-sqlite-adapter.ts`
    - `src/core/db/migrations.ts`
    - `src/core/db/state-store.ts`
    - `src/core/scope/path-safety.ts`
    - `src/core/scope/git-scope.ts`
    - `src/core/scope/manifest.ts`
    - `src/core/scope/init.ts`
    - `src/core/index.ts`、`src/cli/index.ts`
    - `test/cli.test.ts`、`test/state-store.test.ts`、`test/scope-init.test.ts`
- **本阶段必核验证命令**：`npm run typecheck && npm test && npm run ac -- --help && npm run ac -- init --help`
- **本阶段额外重点追问（3 条）**：
  1. **SQLite WAL 事务、并发认领与幂等漏洞**：`NodeSqliteAdapter`（`BEGIN IMMEDIATE` + 嵌套 `SAVEPOINT`）与 `AgentCarryStore`（`idempotencyKey`、`expectedRevision`、`claimTask`、`audit_events` 同事务落盘）在真实并发、异常重试、部分失败、进程崩溃或重复注册下，是否存在隐蔽竞态、锁死或静默数据不一致？
  2. **路径安全、软链逃逸与克隆/Worktree 隔离边界**：`path-safety.ts`、`git-scope.ts`、`manifest.ts` 与 `init.ts` 在外部软链别名、仓内出根软链、TOCTOU/符号链接替换、恶意 `project.toml`（路径穿越/畸形 TOML/超大文件）、嵌套 Marker、双 Worktree 并发、同机双 Clone、unborn 分支（无首次提交仓库）与 Detached HEAD 场景下，能否被绕过或误伤正常用法？
  3. **对 Phase 1（v0.1a `AC-005`/`AC-006`）的接口演进风险**：当前 `v0.1a` 5 张表字段、错误类型、`resolveBoundScope` 与 CLI 入口设计，在接下来实现 `ac prime`（静态前缀+动态尾缀）、单向导出 `PROJECT_INDEX.md`、`ac handoff` 和内容版本化 `ac verify/done` 时，会不会有明显返工点？

---

## 一、给评审模型的只读体检指令

### 1. 角色与纪律
你是一名**挑刺优先的资深系统工程师 + 安全红队 + 测试架构师**。请对本阶段交付代码与文档执行**严格只读**验收审计，专门揪出隐藏 Bug、伪测试、违背红线的偷懒实现与阻塞下一阶段的耦合隐患。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line`（或具体命令/状态）、可复现触发路径与最小修复建议；无法实测验证的结论须显式标 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出硬核问题。

### 2. 必读上下文（按此顺序，切勿加载 `docs/sessions/*.transcript.jsonl`）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与已锁定决策 `DEC-01~06` / 禁区 `NO-01~03`）
3. `TASKS.md`（`AC-001 ~ AC-004` 的正式 DoD）
4. `HANDOFF.md`（当前交接现场）
5. `package.json`、`tsconfig.json`、`tsconfig.typecheck.json`、`src/` 全部源码与 `test/` 全部单测。

### 3. 五大必检维度

#### 维度 1：DoD 与架构红线合规性（防假完成 / 静默违规）
- 逐条核对 `AC-001 ~ AC-004` 的 DoD，确认是否每项均有真实代码与确定性测试支撑。
- 对照 `DEC-01 ~ DEC-06` 与 `NO-01 ~ NO-03`，检查是否有任何静默违规（如引入原生编译依赖、反向写回、泄露 `project_id` 控制权、自动改宿主全局配置、破坏 `.git/config` 等）。

#### 维度 2：代码正确性、边界条件与并发/失败模式
- 逐文件审视核心逻辑：空值/非法输入、unborn 分支、路径分隔符与符号链接、SQLite WAL 锁竞争/嵌套事务/异常回滚、幂等键冲突、句柄关闭泄漏以及 Windows/WSL2 兼容雷区。

#### 维度 3：安全与隔离红队检查（Red Team）
- 构造绕过用例：跨 `project_id` / 跨 `scope_id` 越权读写、同 `idempotencyKey` 换 payload 复用、软链逃逸、恶意 `project.toml` 注入、未初始化 Clone 窃读同机原 Clone 状态、审计表防改删绕过等。

#### 维度 4：测试真实性审视（Anti-Mock-Theater）
- 检查 `test/cli.test.ts`、`test/state-store.test.ts`、`test/scope-init.test.ts` 是否测到了真实不变量与故障路径。
- 列出 **至少 3 个当前漏测但高风险的边界/故障用例**（可直接补进 `test/`）。

#### 维度 5：反过度设计与下一阶段演进体检
- 检查当前实现是否有过早抽象、死代码、重复逻辑，或会给 `AC-005` / `AC-006` 制造返工的 Schema/接口缺陷。

### 4. 期望输出格式（中文，简洁犀利）

1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条必须包含 `位置(file:line)` → `触发场景与后果` → `最小修复方案`。
3. **DoD 与红线逐项核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 依据。
4. **漏测高风险用例清单**（可直接转化为单测）。
5. **下一阶段（`AC-005` / `AC-006`）前置风险预警**（≤3 条）。

---

## 二、Codex 体检报告原文

> 来源：`~/Documents/AgentCarry-2026-12-08-Phase-0-只读代码体检.md`（2026-12-08 18:25，只读体检）
> 放行结论：**`BLOCK`**

- **Blocker B1**：克隆身份实际只绑定路径；同一路径换成新 Git 仓库（沿用 `project.toml` 与同名分支）未执行 `ac init` 仍能读到旧克隆任务。
- **High H1**：通用 `updateTask` 接受 `status:"done"` 且不校验证据/前态，并允许修改 `acceptanceCommand`。
- **High H2**：运行时 `recursive_triggers=0`，`INSERT OR REPLACE` 可绕过 `BEFORE UPDATE/DELETE` 触发器改写已有 `audit_events`。
- **High H3**：幂等键只改操作者仍可命中重放；实体已升至 rev 2 时重放把 rev 2 状态配给原 rev 1 事件；空键二次撞 SQL 唯一约束；已存在资源注册快返未校验完整绑定/幂等键。
- **High H4**：`saveHandoff` 轻信调用方自报 `tokenCount=0` 允许 5,000 字符；保存第二条归档第一条时保留旧 `content_hash` 且无归档事件、缺单 active 部分唯一索引。
- **High H5**：`DbAdapter.transaction` 接收 async 回调时拿到 Promise 就 `COMMIT`，后续 reject 无法回滚；公开 `beforeCommit` 钩子。
- **High H6**：`AGENTCARRY_HOME/projects` 为软链时会越出配置 home；Manifest 检查与读写分离且无 FD 校验。
- **Medium M1–M6**：构造器持锁 PRAGMA 失败泄漏 FD（M1）；`resolveBoundScope` 用可写连接把 `DELETE` 模式 DB 改成 `wal` 且吞掉 schema/I/O 错误（M2）；大 `token_budget` 科学计数法解析失败、重复键静默覆写、无大小限制与非原子发布、项目与作用域分两次事务（M3）；未认证 CLI 标记 `human:local` 且目录/DB 权限 `0755/0644`（M4）；`listAuditEvents(projectId)` 跨 scope 且 `discovered_from_task_id` 未校验同 scope，`stableJson` 用了 locale 排序（M5）；`..cache` 合法目录被错判越界、`.trim()` 吃掉仓名尾随空格、未清理 `GIT_DIR`（M6）。
- **Low L1–L2**：`AGENTS.md:16` 与 `DEC-03` 文本冲突（L1）；`DEFAULT_HOST_CAPABILITY_MATRIX` 未实测却标多项 `true`（L2）。

---

## 三、GLM 体检报告原文

> 来源：`~/Documents/2026-12-08-agentcarry-glm-phase0-audit.md`（2026-12-08 18:23，只读体检）
> 放行结论：**`PASS WITH MINOR FIXES`**（本机实测 `npm run typecheck && npm test` 18/18 全绿）

- **High H-1**：`saveHandoff` 归档旧 active handoff 时不写 `audit_events` 且不更新 `content_hash`。
- **High H-2**：`git` 子进程继承 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_COMMON_DIR` 等环境变量，可劫持作用域绑定。
- **High H-3**：`readExistingManifest` 未校验常规文件与大小上限，存在 OOM 与 FIFO 挂死风险。
- **Medium M-1**：`scopes` UNIQUE 约束与 `registerScope` 判重未对齐完整克隆/工作树元组与 `scopeId`。
- **Medium M-2**：`parseProjectManifest` 静默覆盖重复键、静默忽略未知键、拒绝数值后合法行内 `#` 注释。
- **Medium M-3**：`updateTask` 缺少状态流转守卫且公开 `beforeCommit` 测试钩子。
- **Medium M-4**：`runMigrations` 的 `CREATE TABLE IF NOT EXISTS schema_migrations` 位于 `db.transaction` 之外。
- **Low L-1**：`DEFAULT_HOST_CAPABILITY_MATRIX` 对 `codex-cli` Hook 能力标记过于乐观。
- **Low L-2**：`ac init` 未拒绝空字符串 `--cwd ""` / `--home ""` / `--slug ""`。
- **漏测补充**：unborn 分支初始化、`GIT_DIR` 污染隔离、`saveHandoff` 覆盖归档审计、超大/重复键/目录型 `project.toml`、跨 scope 复用 `idempotencyKey`。

---

## 四、交叉裁决与修复关闭记录

### 共识缺陷（双盲同时命中 → 100% 修复）
1. **`saveHandoff` 归档旧记录漏写审计事件、未重算 `content_hash`、未做服务端预算计算与单 active 唯一约束**（Codex H4 + GLM H-1）
2. **`updateTask` 缺少状态守卫（可无证据写 `done`）与公开 `beforeCommit` 钩子**（Codex H1 + GLM M-3）
3. **`readExistingManifest` 无常规文件/FD/大小上限校验，且 TOML 静默覆写重复键**（Codex H6/M3 + GLM H-3/M-2）
4. **`git` 子进程未清理 `GIT_DIR` 等环境变量**（Codex M6 + GLM H-2）
5. **`scopes` 唯一约束与 `registerScope` 判重不对齐**（Codex B1 + GLM M-1）
6. **宿主能力矩阵未验证能力标 `true`**（Codex L2 + GLM L-1）

### 单边高价值缺陷（核实全部为真 → 100% 采纳修复）
- **Codex B1**：通过本机 `.git` 目录持久化 `clone_instance_id` + `worktree_instance_id`（不随 `git clone` 复制），彻底阻断同路径重建新仓继承旧作用域。
- **Codex H2**：连接启用 `PRAGMA recursive_triggers = ON;` 阻断 `INSERT OR REPLACE` 绕过审计触发器。
- **Codex H3**：严禁空 `idempotencyKey`、指纹绑定 actor、重放返回原事件 `after_json`、注册校验完整绑定。
- **Codex H5**：`transaction` 类型与运行时双阻断 async/thenable 回调并自动回滚。
- **Codex H6 / M1 / M2 / M4 / M5 / M6 / L1**：固定 `home` 禁受管子路径软链；PRAGMA 失败防 FD 泄漏；`resolveBoundScope` 真正只读打开不切 WAL 且不吞错误；原子发布 Manifest 与单事务注册；私有目录 `0700`/文件 `0600` 与未认证 CLI 标记 `cli_unverified`；校验 `discovered_from_task_id` 同 scope 与 `stableJson` 码点排序；修复 `..cache` 目录误判与尾随空格；对齐 `AGENTS.md`。
- **GLM M-4 / L-2**：`schema_migrations` 建表移入 `db.transaction`；CLI 拒绝空字符串选项。

### 修复提交与复测证据
- **第 1 轮修复**：关闭 Codex (`B1`, `H1~H6`, `M1~M6`, `L1~L2`) 与 GLM (`H-1~H-3`, `M-1~M-4`, `L-1~L-2`) 项（19/19 通过）。
- **第 2 轮 Codex 复验（`~/Documents/AgentCarry-2026-12-08-Phase-0-修复复验.md`，结论 `BLOCK`）与二次闭环修复**：
  1. **旧 v1 DB 升级回归**：恢复原始 v1 迁移并新增 `v2` (`v01a_instance_binding_and_handoff_guard`) 升级迁移，旧 scope 标 `legacy_unbound_<scope_id>` 保留数据且绝不自动绑给新仓，已补 DB 与 `ac init` 双路径升级单测；
  2. **FIFO 挂死（GLM H-3）**：`openSync` 增加 `O_NONBLOCK`，补真实 `mkfifo` 非阻塞拒绝单测；
  3. **父目录替换 TOCTOU（H6）**：新增 `readSmallRegularFileUnderRoot`，Linux 上通过 `/proc/self/fd/<fd>` 核验已打开描述符真实路径（非 Linux 辅以 `dev/ino` 校验），补确定性父目录替换单测；
  4. **异步事务拒绝太晚（H5）**：调用前用 `util.types.isAsyncFunction` 拦截 `async` 函数，对非 async 返回的 thenable 回滚并吞掉废弃 Promise 的延迟拒绝，补真实子进程零写入且零 `unhandledRejection` 单测；
  5. **细节收口**：`updateTask` 禁止修改 `done`/`archived` 终态、`createTask` 禁止非 `human` 设 `acceptanceCommand`、`registerProject` 校验 `slug`/`tokenBudget` 一致性、`registerScope` 校验 `workspaceId` 一致性、清理 `GIT_CEILING_DIRECTORIES`、`stdioMcp` 标 `false` 至 `AC-008`、明确 WAL 只读连接 sidecar 契约。
- **第 3 轮 Codex 终检（`~/Documents/AgentCarry-2026-12-08-Phase-0-终检报告.md`）与最终闭环修复**：
  1. **双形态 v1 → v2 升级**：`v2` 迁移先查 `PRAGMA table_info(scopes)`，路径版旧 v1 仍标记 `legacy_unbound_<scope_id>` 隔离新仓，实例版过渡 v1 原样保留 `clone_instance_id`/`worktree_instance_id` 不破原克隆绑定；补齐双形态升级单测；
  2. **内核目录句柄锚定读写与首次原子发布**：Linux 上通过 `/proc/self/fd/<dirFd>` 逐级 `O_DIRECTORY | O_NOFOLLOW` 锚定根目录与 `.agentcarry`，绝不二次规范化已授权根目录，补齐根目录替换读、子目录替换读、根目录替换首发布与子目录替换首发布 4 组 TOCTOU 单测（零仓外写入）；
  3. **异步/自定义 thenable 彻底写锁定**：`transaction(tx)` 传入退出即失效的作用域句柄，仅对原生 `Promise`（`util.types.isPromise`）挂 `.catch(() => {})` 绝不调用任意 thenable 的 `.then()`，并在违规时锁定该连接写操作防止 `await` 后漏写；补齐 `--unhandled-rejections=strict` 子进程 4 场景回归测试。
- **复测结果**：`npm run typecheck && npm test` **22/22 pass（exit 0）**，已随 Phase 0 结案提交并推送至 `origin/main`。
