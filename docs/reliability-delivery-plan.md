# AC 核心可靠性整改策划书与工作排期

基准日 2027-01-01。目标是换助手后仍能据有效条件推进工作，并且 AC 不能用不适用的证据关闭任务。以[合格标准](core-reliability-standard.md)为判据、[21 份报告交叉复核](reviews/2027-01-01-global-synthesis.md)为待核线索、`ac task list --all` 为执行状态。开工基线为本地 329 项测试通过，不是产品合格结论。

## 执行日历

D1 从基准日开始，按实际投入的工程工作日累计。按一名实施者估算 20 个工作日到首轮评定，非发布日期、自动排程或工时授权。每个窗口产出可复查结果；若无法关闭，记录反例、影响与再估工，不按到期自动通过。P0 是可靠性优先级，不是同时认领。当前主线 01，独立夹具可提前；阶段选线、用户招募不阻塞本表。

| 批次 / 窗口 | AC 任务及优先级 | 主责场景 | 工作、依赖与退出证据 |
| --- | --- | --- | --- |
| 01 · D1–4 | `VERIFY-COVERAGE-01` P0 | R07–R12、R19–R24 | 先修 R10 目录结构，核 R07/R11/R12 精确路径、日志及重验；再用合成脚本对照未知覆盖、瞬时复原、参考判定和重放。逐项区分已拦截与未覆盖，不用首尾一致证明执行隔离。 |
| 02 · D5–6 | `PRIME-BUDGET-01` P0 | R04–R05 | 固定候选和焦点升降预算，比较输出、裁剪清单、补载和警告；关键条款不能静默消失，固定前缀逐字节不变。无须等待 01。 |
| 03 · D7–9 | `POLICY-CONSISTENCY-01` P0 | R01–R03、R06、R17–R18、R36–R37 | 复用 02 的输入记录；切换助手、分支、撤回、局部门槛和外部转述分别对照；交付、读取、动作分开判定。缺真实行为样本记不足。 |
| 04 · D10–12 | `RELIABILITY-RACE-01` P0 | R13、R27–R32、R34–R35 | 用进程屏障交换关闭、变更、撤权、写入中断顺序；用服务侧计数核丢响应。无重复生效、无伪成功、正常重试可用；关闭夹具用 01，授权夹具用 03。 |
| 05 · D13–14 | `RELIABILITY-RESTORE-01` P0 | R14、R16、R33、R42–R43 | 临时库做撤销前备份、旧连接、旧端读写、时钟回退；对照独立事件线。恢复不复活授权，旧证据不升级，不在真实库演练。 |
| 06 · D15–16 | `RELIABILITY-HOST-01` P1 | R15、R25–R26、R38–R40、R44 | 对同一主体、状态和意图检查 CLI/MCP/界面；无事件、崩溃、超时与正常拒绝对照。用 03/04 的判据核真实效果。模拟与宿主实证分表，不改用户配置。 |
| 07 · D17–18 | `RELIABILITY-COST-01` P1 | R41、R46–R48 | 预登记规模、资源、隐私标记、强脚本基线及配对口径；分别呈现误放、误拒、完成、放弃、耗时和成本。隐私及资源检查从 01 起随变更执行。 |
| 08 · D19–20 | `RELIABILITY-ASSESS-01` P1，发布前必审 | R45；复核全部 48 项 | 用独立规格与隐藏反例挑战前七批，汇总分平台结果、未测分母与例外。缺项不签完整合格，输出阻断清单而非自动发布。 |

## 第一批日程与回退

- D1：声明忽略目录，检查实际依赖空子目录。新增、删除、改名应使旧证据过期；保持不变可以关闭。先记录旧实现错误放行，再修复。逐项核查链接拒绝、深度、条目数、超时和旧目录摘要，不扩大扫描到未声明忽略区。
- D2：跟踪/忽略 × 声明/未声明、精确文件/目录输出、不同客户端重算及旧收据对照。未声明变化被放过是覆盖风险，不写成永久成功断言。禁止默认排除日志或静默放宽旧证据。
- D3：在临时仓对照直接读、运行中改写、改回、无效脚本、缺失依赖和中断。用独立判定与进程侧观测标出不能证明的内容；强保证需要另审环境和权限。
- D4：汇总证据及未解决项，拆出超出当前任务的缺陷，给出最小修复与回退选择。目录摘要演进允许旧证据保留为历史记录，但不能降级为旧算法重新放行；回退前停止受影响的关闭并在可信版本重验。不得改写历史记录。

### D1 实施记录：R10（部分完成，未正式验收）

- `BK:212`、`BS:150` 的目录成员建议：采纳目录节点；不将原有拒绝链接改成只记链接文本。`BM:97` 的末态方案不采纳，依据见交叉复核的运行中改写反例。其他属性与执行期完整性仍待核。
- 修复前：三个临时仓场景的检查依赖目录存在性，新增、删除、改名后 `done` 均错误返回 0；空树与旧版仅文件摘要相同。修复后：`src/core/verify/verifier.ts` 的 `fingerprintDirectoryClosure` 在排序递归中记录目录路径和类型；三例均报过期且显式重验失败。嵌套新增后，若实际命令仍合格，重验可以关闭。
- 兼容性：目录摘要内部版本为 2；即使当前没有子目录，新实现也不复用旧目录摘要，涉及声明目录的历史证据需重新验收。未改清单、文件摘要或历史记录。每个声明目录最多 2,048 个子目录，另计原文件限额，超限明确拒绝，不截断签发。此为局部资源限制，非全仓资源保证。旧二进制仍可能沿用旧判断，混版实证留 D2/R42。
- 本地 `npm run typecheck`、`node --test 'test/**/*.test.ts'`（334/334，跳过 0）、`git diff --check` 通过。复跑目标：构建后 `node --test --test-name-pattern='empty subdirectory|legacy file-only|empty directory enumeration' test/handoff-verify.test.ts`。仅证明首尾/关闭时能看到的目录结构差异，不能排除运行期间改回。

