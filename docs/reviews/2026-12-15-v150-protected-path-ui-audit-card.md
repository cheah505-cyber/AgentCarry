# v1.5 双盲安全与质量审计裁决单（Schema v8 任务基线锚点 + `allowedProtectedPaths` + `ac ui` 只读统计）

- **日期**: 2026-12-15
- **范围**: Schema v7 → v8（`baseline_git_head_sha`, `allowed_protected_paths_json`）、已提交受保护路径门禁（`PROTECTED_PATH_COMMITTED`）、`ac ui` 只读统计与 `Prime Budget` 面板
- **Round-1 独立双盲结论**: 静态审查 **BLOCK** + 动态黑盒探针（13 项实测）**BLOCK**
- **Round-2 独立双盲复审结论**: 静态/跨版本复审（含 6 项点检）两项 High + 两项 Medium + `R2-L1` 已验证关闭，仅余本裁决单第 45/48 行口径微调（已同步修正）；动态 8 组黑盒探针复审 **PASS_WITH_MINOR_NOTES**
- **当前状态**: Round-1 与 Round-2 全部代码与文档发现项已裁决修复并闭环（`T1–T17` + `local-ui` 4 项测试全绿）

---

## 一、Round-1 发现项裁决与关闭矩阵

| 编号 | 级别 | 来源 | 根因问题 | 修复落盘 | 回归测试 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **B1-Dyn** | Blocker | 动态探针 A2/A3 | `git replace <baseline> <HEAD>` 伪造基线对象使 `git diff` 为空，绕过 `PROTECTED_PATH_COMMITTED` | `src/core/scope/git-scope.ts`: `buildSanitizedGitEnv()` 强制设置 `GIT_NO_REPLACE_OBJECTS=1` 并剥离 `GIT_REPLACE_REF_BASE` | `T7` |
| **B1-Stat** | Blocker | 静态审查 | 报错文案称“unreachable in Git history”，与净树 diff 契约表述不一致 | `src/core/verify/verifier.ts`: 明确为 `missing in local Git object store`，并补充非祖先分叉基线净树 diff 验证 | `T3`, `T13` |
| **H1-Dyn** | High | 动态探针 G2 | 一次性 `--allow-dirty-path` 混入已提交路径白名单，可意外豁免 `.github/workflows/ci.yml` 等已提交篡改 | `verifier.ts` / `workflow.ts` / `provenance.ts`: 彻底解耦 `allowDirtyProtectedPaths` 与 `allowCommittedProtectedPaths`（后者仅取人类持久化 `task.allowedProtectedPaths`） | `T8` |
| **H2-Dyn** | High | 动态探针 B1/L1/L2 | 历史 `in_progress` 无基线任务在未传 `--refresh-baseline` 时执行 `set-policy` 被隐式锚定到 `HEAD` 洗白前置提交；`verify` 对 `null` 基线静默跳过 | `workflow.ts` / `workflow-commands.ts`: 仅 `status === "ready"` 首次自动锚定；`in_progress` 历史任务默认保留 `null`；`--refresh-baseline` 在 TTY 审批中显式告警；`ac verify` 人类输出提示历史基线审计未激活 | `T9` |
| **H1-Stat / M3,M5-Dyn** | High / Med | 静态+动态 | `readLiveGitHeadSha` 吞掉 Git 超时/异常误写 `"UNBORN"`；真 `UNBORN` 首次提交后缺少清晰恢复指引 | `verifier.ts` / `task-repo.ts`: 基于 `rev-parse --is-inside-work-tree` + `symbolic-ref` + `show-ref --verify --quiet` 的语言无关 `UNBORN` 判定，错误一律 fail-closed；提供专用 `UNBORN` + `--refresh-baseline` 恢复指引 | `T10`, `T15` |
| **H2-Stat / M2-Dyn** | High / Med | 静态+动态 R2 | v7 历史 `audit_events.after_json` 幂等重放缺失 v8 字段（`undefined`） | `src/core/db/task-repo.ts`: `normalizeReplayedTaskRecord()` 统一包装全部 7 处幂等重放返回，不改写只追加审计表 | `T12` |
| **H3-Stat / L4-Dyn** | High / Low | 静态+动态 | `ac ui` 详情与内联 `stats` 分属两次 DB 连接，跨快照不一致 | `src/core/stats/stats.ts` + `src/ui/server.ts`: 导出 `computeScopedStatsInReadTx`，在单一 `BEGIN DEFERRED ... ROLLBACK` 事务中原子读取 | `local-ui.test.ts` |
| **M1-Dyn** | Medium | 动态 | `createTask` 先校验后扫密、`setTaskAcceptancePolicy` 未扫 `baselineGitHeadSha`、`validateBaselineGitHeadSha` 回显原始值（违背 `DEC-04`） | `task-repo.ts` + `policy.ts`: 先扫密并落盘 `task.write_blocked_secret`，再做格式校验，移除 `validateBaselineGitHeadSha` 原始值回显 | `T11` |
| **M1-Stat** | Medium | 静态 | `ac ui` 多分支/子目录启动时按 `worktreePath` 命中首条而非当前活跃分支 scope | `src/ui/server.ts`: `selectPreferredScope` 优先调用只读 `resolveBoundScope` 精确匹配当前 `projectId + scopeId` | `local-ui.test.ts` |
| **M2,M3-Stat / M4,L5-Dyn** | Medium / Low | 静态+动态 | `ac ui` 时间窗标签歧义、并发切换乱序覆盖、未拒绝 `allScopes=1&scopeId=...`、错误直接吐 raw JSON | `src/ui/html.ts` + `src/ui/server.ts`: 明确 `Events:` 标签与 `(current)`/`(events)` 区分；增加 `statsRequestSeq`/`detailRequestSeq` 防乱序；冲突参数返回 `400`；`apiGet` 解析 `.error` | `local-ui.test.ts` |
| **M4-Stat** | Medium | 静态 | `--isolated-worktree` 隔离目录被删后未对其提交内容跑 `findUnexpectedCommittedProtectedPaths` | `src/core/verify/verifier.ts`: 在清理 `isolatedDir` 前先评估 `isolatedUnexpectedCommitted` 并与主工作树合并 | `T14` |
| **M5-Stat** | Medium | 静态 | `local-ui.test.ts` 缺严格 DB 零写入断言与真实 v7 DB 读取测试 | `test/local-ui.test.ts`: 增补前后全表计数/版本/哈希/`audit_events.seq` 快照比对与真实 v7 DB 读取断言 | `local-ui.test.ts` |
| **L2/L6/L7/L8** | Low | 静态+动态 | 统一 `UNTRUSTED_ACCEPTANCE_POLICY` 文案；`ac task add --allow-protected-path` 无 `--acceptance` 提前拦截不弹 TTY；清理死分支；`provenance.ts` 路径归一化；同步 `HANDOFF.md` | `task-repo.ts`, `workflow-commands.ts`, `provenance.ts`, `HANDOFF.md` | `T16` |

