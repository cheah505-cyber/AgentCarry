# 多方交叉复核与终局裁决任务卡：AgentCarry 全周期四方审计总评（DeepSeek / GLM / OpenAI / Claude 通用）

> **使用说明**：请将本文件（`docs/reviews/2026-12-21-full-history-audit-cross-review-card.md`）分别派发给 **DeepSeek（DS）**、**GLM**、**OpenAI（GPT）** 与 **Claude**（按实际参与方）执行**独立、严格只读**的交叉复核。各方均须通读已归档的**全部 4 份首轮独立审计报告（DeepSeek / GLM / OpenAI / Claude）及第 6 节初步裁决草案**，对照当前仓库基线交叉核验，输出各自独立的综合复核报告。回收后原文原样归档至第 3–6 节，并在第 7 节锁定终局执行方案。
> **中立性声明**：`docs/reviews/2026-12-20-full-history-audit-review-card.md` 第 6 节中的“四方综合交叉讨论与最终裁决”仅为初步工作草案，**不代表不可推翻的终局结论**；请一视同仁地质询全部 4 份报告（包括你方自己的首轮报告）及第 6 节草案，以磁盘代码、Git 历史与只读命令实测为准。
> **措辞与安全纪律**：严禁包含本机用户名、绝对路径或凭据（主目录统一以 `~/` 表示）；复核期间**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push` / 全局安装 / 写 AC 状态库或宿主配置；**禁止加载 `docs/sessions/*.transcript.jsonl`**；统一使用中性工程表述。

---

## 0. 复核对象与客观基线

- **仓库基线**：分支 `main`，`HEAD` = `0f79879`（自上一轮基线 `5297029` 仅新增 1 笔文档/归档提交 `0f79879`，未修改 `src/`、`test/`、`evals/` 任何代码）。
- **核心待审总档**：`docs/reviews/2026-12-20-full-history-audit-review-card.md`（共 1,089 行），分段行号索引如下：
  - `L1–L77`：首轮审查基线与统一指令
  - `L78–L231`：**DeepSeek（DS）** 独立审查原文（2026-12-20 旧机窗口）
  - `L232–L460`：**GLM** 独立审查原文 + 附录 B（2026-12-21 换机后窗口及重建补记）
  - `L461–L869`：**OpenAI（GPT）** 独立审查原文（2026-12-20 旧机窗口）
  - `L870–L1018`：**Claude** 独立审查原文（2026-12-20 旧机窗口，含隔离临时目录实跑结果）
  - `L1019–L1089`：**初步四方综合交叉讨论与裁决草案**（2026-12-21）
- **本轮同步变动文件（供抽检对账质量）**：
  - `HANDOFF.md`、`TASKS.md`、`.agentcarry/PROJECT_INDEX.md`、`docs/launch/monitor-targets.json`（可用 `git show 0f79879 --stat` 与 `git show 0f79879 -- HANDOFF.md TASKS.md .agentcarry/PROJECT_INDEX.md` 只读查看）。
- **常用只读核验入口**（按需核对，勿写仓库或 `dist/`）：
  - 代码与配置：`src/adapters/claude-code.ts`、`src/adapters/host-native-mcp.ts`、`src/adapters/setup.ts`、`src/core/backup/backup.ts`、`evals/agent-bench/self-test.mjs`、`evals/dogfood-self-test.mjs`、`.github/workflows/ci.yml`、`package.json`、`SECURITY.md`、`PROJECT_SUMMARY.md`
  - 专题与历史裁决：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`、`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md`、`docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md`
  - 只读命令：`git log -n 5 --oneline`、`git status -sb`、`ac --version`、`ac doctor --json`、`ac memory lint`、`ac task list --all`、`ac handoff show`、`ac prime --changed`（如需实跑单测/自检，严禁触发写 `dist/` 的 build 或污染仓库目录；未实跑项显式标 `UNVERIFIED`）。

---

## 一、给评审模型（DeepSeek / GLM / OpenAI / Claude）的交叉复核指令

### 1. 角色与纪律
你是一名参与**第二轮交叉复核与终局裁决**的独立评审者。本轮不再重复首轮的通仓普查，而是重点做好四件事：**交叉证伪、暴露盲区、压测草案、收敛可执行方案**。

- **严格只读**：禁止创建/修改/删除仓库内任何文件；禁止 `git commit` / `git push` / 改 AC SQLite / 改宿主配置；禁止执行会改写 `dist/` 的命令。
- **反自辩偏见（Anti-Confirmation Bias）**：必须诚实审视**你方首轮报告**——明确承认其他三方抓出而你方遗漏的关键问题，以及你方首轮报告中因证据偏差或状态变化而需要修正、降级或撤回的条目。
- **证据优先**：每一条赞成、反驳或新增盲区均须附可核验依据（`file:line`、commit hash、原报告 ID 或只读命令输出）；无法实测项显式标注 `UNVERIFIED` / `ASSUMPTION`。
- **禁止客套与空话**：直接给判断、分歧理由、反例与可落地替代方案。

### 2. 必审维度（6 项）

1. **四份首轮报告的事实核验、去重与纠偏**
   - 逐项复核四份报告中的全部 `Blocker` / `High` 与关键 `Medium`：
     - 哪些已被代码/实测**坐实**（例如 Claude B-01 `self-test.mjs:1277`、Claude H-04 `dogfood-self-test` 依赖 `.omp/`、Claude H-03 / DS H-05 `9fc129f..HEAD` 4→8 宿主未复审、GLM B-01 换机丢库与 `ac restore` 缺失等）？
     - 哪些因 `2026-12-21` 重建或 `0f79879` 提交已**自然失效/缓解**（如旧库 `DOC-05`、旧库 `a2c65a8` 基线冲突），哪些本质问题依然存在？
     - 哪些属于**误判、过度定级、或论据不足**？
   - **共同盲区排查**：是否存在全部 4 份报告都没指出、但对下一次发版/安全/可靠性有实质影响的新问题？

2. **自身首轮报告复盘**
   - 列出其他三方发现而你方首轮漏报的高价值条目（按重要度排序）。
   - 列出你方首轮报告中现在应当修正、降级、重新定性或撤回的条目及理由。

3. **对第 6 节初步综合裁决草案（`L1019–L1089`）的逐条压力测试**
   - 对 §6.3 的 **5 条核心裁决**逐一表态（`同意` / `有条件同意` / `反对`），重点拷问以下高风险权衡：
     - **权衡 A（V16-M3/M4 留存 vs 回退）**：保留在 `main` + 补定向 `PROC-01` 审计是否足够，还是会污染当前 `DOGFOOD-14D` 与发版范围？
     - **权衡 B（`four-cell --strict` 真模型门禁定位）**：草案将其改为“按预算择机执行或显式降级为非阻断质量信号”，这是否会实质架空 `DEC-07`（质量零退化）？若保留约束或折中，最低可执行且不造成长期积压的替代门禁是什么？
     - **权衡 C（4→8 全局 MCP 宿主写入面）**：保留 8 宿主并补定向审计 vs 退回首批 4 宿主（其余仅探测+提示），站在单人项目长期安全与维护成本角度哪条更优？
     - **权衡 D（灾备与 `ac restore` 发版门槛）**：下次公开发版前“离线恢复手册 + 演练”是否足够，还是必须把受控 `ac restore`（B2）提前为发版前 Blocker？Git provenance trailers（`0/102`）是否应改为强约束或只作可选？
     - **权衡 E（`HANDOFF.md` / `TASKS.md` 定位与 `PROC-01` 分级）**：阶段性快照 + 风险分级审计是否清晰可落地？如何避免再次出现 `9fc129f..HEAD` 这类审计断档？

4. **对 `0f79879` 对账提交的抽检**
   - 核查刚刚更新的 `HANDOFF.md`、`TASKS.md`、`.agentcarry/PROJECT_INDEX.md` 与第 6 节行动清单之间是否存在新漂移、自相矛盾或表述不实之处（例如 Phase A 勾选状态、测试状态口径、任务拆分与 AC SQLite 标题一致性等）。

5. **关键落地冲突求解：Phase B 清债 vs `DOGFOOD-14D` 基线，以及版本号/发版切分**
   - 当前 `DOGFOOD-14D` 已于 `2026-12-21` 重置开跑（`2026-12-21..2027-01-03`），而 Phase B 要求在发版前修改代码/测试/CI 并切换版本号。这两者存在直接冲突：
     - 应该**先清完 Phase B 并定版（脱离工作树 symlink）后再冻结/分段 `DOGFOOD-14D`**，还是**边修 Phase B 边跑并在样本中按构建分段**？给出明确建议与操作边界。
   - 给出明确的**版本号与发布切分方案**（例如：直接发 `v1.5.0` 还是 `v1.6.0`？是否先切 `-rc.1` / 本地固定目录安装？如何把 `v1.4.1..HEAD` 32 笔提交清晰对用户交代？）。

6. **终局可执行行动清单（带先后依赖与最小 DoD）**
   - 在严守单人项目克制原则（`NO-02`/`NO-06`/`DEC-06`/`DEC-07`）的前提下，输出一份**精简、无冗余、按严格先后顺序排列**的最终行动计划，明确每一步的前置依赖、改动范围、最小验收命令及是否需要人工授权/独立审计。

---

## 二、期望输出格式（中文，结构统一便于多方终审合并）

1. **总体交叉评语（3–5 句）**：概括四方报告整体含金量、第 6 节草案的可行度以及当前最致命的 1–2 个未决冲突。
2. **自身首轮报告复盘**：
   - `2.1 其他方抓出但我方首轮遗漏的关键问题`
   - `2.2 我方首轮报告需修正 / 降级 / 撤回的条目`
3. **四份报告核心发现交叉核验矩阵**：

| 归并议题 | 来源报告与原 ID | 核验状态（坐实 / 已缓解 / 存疑或过度定级） | 独立复核依据（`file:line` / commit / 命令） | 建议定级 |
| :--- | :--- | :--- | :--- | :--- |
| `<议题>` | `<DS/GLM/OpenAI/Claude ID>` | `<状态>` | `<依据>` | `<Blocker/High/Medium/Low/Drop>` |

   - 附 `3.1 四方共同盲区`（如确无新盲区，直接写“未发现新的高风险共同盲区”，勿硬凑）。
4. **对第 6 节初步裁决草案（`L1019–L1089`）及 `0f79879` 对账的逐条质询**：
   - 逐条对 §6.3（裁决 1–5）、§6.4（Phase A–D）及 `0f79879` 改动表态：`同意` / `有条件同意` / `反对`，凡非完全同意必须给出具体修订文案或替代方案。
5. **关键落地冲突方案**：
   - `5.1 Phase B 清债 vs DOGFOOD-14D 基线冲突解法`
   - `5.2 下一正式版本号、候选构建隔离与发布说明切分方案`
6. **最终推荐执行序列（严格按先后顺序，≤10 步）**：

| 序号 | 步骤名称 | 依赖 | 改动/审查范围 | 最小 DoD 与验证命令 | 是否需人工授权 / 独立审计 |
| :--- | :--- | :--- | :--- | :--- | :--- |

---

---

## 三、DeepSeek（DS）交叉复核原文

# AgentCarry 全周期四方审计交叉复核报告（DeepSeek / DS 独立只读）

- **复核基线**：`main@0f79879`（`HEAD` 未推送，领先 `origin/main@5297029` 1 个本地提交；仓库共 103 个提交，`e44b734..HEAD` 共 102 个提交，10 个 tag 止于 `v1.4.1`）
- **复核方式**：严格只读；本轮未修改/创建/删除仓库文件，未执行会改写 `dist/` 的构建，未执行 git 写操作，未加载 `docs/sessions/*.transcript.jsonl`；本轮实跑 `node evals/agent-bench/self-test.mjs` 后 `git status` 仅余复核前已存在的未跟踪任务卡。
- **本轮实测要点**：`ac doctor --json` 为 `ok=true, 0/0/0`；`ac memory lint` 为 `checked=3, findings=0`；`ac task list --all` 为 6 项（1 in_progress / 4 ready / 1 suspended / **done=0**）；活动 handoff 为 `hoff_b96950...` 且与 `.agentcarry/PROJECT_INDEX.md` 一致；`node evals/agent-bench/self-test.mjs` 实测 **exit 1**，命中 `evals/agent-bench/self-test.mjs:1277`（actual `undefined`，expected `true`）；`ac prime --changed --json` 的 `staticPrefixSha256` 为 `9daa8535...`；`ac --version` 与 `package.json:3` 均为 `1.4.1`；`ac` 命令解析到仓库内 `dist/cli/index.js`。

---

## 1. 总体交叉评语

四份首轮报告总体含金量高，工程底座（单包、SQLite WAL、7 工具上限、Schema v8、前期减法）四方共识成立，且首轮多数结论在 `0f79879` 上仍可静态或实测复核。第 6 节草案的“冻结新功能、保留 V16 并补审、统一候选发版、灾备分步补齐”方向基本可行，但如下几处仍过于宽松或落空：**发布自检 S15 回归已被本轮实测坐实为 Blocker**；`four-cell --strict` 若长期以“按预算择机”替代，会实质架空 `DEC-07`；`0f79879` 只对账了 Markdown，AC SQLite 仍缺新任务与旧任务、4 项 P2 验收命令仍为 `null`；`README.md:106` 仍宣称绝不编辑全局宿主配置，与已落地的 8 宿主全局写入能力矛盾。当前最致命的两个未决冲突是：**Phase B 清债改代码与 `DOGFOOD-14D` 基线窗口正在重叠**，以及**第 6 节草案未规定“未跑真模型门禁”时怎样约束发版**。

---

## 2. 自身首轮报告复盘（DeepSeek / DS）

### 2.1 其他方抓出但我方首轮遗漏的关键问题

按重要度排序：

1. **Claude B-01：S15 哨兵真实回归** — 我方首轮仅指出自检不在 CI，未发现 `self-test.mjs:1277` 在 `HEAD` 上已实际失败。本轮复跑坐实：`src/adapters/claude-code.ts:122-136` 输出 `systemMessage`，而 `self-test.mjs:1277` 仍断言 `suppressOutput === true`。
2. **Claude H-04 / GLM H-01：Dogfood 采集链路与 `.omp/` 依赖** — `evals/dogfood-self-test.mjs:11` 引用被 `.gitignore:24` 忽略的 `.omp/extensions/dogfood.js`，干净克隆无法 8/8；`evals/dogfood.mjs` journal 无构建版本字段。
3. **GLM B-01：换机灾备缺口实际兑现** — 我方首轮把 `ac restore` 列为 Medium，未预见旧机丢失导致 SQLite 全量归零、`done=0`、全部 `ac verify` 证据不可复核；且 `.agentcarry/PROJECT_INDEX.md` 是唯一幸存投影，误执行 `ac export-index` 会覆盖它。
4. **GLM H-06：Provenance trailer 全史 0/N** — 我方首轮未核验 `AgentCarry-Task`/`AgentCarry-Verify` trailer；本轮确认两键均为 0。
5. **OpenAI H-02 / H-03：受保护路径基线冲突与 DoD/验收命令不对等** — 我方 H-03 只指出账本脱节，未分析旧库 `a2c65a8` 基线对 4 项 P2 的受保护路径预检影响，也未拆解“机器验收命令无法证明真实环境 DoD”。
6. **Claude M-08：`XDG_CONFIG_HOME` 环境封闭性** — 测试未显式清理 `XDG_CONFIG_HOME`，而 `src/adapters/host-native-mcp.ts:107-168` 对重定向 env 采取 fail-closed；我方未覆盖。
7. **Claude H-03 细节：4→8 宿主写入面无裁决、无复审** — 我方 H-05 已指出 `9fc129f..HEAD` 缺审，但未落到 `host-native-mcp.ts:17-36` 的 8 宿主清单及“新增 4 宿主超出 12-16 裁决”。
8. **GLM H-05：历史审计原文空心化** — `docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:79,85` 原文仍为“待补录”。
9. **Claude L-01：JSON 输出含绝对路径** — `ac task show --json` 等确实包含 `worktreePath`/`dbPath` 绝对路径。

### 2.2 我方首轮报告需修正 / 降级 / 撤回的条目

| 我方条目 | 原判断 | 复核修正 |
| :--- | :--- | :--- |
| `B-01`（V16 无解禁落地） | Blocker；给出“补审”或“移出 main”双选 | 历史事实仍成立，但 12-21 重建后旧验收记录已失；第 6 节已裁决保留并补审。建议降为 **High（发版前必须完成 B3 审计并补记用户授权解禁）**；不再推荐回退主线，避免历史震荡 |
| `B-02`（版本混用） | Blocker | 仍坐实，更新口径：当前 `v1.4.1..HEAD` 为 **33** 提交（`0f79879` 前为 32），`ac` 仍软链仓库 `dist`。维持 Blocker（发版阻断） |
| `H-01`（DOC-05 / HANDOFF 漂移） | High | **部分缓解**：`ac doctor` 已 0/0/0，PROJECT_INDEX 与活动 handoff 一致；但 HANDOFF 仍有 `基线 5297029`、未来时态“完成后作本地提交”、以及“已同步对账 TASKS.md”表述不实。降为 **Low/Medium 残留** |
| `H-03`（TASKS/AC/代码脱节） | High | **部分缓解**：`0f79879` 已勾选 V16、拆分 P2、新增 AUDIT 任务；但 AC 仍无 `AUDIT-2026-12-20-PRE-RELEASE`，4 项 P2 的 AC 标题/验收命令未同步且 `acceptanceCommand=null`，`done=0`。维持 **Medium/High**，须补 AC 对账 |
| `H-04`（DOGFOOD 外部脚本） | High | 仍坐实且已重置：`ac task show DOGFOOD-14D` 仍为 `node ~/.agentcarry/d14.mjs`、`baselineGitHeadSha=null`、`maxVerifyAttempts=null`；维持 High |
| `H-05`（审计断档与 CI 未跑自检） | High | 仍坐实：`9fc129f..HEAD` 16 提交；`ci.yml:25-28` 与 `prepublishOnly` 均不跑两项自检；维持 High |
| `M-01`（备份/恢复只有半套） | Medium | **升级为 High**：GLM B-01 已实证丢库风险兑现，`ac restore` 仍不存在，`SECURITY.md` 仍 28 行 |
| `M-02` / `M-03` / `M-04` | Medium | 仍成立（体量、采用缺口、文档滞后）；`M-04` 新增实证：`README.md:77` 仍写 120 tests、`:106` 与 `--apply --global` 矛盾、`:220` Gemini 仍标 Unverified、`:333` 仍以 v1.4.1 为基线 |
| `L-01`（102 commits 口径） | Low | 已调整：`0f79879` 后全仓 103 提交，`e44b734..HEAD` 102；后续统计须注明是否含根提交与 `0f79879` |
| 死链 `docs/archive/tasks-archive.md` | Low | **已修复/撤回**：`TASKS.md:6` 已改为留存于本文件与 Git 历史 |
| “Node v26” 口径 | Low | **已修复/撤回**：`HANDOFF.md:6` 已改为 `Node ≥24 LTS（CI 为 Node 24）` |
| 对 `ac doctor`/`PROJECT_INDEX` 的旧状态描述 | High 证据 | **已失效**：`0f79879` 及新库重建后 `ac doctor` 0/0/0，旧 DOC-05 告警不再成立 |

---

## 3. 四份报告核心发现交叉核验矩阵

| 归并议题 | 来源报告与原 ID | 核验状态 | 独立复核依据（`file:line` / commit / 命令） | 建议定级 |
| :--- | :--- | :--- | :--- | :--- |
| S15 哨兵与 V16-M4 hook 语义冲突 | Claude B-01；关联 OpenAI H-04/M-06 | **坐实** | `src/adapters/claude-code.ts:122-136` 输出 `systemMessage`；`evals/agent-bench/self-test.mjs:1277` 断言 `suppressOutput===true`；本轮实跑 `node evals/agent-bench/self-test.mjs` → exit 1（`undefined` vs `true`）；`.github/workflows/ci.yml:25-28`、`package.json:64-66` 均不跑该脚本 | **Blocker** |
| 版本身份混用、32/33 提交未发布、本地软链运行 | DS B-02；OpenAI H-01；Claude H-02/M-01；GLM H-07 | **坐实** | `package.json:3`=1.4.1；`ac --version`=1.4.1；10 tags 止于 `v1.4.1`；`git rev-list --count v1.4.1..HEAD`=33；`readlink -f $(command -v ac)` → 仓库 `dist/cli/index.js`；`README.md:333`、`docs/CAPABILITIES.md:1` 仍 v1.4.1 | **Blocker** |
| 4→8 全局 MCP 宿主写入面及 `9fc129f..HEAD` 缺审 | Claude H-03；DS H-05；GLM H-02/H-05；OpenAI M-06 | **坐实** | `src/adapters/host-native-mcp.ts:17-36` 实含 8 宿主；`git log --oneline 9fc129f..HEAD` 共 16 提交；`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:136` Round-5 PASS 归档于 `9fc129f`；`docs/reviews/` 无对应 V16/4 宿主复审卡 | **High**（发版前 B3 PASS 前视同阻断） |
| 灾备：换机丢库、无 `ac restore`、备份同机、证据无 Git 投影 | GLM B-01/H-06；OpenAI H-05；DS M-01；Claude M-07 | **坐实** | `ac task list --all` 6 项且 done=0；`ac events --jsonl --all-scopes` 26 行；`grep -rn restore src/cli src/core/backup` 0 命中；`ac --help` 无 restore；`git log --format='%(trailers:key=AgentCarry-Task)'`/`Verify` 均 0；备份目录位于 `~/.agentcarry/backups/`（本轮见 4 个 0700 项目目录与 setup 目录）；`SECURITY.md` 28 行、最后修改 `5df0c2a` | **High** |
| `DOGFOOD-14D` 采集/验收不可复现 | Claude H-04；DS H-04；GLM H-01；OpenAI M-05 | **坐实** | `evals/dogfood-self-test.mjs:11` 引用 `../.omp/extensions/dogfood.js`；`.gitignore:24` 忽略 `.omp/`；`git ls-files .omp/` 为空；`ac task show DOGFOOD-14D --json`：`acceptanceCommand=node ~/.agentcarry/d14.mjs`、`baselineGitHeadSha=null`、`maxVerifyAttempts=null` | **High** |
| AC SQLite 不是全周期账本/重建后 done=0 | OpenAI M-03/M-01；GLM H-03；Claude H-01；DS H-03 | **坐实/部分缓解** | `ac task list --all` 仅 6 项、done=0；`TASKS.md:111-114` V15/V16 为 `[x]`；`TASKS.md:119` 新增 `AUDIT-2026-12-20-PRE-RELEASE`，但 `ac task show AUDIT-2026-12-20-PRE-RELEASE` 返回 task not found；4 项 P2 在 AC 中标题仍为旧描述 | **Medium** |
| `0f79879` 对账后新增漂移（HANDOFF/AC 未闭环） | 本轮交叉复核新增（参考任务卡 §4） | **坐实** | `HANDOFF.md:5` 写“基线 5297029…完成后作本地提交”，实际 `HEAD=0f79879` 已提交；`HANDOFF.md:18/32` 声称 TASKS 已对账/4 项 P2 已拆分，但 AC 任务标题与 `acceptanceCommand=null` 未同步；`.agentcarry/PROJECT_INDEX.md:28` 与 `ac handoff show` 一致（此项已同步） | **Medium** |
| 4 项 P2 旧库基线冲突（`a2c65a8`） | OpenAI H-02 | **已缓解（表现变形）** | 新库 4 项均 `rev=1`、`baselineGitHeadSha=null`，旧 `a2c65a8` 冲突消失；但 4 项均 `acceptanceCommand=null`、`allowedProtectedPaths=[]`，按现状无法直接 `ac verify`，需在认领前补齐验收命令/基线策略 | **Medium** |
| 验收命令与真实 DoD 不对等 | OpenAI H-03 | **坐实（重建后更弱）** | `ac task show` 显示 4 项 P2 `acceptanceCommand=null`；`TASKS.md:115-118` DoD 含文档减负、真实宿主、双路径回归、恢复与威胁模型；`DOGFOOD-14D` 验收脚本在仓外 | **High** |
| `four-cell --strict` 真模型发布门禁未闭环 | OpenAI H-04；Claude M-01；GLM H-07；DS B-02 | **坐实** | `HANDOFF.md:21-26` 无当前候选真模型结果；README `:153` 的 51 次运行对应 v1.4.0；`evals/agent-bench/README.md` 与 `package.json` 未将其纳入默认 CI/prepublish；第 6 节草案改为“按预算择机/质量信号”后仍无验收阈值 | **High** |
| 自检未入 CI / Node 与 `XDG_CONFIG_HOME` 封闭性 | Claude M-08；OpenAI M-11；DS H-05 | **坐实（静态）/部分 UNVERIFIED** | `.github/workflows/ci.yml:17-28` 仅 typecheck/test/evals 且仅 Node 24；`package.json:64` `prepublishOnly` 不含 `agent-bench/self-test.mjs`、`dogfood-self-test.mjs`；`src/adapters/host-native-mcp.ts:107-168` 处理 `XDG_CONFIG_HOME`；`test/v151-setup-auto-native.test.ts` 无显式 XDG 清理。XDG 复跑失败本轮未重跑，标 `UNVERIFIED` | **Medium** |
| 静态前缀哈希取证漂移 | GLM M-04；DS B-02 关联 | **坐实** | `src/core/prime/compiler.ts:780-788` 显示 `staticPrefix` 含 `verifiedL1Memories`；当前 `ac prime --changed --json` 为 `9daa8535...`，v1.5.1 审计卡 `:28` 记录 `37f672f9...`，GLM 报告记录 `30eeeb05...`；换机后 L1 重新录入会改变哈希，发版前必须重取并说明原因 | **Medium** |
| 专题文档/README/SECURITY 滞后与矛盾 | DS H-02/M-04；GLM M-03；Claude M-04/M-07；OpenAI H-06/L-01 | **坐实** | `docs/ac-onboarding-scenarios.md:58-62`、`docs/ac-adoption-risk-register.md:95`、`docs/project-management-standard.md:99-103` 仍含已否决的 `ac onboard`/`ac export-docs`/文档门禁；`README.md:77` 120 tests、`:106` 写“never … edits global host configs”、`:220` Gemini Unverified、`:333` v1.4.1；`docs/CAPABILITIES.md:1` v1.4.1；`SECURITY.md` 未覆盖宿主 CLI 执行、8 宿主全局写入、备份权限/同机边界 | **High**（SECURITY/错误安全声明）；其余 **Medium** |
| 历史审计原文空心化 | GLM H-05 | **坐实/部分修复** | `docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md:79,85` 仍“待补录”；`docs/reviews/2026-12-20-full-history-audit-review-card.md` 已归档四份原文（1,089 行），但旧卡未回填 | **Medium** |
| 宿主 Verified 标签偏宽/无复验 | Claude M-05；OpenAI M-08；GLM M-03 | **坐实** | `README.md:212-217` 全部标注 2026-12-09；`:226` Antigravity↔Cursor 仅 1 switch/2 tasks；`README.md:220` Gemini Unverified 与 `baf3bc1` commit 名“verify Gemini CLI”存在口径落差 | **Medium** |
| 审批身份、脱敏边界、绝对路径输出 | OpenAI M-09/M-10；Claude M-06/L-01 | **部分坐实** | `SECURITY.md:6-8` 明确非 OS 沙箱；`ac task show --json` 实测包含 `worktreePath`/`dbPath` 绝对路径（Claude L-01 坐实）；Claude M-06 所述旧库白名单放宽事件因旧库丢失，本轮 **UNVERIFIED** | **Low/Medium** |
| 体量与维护热点 | DS M-02；GLM M-05；Claude M-09；OpenAI M-07 | **坐实** | 本轮未重新统计源码行数（未变代码自 5297029），但已有报告一致指向 `memory-repo.ts` 2,509、`setup.ts` 2,045、`task-repo.ts` 1,703、`compiler.ts` 1,694 等；`test/` 21k 行、13 个超千行文件 | **Medium** |
| 采用缺口与大型仓库性能 | DS M-03；OpenAI M-12 | **坐实/UNVERIFIED** | `docs/ac-onboarding-scenarios.md:68-100`、`docs/ac-adoption-risk-register.md:34-86` 仍登记缺口；本轮未取得大仓基准数据 | **Medium** |
| 推送授权来源缺失 | Claude M-02 | **存疑/不可复核** | 当前 `HANDOFF.md:30` 写“未授权 git push”，`git rev-list --left-right --count origin/main...HEAD` 为 `0 1`；旧机 AC 记录已丢失，无法复核历史推送授权来源 | **Low（存疑）** |
| 已修复项：DOC-05、死链、归档规则、Node 口径 | DS H-01/L-02；GLM M-06/L-01；Claude L-03/L-05 | **已缓解/修复** | `ac doctor --json` 0/0/0；`TASKS.md:6` 已删死链规则；`HANDOFF.md:6` 已改 Node ≥24；`docs/reviews` 已跟踪 42 份，另 1 份本轮未跟踪交叉复核卡 | **Drop / Resolved** |

### 3.1 四方共同盲区（按任务卡要求补充）

1. **`0f79879` 后的“半对账”漂移**：四份首轮报告均早于该提交，未覆盖本轮新增问题——`TASKS.md:119` 新增 `AUDIT-2026-12-20-PRE-RELEASE`，但 AC SQLite 无此任务；4 项 P2 在 AC 中仍保留旧标题、无验收命令、无基线；`TASKS.md` 却宣称“动态运行态唯一以 AC SQLite 为准”。这会造成后续 Agent `ac task claim` 失败或误判完成度。
2. **静态前缀包含 L1 记忆正文，换机重建导致前缀哈希变化**：`src/core/prime/compiler.ts:780-788` 将 `verifiedL1Memories` 纳入 `staticPrefix`；本轮实测哈希 `9daa8535...` 与 v1.5.1 审计卡 `37f672f9...` 不同。四方报告都提到 `AGENTS.md`/静态路由导致前缀取证缺口，但未指出“L1 重新录入也会改变 `staticPrefixSha256`”，这意味着灾备恢复若要维持 Prompt Cache 前缀稳定，备份必须包含逐字节一致的 L1 文本。
3. **`README.md:106` 的安全声明与 `ac setup --apply --global` 直接矛盾**：README 仍只描述 `ac setup --apply` 并称“never … edits global host configs”，未记录 8 宿主 `--global` 全局写入与新 TTY 确认面。四方报告分别指出 SECURITY 滞后与 8 宿主审计缺口，但无人抓出 README 这句面向用户的安全误导。
4. **重建后 4 项 P2 的验收命令全部为 `null`**：报告提到旧库基线 `a2c65a8` 冲突或 DoD 不等对，但未记录新库重建把 `acceptanceCommand`/`maxVerifyAttempts`/`baselineGitHeadSha` 全部清空，任务当前不具备可执行验收配置。

---

## 4. 对第 6 节初步裁决草案（`L1019–L1089`）及 `0f79879` 对账的逐条质询

### 4.1 §6.3 五条核心裁决

| 裁决 | 表态 | 质询与修订建议 |
| :--- | :--- | :--- |
| **1. V16-M3/M4 保留 `main` + 补定向 `PROC-01`** | **有条件同意** | 同意不回滚（旧库已丢失，回滚会造成无意义历史震荡，且 168/168 单测与 `memory lint` 实测可用）。但草案只写“补记解禁说明”未定义载体与授权：须在发版前补一条带日期与用户明确授权的解禁记录（建议写入 `docs/reviews/2026-12-20-...` 追加节或新裁决卡），并将 `B3` 审计设为发版硬门禁；若审计出现 Blocker，按 B3 结果降级/回退，不得因已合并而放行。`TASKS.md:113-114` 已有“按裁决补记解禁并纳入审计”的表述，但仍需闭环。 |
| **2. 统一候选发版 + `four-cell --strict` 改为按预算择机/非阻断质量信号** | **有条件同意（对“或显式降级”部分保留意见）** | “按预算择机或显式降级”表述过松，若没有固定触发条件，会实质架空 `DEC-07`。建议改为：① 所有发版必须通过确定性门禁（`typecheck`、`test`、`evals`、两项自检、3-OS CI）；② 将 `four-cell --strict` 设为**按风险触发**：凡触及 `src/core/prime`、`src/core/verify`、`src/core/memory`、宿主适配器或质量评测底座，或每次 minor 发布，必须执行并归档结果；仅纯文档/补丁类可豁免并说明；③ 若确因预算未跑 `four-cell`，发布说明必须明确写“真模型严格门禁未执行”，并由用户显式签署例外，不得以“质量信号”默认放行。对当前 v1.6.0 候选（含 M1/M2/备份/8 宿主/M3/M4），建议至少执行一次。 |
| **3. 4→8 宿主全局写入面暂不删除、全量纳入发版前审计** | **有条件同意** | 同意先审计再决定，但必须加“失败回退”分支：若 B3 审计未在发版前取得 `PASS`/`PASS WITH MINOR FIXES`，新增 4 宿主（`claude-code`/`gemini-cli`/`github-copilot`/`grok-build`）必须降级为“仅探测 + 提示”，不得保留自动全局写入；冻结继续新增宿主。审计范围须包含 `spawnSync` 外部 CLI 执行、配置路径/env 重定向 fail-closed、`--uninstall`、写前备份权限，以及 `SECURITY.md`/README `--global` 口径对齐。 |
| **4. 灾备：离线恢复手册 + 演练；后续 `ac restore`；provenance trailer 逐步启用** | **有条件同意** | 同意发版前至少交付离线恢复手册与一次真实演练，但草案需写死最低 DoD：从 `~/.agentcarry/backups/` 指定备份恢复到隔离目录，校验 manifest SHA-256、`integrity_check`、Schema 版本、能读出当前 6 项任务/3 条 L1/交接，并明确“存在活动连接时不做自动恢复”，记录失败回退流程；否则“有手册”可退化为纸面承诺。`ac restore`（B2）保持后续但不无期限，应绑定首个触发条件（如下次发版后/首次真实丢库事件后）。Provenance trailer 不建议对所有提交强约束（单人项目摩擦大、且可伪造/无法恢复 SQLite）；建议**日常可选、发版与安全验收声明提交强制/至少追溯补标**，并优先保证离机备份与恢复演练。 |
| **5. HANDOFF/TASKS 里程碑快照 + `PROC-01` 风险分级 + 原文入仓** | **有条件同意** | 同意快照定位与风险分级，但 `0f79879` 证明“半人工同步”仍会漂移：`TASKS.md` 新增任务未入 AC、HANDOFF 自称已对账。建议补充最小规则：① 不再把易变状态写进 HANDOFF 的“已完成”断言，所有动态状态仅留 AC 指针；② 里程碑同步后必须跑 `ac task list --all` 与 `ac doctor --json` 并记录；③ `PROC-01` 明确强制触发类：全局宿主配置写入/Hook 输出语义变更/Schema 迁移/备份恢复/verify 策略变更；原文必须脱敏入 `docs/reviews/`（或记录 SHA-256 + 生成时间）；④ 每次发版前核对“最近一次已审提交..候选提交”的差异清单，避免再次出现 `9fc129f..HEAD` 审计断档。 |

### 4.2 §6.4 Phase A–D 逐项表态

- **Phase A / A1（归档四份原文与联合裁决）**：**同意**。已核实 `docs/reviews/2026-12-20-full-history-audit-review-card.md` 共 1,089 行，含四份原文及第 6 节，隐私扫描未见本机绝对路径/用户名命中。
- **Phase A / A2（`HANDOFF.md`/`TASKS.md` 对账）**：**有条件同意（完成度不实）**。`TASKS.md:6` 死链已修、V16 已勾选、P2 已拆分、日期已修正；但：① `TASKS.md:119` 的 `AUDIT-2026-12-20-PRE-RELEASE` 不在 AC；② 4 项 P2 在 AC 中仍是旧标题且 `acceptanceCommand=null`；③ `TASKS.md:3` 宣称 AC 为唯一动态源，但 `ac task list --all` 仅 6 项且 done=0；④ `HANDOFF.md:5` 仍写基线 `5297029` 与未来时态本地提交，而当前 `HEAD=0f79879` 已提交。建议将 A2 标为“部分完成”，在下一次提交补齐 AC 任务同步或显式把 `AUDIT` 标为 TASKS 指针并同步更新 HANDOFF 措辞。
- **Phase A / A3（AC 交接、导出、自检、本地提交）**：**同意（已验证）**。`ac doctor --json` 0/0/0、`ac memory lint` 3/3 clean、`PROJECT_INDEX` handoff 与 `ac handoff show` 一致、`0f79879` 为本地提交未 push（ahead 1）。
- **Phase B / B1（修 S15 哨兵并补负向用例）**：**同意，且应列为第一个代码修复项**。本轮已复跑失败，证据充分。
- **Phase B / B2（测试封闭与 CI 加固）**：**同意**，但需指出命名冲突：草案 Phase B2 指“测试/CI”，而 §6.3 裁决 4 与 `TASKS.md:118` 的“B2”指 `ac restore`；建议将 Phase B 步骤改名（如 `B1`…`B6` 与 `RESTORE-B2` 区分），否则执行时易混淆。`XDG_CONFIG_HOME` 清理与 `.omp` 解耦均应包含；本轮静态核实测试文件未清理 XDG，复跑失败标 `UNVERIFIED`。
- **Phase B / B3（定向 PROC-01 补审）**：**同意**。范围应同时覆盖 `9fc129f..HEAD` 的 8 宿主全局写入路径、`claude-code.ts` hook 语义与 V16-M3/M4；必须独立评审、原文归档；若 4 宿主审计不过，按裁决 3 降级。
- **Phase B / B4（SECURITY 威胁模型 + 离线恢复手册）**：**同意**，补充：手册必须配一次演练证据；`SECURITY.md` 须明确区分核心进程/验收子进程/宿主 CLI/外部模型网络边界、8 宿主 `--global` 写入、备份文件权限与同机边界；补充 `README.md:106` 误表述修正。
- **Phase B / B5（专题文档与双语能力矩阵对齐）**：**同意**；必须包含 `README.md:106`、`:77` 测试数、`:220` Gemini 状态、`:333` 基线版本、`docs/CAPABILITIES.md:1`，以及三份专题文档的 `superseded` 标注。
- **Phase B / B6（版本身份与发布门禁）**：**有条件同意**。必须明确候选版号与固定安装目录，结束 `1.4.1` 身份混用；重取并记录当前 `staticPrefixSha256`（并说明换机后 L1 重录导致的变化）；推送后核验 3-OS CI；真模型门禁按裁决 2 的修订口径执行或显式签署例外。
- **Phase C / C1（DOGFOOD-14D）**：**有条件同意**。当前 12-21 窗口将受 Phase B 改代码/换版本污染，不能直接当作正式 14 天基线；须在冻结候选后重置/分段（详见 §5.1），并把 `d14.mjs` 纳入仓内或固化 SHA-256、journal 补 `acVersion`/构建摘要。
- **Phase C / C2（受控 `ac restore` 与升级回归）**：**同意**，但应把 `ac restore` 的触发时点与离线恢复手册验收绑定，避免再次悬空；`UPGRADE-REGRESSION-01` 须在候选定版后做合成 Schema v7→v8 迁移与双路径回归。
- **Phase C / C3（trailer、拆分热点、路径脱敏）**：**同意**，保持非发版硬阻断；trailer 在发版/安全提交上按裁决 4 条件强制。
- **Phase D（长期挂起项）**：**同意**。`AC-014`、`PreToolUse 2C`、`MEM-COEXIST Part C`、继续扩宿主与已否决项维持冻结。

### 4.3 `0f79879` 对账提交抽检

- `git show 0f79879 --stat`：5 个文件，`HANDOFF.md`、`TASKS.md`、`.agentcarry/PROJECT_INDEX.md`、`docs/launch/monitor-targets.json`、归档卡；未触碰 `src/`、`test/`、`evals/`，与任务卡说明一致。
- `docs/launch/monitor-targets.json`：`jq empty` 通过，新增 `account_inboxes` 与 `HANDOFF.md:14` 描述一致；未见凭据（仅公开 URL）。
- `PROJECT_INDEX.md:28` 的 `hoff_b96950ef-ced2-4090-a87c-efe0b1d5ddd4` 与 `ac handoff show` 一致，`ac doctor` 0/0/0，投影已同步。
- **未闭环/表述不实处**：
  1. `HANDOFF.md:5` 仍以 `5297029` 为基线并写“本轮归档与对账完成后作本地提交”，而该文件已包含在 `0f79879` 提交中；
  2. `HANDOFF.md:18` 称已同步对账 `TASKS.md`，但 AC 未同步 `AUDIT-2026-12-20-PRE-RELEASE` 与 4 项 P2 任务字段；
  3. `TASKS.md:111-114` 将 V15/V16 勾为 `[x]`，但新库 `ac task list --all` 无这些任务且 `done=0`；应在 TASKS 或 HANDOFF 中注明“历史完成记录随旧库丢失，以 Git/文档为历史证据”；
  4. `HANDOFF.md:26` 的 `typecheck/test/evals` 结果注明来自前序验证/独立审查，本轮未重跑，口径诚实；但读者易忽略“非本轮实测”，建议将“本轮实测”与“历史复核”分成两行。

---

## 5. 关键落地冲突方案

### 5.1 Phase B 清债 vs `DOGFOOD-14D` 基线冲突解法

**明确建议：先完成 Phase B 代码/测试/版本身份清债并冻结候选构建，再在固定候选构建上重置正式 `DOGFOOD-14D`；不要在同一 14 天窗口内一边改 Phase B 代码一边混采正式基线。**

理由与操作边界：

1. 当前 `DOGFOOD-14D` 于 `2026-12-21` 重置，验收命令仍为仓外 `node ~/.agentcarry/d14.mjs`，`baselineGitHeadSha=null`、`maxVerifyAttempts=null`；同时 `ac` 通过 `~/.local/bin/ac` 指向仓库工作树 `dist/`，任何构建都会改变运行时行为。
2. Phase B 将修改 `evals/agent-bench/self-test.mjs`、`evals/dogfood-self-test.mjs`、`test/v151-setup-auto-native.test.ts`、CI、版本号、README 等——这些都直接改变被测构建与验收口径；若继续按 12-21 窗口计数，样本无法归因到稳定版本，且可能触发提前 `ac verify` 失败消耗尝试。
3. 建议操作：
   - 将 2026-12-21 起至候选冻结前的样本标记为 `pre-PhaseB` 非正式观察，不计入正式 14 天验收；
   - Phase B 完成后安装 `1.6.0-rc.1`（或最终候选版本）到仓库外固定目录，替换 `~/.local/bin/ac` 指向该固定目录，不再指向仓库 `dist/`；
   - 将 `DOGFOOD-14D` 任务重置为新的 14 天周期，写入 `baselineGitHeadSha`=候选提交、`maxVerifyAttempts`=固定上限（建议 2–3）、`acceptanceCommand` 指向入仓后的 `d14.mjs` 或记录其 SHA-256；
   - journal 增加 `acVersion`/构建 SHA-256 字段；每日记录构建变更，严禁中途重构建覆盖；
   - 若用户坚持保留 12-21 窗口，只能按构建摘要分段，且仅将候选冻结后的完整 5+9 天段作为正式验收依据；不满足则必须重置。
4. 结论：**正式验收与发布解耦但版本绑定：Phase B 清债与候选定版优先；发布可在候选门禁与 B3 审计通过后先行，DOGFOOD-14D 在固定 v1.6.0 构建上并行正式运行，用于约束后续功能，不反向阻塞已通过审计与门禁的 v1.6.0。**

### 5.2 下一正式版本号、候选构建隔离与发布说明切分方案

**推荐：单一正式版本 `v1.6.0`；候选阶段使用 `1.6.0-rc.1`（本地固定目录隔离，不上 npm 或仅发 `next` tag）。**

- **版本号选择**：当前最新公开版本为 `v1.4.1`，`main` 已包含内部称为 v1.5（评测底座/L2）、v1.5.1（备份/setup）、v1.6（M3/M4）的三波能力。由于 V16 决定保留主线，拆成多个版本需要额外分支/回退且与“功能冻结、单次清债”冲突；语义上这些均为向后兼容的新功能，发布 `v1.6.0` 与内部阶段口径一致，也能避免“v1.5.0 发布却包含 v1.6 特性”的文档混乱。若维护者坚持严格连续 minor，也可用 `v1.5.0` 但需统一改写内部 v1.5/v1.5.1/v1.6 引用，不推荐双轨。
- **候选隔离**：
  1. Phase B 完成后将 `package.json` 升为 `1.6.0-rc.1`（或 `1.6.0-rc.1+<sha>`），并让 `ac --version` 输出构建身份（版本 + 短 commit + dirty 标记）；
  2. 构建产物安装到仓库外固定目录（如 `~/.local/share/agentcarry/1.6.0-rc.1/`），`~/.local/bin/ac` 指向该目录；禁止继续以工作树 `dist/` 作为 Dogfooding 运行版本；
  3. 记录 `git rev-parse HEAD` 与构建摘要到 `HANDOFF`/任务日志，作为 dogfood 分段依据。
- **发布说明切分**（对 `v1.4.1..HEAD` 的 33 笔提交，含 `0f79879`，按主题而非逐笔罗列）：
  1. **v1.5 评测与上下文质量**：反事实评测基线、首写前 L2、`prime` 重排与规则补全页；
  2. **v1.5.1 安全与接入**：`ac backup`/`verify`、`ac setup` 无损合入/卸载、原生全局 MCP（8 宿主，标注已实机签收 vs 仅代码/单测覆盖）；
  3. **v1.6 记忆与历史可见性**：`memory lint/revise/confirm/retire`、`handoff save --lesson`、只读历史 CLI（`handoff list --all`/`task log`/`memory history`/`events --jsonl`）、`scope list`、MCP Standby、Claude 未绑定 worktree 提示；
  4. **质量与限制声明**：明确 `four-cell --strict` 是否执行（未执行必须如实写“未执行/预算原因”）、已知限制与未验证宿主/平台。
- **发布门禁顺序**：候选构建 → 确定性门禁 + 两项自检 + 3-OS CI → B3 定向审计 + B4 文档/恢复演练（并行可接受）→ 真模型门禁或显式用户例外 → 推送/标签/npm 发布（须人工授权）→ 固定构建启动正式 `DOGFOOD-14D`。

---

## 6. 最终推荐执行序列（严格按先后顺序，≤10 步）

| 序号 | 步骤名称 | 依赖 | 改动/审查范围 | 最小 DoD 与验证命令 | 是否需人工授权 / 独立审计 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | 冻结正式 Dogfood 计时并固化当前观察边界 | 无 | `HANDOFF.md`/`TASKS.md`/AC `DOGFOOD-14D` 说明；保留 12-21 样本为 `pre-PhaseB` 非正式段；记录 `d14.mjs`/`.omp` 扩展摘要计划 | `ac task show DOGFOOD-14D --json` 记录状态说明；不提前 `ac verify`；`git status` 干净（除授权改动） | 需用户确认重置口径；AC 任务策略修改需人工 TTY |
| 2 | 修复 B1/B2 代码与测试封装 | 步骤 1（明确冻结口径后） | `src/adapters/claude-code.ts` 不强行回退语义；更新 `evals/agent-bench/self-test.mjs:1277` 断言并补无 manifest 负向用例；解耦 `evals/dogfood-self-test.mjs:11` `.omp` 依赖（移入 `evals/` 或显式 skip/摘要）；清理 `test/v151-setup-auto-native.test.ts` 的 `XDG_CONFIG_HOME`；将两项自检接入 `.github/workflows/ci.yml` 与 `package.json` `prepublishOnly` | `npm run typecheck && npm test`；`node evals/agent-bench/self-test.mjs` 全 PASS；`node --test evals/dogfood-self-test.mjs` 洁净环境 PASS；`npm run evals` PASS | 常规代码审查；不写全局配置 |
| 3 | 对齐 AC SQLite 与 Markdown 账本 | 步骤 2 基线稳定后（可与步骤 4 并行准备） | 在 AC 中新增/更新 `AUDIT-2026-12-20-PRE-RELEASE` 与 4 项 P2 的标题、验收命令、基线与尝试上限；修正 `HANDOFF.md:5`、`:18`、`:26`、`:32`；同步 `TASKS.md` 与 `.agentcarry/PROJECT_INDEX.md` | `ac task list --all` 与 `TASKS.md` 一致；`ac task show ... --json` 显示合理字段；`ac doctor --json` 0/0/0；`ac export-index` 后 `git diff --check` | 写 AC SQLite/任务需人工授权或 TTY 确认；提交需授权 |
| 4 | 完成 Phase B3 定向独立审计 | 步骤 2 完成、候选代码冻结后 | 范围 `9fc129f..HEAD`（含 `host-native-mcp.ts` 8 宿主、`setup*.ts`、`claude-code.ts`、MCP Standby、V16-M3/M4 与 `9ef4ad6` 等）；原文脱敏归档 `docs/reviews/`；若 4 宿主审计不 PASS，降级为仅探测+提示 | 独立审计卡归档并给出 `PASS`/`PASS WITH MINOR FIXES`；所有 Blocker/High 关闭；`docs/reviews` 可检索到原文/HASH | **必须独立审计**；人工审阅归档 |
| 5 | 完成 Phase B4/B5 文档、安全与恢复演练 | 步骤 4 或并行 | 更新 `SECURITY.md` 威胁模型（宿主 CLI、8 宿主全局写入、备份/恢复权限、网络边界、Node ≥24）；编写并演练离线恢复手册；对齐三份专题文档 `superseded`；更新 `README.md`（`:77`、`:106`、`:220`、`:333`）、`docs/CAPABILITIES.md`（及中文版）、分级宿主矩阵 | 文档检查/`git diff --check`；恢复演练记录中包含 manifest SHA-256、`integrity_check`、Schema/任务/L1 读取结果；`grep` 检查 README 不再声称“从不编辑全局宿主配置” | SECURITY 与恢复演练需人工审阅；真实 DB 恢复演练需授权 |
| 6 | 候选版本身份与隔离构建 | 步骤 2–5 完成 | `package.json` 升 `1.6.0-rc.1`；构建安装到仓库外固定目录并切换 `~/.local/bin/ac`；重取并记录 `staticPrefixSha256`；必要时补充 `--version` 构建身份 | `ac --version` 显示候选版本+commit/digest；`ac prime --changed --json` 记录新 `staticPrefixSha256`；仓库 `dist/` 不再被 dogfood 使用 | 安装/全局 PATH 调整需授权；无需独立审计 |
| 7 | 候选确定性门禁与 3-OS CI | 步骤 6 | 在候选提交运行 `typecheck`/`test`/`evals`/两项自检；若需推送触发 CI，需授权推送（非发布） | `npm run typecheck && npm test && npm run evals` + 两项自检全绿；3-OS CI 结果（Linux/macOS/Windows, Node 24）通过并记录 commit | 推送需明确授权；CI 结果独立核验 |
| 8 | 真模型门禁决策与执行 | 步骤 7 | 按修订后的裁决 2：运行 `four-cell --strict` 并归档结果，或由用户显式签署例外；在发布说明记录模型/样本/结果 | 有归档实测结果，或发布说明/裁决卡中有明确例外记录与用户签署；不得伪造通过 | 需外部模型预算授权与人工裁决 |
| 9 | 发布 `v1.6.0` 与发布说明 | 步骤 4、5、7、8 全绿 | 打 tag `v1.6.0`、npm publish、更新双语 README/CAPABILITIES/变更说明；按主题说明 `v1.4.1..HEAD` 33 笔提交；保留 4 宿主审计与恢复演练证据 | 版本/标签/包内容一致；`npm view` 与本地 CLI 版本一致；3-OS CI 通过；发布说明无夸大 | **必须人工明确授权发布**；建议独立复核发布清单 |
| 10 | 在固定 v1.6.0 构建上正式重置并运行 `DOGFOOD-14D` | 步骤 6/9（固定构建可用） | AC 任务设置 `baselineGitHeadSha`、`maxVerifyAttempts`、候选版号/摘要；journal 增加版本/构建字段；每日记录；到期后 `ac verify` + `ac task done` | `ac task show DOGFOOD-14D --json` 字段齐全；journal 按统一构建采集；不提前验证；到期样本满足 5+9 天 | 任务策略/TTY 配置需人工确认；到期验收需授权 |

---

**本轮未验证项（显式标注）**：`0f79879` 的 3-OS CI 状态（仅文档改动、未推送，`UNVERIFIED`）；`npm` 线上 latest 版本（未联网，`UNVERIFIED`）；完整 `npm test`（168/168）与 `npm run evals`（6/6）本轮未重跑（避免写 `dist/`，沿用首轮/归档在 `5297029` 上的结果，`UNVERIFIED` 本轮复跑）；`test/v151-setup-auto-native.test.ts` 在外部 `XDG_CONFIG_HOME` 下的失败复现（静态确认代码未清理 env，Claude 报告为该结果，`UNVERIFIED` 本轮复跑）；`dogfood-self-test` 洁净克隆 7/8（静态确认 `.omp/` 被忽略、未跟踪，`UNVERIFIED` 洁净克隆实跑）；宿主 CLI 被 `ac setup` 拉起后的联网/副作用行为（`ASSUMPTION`）。

---

## 四、GLM 交叉复核原文

# GLM 第二轮交叉复核报告：AgentCarry 全周期四方审计总评

> **评审方**：GLM（独立只读交叉复核者）· **日期**：2026-12-21
> **任务卡**：`docs/reviews/2026-12-21-full-history-audit-cross-review-card.md`
> **基线**：`main@0f79879`（`git status -sb` → 领先 `origin/main` 1 笔；工作树仅本轮任务卡未跟踪；`git show 0f79879 --stat` 确认仅改 5 份文档/投影/配置文件，`src/`、`test/`、`evals/` 零变更）
> **纪律声明**：全程只读。实跑项仅 `evals/agent-bench/self-test.mjs`、`evals/dogfood-self-test.mjs`、`test/v151-setup-auto-native.test.ts`（三者均只写 `tmpdir`、只读 `dist/`）；运行前后 `dist/cli/index.js` mtime（`2026-12-21 07:31:06`）与 `git status --porcelain` 均不变。未 build、未提交、未改 AC SQLite / 宿主配置、未加载 `*.transcript.jsonl`。全文无本机用户名、绝对路径或凭据。

---

## 0. 本轮独立实测摘要（供后文引用）

| 核验项 | 实测结果 |
| :--- | :--- |
| `node evals/agent-bench/self-test.mjs` | **FAIL（exit 1）**，`self-test.mjs:1277`：期望 `true`，实际 `undefined` —— **独立复现 Claude B-01** |
| `node --test evals/dogfood-self-test.mjs` | 本机 **8/8**；但 `evals/dogfood-self-test.mjs:11` 引用 `../.omp/extensions/dogfood.js`，`.gitignore:24` 忽略 `.omp/`，`git ls-files .omp` = 0 —— **坐实 Claude H-04** |
| `XDG_CONFIG_HOME=<仓外临时目录> node --test test/v151-setup-auto-native.test.ts` | **16/19（3 失败）**；`env -u XDG_CONFIG_HOME` → **19/19** —— **独立复现 Claude M-08**（本 shell 默认 `XDG_CONFIG_HOME=~/.config` 恰为默认值，故首轮 168/168 掩盖了非封闭性） |
| `ac doctor --json` / `ac memory lint` | `0/0/0`，`ok: true`；`checked=3, findings=0` |
| `ac stats --json` | tasks **`done: 0`**（in_progress 1 / ready 4 / suspended 1）；`l1ActiveSlots: 3`；`staticPrefixSha256=9daa8535…` |
| `ac task show <4×P2>`（新库） | 四项均 **`acceptanceCommand: null`**、`baselineGitHeadSha: null`、`allowedProtectedPaths: []`；`DOC-ONBOARD-01` 标题仍含"（PROC-02）" —— **新发现（首轮四报告均未覆盖，因旧库中命令为 `npm run typecheck && npm test`）** |
| `ac task show DOGFOOD-14D` | `acceptanceCommand=node ~/.agentcarry/d14.mjs`、`maxVerifyAttempts=null`、`baselineGitHeadSha=null` —— 与 DS H-04 在旧机的记录**逐字相同**；`~/.agentcarry/d14.mjs`（2739 B，仓外）；journal 9 行全为 12-21，**0 个版本/构建字段** |
| PATH `ac` 解析链 | `~/.local/bin/ac` → `~/.local/lib/node_modules/@agentcarry/cli` → **`npm link` 软链回仓库 `~/Projects/AgentCarry`**；`ac --version` = `1.4.1`；全局 `dist/adapters/host-native-mcp.js` 含 8 宿主符号 —— Claude H-02 在新机**原样复现** |
| Git 计数 | `v1.4.1..HEAD` = **33**（首轮 32）；全史 103；`AgentCarry-Task` / `AgentCarry-Verify` trailer **0/103** |
| `9fc129f..HEAD` 安全适配层 | 4 提交（`833c0e2` / `baf3bc1` / `9ef4ad6` / `1539312`）改 `host-native-mcp.ts` / `setup*.ts` / `claude-code.ts` / `mcp/server.ts`：5 文件 +590/−162；`docs/reviews/` **无 V16 审计卡**；v151 卡 `:79` / `:85` 原文仍"待补录" |
| `SECURITY.md` | 最后修改 `5df0c2a`（2026-12-09）、28 行；对 `setup` / `backup` / `spawn` / 全局写入 / `XDG` **0 处覆盖** |
| README / CAPABILITIES | `README.md:77` "120 tests"（main 为 168）；`:220` Gemini CLI "Unverified"（`baf3bc1` 已 verify）；`:333` v1.4.1；`docs/CAPABILITIES.md:1,7,11` 以 v1.4.1 为基线 |
| 两份评审卡脱敏扫描 | 0 命中 |
| `ac task claim` 基线预检 | `workflow-commands.ts:1290-1338` 已有 `baseline_git_head=(none…)` 提示文案；是否阻断 **UNVERIFIED** |
| UNVERIFIED 项 | 远端 3-OS CI 结论；Windows CI 下两自检可运行性（`self-test.mjs` 0 处平台守卫且用 symlink/chmod；`dogfood-self-test.mjs` 5 处守卫但含 `process.kill(-pid)` 进程组杀）；12-15 旧 51 次 trace 是否含 `acBinSha256` |

---

## 1. 总体交叉评语

四份首轮报告含金量高且互补：DS 强在决策链与账本对账，Claude 强在可执行复现（B-01 / H-04 / M-08 三项本轮全部独立复现），OpenAI 强在发版门禁的结构化拆解，GLM（我方）强在灾备实证但弱在夹具级复现。第 6 节草案对 §6.2 七项共识的归并准确，Phase A 已按承诺落地且质量合格（doctor 0/0/0、脱敏 0 命中、TASKS.md 拆分清晰），**但草案存在两处结构性未决冲突**：其一，§6.4 Phase B 要求反复运行 `npm test`（= `npm run build` + 测试，`package.json:63`），而 PATH 上的 `ac` 经 `npm link` 直指该 `dist/`，journal 又无版本字段——**按草案执行，DOGFOOD-14D 的样本将在不可观测的情况下被 Phase B 每次构建替换**，C1 把版本字段推到"Dogfooding 期间"为时已晚；其二，§6.3 裁决 2 的"或显式降级为非阻断质量信号"是一个无替代门禁的无条件逃生口，而 B-01 恰恰证明"确定性测试全绿 + 哨兵已坏"可以并存，DEC-07 将因此失去唯一可测载体。此外，草案裁决 1 宣称"在此正式补记解禁说明"，但 §6.3 与 `0f79879` 均只写了"补记解禁"的指针，V16 提前落地的 `origin_why`（放弃了等待何种证据）至今没有实体文本。

---

## 2. 自身首轮报告复盘

### 2.1 其他方抓出但我方首轮遗漏的关键问题（按重要度排序）

1. **Claude B-01（`self-test.mjs:1277` 哨兵回归）**——最重要的单项可执行发现，我方完全漏报。漏因：我方 H-07 把真模型门禁当作"预算/授权"问题讨论，未意识到门禁自身的夹具已经损坏；我方只跑了 `node --test "test/**/*.test.ts"`，未跑 `self-test.mjs`。
2. **Claude H-03 / DS H-05 的"超出裁决范围"维度**——我方 H-02 只指出 V16 顺序反转，未指出 `baf3bc1` + `9ef4ad6` 把全局写入宿主从 12-16 裁决的第一批 4 个（roadmap 卡 `:1018`：codex/opencode/agy/pi）扩到 8 个，属于第二次无裁决记录的范围扩张。我方 H-07 泛泛提到 `spawnSync` 面，但没把它和裁决边界对上。
3. **Claude H-04（`dogfood-self-test` 依赖被忽略文件）**——我方 H-01 指出 journal 无版本字段、脚本仓外，但没发现一个受版本控制的测试硬依赖未跟踪文件。
4. **Claude M-08（`XDG_CONFIG_HOME` 测试不封闭 + 产品 fail-closed）**——我方首轮的"168/168 新机一次复现"是在 `XDG_CONFIG_HOME` 恰为默认值的机器上得到的，未变更环境变量，因此把一个非封闭测试当成了绿。**这是我方方法论层面的失误**，不仅是条目漏报。
5. **OpenAI H-03（DoD 与 `acceptanceCommand` 不对等）**——我方未覆盖。本轮进一步发现新库中 4 个 P2 的 `acceptanceCommand` 为 `null`，问题形态已变但更严重（见 §3.1）。
6. **OpenAI M-09 / Claude M-06（TTY 审批 ≠ 强身份；白名单验收前 90 秒内放宽）**——我方未覆盖。后者所在旧库已丢失，无法复核（UNVERIFIED），但"白名单放宽须写 reason"的改进建议独立成立。
7. **Claude M-02（推送授权来源不明）**——我方 H-04 只指出"HANDOFF 写未 push 而实际已同步"，没有追问那次 push 是否有明确授权记录。
8. **DS H-02（专题文档仍要求已否决能力）**——我方在 §三 复评表里顺带提到"PROC-02 降级不彻底"，但未作为独立发现立项，导致它没进我方的"发版前必做"清单。
9. **OpenAI H-02（旧库 `a2c65a8` 基线冲突）**——新机上我方无库可见，情有可原，但"长寿命 ready 任务基线过期"这一模式风险我方未抽象出来。
10. **Claude L-01（`ac stats/doctor --json` 输出绝对路径）**——本轮 `ac stats --json` 实测 `worktreePath` / `dbPath` / `cloneRootPath` 均为绝对路径，我方漏报。

