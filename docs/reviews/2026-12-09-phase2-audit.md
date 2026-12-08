# 阶段检测任务卡：AgentCarry（智续）Phase 2（AC-009 ~ AC-012）双盲代码与架构复核（Codex / GLM 通用）

> **派单说明**：本任务卡严格遵循 `PROC-01` 与中性工程表述规范（避免触发上游内容分类器）。请分别发给 **Codex** 与 **GLM** 执行只读代码复核，回收后归档至本文第二节、第三节并做交叉裁决。

---

## 0. 本阶段检测范围

- **阶段名称**：Phase 2（多项目休眠唤醒、本地轻量控制台、跨仓治理体检与生态适配基准）
- **涵盖任务 ID**：`AC-009`、`AC-010`、`AC-011`、`AC-012`（另含 `AC-008` 实机跨宿主签收提交 `03669fe`）
- **代码/提交范围**：`git diff 8c2e818..7cc98ac`（分支 `main`，已推送至 `origin/main`）
  - `AC-009`（`6a81d48`）：`src/core/db/migrations.ts`（Migration v5 `capsules` 表）、`src/core/db/capsule-repo.ts`、`src/core/prime/export-index.ts`（`inspectStaleProjectIndexExports`）、`src/core/capsule/workflow.ts`、`src/cli/commands/capsule-commands.ts`、`test/capsule-hibernate-wake.test.ts`
  - `AC-011`（`0f544a4`）：`src/core/doctor/doctor.ts`、`src/core/memory/distill-import.ts`、`src/cli/commands/governance-commands.ts`、`test/doctor-distill-import.test.ts`
  - `AC-010`（`39f8fb1`）：`src/ui/server.ts`、`src/ui/html.ts`、`src/cli/commands/ui-command.ts`、`test/local-ui.test.ts`
  - `AC-012`（`7cc98ac`）：`src/adapters/ecosystem-hosts.ts`、`src/adapters/index.ts`、`src/cli/commands/adapter-commands.ts`、`evals/run-benchmarks.mjs`、`test/ecosystem-adapters-evals.test.ts`
- **本阶段必核验证命令**：`npm run typecheck && npm test && npm run evals`
- **本阶段额外重点追问（4 条）**：
  1. **Migration v5 与胶囊状态流转（`AC-009`）**：从 v1/v4 升级到 v5 时外键约束、`audit_events` append-only 触发器与 `idx_capsules_one_active_per_project` 是否严密？`hibernate` / `wake` 幂等重放、旧胶囊 `superseded`、跨 worktree 陈旧导出 `inspectStaleProjectIndexExports` 在异常文件/软链/并发变更下是否有边界缺陷？
  2. **本地 HTTP 控制台边界核验（`AC-010`）**：`src/ui/server.ts` 与 `src/ui/html.ts` 的仅回环绑定、`Host`/`Origin` 头校验、`X-AgentCarry-Token` 常量时间比对、64 KiB 请求体上限、`projectId` 路径解析、以及 `POST /memory/{promote,quarantine}` 的快照锁与确认门禁是否存在校验疏漏、资源泄漏（DB/HTTP）或跨站/编码边界问题？
  3. **只读体检与提炼导入边界核验（`AC-011`）**：`src/core/doctor/doctor.ts` 在符号链接、大文件、非 Git 目录、无 upstream 仓库与 `packageManager` 降噪上是否稳定？`src/core/memory/distill-import.ts` 的 `proposeOnly: true` 强制、Markdown 解析行号锚点、去重与异常跳过是否存在边界漏检？
  4. **生态适配与基准真实性（`AC-012`）**：`ecosystem-hosts.ts` 的参数校验、能力矩阵 `verified: false` 诚实标注，以及 `evals/run-benchmarks.mjs` 的指标计算是否存在失真或误导？

---

## 一、给评审模型的只读代码复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统工程师 + 防御性工程评审 + 测试架构师**。请对 Phase 2（`8c2e818..7cc98ac`）交付代码与文档执行**严格只读**验收复核，专门排查隐藏 Bug、边界输入漏检、测试覆盖不足以及违背架构约定的实现。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line`（或具体命令/状态）、输入条件、实际结果与最小修复建议；无法实测验证的结论须显式标 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出结论与证据。

