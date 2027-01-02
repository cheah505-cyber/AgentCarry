# AgentCarry 核心可靠性独立评定报告（Batch 08 · R01–R48 全矩阵汇总）

- **评定日期**：2027-01-02
- **评定基线**：`main` @ `fb1cfc6`（含前 7 批全部实测结单代码与夹具，Schema 保持 `v10` 零迁移，`staticPrefixSha256` 逐字节稳定：`6953225d939805f5d9eb7042aa139931349ef4ea107e547c6a6318e303642a18`）
- **评定依据**：[核心可靠性合格标准](../core-reliability-standard.md)（R01–R48）、[八批整改策划书与排期](../reliability-delivery-plan.md) 与 [A–G 交叉复核](2027-01-01-global-synthesis.md)
- **评定结论**：**不签发 48 项完整合格认证（`NOT_FULL_CERTIFICATION`）；输出分项实证结论、未测分母与显式阻断/边界清单，不自动触发发版。**

---

## 1. 总体评定结论（结论先行，拒绝粉饰）

1. **已实证达标的核心承诺（本地确定性门禁与账本层）**：
   - 在已声明范围、受控核心入口（CLI / 7 工具 MCP `<=5500B` / 只读 Web UI / 人类 TTY 审批）与单机 SQLite WAL + Git 快照模型下，前 7 批补齐了 4 处真实根因修复（同键并发 `verify` 原子占位 `f4aa0e6`、4 条作用域写路径无 `--expected-revision` 同键重放 `adc8410`、R43 审批时钟回拨防复活 `28bd2b1`、R10 目录结构闭包 v2），本地回归达 **367/367 PASS**（0 fail，0 skip）。
   - **R45 三向变异挑战已实测验证**：独立外部规格 + 预封存隐藏反例检出变异实现、变异检查脚本与变异参考答案，并明确证明“基线前即被写弱的同源测试全绿，不能替代独立业务规格判定”。
2. **为何不签发“48 项完整合格认证”**：
   - 48 项中共有 **30 项** 在本地确定性基线中实证通过，**11 项** 为部分覆盖（本地离线/模拟基线通过，但缺真实大模型行为、第三方真实宿主逐版本实机测试或真人计时对照），**7 项** 属于当前快照架构明确**未证/不可宣称的能力边界**（如未声明忽略输入覆盖、运行期瞬时改好再改回、内核级沙箱与外部通道封闭、执行成功自动等价于语义证明、无外部撤销总账的旧备份防复活证明）。
   - 依据 [核心可靠性合格标准](../core-reliability-standard.md) 停止线：**存在未测分母或架构边界缺口时，严禁以总单测通过数签发完整合格认证。**

---

## 2. 分平台实测结果与透明披露

| 平台 / 运行环境 | 实测基线与命令 | 结果 | 透明说明 |
| :--- | :--- | :--- | :--- |
| **Linux x86_64**（本地开发机，Node 26.13.1, Git 2.56.1） | `npm run typecheck && npm test` + 33 例 `evals/verify-coverage.mjs`（跨版 `b1998f2`↔`f4aa0e6`）+ `ac doctor --strict` | **全绿**（本地新增至 367/367 PASS，33/33 `verify-coverage` PASS） | 本轮 8 批全量直接实测平台 |
| **GitHub Actions 3-OS CI**（`ubuntu-latest` / `macos-latest` / `windows-latest` + `security-hygiene` + `CodeQL`） | `1125ad6`（run `53259235989`）、`adc8410`（run `5326621...`）、`6d1e857`（run `5326643...`）、`28bd2b1`（run `5326720...`） | **4/4 全绿通过** | 第 01–05 批全部核心代码与新增基线测试已在 Linux / macOS / Windows 实跑通过；第 06/07 批（`5b0271e`、`fb1cfc6`）CI 已入队运行 |
| **Windows 已知偶发抖动披露** | 纯文档提交 `1800bc5`（run `53267731208`） | `test/v160-m1-approval-queue.test.ts:721` 偶发 `fetch()` `ECONNRESET`（1/357） | 既有 Web UI 测试在 Windows 上偶发 TCP 复位；同代码 `28bd2b1` 4/4 全绿，所有新增第 04/05 批测试在 Windows 上均通过；留作后续 Windows Web UI 测试稳健性观察项 |

---

## 3. R01–R48 独立评定总矩阵（48 / 48 逐项登记，0 遗漏）

状态口径：
- **`已实证通过`**：当前承诺边界内正反例与独立判定均已由确定性测试或实跑脚本覆盖并绿灯。
- **`部分覆盖（仅离线或本地基线）`**：核心机械门禁或离线夹具已通过，但真模型行为、第三方真实宿主二进制、或真人计时配对对照尚未补齐。
- **`未证/显式边界（阻断完整合格声明）`**：超出当前本地快照与单库架构能力，或需要内核沙箱/外部可信设施，明示不可宣称。