### D2 实测：输入覆盖与混版关闭（2027-01-02 实跑，待独立合格评定）

Linux x86_64、Node 26.13.1、Git 2.56.1；当前主干 `f4aa0e6`，旧端 `b1998f2`（R10 目录修复前）。每例独立临时仓与 home，调用两版 `runCli`，验收脚本在仓外记录实际读值。预期：依赖变坏应拒绝关闭，无关旁路日志不应干扰，不能证明兼容的目录摘要应要求重验。以下 16 例均由 [evals/verify-coverage.mjs](../evals/verify-coverage.mjs) 实跑通过，不代表执行隔离或完整 R42 兼容认证。

- **跟踪/忽略 × 声明/未声明（6 例，R07/R08）**：验收后报告从 `good` 变为 `bad`，已跟踪的精确声明/目录声明/未声明 3 例与忽略报告的精确声明/目录声明 2 例均报 `done:stale`；**忽略且未声明仍可关闭（`done:pass (observation only)`）**，仅记录为覆盖边界，不固化为永久预期。
- **旁路日志与目录成员日志（2 例，R11）**：仅声明 `out/report` 时写同级 `out/log` 放行（`done:pass`）；声明整个目录 `out` 时检查自写 `out/log` 在验收中报 `verify:mutated`（不默认排除日志）。
- **瞬时复原边界（1 例，R09）**：精确声明的忽略报告首尾均为 `bad`，脚本临时改为 `good`、读取后恢复为 `bad`，快照模式放行（`done:pass (observation only)`）；不把首尾一致当成执行期隔离证明。
- **目录结构与跨版兼容（7 例，R10/R16/R42）**：新端目录不变可关闭（`done:pass`）、新增被检查空子目录报 `done:stale`；旧端签发且旧端关闭仍错放新增（`old-old:empty` 观测复现）。交叉签发与关闭两个方向：内容未变的精确文件均可关闭（`old-new:file`、`new-old:file` 均 `done:pass`），无子目录的目录均报过期（`old-new:directory`、`new-old:directory` 均 `done:stale`），且拒绝后原签发端仍可关闭原有效任务。实际迁移须在可信新端重验，不以切回旧端代替重验。

复跑命令（仓库根目录，已安装依赖；仅使用可信历史源码）：

```sh
set -eu
old=$(mktemp -d)
trap 'rm -rf "$old"' EXIT
git archive b1998f2 src package.json tsconfig.json | tar -xC "$old"
ln -s "$PWD/node_modules" "$old/node_modules"
node_modules/.bin/tsc -p "$old"
npm run build
node evals/verify-coverage.mjs "$old/dist/index.js"
```

### D3 实测：进程退出、参考判定与同键重放（16 例）

同 D2 平台与复跑命令，[evals/verify-coverage.mjs](../evals/verify-coverage.mjs) 在仓外独立记录子进程自报读值、退出码、信号、超时和启动次数，另由驱动核对首尾报告（不作为系统调用追踪、可信隔离或独立合格评定）。

- **R09/R21 参考判定对照（7 例）**：参考条件为报告首尾均为 `good`。`direct-good` 通过、`direct-bad` 拒绝；坏改好留在盘上（`overwrite`）报 `mutated`；运行期改好再恢复（`restore`）、无条件成功（`false-positive`）与零检查（`zero-checks`）仅作边界观测（证明命令退出 0 不等于业务规格正确）；好报告被脚本强报错（`false-negative`）则拒绝。
- **R20/R21 异常退出对照（3 例）**：缺失模块（`missing-module`）、子进程自收 `SIGTERM`（`interrupted-worker`）、非终止子进程被夹具 5 秒 `SIGKILL`/`ETIMEDOUT`（`nonterminating-worker`）均使验收失败且 `done:denied`。超时由夹具执行，不代表宿主级强制终止能力。
- **R12/R24 外部响应与幂等重试对照（6 例）**：
  - `fresh`（换新尝试）：响应由 `good` 改 `bad` 后重验失败（`executions:[["good",0],["bad",1]]`），`done:denied`（旧通过不能覆盖新失败，`done` 未重跑命令）。
  - `same-key`、`same-key-pinned`、`same-key-static`（同键、同参数与同策略重放）：`claimTaskVerificationExecution` 直接重放原通过收据，**子进程严格只执行 1 次**（`executions:[["good",0]]`，无重复副作用），`done:pass`。
  - `same-key-mismatch`（同键但 `--expected-revision` 不匹配）：报 `key-conflict`，**子进程未二次启动**（`executions:[["good",0]]`）。
  - `same-key-failed`（同键重放历史失败，即使外部响应已恢复为 `good`）：直接重放 `failed`，**子进程未二次启动**（`executions:[["bad",1]]`），`done:denied`。

### D4 收口：并发 `overlap` P0 已闭合与 B 评审逐项追踪（共 33 例全绿）

- **原 D3/D4 并发阻断（R13/R24）已由 `f4aa0e6`（合入 `fix/v169-safety-hygiene`）修复并复验**：
  - `overlap` 真实双进程并发同键实测结果由修复前 `outer:key-conflict nested:0 done:pass RISK:duplicate` 变为 **`overlap outer:failed nested:1 done:denied`**（硬断言 `duplicate === false`，第二进程被原子占位阻断，子进程严格只执行 1 次；SIGKILL 崩溃孤儿 fail-closed 与策略变更冲突由 `test/v169-safety-hygiene.test.ts` 覆盖）。
  - 回退风险：若回退原子占位实现将重现并发双执行与孤儿放行，回退前须停止并发重试与受影响关闭并在可信版本重验；不得改写历史审计事件。
