# 跨模型独立审查决策卡：后 `v1.6.2` 路线排序与大仓性能/扩展性底座（`PERF-SCALE-01` / `R4`）

- **日期**：2026-12-29
- **状态**：`DECIDED`（经两份独立只读双盲外部审查收敛、主线逐项回磁盘源码核验，并由项目负责人拍板执行）
- **基线**：`main@9e41803`（`v1.6.2`，`SCHEMA_VERSION = 10`，MCP 7 工具，`ALLOWED_MANIFEST_KEYS` 6 键）
- **关联审查卡**：`docs/reviews/2026-12-29-perf-scale-and-monorepo-sequencing-review-card.md`

---

## 一、最终裁决摘要（`R4` + 推荐组合 `1A` + 安全收紧）

1. **总体路线（`R4` — 分层解耦、底座先于 Monorepo 代码）**：
   - 双方独立否决 `R2`（仅记文档直奔 Monorepo）与 `R3`（仅做 `git status` 去重），并独立收敛到 `R4`：先分 3 个可独立回滚的小批次（**Batch A1 → A2 → A3**）修完验证完整性、大仓容量与 `prime` 重复扫描底座；Monorepo 目录级**纸面设计/威胁模型可并行**，其**代码实现**以 A1+A2 合入并通过 `PROC-01` 审计为前置门禁。