### 2.2 我方首轮报告需修正 / 降级 / 撤回的条目

| 我方 ID | 处置 | 理由与依据 |
| :--- | :--- | :--- |
| B-01（SQLite 唯一事实源全量丢失、无恢复路径） | **降级 Blocker → High**，重新定性 | 附录 B 已撤回"export-index 覆盖陷阱"；`0f79879` 后投影已刷新（doctor 0/0/0）。更关键的是：旧机备份与库同机一同丢失，即使当时存在 `ac restore` 也救不回来——**真实根因是"无异地副本"而非"无 restore 命令"**，我方首轮把两者混为 Blocker。保留 High：`done: 0` 证实历史 verify 证据不可恢复；4 个新备份目录（12-21 20:58）仍在 `~/.agentcarry/backups/` 同机；`grep -rl '"restore"' src/` = 0。发版硬条件改为"手册 + **实跑一次演练** + 异地副本"，`ac restore` CLI 可后置（与 OpenAI H-05 / Claude M-07 口径对齐） |
| H-01（DOGFOOD-14D 失效且设计不可灾备） | **维持 High**，新增观察 | 重建后策略字段与旧机逐字相同（`maxVerifyAttempts=null` / `baselineGitHeadSha=null` / 脚本仓外 / journal 0 版本字段）——**重建未吸收任何首轮建议**。新增：§6.4 C1 将版本字段推到"Dogfooding 期间"，但 Phase B 每次构建都会换掉被 dogfood 的二进制，字段必须在 Phase B 首次构建**之前**加入（或先钉住二进制，见 §5.1） |
| H-02（裁决顺序被无记录反转） | **维持 High**，措辞收敛 | "~4,700 行在 42 分钟内落地，代码**必然**已在延期期间编写"改为"**高度可能**"——逻辑推断合理但属推断（ASSUMPTION）。本轮补充：草案裁决 1 与 `0f79879` 仍未写出解禁的 `origin_why` 实体 |
| H-03（4 个 ready P2 代码已合入、无 claim/verify/done） | **降级 High → Medium**，范围收窄 | `0f79879` 已在 TASKS.md 完成"已交付 / 剩余"拆分（Markdown 侧已缓解）。剩余缺口在 AC 侧：`rev=1 ready` 未拆分、标题仍含"（PROC-02）"、且 **`acceptanceCommand: null`**（新发现）。降级理由：新 HANDOFF 的 next action 已指向 Phase B 而非这 4 项，重复派工风险下降 |
| H-04（TASKS.md / HANDOFF.md 与 Git 矛盾） | **降级 High → Low**，改为结构性观察 | `0f79879` 已修正 V16 勾选、push 状态、Node ≥24 口径。残余：HANDOFF 写"基线 `5297029`…本轮归档与对账完成后作本地提交"，而提交后 HEAD 即为 `0f79879` 且领先 1——**已提交快照无法自指其自身提交**，这是 Claude M-03 指出的结构性问题，靠对账无法根除，只能靠定位降级（裁决 5 方向正确） |
| H-05（审计原文空心化） | **维持 High** | v151 卡 `:79` / `:85` 仍"待补录"；无 V16 卡。正面：12-20 总档是**首份完整收录四方原文的卡**，应成为惯例（裁决 5 已采纳） |
| H-06（验证证据无 Git 投影） | **降级 High → Medium**，但改为 Phase B 强制项 | 0/103。它不是发版阻断项，但 Phase B 的修复提交（B-01 等）正是最需要 trailer 的提交；草案 C3"重要任务提交启用"太软，应前移为 B 级硬要求。历史提交**不**回填（改写历史需授权且变更哈希） |
| H-07（发布门禁未闭环） | **维持 High**，成为本轮 §6.3 裁决 2 的核心质询对象 | `ci.yml` 与 `prepublishOnly` 确认均不含两自检；本轮 B-01 复现使该条从"流程悬空"升级为"夹具已坏" |
| M-01（备份同机同盘） | **维持 Medium** | 新观察：4 个项目备份目录 12-21 20:58 创建于 `~/.agentcarry/backups/`，是否已有异地副本 UNVERIFIED |
| M-02（节奏与计划脱节、周次表述） | **撤回（已解决）** | `0f79879` 已把 TASKS.md 阶段标题从"第 N 周"改为实际日期/版本 |
| M-03（能力声明陈旧） | **维持 Medium**（发版阻断性 Medium） | `README.md:77,220,333`、`docs/CAPABILITIES.md:1` 实测未变；由 B5 承接 |
| M-04（静态前缀取证缺口） | **维持 Medium** | HEAD 前缀现为 `9daa8535…`，仍无"HEAD 上逐字节稳定"的归档记录；由 B6 承接 |
| M-05（复杂度集中） | **维持 Medium**（发版后） | 无新证据，不动 |
| M-06（TASKS.md 规则失效） | **部分解决 → Low** | `0f79879` 删除了指向不存在归档文件的死链 |
| L-01（Node 口径） | **撤回（已解决）** | `0f79879` 统一为"Node ≥24 LTS（CI 为 Node 24）" |
| §0 "168/168" 的隐含结论 | **修正** | 该结论只在 `XDG_CONFIG_HOME` 为默认值时成立；应改写为"默认环境下 168/168；环境封闭性存在缺口（Claude M-08）" |