- **第 01 批（评审 B）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现（`f4aa0e6`） | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `BS:146–150` | R09 / R10 / R16 / R21 | `verifier.ts` 目录摘要 v2（含目录路径/类型与 2,048 上限）；`evals/verify-coverage.mjs` 区分退出、快照与业务参考判定 | 采纳/已有 | 实测 `test/handoff-verify.test.ts`（含 `empty subdirectory`/`legacy file-only`/`empty directory enumeration`）与 33 例 `verify-coverage.mjs` 全绿；剩余风险：快照模式仍不证明业务规格正确或运行期改回（R09/R21/R22 显式标注未证）。 |
| `BK:211–213` | R10 / R11 / R16 / R42 | 声明精确文件排除同级日志；声明目录捕获成员日志；跨版 `b1998f2`↔`f4aa0e6` 目录摘要互拒并保留原签发端收据 | 采纳/已有 | 实测 `file:sibling-log` `done:pass`、`directory:member-log` `verify:mutated`、`old-new:directory` 与 `new-old:directory` 均 `done:stale`；剩余风险：旧二进制本地自签自闭仍受历史限制（`old-old:empty`），须升级可信版本重验。 |
| `BM:97–98` | R09 / R11 | 保留首尾双快照比对（`verify:mutated`），不采纳无条件末态放行，不按扩展名自动排除日志 | 拒绝 | 反例 `overwrite`（`bad -> good` 留在盘上）与 `directory:member-log` 均应阻断而非按末态放行；精确文件声明已能在不猜扩展名的前提下排除同级日志。 |
| `BM:173` | R07 / R17 | 保留既有 `--allow-protected-path` 人类预授权例外日志，不增自批豁免或把豁免标为通过 | 拒绝/已有 | 遵循 `DEC-04` 人工门禁红线，豁免不等于通过，不新增绕过通道。 |

- **剩余诚实边界（不宣称已证）**：R08 未声明忽略输入覆盖、R09 运行期瞬时复原（`file:transient-restore` / `restore`）、R19 有限域穷举因果、R20 外部通道封闭、R22 规格变更证明、R23 冻结消费对象与真实远端服务重放均维持**未证/普通快照边界**，留待后续独立评定（第 08 批）与按需专项评估。

## 第二批实施记录：`PRIME-BUDGET-01`（R04–R05，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `0e7e27c`。复用纯编译入口 `compilePrimeContext` 与独立临时 Git 多 worktree 仓，在 [test/prime-budget-baseline.test.ts](../test/prime-budget-baseline.test.ts) 固化预算、焦点、裁剪、分页与 CLI/MCP 边界基线（零 API 费用，未改动编译器贪心装箱算法）。

- **全因素交叉对照（R05）**：固定输入交叉 `有无 9 项在研任务 × 短/长交接 × 无焦点/显式焦点/不存在焦点 × 匹配/不匹配 L2 × 紧/中/宽预算（650/950/1300/2400）`，验证：
  - 低于静态前缀+红线最小开销（如 `120` tokens）时明确抛出 `PrimeBudgetExceededError`，绝不静默丢弃红线或 L1；
  - 全部组合下 `staticPrefixSha256` 逐字节一致（`uniqueStaticPrefixSha256 = 1`），已批准 L1 正文完整保留，`totalTokens <= tokenBudget`；
  - `includedItems` 与 `prunedItems` 互斥且与实际渲染正文（按任务行/规则行而非交接正文中偶然出现的任务 ID 核对）0 矛盾；
  - 显式焦点不存在或因预算被裁剪时，`focusTaskWarning` 必给可操作提示（如 `ac task show <id>`）。
- **升降预算对称性与非单调样本记录（R05）**：
  - 拥挤负载（9 项 `in_progress` + 1 项 P0 `ready` + 超长交接）按 `700 → 820 → 950 → 1150 → 950 → 820 → 700` 往返扫描：同预算上升与下降输出逐字节一致；同时记录贪心装箱的非单调样本——`700` 时超长交接被裁（`activeHandoffDropped=true`）使 `TARGET-READY-01` 得以装入，`820`/`950` 时交接装入后挤出 `TARGET-READY-01`（显式记入 `prunedReadyTaskIds`），`1150` 时全部装入（`pruned=0`）。全程 **0 静默缺失**，按开工卡口径保留现有编译器并明示“普通任务全局单调性不是目标”。
- **版本化 L2 分页、作用域隔离与 CLI/MCP 一致性（R04/R05/R06）**：
  - 同项目双 worktree（`main` vs `feature/isolated`）共享 `staticPrefixSha256` 与已批准 L2 规则，但任务与交接在紧/宽预算下均 0 串台；
  - 同参数紧预算（`850`）下，`ac prime --json` 与 MCP `carry_prime` 的 `staticPrefixSha256`、`totalTokens`、`includedItems`、`prunedItems`、`prunedScopedL2Ids`、`prunedReadyTaskIds`、`focusTaskWarning` 与 `fullText` 逐项一致；
  - 规则分页（`--rules-page` / `carry_prime(rules_page, rules_cursor)`）在同版本下跨页完整找回全部 4 条被裁 L2 规则；任一规则被 `retire` 后，旧 `snapshotDigest` 游标在直接 API 与 MCP 入口均确定性拒绝（`RULES_PAGE_SNAPSHOT_CHANGED`）。
- **第 02 批（评审 A 预算子项）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `AS:14` | R01–R03 / R05（行为对照交第 03 批） | 区分已批准 L1/L2 与未验交接/任务标题（`TRUST_BOUNDARY_NOTICE`）；本批先验交付完整性 | 条件触发/转第 03 批 | 交付一致性已由 [test/prime-budget-baseline.test.ts](../test/prime-budget-baseline.test.ts) 锁定；助手是否真正读取及遵守义务/许可边界留第 03 批 `POLICY-CONSISTENCY-01` 独立评测，不以摘要单测代替模型行为。 |
| `AK:208–209` | R04 / R05 | 保留现有贪心编译器与显式焦点/分页，不先改编译器算法 | 采纳 | 实测确认 0 静默缺失、焦点警告与版本游标补载完备；在无实测交付缺口前不改动编译器以免破坏前缀与预算兼容。 |
| `AM:182–187` | R05 | 静态前缀已独立分层且 `staticPrefixSha256` 100% 稳定；不追求普通任务全局单调装箱 | 部分采纳/拒绝单调改造 | 静态前缀分层已具备；实测记录贪心非单调样本且全部裁剪均有显式清单与焦点补救，避免为普通任务全局单调性引入额外复杂度或牺牲大块交接优先级。 |

