# AgentCarry v1.6.1 `APPROVAL-WAIT-01` 双盲只读代码审计报告（评审 A）

`audited_range=0f18fda6d6366e702b7a8fbb835c697f04dad3fc..c84e6e79aa559afb43e927a3b6a1e19ee15205dc`

- **日期**：2026-12-27
- **派单卡**：`docs/reviews/2026-12-27-v161-approval-wait-audit-card.md`
- **需求依据**：`docs/reviews/2026-12-26-v161-approval-wait-01-implementation-task-card.md`、`PROJECT_SUMMARY.md` DEC-03/04/06/07、PROC-01
- **审计方式**：独立冷启动、只读；未参考任何其他评审结论；未修改项目、真实用户配置与任务状态；未执行 `ac verify`。所有复跑均在 `git archive` 导出的独立副本与临时用户目录中完成，主仓工作树与日用 `dist` 未被触碰。
- **被审提交**：`047ff9f`（feat：只读等待、UI 待批导航、MCP 交接 CAS、策略补盲）、`c84e6e7`（test：浅克隆下改用仓内旧版 SKILL 夹具）。`c84e6e7..HEAD` 仅派单卡自身，故工作树源码与被审版本逐字节一致，本报告行号可直接对应。

---

## 0. 结论

**PASS**（无阻断缺陷；附 1 项中等测试证据缺口、若干低级别 / 信息级跟进项）。

依据：

1. 范围内全部源码改动与实施卡 P01–P12 / N01–N12 契约一致（§3 逐项）。
2. 红线全部守住：`SCHEMA_VERSION === 10` 零迁移；`ALLOWED_MANIFEST_KEYS` 6 键不变；MCP 严格 7 工具、`tools/list` 4703 B / 6144 B；4 类同步高危动作非 TTY 继续拒绝且不入队；`ac approvals watch` / `ac ui --enable-approvals` 的 TTY 门禁未取消；零浏览器持久化凭证；未封死 `scripts/**`；`migrations.ts`、`manifest.ts`、`package.json`、`package-lock.json` 不在范围内。
3. 隔离副本（`c84e6e7`）实测：`tsc --noEmit` 通过；单测 **259/259**；evals **6/6**；门禁 **11/11 + 13/13**。
4. 另以 6 组独立探针补足仓内测试未覆盖的分支（N05 篡改 ×11、`--action-hash` 边界、MCP CAS ×9、Schema 体积、受保护路径边界 ×20、真实跨进程 wait/approve、`staticPrefixSha256` 双版本比对），全部符合预期且 fail-closed。
5. 未验证项见 §5（主要为 UI 真实浏览器交互与宿主行为声明）。

---

## 1. 范围与方法

| 项 | 值 |
| :-- | :-- |
| base | `0f18fda6d6366e702b7a8fbb835c697f04dad3fc` |
| head | `c84e6e79aa559afb43e927a3b6a1e19ee15205dc` |
| 祖先校验 | `git merge-base --is-ancestor` 通过 |
| 提交数 | 2 |
| 变更规模 | 23 文件，+1846 / −48 |

**方法**：先读全量 `git diff` 与需求卡，再逐条追踪新逻辑依赖的既有函数（`resolveBoundScope`、`mapApprovalRow` 只读投影、`appendEvent` 载荷、`openNodeSqliteAdapter` 只读模式、`replaceFileSafelyWithBackup` 备份/CAS 原语、`applySetup` 审批门禁、`handoff-repo` CAS 核心、`normalizeLineEndings`、`scanFieldsForSecrets`），最后在独立副本中复跑并做探针。结束时主仓 `git status` 干净，日用 `dist` 时间戳未变，临时副本与探针脚本均已清理。

---

## 2. 发现（按影响排序）

### F1【中 · 测试证据缺口，非代码缺陷】"另一进程审批 / 新进程恢复"均为进程内模拟

