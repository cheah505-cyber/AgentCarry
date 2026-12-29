# 跨模型独立审查决策卡：Monorepo 目录级作用域、子包 Lockfile 与 Sparse-Checkout 边界（`M5` + `L1`/`L4` + `SP1`）

- **日期**：2026-12-29
- **状态**：`DECIDED`（经两份独立只读双盲外部审查达成高度共识、主线回磁盘源码逐项核验，并由项目负责人拍板采纳选项 1）
- **基线**：`main@77e9a21`（`v1.6.2` + `PERF-SCALE-01` 本地提交，`SCHEMA_VERSION = 10`，MCP 7 工具，`ALLOWED_MANIFEST_KEYS` 6 键）
- **关联审查卡**：`docs/reviews/2026-12-29-monorepo-dir-scope-review-card.md`

---

## 一、最终裁决摘要

1. **核心架构组合：`M5`（保留 `M0` 单 worktree×branch `scope_id` 与全工作树证据内核 + 零 Schema/零新键防呆与召回加固 + 多 worktree 剧本）+ `L1`（沿用既有 `verify_input_paths`）+ `L4`（准入防呆与跨生态保护对齐）+ `SP1`（维持 `skip-worktree` fail-closed）**。
2. **明确否决 7 项高风险/伪隔离方案**：
   - 否决 **`M1`**（目录进 `scope_id`：只拆任务队列不拆全树磁盘与验收互失效，撞 `scopes` 5 列 UNIQUE、跨 scope 关系禁令、项目级 capsule 互踩、MCP 根单进程绑定与 `git mv` 孤儿化）；
   - 否决 **`M2`**（嵌套 `.agentcarry/project.toml` 独立项目：复制兄弟 `project_id` 即静默劫持 scope，嵌套清单不受保护且 `restore`/`provenance` 硬编码根清单）；
   - 否决 **`M4`**（局部目录 `contentTreeDigest`：修改目录外共享源码/配置会稀释验收，且破坏 `VerificationEvidence.schemaVersion = 1` 兼容）；
   - 否决 **`L2`**（按 `cwd` 向上回溯 lockfile：快照依赖调用者 `cwd`，导致子目录 CLI 与根 MCP 摘要不一致）；
   - 否决 **`L3`**（解析生态 workspace 依赖图：撞 `DEC-06` 防万能外部格式解析器红线，且无法证明任意验收命令真实输入闭包）；
   - 否决 **`SP2`**（cone 本地豁免 `S`：验前缩 cone 留干净 `git status` 可在磁盘少跑测试自证通过，违反 `DEC-07`）；
   - 否决 **`SP3` 原文**（现有 `--isolated-worktree` 先在主树 `preSnapshot`/`postSnapshot` 与 `done` 三处拒 `S`，不能宣称为 sparse 解法）。
3. **明确延后项**：持久化任务标签 `M3`（待真实痛点样本 + 正规 Schema v11 RFC）、独立只读输入覆盖诊断命令（GPT 版 `L4`）与显式全量物化隔离验收 `SP4`（待 ≥2 个真实 sparse 受阻样本 + 独立 RFC + `PROC-01`）。
4. **零破坏红线冻结**：维持 `SCHEMA_VERSION = 10`、`ALLOWED_MANIFEST_KEYS` 6 键、MCP 7 工具与静态 `tools/list`、`staticPrefixSha256` 逐字节不变、正常既有仓 `contentTreeDigest` 逐字节不变。
5. **同期收口 5 处磁盘证实的现行代码缺陷**（全部零 Schema、零 manifest 新键、零 MCP 变更），与 `77e9a21` 一并走发版前 `PROC-01` 独立双盲代码审计（`9e41803..HEAD`）。

---

## 二、双盲审查矩阵归因与源码核验

> 依据 L2 规则 `mem_be420a09`，以下逐格归因与 `file:line` 引用均已对照仓库 `main@77e9a21` 磁盘源码核实。