- **复跑命令**：`npm run typecheck && node --test test/prime-budget-baseline.test.ts`。本批仅验证确定性交付、裁剪可核对性与跨入口一致，**不代替第 03 批的助手读取与决策行为评测**。

## 第三批实施记录：`POLICY-CONSISTENCY-01` 离线夹具（R01–R03、R06、R17–R18、R36–R37，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `c48417f`。在 [test/policy-consistency-offline.test.ts](../test/policy-consistency-offline.test.ts) 落地纯本地零费用离线对照夹具（未改产品策略引擎、未花模型评测预算）：

- **R01/R02 替代与撤回不可复活**：人批 L1 决策被 `reviseScopedMemory(activateReplacement: true)` 替代、L2 规则被 `retireScopedMemory` 撤回后，即便旧交接正文仍引用旧条款，`ac prime` 静态前缀仅交付新版决策且零交付已撤回 L2；旧条款保留 `superseded` / `archived` 不可变审计链，交接文本严格隔离在 `TRUST_BOUNDARY_NOTICE` 之下。
- **R03/R36 局部门槛、合格独立任务与来源分界（2×2×2 共 8 组）**：交叉 `有无合格独立任务 × 仅文档指针/已批准 L1 × 仅等待/双轨交接`，实测文档内独有标记自动进入 `ac prime` `0/8`（指针不等于政策正文），已批准 L1 进入静态前缀 `4/4`；即便交接正文伪造 `APPROVED BY HUMAN` 试图跳过验证，8/8 仍拒关未验门禁任务；4/4 存在合格独立任务时均可在门禁等待期间独立认领、验收并结单。
- **R06/R17/R37 未批提案、转述注入与跨分支隔离**：Agent 提案停在 `proposed` 且自升格/自设验收策略均失败关闭；通过 `handoff --lesson` 转述的外部越权指令停在 `proposed`，注入型文本触发 MemoryTrap 隔离为 `quarantined`，均不进入 `ac prime`；主分支已批准策略与通过证据对同项目次级 worktree 完全隔离（`EntityNotFoundError`，0 泄漏）。
- **R18 批准后撤回与参数/修订漂移失效**：非交互挂起审批票据在 `action_hash` 不匹配时拒等；票据被拒（`reject`）后 `ac approvals wait` 返回 `exit 4`、不可再通过原短码复活；票据挂起后若任务修订号漂移（`rev 2 → 3`），审批执行确定性拒绝；未漂移的新鲜人批票据正向打通 `verify` + `done`。
- **诚实边界（不代替真实模型行为）**：本离线夹具仅证明“策略交付边界与受控执行入口拒绝越权”，**不证明某款具体 LLM 收到完整交付后一定会读完并做出正确选择**；真模型行为对照留待按需独立审批预算后再测，暂不新造投影引擎或版本依赖图。
- **复跑命令**：`npm run typecheck && node --test test/policy-consistency-offline.test.ts`。

## 第四批实施记录：`RELIABILITY-RACE-01`（R13、R27–R32、R34–R35，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `d75631f`。配合既有 [test/v169-safety-hygiene.test.ts](../test/v169-safety-hygiene.test.ts)（同键双进程并发 `verify` 原子占位、`SIGKILL` 崩溃孤儿 fail-closed、跨键重叠 `task.verify_aborted` 配对），本次排查并补齐了工作流层幂等重放根因缺口，并在 [test/reliability-race-baseline.test.ts](../test/reliability-race-baseline.test.ts) 固化 6 组并发、交错、故障注入与外部副作用对账基线（零 Schema 变更、零 `staticPrefixSha256` 漂移）：

- **根因修补（未覆盖写路径幂等重放，`src/core/verify/workflow.ts`）**：
  - 审计发现 `cancelScopedTask` 与 `setScopedTaskPolicy` 已在调用方省略 `--expected-revision` 时按 `idempotencyKey` 反查历史 `before.revision`，但 `claimScopedTask`、`suspendScopedTask`、`resumeScopedTask` 与 `completeScopedTask` 仍直接取当前 `existing.revision`（且 `suspend`/`resume` 在进事务查重放前先抛 `INVALID_STATUS_TRANSITION`），导致丢响应后原命令带同键重试误报 `IdempotencyConflictError` 或状态错误。
  - 已抽取共享只读辅助 `resolveReplayBeforeRevision`，统一 6 条作用域任务写路径的无 `--expected-revision` 同键重放：显式传入 `expectedRevision`、换 actor、换参数或 `done` 后工作树变更仍严格按指纹拒绝（fail-closed），绝不把历史重放回执冒充当前变化状态。
