# 外部前沿实践与论文候选池四方交叉终裁卡（C01–C22 + C23–C28）

- **日期**：2026-12-26
- **仓库基线**：`main@bb5f1ae`（`SCHEMA_VERSION === 10`；`main` 生产代码保持冻结至 `2027-01-04` `DOGFOOD-14D` 验收并切出 `v1.6.0`）
- **输入盲审任务卡**：`docs/reviews/2026-12-26-external-research-candidates-review-card.md`
- **裁决构成**：四方独立代码实证盲审交叉裁决（内部 3 视角剪枝 **B** + 三份零前置偏见的外部独立盲审 **R1 / R2 / R3**）；所有分歧、隐性缺陷及 `C23+` 新增项均经仓库磁盘 `file:line` 二次复核。
- **治理红线**：严守 `DEC-01..07`、`NO-01..06`、`PROC-01..02`、`v1.6.1` 零 Schema 迁移、Manifest 6 键不变、`staticPrefixSha256` 逐字节稳定、MCP 严格 `=== 7` 工具且 `tools/list < 6144B`、零新增生产依赖与零新增后台守护进程。

---

## 一、四方盲审独立抓出的 7 条磁盘硬核事实

1. **MCP Schema 硬预算量化锁死（R2/R3）**：`test/adapters-mcp.test.ts:141-143` 实测 7 工具 Schema 已占 **4520B / 6144B**（仅余 **1624B**，彻底否决 `C06` 常驻调用示例）；且 `:141` 断言 `tools.length <= 8` 松于 `DEC-06` 的严格 `7`（收为 `C26`）。
2. **MCP 交接缺并发保护 CAS（R1 `C23`）**：`src/core/db/handoff-repo.ts:174` 与 CLI 已支持 `expectedHandoffId`，但 `src/mcp/server.ts:798-823` 的 `carry_handoff_save` 遗漏该可选参数（收为 `C23`）。
3. **自仓 `.cursor/rules/agentcarry.mdc` 已与生成器漂移（R2 `C24`）**：`.cursor/rules/agentcarry.mdc:13` 仍为旧版长文案，而 `src/adapters/ecosystem-hosts.ts:82` 已引用共享精简常量 `AGENTS_MEMORY_BOUNDARY_RULE`，且仓库缺少自漂移 CI 测试（收为 `C25`，合并入 `C12`）。
4. **CLI/UI 只读输出净化缺口不止一处（R2+R3）**：`src/cli/commands/workflow-commands.ts:1540-1554`（`ac task show`）、`:289-294`（`ac handoff show`）、`src/cli/commands/memory-command.ts:262,322-337`（`ac memory list/show`）未做终端控制符/Bidi 净化；`src/ui/server.ts:620-635` 的 `/api/projects/:id` 仅对 `pendingApprovals` 做密钥脱敏，`tasks/memories/capsules/auditEvents` 原样返回（统一收为 `C24`）。
5. **`ac verify` 文本模式吞掉 `exit=0` 失败原因（R2）**：`src/cli/commands/workflow-commands.ts:601-618` 文本输出未打印 `mutatedDuringVerify` / `unexpectedDirtyProtectedPaths`，导致验证中途改树或受保护路径脏时出现无解释的 `Verification FAILED (exit=0)`。
6. **审批两条不可破坏的实现不变量（R1）**：
   - **`C01` 红线**：`src/core/db/approval-repo.ts:1297-1314` 批准时重算 `buildCanonicalApprovalDetails()` 并与持久化 `details_json` 精确比对，故 `C01` **只能改三端展示层分组，严禁改动持久化 `details_json` 格式**。
   - **`C02` 红线**：`approval_requests` 过期态为只读投影 `effectiveState`（`src/core/db/approval-repo.ts:180-197`），配额与复用必须按 `state = 'pending' AND expires_at > nowIso` 计算，且只读查询不得隐式写库。
7. **纠偏项（针对 R3 探针调用链）**：`src/core/verify/workflow.ts:935`（`ac task done`）与 `src/core/provenance/provenance.ts:269`（`ac provenance trailer`）经 `computeWorktreeContentSnapshot()` 触发 `probeRuntimeVersions()`，是因 `runtimeDigests` 参与 `src/core/verify/verifier.ts:525-535` 的 `contentTreeDigest` 计算——**不可拆分**（拆分会令 `task done` 永远报树摘要不匹配），仅需文档诚实披露（收为 `C28`）。

---

## 二、C01–C22 四方交叉终裁矩阵

