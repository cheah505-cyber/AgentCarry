# 多视角独立审查任务卡：后 `v1.6.2` 路线排序与大仓性能/扩展性方案（`ADOPTION-RISK-P1-P3` / `PERF-SCALE-01`）

> **适用说明**：本任务卡供独立外部审查模型（如 GPT / Kimi 等）执行**只读、双盲、多视角独立审查**。内容基于当前仓库真实源码与隔离压测数据，**刻意不预设采纳结论，完全脱敏且不含本机路径或凭据**。

---

你现在是一名独立的外部首席架构师、系统性能专家兼安全评审专家，受邀对开源本地优先 AI Agent 连续性与治理引擎 **AgentCarry (`ac`)** 的后 `v1.6.2` 阶段推进排序及大仓性能/扩展性备选方案进行**只读、多视角独立审查**。

## 一、背景与审查材料

- **当前版本基线**：`v1.6.2` 已发布（`main@9e41803`，`SCHEMA_VERSION = 10`，3-OS CI 全绿，MCP 7 工具静态化完成）。
- **活跃 Backlog**：`ADOPTION-RISK-P1-P3`（参见 `TASKS.md`、`docs/ac-adoption-risk-register.md`），涵盖 P1–P3 采用风险：
  - **P1**：100k+ 文件 / 大量脏树 / 慢速 FS 性能压测与降级加固；Monorepo 目录级作用域隔离与子包 lockfile 覆盖；多 worktree/跨平台路径与验证质量；
  - **P2**：多人协作边界、多 AI 工具规则冲突治理、UX 指标；
  - **P3**：`oc-new` 实验原型成熟度与长期评测。
  - *注：`AC-014`（E2EE 云同步）与 `SEC-CUSTOM-RULES-01` 已按唤醒条件挂起，不在本次审查范围内。*
- **请直接对照以下仓库磁盘源码核实每一条前提，切勿轻信转述**：
  - 治理红线与架构基线：`AGENTS.md`、`PROJECT_SUMMARY.md`、`SECURITY.md`、`TASKS.md`、`docs/ac-adoption-risk-register.md`
  - `ac prime` 编译与双次 `git status` 热点：`src/core/prime/compiler.ts`（L1345–L1405）、`src/core/scope/git-scope.ts`（L94–L111、L362–L414）
  - 只读中断恢复探针与 Reflog：`src/core/prime/recovery.ts`（L24–L31、L294–L370、L386–L454、L535–L624）
  - 版本绑定验证快照与同步调用链：`src/core/verify/verifier.ts`（L26–L40、L113–L121、L144–L166、L232–L255、L491–L496、L570–L576、L1112–L1326）、`src/core/verify/workflow.ts`（L877–L940）、`src/core/provenance/provenance.ts`（L148–L270）
  - 诊断与共存检查：`src/core/doctor/doctor.ts`（L125–L205）、`src/core/doctor/memory-coexistence.ts`
  - 清单与路径安全：`src/core/scope/manifest.ts`、`src/core/scope/path-safety.ts`

---

## 二、最新隔离压测实测基线（Linux `tmpfs`，`<tmpdir>` 全隔离）