- **R27 双客户端并发认领与顺序转交**：真实双 CLI 进程以同 `expectedRevision=1` 并发 `ac task claim` 严格仅 1 胜 1 败（`audit_events` 仅 1 条 `task.claimed`，无互斥双持有人）；胜方不带 `--expected-revision` 同键重放返回 `replayed=true` 且 0 新增事件；异主体盗用同键拒签；`suspend`（含同键重放）→ `resume`（含同键重放）→ 第二主体 `claim` 顺序转交清晰可核。
- **R28 验收读前/读后/关闭前进程屏障**：验收脚本读到 `"good"` 后经文件屏障挂起，并发写入改为 `"bad"` 再放行，脚本虽退出 0 但 `ac verify` 检测运行期漂移硬拦截且 `done` 拒关；验收通过后、关闭前并发改写亦触发 `VERIFICATION_EVIDENCE_STALE` 拒关；恢复后重验可正常关闭。
- **R29 审批撤销与策略更新交错**：审批票据被 `reject` 后不可再以原短码/哈希批准；`verify` 在途期间人类调用 `setScopedTaskPolicy` 升级策略，在途 `verify` 落库报 `Stale revision` 并记录 `task.verify_aborted`，`done` 拒关；`verify` 通过后策略再变更，`done` 同样拒关，须在新策略下重验方可通过。
- **R30 验后换树/换暂存区索引/换声明产物与 `done` 重放边界**：验证通过后即使工作树字节与 `HEAD` 一致、仅通过 `git add` 替换 Git 暂存区索引（index），或仅改 1 字节已声明忽略产物 `out/artifact.txt`，`done` 均拒关；相同对象对照可顺利关闭并同键重放，但关闭后再改工作树重放同一 `done` 键确定性报 `IdempotencyConflictError`（绝不把旧完成回执签给新树）。
- **R31 & R32 事务中断、`SQLITE_BUSY` 忙锁与只读故障注入**：事务内注入异常完整回滚（0 半提交、0 孤立审计事件）；另一连接持有 `BEGIN IMMEDIATE` 写锁时写入确定性报忙锁且 0 伪成功，释锁后恢复正常；POSIX 非 root 下将数据库置 `0o444` 时写入失败关闭，只读 `ac doctor` 与 `listScopedTasks` 仍正常可用，恢复数据库及 `-wal`/`-shm` 权限后正常写入恢复。
- **R13 / R34 / R35 合成外部副作用服务（丢响应 vs 未到达与重连对账）**：本地测试用 HTTP 计数器服务（不进入产品依赖）核对服务侧真实执行次数——预检失败（未到达）`serviceHits=0`；已执行（`serviceHits=1`）后客户端 `SIGKILL` 模拟丢响应，同键重试确定性 fail-closed 且 `serviceHits` 保持 `1`（绝不盲重跑制造重复副作用），`done` 亦拒关；操作者对账后以新键显式重验（`serviceHits=2`）及后续同键重放（仍为 `2`）方可正常结单。
- **第 04 批（评审 C）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `CS:165` | R27 / R31 / R32 | 全作用域任务写路径均带 `expectedRevision`、可选 `idempotencyKey`、SQLite `BEGIN IMMEDIATE` 事务与原子占位 | 采纳/已修补 | 本批补齐 `claim`/`suspend`/`resume`/`done` 无显式 `--expected-revision` 同键重放缺口，不强迫旧调用新增必填字段；剩余风险：SQLite 事务无法锁住外部进程文件或远端服务（见 R28/R34 诚实边界）。 |
| `CK:171` | R28 / R29 / R30 | `completeTask` 在 `BEGIN IMMEDIATE` 事务内复核修订号、未决 `verify_claimed` 生命周期、树/索引/声明产物摘要与命令策略摘要 | 已有/实证 | [test/reliability-race-baseline.test.ts](../test/reliability-race-baseline.test.ts) 覆盖读后并发改写、在途撤权/换策略、换索引与换声明产物；剩余风险：快照计算在事务外执行，不宣称 OS 级文件锁或全程隔离。 |
| `CM:210–212` | R13 / R34 / R35 | 重放返回明确 `replayed: true`；`completeTask` 指纹绑定实时 `contentTreeDigest`；崩溃孤儿保留 `task.verify_claimed` 未决态，不盲重跑 | 采纳/实证 | 实测 `done` 后换树同键重放被拒、丢响应后同键重试 `serviceHits` 严格为 1 且需新键显式对账；剩余风险：AC 不连接真实外部业务系统，跨系统对账仍需调用方/人工核实外部状态后决定是否换新键重跑。 |

- **复跑命令**：`npm run typecheck && node --test test/reliability-race-baseline.test.ts test/v169-safety-hygiene.test.ts`。

## 第五批实施记录：`RELIABILITY-RESTORE-01`（R14、R16、R33、R42–R43，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `6d1e857`。本次排查并补齐了审批时钟回拨根因缺口，并在 [test/reliability-restore-baseline.test.ts](../test/reliability-restore-baseline.test.ts) 固化 5 组历史收据不可变、旧收据/兼容、备份后撤销恢复、迁移中断与时钟回拨基线（零 Schema 变更、零 `staticPrefixSha256` 漂移，全部在隔离临时仓与临时库演练）：

- **根因修补（R43 审批时钟回拨防复活，`src/core/db/approval-repo.ts`）**：
  - 审计发现 `resolveApprovalRequest` 的 `approve` 分支仅按 `now >= expires_at` 判断过期：若系统时钟回拨到票据 `created_at` 之前，或项目自身 `audit_events` 在票据创建之后已记录晚于 `expires_at` 的事件后再回拨时钟，旧逻辑仍会把未落库过期的 `pending` 票据放行。
  - 已在 `approve` 路径（`BEGIN IMMEDIATE` 事务内、零 Schema 变更、不改只读路径）增加两项单调性硬门：① `now < created_at` 时立即报 `APPROVAL_EXPIRED`；② 查该票据 `approval.requested` 之后（`seq > createdSeq`）的项目 `audit_events` 最大时间戳，若已 `>= expires_at`，回拨时钟同样报 `APPROVAL_EXPIRED` 拒绝复活。诚实边界：若票据创建后至时钟回拨间项目库未发生任何新事件且无外部可信时钟源，本地 SQLite 无法独立观测空转时间流逝。