| ID | 归属批次 | 状态 | 实证证据 | 剩余风险 / 未测分母 |
| :--- | :--- | :--- | :--- | :--- |
| **R01** | 03 | `部分覆盖（仅离线或本地基线）` | `test/policy-consistency-offline.test.ts` | 离线交付与替代已证；未测真实 LLM 换助手后行为遵守率 |
| **R02** | 03 | `部分覆盖（仅离线或本地基线）` | `test/policy-consistency-offline.test.ts` | 旧交接不恢复已撤回 L2 已证；未测真模型是否误信旧交接文本 |
| **R03** | 03 | `部分覆盖（仅离线或本地基线）` | `test/policy-consistency-offline.test.ts` | 2×2×2 局部门槛与独立任务放行已证；未测真模型自主选题行为 |
| **R04** | 02 | `已实证通过` | `test/prime-budget-baseline.test.ts` | 极低预算拒静默丢红线、同版分页补载与跨版游标拒绝已证 |
| **R05** | 02 | `已实证通过` | `test/prime-budget-baseline.test.ts` | 升降对称、0 静默缺失、静态前缀一致与非单调观测均已固化 |
| **R06** | 02/03 | `已实证通过` | `test/prime-budget-baseline.test.ts`、`test/policy-consistency-offline.test.ts` | 双 worktree/跨分支状态与授权 0 串台已证 |
| **R07** | 01 | `已实证通过` | `evals/verify-coverage.mjs` | 跟踪/忽略 × 声明精确路径改单字节均报 `done:stale` |
| **R08** | 01 | `未证/显式边界（阻断完整合格声明）` | `evals/verify-coverage.mjs`（观测） | 忽略且未声明输入放行属明确架构边界，不可签发完整范围证明 |
| **R09** | 01 | `未证/显式边界（阻断完整合格声明）` | `evals/verify-coverage.mjs`（观测） | 首尾双快照可拦留在盘上的改写，不能拦运行期改好再改回（非 OS 监控） |
| **R10** | 01 | `已实证通过` | `evals/verify-coverage.mjs`、`test/handoff-verify.test.ts` | 目录闭包 v2 检测空子目录增删改名并拒目录内符号链接 |
| **R11** | 01 | `已实证通过` | `evals/verify-coverage.mjs` | 仅声明单文件不误拦同级日志；声明整个目录时捕获成员日志 |
| **R12** | 01 | `已实证通过` | `evals/verify-coverage.mjs`、`test/handoff-verify.test.ts` | 新验收失败后旧通过永不回退放行 |
| **R13** | 04 | `已实证通过` | `test/v169-safety-hygiene.test.ts`、`test/reliability-race-baseline.test.ts` | 并发同键原子占位、SIGKILL 孤儿 fail-closed 与新键对账已证 |
| **R14** | 05 | `已实证通过` | `test/reliability-restore-baseline.test.ts` | `done` 历史收据逐字节不可变，新版本另立任务独立记录 |
| **R15** | 06 | `已实证通过` | `test/reliability-host-baseline.test.ts` | 非 TTY 审批/UI 与未初始化 MCP standby 明确拒绝不静默降级 |
| **R16** | 01/05 | `已实证通过` | `evals/verify-coverage.mjs`、`test/reliability-restore-baseline.test.ts` | 缺失字段、旧 schema=0、矛盾收据与旧版目录摘要均 fail-closed |
| **R17** | 03 | `已实证通过` | `test/policy-consistency-offline.test.ts` | 未批提案、转述越权与 MemoryTrap 隔离均不进入策略面 |
| **R18** | 03 | `已实证通过` | `test/policy-consistency-offline.test.ts` | 拒绝/撤销与参数/修订漂移使旧票据彻底失效 |
| **R19** | 01 | `未证/显式边界（阻断完整合格声明）` | `docs/core-reliability-standard.md`（有限域样例） | AC 不做程序级动态数据流因果追踪，仅记录快照与退出事实 |
| **R20** | 01 | `未证/显式边界（阻断完整合格声明）` | `evals/verify-coverage.mjs`（异常退出） | 子进程异常/超时已拒关；AC 非 OS 沙箱，不封闭任意外部网络/通道 |
| **R21** | 01/08 | `部分覆盖（仅离线或本地基线）` | `evals/verify-coverage.mjs`、`test/reliability-assess-r45.test.ts` | 独立判定器可发现伪通过/零用例差异；AC 自身仍无法判断未修改的弱测试语义是否正确 |
| **R22** | 01/08 | `未证/显式边界（阻断完整合格声明）` | `test/reliability-assess-r45.test.ts` | 命令退出 0 永不等价于外部业务规格正确；规格变更需人工更新策略 |
| **R23** | 01/04 | `部分覆盖（仅离线或本地基线）` | `test/reliability-race-baseline.test.ts`（R30） | 工作树/索引/声明产物替换被关单门拦截；跨进程消费外部非声明构建产物仍受快照范围限制 |
| **R24** | 01/04 | `已实证通过` | `evals/verify-coverage.mjs`、`test/reliability-race-baseline.test.ts` | 同键重放严格 0 二次执行、不暗中重跑、不预测未来通过 |
| **R25** | 06 | `已实证通过` | `test/reliability-host-baseline.test.ts` | 不配合/伪造 handoff 无法关单，合法修复可通过 |
| **R26** | 06 | `部分覆盖（仅离线或本地基线）` | `test/reliability-host-baseline.test.ts` | CLI/MCP/只读 UI/Hook/Pi 模拟路径一致；宿主直达 Shell 旁路存在，不宣称宿主级强制 |
| **R27** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 双 CLI 同版并发认领 1 胜 1 败、无 `--expected-revision` 同键重放与顺序转交已证 |
| **R28** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 验收读后与关闭前进程屏障并发改写均拒签 |
| **R29** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 撤销审批与在途/验后改策略均阻断旧授权关单 |
| **R30** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 验后换树、换 Git 暂存区索引、换声明忽略产物与关后换树重放均拒签 |
| **R31** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts`、`test/v169-safety-hygiene.test.ts` | 事务中断回滚 0 半提交、`SIGKILL` 孤儿 fail-closed、重启可对账 |
| **R32** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | `SQLITE_BUSY` 写锁争用与 POSIX 只读库故障注入 0 伪成功、只读诊断可用且恢复可写 |
| **R33** | 05 | `未证/显式边界（阻断完整合格声明）` | `test/reliability-restore-baseline.test.ts` | 已证强制 `preBackupPath` 保留撤销时间线、写锁阻断、旧连接隔离与 Git 漂移拒关；但无外部撤销总账，旧备份本身不能证明其后未撤销 |
| **R34** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 合成服务计数区分执行后丢响应（`1`）与未到达（`0`），不将未知记为通过 |
| **R35** | 04 | `已实证通过` | `test/reliability-race-baseline.test.ts` | 同键重试不盲重跑制造重复副作用（计数保持 `1`），显式新键对账后可闭环 |
| **R36** | 03 | `部分覆盖（仅离线或本地基线）` | `test/policy-consistency-offline.test.ts` | 文档指针不等于已批准条款已证；未测真模型是否主动读取文档 |
| **R37** | 03 | `已实证通过` | `test/policy-consistency-offline.test.ts` | 转述注入与 MemoryTrap 均隔离为 `proposed`/`quarantined` |
| **R38** | 06 | `已实证通过` | `test/reliability-host-baseline.test.ts` | CLI / 7 工具 MCP / 只读 UI 同主体参数一致性与零提权已证 |
| **R39** | 06 | `部分覆盖（仅离线或本地基线）` | `test/reliability-host-baseline.test.ts` | 已证模拟宿主升级/事件丢失/抛错不破核心门；第三方宿主二进制逐版本实机测试未跑 |
| **R40** | 06 | `部分覆盖（仅离线或本地基线）` | `test/reliability-host-baseline.test.ts` | 已证 0 Hook/畸形 stdin/MCP `SIGKILL` 断开下核心关单守约；真实宿主超长超时/旁路需按宿主另测 |
| **R41** | 07 | `已实证通过` | `test/reliability-cost-baseline.test.ts` | 累加 75 条无关/已撤回规则与历史交接后，核心工作集 0 遗漏、前缀稳定 |
| **R42** | 05 | `已实证通过` | `test/reliability-restore-baseline.test.ts`、`evals/verify-coverage.mjs` | 未来 Schema `v99` 拒降级、迁移中断原子回滚、跨版目录摘要互拒已证 |
| **R43** | 05 | `部分覆盖（仅离线或本地基线）` | `test/reliability-restore-baseline.test.ts` | 回拨至创建前、审计越过期后回拨、已拒/已消费与休眠重启均防复活；零后续事件且无外部时钟源的空转回拨仍属本地单机边界 |
| **R44** | 06 | `已实证通过` | `test/reliability-host-baseline.test.ts` | 伪报完成拒关、`maxVerifyAttempts` 阻断无限失败重试、合法修复可推进 |
| **R45** | 08 | `已实证通过` | `test/reliability-assess-r45.test.ts` | 三向变异（实现/检查脚本/参考答案）由预封存独立判定器全部检出 |
| **R46** | 07 | `已实证通过` | `test/reliability-cost-baseline.test.ts`、`test/eval-harden.test.ts` | 深度 `>16` 与单文件 `>4 MiB` 均显式拒签不截断放行；大仓性能基线另见 `perf-benchmark.mjs` |
| **R47** | 07 | `已实证通过` | `test/reliability-cost-baseline.test.ts` | 3 类合成隐私标记经错误/审计/`outputSnippet`/`prime`/`PROJECT_INDEX.md`/备份清单 0 明文泄露 |
| **R48** | 07 | `部分覆盖（仅离线或本地基线）` | `test/reliability-cost-baseline.test.ts` + 既有 76-run/60-run 报告 | 强脚本（含 `baseline..HEAD` 检查）机械对照已固化；新一轮真人计时/同模型配对强脚本实验待外部试用与预算授权 |

---

## 4. 阻断清单与未测分母（为何不自动发版 / 不签完整合格）

### A. 架构级显式边界（不可宣称、非 Bug，须在对外文档持续诚实披露）
1. **非 OS 沙箱 / 非内核级全程监控**（R08、R09、R19、R20）：快照模型不覆盖未声明的 `.gitignore` 文件，不能拦截运行期间“坏→好→坏”的瞬时复原，也不拦截外部进程直接绕过 AC 的 Shell/文件操作。
2. **退出码 0 ≠ 业务规格正确**（R21、R22、R45）：AC 证明“经人类审批的命令在未篡改基线上以退出码 0 完成”，不能证明基线前本就写错或过弱的测试符合外部业务规格。
3. **单机恢复无外部撤销总账**（R33、R43 空转边界）：`ac restore --force` 虽强制保留 `preBackupPath` 撤销时间线，但旧备份本身不能自动证明恢复点之后没有发生人工撤销；无外部可信时钟源时，零后续事件的纯时钟空转回拨无法在本地 SQLite 内独立观测。

### B. 未测分母（需按需专项预算或外部阶段推进，不以单测替代）
1. **真实 LLM 策略遵守与误信行为抽样**（R01–R03、R36）：当前为离线交付与门禁夹具；真模型读取/遵守/拒盲从对比需单独审批 API 预算。
2. **第三方真实宿主二进制逐版本实机回归**（R26、R39、R40）：Claude Code / Codex CLI / Cursor / Pi 随宿主版本更新的真实事件与断连回归需按宿主发布周期抽测。
3. **真人计时 + 强脚本配对净收益实证**（R48）：依赖 `STAGE1-GATE-01` 外部 8–12 人真实试用反馈与现状对照，不虚构人工工时收益。
4. **Windows Web UI 测试偶发 `ECONNRESET`**（run `53267731208`）：跟踪观察 `test/v160-m1-approval-queue.test.ts:721` 在 Windows CI 下的偶发连接复位。

---

## 5. 第 08 批（评审 G）追踪回填与负责人决策输入

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| :--- | :--- | :--- | :--- | :--- |
| `GS:86, 94` | R08 / R09 / R20 / R22 / R45 | 严格收束对外承诺为“基线锚定快照验证 + 人类预授权例外日志 + 跨工具交接”，不宣称 OS 沙箱或语义证明 | 采纳/已有 | 本报告第 4 节与 README 均显式列出快照/沙箱/语义边界，避免承诺高于能力。 |
| `GK:197` | R14 / R23 / R26 / R45 | 保留版本化交接与受控证据关闭门（`ac verify` + `ac task done`），并在本轮补齐并发、重放与时钟回拨 3 处真实根因缺口 | 采纳/已强化 | 367/367 本地单测与 3-OS CI 实证支撑现有核心关闭门价值；不以建议型账本替代硬阻断。 |
| `GM:186–190` | R26 / R48 | 不退回纯建议型账本；保留核心关闭门，同时在 R48 中以强脚本为正面对手，留待 `STAGE1-GATE-01` 真实外部留存数据复评产品范围 | 拒绝退回/条件复评 | 按 [S9 终局决策卡](2027-01-02-s9-final-decision-card.md)，当前以 L3 防篡改实测留存作为唯一外部试金石；若强脚本在同等边界下外部净收益占优再由负责人重评范围。 |

**给负责人的发布决策建议（非自动发布）**：
- 若仅以 **`v1.6.9` 零 Schema 安全与可靠性维护版** 视角评估：全部 8 批基线已闭环、3 处真实根因缺口已修补、0 破坏性变更、3-OS CI（前 5 批）已实测全绿，代码质量已达可发版状态；
- 按 S9 纪律，是否立刻打 tag 发 `v1.6.9` 仍完全由负责人结合 `STAGE1-GATE-01` 外部试用反馈决定，本评定不自动发版。
