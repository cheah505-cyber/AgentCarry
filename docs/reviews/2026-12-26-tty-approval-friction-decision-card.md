# 跨模型独立审查决策卡：消除手动 TTY 审批摩擦（`APPROVAL-WAIT-01`）

- **日期**：2026-12-26
- **状态**：`DECIDED`（经两份独立外部只读审查收敛并由项目负责人拍板）
- **基线**：`main@de01bc9`（`package.json=1.5.0`，`SCHEMA_VERSION=10`，`v1.6.0` M1–M5 全绿）
- **关联文档**：
  - 中立策划书：`docs/reviews/2026-12-26-tty-approval-friction-proposal.md`
  - 多视角审查提示词：`docs/reviews/2026-12-26-tty-approval-friction-review-prompt.md`

---

## 一、最终裁决（冻结 `v1.6.0` + `v1.6.1` 零迁移闭环 + `v1.6.2` 数据门控备选）

1. **冻结 `v1.6.0`（不动 Schema 与授权模型）**：保持 `SCHEMA_VERSION === 10` 与现有 M1–M5 行为不变，避免污染 `DOGFOOD-14D`（`2026-12-21..2027-01-03`）观察基线；同步记录每任务人工介入与中转摩擦数据。
2. **`v1.6.1` 必做主线（`APPROVAL-WAIT-01`，严格零迁移）**：
   - **`S0` 文档纠偏**：明确 `ac ui --enable-approvals` **已是跨项目聚合审批台**（`src/ui/server.ts:709,936-956`），补充 SSH `-L 47890:127.0.0.1:47890` 端口转发、Windows ConPTY 推荐走 `ac ui`、`watch` 单项目定位及排队/超时/恢复说明。
   - **`S6-Receipt` + 独立只读等待 `ac approvals wait <requestId> --timeout-sec <n> [--json]`**：
     - 保持现有写命令非交互行为不变（入队后非零退出，永不隐式授予权限）；补齐结构化机器关联回执（完整 `requestId`、`actionHash`、有效状态）；
     - 新增只读等待命令 `ac approvals wait`：默认短超时 `20s`（硬上限 `60s` 且不超过剩余票据 TTL），只读轮询（不持写锁、不写伪事件、不重发原写命令），从消费审计事件中提取最小业务结果（`kind`/`entityId`/`revision`）；
     - 确定性退出码契约：`0` 已消费并取得业务结果 / `1` 查询或绑定失败 / `2` 参数错误 / `3` 等待超时（明示票据仍 pending，超时 ≠ 撤销） / `4` 已拒绝 / `5` 已过期。
   - **`ac ui` 多项目待批导航微调**：在既有跨项目架构上强化总待批计数与快速定位，不引入任何浏览器持久化凭证。
   - **受保护路径补盲（`src/core/verify/policy.ts`）**：纯收紧补齐高确定性测试/构建配置（如 `*_test.go`、根 `conftest.py`、`vite.config.*`、`turbo.json`、`nx.json`），**不粗暴封死 `scripts/**`** 以防误伤日常业务脚本。
3. **`v1.6.2` 数据门控备选（`S6-Recall`，当前不立项实施）**：
   - 若 `v1.6.1` 实测 1–2 周后，“虽免短码中转，但同仓库反复点击同一标准验收命令仍为主要痛点”，再按 `PROC-01` 独立安全审计立项评估“近期已批命令召回”（≤30d、同 `project_id+scope_id`、逐字节精确匹配、`allowedProtectedPaths=[]`、`actorType` 保持 `cli_unverified` 并同事务审计引用原批准）。

---

## 二、双独立审查核心事实纠偏与共识汇总