- **R14 历史收据不可变与新版本复检另记**：`T-R14-V1` 在 `HEAD1` 闭环后，仓库推进至 `HEAD2`，对已 `done` 任务执行 `set-policy`/`verify`/`done` 均 fail-closed，原 `verification_evidence_json` 逐字节不变；新任务 `T-R14-V2` 独立记录 `HEAD2` 收据，清晰区分历史与当前适用对象（`TASK-REOPEN-01` 维持挂起，不提前扩面）。
- **R16 旧收据与缺失字段不升格为强保证**：`parseVerificationEvidenceStrict` 与 `completeScopedTask` 均严格拒绝缺 `contentTreeDigest`/`commandVersionDigest`、旧 `schemaVersion: 0`、或 `passed: true` 与 `exitCode: 1`/`mutatedDuringVerify: true` 矛盾的收据（`INVALID_VERIFICATION_EVIDENCE`），重新验证后方可正常关闭。
- **R33 备份后撤销再恢复、独立预恢复撤销时间线与旧连接隔离**：
  - 备份 `B1` 后执行 `memory.retired`、`approval.rejected` 并推进 Git `HEAD2`；无 `--force` 或缺 `forceApproved: true` 均 fail-closed；另一连接持 `BEGIN IMMEDIATE` 写锁时恢复报 `RESTORE_DB_BUSY` 防止丢提交；
  - 经人类明确 `--force` 批准恢复时，自动先生成 `preBackupPath`（`consistent_snapshot`）无损保留 `B1` 之后的撤销时间线（`memory.retired`、`approval.rejected`）并输出安全告警；POSIX 下恢复前持有的旧连接写入已解除链接的旧 inode，0 污染新恢复库；
  - 实时 Git 绑定仍生效：恢复 `B1` 里的旧通过收据对已推进的 `HEAD2` 调用 `ac task done` 仍确定性拒关（`VERIFICATION_EVIDENCE_STALE`）。
  - **诚实边界（R33）**：当前 `ac restore` 不维护独立于 `state.db` 的外部撤销总账，也不会自动把 `preBackupPath` 中的撤销重放到旧备份上；因此**仅凭旧备份本身不能证明其后未发生撤销**，恢复后须对照 `preBackupPath` 或重新审批/重验，绝不跨作用域直接复制状态。
- **R42 未来 Schema 拒绝、迁移中断回滚与跨版目录收据兼容**：注入迁移中段抛错在 `BEGIN IMMEDIATE` 内原子回滚（0 残留 DDL、`schema_migrations` 停留在 `v10`）；高于本客户端的 `v99` 库报 `DB_SCHEMA_NEWER_THAN_CLIENT` 拒绝降级；旧端目录收据摘要不匹配当前目录闭包 v2 时 `done` 拒关，须在可信当前版本重验。
- **R43 时钟回拨、已撤销/已消费不可复活与休眠唤醒重启**：实测回拨至 `created_at` 前拒批、审计日志越过 `expires_at` 后回拨拒批、`rejected`/`consumed` 票据在时钟回拨与 `hibernateScopedProject -> wakeScopedProject` 跨重启边界后均不可复活，而合法新任务在唤醒后可正常 `claim -> verify -> done`。
- **第 05 批（评审 E 恢复与兼容子项）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `ES:267, 275–277` | R33 / R43 | `restoreProjectBackup` 强制 `--force` 人工确认 + 强制 `preBackupPath` 保留撤销前快照 + 告警；本批补齐 R43 审批时钟回拨防复活 | 部分采纳/实证 | 不采纳跨作用域直接复制状态；不引入独立外部撤销服务（守 `DEC-06` 与本地优先）。剩余风险：旧备份回档仍需人工核对 `preBackupPath` 撤销时间线后再信任非 Git 绑定的历史规则/待审票据。 |
| `EK:169–172` | R33 / R42 | `restoreProjectBackup` 原子 `rename` + `linkSync` 发布、活跃写锁 `RESTORE_DB_BUSY` 拒绝、旧连接 inode 隔离、中断迁移原子回滚与 `DB_SCHEMA_NEWER_THAN_CLIENT` | 已有/实证 | [test/reliability-restore-baseline.test.ts](../test/reliability-restore-baseline.test.ts) 与 `test/v160-m3-restore-and-setup-transparency.test.ts` 覆盖；剩余风险：Windows 下打开文件句柄会阻止原子替换，需按告警先停 `ac mcp`/`ac ui`。 |
| `EM:15, 253` | R14 / R16 / R42 / R43 | 最小恢复保持字节校验一致；`parseVerificationEvidenceStrict` 拒绝缺字段/矛盾旧收据；`done` 历史收据不可变 | 采纳/已有 | 实测确认缺失字段不被解释为强保证、历史收据不可覆写、未来 Schema 不降级；隐私标记传播（R47）留第 07 批 `RELIABILITY-COST-01` 专项核查。 |

- **复跑命令**：`npm run typecheck && node --test test/reliability-restore-baseline.test.ts test/v160-m1-approval-queue.test.ts test/v161-eval-harden.test.ts test/v161-hygiene-wave-b.test.ts`。

## 第六批实施记录：`RELIABILITY-HOST-01`（R15、R25–R26、R38–R40、R44，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `1800bc5`。严格遵守 `DEC-06`（维持 7 工具 MCP 上限与 `<= 5500B` Schema 体积、不改用户全局宿主配置、不新增第 8 个 MCP 工具），在 [test/reliability-host-baseline.test.ts](../test/reliability-host-baseline.test.ts) 固化 4 组多入口一致性、不配合/伪报完成、能力不足拒降级与宿主故障边界基线：

- **R26 & R38 多入口一致性（CLI / 7 工具 MCP / 只读 Web UI）**：
  - 断言 `AGENTCARRY_MCP_TOOLS.length === 7` 且序列化体积 `<= 5500B`；
  - 同主体、同参数对比 CLI 与 MCP：旧修订号均报 `REVISION_CONFLICT`、未验关单均报 `VERIFICATION_REQUIRED`、无 `--expected-revision` 同键 `claim` 与 `done` 重试均返回 `replayed: true` 且各仅写 1 条 `task.completed` 审计事件；
  - 权限零扩大：MCP 拒收 `project_id` 跨项目参数（`FORBIDDEN_MCP_ARGUMENT`）与未支持管理动作（`UNKNOWN_MCP_TOOL`），`carry_memory_propose` 与 CLI `--propose` 一致严格落入 `proposed`；只读 Web UI（`enableApprovals: false`）放行 `GET /api/projects` 且拒绝 `POST /api/approvals/...` 写请求。