| 方案 / 议题 | 审查者 A（GPT） | 审查者 B（Kimi） | 源码核实与最终裁决 |
| :--- | :--- | :--- | :--- |
| **`M0`** 单 worktree scope | 采纳（并入 `M5`） | 有条件采纳（内核并入 `M5`） | **采纳内核并入 `M5`**（`git-scope.ts:288-309`、`init.ts:640-742`） |
| **`M1`** 目录进 `scope_id` | 延后（须完整身份迁移） | 否决（假隔离） | **否决进入当前路线**；真实并行隔离用多 `git worktree` |
| **`M2`** 嵌套 manifest 独立项目 | 否决 | 否决 | **否决**（`manifest.ts:471-492` 保持嵌套拒绝） |
| **`M3`** 任务标签/路径过滤 | 有条件采纳（非持久化视图；持久化另审） | 延后（`tasks` 无标签列，须 v11） | **延后**（待真实样本 + 正规 Schema v11 RFC） |
| **`M4`** 局部 `verify` 证据 | 否决 | 否决 | **否决**（正式证据维持全工作树 `contentTreeDigest`） |
| **`M5`（双方新提案）** 单 scope 内核 + 加固与剧本 | **采纳** | **采纳** | **采纳** |
| **`L1`** 既有 `verify_input_paths` | 采纳 | 采纳（配 `L4` 防呆） | **采纳**（专门补 gitignored 输入闭包） |
| **`L2`** 按 `cwd` 向上回溯 lockfile | 否决 | 否决 | **否决**（破坏快照 `cwd` 无关纯函数性） |
| **`L3`** 解析 workspace 依赖图 | 否决 | 否决 | **否决**（违反 `DEC-06` 禁万能解析器） |
| **`L4`（双方新提案）** | A：有条件采纳只读覆盖诊断 CLI（Phase 1） | B：**采纳**准入拒 glob + `absent` 提示 + 保护对齐（阶段 0） | **首期落地 B 版 `L4`**（防呆与跨生态保护对齐，零新命令）；A 版只读覆盖诊断 CLI 按痛点门槛延后 |
| **`SP1`** 维持 `S` fail-closed | 采纳 | 采纳 | **采纳**（`verifier.ts:369-375` 维持 `GIT_INDEX_FLAGGED_PATHS`） |
| **`SP2`** cone 本地豁免 `S` | 否决 | 否决 | **否决** |
| **`SP3`** 现有 `--isolated-worktree` 承接 sparse | 否决 | 否决 | **否决原文**（`verifier.ts:1418,1547`、`workflow.ts:935` 三处主树拒 `S`） |
| **`SP4`（双方新提案）** | A：独立完整 worktree 正式验收（采纳） | B：显式全量物化隔离验收（延后） | **文档落地 A 版完整 worktree 验收剧本**；B 版全量物化隔离验收延后待真实样本 |

---

## 三、开放问题 Q1–Q8 与全部新发现校准清单