| 议题 | 源码实证与共识结论 |
| :--- | :--- |
| **`ac ui` 作用域纠偏** | `src/ui/server.ts:709,936-956` 已实现 `/api/projects` 多项目聚合与按 `projectId` 审批；“单项目孤立”仅存在于 `ac approvals watch`。 |
| **`S2b` 无 TTY 弹窗守护的 Must-Fix 缺陷** | `src/cli/approval-dialog.ts:59-78` 按 `PATH` 首匹配解析 `zenity` 且 `statSync` 跟随软链、无身份固定；`src/cli/commands/approval-commands.ts:487-490` 的 TTY 门禁是目前阻止非交互 Agent 借假 `zenity` 自批的承重墙。且跨 3-OS 服务管理（`systemd`/`launchd`/Windows 登录任务）维护面过重。 |
| **`S1` 显式预设表（v11）** | `src/core/backup/restore.ts:729-732` 对 `> SCHEMA_VERSION` 抛 `RESTORE_SCHEMA_TOO_NEW`，且 `approval_requests.action` / `audit_events.entity_type` 带固定 `CHECK` 约束；同时 `src/core/db/task-repo.ts:173-190,1043-1046` 强制仓储层 `human` 校验。不进 `v1.6.x`。 |
| **`Q3` 受保护路径现网盲区** | `src/core/verify/policy.ts:507-552` 漏掉 `*_test.go`、根 `conftest.py`、`vite.config.ts`、`turbo.json`/`nx.json`；指纹闭包只防验收后篡改，不防验收前修改未受保护配置稀释测试语义。 |
| **`Q6` 4 类同步高危动作** | `task.verify.allow_dirty_protected_paths`、`setup.apply.global`、`setup.uninstall.global`、`restore.force` 全部维持同步 TTY，不入异步队列。 |

---

## 三、明确否决项（Don't）

- **否决 `S3`（OS 原生鉴权 / 硬件签名）**：破坏 Node 24 零原生编译依赖分发，Polkit/Touch ID 短提示存在盲签风险，未设 `-c` 的 SSH key 反致安全退化，且超出当前单人本地护栏定位。
- **否决 `S4`（WebAuthn / 长效浏览器持久配对）**：`src/ui/server.ts:150` 含 `script-src 'unsafe-inline'`，持久化授权会放大 XSS 风险，自研 CBOR/COSE 复杂度过高；保持现行进程级 out-of-band secret 轮换。
- **否决 `S5`（MCP Elicitation / IDE 原生直接授权）**：触犯 `DEC-06` MCP 7 工具上限，且跨宿主无法保证人类独占确认，宿主退化即击穿 `DEC-04`。
- **否决 `S2b`（无控制终端 TTY 的后台审批守护进程）** 与 **默认继承免审验收政策（`Q2-2a`）**。

---

## 四、`APPROVAL-WAIT-01`（`v1.6.1`）最小可复现验收标准（DoD）

1. **架构与兼容硬断言**：`SCHEMA_VERSION === 10`；`APPROVAL_ACTIONS` 保持 10 项（4 类同步高危动作不入队）；`ALLOWED_MANIFEST_KEYS` 保持 6 键；`ac prime` `staticPrefixSha256` 逐字节不变；MCP 严格 7 工具；零新增常驻服务/监听端口/原生依赖。
2. **正面与红队回归**：
   - `ac approvals wait <requestId> --timeout-sec <n> --json` 完整覆盖 `0`（已消费并返回实体 ID/revision）、`1`（异常/绑定不匹配）、`2`（参数错）、`3`（超时仍 pending 且不撤销）、`4`（已拒绝）、`5`（已过期）全部路径；
   - 跨项目/跨 worktree 绑定变化 fail-closed、历史同短码不混淆（按完整 `requestId` + `actionHash` 关联）、等待与查询严格只读零写入、并发多通道审批最多执行一次、绝不重发原写命令；
   - 加宽后的 `PROTECTED_PATH_RES` 确定性拦截 `*_test.go` / 根 `conftest.py` / `vite.config.*` / `turbo.json` / `nx.json` 未授权修改且零误伤现有测试与正常 `scripts/` 文件；
   - 3-OS CI、全量单测与 `evals` 全绿。