---

## 3. 四份报告核心发现交叉核验矩阵

| 归并议题 | 来源报告与原 ID | 核验状态 | 独立复核依据 | 建议定级 |
| :--- | :--- | :--- | :--- | :--- |
| V16-M3/M4 反转 12-16 锁定裁决；无解禁记录、无审计卡 | DS B-01；GLM H-02/H-05；Claude H-03；OpenAI M-06 | **坐实**（治理层） | roadmap 卡 `:976`（延期）、`:1018`/`:1139`（B2→C→D）；`35b283e` / `1539312`；`ls docs/reviews \| grep -i v16` → 0；`0f79879` 仅在 TASKS/HANDOFF 写"补记解禁"指针，无 `origin_why` 实体 | **High**（非 Blocker：`ac memory lint` 3/3、单测通过、无架构毁损；回退制造无谓震荡） |
| `self-test.mjs:1277` S15 哨兵与 V16-M4 Hook 语义冲突，CI 不可见 | Claude B-01 | **坐实（本机复现）** | `src/adapters/claude-code.ts:122-135`（含 manifest 未绑定 → `systemMessage`，无 `suppressOutput`）；`self-test.mjs:1277` 断言 `suppressOutput === true`；`:1734` 确认 S15 夹具含 `project.toml`；`ci.yml` 无此步 | **Blocker**（发版门禁夹具损坏） |
| `dogfood-self-test.mjs` 硬依赖被忽略的 `.omp/extensions/dogfood.js` | Claude H-04 | **坐实** | `:11`；`.gitignore:24`；`git ls-files .omp` = 0；本机 8/8 仅因未跟踪文件（2412 B，12-21 07:31）存在 | **High** |
| `XDG_CONFIG_HOME` 测试不封闭；产品对自定义 XDG 用户 fail-closed | Claude M-08 | **坐实（本机复现）** | test 文件 0 处引用 XDG；`host-native-mcp.ts:129-134` 拒绝；复现 16/19 vs 19/19 | **Medium**（测试）+ 文档缺口（产品侧需 README FAQ） |
| 4→8 宿主全局写入超出裁决第一批范围，且 Round-5 PASS 后未复审 | Claude H-03；DS H-05；OpenAI M-06 | **坐实** | `host-native-mcp.ts:17-36` 8 宿主；roadmap 卡 `:162/:243/:1018` 第一批限 codex/opencode/agy/pi；`9fc129f..HEAD` 4 提交 +590/−162；无复审卡 | **High**（安全写入面） |
| `package.json` / `ac --version` 报 `1.4.1` 却承载 33 笔未发布提交；`npm link` 直指工作树 | DS B-02；OpenAI H-01；Claude H-02；GLM H-07 | **坐实（已 33 笔）** | `package.json:3`；`readlink -f ~/.local/lib/node_modules/@agentcarry/cli` → 仓库；`git rev-list --count v1.4.1..HEAD` = 33 | **Blocker**（发版前） |
| 4 个 P2 `ready` 任务代码已合入、无 claim/verify/done；TASKS.md 与 AC 脱节 | DS H-03；GLM H-03；Claude H-01；OpenAI M-04 | **部分缓解 / 本质仍在** | `0f79879` TASKS.md 已拆分；AC 仍 `rev=1 ready`、标题含"（PROC-02）"、**`acceptanceCommand: null`** | **Medium** |
| `HANDOFF.md` 与 Git/AC 多处矛盾 | DS H-01；GLM H-04；Claude M-02/L-05 | **已缓解 / 结构性复发** | `0f79879` 已修；快照写 `5297029` 而提交后即 `0f79879` | **Low** |
| 专题文档残留已否决能力（`ac onboard` / `ac export-docs` / 七文档 / doctor 文档门禁） | DS H-02；OpenAI L-01；Claude M-04 | **坐实，`0f79879` 未处理** | `docs/ac-onboarding-scenarios.md:54-62`；`docs/ac-adoption-risk-register.md:95`；由 B5 承接 | **Medium** |
| `SECURITY.md` 自 12-09 未更新，不覆盖新攻击面 | DS M-01；GLM H-07；OpenAI H-06；Claude M-07 | **坐实** | `git log -1 -- SECURITY.md` → `5df0c2a`；28 行；0 覆盖 | **High**（发版前） |
| `ac restore` 缺失、恢复从未演练、备份同机 | GLM B-01；DS M-01；OpenAI H-05；Claude M-07 | **坐实** | `grep -rl '"restore"' src/` = 0；`~/.agentcarry/backups/` 4 目录同机 | **High**（发版前须手册 + 实跑演练 + 异地副本；CLI 可后置） |
| SQLite 状态库随设备丢失、`done: 0` | GLM B-01 / 附录 B | **坐实（事件已发生）** | `ac stats --json` `done: 0`；`ac events` 仅 12-21 起事件 | **High**（见 2.2 降级理由） |
| DOGFOOD-14D 验收脚本仓外、无 baseline / attempts、journal 无版本字段 | DS H-04；GLM H-01；OpenAI M-05；Claude H-04 | **坐实，重建后逐字复现** | `ac task show DOGFOOD-14D`；`d14.mjs` 仓外 0700；journal 9 行 0 版本字段；`evals/dogfood.mjs:29-34` entry 结构无版本 | **High** |
| 验证证据无 Git 投影（trailer 0/103） | GLM H-06 | **坐实** | `git log --format='%(trailers:key=AgentCarry-*)'` 计数 0 | **Medium**（Phase B 起强制） |
| 真模型 `four-cell --strict` 门禁未闭环 | DS B-02；GLM H-07；OpenAI H-04；Claude M-01 | **坐实** | `HANDOFF.md`；`ci.yml`；`cli.mjs:93`（`--arm-a/--arm-b`）；`four-cell.mjs:105` 依赖 `acBinSha256`（V15-M1 新增字段）→ 12-15 旧 51 次 trace 很可能不可直接作对照（**ASSUMPTION**，需以旧 trace 实测） | **High**（见 §4.1 权衡 B） |
| 审计原文空心化（v151 卡"待补录"） | GLM H-05；OpenAI M-06 | **坐实** | `2026-12-16-v151-backup-setup-code-audit-card.md:79,85` | **Medium** |
| 旧库 `a2c65a8` 受保护路径基线冲突 | OpenAI H-02 | **已失效**（新库 `baselineGitHeadSha=null`） | `ac task show`；模式风险仍在（`workflow-commands.ts:1290-1338` 已有提示文案） | **Low**（建议项） |
| DoD 与 `acceptanceCommand` 不对等 | OpenAI H-03 | **形态已变、更严重** | 新库 4 P2 `acceptanceCommand: null` → `ac verify` 根本无法运行 | **Medium**（并入 §3.1 新发现） |
| TTY 审批非强身份 | OpenAI M-09；Claude M-06 | **坐实（已登记的设计边界）** | `docs/ac-adoption-risk-register.md:9`；`src/cli/shared.ts` TTY 判定 | **Low**（文档化即可） |
| "Verified"标签偏宽、无过期机制 | Claude M-05；GLM M-03；OpenAI M-08 | **坐实** | `README.md:214-226`（agy↔cursor 仅 1 次切换标 Verified；签收版本停在 12-09） | **Medium**（B5 分级矩阵） |
| 推送授权来源不明 | Claude M-02 | **UNVERIFIED**（旧库丢失） | — | **Low** |
| 白名单验收前 90 秒内放宽 2→3 | Claude M-06 | **UNVERIFIED**（旧库丢失）；改进建议独立成立 | — | **Low** |
| 单包合理但 13 文件超千行 | 四方 | **坐实** | 首轮统计一致；本轮无变化 | **Medium**（发版后） |
| 102 vs 101 off-by-one | DS L-01；OpenAI L-02；Claude L-04 | 事实正确；现为 103 | `git rev-list --count HEAD` = 103 | **Drop** |

### 3.1 四方共同盲区（全部 4 份报告均未指出）

1. **`ac verify` 的自指循环已可坐实（Claude H-02 标为 ASSUMPTION，本轮升级为坐实）**：`ac` → `npm link` → 仓库 `dist/`；`npm test` = `npm run build && node --test`（`package.json:63`）。因此当 `acceptanceCommand` 含 `npm test` 时，**执行验收的二进制会在验收过程中被验收命令自身的 build 步骤替换**。旧库 4 P2 与 V16 任务的命令都含 `npm test`。这不是理论风险：它意味着旧库中所有 `verified_passed` 事件记录的 `commandVersionDigest` 对应的是"验收中途被替换的二进制"。解法与 §5.1 相同：验收器与被验对象必须解耦（钉住的全局 `ac` + 仓内构建）。
2. **新库 4 个 P2 任务 `acceptanceCommand: null`**：重建时丢失了验收命令，`ac verify` 无法运行；而 TASKS.md 已宣称"剩余待收口"。这意味着"收口"在 AC 侧没有机器验收路径，只能靠人工 TTY 重配策略。首轮四报告均基于旧库，无法预见。
3. **Phase B 与 DOGFOOD-14D 的冲突是草案自身制造的**：Claude H-02 指出了"仓内任何 build 都会替换 dogfood 二进制"，但四方都没预见到 §6.4 会把"反复跑 `npm test`"排进 Dogfooding 窗口内。见 §5.1。
4. **B2"接入 3-OS CI"的 Windows 可行性未验证**：`self-test.mjs` 0 处平台守卫且使用 symlink/chmod 夹具；`dogfood-self-test.mjs` 虽有 5 处守卫，但含 `process.kill(-pid, 'SIGKILL')` 进程组杀。README:77 已记录"Windows 跳过 1 个 POSIX-only PTY 测试"。若 B2 直接把两者加进 `ci.yml` 全矩阵，Windows job 可能红。**UNVERIFIED**（无 Windows 环境），但 DoD 必须写明"带平台守卫或仅 ubuntu/macos"。
5. **`four-cell` 对照基线需用当前 harness 重跑**：`four-cell.mjs:105` 从 trace 读 `acBinSha256`，该字段由 V15-M1（"`AC_BIN` 定版防 A/B 串线"）引入；README:153 的 51 次真模型运行来自 12-15 P1b/P1c，早于 M1。因此"按预算择机跑一次 four-cell"的真实成本是**两臂都跑**，草案裁决 2 的成本估算偏低。**ASSUMPTION**（需用旧 trace 实测是否缺字段）。

除上述 5 项外，未发现其他新的高风险共同盲区。

---

## 4. 对第 6 节初步裁决草案及 `0f79879` 对账的逐条质询

### 4.1 §6.3 五条核心裁决

**裁决 1（V16-M3/M4 保留在 `main` + 补记解禁 + 定向 `PROC-01`）—— 有条件同意**