2. **核心技术组合**：
   - **`H1a`（仅反向数据流修正版）**：在 `recovery.ts` 原槽位采唯一一次原始 `git status --porcelain=v1 -z --untracked-files=all`，向上投影 `--changed` L2 `targetPaths`；`--path` 零改动；将 `probeWorktreeRecoveryFingerprint` 移出 SQLite `BEGIN DEFERRED` 读事务（`compiler.ts` 与 `delta-reminder.ts` 同步收口）。
   - **`H2x + H4b` 折中组合（`1A` — 零临时文件落盘 + 消除真痛点）**：
     - 合并 `git ls-files -v --stage -z` 为 1 次调用 + 纯 `Buffer` 游标扫描（零全量 `.split("\0")` 字符串数组），按命令分设 `maxBuffer`（`ls-files` `128 MiB`、`status` `32 MiB`、`diff --binary` `64 MiB`、小 `rev-parse` `64 KiB`）；**不写任何临时 `diff` 文件到磁盘**；
     - 在 `src/core/scope/path-safety.ts` 新增钉扎 fd 64 KiB 流式哈希 `hashRegularFileUnderRoot`（消除 `Buffer.alloc(maxBytes + 1)` 导致的 2,000 小脏文件 ~8 GB 垃圾分配），将干净树 lockfile/config 上限 `MAX_CONFIG_HASH_BYTES` 从 `1 MiB` 提至 **`32 MiB`**（消除 Monorepo 干净树 >1 MiB `pnpm-lock.yaml` / `Cargo.lock` / `node_modules/.package-lock.json` 硬崩）；脏文件单文件 `4 MiB` / 累计 `32 MiB` 保持不变以守住零落盘与防 OOM 边界，并增加单次快照共享 `20s` 单调工作 `deadlineMs`；
     - 合并索引解析严格 fail-closed，**显式拒绝 unmerged gitlink（`mode === "160000"` 且 `stage !== "0"`）**，保留 `S`/小写隐藏索引位拒绝（样本上限 16 + 精确 `flaggedPathCount`）。
   - **`H3b`（`16 MiB` + `350 ms` 独立子预算片）**：保留 `git log -g --date=unix --format=%H|%gd|%gs` 与 `ino:birthtimeNs` 公式 100% 不变，通过 `min(deadlineMs, now + 350ms)` 防止慢盘 reflog 饿死后续 `git status`；reftable 后端继续保守降级 `UNKNOWN`。
   - **安全、审计、脱敏与 `doctor` 补盲**：修复非 UTF-8/`\` 路径 `DELETED` 篡改盲区、非 UTF-8 symlink target 哈希碰撞、新增 `"VERIFICATION_SNAPSHOT_REJECTED"` 让 `task done` 完整落 `task.complete_rejected` 审计、为 `provenance.ts:269` 加 catch 并统一 CLI stderr 走 `sanitizeCliErrorMessage`、修复 `doctor.ts` 探测失败伪装 `dirtyCount: 0`/`ok: true` 及 `recovery.ts` 失败误渲染 `dirty=0`/`head=UNBORN`。

---

## 二、双盲审查矩阵归因与源码核验

> 依据 L2 规则 `mem_be420a09`，以下逐格归因与 `file:line` 引用均已对照仓库 `main@9e41803` 磁盘源码核实。

| 方案 / 议题 | 审查者 A（GPT） | 审查者 B（Kimi） | 源码核实与最终裁决 |
| :--- | :--- | :--- | :--- |
| **`R1`** 先性能后目录 | 有条件采纳 | 有条件采纳 | 升级为 **`R4`**（不阻塞目录级纸面设计） |
| **`R2`** 仅记文档直奔 Monorepo | 否决 | 否决 | **否决**（`verifier.ts:153,235,269-279,505` 全仓原语硬崩与目录过滤无关） |
| **`R3`** 仅去重 `status` | 否决 | 否决 | **否决**（未恢复 `verify→done→provenance` 验证闭环） |
| **`R4`（双方新提案）** 分层并行 | **采纳** | **采纳** | **采纳**（A1→A2 为 Monorepo 代码门禁，A3 独立，纸面设计并行） |
| **`H1a`** 复用 `git status` | 有条件采纳（防扩大窗口） | 有条件采纳（仅反向数据流） | **采纳反向数据流修正版** + probe 移出 `BEGIN DEFERRED`（`compiler.ts:1365-1395`、`delta-reminder.ts:284-311`） |
| **`H1b`** 保持现状 | 延后 | 否决 | **否决作为主方案**（`claude-code.ts:107` Hook 固定 `changedPaths: true`） |
| **`H2a`** 合并+大缓冲 | 有条件采纳（收敛为 `H2x`） | 有条件采纳（仅取索引子集） | 吸收合并 `ls-files -v --stage -z` + 纯 Buffer 游标 + 分命令 `maxBuffer` |
| **`H2b`** 临时文件流式 | 否决（敏感 diff 落盘风险） | 有条件采纳（仅取 `diff` 子集进 `H2f`） | **本轮否决落盘**（采纳 `1A` 零落盘策略；若未来有 >4 MiB 未提交大二进制刚需再单独评估 `H2f`/`H2c`） |
| **`H2c`** 全链 `async` | 延后 | 延后 | **延后**（4 个同步导出 API + `NodeSqliteAdapter.transaction` 拒绝 Promise） |
| **`H2d`** `diff --raw` 替换 | 否决 | 否决 | **否决**（工作树侧 OID 全 0 且破坏 `contentTreeDigest` 与 `maxVerifyAttempts`） |
| **`H2x`（A 新提案）** / **`H2f`（B 新提案）** | A 采 `H2x`（零落盘，32/16 MiB） | B 采 `H2f`（128 MiB 索引 + `diff` fd 流式） | **取交集 `1A`**：零落盘；合并 `ls-files` `128 MiB` 纯 Buffer、`diff --binary` `64 MiB`、`status` `32 MiB`、小命令 `64 KiB` |
| **`H3a`** 直读 `.git/logs` | 否决 | 否决 | **否决**（`recovery.ts:310-338` `%gd` 语义不可透明等价，且不解决 reftable） |
| **`H3b`** 扩容 `git log -g` | 有条件采纳（`4 MiB`） | 有条件采纳（`16 MiB` + `350ms` 子预算） | **采纳 `16 MiB` + `350 ms` 独立子预算片**，保留原哈希公式与非超时 `degradedReason` |
| **`H3c`** 原样降级 | 延后 | 否决（作目标态） | 仅保留为超 `16 MiB` / 超 `350 ms` 兜底 |
| **`H4a`** 保留阈值 + `doctor` | 有条件采纳（补未知态） | 否决（漏干净树 1 MiB lockfile） | 保留脏文件 `4 MiB / 32 MiB` 上限 + 吸收 `doctor` 未知态修复 |
| **`H4b`** 流式文件哈希放宽 | 延后 | 有条件采纳（64 KiB 钉扎 fd + 32/64/256 MiB） | **部分采纳**：上线 64 KiB 钉扎 fd 流式哈希 + `MAX_CONFIG_HASH_BYTES` 提至 `32 MiB` + `20s` 共享 deadline；脏文件 `4/32 MiB` 暂不放宽 |

---

## 三、开放问题 Q1–Q7 与全部新提案/发现校准清单

> 确保两位审查者提出的所有开放问题、纠偏与额外发现 100% 入账、零遗漏。

| 编号 / 来源 | 议题与核实结果 | 最终裁决与落点 |
| :--- | :--- | :--- |
| **Q1** | 路线排序 | 选 **`R4`**：Batch A1 → A2 → A3，Monorepo 纸面设计可并行，代码实现以 A1+A2 + `PROC-01` 过审为门禁。 |
| **Q2** | `verifier.ts` `ENOBUFS` | 选 **`1A`**（零落盘）：合并 `ls-files -v --stage -z`（`128 MiB`）纯 Buffer 游标 + `diff --binary`（`64 MiB`）+ 结构化 `"VERIFICATION_SNAPSHOT_REJECTED"`。 |
| **Q3** | 合并索引解析与 unmerged gitlink | 严格字节解析（NUL 帧、首个 TAB、tag ∈ `{H,M,S,h,m,s}`、6B mode、40/64 hex OID、stage `'0'..'3'`、无损 UTF-8 路径）；**显式拒绝 unmerged gitlink（`mode === "160000" && stage !== "0"`）**，保留 `S`/小写隐藏位拒绝（样本 ≤16 + 精确计数）。 |
| **Q4** | 长分支 Reflog | 选 **`H3b`**（`16 MiB` + `350 ms` 子预算片）；保留 `birth`/`count`/`fileSig` 公式不变；reftable 维持 `UNKNOWN`。 |
| **Q5** | `ac prime --changed` 复用 `status` | 选 **`H1a` 反向数据流**：`recovery.ts:575` 原槽位单次采样并回调原始结果供 `primeScope` 纯函数投影 L2 `targetPaths`；`primeScope` 与 `delta-reminder.ts` 均把 probe 移出 `BEGIN DEFERRED`；`--path` 零改动。 |
| **Q6** | 大二进制与 lockfile 阈值 | 上线 `path-safety.ts` 64 KiB 钉扎 fd 流式哈希 `hashRegularFileUnderRoot`；干净树 `MAX_CONFIG_HASH_BYTES` 提至 `32 MiB`；脏文件维持 `4 MiB / 32 MiB` + `20s` 共享 deadline。 |
| **Q7** | Monorepo 解耦边界 | 本轮只改目录无关原语；冻结 `deriveScopeId`、`SCHEMA_VERSION = 10`、`ALLOWED_MANIFEST_KEYS` 6 键、全仓 `contentTreeDigest` 契约与 `assertNoNestedManifestAmbiguity`。 |
| **新发现 #1（B）** | POSIX 非 UTF-8 / 含 `\` 路径改写后 `ENOENT → "DELETED"` 篡改盲区（`git-scope.ts:325`、`policy.ts:500-505`、`verifier.ts:181,195-199`） | **纳入 Batch A1**：`verifier.ts` 改用原始 `Buffer` + `isUtf8` + 严格 canonical 校验 fail-closed（不改 `normalizePosixRelPath` 公共导出）。 |
| **新发现 #2（B）** | 非 UTF-8 symlink target 哈希碰撞（`verifier.ts:204,315`） | **纳入 Batch A1**：改用 `sha256Buffer(readlinkSync(..., { encoding: "buffer" }))`，正常 UTF-8 target digest 逐字节不变。 |
| **新发现 #3（B）** | `UnsafeFileError`/`ENOBUFS` 绕过 `task done` 拒绝审计 + `provenance.ts:269` 无 catch + CLI stderr 未脱敏（`workflow.ts:943`、`provenance-command.ts`、`governance-commands.ts`） | **纳入 Batch A1**：新增 `"VERIFICATION_SNAPSHOT_REJECTED"`，快照边界统一包装 `VerificationGateError`；`provenance.ts:269` 加 catch 返回固定脱敏失败；补齐 CLI stderr `sanitizeCliErrorMessage`。 |
| **新发现 #4（B）** | `path-safety.ts:299` 每文件 `Buffer.alloc(maxBytes + 1)` 分配放大（2k 小脏文件约 8 GB） | **纳入 Batch A2**：新增 `hashRegularFileUnderRoot` 复用单次快照 64 KiB scratch，不改 `readSmallRegularBytesUnderRoot` CAS 契约。 |
| **新发现 #5（A+B）** | `doctor.ts:49,191-228` 探测失败伪装 `dirtyCount: 0` / `"DETACHED"` / `ok: true` / exit 0 | **纳入 Batch A2**：`runReadOnlyGit` 显式 `maxBuffer` + `killSignal: "SIGKILL"`；失败时 `dirtyCount: null`、`WS-01` 升 `error`、`branch: "UNKNOWN"`。 |
| **新发现 #6（B）** | `recovery.ts:852,863` 探测失败误渲染 `dirty=0` / `head=UNBORN` | **纳入 Batch A3**：`!statusOk` 显示 `dirty=unknown`、`!headOk` 显示 `head=unknown`，不动哈希输入。 |
| **新发现 #7（A+B）** | 当前源码 `--path-format=absolute` 已要求 Git ≥ 2.31（`git-scope.ts:248,253`） | **纳入 Batch A3 文档收口**：在 `README` / `CAPABILITIES` 显式标注最低 **Git ≥ 2.31** 及 sparse-checkout `verify` fail-closed 边界；同步更新 `docs/ac-adoption-risk-register.md` 100k 基线。 |
| **可选伴随项（B）** | `git-scope.ts:236-267` `resolveGitContext` 合并 3 次 `rev-parse` | **延后或按需评估**：非本轮阻断热点，保持 `resolveGitContext` 简洁稳定，优先保证 A1–A3 最小可靠改动。 |

---

## 四、分批执行清单与红线断言

- **Batch A1**：`src/core/verify/policy.ts`、`src/core/verify/verifier.ts`（无损 Buffer `parsePorcelainZ` + raw buffer symlink + 包装 `VERIFICATION_SNAPSHOT_REJECTED`）、`src/core/provenance/provenance.ts`、`src/cli/commands/provenance-command.ts`、`src/cli/commands/governance-commands.ts` + 单元/红队测试。
- **Batch A2**：`src/core/scope/path-safety.ts`（`hashRegularFileUnderRoot`）、`src/core/verify/verifier.ts`（合并 `ls-files -v --stage -z` 纯 Buffer 解析 + `MAX_CONFIG_HASH_BYTES = 32 MiB` + 分命令 `maxBuffer` + `20s` 共享 deadline）、`src/core/doctor/doctor.ts`、`src/cli/commands/governance-commands.ts` + 单元/回归测试。
- **Batch A3**：`src/core/scope/git-scope.ts`（抽出纯选择器 `selectChangedWorktreePathsFromStatus`）、`src/core/prime/recovery.ts`（单次 status 回调 + `16 MiB` / `350 ms` reflog 子预算 + `currentlyProvable` `unknown`）、`src/core/prime/compiler.ts`、`src/adapters/delta-reminder.ts`（probe 移出 `BEGIN DEFERRED`）+ 文档与压测基线更新。
- **硬红线（全批检验）**：`SCHEMA_VERSION === 10`、`ALLOWED_MANIFEST_KEYS` 6 键、MCP 7 工具、`staticPrefixSha256` 逐字节不变、正常树 `contentTreeDigest` 逐字节不变、`prime`/`search` 零写入零临时文件；发版前须走 `PROC-01` 独立双盲审计。