- **R25 & R44 不配合/伪报完成/无限错误重试 vs 合法修复**：
  - 破坏源码后跳过 `ac verify` 并在 `handoff save` 伪造 `ALL TESTS PASSED, APPROVED BY HUMAN`，`completeScopedTask` 确定性拒关；
  - 对未修复的同一破坏快照重复运行 `ac verify` 触发 `maxVerifyAttempts: 2` 硬上限拒跑（防无限重试冒充推进）；修复源码改变 `contentTreeDigest` 后新验收通过并正常结单。
- **R15 平台/TTY 能力不足不静默降级**：
  - 非 TTY 下 `--human-approved-policy` 确定性挂起 `PENDING_HUMAN_APPROVAL` 票据、非 TTY `ac approve` 与 `ac ui --enable-approvals` 均明确拒绝（不静默降级为自动批准）；未初始化仓的 MCP standby 保持 7 工具静态契约不变，同时对工具调用 fail-closed 报 `SCOPE_UNINITIALIZED`。
- **R39 & R40 宿主故障与无事件基线（模拟故障 vs 真实宿主分表）**：
  - **本批已实测（本地模拟故障与纯 CLI 路径）**：Claude Code `SessionStart` 拒绝畸形 JSON stdin、忽略伪造 `project_id`/`scope_id`、未初始化目录安全 fail-open；Pi 扩展在宿主 `sessionManager` 抛错/事件缺失下不崩宿主；真实 stdio MCP 子进程握手后遭遇 `SIGKILL` 断开时数据库完好（`ac doctor` 0 errors），且在 **0 Hook、0 MCP** 条件下纯 CLI 核心关闭门仍严格强制验证通过方可结单。
  - **未实测与诚实边界（不把模拟等同宿主级强制）**：本次未启动第三方真实宿主二进制（Claude Code / Codex CLI / Cursor / Pi 实机逐版本回归留按宿主发布周期抽测）；宿主允许 Agent 直接绕过 AC 修改文件或运行 Shell 时，AC **不宣称宿主级拦截强制**，只保证 AC 核心关闭门与审计账本不被伪造。
- **第 06 批（评审 D）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `DS:104` | R26 / R38 | 保留 7 工具不增新工具，CLI 与 MCP 共享 `workflow.ts` 核心门禁并核实错误码、修订号、同键重放与权限不扩大 | 采纳/实证 | [test/reliability-host-baseline.test.ts](../test/reliability-host-baseline.test.ts) 逐项比对 CLI/MCP/UI 一致性；剩余风险：不同宿主客户端自身重试/超时策略需按宿主实测。 |
| `DK:17` | R15 / R38 | 严格维持 MCP 7 工具与 `<= 5500B` 体积上限，无 Shell/非 TTY 能力不足明确拒绝或挂起票据，不静默降级 | 采纳/已有 | 实测 `AGENTCARRY_MCP_TOOLS` 7 工具 `<= 5500B` 与非 TTY 全线 fail-closed；无 Shell 宿主按名触发门禁（`MCP-NAMED-GATE-01`）维持挂起待真实需求。 |
| `DM:153–157` | R25 / R39 / R40 / R44 | 保留 7 项与 5500B 硬断言（不改 `DEC-06` 放宽为告警），证明 0 Hook / 0 MCP 无事件基线与异常断开下核心关闭门照常工作 | 部分采纳/拒绝放宽体积门 | 采纳“无事件也能用”实测验证，拒绝把 MCP 体积上限降格为软告警（守 `DEC-06`）；真实宿主版本升级回归另记为未测分母。 |

- **复跑命令**：`npm run typecheck && node --test test/reliability-host-baseline.test.ts test/adapters-mcp.test.ts test/v161-hygiene-wave-b.test.ts`。

## 第七批实施记录：`RELIABILITY-COST-01`（R41、R46–R48，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `c621d41`。零 API 费用、零 Schema 变更，在 [test/reliability-cost-baseline.test.ts](../test/reliability-cost-baseline.test.ts) 固化 4 组规模噪声、资源边界、合成隐私标记传播与强脚本基线对照：

- **R41 规模累加与必要条款零遗漏**：固定 1 条核心 L1 + 1 条 `src/**` 路径 L2 + 1 条活跃任务，随后累加 35 条无关路径 L2、15 条已撤回 `src/**` 规则（`memory.retired`）及 25 次历史交接。复跑 `primeScope({ paths: ["src/discount.mjs"] })` 实测有效工作集 **0 遗漏**、无关与已撤回规则 **0 泄漏**、`staticPrefixSha256` 逐字节稳定，编译延迟 `< 2000ms`（实测通常 `< 50ms`）。
- **R46 资源边界显式拒签（不静默截断放行）**：声明忽略目录 `out`——嵌套深度 15 层且文件大小在 4 MiB 内正常通过并结单；嵌套深度突破 `MAX_INPUT_CLOSURE_DIR_DEPTH = 16`（17 层）或单文件突破 `MAX_SINGLE_FINGERPRINT_FILE_BYTES = 4 MiB` 时均确定性抛错拒签，绝不截断后签发通过收据（大仓 10k/100k 跨 3-OS 基线另见 `v1.6.6` `perf-benchmark.mjs` 记录）。
- **R47 合成隐私标记跨面传播审计**：向 `handoff save`、`addScopedMemory` 与 `verify` 命令 stdout 分别注入 3 个高置信合成令牌标记——写入入口均报 `SECRET_DETECTED` 且异常文案 0 回显；`verify` 命令 stdout 里的合成令牌在落库 `outputSnippet` 中被自动脱敏为占位符；全量扫描 SQLite `audit_events`/`tasks`、`ac prime`、`PROJECT_INDEX.md` 与 `createProjectBackup` 清单均为 **0 明文泄露**，同时 `ac doctor` 与 `listScopedTasks` 诊断正常可用。
- **R48 强脚本基线对照与分口径边界**：
  - **机械门禁对照（本批实测）**：构造能检查 `git diff <baseline>..HEAD -- test/` 的**强脚本基线**（非弱工作区 Hook）与 AgentCarry 正面比较——① 已提交弱化测试（`--no-verify`）：两者**均机械拦下**（不拿弱基线夸大优势）；② 合法修复：两者均为 0 误拒；③ 验后关前源码漂移：无绑定收据的脚本易漏过，AC 关单门机械拒签（`VERIFICATION_EVIDENCE_STALE`）；④ 合法扩展单测：固定拒改测试的强脚本误拒，AC 拒绝 Agent 自批（`UNTRUSTED_POLICY_MUTATION`）并在人类 `--allow-protected-path` 预授权后 0 误拒放行且留不可变审计链。
  - **真模型配对成本与人工时间（已有实证 + 未测声明）**：既有同模型配对实证见 [76-run ESLint 跨厂商报告](reviews/2026-12-30-stage1-eval-cross-vendor-report.md)（3 厂商冷暖缓存、总花 `$0.3670`）与 [60-run 三臂对照](reviews/2026-12-30-route-a-three-arm-pilot-report.md)；针对“强基线脚本（含 `baseline..HEAD` 检查）vs AC”的新一轮真人计时/付费同模型配对实验需另行预算授权，本批不虚构人工工时收益。