---

## 二、Round-2 复审新增发现项裁决与关闭矩阵

| 编号 | 级别 | 来源 | 根因问题 | 修复落盘 | 回归测试 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **R2-H1** | High | 跨版本实测 | v7 带 `acceptanceCommand` 的 `createTask` 升级 v8 重放时，因自动采集的 `baselineGitHeadSha` 进入请求指纹而报 `IDEMPOTENCY_CONFLICT` | `types.ts` / `task-repo.ts` / `workflow.ts` / `workflow-commands.ts`: 拆分显式 `baselineGitHeadSha` 与运行时采集 `defaultBaselineGitHeadSha`（后者不参与幂等指纹，仍参与秘密扫描与人类授权校验） | `T12` |
| **R2-H2** | High | Git 夹具实测 | `rev-parse --verify HEAD` 对指向缺失 Git 对象的 40-hex 分支引用仍返回该 SHA 而未确认对象存在 | `src/core/verify/verifier.ts`: `readLiveGitHeadSha` 改为 `rev-parse --verify HEAD^{commit}`，确保提交对象真实存在，否则按真 `UNBORN` 规则或 fail-closed 报错 | `T15` |
| **R2-M1** | Medium | HTTP 实测 | `ac ui` 省略 `--cwd` 时 `options.cwd` 为 `undefined`，`selectPreferredScope` 回退到首条磁盘 scope 而非当前分支 | `src/ui/server.ts`: 服务启动固定 `effectiveCwd = options.cwd ?? process.cwd()` 并统一传入 `/api/projects/:id`、`/api/projects/:id/stats` 与 `/api/doctor` | `local-ui.test.ts` |
| **R2-M2** | Medium | 静态复审 | `selectPreferredScope` 调用 `resolveBoundScope()` 在外层只读事务内另开辅助 SQLite 连接 | `src/ui/server.ts`: 改用纯文件系统/Git 只读推导（`resolveGitContext` + `readExistingManifest` + `readLocalInstanceIdentity` + `deriveScopeId`）直接匹配已加载 `scopes`，零额外 SQLite 连接 | `local-ui.test.ts` |
| **N1 / R2-L2** | Low | 双报告共识 | `T7` 标题含 provenance 但缺 `generateProvenanceTrailer` 断言；`T14` 缺临时 worktree 清理断言；文档对只读事务与临时路径表述需更精确 | `test/v150-protected-path-policy.test.ts`、`HANDOFF.md`、本裁决单：补齐 `T7` provenance 断言与 `T14` worktree 清理断言，精确化文档口径 | `T7`, `T14` |
| **N2 / N3 / N4 / R2-L1** | Low | 双报告共识 | `ready` 自动锚定缺提示语；`findUnexpectedCommittedProtectedPaths` 文案硬编码 `verification`；`ac verify --allow-dirty-path` 未扫密/未清洗；恢复提示含省略号占位符 | `workflow-commands.ts`、`workflow.ts`、`verifier.ts`、`task-repo.ts`: 补 `baseline_note`、中性化 `Refusing protected-path audit:`、为 `--allow-dirty-path` 补前置扫密与终端清洗、统一 `<taskId> --acceptance "<cmd>"` 模板 | `T17` |

