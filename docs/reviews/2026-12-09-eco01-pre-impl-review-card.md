# Pre-v1.1 外部双盲设计评审任务卡：AgentCarry `[ECO-01]`（Codex / GLM 通用）

> **使用说明**：将「一、给评审模型的只读设计复核指令」分别发给 **Codex** 与 **GLM** 做**开工前双盲只读设计复核**，收回结论归档至本文档二/三节并裁决后再开始编写 v1.1 `[ECO-01]` 代码。

---

## 0. 本次评审范围

- **阶段名称**：`v1.1 [ECO-01]` 开工前设计评审（Pre-Implementation Design Review）
- **核心设计文档**：`docs/reviews/2026-12-09-eco01-design-rfc.md`（v2）
- **关联代码基线**：`main`（`v1.0.1` 之后），重点对照 `src/core/db/migrations.ts`、`src/core/db/memory-repo.ts`、`src/core/db/store-helpers.ts`、`src/security/write-gate.ts`、`src/core/prime/compiler.ts`、`src/adapters/delta-reminder.ts`、`src/mcp/server.ts`、`src/core/memory/distill-import.ts`、`src/ui/server.ts`、`src/core/verify/verifier.ts`、`src/core/db/task-repo.ts`
- **额外重点追问（3 条）**：
  1. Migration v6（`memory_entries.path_globs_json`）在未迁移的只读 v5 DB、`content_hash` 升级兼容、以及 `L2_WARM` 晋升/隔离/置换规则上，是否还存在遗漏的状态组合或边界输入？
  2. `ac prime --paths / --changed` 与 MCP `carry_prime(paths, last_fingerprint)` 的动态区注入、预算裁剪和增量指纹口径，是否会在任何场景下破坏 Prompt Cache 静态前缀或导致规则漏注？
  3. `ac provenance trailer / log` 的 2 键 Trailer 契约（`AgentCarry-Task` + `AgentCarry-Verify`）在 `git add → ac verify → git commit`、squash merge、rebase 或多 worktree 场景下，是否存在不可接受的 UX 摩擦或核对误判？

---

## 一、给评审模型的只读设计复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统架构师 + 防御性工程评审 + 测试架构师**。请对 `docs/reviews/2026-12-09-eco01-design-rfc.md` 对照现网代码执行**严格只读**的开工前设计复核，专门排查隐藏架构冲突、边界输入漏检、权限与作用域隔离缺口、协议设计缺陷以及过度设计。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line` 或 RFC 章节号、触发条件、后果与最小修改建议；无法确认的项须标 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出结论与证据。

### 2. 必读上下文（按此顺序）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与 `DEC-01~06` / `NO-01~03`）
3. `docs/reviews/2026-12-09-eco01-design-rfc.md`（本次待审设计 RFC v2）
4. 上述第 0 节列出的关键 `src/` 文件。

### 3. 五大必检维度

#### 维度 1：架构红线与既有不变量合规性
- 逐条对照 `DEC-01 ~ DEC-06`、`NO-01 ~ NO-03` 与 `SG-01 ~ SG-04`，核查 RFC 是否存在任何静默冲突（单向事实源、静态前缀字节级稳定、零重型依赖、严格项目/作用域隔离、低 Schema 开销）。

#### 维度 2：数据模型、升级兼容与并发/失败模式
- 核查 Migration v6、未迁移 v5 只读库打开路径、`content_hash` 全生命周期（create/promote/quarantine/supersede）一致性、幂等指纹覆盖范围与配额边界。

#### 维度 3：权限与边界输入隔离核验
- 核查 `write-gate`、`promoteMemoryEntry`、`quarantineMemoryEntry`、跨 tier `replaceEntryIds`、`path-glob` 线性匹配边界、`.claude/rules/*.md` 符号链接与 frontmatter 解析、`ac ui` 审批回显以及 `ac provenance` 尾部 Trailer 核对是否存在边界遗漏。

#### 维度 4：真实 Git 工作流与多宿主 UX 摩擦
- 评估 `ac prime --paths/--changed`、MCP `carry_prime(paths)`、增量指纹以及 `git add → ac verify → ac provenance trailer → git commit` + `ac provenance log` 在单仓、多 worktree、squash merge、rebase 与 unborn HEAD 下的真实可用性。

#### 维度 5：反过度设计与范围收敛
- 指出 RFC 中任何仍显冗余、可进一步精简或建议延后到后续版本的设计点。

