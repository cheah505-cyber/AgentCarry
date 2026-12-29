# AC 采用风险登记与多视角建议

> **状态标注（`v1.6.0` M1–M5 阶段收口 / `PROC-02` 强制要求已 `superseded` · 2026-12-26）**：
> 1. **已落地 P0 收口（`v1.5.0` → `v1.6.0`）**：完整威胁模型、L0–L3 放行表与不保证事项已写入 [SECURITY.md](../SECURITY.md)；`ac backup` / `ac backup verify` 与极简安全 `ac restore`（含 `.ac-restore.lock`、覆盖前强制前置备份、防漂移身份校验、交互 TTY `--force` 门禁）已交付（见 [docs/offline-backup-restore.md](offline-backup-restore.md)）；异步审批票据队列 + 本地 Web UI 审批 + Linux `zenity` 弹窗（M1）、确定性中断恢复与只读恢复快照（M2）、`ac setup --profile minimal|repo` 与 `ac init --local-only`（M4）、6/6 反向变异负面测试与密钥扫描扩展（M5）、以及可选 CLI 专属 `ac handoff save --expected-handoff-id` 乐观锁（`HANDOFF-CAS-01`，随 `v1.6.0` 交付，`4322a81`）均已通过 3-OS CI 与 CodeQL；三档分级宿主矩阵已写入双语 `README` 与 `docs/CAPABILITIES*.md`。
> 2. **已收敛 `v1.6.1` 审批体验与受保护路径收口方向（2026-12-26）**：经双盲独立审查裁决（[2026-12-26-tty-approval-friction-decision-card.md](reviews/2026-12-26-tty-approval-friction-decision-card.md)），冻结 `v1.6.0`（Schema v10 不变），将结构化审批回执、独立只读 `ac approvals wait`、`ac ui` 多项目待批导航微调及 `PROTECTED_PATH_RES` 补盲归口 `APPROVAL-WAIT-01`（`v1.6.1`，零迁移）；否决 S3/S4-WebAuthn/S5/无 TTY 后台审批守护。
> 3. **`superseded` 条款**：文末原“每一项产品化能力都必须遵循 `PROC-02`（七文档/文档门禁）”与默认 7 根级文档要求已于 2026-12-16 裁决降级为可选参考并 **`superseded`**（见 `docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md` §6）。
> 4. **Monorepo 阶段 2 收口（2026-12-29）**：经双盲独立审查裁决（[2026-12-29-monorepo-dir-scope-decision-card.md](reviews/2026-12-29-monorepo-dir-scope-decision-card.md)），采纳 **`M5` + `L1`/`L4` + `SP1`**（维持单 worktree×branch `scope_id`、Schema v10、6 键 manifest、MCP 7 工具与全工作树 `contentTreeDigest`，否决目录进 `scope_id` 的假隔离 `M1`、嵌套独立项目 `M2`、局部证据 `M4`、`L2`/`L3` 与 `SP2`/`SP3`），同期补齐 `verify_input_paths` 禁 glob、`--local-only` 闭包策略人类锚定、跨生态锁文件/工作区保护、>4 MiB 脏锁流式哈希、`restore` 逐表结构与连续迁移校验及 `prime --changed` 512 路径 L2 召回；持久化任务标签 `M3` 与显式全量物化隔离验收 `SP4` 延后待真实痛点样本。
> 5. **P1/P2 可观测与规则源治理增量收口（2026-12-29，`ADOPTION-RISK-P1-P3` 切片 A/B，零迁移）**：`ac doctor` 新增只读多宿主规则源清单与按宿主会话聚合的常驻预算/未桥接入口/跨源逐字重复行诊断（`DOC-02`，覆盖 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md`、`.github/copilot-instructions.md`、`.cursor/rules/*.mdc`、`.claude/rules/*.md` 与 L0 全局配置；仓内与默认 L0 全局路径逐段拒绝 symlink，显式 `--global-config` 通过 `O_NOFOLLOW` 拒绝叶节点 symlink，并强制有界目录遍历与 `2 MiB` 扫描预算）；`ac stats` / `ac ui` 复用 Schema v10 既有数据新增只读验证耗时分布（`avg`/`p50`/`p95`/`max` ms）与人工审批介入统计（`approved`/`rejected`/`expired`/`pending`，兼容 pre-v9 旧库），并同步补齐 [CAPABILITIES.md](CAPABILITIES.md) / [CAPABILITIES.zh-CN.md](CAPABILITIES.zh-CN.md) 验收覆盖责任边界与版本对齐。
> 6. **跨平台 3-OS 延迟基线实测回填（2026-12-29，切片 C · GitHub Actions Run `52498471916`）**：通过手动 `workflow_dispatch`（[.github/workflows/perf-cross-os.yml](../.github/workflows/perf-cross-os.yml)，Node `v24.24.0`，`iterations=15`，50 文件 C18 基准）采集 Linux / macOS APFS / Windows NTFS 真实 p50/p95 基线并写入 §3。
> 7. **`v1.6.5` 规则桥接与验证质量可观测闭环（2026-12-29，零迁移，`PROC-01` 签收 `50b17ab..1c46ff1`）**：`ac setup` / `--uninstall` 新增对既有次级宿主规则文件（`CLAUDE.md`、`GEMINI.md`、`.github/copilot-instructions.md`、`.windsurfrules`、`.clinerules`）的可逆短指针桥接（永不新建缺失文件、`--profile minimal` 零宿主写入、`--host` 申请/卸载对称隔离、symlink/`>128 KiB`/`approvedPlan` 篡改与并发漂移 fail-closed、CRLF/BOM/空文件逐字节还原），同步在 `ac doctor` 识别桥接状态并加固全局 L0 `>512 KiB` 截断披露与超 `512` 条目目录确定性跳过披露；`ac stats` / `ac ui` 零迁移新增验证首通质量（`firstPass`）与编译期穷尽 5 桶 `task.complete_rejected` 拒绝归类（`rejectionCategories`，`sum === completeRejected`）及 XSS-safe 规则源健康面板。
> 8. **3-OS 大仓规模跨平台延迟基线实测回填（2026-12-29 至 2026-12-30，GitHub Actions `perf-cross-os.yml` Run `52531977815` / `52596348070`，Node `v24.24.0`）**：扩展 `evals/perf-benchmark.mjs` 与 `perf-cross-os.yml` 支持 `50` / `10k` / `50k` / `100k` 真实分包检出与 `--dirty` 脏树测试，已采集 **10,000 文件 + 15 脏文件**（Run `52531977815`，3-OS PASS）与 **100,000 文件 + 15 脏文件**（Run `52596348070`，3-OS PASS，基于 `v1.6.7`）Linux / macOS APFS / Windows NTFS 三平台完整真机基线并写入 §3；未落地远期方向仅剩多人协作/团队外部审批身份、跨机同步（`AC-014` 挂起）、WSL2 `/mnt/c` / NFS 网络挂载慢速 FS 压测、以及外部 `oc-new` 原型成熟度，不声称已具备相关保障。
> 9. **`v1.6.6` 边界加固、多宿主诊断与直连 Prompt-Cache 探针收口（2026-12-30，零迁移，`PROC-01` 签收 `997358f..44ac1f4`）**：`ac setup` 合并后 `128 KiB` UTF-8 硬上限、围栏外畸形 bridge 标记 fail-closed、`serializeJsonWithinSetupLimit` 紧凑 JSON 卸载防膨胀与 5 处超限拒绝文案统一；`ac doctor` 新增只读无 Shell Node `>=24` / Git `>=2.31` 运行时探测（ANSI/Bidi 净化）与 `--verbose` 逐文件规则源清单、`ac setup` 预览/应用分项排错引导；`evals/agent-bench` 新增零依赖直连 API Prompt-Cache 遥测与 `cli.mjs cache-probe`（完整脱敏与错误披露），已随 `@agentcarry/cli@1.6.6` 发布上线（OIDC + Sigstore provenance `logIndex=4632161570`）。
> 10. **`v1.6.7` 只读备份清单、状态健康诊断、Web UI `413 + Connection: close` 与死代码/CI 收口（2026-12-30，零迁移，3 轮双盲 `PROC-01` 签收 `b1d0522..a24223f`）**：清理全仓 11 处死代码并启用 `tsconfig.json` `noUnusedLocals: true`；修复未消费 body 拒绝与 `413` 超大请求体在 Windows 下的 `fetch ECONNRESET`（`readJsonBody` 改 `req.pause()` 并发送 `Connection: close`，移除测试 `.catch()` 掩盖）；基于纯文件系统/Git `resolveLocalProjectBinding` 新增零 SQLite 打开的 `ac backup list`（支持 `chmod 0555` 只读目录、symlink fail-closed、512 项有界扫描、`parseManifestStrict` 顶层与嵌套 `scopes[]` 拒控制字符/空串），并在 `ac doctor --verbose` 与 XSS-safe `ac ui` 展示 `Runtime` + `State DB`/`Backups`（只读 state 目录保留 `initialized: true` + `stateHealth` 并告警 `DOC-05`）；`evals/agent-bench` 非 2xx 流式读取在全部非 EOF 退出路径无条件 `reader.cancel()`；4 个 GitHub Actions 工作流全面升级至 Node 24 原生 `@v7` 且 `release.yml` 收敛为 `contents: read` + `id-token: write`，3-OS CI Run `52590668039` **4/4 PASS**，已随 `@agentcarry/cli@1.6.7` 发布上线（OIDC + Sigstore provenance `logIndex=4633988007`）。

## 优先级总览

| 优先级 | 主题 | 最小要求 |
|---|---|---|
| P0 | 威胁模型与真实性边界、状态备份/迁移、人工审批身份 | 对外说明不保证安全/合规；备份可恢复；升级可回滚；TTY 不是强身份 |
| P1 | Monorepo/多 worktree/跨平台作用域、验证质量、支持矩阵 | 目录级边界与性能实测；验收覆盖/稳定性说明；每宿主能力事实表 |
| P2 | 多人协作、规则冲突、产品指标与最小档位 | 明确单人本地定位；冲突检测；首次可用时间等可观测指标 |
| P3 | `oc-new` 原型成熟度与长期评测 | 标注实验原型；跨平台/安装/卸载/CI 与真实工程评测 |

## 1. 安全与威胁模型视角（P0）

- **人工审批不是强身份证明**：`--human-approved-policy` 依赖交互 TTY，不能证明具体批准人，也无法阻止同操作系统用户伪造终端；不得把 AC 证据称为不可抵赖、合规或强审计。
- **本地 SQLite 可被同 UID 修改**：append-only 事件日志和内容哈希不等于外部防篡改锚点；高合规需求需要外部审批/签名/服务端审计，不能仅靠本地 DB。
- **仓库文档可能是不可信输入**：第三方仓库的 `AGENTS.md`/README/Issue 可能包含 Prompt Injection；接入陌生仓库时需隔离、最小权限和明确数据出口。文档中的信任边界声明不能让模型自动免疫注入。
- **Hook/MCP 是高权限面**：自动 Hook、`ac mcp`、插件和自定义命令可能执行 shell、读密钥、写文件或访问网络；必须列出副作用、默认最小权限、可审计、可停用，并避免自动全局配置。
- **Fork/缓存不是数据隔离**：空历史 Fork 只控制继承聊天并复用缓存路由，不保证模型账户、服务端缓存、文件系统或持久化记忆隔离；敏感任务需独立会话/账户策略。
- **`ac verify --show-output` 与 `ac prime` 的输出边界**：验证原始终端输出、任务文本、handoff、L2 规则都会进入日志或模型上下文；需默认脱敏、限制留存、明确数据发送范围。
- **建议**：先发布 AC 的威胁模型与“不保证事项”，再决定认证/审计产品功能；审批若用于团队必须引入可验证身份与分离职责。

## 2. 状态可移植性、备份与升级视角（P0）

- AC 任务/交接/验证证据/审计事件在 `~/.agentcarry/.../state.db`，**不随 Git clone 迁移**；换机器、队友、CI 默认不可见。
- SQLite WAL 模式下直接复制 `state.db` 可能与 `-wal/-shm` 不一致；备份应使用 SQLite 备份/checkpoint 流程，恢复必须演练。
- AC 升级可能触发 Schema 迁移；旧版本未必能打开新版本数据库。需要升级前备份、迁移测试、兼容窗口、失败回滚和明确的不可逆步骤。
- CI 只能执行项目测试/文档检查，不能在缺少 AC 状态时声称验证了 AC 证据；需要明确本地验证与 CI 的职责边界。
- 需定义数据生命周期：哪些可导出、哪些只读投影、哪些永不提交、如何删除/保留/隐私清理，状态目录权限与备份加密策略。

**建议**：把备份、恢复、迁移、删除做成 `ac` 的一等命令并在 `ac doctor` 提示漂移；在 onboarding 中强制展示状态位置和恢复路径。

## 3. 大型项目与多作用域视角（P1）

- **Monorepo 目录级隔离**：当前 scope 以 clone/worktree/ref 为中心；需要评估 package/目录级任务、L2 规则、权限与查看范围，否则多团队/多目录共享一个 scope 会串味。
- **多分支/多 worktree 合并**：分支切换、合并、删除 worktree 后，任务 ID、handoff、验证证据如何关联？旧提交证据如何引用？冲突如何解决？
- **路径与文件系统兼容**：Submodule、symlink、大小写不敏感 FS、Windows 路径、CRLF、Unicode 文件名的解析与摘要一致性。
- **超大仓库性能**：`ac prime --changed`、`git status`、文件摘要、`ac doctor` 在 10k+ 文件仓库中超时/延迟会诱发执行者跳过 AC；需实测预算、超时、增量扫描与部分范围。
  - *合成 10,000 文件基线（2026-12-26，Linux 本地 SSD 隔离临时仓，100 packages × 100 `.ts` files，单次初始提交）*：`ac init` `290ms`、`ac prime --changed`（干净树 cold/warm `323ms`/`357ms`；15 脏文件 `230ms`，`489 tokens`）、`ac doctor --json`（干净/15 脏文件 `269ms`/`200ms`）、`ac handoff save` `196ms`、`ac backup` `188ms`，均远低于 `recovery.ts` `2000ms` 预算。
  - *合成 100,000–150,000 文件基线（2026-12-29，Linux `tmpfs` 隔离临时仓，`PERF-SCALE-01` R4 收口后）*：100k 干净树 `ac prime --changed` `323ms`/`328ms`（去重双次 `git status` 后与 `--path` `330ms` 持平，较修复前 `412–420ms` 下降 ~22%）、`verifier` 快照 `232ms`；100k + 2,000 脏文件 `ac prime --changed` `441ms`（`UNKNOWN` 优雅降级）、`verifier` 快照 `578ms`（64 KiB 钉扎 fd 流式哈希较修复前 `1098ms` 提速 47%）；150k 深路径索引（合并 `ls-files -v --stage -z` `22.17 MiB`）`verifier` 零 `ENOBUFS` 通过；15,000 条分支 reflog `79.5ms`（`available`，`16 MiB` + `350ms` 子预算片）；干净树 `2 MiB` lockfile 正常通过（上限 `32 MiB`）。**边界说明**：未提交脏文件仍维持 `4 MiB` 单文件 / `32 MiB` 累计 fail-closed 上限（不将明文 `diff` 临时落盘）；含 `skip-worktree` 的 sparse-checkout 仓在 `ac verify` 下保持 fail-closed；跨平台实测已覆盖下方 10k 三平台与 100k Linux/Windows NTFS，尚未覆盖 100k macOS APFS（当日 runner 排队未分配）及 WSL2 `/mnt/c` / NFS 网络挂载慢速 FS。
  - *3-OS 跨平台标准延迟基线（2026-12-29，GitHub Actions `perf-cross-os.yml` Run `52498471916`，Node `v24.24.0`，`iterations=15`，50 文件 C18 基准）*：
    - **Linux (`ubuntu-latest`, x64)**：`git status` p50 `3.15ms`（p95 `6.53ms`）、`prime_cold` `312.78ms`、`prime_warm` p50 `312.34ms`（p95 `329.69ms`）、`doctor_warm` p50 `308.22ms`（p95 `328.76ms`）、`verify_end_to_end` p50 `391.42ms`（p95 `413.70ms`）。
    - **macOS (`macos-latest`, arm64 / APFS)**：`git status` p50 `13.60ms`（p95 `18.05ms`）、`prime_cold` `530.93ms`、`prime_warm` p50 `435.66ms`（p95 `552.97ms`）、`doctor_warm` p50 `430.73ms`（p95 `557.43ms`）、`verify_end_to_end` p50 `623.91ms`（p95 `733.06ms`，约 Linux `1.4x–1.6x`）。
    - **Windows (`windows-latest`, x64 / NTFS)**：`git status` p50 `28.65ms`（p95 `30.29ms`）、`prime_cold` `770.36ms`、`prime_warm` p50 `635.12ms`（p95 `650.07ms`）、`doctor_warm` p50 `647.69ms`（p95 `661.30ms`）、`verify_end_to_end` p50 `1087.61ms`（p95 `1122.29ms`，受 Windows 进程启动与 NTFS 元数据开销影响约 Linux `2.0x–2.8x`，仍稳定低于 `2000ms` 恢复预算）。
  - *3-OS 跨平台 10,000 文件 + 15 脏文件延迟基线（2026-12-29，GitHub Actions `perf-cross-os.yml` Run `52531977815`，Node `v24.24.0`，`iterations=5`，100 packages × 100 files 真实磁盘检出）*：
    - **Linux (`ubuntu-latest`, x64)**：建仓 `873.49ms`；`git status` p50 `17.11ms`（p95 `40.93ms`）、`prime_cold` `288.86ms`、`prime_warm` p50 `275.82ms`（p95 `291.18ms`）、`prime_changed_warm` p50 `275.99ms`（p95 `306.08ms`）、`doctor_warm` p50 `253.44ms`（p95 `261.40ms`）、`verify_end_to_end` p50 `440.78ms`（p95 `539.05ms`）。
    - **macOS (`macos-latest`, arm64 / APFS)**：建仓 `1392.15ms`；`git status` p50 `22.81ms`（p95 `62.81ms`）、`prime_cold` `491.01ms`、`prime_warm` p50 `351.85ms`（p95 `523.18ms`）、`prime_changed_warm` p50 `438.52ms`（p95 `464.20ms`）、`doctor_warm` p50 `376.53ms`（p95 `405.77ms`）、`verify_end_to_end` p50 `674.62ms`（p95 `737.80ms`）。
    - **Windows (`windows-latest`, x64 / NTFS)**：建仓 `7639.15ms`；`git status` p50 `46.46ms`（p95 `47.34ms`）、`prime_cold` `714.48ms`、`prime_warm` p50 `696.61ms`（p95 `707.10ms`）、`prime_changed_warm` p50 `700.14ms`（p95 `705.52ms`）、`doctor_warm` p50 `663.69ms`（p95 `669.87ms`）、`verify_end_to_end` p50 `1320.89ms`（p95 `1345.86ms`）。
  - *3-OS 跨平台 100,000 文件 + 15 脏文件延迟基线（2026-12-30，GitHub Actions `perf-cross-os.yml` Run `52596348070`，3/3 PASS，`v1.6.7`，Node `v24.24.0`，`iterations=3`，1,000 packages × 100 files 真实磁盘检出）*：
    - **Linux (`ubuntu-latest`, x64)**：建仓 `7128.06ms`；`git status` p50 `153.81ms`（p95 `180.60ms`）、`prime_cold` `489.14ms`、`prime_warm` p50 `484.25ms`（p95 `498.23ms`）、`prime_changed_warm` p50 `486.01ms`（p95 `498.25ms`）、`doctor_warm` p50 `328.33ms`（p95 `328.65ms`）、`verify_end_to_end` p50 `1279.75ms`（p95 `1296.71ms`）。
    - **macOS (`macos-latest`, arm64 / APFS)**：建仓 `14473.17ms`；`git status` p50 `299.68ms`（p95 `596.82ms`）、`prime_cold` `1374.55ms`、`prime_warm` p50 `732.60ms`（p95 `970.88ms`）、`prime_changed_warm` p50 `635.99ms`（p95 `683.38ms`）、`doctor_warm` p50 `306.37ms`（p95 `414.52ms`）、`verify_end_to_end` p50 `2379.19ms`（p95 `2569.73ms`，含全工作树 100k 索引扫描 + 15 脏文件流式哈希 + 验收执行，远低于 20s 快照截止预算）。
    - **Windows (`windows-latest`, x64 / NTFS)**：建仓 `55642.14ms`；`git status` p50 `148.95ms`（p95 `203.30ms`）、`prime_cold` `832.59ms`、`prime_warm` p50 `847.32ms`（p95 `851.17ms`）、`prime_changed_warm` p50 `830.46ms`（p95 `838.32ms`）、`doctor_warm` p50 `711.60ms`（p95 `717.67ms`）、`verify_end_to_end` p50 `2163.96ms`（p95 `2170.14ms`，含全工作树 100k 索引扫描 + 15 脏文件流式哈希 + 验收执行）。
- **已有生态**：`.gitignore`、LFS、大二进制、生成文件、build artifact、monorepo 依赖清理，以及现有 CI/pre-commit/CODEOWNERS 协作。

**建议**：提供目录/子项目 scope 与性能基准；大型项目 onboarding 必须包含“扫描耗时/内存/超时”验收和合并/清理策略。

## 4. 组织协作与权限视角（P2）

- 当前为单人本地状态，多人协作时任务/交接/审批/证据默认不共享；共享 state DB 不是团队方案。
- 多 Agent/多人并发 claim、handoff、提交会产生冲突、覆盖和责任归属问题。
- 谁可创建/批准/取消任务？谁可修改验收命令/受保护路径？需要 CODEOWNERS、分支保护、审批人身份和审计视图。
- Issue/PR 与 AC 任务双轨容易分叉，不能声称自动双向同步。

**建议**：明确单人本地优先定位；团队版另行设计共享/同步/权限/身份，不用本地 SQLite 伪装团队审计。

## 5. 验证正确性与质量视角（P1）

- `ac verify` 只证明指定命令在指定树返回 0，不证明测试覆盖了需求；acceptanceCommand 必须由人审查其充分性。
- 测试可能 flaky、过慢、依赖网络/密钥/时钟/外部服务；需确定性 seed、超时、重试与“首次严格通过”限制，不能反复重跑洗绿。
- 报告必须区分本地开发者环境、干净 worktree、CI、隔离临时项目；旧树证据不能冒充最终提交已验证。
- 产品能力声明必须有支持矩阵：已验证/有限支持/不支持/实验性，不能把“有命令”当作所有宿主都可用。

**建议**：为验收命令增加覆盖说明、稳定性/耗时阈值和失败分类；发布文档维护事实表。

## 6. 产品与用户体验视角（P2）

- 当前 onboarding 仍需用户知道 init/setup、文档模板、受保护路径、TTY 审批、export-index、备份恢复；这不是开箱即用。
- 强制七个根级文档可能让新项目文档膨胀；应提供最小档位（AGENTS+README+task/handoff）与标准档位，避免为流程而流程。
- 需要显示“会影响哪些文件/配置”的预览：`ac setup`、Hook、MCP、`export-index` 的写入和副作用必须明确、可撤销。
- 可观测指标：首次可用时间、每任务人工介入次数、验收失败率、文档漂移次数、AC 调用跳过率、上下文 Token 成本。
- 安装/卸载/升级/回滚、依赖版本（Node/Python/SQLite）、Windows/macOS/Linux 支持与失败诊断需产品化。

**建议**：定义分档配置、每档能力/成本/退出方式，并把 onboarding 端到端成功率设为核心产品指标。

## 7. 现有 AI 工具与规则冲突视角（P2）

- 项目可能同时存在 `AGENTS.md`、`CLAUDE.md`、Cursor rules、Context Mode、全局 AGENTS、第三方插件和多个 MCP；规则重复/冲突时优先级不明。
- `context-mode`、`ac`、项目自定义注入都可能影响静态前缀、缓存和上下文长度；需明确规则源、去重、冲突检测和预算。
- 第三方 MCP 描述/工具可能变化、不可信或泄露数据；启用前要审查来源、权限和数据发送。

**建议**：建立“规则源清单 + 优先级/去重/冲突检测”，把覆盖关系写入项目地图，而不是只堆规则。

## 8. `oc-new` 原型成熟度视角（P3）

- 当前是 Linux/OpenCode v2.5.1 研究原型，状态目录可能在 `/tmp` 被清理，默认模型硬编码；缺少跨平台、安装/升级/卸载、CI、许可证/发布与完整真实工程评测。
- 本地状态是单用户目录；缓存复用不能作为安全隔离或商业 SLA。
- 应将其定义为实验原型，与 AC 核心能力分开治理；完成 `OC-007` 升级回归与真实多项目验收后再考虑推广。

**建议**：在发布/文档中显式标注原型边界；把跨平台/打包/卸载/CI/长期评测列为独立 backlog，不把研究结果外推到所有宿主与模型。

## 建议实施顺序

1. **P0**：威胁模型/不保证事项、状态备份/恢复/迁移与删除、审批身份边界；
2. **P1**：Monorepo/多 worktree/跨平台 scope 与性能、验证质量与覆盖、宿主支持矩阵；
3. **P2**：团队协作模型、规则冲突治理、用户体验指标与最小档位；
4. **P3**：`oc-new` 原型成熟度、跨平台发布与长期真实评测。

每一项产品化能力须遵循本仓 `DEC-07` 与 `PROC-01` 必审纪律（新建任务、人工审批政策、真实验证与可回滚提交；原强制默认套用 `PROC-02` 七文档门禁的要求已 `superseded`，仅作可选重治理参考）；未实测的能力不得写成已支持。