- **位置**：`test/v161-approval-wait-and-policy.test.ts:172-184`（P02：`ac approve` 在同一 Node 进程的 `watchSleep` 回调里同步执行）；`test/v161-approval-wait-and-policy.test.ts:263-418`（P03/P04：UI 服务与"重启会话"均在进程内，"restarted session" 只是一次新的 `runCli` 调用）。
- **预期 vs 实测**：实施卡 P02 明示"另一进程以人类 TTY 批准"，P04 明示"新进程在原绑定工作树凭同一 requestId 调用"。仓内证据只证明"每次轮询新建连接可见新提交"，未覆盖 OS 级跨进程语义（WAL 快照刷新、等待方跨休眠不持锁）。
- **独立探针**：进程 A = 真实 `node dist/cli/index.js approvals wait <id> --timeout-sec 15 --json`（真实时钟、默认 500 ms 轮询）；2 秒后进程 B = 独立 OS 进程，经 `script` 伪 TTY 运行真实 `ac approve <code>` 并回答 `y`。结果：B exit 0（"ticket consumed"），A 随后 exit 0、`waitOutcome:"completed"`、`effectiveState:"consumed"`、`execution:{kind:"task",entityId:"T-X",revision:1}`。**跨进程语义实测 PASS**。
- **建议**：补一条真实子进程用例（`spawn` 等待进程 + 第二进程经 `ac ui` HTTP 或辅助脚本批准），可标记为慢测。回归点：A 在 B 提交后 ≤1 个轮询周期返回 0，且 B 期间无 `SQLITE_BUSY`。

### F2【低 · 测试覆盖缺口】N05 仅覆盖"事件缺失"，11 个篡改校验分支无用例

- **位置**：测试 `test/v161-approval-wait-and-policy.test.ts:904-918` 仅把 `approval_requests.state` 改为 `consumed`；被测代码 `src/core/db/approval-repo.ts:1195-1245`（JSON 解析、`actionHash` 比对、`kind` 枚举、`entityId` 非空/无控制符/无密钥、`revision` 正安全整数）。
- **实测**：`audit_events` 为 append-only（UPDATE/DELETE 被触发器拒绝，DEC-03 既有防线），故以 INSERT 追加更新的 `approval.consumed` 事件模拟篡改：损坏 JSON、`actionHash` 不一致、`kind:"shell"`、`revision 0 / 1.5`、`entityId` 空白 / 含 ESC / 密钥样、`execution` 缺失 / 数组、载荷为数组 —— **11/11 均 exit 1 `APPROVAL_EXECUTION_UNVERIFIED`，从未返回 0**。
- **建议**：按上述方式补单测；这些分支对重放、重复消费、从备份恢复等场景有实际意义。

### F3【低 · 规格歧义】`--action-hash` 格式非法返回 exit 1 而非 exit 2，与空值返回 2 不一致

- **位置**：`src/cli/commands/approval-commands.ts:1105-1114`（`!ACTION_HASH_HEX_RE.test(...) || !== record.actionHash` → 1）；空串经 `approval-commands.ts:896-901` `rejectEmptyStringFlags` → 2。
- **实测**：`"abc"` / 63 位 hex / 正确值大写 → 1 `APPROVAL_HASH_MISMATCH`；`""` → 2。
- **影响**：均为非零 fail-closed，对 Agent 无实际差别。建议二选一：在帮助中明示"格式非法按 mismatch 处理"，或在参数阶段归一为 exit 2。

### F4【低 · 一致性】`ac approvals show` 文本模式不展示 `execution`，但仍执行了提取查询

- **位置**：`src/cli/commands/approval-commands.ts:771-786`。实施卡仅要求 `--json`，故非违约。建议文本模式补一行 `execution=task T-X rev=1`，便于人工排查 F2 场景。

### F5【信息 · 边缘语义】`expires_at` 不可解析时 `wait` 标为 `expired` / exit 5 而非 error / exit 1

- **位置**：`src/cli/commands/approval-commands.ts:1063-1067`。fail-closed，但把"行损坏"误标为"过期"；`expires_at` 由 AC 自身写入，需 DB 损坏才触发。可选改为 `APPROVAL_RECORD_CORRUPT` exit 1。