| 编号 / 来源 | 议题与核实结果 | 最终裁决与落点 |
| :--- | :--- | :--- |
| **Q1** | 目录作用域模型 | 选 **`M5`**（`M0` 内核 + 零 Schema 防呆/召回加固 + 多 worktree 剧本）；否决 `M1`/`M2`/`M4`；延后 `M3`。 |
| **Q2** | 跨包修改与目录外受保护路径 | 单任务、单 scope、全仓 dirty + baseline→HEAD committed 保护检查；合法跨包修改由人类精确 `--allow-protected-path` 批准（上限可提至 `128`，保持禁 glob 与 TTY 门禁）。 |
| **Q3** | `M4` 验证证据闭合范围 | 正式证据维持全工作树 `contentTreeDigest`（测试命令可按包局部执行，证据不局部失明）。 |
| **Q4** | Manifest 6 键与 Schema v10 | 首期零 Schema 变更、零 manifest 新键、零 MCP 变更、`staticPrefixSha256` 逐字节不变。 |
| **Q5** | 目录重命名与 `scope_id` 稳定性 | 目录路径不进入 `scope_id`；`git mv` 保留历史任务/Handoff/provenance，在途证据合理 stale 重跑并人工更新路径引用。 |
| **Q6** | MCP 7 工具与 `cwd` 绑定 | 单 MCP 进程固定启动 scope，7 工具不变；任何参数（`paths`/`task_id` 等）永不参与切换 scope；独立并行 Agent 使用独立 worktree 与独立 MCP 进程。 |
| **Q7** | 子包 Lockfile 策略 | 选 **`L1` + B 版 `L4`**；tracked/未忽略子包 lockfile 本已由全树快照覆盖，gitignored 输入用 `verify_input_paths` 精确声明；既有未改仓 `contentTreeDigest` 逐字节不变。 |
| **Q8** | Sparse-Checkout 策略 | 选 **`SP1` + A 版 `SP4` 文档剧本**（完整非稀疏 worktree 正式验收）；否决 `SP2`/`SP3` 原文。 |
| **新发现 #1（B）** | `verify_input_paths` 未拒 `*?[]{}` 静默记 `"ABSENT"`（`manifest.ts:144-150`） | **纳入本轮实施**：`validateVerifyInputPaths` 拒 `*?[]{}`；`verify` 输出显式提示 `absent` 输入路径。 |
| **新发现 #2（A+B）** | 跨生态保护不对称 + >4 MiB 脏 lockfile 卡死 & `stage` 报错文案误导（`policy.ts:551-566`、`verifier.ts:46,456,817`） | **纳入本轮实施**：`PROTECTED_BASENAMES` 补 `cargo.lock`/`uv.lock`/`poetry.lock`/`go.sum`/`pipfile.lock`/`gemfile.lock`/`composer.lock`/`flake.lock`/`pnpm-workspace.yaml`/`go.work`；`MAX_ALLOWED_PROTECTED_PATHS` 32→128；白名单脏锁文件单文件上限对齐 `32 MiB`（共享累计 `32 MiB` 与 20s deadline）；去掉报错文案误导的 `stage`。 |
| **新发现 #3（B）** | `--local-only` 验前非交互削弱 manifest 闭包策略（`task-repo.ts:1211-1260`） | **纳入本轮实施**：人类策略事件 `payload` 写入 `policyManifestClosureDigest`（零 Schema 变更）；`verify`/`done`/`in_progress provenance` 在存在锚点时强比对当前 manifest 闭包摘要（并保护存量任务兼容性与明确重锚提示）。 |
| **新发现 #4（B）** | `restore.ts:763-795` canonical 校验遗漏表列/内联 UNIQUE/FK 与 `schema_migrations` 连续性 | **纳入本轮实施**：补齐逐表 `table_info`、`index_list`/`index_info`（含 `origin='u'`）、`foreign_key_list` 与 `schema_migrations` 连续 `1..expectedSchemaVersion` 校验。 |
| **新发现 #5（A+B）** | `--changed` 前 64 截断漏尾部包 L2 规则（`compiler.ts:1430`）；`--isolated-worktree` 忽略闭包错配（`verifier.ts:1482-1496`）；`memory lint` 手动 `S` 判定（`anti-rot.ts:184-206`）；`SECURITY.md:74` `done` trailer 表述纠偏 | **纳入本轮实施**：`prime --changed` L2 匹配候选上限解耦至 512（投递仍受 600 token 与 64 槽约束，`staticPrefixSha256` 不变）；`--isolated-worktree` 在存在非空 `verify_input_paths` 时 fail-closed 拒绝（local-only 无 `verify_input_paths` 兼容既有契约并明确边界）；`memory lint` 核对真实 `core.sparseCheckout=true`；修正 `SECURITY.md:74` 并补充 Monorepo 实战剧本。 |

---

## 四、实施批次与发版前门禁

1. **核心加固实现**（均零 Schema、零 manifest 新键、零 MCP 变更）：`manifest.ts`、`policy.ts`、`verifier.ts`、`task-repo.ts`、`workflow.ts`、`provenance.ts`、`restore.ts`、`compiler.ts`、`anti-rot.ts`、`SECURITY.md`、`docs/CAPABILITIES*.md`、`docs/ac-adoption-risk-register.md` + 单元与红队回归测试。
2. **验证与发版门禁**：全量 `npm run typecheck`、`npm test`、`npm run evals`、`npm run test:eval-gates`、`ac doctor` 全绿；发版前须按 `PROJECT_SUMMARY.md` `PROC-01` 对 `9e41803..HEAD` 完成独立双盲代码审计并绑定 `audited_range`。