> 缩写：`V161` = ADOPT_V161，`PART` = ADOPT_PARTIAL，`EVAL` = ADOPT_EVALS，`DONE` = ALREADY_DONE，`V17` = DEFER_V17，`CUT` = REJECT/CUT。

| ID | B | R1 | R2 | R3 | **最终裁决** | 裁决要点与磁盘实证边界 |
| :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| **C01** | V161 | V161 | V161 | V161 | **`ADOPT_V161`（全票）** | CLI / Dialog / UI 三端分离 `[BOUND EXECUTABLE EFFECT]` 与 `[UNTRUSTED AGENT SUMMARY]`，修正 `src/ui/html.ts:338-340` 文案指向；**严禁改持久化 `details_json`**。 |
| **C02** | V161 | V17 | PART | V161 | **`ADOPT_V161`（裁剪版）** | **保留**：同 `(project, scope, action, action_hash)` 有效未过期 pending 幂等复用 + 每项目有效 pending 硬上限（按 `expires_at > nowIso` 计）；**砍掉/延后**：硬性拒后冷却门禁（降级为同 `action_hash` 最近拒绝的只读提示，防误伤修正前提后的合法重提）。 |
| **C03** | DONE+微 | V161 | PART | PART | **`ADOPT_V161`（并入 `C24`）** | 统一覆盖 `task show`、`handoff show`、`memory list/show` 终端控制符净化、UI `/api/projects/:id` 脱敏与“历史/自述为数据非指令”提示；不改存储原文、不承诺模型级注入免疫。 |
| **C04** | DONE | EVAL | DONE | DONE | **`ALREADY_DONE`（+测试）** | 6 键白名单、14 探针白名单、`shell:false`、`ui/server.ts` 5 层门禁均已落地。仅在 `test/` 补只读命令零副作用契约测试，文档披露 `C28`。 |
| **C05** | V161 | V17 | V161 | V161 | **`ADOPT_V161`（MCP 合批）** | 为 7 工具补齐标准 `ToolAnnotations`（SDK 1.32.2 原生支持，~450–500B）；写工具按真实幂等/破坏语义声明，绝不替代服务端校验；随 `C06/C07/C23` 单次过 `PROC-01`。 |
| **C06** | PART | PART | PART | PART | **`ADOPT_V161`（砍示例）** | **4/4 一致砍掉 Schema 调用示例**（守 6144B 硬门与描述增量测试）。**仅保留**：歧义参数极简描述（`expected_revision`/`idempotency_key`/`status`/`tier`/`origin_why`/`extra_anchors`）+ 报错列允许键与下一步修复动作（0 常驻字节）。 |
| **C07** | V161 | V17 | PART | V161 | **`ADOPT_V161`（裁剪版）** | `carry_task_list` 剥离大体积 `verificationEvidenceJson`（留紧凑摘要字段）+ 可选 `limit` + 返回 `totalCount`/`truncated` 防静默截断；**砍掉** `response_format` 双形态。 |
| **C08** | CUT | PART | PART | PART | **`ADOPT_V161`（仅 CLI 行）** | **4/4 拒绝默认完整原始日志落盘**。**仅在** `src/cli/commands/workflow-commands.ts:601-618` 文本模式补输出 `mutatedDuringVerify` / `unexpectedDirtyProtectedPaths` 与 `--show-output` 提示（零 `verify/` 改动，不触 `PROC-01`）。 |
| **C09** | V161(选) | CUT | PART | V161 | **`DEFER_CALIBRATE`** | 不建 `task done` 新状态计数器；是否增加 1 行同快照 `attempts >= 2` CLI 提示，待 `2027-01-04` 统计审计日志重复失败率后定去留（极低则永久砍）。 |
| **C10** | CUT | PART | DONE | PART | **`ALREADY_DONE`（+2 句文档）** | 动态尾 Recovery Snapshot、PreCompact 静默契约与 `--lesson` 均已落地；拒绝改 Hook `protocolOutput` 及在引擎贴 `Safe-to-Replay` 过承诺标签。仅在 `SKILL.md`/`handoff save --help` 补记录失败路径/被否决方案建议。 |
| **C11** | CUT | CUT | V17 | PART | **`REJECT`** | `handoff show` 无 ID、`approvals` 已有 6 位短码、`wait` 严禁短码，仅剩低频 `memory show/history`，命名空间混淆风险大于收益。 |
| **C12** | PART | PART | PART | PART | **`ADOPT_V161`（仅消漂移）** | **4/4 砍掉 `SKILL.md` Level-3 拆分**（97 行且破坏 `setup.ts` 单文件安装）。**保留**：重生成 `.cursor/rules/agentcarry.mdc` + 共享桥接核心常量 + `test/` 自漂移守卫（不改 `setup*.ts` 安装模型）。 |
| **C13** | CUT | CUT | DONE | PART | **`ALREADY_DONE` / `CUT`** | `setup` 默认预览、`import/distill` 已有 `--dry-run`、`restore` 已有 `backup verify`+TTY+自动预备份；拒绝全写命令批量铺 `--dry-run`。 |
| **C14** | DONE | PART | DONE | PART | **`ALREADY_DONE`（砍四级固化）** | 9 类锚点/符号漂移与 4 级信任已实现；**4/4 否决“四级固化提醒”代码化**；`import`/`distill` 强制走 `proposed` + 人工审批并显示 `source`，不改 `write-gate.ts`。 |
| **C15** | EVAL | EVAL | EVAL | EVAL | **`ADOPT_EVALS`（全票）** | 基于现有 `--repeat` 补 `pass@k`/`pass^k`、环境/超时头元数据、区分 `infraErrorRate` 与 `failureRate`；**拒绝将 `<3pp` 形式化为退化豁免门（守 `DEC-07`）**。 |
| **C16** | EVAL | EVAL | EVAL | EVAL | **`ADOPT_EVALS`（保旧基线）** | 增 MCP 单工具 `isError`/摩擦统计、`--no-verify` 绕过探针、修复 `README.md`/`cli.mjs` 场景数漂移（11/8→15）、新建场景去评测味并标 `regression`/`capability`；**不改写/重命名既有 15 个冻结场景**。 |
| **C17** | EVAL | EVAL | EVAL | EVAL | **`ADOPT_EVALS`（零依赖）** | 仅在 `test/` 增零依赖固定种子 LCG 状态机序列属性测试 + `POISON_PATTERNS`/`PROTECTED_PATH_RES` 杀手用例守卫；**砍掉**运行时源码变异框架。 |
| **C18** | EVAL | EVAL | EVAL | EVAL | **`ADOPT_EVALS`（全票）** | 零 LLM 本地固定夹具冷暖启动 p50/p95 基准脚本 + `--compare <base.json>`，拆分 Git / 验收子进程 / AC 自身开销；作发布前可选门禁。 |
| **C19** | V17 | EVAL | PART | PART | **`ADOPT_PARTIAL`（门禁留 v1.7）** | **4/4 严禁放宽 `verifier.ts` `S`（skip-worktree）fail-closed 门禁**。`v1.6.1` 仅做：文档与报错明示限制、`anti-rot.ts` 将 `S` 未检出文件降为 `sparse_excluded` info、`test/` 补 sparse-checkout 行为矩阵；安全支持留 `v1.7+` 单过 `PROC-01`。 |
| **C20** | V161 | V17 | V161 | V161 | **`ADOPT_V161`** | `src/core/db/audit-repo.ts:62,83` 实锤无界 `SELECT *`。DB 查询层补可选 `--limit`/`--since-seq`/`--task` 窗口切片与稳定游标（默认向后兼容），零迁移、零 `PROC-01`。 |
| **C21** | EVAL | PART | PART | PART | **`ADOPT_EVALS`（+1 段文档）** | 拒绝把 AC 宣传成 OS 沙箱或强制固定 30–40% 交接阈值。仅补 `test/` 只读 repo + 独立可写 `AGENTCARRY_HOME`（含 Linux 可选 `bwrap`）兼容测试与 `SECURITY.md` 1 段边界澄清。 |
| **C22** | V17 | V17 | CUT/V17 | V17 | **`REJECT`(③) / `DEFER_V17`(①②)** | **4/4 永久否决 ③ 私有 UDS/常驻守护**（违背零后台服务与 `NO-02`）；**① FTS5**（破 v10 零迁移、中文分词风险）与 **② Pi Roam**（仍 Alpha）留 `v1.7+` 按实测评估。 |