### 4. 期望输出格式（中文，简洁犀利）
1. **放行结论（三选一）**：`APPROVE` / `APPROVE WITH MINOR REVISIONS` / `REVISE BEFORE IMPLEMENTATION` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(RFC章节或file:line)` → `触发场景与后果` → `最小修改建议`。
3. **额外建议补充的高风险边界测试用例**（仅列 RFC §4 尚未覆盖的项，≤5 条）。
4. **可进一步精简项**（如有，≤3 条）。

---

## 二、Codex 设计复核原文摘要（2026-12-09，结论：`REVISE BEFORE IMPLEMENTATION`）

- **Blocker**：`B1` v6 未挡住旧 v1.0.1 写入端（旧晋升/旧隔离守卫破坏 scoped L2）；`B2` `trailer` 仅凭工作树摘要相等会误放行失败验收记录。
- **High**：`H1` 人工直建 scoped L2 未纳入激活不变量；`H2` MCP 指纹与实际交付分离（两次读连接并发窗口 + 小预算裁剪漏注）；`H3` `.claude/rules` 解析失败不可退化为无 glob 提案；`H4` `git log -c` 参数顺序实测退出 128 且缺 `SG-01` 环境清理；`H5` 推荐顺序会让 `ac task done` 报 STALE；`H6` `provenance` 未进 `SG-03` 验收命令黑名单。
- **Medium/Low**：`M1` 旧幂等重放与无 glob L2 配额兼容；`M2` CLI 改可重复 `--path` 且不改写 POSIX 文件名；`M3` 审批回显源→目标 tier，UI 首版不做置换；`M4` `matched` 语义诚实化与 squash 配对；`L1` 导入去重纳入规范化 globs。

---

## 三、GLM 设计复核原文摘要（2026-12-09，结论：`REVISE BEFORE IMPLEMENTATION`）

- **Blocker**：`BLK-1` `provenance log` 强限 `scope_id` 导致合并回 `main` 或 detached HEAD 全查不到；`BLK-2` 推荐顺序与 `ac task done` 结单门禁冲突。
- **High**：`HI-1` 人工直建 scoped L2 绕过配额与 provenance；`HI-2` `**`/`*` 全匹配 glob 绕过 `DEC-06` L1 零和预算；`HI-3` 指纹按命中而非入选导致裁剪漏注；`HI-4` 宿主 Hook/Bridge 默认不触发路径规则；`HI-5` L2 排序应按特异性降序并排在 `ready_task` 后配子预算；`HI-6` `provenance` 及全部 `ac` 治理子命令未进 `SG-03` 黑名单。
- **Medium/Low**：`MED-1..10` 含 `SCHEMA_VERSION` 升 6、L2 渲染位于 `TRUST_BOUNDARY_NOTICE` 之前、trailer 键名大小写不敏感与 `%x00` 分隔、glob 白名单语法表等。

---

## 四、交叉裁决与定稿记录（2026-12-09 已定稿 RFC v3）

- **共识修改（全部吸收至 `docs/reviews/2026-12-09-eco01-design-rfc.md` v3）**：
  1. `SCHEMA_VERSION = 6` + Migration v6 两条 SQLite `BEFORE UPDATE` 触发器挡死旧写入端；
  2. 非空 `pathGlobs` 仅允许 `L2_WARM` 且一律先入 `proposed`；每条 glob 至少含 1 个字面量路径段；
  3. MCP `carry_prime` 单读连接产生编译、裁剪与实际交付指纹；L2 渲染于 `DYNAMIC_BOUNDARY_MARKER` 后、`TRUST_BOUNDARY_NOTICE` 前，按特异性降序并排在 `ready_task` 后（子预算 ≤600 tokens）；`SessionStart` Hook 默认带降级启用 `changedPaths`；
  4. `provenance trailer` 复用 `completeTask` 共享只读资格判定，推荐顺序改为 `git add → ac verify → ac task done → ac provenance trailer → git commit`；`provenance log` 改为按 `project_id` 同项目内跨 scope 核对并输出 `taskScopeId` / `inCurrentScope`，修正 `git -c ... log` 参数顺序，并将 `provenance` 及全部 `ac` 治理子命令加入 `SG-03` 黑名单；
  5. `.claude/rules` 解析失败整文件进 `rejected` 绝不退化为无 glob 提案；CLI 改用可重复 `--path`；UI 首版不做 L2 置换。
- **分歧辨析与裁决**：
  - `provenance log` 是否跨 scope：采纳 GLM 的 `project_id` 跨 scope 查询 + Codex 的诚实状态区分（`evidence_matched` vs `evidence_matched_other_scope`），兼顾合并后可用性与语义透明；
  - `ac hook delta` 是否接路径：采纳 Codex 精简建议，v1.1 保持原协议不接路径并标明 `pathScopedRulesChecked: false`；
  - Part A/B 是否拆分：用户拍板按 RFC v3 一次性完整交付 v1.1 `[ECO-01]`。
- **最终拍板结论**：**定稿 RFC v3，正式进入 v1.1 `[ECO-01]` 编码实现。**