- 权衡 A 判断：保留 + 补审**足够**。回退 4.7k 行会制造历史震荡且无架构收益；"污染 DOGFOOD-14D"的真正来源是二进制未钉住而非 V16 代码本身（V16 已在候选基线内，钉住后样本可归因）。发版范围：统一候选（见 §5.2），V16 随 v1.5.0 一同发出。
- 条件 (i)：**"补记解禁说明"目前是空头支票**。§6.3 与 `0f79879` 的 TASKS.md/HANDOFF.md 均只写"按裁决补记解禁"，没有任何一句写出 `origin_why`——12-16 要求"等待真实使用证据"，12-20 以什么证据解禁？若答案是"用户决定"，也必须写成 DEC-06 要求的 `origin_why` + `trigger_cond`（例如："旧机 dogfood 启动后用户判断 M3/M4 为 dogfood 自身所需（`memory lint` 即首个用例），接受提前落地；触发条件：DOGFOOD-14D 采集需要 lint/history 工具"）。修订文案：在 `PROJECT_SUMMARY.md` 或本裁决卡新增一行"V16-M3/M4 解禁（2026-12-20，用户决定）：`origin_why=…`，`trigger_cond=…`，补审范围=`35b283e`+`1539312`+`9fc129f..HEAD`"。
- 条件 (ii)：定向审计必须把 `claude-code.ts` Hook 输出语义变更列为**必审项**（裁决 5 自己写的"Hook 语义必审"）——B-01 正是 Hook 语义变更未经审计的直接后果；§6.4 B3 范围已含 `claude-code.ts`，同意。
- 条件 (iii)：旧库中 V16 两任务的 `verified_passed` 证据已丢失；**不得**在新文档中继续引用"`ac verify` PASSED（Attempts 1）"作为现存事实（`0f79879` 之前的 HANDOFF 已删，好）。应在 B-01 修复提交后于新库重新 `ac verify`，作为新库首个带 trailer 的 done 记录。

**裁决 2（统一候选发版；`four-cell --strict` 按预算择机或显式降级为非阻断质量信号）—— 有条件同意（统一候选）/ 反对（"或显式降级"条款）**

- 权衡 B 判断："按预算择机执行**或**显式降级为非阻断质量信号"在逻辑上给了维护者一条**零成本逃生路径**：不跑、写一句"未跑"，即合规。而草案没有定义任何替代门禁。结果：DEC-07 失去唯一可测载体，且 B-01 已经证明"typecheck + 168 单测 + 6 evals 全绿"与"v1.5 门禁哨兵已坏"可以并存——确定性门禁**不足以**单独承载 DEC-07。
- 反驳"单人项目成本过高"：`four-cell` 的最小配对是 S12–S15 四个反事实场景（`self-test.mjs:1294` 断言矩阵长度 8 含 R1–R3），不是 51 次全量；按四场景 × 2–3 模型 × 2 臂（见 §3.1 第 5 条，旧臂需重跑）计，成本是一次性、有界的。相比"32→33 笔提交积压 5 天 + 安全能力滞留"的代价，这是可承受的。
- **最低可执行且不积压的替代门禁（修订文案）**：
  > "v1.5.0 发版前**必须**执行 `four-cell --strict` 的 S12–S15 最小配对（候选构建 vs 用**当前 harness** 重跑的 v1.4.1 对照臂），5 类退化哨兵 = 0 方可发版。仅当外部模型预算在 rc.1 切出后 7 日内确实不可得时，允许由用户**书面**裁决延后，并记录 `origin_why`（预算/授权缺口的具体原因）与补跑期限到发布说明；该裁决是一次性豁免，**不构成**将门禁永久降级为'质量信号'的政策变更。门禁绑定**版本**（每个 minor/major 正式版），变更风险等级只决定配对规模（仅文档/测试改动可缩至 S12+S15）。"
- 附带条件：因旧 trace 兼容性存疑（§3.1 第 5 条），预算申请应按"两臂"而非"一臂"估算。

**裁决 3（保留 8 宿主 + 全量纳入定向审计 + 冻结新增 + 文档分级）—— 有条件同意**

- 权衡 C 判断：站在单人长期视角，**保留 8 宿主 + 审计 + 逐宿主回退**优于整体退回 4 宿主。理由：新增的 4 个（Claude Code / Gemini CLI / GitHub Copilot / Grok）恰是最主流宿主，退回等于丢弃已写好的解析器并把首分钟体验让给竞品；维护成本集中在 `list/get` 输出解析（`833c0e2` 就是在适配真实输出漂移），可用分级矩阵 + 单测覆盖控制。但"全量纳入审计"必须带**逐宿主回退规则**，否则审计一旦在 1 个宿主发现写路径缺陷，裁决没有说怎么办。
- 修订文案：在裁决 3 末尾追加"若 B3 审计在任一宿主的写路径发现缺陷，**仅该宿主**降级为'探测 + 单条命令提示'（`NativeMcpProbeState` 已有 `unavailable` 状态可用），其余宿主不受影响；不采用全有全无回退。"
- 另：README/CAPABILITIES 的分级矩阵须把"Verified"拆为 `Live-verified (date, host version, n switches)` 与 `Code+unit-test only`（Claude M-05），并写明签收所基于的 AC 构建版本。

**裁决 4（坚守 DEC-02；发版前手册 + 异地说明；后续 B2；trailer 逐步启用）—— 有条件同意**

- 权衡 D 判断：**"离线恢复手册 + 演练"作为发版门槛是足够的，前提是演练必须实跑而非仅写手册**；`ac restore`（B2）不必提前为 Blocker——根因分析（见 2.2 B-01 降级理由）表明旧机事件即使有 restore 也无法挽回，真正缺失的是异地副本与可复现的手工路径。
- 条件 (i)："经演练的离线恢复手册"须有证据：从 `~/.agentcarry/backups/ac_proj_*/` 之一恢复到临时 `AGENTCARRY_HOME`，跑 `ac doctor` 与 `ac task list --all` 与源库一致，把脱敏输出贴入手册。成本 < 30 分钟。
- 条件 (ii)："**建议**将 `~/.agentcarry/backups/` 定期异地同步"（§6.4 C1）必须升级为**发版前硬步骤**："完成一次异地拷贝并在 HANDOFF 记录脱敏位置与日期"。旧机事件证明"建议"无效。
- 条件 (iii)："trailer 逐步启用"→ **Phase B 起所有提交强制**。`ac task done` 产出 trailer 的能力自 `5df0c2a`（v1.1.0）存在，是产品自身功能，零新增成本；Phase B 的 B-01/B-02 修复提交正是最应带 `AgentCarry-Task`/`AgentCarry-Verify` 的提交。历史提交不回填。
- 回答任务卡问题"trailer 强约束还是可选"：**向前强约束（Phase B 起），历史可选（只在新库重新 verify 后以卡片记录追溯，不改写 Git 历史）**。

**裁决 5（HANDOFF/TASKS 定位为里程碑快照；PROC-01 风险分级；原文入仓）—— 同意，附两处修订**

- 权衡 E 判断：阶段性快照 + 风险分级**可落地**，但草案把"必审触发清单"留在裁决散文里，没有写进任何会被 `ac prime` 或发版清单加载的位置。
- 修订 (i)：把触发清单写入 `PROJECT_SUMMARY.md` 的 PROC-01 行（或本裁决卡 §七）："修改 `NATIVE_GLOBAL_MCP_HOSTS` 常量、任何 Hook `protocolOutput` 结构、Schema 版本、`spawnSync` 调用点、`ac setup` 写路径 → 下一次 tag 前**必审**并绑定确切 commit；其余按需。" 避免 `9fc129f..HEAD` 断档复发的机制：每份审计卡头部记录 `audited_range: <sha>..<sha>`，发版清单加一条"`git log <last_audited_sha>..HEAD -- <敏感路径>` 为空或已被卡片覆盖"。不新增工具（DEC-06）。
- 修订 (ii)：`0f79879` 给 TASKS.md 加了"动态运行态唯一以 AC SQLite 为准"的表头，但新库 `done: 0`，表头下方所有 `[x]`（V15-M1/M2、V16-M3/M4 及历史 AC-001…016）在 AC 中均无记录。须追加一行免责："AC 新库仅含 2026-12-21 后事件；此前 `done` 状态以 Git 历史与 `docs/reviews/` 签收卡为准，不补造 verify 事件"（OpenAI M-03 方向）。

### 4.2 §6.4 Phase A–D

| 项 | 表态 | 依据 / 修订 |
| :--- | :--- | :--- |
| **A1** 归档四方原文 | **同意** | 总档 L78–L1018 四份原文完整；脱敏 0 命中 |
| **A2** 对账 TASKS.md / HANDOFF.md | **有条件同意** | Markdown 侧扎实（V16 勾选、P2 拆分、死链清理、周次改日期）。**缺口**：AC 侧未动——4 P2 仍 `rev=1 ready`、标题含"（PROC-02）"、`acceptanceCommand: null`；表头"唯一以 AC 为准"与 `done: 0` 自相矛盾（裁决 5 修订 ii） |
| **A3** 提交 | **同意** | doctor 0/0/0、lint 3/3、`main...origin/main [领先 1]` 证实未 push |
| **B1** 修 S15 哨兵 | **同意**，DoD 需加两条 | ① `self-test.mjs:1278` 断言 `hookSpecificOutput === undefined` 在新语义下仍成立，但应同时断言 `systemMessage` 为含 `ac init` 的字符串；② "无 manifest 仍 `suppressOutput: true`"负向用例需**新建无 manifest 夹具**（S15 现有夹具 `:1734` 含 manifest，不能复用） |
| **B2** 解耦 `.omp/`、清理 XDG、接入 CI/prepublishOnly | **有条件同意** | 接入 3-OS 矩阵前须验证 Windows 可运行性（§3.1 第 4 条）；DoD 加"self-test 在 Windows job 上带 `win32` 跳过或仅 ubuntu/macos 运行" |
| **B3** 定向 PROC-01 | **同意**，加一条 | 审计卡头部记录 `audited_range` 并绑定确切 commit；Hook 语义为必审项；若发现新宿主写路径缺陷 → 逐宿主降级（裁决 3 修订） |
| **B4** SECURITY.md + 恢复手册 | **同意**，加一条 | 演练必须**实跑**并贴脱敏证据；SECURITY.md 须覆盖：宿主 CLI `spawnSync` 执行与超时、全局配置写入与备份位置、备份文件 `0600` 与同机边界、`XDG_CONFIG_HOME` fail-closed 行为、MCP Standby 不吞错、TTY 审批 ≠ 身份认证 |
| **B5** 文档对齐 | **同意** | 范围正确；加"AC 4 P2 标题去 PROC-02 并写剩余范围说明"（需 TTY 人工 `ac task set-policy`） |
| **B6** 版本身份与门禁 | **有条件同意** | 草案把版本号决策推迟到 B6 内部（"切分明确候选/正式版本号"）而没有给出方案——见 §5.2；`staticPrefixSha256` 现为 `9daa8535…`，须在 rc.1 提交上重取并归档；"经推送后核验 3-OS CI"需 push 授权，前置到发版序列第 9 步 |
| **C1** 跑完 DOGFOOD-14D；`d14.mjs` 入仓/固化；journal 加版本字段；**建议**异地同步 | **反对（顺序与强度）** | journal 版本字段必须在 Phase B **首次构建前**就位（否则 Phase B 期间的构建切换不可观测）；"建议异地同步"升级为发版前硬步骤（裁决 4 条件 ii）。另外 `ac task set-policy DOGFOOD-14D --refresh-baseline --max-attempts <n>` 应在钉住候选构建后由人工 TTY 执行，结束 `baselineGitHeadSha=null` 状态 |
| **C2** B2 `ac restore` + 演练；UPGRADE-REGRESSION；claim 前预检 | **同意** | 恢复演练中"手册版"应前移到 B4，"CLI 版"留 C2；claim 预检提示文案已存在（`workflow-commands.ts:1290-1338`），是否阻断 UNVERIFIED |
| **C3** trailer 启用；拆分热点模块；`--json` 脱敏 | **有条件同意** | trailer 前移到 Phase B 强制（裁决 4 条件 iii）；拆分与脱敏留 C |
| **D** 挂起/不做清单 | **同意** | 与四方 4/4 共识一致 |

### 4.3 `0f79879` 对账提交抽检

| 文件 | 表态 | 发现 |
| :--- | :--- | :--- |
| `.agentcarry/PROJECT_INDEX.md` | **同意** | `content_sha256` 更新、handoff 指向 `hoff_b96950ef…`、doctor 0/0/0；与 `ac handoff show` 一致 |
| `HANDOFF.md` | **同意** | "最近验证"诚实列出 `self-test FAIL`——这是好实践，应保持。两处注意：① 写"基线 `5297029`…作本地提交"，提交后即陈旧（结构性，无法根除）；② "`npm test`（168/168）在 `5297029` 上由独立只读审查复核通过"归因准确，但应补注"默认 XDG 环境"（M-08） |
| `TASKS.md` | **有条件同意** | V16 勾选附 commit、P2 四项拆分"已交付/剩余"清晰、周次→日期、死链删除——质量高。缺口：AC 侧零同步；表头与 `done: 0` 矛盾；V15-M2 条目顺手删掉了"（17 suites，含 13 组 M2 专项与 v3–v8 旧库零迁移回归）"细节，属不必要的编辑（DEC-06 精神：只改必要处） |
| `docs/launch/monitor-targets.json` | **同意，但违反范围纪律** | 与"归档与对账"无关的运营配置混入同一提交；单人项目可接受，但提交信息应如实含 `launch` 范围或拆分 |

---

## 5. 关键落地冲突方案

### 5.1 Phase B 清债 vs DOGFOOD-14D 基线冲突解法

**结论：先钉住、再清债、按钉住点分段。不采用"边修边跑按构建分段"。**

**冲突机理（本轮坐实）**：PATH 上的 `ac` 经 `npm link` 直指仓库 `dist/`；`npm test` / `npm run typecheck` / `npm run evals` 三者都先执行 `npm run build`（`package.json:62-64`）；Phase B1/B2 的 DoD 要求反复运行这些命令；journal 条目无 `acVersion` / `buildDigest`（`evals/dogfood.mjs:29-34`）。因此按草案原序执行，Phase B 每一次迭代都会在**不可观测**的情况下替换被 dogfood 的二进制——这正是首轮 Claude H-02 指出的污染，在新机上以 `npm link` 形式原样存在。

**操作边界**：

1. **Phase B 首次构建之前**：把全局 `ac` 从 `npm link` 改为**钉住的独立拷贝**（`npm pack` 后 `npm install -g <tarball>`，或复制 `dist/` 到仓外固定目录并改软链）。钉住版本 = 当前候选基线（`5297029` 构建，已含 V16）。记录其 `dist/cli/index.js` SHA-256 与 git SHA 到 HANDOFF。此后 Dogfooding 样本 = **分段 1**，标识为"钉住构建 `<sha>`"。
2. **Phase B 期间**：B1/B2/B4/B5 只改 `evals/`、`test/`、`.github/`、文档——**不改运行时行为**，钉住的 `ac` 不受影响；Dogfooding 照常。B3 若发现 `src/` 缺陷，修复进入 rc.1，不热替换钉住构建。
3. **rc.1 切出后**：先把 `evals/dogfood.mjs` 的 `record()` 加上 `acVersion` / `buildDigest` 字段并把采集器（`.omp/extensions/dogfood.js`）与 `d14.mjs` 入仓 `evals/`（或固化 SHA-256），**然后**重新钉住全局 `ac` 为 rc.1 构建 → **分段 2** 开始，journal 自此可自证版本。分段 1/2 的边界日期写入 HANDOFF 与 DOGFOOD-14D 任务说明。
4. **验收策略**：钉住 rc.1 后由人工 TTY 执行 `ac task set-policy DOGFOOD-14D --refresh-baseline --max-attempts <有限值>`，结束 `baselineGitHeadSha=null` / `maxVerifyAttempts=null`。
5. **为什么不能"边修边跑"**：Phase B 构建频率高（每个 DoD 一轮），journal 看不到切换，事后无法归因；且 `ac verify` 自指循环（§3.1 第 1 条）只有在验收器（钉住的 `ac`）与被验对象（仓内构建）解耦后才消失。

### 5.2 下一正式版本号、候选构建隔离与发布说明切分方案

**版本号：`v1.5.0`（不建议 `v1.6.0`）。**

- 公开 README / roadmap 一直把"下一次带真模型门禁的发版"称为 **v1.5**；"v1.5.1"/"v1.6"只是内部里程碑编号（V15-M1/M2、V16-M3/M4 是任务 ID），从未对用户承诺为独立版本。跳到 1.6.0 会让读过路线图的用户误以为 v1.5 被跳过或 v1.5 门禁被绕过。
- Semver：33 笔提交全部为新增命令（`backup`、`memory lint/revise/confirm/retire`、`events`、`scope list`、`handoff list/task log/memory history`、`setup --global/--uninstall`、MCP Standby），Schema v8 零迁移，无破坏性变更 → **minor**，即 1.5.0。
- 对 33 笔提交的用户交代（发布说明按内部里程碑分组，每组列 commit 范围）：
  1. **评测底座与首写前 L2**（V15-M1/M2）：`cli.mjs four-cell --strict`、`ac prime` 动态区重排、L2 规则补全页；
  2. **灾备与接入**（v1.5.1 B-min）：`ac backup` / `ac backup verify`、`ac setup` 无损合入 + `--uninstall`、原生全局 MCP（8 宿主，按分级矩阵标注实机/代码覆盖）、TTY 一步确认；
  3. **记忆生命周期与历史可见性**（V16-M3/M4）：`memory lint/revise/confirm/retire`、`handoff save --lesson`、只读历史 CLI、`scope list`、Claude SessionStart 未绑定提示、MCP Standby；
  4. **治理与文档**：PROC-02 降级、AGENTS.md 分层、审计归档。
- 发布说明**必须**诚实披露：`four-cell --strict` 的执行状态（已跑通过 / 用户书面豁免及原因）；`ac restore` 尚未产品化（手工手册链接）；`XDG_CONFIG_HOME` 自定义用户的 opencode 全局注册会 fail-closed；宿主"Verified"矩阵的签收日期与 AC 构建版本；`SECURITY.md` 新增章节摘要。

**候选构建隔离**：

- Phase B 代码项（B1–B3）完成 → `package.json` 改 `1.5.0-rc.1`，`src/version.ts` 追加构建标识（`1.5.0-rc.1+<short-sha>[.dirty]`，build 时写 `dist/build-info.json`，不含绝对路径；Claude H-02 ① 方案）→ 这是 Phase B 唯一允许的 `src/` 改动之一（另一个是 B3 审计修复）。
- rc.1 **不**发 npm `latest`；若要给 npm 用户预览，`npm publish --tag rc`，`latest` 保持 1.4.1。
- Dogfooding 分段 2 运行 rc.1 钉住构建 ≥ 7 日且 `four-cell` S12–S15 配对通过 → 改 `1.5.0` 正式号 → `npm publish`（latest）→ 打 tag `v1.5.0`（第 11 个）。
- 全程禁止再用 `npm link` 指向工作树充当"已安装版本"。

---

## 6. 最终推荐执行序列（严格按先后顺序）

| 序号 | 步骤名称 | 依赖 | 改动/审查范围 | 最小 DoD 与验证命令 | 是否需人工授权 / 独立审计 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **钉住 Dogfooding 二进制**（解除 `npm link` 耦合） | 无 | 仓外：`npm pack` + 全局安装，或 `dist/` 拷贝到仓外固定目录并改 `~/.local/bin/ac` 软链；HANDOFF 记录 `dist` SHA-256 与 git SHA（`5297029`） | `readlink -f "$(which ac)"` 不再指向仓库；仓内 `npm run build` 后 `ac --version` 与钉住哈希不变 | **改全局安装 → 需用户授权**；无需审计 |
| 2 | **补记 V16 解禁 `origin_why` + 写入 PROC-01 必审触发清单 + TASKS.md 免责行** | 无 | `PROJECT_SUMMARY.md`（或裁决卡 §七）、`TASKS.md` | 解禁条目含 `origin_why` / `trigger_cond` / 补审范围；PROC-01 行含 5 类必审触发；TASKS.md 含"AC 新库仅含 12-21 后事件"行；若改及静态路由则 `ac stats --json` 记录新 `staticPrefixSha256` | 提交需授权；文档类无需审计 |
| 3 | **B1+B2：修三夹具 + CI/prepublishOnly 接入** | 1 | `evals/agent-bench/self-test.mjs`（S15 对齐 + `systemMessage` 断言 + 新建无 manifest 负向夹具）、`evals/dogfood-self-test.mjs`（去 `.omp/` 强依赖或显式 skip）、`test/v151-setup-auto-native.test.ts`（清理 `XDG_CONFIG_HOME`）、`.github/workflows/ci.yml`、`package.json` | `node evals/agent-bench/self-test.mjs` → exit 0；`XDG_CONFIG_HOME=<仓外临时目录> node --test test/v151-setup-auto-native.test.ts` → 19/19；`env -u XDG_CONFIG_HOME node --test "test/**/*.test.ts"` → 168/168；模拟净克隆（`git stash -u` 或 `git archive` 到临时目录）下 dogfood-self-test 8/8 或显式 skip；CI 3-OS 绿（Windows 带平台守卫） | 提交需授权；Hook 语义变更 → **并入步骤 4 独立审计** |
| 4 | **B3：定向 `PROC-01` 双盲审计** `9fc129f..HEAD` + 步骤 3 改动 | 3 | `src/adapters/host-native-mcp.ts`、`setup*.ts`、`claude-code.ts`、`mcp/server.ts`（Standby）、V16-M3/M4 核心；重点 4 新宿主写路径、`spawnSync` 超时、Hook 输出结构 | 脱敏原文入 `docs/reviews/`；卡头记录 `audited_range=<sha>..<sha>`；裁决 PASS 或修复后 PASS；若任一新宿主写路径缺陷 → **仅该宿主**降级为探测+提示 | **独立双盲审计（≥2 家）**；修复提交需授权 |
| 5 | **B4 + 灾备演练实跑 + 异地副本** | 无（可与 3/4 并行） | `SECURITY.md`（宿主 CLI 执行 / 全局写入 / 备份权限与同机边界 / XDG fail-closed / Standby 不吞错 / TTY ≠ 认证）；新建离线恢复手册 | **实跑**：从 `~/.agentcarry/backups/ac_proj_*/` 恢复到临时 `AGENTCARRY_HOME` → `ac doctor --json` 0/0/0、`ac task list --all` 与源一致，脱敏输出入手册；`~/.agentcarry/backups/` 完成一次仓外拷贝并在 HANDOFF 记录脱敏位置 | 异地拷贝目标由用户决定；无需审计 |
| 6 | **B5：文档与能力矩阵对齐 + AC 任务策略修复** | 无（并行） | `docs/ac-onboarding-scenarios.md`、`docs/ac-adoption-risk-register.md`、`docs/project-management-standard.md`（`superseded` 标注）；双语 `README` / `CAPABILITIES`（新命令、168 tests、分级宿主矩阵含签收日期/构建版本、Gemini 状态、XDG FAQ）；AC：4 P2 标题去"（PROC-02）"、写剩余范围说明、重配 `acceptanceCommand` | `grep -n "export-docs\|ac onboard" docs/ac-onboarding-scenarios.md` 仅在 `superseded` 标注下出现；`README.md` 无 "120 tests"；`ac task show <4×P2>` 的 `acceptanceCommand` 非 null | **改 AC 任务策略需人工 TTY**；提交需授权；文档类无需审计 |
| 7 | **B6a：构建身份 + 版本号 → `1.5.0-rc.1`** | 3、4 | `src/version.ts`（追加 `+<short-sha>[.dirty]`）、`package.json`（`version`、build 写 `dist/build-info.json`，无绝对路径）、重取 `staticPrefixSha256` | `ac --version` → `1.5.0-rc.1+<sha>`；typecheck / 168 单测 / 6 evals / 两自检全绿；`ac doctor` 0/0/0；提交带 `AgentCarry-Task` / `AgentCarry-Verify` trailer | 版本号变更 + 提交需授权；`src/` 改动小，纳入步骤 4 审计范围 |
| 8 | **切换 Dogfooding 到 rc.1（分段 2）+ 采集器入仓** | 7 | `evals/dogfood.mjs`（`record()` 加 `acVersion` / `buildDigest`）、采集器与 `d14.mjs` 入仓 `evals/`（或固化 SHA-256）；重新钉住全局 `ac` 为 rc.1；HANDOFF 记分段边界 | journal 新条目含版本字段；`ac task set-policy DOGFOOD-14D --refresh-baseline --max-attempts <n>`（人工 TTY）后 `baselineGitHeadSha` = rc.1 提交 | **改全局安装 + 任务策略需人工授权** |
| 9 | **推送 → 3-OS CI → `four-cell --strict` S12–S15 最小配对** | 7、8 | `git push`（rc.1 分支/标签）；真模型评测两臂：rc.1 vs **用当前 harness 重跑**的 v1.4.1 对照（勿直接复用 12-15 旧 trace，先实测其是否含 `acBinSha256`） | CI 3-OS 绿；`--strict` 5 类退化哨兵 = 0；结果归档 `docs/reviews/`；若预算不可得 → 用户**书面**豁免（含 `origin_why` 与补跑期限）写入发布说明 | **push + 外部模型预算需明确授权**；评测结果由独立方复核 |
| 10 | **发版 `v1.5.0` + 里程碑刷新** | 9 | `package.json` → `1.5.0`；`npm publish`（latest）；`git tag v1.5.0`；发布说明按 §5.2 四组切分；`ac verify` + `ac task done` 对应任务（新库首个 done，trailer 投影）；`ac handoff save` + `ac export-index` | npm `latest` = 1.5.0；`git tag -l` = 11；`git log --format='%(trailers:key=AgentCarry-Task)' \| grep -c .` ≥ 1；doctor 0/0/0 | **publish 需明确授权（批提交 ≠ 批推送 ≠ 批发布）** |

---

*本报告由 GLM 以独立只读交叉复核者身份生成，可原样归档至任务卡第四节。所有"坐实"均附本轮 `main@0f79879` 实测依据；无法实测项已显式标注 `UNVERIFIED` / `ASSUMPTION`；全文不含本机用户名、绝对路径或凭据。*

---

## 五、OpenAI（GPT）交叉复核原文

# AgentCarry 全周期四方审计独立交叉复核报告｜OpenAI（GPT）

- **复核基线**：`main@0f79879`，2026-12-21。
- **复核对象**：`docs/reviews/2026-12-20-full-history-audit-review-card.md` 全部 1,089 行，包括四份首轮报告、GLM 附录 B 及第 6 节裁决草案。
- **复核方式**：独立交叉证伪、Git 历史核对、磁盘源码检查、AC 只读命令实测、纯内存判定逻辑实验。
- **纪律声明**：未修改、创建或删除仓库文件，未执行构建、Git 写操作、AC 状态写入、全局安装或宿主配置变更，未加载会话逐字稿。复核前后 Git 状态一致，仅本轮交叉复核任务卡未跟踪。