### F6【信息 · 范围界定】两项附带改动超出实施卡模块 A–D

- (a) MCP `carry_handoff_save.expected_handoff_id`：`src/mcp/server.ts:195-201,302,817-828,839-841`，仅暴露 `src/core/db/handoff-repo.ts:174-183` 既有核心 CAS。
- (b) 官方旧版 `SKILL.md` 原地备份升级：`src/adapters/setup.ts:706-724,800-823,1384-1398`。
- 两者均触及 PROC-01 高风险文件（`setup*.ts`、`mcp/server.ts`），本次已一并审计并实测通过（§3.4）。建议裁决时明确纳入本任务验收策略或单独记录。

### F7【信息 · 附带改动测试缺口】

- MCP CAS 测试 `test/v161-approval-wait-and-policy.test.ts:1096-1146` 仅覆盖 `none`（成功 / 冲突）与有效 ID；未覆盖缺省省略、过期 ID、非法格式、密钥样 ID；注释 "without clobbering" 未断言。核心层由 `test/handoff-cas.test.ts` 覆盖，但 `INVALID_MCP_ARGUMENT` 新分支无用例。探针结果见 §3.4，全部符合预期。
- SKILL 升级测试 `test/v161-approval-wait-and-policy.test.ts:1078` 仅断言 `backupDir` 为真值，未断言备份文件字节等于旧版 SKILL。备份原语为既有 `replaceFileSafelyWithBackup`（`src/adapters/setup-merge.ts:1255-1291`：先 `recordSetupBackupFile(expectedSnapshot.bytes)` 再按 dev/ino/sha CAS 替换），代码审阅可信；建议补内容断言。

### F8【信息 · 覆盖边界说明】

- **P09 UI**：服务端断言真实（HTTP `/api/projects`，含合成的 v8 旧库 → `0`；`listApprovalRequests` 对无表返回 `[]`，项目不被丢弃）；HTML 仅静态字符串断言（`test/v161-approval-wait-and-policy.test.ts:622-626`）。跳转、徽标动态更新、滚动、每项目 pill **无自动化 / 浏览器证据，仅代码审阅**。`localStorage` 检查未含 `cookie / sessionStorage / indexedDB`（已 grep 确认 `src/ui/html.ts` 均未使用；`el()` 走 `textContent`）。
- **P10/N08**：端到端仅 `vite.config.ts`，其余 4 类仅单元分类；共用同一分类函数 `isProtectedTestOrConfigPath`，可接受。
- **N11**：仓内仅验证确定性（`test/v161-approval-wait-and-policy.test.ts:747-749` 两次调用相等），未与基线比对。独立探针见 §3.5。
- **P07**：60 s 超时为注入时钟模拟（`test/v161-approval-wait-and-policy.test.ts:296-327`），非真实时间；真实休眠走既有 `sleepSyncMs`（`Atomics.wait`），跨进程探针覆盖了约 2 s 真实等待。

### F9【信息 · 性能】`runWaitFlow` 每次轮询重跑 `resolveBoundScope`（含 git 子进程）

- **位置**：`src/cli/commands/approval-commands.ts:1033`。`--interval-ms 100` 时每秒最多 10 次 git 调用。只读、功能正确；如成热点可缓存 git 上下文、仅复核轻量身份。

### F10【信息 · 文档一致性】

- CLI 帮助已写退出码与 "timeout ≠ cancellation"、SSH `-L`、ConPTY，但未写出"exit 0 后读 `execution` 再续跑 `ac verify`"这一闭环步骤（实施卡模块 A.3 要求 CLI 帮助与 SKILL 均写清；`skills/agentcarry/SKILL.md` 规则 3 已完整）。建议帮助补一行。
- `skills/agentcarry/SKILL.md` 规则 6 仍为长版措辞，与 `.cursor/rules/agentcarry.mdc` / AGENTS.md bridge 的短版不同；SKILL 规则 6 不在本次 diff，C25 守卫只覆盖 bridge 与 cursor 规则。无功能影响。