---

## 三、外部盲审新增项（C23–C28）磁盘复核终裁

| 编号 | 来源 | 内容与源码依据 | 复核结果 | **终裁** | 是否触发 PROC-01 |
| :-: | :-: | :--- | :---: | :-: | :-: |
| **C23** | R1 `C23` | MCP `carry_handoff_save` 补可选 `expected_handoff_id` 并发保护（对齐 `handoff-repo.ts:174`） | 实锤 | **`ADOPT_V161`（并入 MCP 批）** | 是（同次 `server.ts` 审） |
| **C24** | R2 `C23` + R3 `C24` + R1 `C26` | CLI/UI 只读文本控制符净化统一（`task show`/`handoff show`/`memory list\|show` + UI `/api/projects/:id` 脱敏）+ 跨入口只读契约测试 | 实锤 | **`ADOPT_V161`（核心）** | 否 |
| **C25** | R2 `C24` | 重生成自仓漂移的 `.cursor/rules/agentcarry.mdc` + 仓内规则与生成器自漂移 CI 守卫 | 实锤 | **`ADOPT_V161`（并入 C12）** | 否 |
| **C26** | R2 `C25` + R1 `C24` | `test/adapters-mcp.test.ts:141` 收紧为 `=== 7` + 完整 `tools/list` 序列化字节与 Token 基线 | 实锤 | **`ADOPT_EVALS`（随 MCP 批）** | 否 |
| **C27** | R1 `C25` | 审批有效队列规模基准测试（验证 pending/expired/resolved 投影成本，不预设迁移/索引） | 实锤 | **`ADOPT_EVALS`** | 否 |
| **C28** | R3 `C23` | 文档披露 `verify_runtime_probes` 14 工具白名单及 `task done`/`provenance` 共享快照摘要口径 | 纠偏后实锤 | **`ADOPT_PARTIAL`（仅文档，严禁拆分）** | 否 |