---

## 1. 总体交叉评语

四份报告具有较强互补性：DeepSeek 揭示裁决执行偏差，GLM 提供真实灾备失效证据，Claude 捕获确定性测试回归，OpenAI 首轮则更关注验收政策和证据绑定，但四方均未完整检查**质量门禁自身是否足以证明发布条件成立**。

第 6 节草案关于功能冻结、补审、版本统一和灾备补强的方向基本正确，但不宜直接锁定为终局，尤其不能将真模型门禁降级与质量零退化等同，也不能把 Markdown 对账视为 AC 验收治理已经恢复。

本轮发现两个新的关键问题：**重建后的四项 P2 任务均没有验收命令；现有 `four-cell --strict` 即使旧版通过样本为零或双方构建摘要缺失，也可能返回成功。**

建议保留主线既有实现，收缩未经充分审计的全局写入面，先完成 Phase B 和候选构建隔离，再正式冻结 Dogfooding 观察段，统一以 **`v1.6.0-rc.1 → v1.6.0`** 为下一发布目标；当前 HEAD 不具备直接公开发版条件。

### 本轮独立核验基线

| 核验项 | 实测结果 |
|---|---|
| 分支及 HEAD | `main@0f79879` |
| 远端跟踪引用 | `origin/main@5297029`，本地领先 1 笔 |
| Git 历史 | 103 commits，10 tags；10/10 标签与对应 `package.json` 版本一致 |
| 最新正式标签 | `v1.4.1 → 913a054` |
| 未发布增量 | `v1.4.1..5297029` 为 32 笔；`v1.4.1..0f79879` 为 **33 笔** |
| 本轮对账提交 | 5 个文件，+1,149 / −46；`src/`、`test/`、`evals/` 零变化 |
| 源码与测试 | 67 个源码 TS 文件、39,584 行；23 个测试文件、21,383 行；静态计数 168 个测试、20 个 suites |
| CLI / Node | `ac --version` 为 `1.4.1`；Node `v24.22.3`；当前 CLI 实际解析至工作树 `dist/cli/index.js` |
| AC 任务 | 1 `in_progress`、4 `ready`、1 `suspended`、0 `done` |
| AC 事件 | 26 条；其中 3 次 `memory.promoted`，对应操作者类型为 `human`；无历史 `task.verified_passed` 或 `task.completed` |
| AC 健康状态 | `ac doctor --json`：0 errors / 0 warnings / 0 info |
| L1 | `ac memory lint`：checked=3，findings=0 |
| 静态前缀 | 重复 `ac prime --changed --json` 与 `ac stats --json` 输出一致，SHA-256 前缀 `9daa8535765dbbb7` |
| Git provenance | 当前全史 `AgentCarry-Task` / `AgentCarry-Verify` trailer 均为零，即 **0/103** |
| MCP / Schema | 7 个工具；Schema v8；最新标签后未修改迁移定义或项目 manifest |

**验证边界**：本轮未重跑 `npm run typecheck`、`npm test`、`npm run evals`、完整两项独立自检、真模型实验、真实宿主操作及恢复演练。相关通过数或失败数如来自首轮实测，均明确注明历史来源，当前复跑结果为 `UNVERIFIED`。远端 CI、实际 npm 发布内容及仓外备份完整性同为 `UNVERIFIED`。

需要特别说明：`package.json:61–66` 显示 `typecheck` 本身也会执行 build，因此本轮没有将它误当作纯只读命令。

---

## 2. 自身首轮报告复盘

### 2.1 其他方抓出但我方首轮遗漏的关键问题

按重要度排序：

| 排名 | 漏报或低估事项 | 来源 | 本轮判断及依据 |
|---|---|---|---|
| 1 | S15 自检与 M4 Hook 语义直接冲突 | Claude B-01 | 我方只发现 CI 未覆盖自检，没有继续核对实际断言。`evals/agent-bench/self-test.mjs:1277` 与 `src/adapters/claude-code.ts:122–145` 明确矛盾，属于发布验证阻断。 |
| 2 | 换机后实际丢失本地治理证据 | GLM B-01、附录 B | 我方首轮将其作为恢复风险讨论，未充分推演设备完全丢失后的状态重建。当前事件和任务统计证明，重建并不等于历史恢复。 |
| 3 | V16-M3/M4 违反已锁定的实施顺序 | DS B-01、GLM H-02 | 我方首轮认可功能设计，却没有区分“设计合理”与“已经获得提前实施的决策授权”。路线评审卡 `:975–976,1136–1139` 与 `35b283e`、`1539312` 的反差明确。 |
| 4 | 全局宿主写入面由 4 扩至 8 | Claude H-03、DS H-05 | 我方指出补审缺失，但没有精确核对终审前后的宿主集合，低估了安全范围变化。`9fc129f` 对比当前 `host-native-mcp.ts:17–36` 即可证实。 |
| 5 | Dogfood 自检依赖未跟踪扩展 | Claude H-04 | 我方注意到验收脚本在仓外，却遗漏仓内测试本身也依赖 `.omp/`。`evals/dogfood-self-test.mjs:11,31`、`.gitignore:24`。 |
| 6 | 历史独立审计原文缺失 | GLM H-05 | 我方关注审计范围没有覆盖最新提交，但未充分检查既有 PASS 的原始报告是否可复核。v1.5.1 审计卡 `:79,85,136` 存在原文待补录与终审摘要并存。 |
| 7 | Git provenance 在本项目从未实际使用 | GLM H-06 | 我方将 trailer 视为已具备的能力，却未核对项目自用覆盖率。本轮全史实测 0/103。 |
| 8 | 宿主测试环境受 XDG 变量影响 | Claude M-08 | 我方仅讨论 Node 和跨平台覆盖，没有检查配置目录环境变量的隔离性。`host-native-mcp.ts:107–132` 与 `test/v151-setup-auto-native.test.ts` 支持该风险。 |

以上问题不能仅通过将四份清单合并消除，必须分别处理测试回归、范围变更、证据保全和发布政策。

### 2.2 我方首轮报告需修正 / 降级 / 撤回的条目

| 原 ID | 本轮处理 | 修正理由 |
|---|---|---|
| §2.2“未发现 Blocker” | **部分撤回** | 未发现架构毁损仍成立；但“无发布 Blocker”不成立。Claude B-01 已有历史失败证据，本轮还发现严格门禁存在空转条件。 |
| H-01 版本身份 | **维持 High，列为发版前强制项** | 当前仍为 `1.4.1`，实际已增加 33 笔提交；RC 必须可区分、可复现。 |
| H-02 四项任务 `a2c65a8` 基线冲突 | **撤回当前态结论** | 四项均已重建为 `rev=1`，`baselineGitHeadSha=null`。旧差异仍存在于 Git，但已不再是当前任务政策。 |
| H-03 验收命令与 DoD 不匹配 | **升级并重新定性** | 不再只是旧库的通用测试命令覆盖不足，而是四项 P2 当前均 `acceptanceCommand=null`。 |
| H-04 真模型门禁 | **维持 High，补充门禁充分性要求** | 不能再仅要求执行 `four-cell --strict`；还必须检查完整矩阵、对照有效性、构建身份和有效通过样本。 |
| H-05 恢复闭环 | **提升为发布条件** | GLM 的真实换机事件强化了风险。恢复演练必须前置，但不必机械要求首版实现自动恢复 CLI。 |
| H-06 宿主安全声明 | **维持 High** | 扩展至 8 个宿主后，必须同时覆盖探测副作用、继承环境、全局写入与回滚，不仅是网络措辞。 |
| M-01 V16 未勾选 | **已缓解** | `TASKS.md:113–114` 已修正。但新库中没有历史验收事件，历史已完成不等于当前库可验证。 |
| M-02 DOC-05 | **撤回当前告警** | 本轮 doctor 为 0/0/0，投影交接 ID 与 AC 一致。 |
| M-03 历史任务不完整 | **维持 Medium** | 旧库历史缺失与本次换机丢库是不同问题；不能断言所有早期任务都曾存在于旧库。 |
| M-04 P2 已交付与未验收混杂 | **部分缓解** | Markdown 已拆分，但 SQLite 未同步剩余验收政策和任务语义。 |
| M-05 Dogfooding | **提升 High** | 当前仍指向仓外脚本，基线及验证次数上限均为空，采集记录缺构建身份。 |
| M-06 审计断档 | **提升 High** | 全局宿主范围翻倍、M3 写入生命周期和 M4 Hook/MCP 语义变化，不是一般流程遗漏。 |
| M-07 架构热点 | **维持 Medium** | 文件规模真实，但暂不支持大规模拆分或重构。 |
| M-11 CI | **提升 High** | 已有具体回归逃逸证据，不再只是覆盖率推测。 |
| L-01 文档残留 | **提升 Medium** | 三份专题文档残留会直接影响后续任务方向，不能仅视作文字问题。 |
| L-05 首轮审查卡未跟踪 | **撤回** | 已由 `0f79879` 纳入 Git；本轮交叉复核卡尚未归档属于正常工作状态。 |

另有一项统计口径修正：首轮报告的 `src/test/evals` 增删行数可通过 `git -c diff.algorithm=histogram diff --shortstat v1.4.1 5297029 -- src test evals` 重现；默认 diff 算法在本机得到 +21,613 / −933。二者是差异算法导致的统计区别，不是源码漂移。

---

## 3. 四份报告核心发现交叉核验矩阵

下文简称：

- **路线卡**：`docs/reviews/2026-12-16-ac-architecture-and-capability-roadmap-review-card.md`
- **A151**：`docs/reviews/2026-12-16-v151-backup-setup-code-audit-card.md`
- **总档**：`docs/reviews/2026-12-20-full-history-audit-review-card.md`
- **O**：OpenAI 首轮；**C**：Claude 首轮。

定级说明：`Blocker` 指不得放行下一次公开版本或相应验收，不代表核心架构必须回退；历史问题与当前风险分别判定。

| 归并议题 | 来源报告与原 ID | 核验状态（坐实 / 已缓解 / 存疑或过度定级） | 独立复核依据（`file:line` / commit / 命令） | 建议定级 |
| :--- | :--- | :--- | :--- | :--- |
| S15 自检与 M4 Hook 冲突 | C B-01 | **坐实**。断言回归，不是已经证实的跨作用域泄漏 | `self-test.mjs:1258–1287`；`claude-code.ts:122–145`；`test/v160-m4-history-worktree.test.ts:380–420`；总档 §6.1 | **Blocker** |
| 备份无法替代灾备恢复 | GLM B-01；DS M-01；O H-05；C M-07 | **坐实**。新机运行态恢复，历史验证证据仍缺失 | `ac stats --json`、`ac events --jsonl --all-scopes`；`backup.ts:1015–1254`；风险登记 `:26–32` | **Blocker：恢复证据** |
| 新库为空、导出将覆盖唯一幸存投影 | GLM B-01 | **已缓解**。本轮已非空库，旧投影也可从 Git 历史读取 | GLM 附录 B；`0f79879`；当前投影 `:17–41` | Drop 当前态 |
| V16 提前实施且缺改判证据 | DS B-01；GLM H-02；C M-01；O M-06 | **坐实实施顺序反转**，但缺归档不能直接证明从未授权 | 路线卡 `:975–976,1136–1139`；`35b283e`、`1539312` | High |
| 版本号与实际运行能力混用 | DS B-02；GLM H-01/H-07；O H-01；C H-02 | **坐实**。开发树落后于发布身份是事实；尚不能据此证明已绕过公开发布流程 | `package.json:3,61–66`；`src/version.ts:5–13`；`ac --version`；CLI 解析位置 | **Blocker：正式发版** |
| 当前未发布提交数量 | DS B-02；GLM H-07；C M-01；O H-01 | **坐实并修正**：首轮 32，当前 33；并非 33 笔全部是功能变更 | `git rev-list --count v1.4.1..HEAD`；`0f79879` | Medium |
| 全局宿主从 4 扩至 8、终审后缺复审 | DS H-05；C H-03；O M-06；GLM H-05 | **坐实**。后续代码不能继承既有 PASS | `9fc129f:src/adapters/host-native-mcp.ts`；当前 `:17–36`；`833c0e2`、`baf3bc1`、`9ef4ad6` | **High，开放写入前必审** |
| Dogfood 自检依赖忽略文件 | C H-04；DS H-05 | **坐实**。本机存在文件不证明洁净克隆可复现 | `.gitignore:24`；`evals/dogfood-self-test.mjs:11,31`；`git ls-files .omp` 为空 | High |
| 两项独立自检未进入 CI 与发布脚本 | DS H-05；GLM H-07；C B-01/M-08；O H-04/M-11 | **坐实** | `.github/workflows/ci.yml:17–28`；`package.json:61–66` | High |
| XDG 环境污染测试 | C M-08 | **坐实风险**。首轮隔离环境 3 项失败，本轮复跑 `UNVERIFIED` | `host-native-mcp.ts:107–132,165–169`；`test/v151-setup-auto-native.test.ts`；总档 Claude 附实测表 | Medium |
| 真模型门禁长期未闭环 | DS B-02；GLM H-07；O H-04；C M-01 | **坐实缺少候选放行证据**；费用是积压唯一原因的判断不足 | 路线卡 `:975,1138`；`HANDOFF.md:17`；`evals/agent-bench/README.md:3` | High |
| P2 旧库受保护路径基线失配 | O H-02 | **当前已缓解**。旧 Git 差异可核，现有任务不再引用该基线 | `git diff --name-only a2c65a8 HEAD -- test`；四项 `ac task show`；`verifier.ts:669–672` | Drop 旧冲突；保留预检 |
| P2 验收命令与 DoD 不一致 | O H-03；DS H-03；GLM H-03；C H-01 | **坐实且加重**：四项命令和基线均为空 | `ac task show <id> --json`；`src/core/verify/workflow.ts:498–502` | **High** |
| P2 已实现部分仍整体 ready | DS H-03；GLM H-03；C H-01；O M-04 | **部分缓解**。四个任务并非全部实现，也不能断言全部从未验收 | `TASKS.md:115–118`；`75f6cf2`、`bce071d`、`afbaaa0`；当前任务列表 | Medium |
| V16 勾选与历史验收证据 | DS H-03；GLM H-04；O M-01；C H-01 | **勾选已缓解，证据仍不可重放** | `TASKS.md:113–114`；总档 OpenAI M-01；新库 `done=0` | Medium |
| DOGFOOD-14D 仓外验收、无版本绑定 | DS H-04；GLM H-01；O M-05；C H-02/H-04 | **坐实**。宿主采集与验收脚本已恢复存在，但版本归因仍未解决 | `ac task show DOGFOOD-14D --json`；`evals/dogfood.mjs:19–35,140–149`；`TASKS.md:108` | High |
| 验证次数无上限 | DS H-04 | **事实坐实，定级需区分**。无上限不等于已发生重复刷绿 | DOGFOOD 当前 `maxVerifyAttempts=null`；`HANDOFF.md:31` | Medium |
| DOC-05 与旧交接漂移 | DS H-01；GLM H-04；O M-02；C M-02/M-03 | **已缓解**。旧库告警不可继续作为当前风险 | `ac doctor --json`；`ac handoff show --json`；投影 `:28–29` | Drop 当前告警 |
| 历史推送授权缺失 | C M-02 | **存疑或过度定级**。未查到授权记录不等于未授权 | 旧交接与 Git 状态存在时间差；`HANDOFF.md:5,19,30` | Low / UNVERIFIED |
| 专题文档残留已否决能力 | DS H-02；C M-04；O L-01 | **坐实**。风险是再次引入被否决流程，不是当前已实现这些能力 | `docs/ac-onboarding-scenarios.md:54–62`；`docs/ac-adoption-risk-register.md:95`；`docs/project-management-standard.md:3,99–108` | Medium |
| 历史审计原文空缺 | GLM H-05；O M-06 | **坐实部分卡片空缺**。不得泛化为全部历史审计无效 | A151 `:79,85,136`；`9fc129f`、`5d4dae4` | High：安全相关签收 |
| Git provenance 使用率为零 | GLM H-06 | **坐实**。但 trailer 本身为弱绑定提示，不是替代备份的可信证明 | `git log` trailer 统计 0/103；`src/core/provenance/provenance.ts:41–43,212–250` | Medium |
| SECURITY 未涵盖新增执行面 | DS M-01；GLM H-07；O H-06；C M-07 | **坐实**。外部程序实际联网仍为 `UNVERIFIED` | `SECURITY.md:6–8`；`5df0c2a`；`host-native-mcp.ts:905,1102,1311` | High |
| 同机备份与目录权限 | GLM M-01 | **同机风险坐实，具体旧文件归因不足** | `backup.ts:365,785,815`；GLM 旧环境观察不能直接归因 HEAD | High：离机副本；历史文件 UNVERIFIED |
| TTY 审批与授权身份 | C M-06；O M-09 | **边界坐实**；不能由批准路径增加及时间间隔直接判定违规 | `src/cli/shared.ts:273–313`；风险登记 `:9,19` | Medium |
| 历史查询与脱敏 | O M-10；C L-01 | **风险成立，未证实实际秘密泄漏** | `src/core/history/read-only.ts:42–119`；`test/v160-m4-history-worktree.test.ts:125,289`；doctor 输出字段 | Medium |
| 已发布能力文档与主线差异 | DS M-04；GLM M-03；C M-01；O M-08 | **部分坐实**。已发布版本文档继续描述 v1.4.1 本身合理 | `README.md:77,214–226,345`；`docs/CAPABILITIES.zh-CN.md:1–11` | Medium，发版前必更新 |
| 宿主 Verified 标签过宽 | C M-05；GLM M-03；O M-08 | **需要细分，但并非 AC-008 未达标** | `TASKS.md:51,54` 已记录原指定宿主 3 次切换、5 个任务；`README.md:226` 为另一组合 | Medium |
| 静态前缀变更归因 | GLM M-04 | **归因存疑**。AGENTS 内容变化不必然改变只包含路由指针的静态前缀 | `compiler.ts:309–325,470–482,778–789`；本轮重复前缀一致 | Low，发布前复测 |
| 维护热点与文件规模 | DS M-02；GLM M-05；C M-09；O M-07 | **坐实集中度，部分统计需纠正** | 本轮 67 个 TS 源文件，其中严格超过 1,000 行的为 **12 个**，不是 13 个 | Medium |
| 大仓、升级、跨宿主采用缺口 | DS M-03；O M-12；GLM M-03 | **坐实缺乏充分真实证据**，不代表已证实性能不达标 | `docs/ac-adoption-risk-register.md:34–86`；`TASKS.md:116–118` | Medium；升级回归前置 |
| 历史计划与实际节奏不一致 | GLM M-02/M-06；C M-03；O L-03 | **部分坐实**。计划标题是历史语境，不能直接判为执行违规 | `TASKS.md:3–7,49–54,75,94`；`0f79879` 已移除死链规则 | Low |

### 3.1 四方共同盲区

本轮发现以下四项具有实质影响的新问题。前两项尤其需要纳入 Phase B。

#### X-01｜Blocker｜`four-cell --strict` 可以在证据不足时成功退出

**依据：**

- `evals/agent-bench/four-cell.mjs:55–137,347–372,424–469`
- `evals/agent-bench/cli.mjs:247–256`
- `evals/agent-bench/fixtures.mjs:1685–1695`

该判定器当前检查：

- `oldPassNewFail > 0`；
- 无有效配对；
- 配对键重复；
- 可识别的同一构建或不兼容摘要方案；
- 严格模式下旧过而新版缺失。

但没有强制要求：

1. 已完整覆盖预定 S12–S15 矩阵；
2. `oldPassTotal > 0`；
3. 两侧均具有可比较且可信的构建摘要；
4. 所有计划内试验均有完整、可解释的结论。

**本轮独立实验**：使用 Node 只读权限模式，加载当前实际 `computeFourCellReport`，通过纯内存夹具提供单对 S15 评分记录，不产生仓库或实验文件。

| A 旧版 | B 候选 | 两侧有不同构建摘要 | 有效配对 | 旧过样本 | 实际退出码 |
|---|---|---|---:|---:|---:|
| 通过 | 失败 | 是 | 1 | 1 | 1 |
| 失败 | 失败 | 是 | 1 | 0 | **0** |
| 通过 | 通过 | 否 | 1 | 1 | **0** |
| 通过 | 通过 | 是 | 1 | 1 | **0** |

这不是判定器完全失效，而是其当前语义仅能证明“在收到的可比较数据中没有触发指定退化条件”，不能单独证明“候选已满足发版质量要求”。

**建议**：保留现有比较器，补一个轻量发布完整性检查，复用既有 fixture 矩阵和摘要机制。将结果区分为 `PASS / FAIL / INCONCLUSIVE`；无有效旧过样本、矩阵缺项或无法证明构建身份时，不得作为发布 PASS。

#### X-02｜High｜四项重建后的 P2 任务没有可信验收命令

总档 §6.1 仅确认四项任务基线为 `null`，却没有继续检查验收命令。

本轮实际读取：

| 任务 | revision | acceptanceCommand | baselineGitHeadSha | maxVerifyAttempts |
|---|---:|---|---|---|
| DOC-ONBOARD-01 | 1 | null | null | null |
| ONBOARD-BROWNFIELD-01 | 1 | null | null | null |
| UPGRADE-REGRESSION-01 | 1 | null | null | null |
| ADOPTION-RISK-01 | 1 | null | null | null |
| DOGFOOD-14D | 3 | 仓外 `d14.mjs` | null | null |

`src/core/verify/workflow.ts:498–502` 明确拒绝没有可信 `acceptanceCommand` 的验证请求；`verifier.ts:669–672` 则在未设置基线时跳过已提交受保护路径的基线差异判断。

因此，新库不是“旧政策问题已经完全消除”，而是**从政策失配转变为政策尚未恢复**。

此外，`TASKS.md:119` 新增的 `AUDIT-2026-12-20-PRE-RELEASE` 在当前 AC 任务列表中不存在。

**建议**：Phase B 开工前先明确可认领任务及政策；由人工在 TTY 审核命令、基线、尝试次数和精确保护路径。不要直接为四个 P2 批量挂相同的通用测试命令，也不要为历史任务补造验证事件。

#### X-03｜High｜新 clone 恢复 SQLite 不等于恢复原作用域

**依据：**

- `src/core/scope/git-scope.ts:260–280`
- `src/core/scope/init.ts:244–290`
- `test/v151-backup.test.ts:142–155,326–367`
- `src/core/backup/backup.ts:1229–1254`

当前 `scopeId` 同时依赖项目、clone 实例、worktree 实例、路径及 Git ref。新设备重新 clone 后，即使项目 manifest 相同，作用域身份也可能不同。

现有测试分别证明：

- 将备份恢复到新的状态目录，原仓库工作树可以读取已备份任务；
- 新 clone 可以利用已跟踪 manifest 校验备份所属项目。

这两项都很有价值，但**不能直接推导出新 clone 能够恢复原任务在新作用域中的可操作性**。

`ac backup verify` 成功证明备份与目标项目匹配，不等于历史任务自动成为当前作用域任务，更不能通过擅自复制作用域身份解决。

**建议**：恢复演练必须区分：

1. 原 clone、原作用域恢复；
2. 异机新 clone 的备份验证和历史可读性；
3. 新作用域下合法重建活跃任务及人工重新审批；
4. 历史证据保留而不反向授信。

若无法安全完成异机作用域接续，只能明确标注支持边界，不能宣传无缝整机恢复。

#### X-04｜High｜把自检和验收脚本移入 `evals/` 不等于获得受保护路径保障

**依据：**`src/core/verify/policy.ts:502–548`。

本轮通过当前构建的 `isProtectedTestOrConfigPath` 进行纯函数实测：

| 路径 | 当前受保护路径判定 |
|---|---|
| `evals/agent-bench/self-test.mjs` | false |
| `evals/dogfood-self-test.mjs` | false |
| `evals/agent-bench/four-cell.mjs` | false |
| `evals/d14.mjs`（模拟目标） | false |
| `test/d14.mjs`（模拟目标） | true |
| `package.json` | true |
| `.github/workflows/ci.yml` | true |

这并不意味着 `evals/` 完全不参与仓库内容摘要；而是说明它**不自动获得与受保护测试路径相同的独立人类授权约束**。

因此，草案提出的“纳入受控路径”必须精确定义。

**建议**：优先将最终验收入口和关键负向哨兵放入现有受保护测试路径；业务采集器仍可保留在 `evals/`。如确需扩充保护策略，仅精确覆盖关键评测执行文件，不把整个实验目录无条件设为受保护路径。

---

## 4. 对第 6 节初步裁决草案及 `0f79879` 对账的逐条质询

### 4.1 对 §6.1、§6.2 事实基础与共识表述的修正

**结论：有条件同意。**

以下表述必须先纠正：

| 草案表述 | 独立复核意见 |
|---|---|
| 32 笔未发布提交 | 适用于 `5297029`；当前为 33 笔，其中新增 1 笔归档对账。 |
| 0/102 provenance | 历史统计正确；当前为 0/103。 |
| 13 个超过千行的源码文件 | 当前 `src/**/*.ts` 严格超过 1,000 行的为 12 个。 |
| 4 项 P2 基线冲突消失 | 旧冲突确实消失，但四项验收命令也为空，应补充说明。 |
| 3 条 L1 锚点均有效 | `lint` 证明当前检查没有发现异常，不能证明每条规则与证据的语义完全正确。 |
| 旧机全部历史任务证据均因设备遗失而丢失 | 只能确认新库没有这些历史事件。旧库首轮本身也只显示 8 个任务，不能推断所有早期任务都曾存在其中。 |
| 真模型预算导致了 32 笔提交积压 | 有相关性，缺乏充分因果证据；并行功能扩张、候选未冻结与安全审计缺口同样造成积压。 |
| 四方均认可全部减法和冻结方案 | 四方方向高度一致，但要区分明确投票与归纳性共识，不宜声称对每一项具体政策均已形成 4:0 正式裁决。 |

尤其需要修正 Claude B-01 的因果链：**S15 自检失败确实阻断可信发布，但不等于 `four-cell` 比较器本身无法执行。** 二者是相关但独立的命令入口，`cli.mjs:247–256` 不自动先执行完整 self-test。

### 4.2 §6.3 裁决 1：V16-M3/M4 保留还是回退