### F11【信息 · 误报边界】受保护路径

- `vite.config.ts.bak`、`docs/turbo.json`、`vendor/**/conftest.py`、`scripts/**/foo_test.go` 均判为受保护（保守，与既有 `eslint.config.[^/]+` 等模式一致）；`scripts/helper.mjs`、`scripts/build.sh`、`src/app.ts` 放行。`node_modules/**` 不进 git 脏 / 提交路径，无影响。

### F12【信息 · 既有行为，范围外】`ac approvals show <code>` 接受短码且不校验 `scopeId`

- 按 `projectId` 作用域（`src/core/db/approval-repo.ts:1136-1167`），本次未改；`wait` 已按卡拒绝短码并校验 `scopeId`。记录备查。

---

## 3. 逐项复核结果

### 3.1 审批回执与等待（模块 B）

| 项 | 结果 | 证据 |
| :-- | :-- | :-- |
| B1 回执 | ✓ | `src/cli/pending-approval.ts:33` 保留 `PENDING_HUMAN_APPROVAL (code=…, expires=…)` 前缀，追加 `[request_id=apr_… action_hash=…; wait read-only via …]`。既有 4 处正则（`test/v160-m1-approval-queue.test.ts:403` 以 `\.` 结尾仍匹配前缀）在全量 259/259 中未破。 |
| B2 只读提取 | ✓ | `src/core/db/approval-repo.ts:1175-1254`：仅查 `audit_events (project_id,'approval',request_id,'approval.consumed') ORDER BY seq DESC LIMIT 1`；校验 `actionHash === ticket.actionHash`、`kind ∈ {task,task_policy,memory}`、`entityId` 非空 ≤256 且 `sanitizeTerminalInline` 不变且无密钥、`revision` 正安全整数；任一失败返回 `null`。写入侧载荷 `{action, actionHash, resolvedVia, execution}`（`approval-repo.ts:1555-1563`）与读取校验一致。`show --json` 经 `publicView` → `redactApprovalRecordForRead` 脱敏（`approval-commands.ts:152-161`）。 |
| 短码拒绝 | ✓ | `FULL_APPROVAL_REQUEST_ID_RE` 前置校验（`approval-commands.ts:86`），N01 exit 2。 |
| 超时 / 间隔 | ✓ | `parsePositiveIntFlag`（`src/cli/shared.ts:384-395`）仅接受 `^\d+$` 且正安全整数；`1.5` / `1e1` / `0x10` / `" 5"` / 空 → 2；边界 1 / 60 / 100 / 5000 接受。 |
| `--action-hash` | ✓（见 F3） | 不一致 fail-closed exit 1，且在 consumed 判定之前检查。 |
| 作用域强绑定 | ✓ | `approval-commands.ts:1033-1042` 每轮重解析并比对 `projectId / scopeId / dbPath` 漂移；`approval-commands.ts:1055-1060` 校验 `record.projectId` 与 `scopeId`（`null` 放行，符合卡）。N04 跨项目 → `APPROVAL_NOT_FOUND`，跨 worktree → `APPROVAL_SCOPE_MISMATCH`（票据 `scopeId` 非空，`test/v161-approval-wait-and-policy.test.ts:806-836`）。 |
| 只读连接生命周期 | ✓ | 每轮 `openNodeSqliteAdapter(dbPath, { readOnly: true })` → 查询 → `finally db.close()`，休眠期间无连接（`approval-commands.ts:1045-1061`）；`readOnly` 路径不设 WAL / journal_mode（`src/core/db/node-sqlite-adapter.ts` 只读分支）；`resolveBoundScope` 只读不迁移（`src/core/scope/init.ts:640-`）；`runMigrations` 仅出现在写路径 `openWritableApprovalStore`（`approval-commands.ts:169`）。 |
| `effectiveState` 统一判断 | ✓ | `wait` / `show` / UI 均用只读投影 `mapApprovalRow`（`approval-repo.ts:180-183`），未读裸 `state` 列做判断。 |
| 退出码 0/1/2/3/4/5 | ✓ | `runWaitFlow`（`approval-commands.ts:1070-1118`）；截止时间 `min(startMs + timeout, expiresAt)`，已过期立即 5。P05 / P06 / P07 / N05 / N10 实测符合。 |
| N10 零写入 | ✓ | `state` 列保持 `pending`、`audit_events` 计数不变（`test/v161-approval-wait-and-policy.test.ts:497-518`）；结构上由 `readOnly: true` 保证。 |
| N06 短码碰撞 | ✓ | 提取按 `record.requestId` 精确查询，不经短码。 |
| N09 零明文 | ✓ | `safeEchoUntrustedArg`（`approval-commands.ts:177-182`）先密钥扫描再回显；DB 行含密钥时 `show --json` 无明文。 |
| P11 | ✓ | 批准后 `task done` 仍失败，需 claim → verify → done。 |
| N07 | ✓ | 4 类同步高危动作非 TTY 全部拒绝，票据数不变（`test/v161-approval-wait-and-policy.test.ts:946-1000`）；隔离 HOME 下未写出任何宿主目录。 |