| 场景 | 指标 / 命令 | 实测结果 | 观察到的现象 / 瓶颈 |
| :--- | :--- | :--- | :--- |
| **A. 100k 文件（干净树，路径 ~58B）** | `ac init` / `doctor` / `handoff` / `backup` | `206` / `225` / `197` / `214 ms` | 均在预算内 |
| | `ac prime --changed`（cold / warm） | `420 ms` / `412 ms`（`408 tokens`） | 比 `--path` 多 ~100 ms（对应 1 次 `git status` `85 ms`） |
| | `ac prime --path <single>` | `316 ms`（`408 tokens`） | 仅在 `recovery.ts` 执行 1 次 `git status` |
| | `verifier.computeWorktreeContentSnapshot` | `235 ms` | `ls-files -v -z` `5.90 MB`，`ls-files --stage -z` `10.70 MB`（已占 `16 MB` 上限 67%） |
| **B. 100k 文件 + 2,000 脏文件**（1k modified + 1k untracked） | `ac prime --changed` vs `--path` | `529 ms` vs `418 ms` | 优雅降级 `UNKNOWN`（`dirty file cap exceeded (+1745 files)`）；双次 `git status` 在慢速盘/WSL/NFS 上易打穿 `1.5s/2s` 预算 |
| | `verifier.computeWorktreeContentSnapshot` | `1098 ms`（2,001 脏路径） | 正常通过 |
| **C1. 18 MB 追踪二进制修改** | `ac prime --changed` | `303 ms`（`UNKNOWN`） | 优雅降级，不阻塞 |
| | `verifier.computeWorktreeContentSnapshot` | `58.5 ms` 抛 `UnsafeFileError(FILE_TOO_LARGE)` | 命中 `MAX_SINGLE_FINGERPRINT_FILE_BYTES = 4 MB` 阈值限制 |
| **C2. 150k 深路径索引（~105B/路径）** | `ls-files -v -z` / `ls-files --stage -z` | `15.02 MB` / **`21.89 MB`** | `verifier.ts` 直接抛出 **`Error(ENOBUFS)` 硬崩溃**（`runGitBuffer` 固定 `maxBuffer = 16 MB`） |
| **C3. 15,000 条分支 Reflog（> 1 MB）** | `probeWorktreeRecoveryFingerprint` | `93.8 ms`，`branchLineageStatus = "unavailable"`，`count = null` | 撞 `RECOVERY_PROBE_REFLOG_MAX_BUFFER = 1 MB`，长生命周期分支永久降级 `UNKNOWN` |

**额外源码观察**：
- `git ls-files -v --stage -z` 在当前 Git 实测支持合并输出，格式为 `H 100644 <sha> 0\t<path>`；
- `git log -g --reverse -n 1` 实测被 Git 拒绝（`--reverse` 与 `--walk-reflogs` 互斥）；
- `src/core/doctor/doctor.ts:125-137` `runReadOnlyGit` 未显式设置 `maxBuffer`（沿用 Node 默认 `1 MB`）；
- `computeWorktreeContentSnapshot` 及上层 `executeAcceptanceVerification` / `completeScopedTask` / `generateProvenanceTrailer` 全部为**同步导出 API**。

---

## 三、待评审方案空间（中立列举，不预设倾向）

### 维度 1：战略推进排序（`R1`–`R3`）
- **`R1`（先推进大仓性能与扩展性修复，再进入 Monorepo 目录级作用域）**：先完成上述大仓边界修复与回归测试，随后启动 Monorepo 目录级作用域设计评审。
- **`R2`（仅回填 100k 基线文档，直接启动 Monorepo 目录级作用域设计）**：暂不单独实施当前大仓边界改动，直接推进 Monorepo 目录级作用域设计，并在按子目录收敛范围时统一评估扫描开销。
- **`R3`（仅做 `ac prime --changed` 双次 `git status` 去重，其余大仓边界延后）**：仅合并 `prime --changed` 重复的 `git status` 调用，150k 索引与长分支 Reflog 等边界项延后处理。

### 维度 2：四个技术热点的备选解法（`H1`–`H4`）