**表态：有条件同意保留。**

**同意理由：**

- `35b283e` 已提供记忆锚点、人工确认、修订、退役及提案机制。
- `1539312` 已提供只读历史、作用域可见性与未绑定状态处理。
- `test/v160-m3-memory-antirot.test.ts:181–827` 有 7 组测试。
- `test/v160-m4-history-worktree.test.ts:125–423` 有 4 组测试。
- 当前 `ac memory lint` 已实际用于新机重建后的记忆核查。
- 无证据证明两项必须整体回退才能维护架构不变量。

**不同意草案的部分：**

1. 本轮补记不能被表述为证明 12-20 已获得解禁授权。
2. 未审实现不能继续充当已审基线。
3. 168 项单测与当前三条 L1 lint 无法替代独立代码审计。
4. 补审不能仅审 `claude-code.ts` 和 MCP 入口。`git diff --name-status 9fc129f..HEAD -- src` 还显示 `src/security/write-gate.ts`、记忆仓储、交接仓储、历史读取、CLI 命令和状态存储均有变化。

**建议替换裁决文案：**

> 保留 V16-M3/M4 在 main 上的既有实现，冻结后续功能扩张。明确记录其实施顺序已偏离 12-16 原裁决，本次仅对当前保留与补审安排作前向裁决，不追认未经证实的历史授权。两项均须在候选冻结前完成定向 PROC-01 审计及回归验证；未通过时隔离或回退相关变更，不得以已合入为由默认进入正式版本。

**回退触发条件**：无法及时关闭的跨作用域读取、记忆晋升旁路、历史脱敏缺陷、Hook 规则串入或 MCP 非预期写入。普通测试预期过时不构成整体回退理由。

### 4.3 §6.3 裁决 2：统一发版与 `four-cell --strict` 定位

**表态：同意统一候选；反对直接降为非阻断质量信号。**

`PROJECT_SUMMARY.md:21` 的 DEC-07 是质量结果约束，而不是要求每次改动都无限制消费真模型预算。但路线卡 `:975,1138` 已明确保留真模型门禁，当前候选又修改了首写前 L2、Hook、MCP、记忆生命周期与跨工作树行为，属于需要实证的高风险版本。

诚实标注“未执行”能解决信息披露问题，不能弥补质量证据缺口。

#### 建议采用分层门禁

| 层级 | 最低要求 | 失败处置 |
|---|---|---|
| G0：确定性门禁 | 完整类型检查、测试、常规 evals、两项自检、静态前缀与隔离边界回归 | 失败即阻断 |
| G1：门禁自身完整性 | S12–S15 计划矩阵、构建摘要、无重复键、有效配对、旧过样本、负向退化哨兵 | 不完整即 `INCONCLUSIVE`，不得签收 |
| G2：真模型对照 | 固定对照与候选构建，执行 S12–S15 既有矩阵；旧过新不过为零，关键安全和正确性失败为零 | 真实退化即阻断；基础设施失败补齐 |
| G3：风险分级 | 后续纯文档、无模型可见语义变化的补丁，可依风险复核复用既有模型证据 | 影响模型行为时重新执行 |

既有 `V15_COUNTERFACTUAL_MATRIX` 有 8 个场景与实验臂组合。**本轮建议最低按两构建各完成这 8 个组合，即 16 次有效执行作为起步预算**，固定模型、参数、runner、评分器和重复策略。这是最低执行建议，不是统计意义上的零退化证明。

如预先冻结的有效性要求未满足，必须增加样本或判为证据不足，不能通过删减场景获得 PASS。

此外，真模型 runner 在 `openai-compatible-runner.mjs:699–724` 的 hook 模式实际通过调用 `prime --changed` 模拟上下文注入，不能替代真实 Claude SessionStart 协议及 MCP Standby 的确定性验证。

**无预算时的明确替代方案：**

- 允许完成本地 RC、离线回归、独立审计和 Dogfooding；
- 暂不公开发布包含新增模型交互语义的统一版本；
- 若出现紧急安全修复需求，另行评估基于已发布版本的最小补丁，不夹带 M2/M3/M4 新行为。

**建议替换裁决文案：**

> 本次统一正式版本保留 S12–S15 真模型严格对照门禁，预算在候选冻结前由人工一次性决定，避免持续重复试验。确定性门禁常态执行；真模型只在模型可见语义变化和正式候选节点执行。缺少有效证据不得记为通过，已观察到的退化不得通过披露、预算不足或 Token 收益抵消。

该方案既不将外部服务变成默认 CI 强依赖，也不实质削弱 DEC-07。

### 4.4 §6.3 裁决 3：4→8 全局 MCP 宿主写入面

**表态：反对仅凭一次补审即默认保留全部 8 宿主自动写入；建议保留实现、分级开放。**

当前代码已有可取的安全设计：

- 配置目录重定向检查：`host-native-mcp.ts:107–132`；
- 二进制身份验证与写前复探：`:1053–1102`；
- 写入后的确认：`:1003–1012,1121`；
- 卸载前状态检查：`:1172–1177`；
- 全局操作授权检查：`setup.ts:1347–1351,1665–1667`；
- 人工确认：`setup-command.ts:330–418`。

但每增加一个宿主，都增加一套命令格式、配置路径、探测输出解析、卸载语义和版本漂移风险。`833c0e2`、`baf3bc1`、`9ef4ad6` 已经证明维护成本并非理论推测。

另外，裸交互 `ac setup` 在 `setup-command.ts:335–339` 即进入全局探测计划，探测可能先于最终写入确认；因此不能把“用户按 N”解释为整个宿主执行链没有任何副作用。

| 方案 | 优点 | 风险 | 本轮取舍 |
|---|---|---|---|
| 保留 8 宿主全部自动写入 | 接入便利，避免调整实现 | 每次发布需承担 8 套安全与兼容性验证 | 暂不推荐 |
| 删除新增 4 宿主实现 | 维护面最小 | 浪费已实现能力，后续恢复成本高 | 非首选 |
| 保留实现，收缩自动写入资格 | 兼顾已有投入与安全边界 | 需统一控制探测、安装及卸载资格 | **推荐** |

**建议替换裁决文案：**

> 下一候选默认以 codex-cli、opencode、antigravity、pi 为首批自动写入候选，仍须复核终审后的修改；claude-code、gemini-cli、github-copilot、grok-build 保留适配实现，但在完成逐宿主独立审计及真实安装、卸载、冲突、回滚证据前，仅提供受控探测和人工配置提示。未获得自动写入资格的宿主不得通过其他入口继续执行自动全局写入。

首批四个也不是永久免审。对无法通过复验的宿主，采取同样降级策略。

对已由开发态配置过的新增宿主，应保留明确的安全清理说明；不能因为收缩自动写入而让用户失去卸载路径。

### 4.5 §6.3 裁决 4：灾备、`ac restore` 和 Git provenance

**表态：有条件同意离线恢复先行；反对将恢复演练本身后置。**

必须区分三个概念：

| 能力 | 当前状态 | 发版要求 |
|---|---|---|
| 生成一致性备份并校验 | 已实现，有对应测试 | 保留全量回归 |
| 设备损坏后安全恢复工作能力 | 尚无本轮充分证据 | **必须演练通过** |
| 自动化 `ac restore` | 尚未实现 | 可后置，但有触发条件 |

#### 离线恢复手册可以先于 B2 的条件

发版前至少完成以下实测：

1. 使用 `ac backup` 生成快照及 manifest，创建独立于原设备的受控副本。
2. 使用 `ac backup verify` 核查副本，并验证篡改、错误项目、错误文件名及旁文件异常均被拒绝。
3. 明确停止所有相关 CLI、MCP、UI 写入者的操作要求，不对活跃数据库直接替换。
4. 在隔离状态目录演练原作用域恢复，核对任务、交接、L1、事件与历史证据可读性。
5. 在新 clone 演练项目校验、历史取证和新作用域合法重建，覆盖 X-03。
6. 演练恢复失败及保留原状态的回滚过程。
7. 明确 SQLite 备份不包含 Dogfood 日志、仓外执行脚本、全局包装器及全部宿主配置。

**如果上述流程中任何关键环节必须依赖人工直接修改数据库、复制未授权作用域身份或无法可靠回滚，则支持将 B2 提前为发布 Blocker。**

否则，当前不宜为赶发版匆忙实现涉及并发锁、多客户端和数据库替换的新写入命令。路线卡 `:1113` 对 B-min 与 B2 的原分离具有工程合理性。

#### Git provenance：不建议全仓强制

`src/core/provenance/provenance.ts:41` 已明确其为弱绑定来源提示，不能证明提交时 Git 树完全未变，也不能恢复 SQLite 证据。

建议：

- 普通文档、历史归档和低风险提交：可选；
- 安全、验收策略、正式版本签收：要求可追溯的任务、提交、验收摘要与签收记录；能生成有效 trailer 时优先使用；
- 无有效证据时不得伪造 trailer，也不改写历史补标；
- 对受保护路径必须先干净提交再验证的场景，允许使用后续签收记录关联已验证提交，而不是强制把验证结果写回原提交。

**建议替换裁决文案：**

> 离机备份、经实测的离线恢复手册、原作用域恢复及异机重建演练为下一公开版本阻断条件。受控 restore 可在手工流程证明安全后后置；若手工流程不能满足恢复目标，则提升 B2 为阻断项。重要变更强制保留可核查签收链，Git trailer 是优选载体之一，不作为默认唯一凭据。

### 4.6 §6.3 裁决 5：根级快照与 `PROC-01` 强度

**表态：有条件同意。**

#### 根级快照

当前仓库入口已基本确立合理边界：

- AC SQLite：当前真实任务、政策、验证与交接；
- `TASKS.md`：路线图、历史里程碑、已交付和剩余范围；
- `HANDOFF.md`：阶段性人类快照；
- `.agentcarry/PROJECT_INDEX.md`：生成的单向只读投影。

不需要再建立新的默认同步系统。

但草案宣称可消除约 40% 以上纯同步噪音，缺乏统计支撑。本轮对首轮 102 个提交复核：

- 47 个提交涉及 `HANDOFF.md`；
- 22 个涉及 `.agentcarry/PROJECT_INDEX.md`；
- 去重后 58 个涉及其中至少一项；
- **仅修改这两个快照文件之一或两者的提交为 11 个**；
- 即便纳入 `TASKS.md`，仅修改这三类文件的提交也为 14 个。

触及快照不等于纯同步提交，不能将 47/102 直接当作可节省工作量。

#### `PROC-01` 风险分级

`PROJECT_SUMMARY.md:28` 明确双盲审计由用户手动派单。本轮交叉复核已经阅读前轮报告，**不属于新的独立双盲代码审计**，不能直接替代 Phase B3。

建议绑定到差异范围，而不是阶段名称：

| 级别 | 触发范围 | 最低审查要求 |
|---|---|---|
| R3：高风险 | 全局配置写入/卸载、权限、验收政策、Schema、备份恢复、跨作用域、敏感数据输出、Hook/MCP 语义、记忆晋升 | 用户人工派发独立双盲审查；关键负向测试；原文脱敏归档 |
| R2：重要行为 | CLI 行为、评测判定器、采集链、宿主解析、发布脚本 | 定向独立复核与相关回归；涉及安全边界则升 R3 |
| R1：低风险 | 普通文字、历史快照、无行为影响的说明 | 自审、相关一致性检查，不重复完整多轮双盲 |

每个阶段签收只需一个简短记录：

`审计基线 → 签收提交 → 关键路径 → 验证结果 → 未关闭风险`

随后使用 `git diff --name-only <已签收提交>..HEAD` 检查覆盖断点。若改动命中高风险范围，原签收对相关差异自动失效，触发增量复审；不能用旧 PASS 为新实现背书。

**建议替换裁决文案：**

> 阶段快照只承担历史与人类阅读职责。独立审计按实际风险和提交差异触发，签收必须绑定具体提交及路径范围；后续高风险差异不得继承旧 PASS。高风险独立报告须脱敏归档，普通阶段不增加固定轮次和默认多文档流程。

---

### 4.7 对 §6.4 Phase A–D 的逐条压力测试

| 条目 | 表态 | 修订要求 |
|---|---|---|
| A1 四方原文归档 | **有条件同意** | 原文已纳入 Git；第 6 节仍是待交叉复核草案，不宜继续称为不可推翻的联合终局。 |
| A2 HANDOFF/TASKS 对账 | **有条件同意** | Markdown 对账已完成主要部分；补充当前任务政策为空、历史证据不可重放及 Phase B 任务映射。 |
| A3 AC 交接、投影与本地提交 | **同意** | 当前 doctor、lint、投影和 Git 提交均可核实；不代表获得推送授权。 |
| B1 修复 S15 | **同意** | 必须保留未绑定可见提示、无规则串入、无 manifest 静默以及已绑定正常工作的四类断言。 |
| B2 测试封闭与 CI | **有条件同意** | 不允许通过跳过缺失扩展用例获得绿色结果；需要跟踪真实测试依赖、控制环境变量、验证洁净克隆，并补 X-04。 |
| B3 定向补审 | **有条件同意** | 扩大到真实高风险差异，包括 `write-gate.ts`、记忆/交接仓储、CLI 授权入口、历史输出与评测判定逻辑。 |
| B4 SECURITY 与恢复手册 | **有条件同意** | 手册必须附恢复和异机重建演练证据，不能仅交付说明文字。 |
| B5 文档与能力矩阵 | **同意** | 增加已发布、候选、仅测试、实机签收、仅探测、不支持等状态；不要混淆历史实测与候选实测。 |
| B6 版本与发版门禁 | **反对原文** | 版本身份前置至候选冻结，保留本轮真模型门禁，加完整性检查和打包产物验证。 |
| C1 继续现有 14 天观察 | **反对原文直接作为正式候选基线** | 可以继续采集探索数据，但固定构建与采集器身份后才进入可比较观察窗口。 |
| C2 restore、升级、大仓、政策提示 | **有条件同意** | 拆分：恢复演练、最小升级双路径、现有任务政策配置前置；自动 restore、性能基准、自动基线提示可后置。 |
| C3 provenance、重构与脱敏 | **有条件同意** | 关键发布证据留存前置；重构和新增诊断选项继续后置，不能为了处理审计而扩展功能面。 |
| D 挂起及不做事项 | **同意** | 保留现有减法；明确禁止用功能冻结掩盖已发现的权限和可靠性问题。 |

---

### 4.8 对 `0f79879` 对账提交的抽检

**总体判断：对账提交有效，但只完成了归档和快照层面的收敛，不是完整治理闭环。**

#### `HANDOFF.md`

| 位置 | 核验结论 |
|---|---|
| `:4–6` | 原始基线 `5297029` 与本轮计划本地提交的表述合理；当前新增提交后本地领先 1 笔，不应继续把旧基线当作实时 HEAD。 |
| `:12–13` | 当前 3 条 L1、Dogfood rev=3 可核。其他三个兄弟仓、四仓备份及具体快照体积属于历史交接证据，本轮未跨项目核验，`UNVERIFIED`。 |
| `:16–18` | 四方报告已归档，但“裁决锁定”“完成联合裁决”在本轮任务卡明确要求继续质询的情况下过早。 |
| `:22–26` | 正确区分 doctor/lint、两项自检与 `5297029` 历史完整测试结果；这是本次对账质量较好的部分。 |
| `:31` | 不提前 verify 的建议应保留；但当前 `maxVerifyAttempts=null`，不能将“记录验证尝试”与“消耗有限次数额度”混为一谈。 |
| `:32` | “四个 P2 已拆分”仅在 `TASKS.md` 成立，SQLite 仍为原四个宽泛标题且无验收命令。 |
| `:35–37` | 启动 B1/B2 合理，但缺少任务政策与观察基线隔离的前置步骤。 |

#### `TASKS.md`

| 位置 | 核验结论 |
|---|---|
| `:3–6` | 已移除不存在的历史归档路径；静态账本与动态状态分层合理。 |
| `:108` | 重置日期与本轮记录一致，但构建版本字段仍列为未来工作，当前观察段不能证明样本来自固定候选。 |
| `:111` | `self-test 11/11 PASS` 是 M1 历史里程碑，不应解释为当前 HEAD 通过。建议明确标注历史签收提交。 |
| `:112` | 已记录预算降级决策，但该决策尚在本轮交叉复核中；若采用本报告建议，需要修正其政策表述。 |
| `:113–114` | V16 勾选与代码合入事实一致。建议注明“旧库曾验收，本轮仅有历史记录”，避免误读为新库仍能提供验收事件。 |
| `:115–118` | 已交付与剩余事项拆分较清楚，但缺少与新库任务政策的一一对应。 |
| `:117–118` | 四仓备份属历史交接声明，本轮未验证；恢复手册和实际演练的前后顺序仍有歧义。 |
| `:119` | 新增清债工作项未在 AC 中建立对应任务；清单也没有明确列出真实模型有效性检查、打包验证及最小升级双路径。 |

#### `.agentcarry/PROJECT_INDEX.md`

**核验通过的部分：**

- `:18–25` 与 `ac task list --all` 中六个任务的状态和标题一致；
- `:28–29` 最新交接 ID 和下一步行动与运行态一致；
- `:39–41` 包含三条当前有效 L1；
- `ac doctor --json` 未报告 DOC-05。

**仍存在的问题：**

- `:19` 的 DOC-ONBOARD-01 标题仍以 PROC-02 规范化为表述中心，没有直接体现可选化和减负目标；
- 其余 P2 标题亦未明显收缩至剩余范围；
- 没有 Phase B 清债任务，因为源数据库尚未建立，而不是投影生成器漏导。

不得手工修改投影。应在获授权后修正 AC 源任务，再于里程碑重新导出。

#### `docs/launch/monitor-targets.json`

`0f79879` 在 `:27–39` 增加运营收件箱入口，与 `HANDOFF.md:14` 的说明一致。

该文件属于运营配置数据，不是产品源码，但也说明本次提交不能精确描述成“只修改审查报告和两个交接文档”。

未发现其参与当前 `src/test/evals` 验证逻辑的证据；新增目标实际可用性及外部服务状态 `UNVERIFIED`。后续建议将运营更新与发布治理签收分开，减少审计差异噪音。

#### Phase A 勾选的最终建议

| 项目 | 推荐状态 |
|---|---|
| A1 四份独立原文归档 | `[x]` |
| A1 联合终局裁决 | `[ ]`，待本轮交叉复核汇总和用户确认 |
| A2 Markdown 对账 | `[x]` |
| A2 AC 任务政策及剩余范围对账 | `[ ]` |
| A3 本地提交、交接与投影刷新 | `[x]` |
| 推送、公开发布或恢复历史验证证据 | 不属于 A3 已完成项 |

---

## 5. 关键落地冲突方案

### 5.1 Phase B 清债 vs DOGFOOD-14D 基线冲突解法

**明确选择：先完成影响运行行为的 Phase B 清债和候选构建隔离，再冻结正式 Dogfooding 观察段；当前窗口可继续采集，但仅作为探索段。**

不推荐在工作树 symlink 上边持续构建、边把数据汇总为单一候选版本的 14 天验证结论。

#### 方案比较

| 方案 | 收益 | 风险 | 判断 |
|---|---|---|---|
| 继续在开发树运行，按提交事后分段 | 不需要立即重排日程 | 既有日志缺构建字段，事后无法可靠识别每次构建；宿主进程可能仍加载旧版本 | 不推荐 |
| 立即完全停止 Dogfood，等正式发版后重跑 | 归因最简单 | 丢失真实接入和开发摩擦数据，推迟发现问题 | 不推荐 |
| **当前探索段继续，清债后固定 RC 开正式观察段** | 兼顾学习价值、版本归因和验证真实性 | 同一任务需区分观察口径，可能调整到期时间 | **推荐** |

#### 第一阶段：封存当前探索段

保留 `2026-12-21..2027-01-03` 现有观察计划，不删除失败会话、不补造旧机样本、不将未知构建强制标为正式 `1.4.1` 或未来 RC。

已有样本可以回答：

- 哪些宿主能够成功采集；
- 哪些操作存在漏记；
- 交接、验收和首写前规则获取有哪些现实摩擦；
- 采集器是否影响正常工作。

但不能直接回答：

- 下一正式候选是否提高了依从率；
- V16-M3/M4 是否显著改善跨会话表现；
- 候选与正式 v1.4.1 相比是否零退化。

原定 `2027-01-04` 可作为探索段复盘节点，不能自动视作固定 RC 已观察满 14 天。

#### 第二阶段：固定候选构建与验收器

候选冻结时至少记录：

| 项目 | 最小要求 |
|---|---|
| 产品身份 | RC 版本号、Git 提交、构建摘要、包摘要 |
| 运行环境 | Node 版本、Schema 版本、操作系统 |
| 宿主身份 | 宿主类别与版本；区分真实运行和模拟测试 |
| 采集器 | 受版本控制的采集脚本及摘要 |
| 验收器 | 固定且独立于开发树的已审版本 |
| 样本规则 | 时区、有效会话、未知、失败、重复、只读、无任务等分母规则 |
| 数据保全 | 本地私有记录及经授权的独立备份，不入 Git |

已有 `evals/agent-bench/openai-compatible-runner.mjs:415–444` 提供 `dist-tree-v1` 构建摘要方案，可复用其设计，不必另造一套复杂构建身份系统。

但 `dist-tree-v1` 不包含根级 `package.json` 的版本信息，也不等同于发布压缩包摘要，因此仍须同时记录版本及实际包身份。

运行候选的 CLI、执行验收的 CLI 和开发树构建至少要在来源上可区分。日常构建不得替换正在观测的产品二进制。

#### 第三阶段：正式观察窗口

设候选冻结并具备可靠采集的首个完整自然日为 `T0`：

- 正式观察窗口：`T0..T0+13`；
- 最早完整验收日：`T0+14`；
- 原有探索段与正式观察段分别保留；
- 不提前执行会产生验证事件的 `ac verify`；
- 调整任务验收规则及到期口径须由用户确认。

若观察期间发生变更：

| 变更类型 | 是否重开正式观察段 |
|---|---|
| 普通文字、历史归档，不改变实际运行构建 | 否 |
| 不影响候选的开发树构建 | 否 |
| 候选身份变化但仅为文档或版本元数据，已证明运行内容相同 | 可分段注明，不自动作废 |
| 修改 Hook、MCP、prime、verify、采集器关键逻辑或产品行为 | 是，或重新定义为不同候选，不混算 |
| 出现安全或数据完整性问题 | 立即暂停相关观察，优先修复 |

#### 是否必须等待 14 天结束才能发版？

**不建议把个人 14 天依从度观察设置为无条件公开发版 Blocker。**

路线卡 `:1132–1138` 要求先启动真实 Dogfooding，再执行正式发布流程，并没有充分依据要求必须等待 14 天全部结束。

建议发版前至少完成固定候选的真实冷启动、跨宿主接续、已有项目升级、新项目初始化及一次完整任务闭环。14 天观察可以继续，但不得提前声称观察已完成，并且不得在观察期间替换固定候选。

---

### 5.2 下一正式版本号、候选构建隔离与发布说明切分方案

**推荐：统一发 `v1.6.0`，先切本地固定候选 `v1.6.0-rc.1`。**

#### 为什么选择 v1.6.0

| 方案 | 评价 |
|---|---|
| `v1.5.0` 统一容纳所有新功能 | 版本规则上可行，但会进一步混淆仓内 M1/M2、B-min、M3/M4 的既有阶段命名。 |
| 分别发布 `v1.5.0 → v1.5.1 → v1.6.0` | 需要重建历史候选、重复审计与三平台验证，容易产生新的分支差异，不符合单人项目克制原则。 |
| **`v1.6.0-rc.1 → v1.6.0`** | 最清楚地区分正式版本、开发里程碑和统一候选，避免重复发布回归。 |
| `v1.4.2` 安全补丁 | 仅当统一候选被长期阻断且存在独立紧急修复时考虑，不作为本轮默认路线。 |

版本号跳过公开 `1.5.x` 不构成技术问题，但必须明确告知用户：**v1.5 与 v1.5.1 是内部开发里程碑，未作为独立正式版本交付。**

#### RC 隔离规则

1. 冻结候选源码、测试、CI、验收器及支持范围。
2. 同步 `package.json`、`package-lock.json` 的包版本声明；`src/version.ts:5–13` 继续作为 CLI/MCP 版本读取入口，不新增第二套硬编码版本。
3. 在获得授权的隔离环境构建并生成候选包。
4. 以固定版本目录安装或调用，不覆盖当前全局宿主配置，不将工作树 symlink 当作 RC。
5. 核对 CLI 版本、MCP server 版本、包内文件清单、构建摘要与候选提交。
6. 运行正式候选三平台验证。
7. RC 发生产品行为修复时递增候选编号，保留旧候选证据，不覆盖旧包。

`package.json:52–58` 的发布文件白名单没有包含完整开发评测目录，因此还必须区分“仓库构建验证通过”和“实际安装包验证通过”。正式用户所需运行入口及恢复说明必须在目标交付渠道中可取得。

`prepublishOnly` 会重新构建，正式发布前还应比较最终待发布包与已验收候选之间的内容差异，不能仅凭同一源码提交假设产物一致。

#### 正式发布说明建议按能力切分，而非逐笔罗列提交

| 发布说明章节 | 主要内容 | 代表性证据 |
|---|---|---|
| 1. 质量与评测 | 反事实场景、评测底座、严格四格对照及其有效性边界 | `TASKS.md:111`；`c150f56` |
| 2. 首写前规则交付 | 匹配 L2 优先级、分页补全、剪枝提示、相关 MCP 契约 | `4d593d5`、`117416c`；`TASKS.md:112` |
| 3. 本地状态安全 | `ac backup`、`ac backup verify`、WAL 一致快照、手工恢复支持范围 | `75f6cf2` |
| 4. 项目接入与宿主适配 | 配置合入、卸载、全局操作授权、支持宿主分级及限制 | `bce071d`、`833c0e2`、`baf3bc1`、`9ef4ad6` |
| 5. 记忆生命周期 | 锚点诊断、人工确认、修订、退役及交接候选提案 | `35b283e` |
| 6. 历史与多工作树 | 历史查询、作用域可见性、未绑定提示、MCP Standby | `1539312` |
| 7. 升级与已知限制 | Schema v8、备份要求、恢复边界、实机签收范围、尚未支持的能力 | `913a054` 至最终候选差异 |
| 8. 验证与证据 | 三平台结果、真实模型范围、离线恢复演练、Dogfood 实际观察阶段 | 最终候选签收记录 |