### 3.2 本地 UI（模块 C）

- 服务端：`src/ui/server.ts:407-409` 只读聚合，`listApprovalRequests(projectId)` 缺省 `all: false`（SQL 过滤 `state='pending'`）再按 `effectiveState === "pending"` 过滤过期票；无表返回 `[]` → 旧库 0。✓
- 前端：`src/ui/html.ts:223-248` 总数 / 徽标 / 按钮；`html.ts:240-248` 循环跳到下一个待批项目并 `scrollToApprovals`；`html.ts:274` 每项目 pill。CSS `header .badge.warn` / `.pill.warn` / `button.approve` 均已定义；`el()` 走 `textContent`。未触碰 `sessionToken` / `approvalSecret`。交互层无自动化证据（F8）。

### 3.3 验证策略（模块 D）

- `src/core/verify/policy.ts:531-532,538-539` 四条正则覆盖五类（Go 测试、`conftest.py`、`vite.config.*`、`turbo|nx.json`），与卡逐字一致；无 `scripts/**` 规则。
- 调用链：`isProtectedTestOrConfigPath` ← `findUnexpectedDirtyProtectedPaths` ← `src/core/verify/verifier.ts:694/733/1125/1254`、`src/core/verify/workflow.ts:972`、`src/core/provenance/provenance.ts:280`；分类结果直接决定 `PROTECTED_PATH_DIRTY / COMMITTED` 是否 fail-closed。N08 端到端对 `vite.config.ts` 脏改与基线后提交均触发。

### 3.4 MCP、安装与文档

- **CAS 语义实测（stdio 真实 MCP 客户端）**：`"none"` 于空队列 → 成功；非法格式 / 129 字符 / 空串 → `INVALID_MCP_ARGUMENT`；随机陈旧 ID → `HANDOFF_CONFLICT` 且原 active 未被覆盖；有效 ID → 成功替换；已归档 ID → `HANDOFF_CONFLICT`；**省略 → 无 CAS 的既有行为**（归档旧 active）；密钥样 ID → `SECRET_DETECTED` 无明文。与 `skills/agentcarry/SKILL.md` §5 描述一致。
- **工具数 / 预算**：7 工具；`tools/list` JSON **4703 B**（预算 6144 B，余 1441 B）。`test/adapters-mcp.test.ts:141` 同步收紧为 `=== 7`。
- **SKILL 升级**：`LEGACY_BUNDLED_SKILL_SHA256S` 四个哈希按代码真实算法（`\r\n` → `\n` + `trim()`）与 `de01bc93` / `35e024c8` / `2a19fe8c` / `e6b4e179` 的 SKILL.md 全部匹配；夹具 `test/fixtures/agentcarry-skill-0f18fda.md` 与 `0f18fda:skills/agentcarry/SKILL.md` 逐字节一致、哈希 `e7cb…` 在集合内、CRLF 变体同哈希；v1.6.1 当前 SKILL 不在集合内（新装不会被误判为旧版）。应用路径：`inspectSetup` 产出 `ready_to_apply + expectedSnapshot` → `applySetup`（`setup.ts:2174-2192`）重跑 inspect 比对快照（`APPROVED_PLAN_MISMATCH`）→ `replaceFileSafelyWithBackup`（先备份后 CAS）→ 仍受 `skillWriteApproved` 门禁（`setup.ts:2270-2285`）；自定义内容保持 `manual_merge_required` 且文件不变。
- **文档**：README / README.zh-CN、CAPABILITIES 双语同步更新；`.cursor/rules/agentcarry.mdc` 与 `renderCursorRulesMdc()` 一致（C25）。