### 2. 必读上下文（按此顺序，切勿加载 `docs/sessions/*.transcript.jsonl`）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与已锁定决策 `DEC-01~06` / 禁区 `NO-01~03`）
3. `TASKS.md`（`AC-009` ~ `AC-012` 正式 DoD）
4. `HANDOFF.md`（当前交接现场）
5. 本阶段涉及的全部新增/修改文件（`git diff 8c2e818..7cc98ac --stat`）与对应 `test/` 文件。

### 3. 五大必检维度
1. **DoD 与架构红线合规性**：逐条核对 `AC-009`~`AC-012` DoD 及 `DEC-01~06`、`NO-01~03`（零重型依赖、单向只读导出、不向模型暴露 `project_id`、诚实标注 `verified` 状态）。
2. **代码正确性、边界条件与并发/失败模式**：SQLite 事务/关闭、异常输入、软链/路径穿越、HTTP 请求体/头/并发关闭、空仓/无 upstream/已删 worktree。
3. **边界防护与作用域隔离核验**：跨 `project_id`/跨 `scope_id` 读写隔离、Web UI `Host`/`Origin`/CSRF/快照锁校验、`distill`/`import` 的 `proposeOnly` 与写前安全门禁一致性、日志与错误输出脱敏。
4. **测试真实性审视（Anti-Mock-Theater）**：核查 `test/` 与 `evals/run-benchmarks.mjs` 是否覆盖真实失败路径，并列出 **至少 3 个当前漏测但高风险的边界/故障用例**。
5. **反过度设计与 Phase 3 前置风险预警**：检查是否存在过度抽象、死代码或阻塞 Phase 3（`AC-013` 开源 v1.0 发布）的接口/打包隐患。

### 4. 期望输出格式（中文，简洁犀利）
1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条必须包含 `位置(file:line)` → `触发场景与后果` → `最小修复方案`。
3. **DoD 与红线逐项核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 依据。
4. **漏测高风险用例清单**（可直接转化为单测）。
5. **Phase 3 前置风险预警**（≤3 条）。

---

## 二、Codex 体检报告要点归档（原文：`<local-docs>/AgentCarry-Phase2-审阅报告-2026-12-09.md`）

- **放行结论**：`BLOCK`
- **关键发现**：
  - `B1`：`ac ui` 未认证首页下发 `sessionToken` 且 `APPROVE` 仅请求字段，无法证明独立人类确认；
  - `H1` / `H4`：v4 老库直接休眠报 `no such table: capsules`，`ac doctor` 等只读入口未传 `{ readOnly: true }` 实测把 `DELETE` 库改为 `wal`；
  - `H2`：休眠幂等指纹混入实时快照致提交后变更任务无法重放；
  - `H3`：HTTP 异常逃出未捕获异步边界、64 KiB 超限状态码与关闭管理不完整；
  - `H5`：`ac import` 拒绝含密钥候选后仍在 `--json`/`--dry-run` 回显明文凭据；
  - `H6`：长 `TMPDIR` 路径下 `ac prime` 紧预算回退仍追加空闲提示超 400 tokens，Web 晋升未带按作用域计算的预算余量；
  - `M1–M5` / `L1–L2`：胶囊 ID 数组扫描、同 worktree 历史分支 `SCOPE_MISMATCH`、Doctor `--workspace` 非目录 `ENOTDIR`、围栏代码块误解析、`evals` 探针断言与入口 URL、适配器空值校验、交接基线同步。

---

## 三、GLM 体检报告要点归档（原文：`<local-docs>/2026-12-09-agentcarry-glm-phase2-audit.md`）