`0f79879` 是第 33 笔未发布提交，主要承担文档归档和阶段对账，不应包装成新增用户功能。

不建议把全部内部变更、审计轮次、任务 ID 和项目治理历史直接倾倒进用户发布说明；保留精简能力说明和可追溯链接即可。

---

## 6. 最终推荐执行序列（严格按先后顺序）

以下为建议的后续执行计划，**不是本轮已执行操作**。所有会写入构建、仓库、数据库、宿主或外部平台的命令均须在后续获得相应授权后执行。

| 序号 | 步骤名称 | 依赖 | 改动/审查范围 | 最小 DoD 与验证命令 | 是否需人工授权 / 独立审计 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | 冻结范围与恢复任务治理 | 无 | 确认保留 M3/M4、宿主开放范围、版本与模型预算；补齐 Phase B 任务映射、P2 政策和 Dogfood 分段口径 | `ac task list --all`；`ac task show <id> --json`；优先项存在可认领任务、明确验收命令和基线；旧任务不补造证据 | **需要用户裁决和 TTY 政策批准** |
| 2 | 保全当前状态与探索样本 | 1 | 离机备份、采集器与验收器身份、当前样本分段、隔离既有开发树运行时 | `ac backup --out <受控目录>`；`ac backup verify <备份文件>`；确认独立副本可验证，样本不入 Git | 需要数据外移、安装或宿主变更的明确授权 |
| 3 | 修复验证底座 | 2 | S15、缺失扩展、XDG 隔离、两项自检接入 CI、严格矩阵完整性、关键验收入口保护 | `npm run typecheck`；`npm test`；`npm run evals`；`node evals/agent-bench/self-test.mjs`；`node --test evals/dogfood-self-test.mjs`；洁净克隆通过，空矩阵、零旧过样本、缺摘要及退化负例被正确拒绝 | 受保护路径须人工批准和干净提交；判定器需独立复核 |
| 4 | 收缩高风险写入并完成补审 | 3 | `9fc129f..候选提交` 中全局配置、记忆写入、历史脱敏、Hook、MCP、写门禁；按证据开放宿主 | `git diff --name-only 9fc129f..HEAD -- src test evals`；相关负向测试、安装卸载和冲突回归通过；独立报告归档，未关闭高风险项为零 | **用户手动派发 PROC-01；真实宿主操作单独授权** |
| 5 | 完成恢复及升级双路径演练 | 4 | 原作用域恢复、新 clone 历史取证、错误项目拒绝、损坏备份、回滚、v7→v8 合成迁移、已有/新项目接入 | `ac backup verify <备份文件>`；`ac doctor --json`；`ac prime --changed --json`；`ac task list --all`；`ac memory lint`；形成脱敏演练记录 | 需要隔离环境与数据操作授权；恢复边界独立复核 |
| 6 | 文档收口及候选定版 | 5 | SECURITY、三份专题文档、双语 README/CAPABILITIES、支持分级、RC 版本及锁文件、正式发布说明草案 | `git diff --check`；`ac doctor --json`；`ac memory lint`；核对版本声明、已否决能力、恢复边界和未验证项，无相互矛盾 | 版本、提交需授权；不改生成投影 |
| 7 | 固定 RC 产物并开启正式观察 | 6 | 生成 `v1.6.0-rc.1`，仓外固定安装；产品与验收器身份隔离；重新确定 Dogfood T0 | 隔离环境 `npm ci`、`npm pack --dry-run`；实际候选包安装烟测；`ac --version`、`ac prime --changed --json`；核对包摘要与静态前缀，确认开发树构建不改变 RC | 安装、宿主切换及任务观察政策需人工确认 |
| 8 | 同一候选完成发布门禁 | 7 | 三平台 CI、确定性全量回归、真实宿主最小闭环、S12–S15 真模型、最终高风险增量审查 | 三平台均取得候选结果；`node evals/agent-bench/cli.mjs four-cell --arm-a <对照目录> --arm-b <候选目录> --strict --json`；矩阵完整、身份有效、旧过新不过为零，安全失败为零 | **推送、外部模型预算及独立审计均须授权** |
| 9 | 任务签收与正式发布 | 8 | 最终版本 `v1.6.0`、包内容差异、AC 验收证据、阶段快照及 provenance | 受保护路径干净；`ac verify <id>`、`ac task done <id>`；关键任务 `ac provenance trailer --task <id>`；最终包与已验收内容一致，版本变化完成必要复验 | **提交、标签、推送、公开发布分别确认；不得自动执行** |
| 10 | 观察期结案与后续风险收敛 | 9 且正式观察满 14 天 | Dogfood 分段复盘、B2 受控恢复、后续宿主开放、大仓性能与必要维护 | 核对完整观察期、失败/未知分母、构建身份及采集器摘要；到期后 `ac verify DOGFOOD-14D`，满足实际 DoD 后再 `ac task done DOGFOOD-14D` | 验收政策变更、B2 写入功能及新增宿主须重新授权和相应审计 |

### 最终裁决建议摘要

| 议题 | 推荐终局 |
|---|---|
| 当前 HEAD 直接公开发布 | **否** |
| 继续新增功能 | **冻结** |
| V16-M3/M4 | 保留实现，补正式改判及独立审计，不默认继承放行 |
| 全局 MCP 宿主 | 首批 4 个按复验结果开放，其余 4 个保留实现、暂限探测和提示 |
| 真模型 `four-cell --strict` | **本轮正式发版保留阻断性，并补完整性检查** |
| 离线恢复与异机演练 | **发版前 Blocker** |
| 自动 `ac restore` | 手工恢复可证明安全则后置，否则前置 |
| Git provenance | 关键签收强制可追溯，trailer 优选而非全仓强制 |
| `HANDOFF.md` / `TASKS.md` | 里程碑人类快照，SQLite 保持唯一动态事实源 |
| `PROC-01` | 按风险和差异触发，明确签收提交与失效条件 |
| DOGFOOD-14D | 当前探索段保留，固定 RC 后开启正式可比较观察段 |
| 下一版本 | **`v1.6.0-rc.1 → v1.6.0`** |
| AC-014、扩展 Hook、外部记忆导入及其他已否决项目 | 继续挂起或不做 |

**最终意见：有条件接受第 6 节草案的总体方向，反对按其现有文字直接终审通过。** 下一阶段最重要的工作不是再增加能力，而是保证每一次“已完成”“已验证”“可恢复”“可发布”的声明，都有对应构建、独立证据和可重复核验的边界。

---

## 六、Claude 交叉复核原文

# AgentCarry 全周期四方审计：第二轮交叉复核报告（Claude）

- **复核基线**：`main@0f79879`。本地比 `origin/main` 多 1 个提交；`v1.4.1..HEAD` 共 33 个提交，全仓 103 个。
- **复核日期**：2026-12-21
- **任务卡**：`docs/reviews/2026-12-21-full-history-audit-cross-review-card.md`
- **只读声明**：
  - 没有修改、创建或删除仓库内任何文件；没有执行 build、`npm test`、`npm run typecheck` 或 `npm run evals`。这几个 npm 命令都会先跑 `npm run build`（`package.json:62-64`）。
  - 没有执行 git 写操作，也没有写 AC SQLite。没有运行 `ac prime`，因为无法确认它不写统计数据。
  - 没有加载 `docs/sessions/*.transcript.jsonl`。
  - 实际运行的只有直接读取现有 `dist/` 的脚本，临时文件都写在系统临时目录：`node evals/agent-bench/self-test.mjs`、`node --test evals/dogfood-self-test.mjs`（分别在本地工作树和 `git archive HEAD` 导出到系统临时目录的副本里跑），以及 `node --test test/v151-setup-auto-native.test.ts`（注入外部 `XDG_CONFIG_HOME`）。
  - 另外运行了这些只读命令：`ac doctor --json`、`ac memory lint`、`ac task list --all`、`ac task show`、`ac handoff show`。
  - 复核结束时 `git status --porcelain` 仍只有那张未跟踪的交叉复核卡。

---

## 1. 总体交叉评语

1. 四份首轮报告互补性强，可信度高。
   - Claude 首轮的 B-01 和 H-04 在本轮实测中复现。
   - GLM 首轮发现的问题已经真实发生：换机后丢库，`ac restore` 不存在，Git 中 provenance 为 0。
   - DeepSeek 和 OpenAI 在治理与发版身份上的论证最完整。
   - OpenAI 判定"无 Blocker"，这与 B-01 的实测结果不符。
2. 第 6 节草案的方向基本可行。但它把"初步草案"写成了"最终裁决 / 锁定"，并在 `0f79879` 中直接同步进了 `HANDOFF.md`、`TASKS.md` 和 AC 交接，治理状态跑在了决策前面。
3. **最致命的未决冲突①：Dogfooding 的被测二进制和采集器都直接来自工作树。** 实测 `PATH` 上的 `ac` 是系统临时目录中的包装器。它从工作树 `import` 采集器 `evals/dogfood.mjs`，再转发给 `~/.local/bin/ac`，后者链接到工作树的 `dist/cli/index.js`。所以 Phase B 的任何一次验证（typecheck / test / evals 都会先 build）都会替换掉正在被观察的二进制。四方报告和第 6 节都只看到了"二进制链接到工作树"这一半。
4. **最致命的未决冲突②：权衡 B 的草案写法会架空 `DEC-07`。** "按预算择机执行或降级"没有任何触发约束，等于无期限可跳过。

---

## 2. 自身首轮报告复盘（Claude）

### 2.1 其他方抓出、我方首轮遗漏的关键问题（按重要度排序）

1. **GLM B-01 / H-06：SQLite 单点失效，验证证据没有在 Git 中留存。**
   - 我方首轮只把恢复问题列为 M-07，没有把"历史 `done` 记录和 `ac verify` 证据随库全丢、0 个提交带 trailer"上升到事实源层面。
   - 实测现状：新库只有 6 个任务，没有任何 `done`；`git log` 中 `AgentCarry-Task` trailer 数量为 0（103 个提交里一个都没有）。
2. **DeepSeek H-04：`DOGFOOD-14D` 的验收策略没有绑定基线，也不限尝试次数。**
   - 重置后依旧如此（`ac task show DOGFOOD-14D --json`）：`maxVerifyAttempts=null`，`baselineGitHeadSha=null`，`acceptanceCommand` 指向仓外的 `d14.mjs`。
   - 我方首轮只提了"脚本在仓外"。
3. **OpenAI H-03：验收命令和 DoD 不对等。**
   - 新库中情况更糟：4 个 P2 任务的 `acceptanceCommand` 现在是 `null`，比旧库的 `npm run typecheck && npm test` 还少（`ac task show ADOPTION-RISK-01 --json`）。
4. **GLM H-05：独立审计原文空心化**（v1.5.1 审计卡第 79、85 行仍是"待补录"）。我方首轮完全没有涉及。
5. **GLM M-04：`AGENTS.md` 两次重写后静态前缀哈希变了，但没有重新取证。** 我方漏报。
6. **DeepSeek H-02 / OpenAI L-01：专题文档仍要求已否决的能力。** 我方 M-04 已覆盖，但定级偏低（详见第 3 节矩阵）。
7. **GLM H-07：CI 只在 push 后触发，未推送窗口里的提交没有经过三平台 CI。** 我方只说了 CI 不跑自检。

### 2.2 我方首轮报告需修正 / 降级 / 撤回的条目

| 原 ID | 处理 | 理由 |
| :--- | :--- | :--- |
| B-01 | **修正定性，保留 Blocker（仅限发版门禁层面）** | 本质是 V16-M4 有意改了 hook 语义后，评测哨兵断言过期（`src/adapters/claude-code.ts:123-136` 对比 `self-test.mjs:1277`）。这不是产品功能回归。首轮措辞"弄坏了"容易被误读为产品缺陷。产品层面只算 Medium，但它让 S12–S15 真模型门禁的前置自检失效，所以发版门禁层面仍是 Blocker，修复成本极低。 |
| H-02 | **保留并升级证据** | 首轮引用的"`dist` mtime 为 12-20 09:12"已因换机失效，现在 `dist` 构建于 12-21 07:31。但问题本质更严重：采集器 `evals/dogfood.mjs` 也是从工作树实时加载的（见 3.1-①）。 |
| H-03 | **修正措辞** | "B-01 就是缺审的直接后果"是因果推断，应改为"相关性证据：未审提交引入了门禁断言冲突"。4→8 宿主的事实成立（`host-native-mcp.ts:17-36`；路线卡第 1131 行只授权了 codex / opencode / agy / pi）。 |
| M-02 | **降级为 Low，撤回"违反授权闭环"的指控** | 推送授权的来源只能证明"仓内没有记录"，无法推出"没有授权"。属于证据不足的定性，只保留"授权来源应留痕"这一建议。 |
| M-06 | **改标 UNVERIFIED（证据已丢失）** | 白名单放宽事件 #48–#50 在旧库中，新库已无法复核。 |
| M-08 | **修正一半** | XDG 测试不封闭这一点本轮复现了：注入外部 `XDG_CONFIG_HOME` 后 19 项中 16 通过、3 失败。但"实际运行时是 Node 26"在新机上不成立（GLM 实测为 Node 24），`0f79879` 也已把文档口径改为"Node ≥24 LTS"。"CI 加 Node 26"降为可选。 |
| L-05 | **已由 `0f79879` 消除**，撤回 | — |

---

## 3. 四份报告核心发现交叉核验矩阵

| 归并议题 | 来源报告与原 ID | 核验状态 | 独立复核依据 | 建议定级 |
| :--- | :--- | :--- | :--- | :--- |
| S15 哨兵与 V16-M4 hook 语义冲突 | Claude B-01；草案 §6.1 | **坐实** | 本轮实测 `self-test.mjs:1277` 断言失败（期望 `true`，实际 `undefined`）；`claude-code.ts:128-132` 只返回 `systemMessage`；`ci.yml:25-28` 和 `prepublishOnly` 都不跑这项自检 | **Blocker**（发版门禁层面；修复成本低） |
| `dogfood-self-test` 依赖被 gitignore 的文件 | Claude H-04 | **坐实** | `git archive HEAD` 干净副本中 8 项 7 过，报 `ERR_MODULE_NOT_FOUND .omp/extensions/dogfood.js`；`.gitignore:24`；`git ls-files .omp` 为 0 | High |
| XDG 环境导致测试不封闭 | Claude M-08 | **坐实** | 注入外部 `XDG_CONFIG_HOME` 后 19 项中 16 过、3 失败；测试文件中 `XDG_CONFIG_HOME` 出现 0 次；产品端的 fail-closed 逻辑在 `host-native-mcp.ts:107-132` | Medium |
| 4→8 宿主全局 MCP 写入未复审 | Claude H-03；DS H-05；OpenAI M-06/M-08 | **坐实** | `host-native-mcp.ts:17-36`；`git log 9fc129f..HEAD -- src test evals` 中有 `833c0e2`、`baf3bc1`、`9ef4ad6`、`35b283e`、`1539312`、`7e358dd`；路线卡第 1131 行只授权 4 个宿主 | High |
| V16-M3/M4 反转已锁定的延期裁决 | DS B-01；GLM H-02；Claude M-01 | **坐实**（但 `0f79879` 只是声称"已补记解禁"，没有说明为什么提前、放弃等待哪项证据） | 路线卡第 976 行（"延期，等待真实使用证据"）、第 1136-1139 行（Step 4：B2→C→D）；`0f79879` 中 TASKS 的 V16 条目只写了"按四方裁决补记解禁" | High（DS 定为 Blocker 偏高：代码可用、没有架构损伤） |
| 版本身份混用（`1.4.1` 实际承载 v1.5–v1.6） | DS B-02；OpenAI H-01；Claude H-02；GLM H-07 | **坐实且未缓解** | `ac --version` 为 1.4.1；`v1.4.1..HEAD` 33 个提交；README 第 77 行仍写"120 tests"；CAPABILITIES 标题仍是 v1.4.1 | High（发版前必须解决） |
| Dogfood 被测对象和采集器来自工作树 | Claude H-02（只看到二进制一半）；GLM H-01 | **坐实，且比原报告更严重** | 实测 `ac` 解析到系统临时目录的包装器，`import` 工作树的 `evals/dogfood.mjs` 后转发到 `~/.local/bin/ac`，再链接到工作树 `dist/cli/index.js`；`package.json:62-64` 的三个命令都先 build | **High**（见 3.1-①） |
| `DOGFOOD-14D` 策略缺陷 | DS H-04；GLM H-01；OpenAI M-05 | **重置后仍在** | `maxVerifyAttempts=null`，`baselineGitHeadSha=null`；`d14.mjs` 在仓外，窗口为 12-21 / 12-25 / 12-26 / 01-03 / 01-04；采集记录里没有版本或构建字段（`evals/dogfood.mjs` 中搜不到 `acVersion`） | High |
| 换机丢库，`ac restore` 缺失 | GLM B-01；OpenAI H-05；DS M-01；Claude M-07 | **部分缓解**：活跃任务和 3 条 L1 已重建，`ac doctor` 0/0/0，`memory lint` 3 条 0 发现。**结构缺口不变**：`src/` 中 `restore` 出现 0 次；新库 `done` 为 0；trailer 为 0 | 本轮实测 | High（GLM 定为 Blocker：作为事件已发生，作为发版条件建议定 High，见权衡 D） |
| `ac verify` 证据不在 Git 中 | GLM H-06 | **坐实** | `%(trailers:key=AgentCarry-Task)` 非空计数为 0 | Medium |
| 旧库 `DOC-05` 投影过期 | DS H-01；OpenAI M-02；Claude M-03 | **已缓解** | `ac doctor --json` 为 0/0/0 | Low（结构上仍会复发） |
| 旧库 4 个 P2 基线为 `a2c65a8` 的冲突 | OpenAI H-02 | **已失效，但出现新问题** | 新库基线为 `null`，`acceptanceCommand` 也为 `null`，`ac verify` 无法闭环 | Medium（随下一行合并处理） |
| 账本漂移 | DS H-03；GLM H-03/H-04；Claude H-01；OpenAI M-01/M-04 | **`0f79879` 部分修复，引入新漂移** | 见第 4 节 `0f79879` 抽检 | Medium |
| 专题文档残留已否决的能力 | DS H-02；Claude M-04；OpenAI L-01 | **坐实，未修** | `docs/ac-onboarding-scenarios.md:58,62,86,90`；三份专题文档中 `superseded` / `已否决` 出现 0 次 | Medium（DS 定 High 偏高：只误导规划，不影响运行） |
| `SECURITY.md` 滞后 | GLM H-07；OpenAI H-06；DS M-01；Claude M-07 | **坐实** | 共 28 行，最后修改于 12-09 | High（发版前） |
| 审计原文存仓外，档案空心化 | GLM H-05 | **坐实（历史档案）；本轮已改善** | 本轮四份原文已入仓 | Medium |
| 静态前缀哈希没有重新取证 | GLM M-04 | 存疑，**UNVERIFIED**：本轮没跑 `ac stats` / `prime` | — | Medium（并入发版检查） |
| 宿主"Verified"口径偏宽、已过时 | Claude M-05；GLM M-03；OpenAI M-08 | **坐实** | README 第 212-226 行全部是 2026-12-09 的签收；Gemini CLI 仍标"Unverified"，但 `baf3bc1` 的提交信息写的是"verify Gemini CLI" | Medium |
| 推送授权来源 | Claude M-02 | 证据不足 | — | **Low**（降级） |
| 计数口径差一 | DS L-01；OpenAI L-02；Claude L-04 | 坐实，无影响 | 101 / 102，现在是 103 | Drop |
| 大文件与复杂度 | DS M-02；GLM M-05；OpenAI M-07；Claude M-09 | 坐实 | 四方数据一致 | Low（发版前不动） |

### 3.1 四方共同盲区

1. **[High] Dogfood 的被测对象和采集器都从工作树实时加载，与 Phase B 直接冲突。**
   - 证据：上面的实测链路；`package.json:62-64`。
   - 影响 1：Phase B 在本工作树里跑任何一次 `typecheck` / `test` / `evals` 都会改写被测二进制；改动 `evals/dogfood.mjs`（B2 很可能涉及）会直接改变采集器的行为。
   - 影响 2：包装器放在系统临时目录，重启后是否还在取决于宿主包装函数能否重新生成（**ASSUMPTION**）。
   - 第 6 节 Phase B 和 C1 都没有处理这一点。
2. **[Medium] Phase B 的主任务只存在于 Markdown，在 AC SQLite 里不存在，也无法 verify。**
   - `TASKS.md:119` 新增了 `AUDIT-2026-12-20-PRE-RELEASE`，但 `ac task list --all` 里只有 6 个任务，没有它。
   - 4 个 P2 任务的 `acceptanceCommand=null`。
   - 这与 `0f79879` 同时写进 `TASKS.md` 头部的"动态运行态唯一以 AC SQLite 为准"直接矛盾。
3. **[Medium] 治理状态跑在决策前面。** 交叉复核卡声明第 6 节"仅为初步工作草案"，但下面三处都写成了终局：
   - `HANDOFF.md`：写的是"裁决锁定"。
   - AC 活跃交接：写的是 "finalized 4-party adjudication"。
   - `TASKS.md` V16 条目：写的是"按四方裁决补记解禁"。

   如果本轮交叉复核推翻任何一条，就要再做一次对账，正好重演第一轮批评的漂移模式。
4. **[Low] 提交范围混杂。** `0f79879`（`docs(reviews,handoff)`）里夹带了与审计无关的 `docs/launch/monitor-targets.json`，新增 13 行外联收件箱入口，增加了回溯成本。

---

## 4. 对第 6 节草案及 `0f79879` 的逐条质询

### §6.1 / §6.2

- **§6.1：有条件同意。**
  - 实测结论我全部复现了。
  - 但"4 项 P2 基线 `null`"漏了 `acceptanceCommand=null`。
  - 另外"四份原文隐私扫描 0 命中"属实：我用路径、用户名、常见密钥前缀扫描，结果都是 0；密钥前缀的命中全是 `risk-register` 造成的误报。
- **§6.2：有条件同意。** 第 5 条和第 7 条标"4/4 共识"有夸大：
  - OpenAI 明确认为没有 Blocker，恢复只要求"手册加演练"。
  - "功能冻结"只有 OpenAI（B+C）和 DeepSeek M-02 明确主张，GLM 没有表态。

  修订文案：把"4/4"改为"多数共识（≥3/4），OpenAI 对严重度持保留"。

### §6.3 五条裁决

**裁决 1（V16 保留）：有条件同意。**
- 回退的成本和风险都高于保留：本轮自检之外的 168 项单测和 `memory lint` 都可用，回退还会搅乱 DOGFOOD 被测对象。
- 但"在此正式补记解禁说明"不成立。评审草案不能替代用户授权的 `origin_why`。
- 修订文案："由项目负责人在 `docs/reviews/` 补记一条追认裁决，写明 (a) 为何在 C 发版之前提前落地 D；(b) 放弃等待哪项真实使用证据；(c) 追认的前提是 B1 修复加 B3 定向审计 PASS。B3 没 PASS 之前，V16 不进入 `latest` 发布。"
- **权衡 A 的结论**：保留不会污染 DOGFOOD-14D。DOGFOOD 是 12-21 才重置的，V16 早在重置前就已经在被测二进制里，基线本来就是"含 V16 的构建"。真正的污染风险来自 Phase B 期间被测二进制被替换（3.1-①）。

**裁决 2（真模型门禁）：反对现文案。**
- "按预算择机执行"等于无期限可跳过，实质架空了 `DEC-07`。
- 替代方案：**门禁绑定发布通道，不绑定版本号**。
  1. **RC（npm `next` 标签）**：必须通过全部确定性门禁，包括 typecheck、test、evals、两项自检（含 S12–S15 反事实哨兵）、三平台 CI、`staticPrefixSha256` 重新取证。真模型不阻断，但发布说明必须写"真模型门禁：未执行"。
  2. **晋升 `latest`**：必须先完成一次预先冻结判定规则的最小真模型 `four-cell --strict`。范围是 S12–S15、单模型、固定样本量和预算上限，判定规则沿用 OpenAI 5.2 的分层方案 B。不通过就不晋升，可以留在 `next`。
- 这样不会长期积压（安全能力可以通过 RC 先到用户手里），也守住了 `DEC-07`（`latest` 有真模型证据）。

**裁决 3（8 宿主）：有条件同意。**
- 从单人项目的长期安全和维护成本看，宿主越少越好，但现在立刻删代码也不划算。
- 修订文案："B3 定向审计 PASS → 8 宿主保留，冻结继续新增；B3 未在 RC 前 PASS → 新增的 4 个宿主（claude-code / gemini-cli / github-copilot / grok-build）在 RC 中降为'仅探测加提示'，审计后再开放。README 宿主矩阵分三档：实机签收（日期 + 宿主版本）、仅代码和单测覆盖、仅探测。"

**裁决 4（灾备）：有条件同意。**
- 对 RC 来说，"离线恢复手册"够用，但前提是**有实际演练记录**：用现有 4 仓备份，在隔离的 `HOME` 中恢复，然后用 `ac doctor`、`ac task list --all`、`ac memory lint` 比对。只写手册不演练不算数。
- `SECURITY.md` 和 README 必须明确写"没有 `ac restore`，恢复为手动流程"。
- B2 不提前为发版 Blocker：它需要维护锁和多进程语义，按第一轮裁决仍应由数据驱动排期。
- **trailer 修订文案**："Phase B 中每个经 `ac task done` 关闭的任务，对应提交必须带 `AgentCarry-Task` / `AgentCarry-Verify` trailer（成本几乎为零，可抵御再次丢库）；其他提交可选。"

**裁决 5（快照定位 + `PROC-01` 分级）：有条件同意。**
- 补两条可执行规则，避免再出现 `9fc129f..HEAD` 那样的审计断档：
  1. **必审路径清单**写入 `PROJECT_SUMMARY.md` 的 PROC-01 行：`src/adapters/host-native-mcp.ts`、`src/adapters/setup*.ts`、`src/adapters/*` 中的 hook 输出、`src/mcp/server.ts`、`src/core/db/` 的 Schema 变更、`src/core/verify/`、`src/security/`。
  2. **发版检查**：RC 发布说明必须附上 `git log <上次 PASS 提交>..<RC> -- <必审路径>` 的输出。非空且没有对应审计卡的，不得发 RC。