### 3.5 验证可重复性

- **独立副本实测（`c84e6e7`）**：`tsc --noEmit` 通过；`node --test` **259/259**；evals **6/6**（含 `CACHE_PREFIX_STABILITY`）；门禁 **11/11 + 13/13**。
- **浅克隆**：`c84e6e7` 将旧版 SKILL 改为仓内夹具，不再依赖 `git show`；专项文件其余输入（临时 git 仓、合成 v8 库）均运行时生成，浅克隆可用。
- **`staticPrefixSha256` 基线比对**：分别构建 `0f18fda` 与 `c84e6e7` 二进制，对同一仓库内容计算，四组结果均为 `30eeeb05…`，**逐字节一致**。
- `SCHEMA_VERSION === 10`、`ALLOWED_MANIFEST_KEYS` 6 键、依赖清单未变（N12 零新增原生依赖 / 常驻进程；`wait` 不监听端口）。

---

## 4. 已执行的检查清单

1. 范围 / 祖先 / 差集核验；工作树与被审版本一致性。
2. 全量 diff 逐文件精读 + 依赖函数追踪（`resolveBoundScope`、`mapApprovalRow`、`openNodeSqliteAdapter`、`appendEvent`、`replaceFileSafelyWithBackup`、`applySetup` 门禁、`handoff-repo` CAS、`normalizeLineEndings`、`scanFieldsForSecrets`）。
3. 隔离副本：build / typecheck / 259 单测 / evals / 门禁。
4. 探针：N05 篡改 ×11；`--action-hash` ×5 + 数值边界 ×11；`show` 文本路径；MCP CAS ×9 + Schema 体积；受保护路径边界 ×20；真实跨进程 wait / approve；`staticPrefixSha256` 双版本比对；旧版 SKILL 四哈希与夹具校验。
5. 收尾：主仓 `git status` 干净；日用 `dist` 未变；临时副本与探针脚本已删除。

---

## 5. 未验证项（UNVERIFIED）

- UI 跳转 / 徽标 / 滚动的**真实浏览器交互**（无自动化，仅代码审阅；静态 HTML 与服务端 API 已实测）。
- **Windows ConPTY、SSH `-L` 转发**等宿主行为（文档声明，本机无法实测）。
- 真实 **60 秒**超时路径（测试为注入时钟；探针只覆盖约 2 s 真实等待）。
- `ac doctor --strict`、`ac verify`（派单卡禁止执行）。

---

## 6. 未决问题与新增建议

**未决（需负责人裁决）**

- Q1 附带改动（MCP CAS、SKILL 升级）是否纳入 `APPROVAL-WAIT-01` 验收策略，或拆分记录（F6）。
- Q2 `--action-hash` 格式非法的退出码归属（F3）。
- Q3 是否接受 P02 / P03 / P04 进程内模拟作为发版证据，或要求补真实子进程用例后再签收（F1）。

**新增建议（不阻断）**

- 补测：N05 篡改分支、MCP `INVALID_MCP_ARGUMENT` / 过期 ID、备份文件内容断言（F2 / F7）。
- CLI 帮助补"exit 0 → 读 `execution` → 续跑 `ac verify`"一行（F10）。
- `wait` 文本 / `show` 文本模式输出 `execution` 摘要（F4）。
- 轮询内缓存 git 上下文以降低 `resolveBoundScope` 开销（F9）。