| 热点 | 备选方案 | 概要（中性陈述） |
| :--- | :--- | :--- |
| **H1：`ac prime --changed` 双次 `git status`** | **`H1a`** | 在 `compiler.ts` 与 `recovery.ts` 之间复用单次 `git status --porcelain=v1 -z --untracked-files=all` 输出 |
| | **`H1b`** | 保持两处独立调用与解耦现状，在文档中说明大仓使用 `--path` |
| **H2：`verifier.ts` `16 MB` `ENOBUFS`（150k 索引 & `diff --binary`）** | **`H2a`** | 保持同步 API；合并 `git ls-files -v --stage -z` 为 1 次调用 + `Buffer` 扫描 + 按命令分设更高的 `maxBuffer`（如 `64 MB` / `128 MB`） |
| | **`H2b`** | 保持同步 API；通过临时文件描述符分块流式扫描 `ls-files` 与 `diff --binary` |
| | **`H2c`** | 将快照计算或其底层改为 `async` + `spawn` 内存流式管道（或新增异步接口） |
| | **`H2d`** | 调整快照算法，用 `git diff --raw --no-abbrev`（对象 OID）等轻量摘要替代全量 `git diff --binary` |
| **H3：`recovery.ts` 长分支 Reflog > `1 MB`** | **`H3a`** | 只读分块读取已校验路径的 `.git/logs/<gitRef>`，解析首行并统计行数，替代 `git log -g` |
| | **`H3b`** | 继续调用 `git log -g`，调大 `RECOVERY_PROBE_REFLOG_MAX_BUFFER` |
| | **`H3c`** | 保持现状，超 `1 MB` Reflog 时按既有机制降级为 `UNKNOWN` |
| **H4：18 MB 二进制 `FILE_TOO_LARGE` & `doctor.ts` `1 MB` 默认 buffer** | **`H4a`** | 维持 `verifier.ts` `4 MB` 单文件 / `32 MB` 累计脏树上限不变；仅给 `doctor.ts` `runReadOnlyGit` 显式配置 `maxBuffer` |
| | **`H4b`** | 在 `verifier.ts` 改用流式 SHA-256 哈希以放宽或重构单文件 `4 MB` / 累计 `32 MB` 上限；同时补齐 `doctor.ts` `maxBuffer` |

---

## 四、审查纪律与不可违反红线

1. **严格独立与反从众**：不要迁就上述任何方案命名；如果你发现更优的组合或未列出的方案（请记为 `R4+` / `H*x`），请明确提出。
2. **证据优先**：每一项缺陷、竞态、绕过路径或兼容风险须给出精确 `file:line` 锚点与触发条件；若为推断请明确标注。
3. **严格只读**：本次审查不修改任何仓库文件或本地状态。
4. **必须逐项校验既定红线**：
   - **`DEC-03`**：核心表保留稳定 ID、作用域、`revision`、`content_hash` 与同事务 `audit_events`；
   - **`DEC-04`**：安全边界由代码强制，绝不弱化防篡改校验、路径穿越/软链防护、只读 `ac prime` 不变量（**严禁在 `prime` / `search` 读路径写 SQLite 或任何临时/sidecar 文件**）与秘密脱敏；
   - **`DEC-06`**：`ac prime` `staticPrefixSha256` 逐字节稳定、`ALLOWED_MANIFEST_KEYS` 零破坏性新键、MCP 7 工具上限、零重型基础设施；
   - **`DEC-07`**：质量零退化硬前提（不得为提速削弱正确性、防篡改严格度、验证证据可靠性或排错可读性）。

---

## 五、请从以下 5 个独立视角深审

1. **视角 A — 战略优先级与产品 ROI（Strategy & Sequencing）**
   - 结合 `v1.6.2` 刚发布的节奏、`ADOPTION-RISK-P1-P3` 整体目标与社区采用痛点，评估 `R1` / `R2` / `R3`（或 `R4+`）哪个是最优推进顺序？哪些优化现在做会被后续 Monorepo 目录级作用域返工，哪些属于必打底座？
2. **视角 B — 安全红队与完整性边界（Security & Integrity Red-Team）**
   - 重点审计：`H2a`（`git ls-files -v --stage -z` 合并解析在 unmerged stage 1/2/3、submodule `160000`、`assume-unchanged` / `skip-worktree` 组合下的绕过风险；大 `maxBuffer` 的内存 DoS 边界）、`H2b`（临时文件隐私泄露/symlink/残留）、`H3a`（直读 `.git/logs/<ref>` 的路径安全、TOCTOU、伪造 reflog 注入）与 `H1a`（复用 `git status` 是否破坏 `recovery.ts` 的 post-sample HEAD/ref 一致性校验）。