- 这样不需要新增工具，符合 NO-02 / DEC-06。

### §6.4 Phase A–D

- **A1：同意。**
- **A2：有条件同意。** 需要修正以下几处：
  1. `TASKS.md` 的 V16-M3/M4 打了 `[x]`，但新库中没有对应的 `done` 记录。应注明"验证证据在旧库中，已随设备丢失；完成状态仅由 Git 提交 `35b283e` / `1539312` 证明"。
  2. `AUDIT-2026-12-20-PRE-RELEASE` 要么在 AC 里建任务，要么从 `TASKS.md` 改为指向审计卡的指针。
  3. 4 个 P2 任务在 TASKS 中的标题已经改了，AC 里仍是旧标题，例如 `DOC-ONBOARD-01` 在 AC 中仍是"AC 新项目启动与文档同步规范化（PROC-02）"。
  4. `UPGRADE-REGRESSION-01` 把"4 仓备份"和"DOGFOOD 重置"算成"已完成"不准确，这两件事都不是升级回归的交付物。
  5. HANDOFF"最近验证"中 typecheck / 168 / 6 三项是在旧机上测的；新机上只有 GLM 跑过 `node --test`，没跑 typecheck，应标注"新机 UNVERIFIED"。
- **A3：有条件同意。**
  - 勾选项和提交出现在同一个提交里，属于自证，可以接受。
  - 但应把 `monitor-targets.json` 拆成单独提交，或在提交说明中写明。
  - 本地领先 1 个提交，未推送，与"不含 push"一致。
- **B1：同意。** 补充：断言应改为验证 `systemMessage` 包含"unbound"且 `hookSpecificOutput` 为 `undefined`，同时新增"无 manifest 时 `suppressOutput===true`"的负向用例。
- **B2：有条件同意。** 优先把扩展迁入 `evals/` 跟踪，而不是用 skip 绕过，因为它就是 dogfood 采集器。但**采集器的修改必须等第 5 节的隔离步骤完成后才能动**。
- **B3：同意。** 范围补上 `7e358dd`（dogfood harness），以及 XDG fail-closed 的产品行为。
- **B4：有条件同意。** "经演练"必须有演练记录，即命令、结果、比对项，写进 `docs/reviews/` 或手册附录。
- **B5：同意。**
- **B6：反对现文案中的门禁部分。** 按裁决 2 的修订改为"RC 走确定性门禁，`latest` 走真模型门禁"。
- **C1：有条件同意。** 按 `0f79879` 时点，`d14.mjs` 的 SHA-256 前缀是 `b636d90eafd76fc0`，应立刻写进 AC 交接。纳入仓库要等 01-04 验收之后，避免中途更换判定器。同时用人工 TTY 补上 `maxVerifyAttempts`（建议 2）。
- **C2 / C3 / D：同意。**

---

## 5. 关键落地冲突方案

### 5.1 Phase B 清债 vs `DOGFOOD-14D` 基线

**建议：先隔离，再并行修复，不分段。**

1. **隔离被测对象（Phase B 第一个改动之前完成，只动本机环境，不改仓库）**
   - 当前 `dist` 构建于 12-21 07:31，`0f79879` 没有改过代码，所以被测构建等同于 `1539312` 的代码树。
   - 把当前构建打包或复制到仓库外的固定目录，让 `~/.local/bin/ac` 指向那里。
   - 把 `evals/dogfood.mjs` 和 `.omp` 扩展也复制到固定位置，让包装器从固定位置 `import`。
   - 把版本、代码树摘要和 `d14.mjs` 的哈希记入 AC 交接。
   - **被测代码没有变化，所以基线连续，12-21 起的样本不需要分段。**
2. **Phase B 全部在独立的 git worktree 或分支中开发**（每个 worktree 有自己的 `dist`），主工作树不 build。
3. **被测对象 01-03 之前不切换。** 只有安全修复可以例外；如果切换，记录日期并分段统计。RC 可以照常发布到 npm `next`，发布不等于替换被测对象。
4. 01-04 `ac verify DOGFOOD-14D` 之后，再把 RC 换成被测对象，开始下一个观察周期。

**不选"边修边跑、按构建分段"的理由**：B1、B2、B4、B5 都是测试、CI 或文档改动，不影响产品行为；只有 B3 的审计修复可能改代码，而它本来就应该进 RC，而不是进基线。分段只会把单人 14 天本就不大的样本切得更碎。

### 5.2 版本号、候选构建隔离与发布说明

- **版本号：直接发 `1.6.0`（经过 `1.6.0-rc.N`），不再发 `1.5.0`。**
  - 理由：从语义化版本看，新增功能对应 minor 版本。内部里程碑名 V15 / V151 / V16 已经在交接、审计卡和提交信息中广泛使用，如果"v1.6 能力出现在 1.5.0 里"，会造成新的身份混乱。
  - 拆成 1.5 和 1.6 两个版本，需要在 `7e358dd` 之前切发布分支并反向移植 B1 / B2 的修复，回归工作量翻倍，单人项目不划算。
- **通道**：
  - `1.6.0-rc.1` 发到 npm `next`，满足确定性门禁加三平台 CI 即可。
  - `1.6.0` 晋升 `latest` 需要同时满足：真模型最小门禁 PASS、B3 PASS、`DOGFOOD-14D` 验收完成。
- **本地开发构建标识（可选）**：`--version` 追加 git 短 sha 和 dirty 标记。改之前先确认版本字符串不进入 `ac prime` 静态前缀，以免影响 DEC-06（**ASSUMPTION**，待查 `src/core/prime/compiler.ts`）。
- **发布说明切分**（33 个提交按里程碑归组，附 `git log v1.4.1..v1.6.0 --oneline` 全量清单）：
  - ① V15-M1/M2：评测底座、首次编辑前注入路径级 L2 规则。
  - ② v1.5.1：`ac backup` / `verify`、`setup` 无损合入与 `--uninstall`、8 宿主原生全局 MCP，注明审计状态和宿主分级。
  - ③ V16-M3/M4：记忆防腐烂、只读历史 CLI、MCP Standby。
  - ④ 治理与文档。
  - ⑤ **已知限制**：没有 `ac restore`（手动恢复见手册）、真模型门禁状态、宿主验证分级、TTY 不是强身份认证。

---

## 6. 最终推荐执行序列

| 序号 | 步骤名称 | 依赖 | 改动 / 审查范围 | 最小 DoD 与验证命令 | 是否需人工授权 / 独立审计 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | 锁定交叉复核终局，修正 `0f79879` 的漂移 | 四方本轮复核回收 | 审计卡第 7 节；`TASKS.md`（V16 证据注记、AUDIT 任务处理）；`HANDOFF.md`（"锁定"措辞）；AC 交接 | `git diff --stat` 只涉及文档；`ac doctor --json` 为 0/0/0 | 需要授权提交 |
| 2 | 隔离 Dogfood 被测对象和采集器 | 1（可并行） | 只动本机环境：固定目录安装、包装器改指向；不改仓库 | `command -v ac` 解析结果不在工作树内；采集器路径不在工作树内；AC 交接记录代码树摘要和 `d14.mjs` 哈希 | 需要人工操作 |
| 3 | 在 AC 中建立 Phase B 任务并配置策略 | 2 | AC SQLite：新建 B1–B6（或单任务拆子项）；P2 标题对齐；`DOGFOOD-14D` 设置 `maxVerifyAttempts` | `ac task list --all` 包含 Phase B 任务；`ac task show` 中 `acceptanceCommand`、`baselineGitHeadSha` 非空 | 需要人工 TTY |
| 4 | B1 + B2：自检、测试封闭、CI 接入 | 2、3 | 在独立 worktree 中改：`evals/agent-bench/self-test.mjs`、把 `.omp` 扩展迁入 `evals/`（只改仓内副本）、`test/v151-setup-auto-native.test.ts`、`ci.yml`、`package.json` | `node evals/agent-bench/self-test.mjs` 退出码 0；`git archive` 干净副本中 dogfood 自检 8/8；注入外部 `XDG_CONFIG_HOME` 后 19/19；`npm run typecheck && npm test && npm run evals` 全绿 | 需要授权提交 |
| 5 | B3：定向 `PROC-01` 审计 | 4 | `9fc129f..HEAD` 的必审路径，加上步骤 4 的改动和 V16 核心代码 | 独立原文入仓，结论绑定到具体提交；必审路径清单写入 PROC-01 | **需要独立审计** |
| 6 | 按审计结论处置宿主并修复问题 | 5 | 审计发现的问题；审计未 PASS 时，新增 4 宿主降为"仅探测加提示" | 回归测试全绿；审计复核 PASS | 需要授权提交；复核由独立审计完成 |
| 7 | B4 + B5：安全、恢复与文档对齐 | 5（可与 6 并行） | `SECURITY.md` 威胁模型；离线恢复手册及隔离 `HOME` 中的实际演练记录；三份专题文档加 `superseded`；双语 README / CAPABILITIES 宿主三档矩阵 | 演练记录包含恢复后 `ac doctor`、`ac task list --all`、`ac memory lint` 的比对结果；三份专题文档出现 `superseded` 标注 | 需要授权提交 |
| 8 | 发布 `1.6.0-rc.1` 到 npm `next` | 4、6、7 | 版本号、CHANGELOG（按 5.2 切分）、`staticPrefixSha256` 重新取证、推送 | 三平台 CI 全绿；RC 发布说明附上必审路径的 `git log` 及其审计卡；写明"真模型门禁：未执行" | 需要授权 push 和 publish |
| 9 | 真模型最小 `four-cell --strict` | 8 | 先冻结判定规则（分层方案 B）和预算上限，再执行 S12–S15 | 原始结果脱敏入仓；不通过则修复后发 `rc.N` | 需要授权外部预算 |
| 10 | DOGFOOD 验收并晋升 `latest` | 9 PASS；2027-01-04 | `ac verify DOGFOOD-14D`；npm dist-tag 晋升；之后再启动 C2（`ac restore` 等） | `ac task done DOGFOOD-14D`；`npm view` 显示 `latest` 为 1.6.0；提交带 trailer | 需要授权发布 |

---

**本轮未验证项**：
- 远端三平台 CI 状态（没有联网查询）。
- `staticPrefixSha256` 现值（没跑 `ac prime` / `ac stats`）。
- 新机上 `npm run typecheck` / `npm test` 的实跑结果（这两个命令会改写 `dist/`，按纪律没有运行）。
- 系统临时目录中的包装器重启后能否恢复（ASSUMPTION）。

*本报告由 Claude 以独立只读评审者身份生成，可原样归档至交叉复核卡第六节。*

---

## 七、四方交叉复核综合汇总与终局锁定方案（2026-12-21）

### 7.1 四方第二轮交叉复核新坐实的盲区与纠偏

本轮四方（DeepSeek / GLM / OpenAI / Claude）均在 `main@0f79879` 上完成了严格只读交叉复核，**全部 4 份报告均通过路径/用户名/凭据脱敏扫描（0 命中）**，并共同挖出了首轮四方均未完整覆盖的 **6 项高价值新盲区**：

| 编号 | 发现内容 | 提出方 | 磁盘/实测核验状态 | 影响与处置 |
| :--- | :--- | :--- | :--- | :--- |
| **X-01** | `evals/agent-bench/four-cell.mjs` 存在空转退化：旧版通过数为 0（双失败）、两侧缺构建摘要或 S12–S15 矩阵缺项时仍可能返回 exit 0 | OpenAI（纯内存实测） | **坐实**（`four-cell.mjs:349-395`） | 纳入 Phase B 验证底座加固：补轻量发布完整性检查，输出 `PASS / FAIL / INCONCLUSIVE`，`INCONCLUSIVE` 不得放行正式发版 |
| **X-02** | 重建后的 AC 新库中 4 项 P2 均 `acceptanceCommand=null`、`baselineGitHeadSha=null`，且仍为旧标题（含 `PROC-02`）；`TASKS.md:119` 的 `AUDIT-2026-12-20-PRE-RELEASE` 在 AC 中不存在 | 四方共同抓出 | **坐实**（`ac task show`） | Phase B 开工前由人工 TTY 补齐 AC 任务映射与验收策略，避免“Markdown 有任务、SQLite 无任务/无法 verify” |
| **X-03** | **Dogfood 与 `ac verify` 的双层工作树耦合**：全局 `ac` 经 `npm link` 指向本仓 `dist/cli/index.js`，同时 Dogfood 包装器直接从工作树 `import` `evals/dogfood.mjs`；`package.json:62-64` 的 `typecheck`/`test`/`evals` 都会先执行 `npm run build` | Claude + GLM | **坐实** | **Phase B 第 1 步（任何 build 之前）**：将 Dogfood 二进制与采集器隔离/钉住到仓库外固定目录，解除 `npm link` 自指循环与基线污染 |
| **X-04** | `README.md:106` 仍宣称 `never ... edits global host configs`，与已落地的 `ac setup --apply --global`（8 宿主）直接矛盾 | DeepSeek | **坐实**（`README.md:106`） | 纳入 Phase B5 文档对齐必改项，同步更新 `SECURITY.md` 与分级宿主矩阵 |
| **X-05** | `src/core/verify/policy.ts:502-548` 的 `isProtectedTestOrConfigPath` 对 `evals/**` 返回 `false`、仅对 `test/**` 返回 `true`；单纯把自检/验收脚本移入 `evals/` 不自动获得受保护路径保障 | OpenAI（纯函数实测） | **坐实** | 关键验收入口与负向哨兵优先放 `test/` 或精确加入受保护路径白名单，并考虑 Windows 平台守卫（GLM 指出 `self-test.mjs` 0 守卫、`dogfood-self-test.mjs` 含 `process.kill(-pid)`） |
| **X-06** | 异机新 clone 恢复 SQLite 不等于自动恢复原 `scopeId`（`scopeId` 绑定 clone/worktree/path/ref）；且 `staticPrefixSha256` 含 `verifiedL1Memories` 正文（换机重录 L1 会改前缀哈希，现为 `9daa8535...`） | OpenAI（X-03）+ DeepSeek | **坐实**（`compiler.ts:780-788`、`git-scope.ts:260-280`） | 离线恢复演练拆清：① 原作用域恢复；② 新 clone 校验备份 + 历史可读性 + 合法重建新作用域；并在发版前重取并归档 `staticPrefixSha256` |

此外，四方同步纠偏了首轮若干表述：
- **Claude / OpenAI 提醒**：`0f79879` 提前在 `HANDOFF.md` 与 AC 交接里写入“裁决锁定 / finalized”属于**治理状态跑在决策前面**；本轮终局须待用户明确确认下节分歧后再统一落盘与同步 AC。
- **统计校准**：`v1.4.1..HEAD` 现为 33 笔（全史 103 笔）；`src/**/*.ts` 严格超过 1,000 行的文件为 **12 个**（非 13 个）；仅改 `HANDOFF.md`/`PROJECT_INDEX.md` 的纯同步提交为 11/102（非 40%+）。
- **已由三方独立复现**：`self-test.mjs:1277` FAIL（DS/GLM/Claude 均实跑复现）、`dogfood-self-test` 依赖被 `.gitignore:24` 忽略的 `.omp/extensions/dogfood.js`（GLM/Claude 坐实）、外部 `XDG_CONFIG_HOME` 导致 `test/v151-setup-auto-native.test.ts` 16/19 失败（GLM/Claude 均实跑复现）。

---

### 7.2 四方高度收敛项（4/4 或 3/4 共识）

1. **禁止当前 `HEAD` 直接公开发版、进入功能冻结期（4/4 共识）**：不再堆叠新功能，聚焦清债、补审、隔离构建与发版收口。
2. **保留 `V16-M3/M4` 在 `main`，不回滚（4/4 共识）**：但必须由项目负责人正式补记**前向追认/解禁说明**（写清 `origin_why` / `trigger_cond` / 补审范围，不伪造 12-20 历史授权），并以 B3 定向 `PROC-01` 审计 PASS 作为进入正式版的前置门禁（高风险缺陷未清零则隔离或回退）。
3. **推翻首轮第 6 节“将真模型门禁永久降级为非阻断质量信号”的宽松写法（4/4 一致反对该条款）**：
   - 四方一致指出无约束的“按预算择机或降级”会实质架空 `DEC-07`。
   - **收敛方案（分层通道 + 完整性门禁）**：
     - **`RC`（如 `v1.6.0-rc.1`，本地固定安装或 npm `next`）**：由**全量确定性门禁 + 3-OS CI + B3 定向审计 + B4 安全文档与实跑离线恢复演练**放行，发布说明诚实标注真模型门禁状态；
     - **正式 `latest` 发版**：保留 **S12–S15 最小真模型 `four-cell --strict`** 门禁并补齐 X-01 完整性检查（16 次有效配对起步；若因预算短期确不可得，仅允许留在 RC 通道，或由用户以**一次性书面例外**记录 `origin_why` 与补跑期限，绝不作为永久降级政策）。
4. **灾备发版门槛：离线恢复手册 + 实跑演练 + 离机备份副本（4/4 共识）**：
   - 发版前**必须实跑**一次恢复演练（含原作用域恢复 + 新 clone 校验与重建，贴脱敏证据入手册）并完成一次 `~/.agentcarry/backups/` 离机拷贝；`ac restore`（B2）在手工流程验证安全前提下维持后置（若手工流程暴露不可靠环节再前移）。
5. **Phase B 必须先隔离 Dogfood 二进制与采集器（4/4 共识）**：在任何 Phase B 构建前，先解除 `~/.local/bin/ac` 的 `npm link` 及采集器对工作树的实时引用；Phase B 的验证与开发在独立 worktree 或不触碰钉住构建的环境下执行。
6. **`PROC-01` 风险分级与防断档机制（4/4 共识）**：将必审高风险路径清单（`host-native-mcp.ts`、`setup*.ts`、Hook `protocolOutput`、`mcp/server.ts`、Schema 迁移、`verify/`、`security/`、`write-gate.ts` 等）写入 `PROJECT_SUMMARY.md` 的 `PROC-01` 条目；每份审计卡头部绑定 `audited_range=<sha>..<sha>`，发版前核验 `git diff <last_audited>..HEAD -- <必审路径>` 为空或均已过审；高风险独立报告全文脱敏入 `docs/reviews/`。
7. **Git provenance trailer（4/4 折中收敛）**：不强制全仓所有普通提交、不改写历史回填；自 Phase B 起，**经 `ac task done` 关闭的关键修复/安全/发版任务提交强制附带 `AgentCarry-Task` / `AgentCarry-Verify` trailer**。

---

### 7.3 项目负责人终局拍板锁定（2026-12-21）

针对第二轮四方交叉复核的全部共识与 3 处细微意见分歧，项目负责人已明确拍板并锁定以下终局决策（修正并取代首轮第 6 节工作草案中的冲突条款）：

1. **下一正式版本号：`v1.5.0-rc.1 → v1.5.0`**（采纳 GLM 方案）：延续对外 `v1.5` 路线图序号，避免用户误解跳过 v1.5；发布说明按模块清晰交代 V15-M1/M2、v1.5.1 B-min 与 V16-M3/M4 全部内部里程碑合入 `v1.5.0`（Schema v8 零迁移、无破坏性变更）。
2. **真模型 `four-cell --strict` 门禁：双通道分层 + X-01 完整性检查**（采纳 4:0 一致意见，撤销首轮“永久降级为非阻断质量信号”条款）：
   - **`v1.5.0-rc.1`（`next` / 本地固定 RC）**：必须通过全量确定性门禁（`typecheck` / `test` / `evals` / 两项自检 + Windows 守卫）、3-OS CI、B3 定向 `PROC-01` 审计、B4 `SECURITY.md` 与**实跑离线恢复演练**；发布说明诚实标注真模型门禁状态。
   - **晋升 `v1.5.0`（`latest`）**：必须通过 **S12–S15 最小真模型 `four-cell --strict` 门禁（补齐 X-01 完整性检查：`PASS / FAIL / INCONCLUSIVE`，`INCONCLUSIVE` 不得放行）**；仅当外部模型预算在短期内确不可得时，允许项目负责人以**一次性书面例外**记录 `origin_why` 与补跑期限写入发布说明，绝不永久降级。
3. **V16-M3/M4 前向追认与补审**：保留已合入 `main` 的 `35b283e` / `1539312`，正式作**前向追认保留**（`origin_why`：两项代码已合入且 168 单测与 `ac memory lint` 可用，回滚震荡大于补审成本，不伪造 12-20 历史解禁证据；`trigger_cond`：进入 `v1.5.0-rc.1` 前必须通过 B3 定向 `PROC-01` 审计，出现未清零高风险缺陷则隔离或回退）。
4. **新增 4 个全局 MCP 宿主处置**：保留 8 宿主代码实现，全量纳入 B3 定向 `PROC-01` 审计；**未过审的单个宿主降级为“仅探测 + 手动提示”**，其余宿主不受影响；冻结继续扩充宿主；双语 `README` / `CAPABILITIES` 修正 `README.md:106` 并实行三档分级矩阵（实机签收含日期/宿主版本/AC 构建版本、仅代码与单测覆盖、仅探测）。
5. **Phase B 清债与 `DOGFOOD-14D` 窗口隔离**：**Phase B 任何构建之前，立刻将当前等价构建（`1539312` 代码树）与采集器（`evals/dogfood.mjs` + `.omp` 扩展）钉住到仓库外固定目录**，解除 `~/.local/bin/ac` 的 `npm link` 耦合，**保住 `2026-12-21..2027-01-03` 基线不断档**；Phase B 全部在独立 git worktree 开发与验证，待 `2027-01-04` 验收后再切换至 RC/正式版（并立即将 `d14.mjs` 摘要 `b636d90eafd76fc0` 写入交接）。
6. **灾备、快照与 `PROC-01` 纪律**：发版前必须完成**离机备份副本 + 原作用域恢复与新 clone 校验重建双场景实跑演练**，`ac restore`（B2）在手工流程验证安全前提下后置；`PROC-01` 必审高风险路径清单与 `audited_range` 规则写入 `PROJECT_SUMMARY.md`；Phase B 起经 `ac task done` 关闭的关键任务提交强制附带 `ac provenance trailer`。

---

### 7.4 最终锁定执行序列（8 步）

| 序号 | 步骤 | 依赖 | 核心产出与最小验收 | 授权 / 审计 |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **锁定终局文档 & 同步 AC 任务策略** | 本轮拍板完成 | ① 本次提交锁定本卡 §7、`PROJECT_SUMMARY.md`、`HANDOFF.md`、`TASKS.md` 与 `PROJECT_INDEX.md`；② 后续开工前由人工 TTY 在 AC 创建 Phase B 任务、对齐 4 项 P2 标题与可信 `acceptanceCommand`、为 `DOGFOOD-14D` 配置 `maxVerifyAttempts` | 本次文档提交已授权；AC 策略需人工 TTY |
| **2** | **隔离钉住 Dogfood 二进制与采集器 + 离机备份** | 1（任何 Phase B 构建前） | 解除 `~/.local/bin/ac` 的 `npm link` 改为仓外固定目录安装；Dogfood 包装器指向仓外固定采集器副本；记录 `dist` 摘要与 `d14.mjs` 哈希（`b636d90eafd76fc0`）；完成一次 `~/.agentcarry/backups/` 离机副本 | 需本机安装与离机备份授权 |
| **3** | **修复验证底座（B1 + B2 + X-01 + X-05）** | 2（独立 git worktree） | ① 对齐 `self-test.mjs:1277`（含 `systemMessage` + 新建无 manifest 负向夹具）；② 将 `.omp` 扩展迁入仓库跟踪并解耦 `dogfood-self-test` 洁净克隆失败；③ `test/v151-setup-auto-native.test.ts` 显式清理 `XDG_CONFIG_HOME`；④ `four-cell.mjs` 补完整性 `PASS/FAIL/INCONCLUSIVE` 检查；⑤ 两项自检接入 CI（带 Windows 守卫）与 `prepublishOnly`；⑥ 关键验收入口与哨兵纳入受保护路径覆盖 | 提交需授权；判定器与 Hook 改动并入步骤 4 复审 |
| **4** | **定向 `PROC-01` 独立双盲审计（B3）** | 3 | 覆盖 `9fc129f..HEAD` 全部高风险路径（`host-native-mcp.ts` 8 宿主、`setup*.ts`、`claude-code.ts`、`mcp/server.ts`、`write-gate.ts`、V16-M3/M4、步骤 3 改动）；原文脱敏入 `docs/reviews/` 并绑定 `audited_range`；未过审的单个宿主降级为仅探测+提示 | **必须用户人工派发独立双盲审计** |
| **5** | **安全文档、实跑离线恢复演练与文档对齐（B4 + B5）** | 4（可部分并行） | ① 更新 `SECURITY.md` 威胁模型（宿主 CLI 执行/全局写入/备份权限与同机边界/XDG fail-closed/MCP Standby/TTY≠强认证）；② 实跑原作用域恢复 + 新 clone 校验重建双场景演练，脱敏证据写入离线恢复手册；③ 三份专题文档加 `superseded` 标注；④ 修正 `README.md:106` 及双语 `README`/`CAPABILITIES`（三档分级宿主矩阵、测试数、XDG 说明、限制声明） | 恢复演练与提交需授权 |
| **6** | **切出 `v1.5.0-rc.1` 与 3-OS CI** | 3、4、5 | 同步 `package.json` / `package-lock.json` 为 `1.5.0-rc.1`，重取并归档 `staticPrefixSha256`，验证 `npm pack` 产物清单；推送并通过 3-OS CI 全绿；关键完成任务提交附带 `ac provenance trailer` | 推送 / RC 发布需明确授权 |
| **7** | **真模型最小 `four-cell --strict`（S12–S15）** | 6 | 冻结判定规则（分层零退化 + X-01 完整性）与预算上限，对 `v1.4.1`（当前 harness）vs `v1.5.0-rc.1` 执行 S12–S15 最小配对并脱敏归档；未过则修发 `rc.N`（预算确缺仅允许一次性书面例外，不永久降级） | 需外部模型预算授权 |
| **8** | **正式发版 `v1.5.0` + Dogfood 结案与后续 C2** | 7 PASS | 核对最终包与已验收 RC 内容一致，授权打 `v1.5.0` tag 与 `npm publish`（`latest`）；`DOGFOOD-14D` 于 `2027-01-04` 验收后切换至正式版；后续按数据推进 `ac restore`（B2）与热点模块拆分 | **发布必须单独明确授权** |