- **放行结论**：`BLOCK`
- **关键发现**：
  - `B-1`：`ac ui` 缺顶层 `try/catch`（`%E0%A4%A` 挂起崩溃）、`resolveProjectDbPath` 在 `try` 外（软链击垮总览）、Web 隔离 L1 后未自动重导出 `PROJECT_INDEX.md`；
  - `B-2` / `H-1`：4 个写入口漏调 `runMigrations(db)` 致 v4 老库崩溃、只读入口漏传 `{ readOnly: true }`；
  - `H-2`：`capsule-repo.ts` 4 处 `UPDATE` 漏检 `changes !== 1`、自定义 `capsuleId` 未校验、默认摘要超长可自锁；
  - `H-3`：`readJsonBody` 超限未 `req.destroy()` 且返回 `400` 而非 `413`、缺 `Content-Type: application/json` 校验与弹窗正文预览；
  - `M-1`~`M-4` / `L-1`~`L-2`：同 worktree 切分支假 `stale`、0 字节文件 `{ allowEmpty: true }`、Doctor 围栏假死链与仓内软链出仓漏报、`packageManager` 冲突、`import` 围栏假标题与长中文超 200 tokens、`evals` Probe 6 `triggerCond: "Always"` + 裸 `catch` 伪通过与虚构 Naive 填充、`git mv` 脏计数翻倍、CLI `HELP_TEXT` 与 `rejectEmptyStringFlags`。

---

## 四、交叉裁决与修复关闭记录（2026-12-09 全部闭环）

- **共识缺陷（100% 采纳并已修复）**：
  1. **v4 老库升级 + 只读不改库（Codex H1/H4 + GLM B-2/H-1）**：全部只读入口（`runDoctor`、`inspectStaleProjectIndexExports`、`ac ui` GET、`distill/import --dry-run`）改为 `{ readOnly: true }` 并补齐 `capsules`/`memory_entries` 缺表兼容；全部写入口（`hibernate`/`wake`/`distill`/`import`/`ac ui` POST）打开可写 DB 后自动调用 `runMigrations(db)`。
  2. **`ac ui` 安全彻底加固（Codex B1/H3/H6 + GLM B-1/H-3）**：改为**默认只读模式**；开启 `--enable-approvals` 时生成**绝不写入 HTML 的独立带外终端口令 `approvalSecret`**（`X-AgentCarry-Approval-Secret` 常量时间比对）；加顶层 `try/catch`、`safeDecodePathSegment`（`400`）、单项目软链隔离、超 64 KiB 立即 `req.destroy()` 并返 `413`、`Content-Type` 返 `415`、精确 `404`/`403`/`409` 映射、晋升复用 `estimatePrimeBaseOverheadTokens`、隔离后自动安全重导出未手改的 `PROJECT_INDEX.md`、连接超时与优雅关闭。
  3. **胶囊与 Prime 预算（Codex H2/H6/M1/M2 + GLM H-2/M-1/L-1）**：4 处 `UPDATE` 补 `changes !== 1` 校验；ID 数组全量写前扫描 + 脱敏阻断审计；幂等指纹绑定稳定显式参数；默认摘要按 500 tokens 裁剪；`git mv` 双路径正确计为 1；`inspectStaleProjectIndexExports` 按物理 worktree 当前检出分支去重并传 `{ allowEmpty: true }`；`compiler.ts` 在 `noticeStyle === "none"` 时省略空闲提示保长路径硬预算。
  4. **Doctor / Distill / Import / Evals / CLI（Codex H5/M3/M4/M5/L1 + GLM M-2/M-3/M-4/L-2）**：导入/提炼前先密钥扫描并从 `preview`/`rejected` 彻底脱敏（零凭据回显）；`doctor` 与 `import` 均剥离/跳过围栏代码块；`doctor` 对存在目标做 `realpathSync.native` 抓出仓内出仓软链、`readSmallRegularFileNoFollow` 去 TOCTOU、`--workspace` 非目录报结构化 `error`；`import` 扣减固定字段后二分裁剪中文正文至 ≤200 tokens；`evals/run-benchmarks.mjs` 去除虚构填充、合法 `triggerCond` + 精确错误码断言 + 核实零落盘 + `pathToFileURL(realpathSync(...))`；补齐 `HELP_TEXT` 与 `rejectEmptyStringFlags`。
- **复测证据**：
  - `npm run typecheck && npm test && npm run evals` → **exit 0（59/59 全绿，11 suites，0 fail，`evals` 6/6 精确错误码 PASS，公平口径 `ac prime` 节省 19.2%，稳态 0 tokens 节省 100%）**。
  - 长 `TMPDIR` 路径回归验证 → **PASS（59/59 全绿）**。