---

## 四、`2027-01-04` 切出 `v1.6.0` 后的最小施工包（解冻后按实测校准一次性建单）

> **为什么不在 `2026-12-26` 提前写入 AC SQLite `ready` 队列**：`src/core/prime/compiler.ts:669` 会将所有 `ready` 任务注入 `ac prime` 动态尾，提前塞入未校准任务会污染 `DOGFOOD-14D` 期间的动态尾 Token 与会话焦点，且 `2027-01-04` 校准参数后仍需返工更新。因此先归档本终裁卡，待 `2027-01-04` `v1.6.0` 发版后与 Wave 1 Simplify 一并同步双写 `TASKS.md` 与 AC SQLite。

1. **包 1：并入既定 `APPROVAL-WAIT-01`（`v1.6.1`，零迁移）**
   - `C01`（三端展示分层，不改 `details_json`）+ `C02`（有效 pending 复用 + 项目有效上限 + 最近拒绝只读提示）+ `C24`（全入口只读净化与契约测试）。
2. **包 2：`V161-HYGIENE-01`（`v1.6.1`，仅 1 次 `src/mcp/server.ts` `PROC-01` 双盲审计）**
   - MCP 子包（守 `=== 7` 工具与 `< 6144B`）：`C23` + `C05` + `C06(裁剪)` + `C07(裁剪)` + `C26`；
   - 非 `PROC-01` 收口：`C08(仅 CLI 行)` + `C20(events 窗口切片)` + `C12/C25(消漂移与守卫)` + `C19(仅 anti-rot info 与文档)` + `C10/C21/C28(轻量文档)`；
   - 条件项：`C09`（由 `2027-01-04` 审计统计定去留）。
3. **包 3：`EVAL-HARDEN-01`（纯 `evals/` + `test/`，零 `src/` 变动，无 `PROC-01` 税）**
   - `C15` + `C16(裁剪保 15 旧场景)` + `C17(零依赖属性测试)` + `C18(本地 p50/p95)` + `C04/C19/C21/C27` 测试。
4. **明确延后 `v1.7+`**：`C19`（`sparse-checkout` 防篡改安全证明）、`C22①`（FTS5）、`C22②`（Pi Roam）。
5. **永久否决**：`C22③` 私有 UDS/常驻守护、`C08` 默认落原始日志、`C06` 常驻 Schema 示例、`C12` 拆 `SKILL.md`、`C13` 全量 `--dry-run`、`C14` 四级固化代码化、`C11` 普遍短前缀、`C10` 改 PreCompact 协议、`C15` `<3pp` 退化豁免。

---

## 五、`2027-01-04` 解冻前校准清单（结合 DOGFOOD 与本地 SQLite 审计统计）

1. **`C02` 有效 pending 硬上限（16 / 32 / 64）**：查 `approval_requests` 峰值与同 `action_hash` 重复率。
2. **`C09` 去留**：查 `audit_events` 同快照 `attempts >= 2` 占比（极低则永久砍）。
3. **`C20` `--limit` 默认值**：查 14 天后单 scope `audit_events` 行数，决定默认全量兼容或给切片提示。
4. **MCP 合并后精确 Schema 字节数**：确认 `C05 + C06(裁) + C07(裁) + C23` 序列化安全低于 `6144B`（目标 `<= 5500B`）。
5. **`v1.7` 需求阈值**：以本地大仓 p95 与记忆条数实测判断是否立项 `C18/C19/C22①`。