3. **视角 C — 正确性、协议兼容与边界退化（Correctness & Compatibility）**
   - 核查 `contentTreeDigest`、`worktreeFingerprint`、`branchReflogBirth` 在升级前后（已存在 `in_progress` 任务验证证据、既有 recovery checkpoint）是否会出现意外失效或静默误判 `FRESH`。
   - 核查 Git 版本与后端差异（Git 2.25–2.47、SHA-256 仓库、Git 2.45+ reftable 后端无 `.git/logs/<ref>` 物理文件、斜杠分支名如 `feat/a/b`、空 reflog message、Windows CRLF）。
4. **视角 D — 性能工程与跨平台可靠性（Performance & Cross-Platform Ops）**
   - 对比 `tmpfs` 合成基线与真实慢速磁盘 / macOS APFS / Windows NTFS / WSL2 `/mnt/c` / NFS 的行为差异；评估 `recovery.ts` 最多 8 次串行 `git` 子进程链在慢速 FS 上的真实超时风险，是否有更高杠杆的子进程削减机会？
   - 评估 `H2a` vs `H2c` 在 100k–500k 文件、数千脏文件与 3-OS CI 下的真实内存、耗时与维护复杂度。
5. **视角 E — 架构克制与最小改动原则（Minimalism & Anti-Bloat）**
   - 识别各候选方案中的过度设计或欠设计风险，对比 API 影响面、维护复杂度与实际收益，给出最小可靠切分建议。

---

## 六、开放问题 Q1–Q7（请逐项明确裁决，不得和稀泥）

- **Q1（路线排序）**：在 `R1`、`R2`、`R3`（或你提出的 `R4+`）之间选哪一个？为什么？
- **Q2（`verifier.ts` `ENOBUFS` 解法）**：在 `H2a` / `H2b` / `H2c` / `H2d`（或新方案）之间选哪个？并说明所选方案在内存上限、隐私/临时文件、API 兼容与 3-OS 可靠性上必须满足的前置约束。
- **Q3（`git ls-files -v --stage -z` 合并解析）**：如果合并 `-v` 与 `--stage`，在 unmerged 冲突条目（stage 1/2/3）、gitlink（`160000`）、隐藏索引位（小写/`S`）及路径含特殊字符时，解析逻辑必须满足哪些精确不变量？如果不建议合并，请说明原因。
- **Q4（Reflog > `1 MB` 解法）**：在 `H3a` / `H3b` / `H3c`（或新方案）之间选哪个？不同解法应如何兼顾与既有 checkpoint 的哈希兼容、Git reftable 后端、斜杠分支名和空消息？
- **Q5（`ac prime --changed` 复用 `git status`）**：在 `H1a` 与 `H1b` 之间选哪个？若采纳 `H1a`，在 `compiler.ts` SQLite 事务与 `recovery.ts` post-sample HEAD/ref 复验之间应如何划分数据流与超时预算，才能保证零 TOCTOU 且不影响 `--path` 路径？
- **Q6（大二进制脏文件阈值）**：`H4a` 还是 `H4b`？请给出明确边界理由。
- **Q7（与 Monorepo 目录级作用域的解耦/衔接）**：无论本轮先做还是后做，现在的大仓性能工作与后续 Monorepo 目录级作用域之间应如何划界，才能避免二次返工？

---

## 七、强制输出格式

请严格按以下 6 部分输出，结论先行、简洁犀利：

1. **总体裁决摘要**（≤8 行：你独立选出的路线 `R*` 与技术组合 `H1*`–`H4*`，明确否决项及核心依据）
2. **备选方案独立评估矩阵**（表格：`方案 | 独立结论(采纳/有条件采纳/延后/否决) | 核心收益 | 最致命风险或硬伤 | 前置条件`）
3. **五视角关键发现清单**（表格：`严重度(Must-Fix/Should-Fix/Risk) | 视角 | 涉及方案 | 具体问题/攻击链与 file:line 锚点 | 最小必要防线`）
4. **开放问题 Q1–Q7 逐项裁决**（逐条给出明确结论 + 一句话依据）
5. **最小执行清单与否决项（Do / Don't）**（列出推荐立即落地的文件级改动清单，以及明确不做的事项）
6. **最小可复现验收标准（DoD）**（列出必须通过的正面测试、红队负面/边界测试及压测指标门槛）