---

## 三、已验证不变量与边界说明
1. **已实测覆盖的绕过防护**：自动化测试覆盖 `git commit`、`git mv`、`git commit --amend`、`git replace`、一次性 `--allow-dirty-path` 与 `--isolated-worktree` 内部提交拦截（`T2`, `T7`, `T8`, `T13`, `T14`）；Round-2 动态黑盒复审另独立探针验证了 tree 对象替换、`GIT_REPLACE_REF_BASE` 与 `.git/info/grafts`。
2. **`DEC-04` 秘密门禁**：任务创建、策略更新及 `--allow-dirty-path` 写/验证入口均先扫密并阻断，不回显测试秘密样本或非法 `baselineGitHeadSha` 原值。
3. **只读零写入**：`ac ui`（`/api/projects/:id`、`/api/projects/:id/stats`）与 `ac stats` 在单一只读连接与 `BEGIN DEFERRED ... ROLLBACK` 事务中聚合；`ac task list` / `ac prime` 在只读连接上查询；真实 v7 DB 与 v8 DB 实测 Schema 版本、表行数、任务哈希与审计序号零变动（物理 SQLite WAL 只读打开行为遵循标准 SQLite 约定）。
4. **`DEC-06` / `DEC-07` 与未测项说明**：`.agentcarry/project.toml` 零新增键、`staticPrefixSha256` 稳定；前端 `statsRequestSeq`、`detailRequestSeq` 与纯 DOM `textContent` 渲染三项均已静态审查，自动化测试额外检查 `statsRequestSeq` 字符串存在（未启动真实浏览器做并发乱序模拟）。