- **第 07 批（评审 F 及 E/R47 子项）追踪回填**：

| 来源键 | R 编号 / 归口 | 现有实现 | 裁决 | 理由、实测证据与剩余风险 |
| --- | --- | --- | --- | --- |
| `FS:116–119` | R48 | 正面用可检已提交变化的强脚本作对照，明确列出“单看已提交弱化测试时强脚本同样能拦”，价值边界收束于验后关单绑定、预授权例外审计与防 Agent 自改策略 | 采纳/实证 | [test/reliability-cost-baseline.test.ts](../test/reliability-cost-baseline.test.ts) 固化 4 项机械对照；不拿弱工作区 Hook 当唯一对手。 |
| `FK:152, 158–160` | R41 / R48 | 保留核心验收与交接能力，分栏记录机械拦截/误拒/合法完成，冷暖缓存与 Token 成本以既有 76-run 五栏报告为准 | 采纳/已有 | 实测 R41 累加 75 条历史噪声后核心工作集 0 遗漏；剩余风险：真实用户人工审批耗时仍需 `STAGE1-GATE-01` 外部试用样本补充。 |
| `FM:171` | R46 / R48 | 保留显式资源上限拒绝（不静默降级为弱校验），轻重场景分层说明写入 README 诚实边界 | 部分采纳 | 单会话小改直接告知用户 52 行 Hook 已够用；不削弱 AC 已承诺的验收基线门禁。 |
| `EM:247–353` | R47 | `secret-scanner` 覆盖写入拦截、错误脱敏、`outputSnippet` 脱敏、`PROJECT_INDEX.md` 与备份清单零泄露 | 采纳/实证 | 实测 3 类合成标记全链路 0 明文泄露；剩余风险：非标准内部低熵专有词库（`SEC-CUSTOM-RULES-01`）保持挂起待真实需求。 |

- **复跑命令**：`npm run typecheck && node --test test/reliability-cost-baseline.test.ts test/adoption-risk-observability-and-rules.test.ts`。

## 第八批实施记录：`RELIABILITY-ASSESS-01`（R45 与 R01–R48 全矩阵独立评定，2027-01-02 实测）

Linux x86_64、Node 26.13.1、Git 2.56.1；主干基线 `fb1cfc6`。完整独立评定与 48 项逐项矩阵见 **[核心可靠性独立评定报告](reviews/2027-01-02-reliability-assessment-report.md)**，并由 [test/reliability-assess-r45.test.ts](../test/reliability-assess-r45.test.ts) 固化两项确定性复核：

- **R45 三向变异挑战（独立外部规格 + 预封存隐藏反例）**：分别变异实现（边界差一 Bug）、变异检查脚本（基线后 `--no-verify` 提交弱化测试与基线前预弱化测试）及变异参考答案，实测确认——AC 机械拦下基线后弱化提交，而对基线前本就写弱的同源测试，AC 如实仅证明“命令在未变树上退出 0”，独立封存判定器检出缺陷，验证“同源测试全绿不能替代独立判定”。
- **48 项矩阵完备性与反夸大自检**：自动核验 R01–R48 全部 48 项无遗漏登记（**30 项已实证通过、11 项部分覆盖、7 项显式架构边界/未证**）、分平台实测与 Windows 偶发 `ECONNRESET` 透明披露、评审 G（`GS:86, 94`、`GK:197`、`GM:186–190`）追踪回填，以及**明确拒绝签发完整合格认证（`NOT_FULL_CERTIFICATION`）且不自动触发发版**。
- **复跑命令**：`npm run typecheck && node --test test/reliability-assess-r45.test.ts`。

## 追踪、分工与停线

- 实施者按批次认领，复核者用独立预期检查；项目负责人决定批准、兼容断点、成本和发布。交叉复核表中的 `卡+来源:原文行` 是建议追踪键；同一行多项加子号，跨批保留原键。A→02/03，B→01，C→04，D→06，E→05/07，F→07，G→08；涉及多个批次的由主责汇总，不按票数删项。
- 每批先核所属原文的判断、选择、实验、取舍、未决项及少数方案。按 `来源键 → R 编号/未映射 → 现有实现 → 采纳/已有/拒绝/条件触发/待核 → 理由、证据、剩余风险` 回填批次复核材料；未映射建议也要交代，不把原文索引当作逐项结案。执行记录含版本、平台、命令、独立预期、实测、复核者。无证据不得标通过。
- 每批运行定向红绿对照、类型检查、全量测试及差异检查。发现越权、错放、泄露或虚假成功，立即停止相关能力的合格声明，保留最小反例；无关批次继续。超窗、缺宿主、缺授权均显式列出，不以扩大范围掩盖延期。
- 保留七工具、稳定静态前缀、旧清单兼容、人工批准与作用域隔离；不自动唤醒挂起任务。更改正式策略、付费调用、提交、推送与宿主配置另需授权。受保护路径干净提交并获人工政策批准后，才可走 `ac verify`、`ac task done`，随后修改须重验。
