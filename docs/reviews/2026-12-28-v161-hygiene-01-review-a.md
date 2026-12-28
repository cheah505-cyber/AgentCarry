audited_range=5d5cc216e7a74e68e84b8867d370f348edc4823e..11f7c78c15b75f7c239f2213048ba20cae819011

# V161-HYGIENE-01 PROC-01 独立冷启动只读复核报告

| 项 | 值 |
| :--- | :--- |
| 复核日期 | 2026-12-28 |
| 派单卡 | `docs/reviews/2026-12-28-v161-hygiene-01-audit-card.md`（提交 `8b02e21`，不计入被审代码） |
| 被审范围 | Wave A `377aed5` + Wave B `11f7c78`，基线 `5d5cc21` |
| 复核方式 | 独立冷启动、严格只读；构建/测试/探针均在 `/tmp` 隔离副本（`git clone --no-hardlinks` + 独立 `HOME`/`TMPDIR`/`AGENTCARRY_HOME` + `AC_DOGFOOD=0`）执行并已清理 |
| 规范依据 | `PROJECT_SUMMARY.md` DEC-03/04/06/07、NO-01..06、PROC-01；派单卡 §复核内容 1–5 |

## 结论：**PASS**

（附 1 项 P1 发版前必修；全部发现均为文档/UX 缺陷，无代码红线突破）

**核心依据**：
- 范围核对全部通过：祖先关系成立、恰 2 个提交、派单卡 7 个关键文件 blob 指纹与 `11f7c78` 逐字节一致。
- 全部硬红线实测成立：MCP 严格 7 工具；`tools/list` 5161B（< 5500B 目标、< 6144B 硬门；较基线 4703B 增量 458B ≤ 797B 预算）；Schema v10 零迁移；`src/core/scope/` 零改动（零 `project.toml` 新键）；`staticPrefixSha256` 与估算器解耦；`src/core/verify/`、`security/`、`hooks/`、`write-gate.ts` 在范围内零改动；`buildCanonicalApprovalDetails` 与 `details_json` 持久化路径未改。
- 隔离副本全量测试 268/268 通过；既有 3 个测试的改动为估算器校准后的合法适配（放大样本保持超限语义 + 新增断言），无弱化。
- 唯一 P1 是本范围新增的 SECURITY.md C28 文案与代码白名单不符，属一行级修正；按 PROC-01"后续高风险差异不继承旧 PASS"的反面，文档修正不构成高风险差异、不重触发审计。

---

## 发现清单（按严重度）

### P1

#### P1-1 SECURITY.md C28 运行时探针白名单与代码事实不符（本范围引入）

- **位置**：`SECURITY.md:74`（11f7c78） vs `src/core/scope/manifest.ts` `ALLOWED_VERIFY_RUNTIME_PROBES`
- **预期**：文档列出的 14 工具 = 代码允许集
- **实测**：
  - 文档列出 `pytest`，代码**不含** `pytest`（`manifest.ts:178-181` 会拒绝并报 `Unsupported verify_runtime_probes entry "pytest"`；`pytest` 在 src 中仅出现为 `policy.ts:519` 的 `pytest.ini` 路径项）
  - 代码含 `deno`，文档**未列**
  - 14 个数量一致但集合不同；基线 5d5cc21 无 C28 文案，确为本范围新增
- **影响**：用户按 SECURITY.md 配置 `pytest` 探针会校验失败；真实信任边界被误述（既多承诺又漏披露）。
- **修复**：将 SECURITY.md 列表改为与 `ALLOWED_VERIFY_RUNTIME_PROBES` 完全一致（`node, npm, pnpm, yarn, bun, deno, python, python3, uv, go, rustc, cargo, ruby, java`）。
- **回归**：新增测试，从 SECURITY.md 提取反引号工具名与代码 Set 做集合相等断言，防止再次漂移。

### P2

#### P2-1 `ac events` 文本模式续页提示丢失 `--task` 过滤器

- **位置**：`src/cli/commands/history-command.ts:131-135`
- **预期**：续页提示保留全部过滤条件
- **实测**（CLI）：`ac events --task T1 --limit 1` 输出 `... more events available; continue with: ac events --since-seq 3 --limit 1`——**无 `--task T1`**。用户照提示执行会得到全量任务事件，语义漂移。
- **修复**：`task` 已设置时在提示中追加 `--task <id>`。
- **回归**：文本模式 `--task T1 --limit 1` 断言提示含 `--task T1`（当前 C20 测试仅覆盖 `--json` 模式，故未捕获）。

#### P2-2 `ac handoff save` 未知旗标回显：全小写字母数字/连字符 ≤32 字符的密钥样式旗标名会被透出

- **位置**：`src/cli/commands/workflow-commands.ts:337-341`
- **预期**（派单卡）："严格小写白名单 + 密钥扫描防秘密回显"
- **实测**（CLI，隔离副本）：

| 输入 | 结果 |
| :--- | :--- |
| `--deadbeefdeadbeefdeadbeefdeadbeef`（32 位 hex，常见 API key 形态） | **回显** `unknown option "--deadbeef…"` |
| `--token-abc123def456ghi789` | **回显** |
| `--sk-abc123…` | 被 `scanFieldsForSecrets` 兜底，泛化 ✓ |
| `--api-key=sk-live-…` | Node 仅报 `'--api-key'`，**值不回显** ✓ |
| 位置参数 / 缺值 / 大写或下划线旗标（`--SecretKeyABC`、`--ghp_…`） | 均泛化 ✓ |

- **根因**：正则 `/--[a-z][a-z0-9-]{0,31}/` 放行纯小写字母数字串；`scanFieldsForSecrets` 仅识别已知前缀（`sk-`、`xoxb-`、`ghp_` 等），无熵检测。残留面是"把密钥误敲成旗标名"的低概率路径；**值本身始终安全**（Node `parseArgs` 报错只含旗标名）。
- **修复**：仅当提取的旗标与已知选项编辑距离 ≤ 2 时回显（提示的本意就是纠错），否则泛化。
- **回归**：`--deadbeef…`、`--token-…` 断言泛化消息。当前测试的"secret"用例（`ghp_` 含下划线与大写）只验证了正则拒绝，第二层扫描从未被正向覆盖。

### Low

| 编号 | 位置 | 内容 | 建议 |
| :--- | :--- | :--- | :--- |
| L-1 | `src/core/db/approval-repo.ts:1050-1063` | C02 复用忽略调用方 `ttlMs`：实测 t+250s 以 15min TTL 重提，仍返回仅剩 50s 的原票。人类可见剩余时间，非正确性问题。 | 复用提示中附剩余时长，或复用时延长 `expires_at`（受 `MAX_APPROVAL_TTL_MS` 封顶）。 |
| L-2 | `src/core/db/approval-repo.ts:1032-1038` | `scope_id IS NULL` 复用分支不可达：全部 10 个 `APPROVAL_ACTIONS` 均要求非空 scope（`approval-repo.ts:543/560/591`），实测创建被拒。属防御性死代码，无测试。 | 若未来放开项目级审批需补测；可在注释标注"当前不可达"。 |
| L-3 | `TASKS.md:123` | DoD 文本仍写"中文 `1.8 tokens/字`"，代码与派单卡已是 1.2。 | 同步 TASKS.md 文本。 |
| L-4 | `src/core/memory/anti-rot.ts:184-209` | `SPARSE_EXCLUDED` 由手动 `git update-index --skip-worktree` 即可触发（测试 C19 本身即用此方式）：同 UID 者翻一个索引位即可把 `STALE_ANCHOR` error 降为 info。在 DEC-04"治理非 OS 沙箱"模型内，`verifier.ts` fail-closed 未动，可接受。 | 如需收紧可同时要求 `core.sparseCheckout=true`。 |
| L-5 | `src/cli/commands/history-command.ts:110` | `ac events --jsonl --limit N` 无截断信号，仅 `--json` 带 `hasMore`/`nextSinceSeq`。 | JSONL 消费者需按条数判断；或在末行输出元数据行。 |
| L-6 | `src/cli/pending-approval.ts:116-123` | 每次入队以 `{all:true}` 全表加载后 JS 过滤计算 `priorRejectedCount`，随项目历史 O(n) 增长。 | 改为按 `action_hash + state='rejected'` 的 COUNT 查询。 |
| L-7 | `src/core/db/store-helpers.ts` / `handoff-repo.ts:79-91` | 估算器边界观察：en dash U+2013 维持 1.8 而 em dash U+2014 为 1.2；平假名/谚文维持 1.8；超限报错 `breakdown` 之和（540）与 `estimated`（541）差 1（分隔符 ASCII）。 | 校准选择/外观问题，可不处理。 |

---

## 逐维度核查记录（对照派单卡 §复核内容）

### 1. MCP 边界与预算（C05/C06/C07）——通过

- 工具总数严格 `=== 7`；`tools/list` 序列化 5161B（完整 JSON-RPC 信封 5205B）；基线 4703B，增量 458B。
- `ToolAnnotations`：`carry_prime`/`carry_handoff_show`/`carry_task_list` 为 `readOnlyHint:true`；四个写工具 `readOnlyHint:false / destructiveHint:false / idempotentHint:false / openWorldHint:false`。`carry_prime` 经 `compiler.ts:1327/1730` 以 `readOnly: true` 打开 SQLite，声明属实；写工具为 append-only 事件日志（旧交接归档不删除），`destructiveHint:false` 合理。
- 服务端校验为唯一门禁（SDK 不预校验 `inputSchema`），实测 `limit` 0 / 501 / `"2"` / 1.5 / -1 均返回 `INVALID_MCP_ARGUMENT`，不存在"注解误导宿主绕过校验"。
- `UNKNOWN_MCP_ARGUMENT`：`mcp/server.ts:448-456` 消息仅含静态 `toolName`（第 424 行已校验在 `TOOL_ALLOWED_KEYS` 内）与静态白名单，零用户输入回显；外层 `mcpError` 再经 `sanitizeSafeErrorMessage`。
- `carry_task_list`：`verificationEvidenceJson` 经解构剥离，替换为 `hasVerificationEvidence` + `verificationSummary`（`passed`/`exitCode`/`verifiedAt`/`contentTreeDigestPrefix`/`attempts`，损坏 JSON → `{corrupt:true}`）；`limit (1..500)`、`totalCount`（过滤后总数）、`truncated` 边界正确；`--json` 输出键为增量添加，向后兼容。

### 2. 审批分层、复用与队列上限（C01/C02）——通过

- C01 仅改 `approval-commands.ts:153-155`、`approval-dialog.ts:129-131`、`html.ts:373-377/397-399/579-582` 三端展示顺序（`[BOUND EXECUTABLE EFFECT]` 在前、`[UNTRUSTED AGENT SUMMARY]` 在后）；`details_json` 生成（`approval-repo.ts:1005-1012` → `stableJson(canonicalDetails)`）与 `buildCanonicalApprovalDetails`（`:737`）未改。Dialog 文本在 `approval-dialog.ts:139` 对全部行统一 `escapeVisibleControlChars`。
- C02 复用查询 `state='pending' AND expires_at > ?`，含 `scope_id IS NULL` 分支（不可达，见 L-2）；队列计数 `WHERE project_id = ? AND state='pending' AND expires_at > ?` 为项目级、上限 `MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT = 32` → `APPROVAL_QUEUE_FULL`。两者均位于 `approval-repo.ts:937` 的 `db.transaction` 内，无 TOCTOU。
- 复用检查位于密钥门禁（`:948-983`）与 `validateApprovalPayloadForAction` 之后，无法借匹配既有哈希绕过密钥扫描；`summary`/`details` 不参与 `action_hash`，复用时人类看到首次绑定的原始摘要。
- 实测：满 32 后重复请求仍复用、第 33 个不同请求 `APPROVAL_QUEUE_FULL`、拒绝一个后新请求可入队、过期后新请求可入队；拒后重提不阻断，仅输出 `prior request(s) ... were rejected` 只读提示。

### 3. Token 估算校准与交接报错（A+B）——通过

- `estimateBilingualTokens` 改为整数二十分之一定点算术（5 / 24 / 36），`Math.ceil(twentieths / 20)`，无 IEEE-754 累加漂移。
- 区间边界实测：CJK 统一表意文字 0x4e00–0x9fff、扩展 A 0x3400–0x4dbf、CJK 符号标点 0x3000–0x303f、全角 0xff01–0xff60、`—‘’“”…·` 为 1.2；Bidi（U+202E/200E/202C）、Emoji、假名、谚文、扩展 B（U+20000）维持 1.8；ASCII 控制符维持 0.25。416 CJK = 500、417 = 501。
- 影响面：`staticPrefixSha256 = sha256Utf8(staticPrefix)`，`buildStaticPrefix` 不接收 token 预算、不渲染 `tokenCount` → 逐字节稳定不受估算器影响；`computeMemoryEntryContentHash` 输入不含 `tokenCount` → DEC-03 `content_hash` 不受影响；`prime`/`memory`/`doctor`/`evals` 仅预算数值变化，为预期校准效果。
- `handoff-repo.ts:79-91` 超限报错仅含各字段 token **计数**与估算器说明，零原文回显（实测 `breakdown: done=360, next=180; estimator: ASCII=0.25, CJK=1.2, other non-ASCII=1.8 tok/char`）。
- `ac handoff save` `parseArgs` 失败：按 `ERR_PARSE_ARGS_*` 错误码映射为固定文案 + 硬编码 `allowed` 白名单；`UNKNOWN_OPTION` 分支经小写正则 + `scanFieldsForSecrets` 双重过滤。残留见 P2-2。

### 4. CLI/UI 只读净化、事件分页与稀疏检出（C08/C20/C24/C19/C10/C21）——通过（含 P2-1）

- `handoff show`/`task show`/`memory list|show` 全字段 `sanitizeTerminalInline`；`memory show` `parseArgs` 失败改走 `emitInvalidArgsError`（不再回显 Node 原始错误）。
- UI `/api/projects/:id`：`tasks`/`memories`/`capsules`/`auditEvents` 经 `sanitizeHistoryRecord`；`pendingApprovals` 不经该函数（保留审批字段）。实测 SHA-256/SHA-1/UUID 零密钥命中，`contentHash`/`entryId`/`baselineGitHeadSha`/锚点全部完好，`html.ts:319-322` 晋升路径使用的 `entry.contentHash` 不受影响。`auditEvents` 改为 `ORDER BY seq DESC LIMIT 50`，与原 `.slice(-50).reverse()` 语义等价。
- `ac events`：`--limit` 1..9999、`--since-seq` 非负安全整数、`--task` 参数化 SQL（实测 `"T1' OR '1'='1"` 无注入）；默认无 `limit` 时 SQL 与基线完全一致（`ORDER BY seq ASC`），向后兼容；`--limit 0`/`10000`、`--since-seq -1`/小数/`+5`/空/超安全整数均 exit 2。
- C08：`workflow-commands.ts:610-633` 在 `!ev.passed` 时输出 `mutatedDuringVerify` 原因、脏/已提交受保护路径与 `--json --show-output` 提示，未动 `src/core/verify/`。
- C19：`anti-rot.ts` 以 `git ls-files -v -z` 识别 `S ` 标记，仅当文件缺失且路径为 skip-worktree 时把 `STALE_ANCHOR`/`STALE_DOC_ANCHOR` 降为 `SPARSE_EXCLUDED` info；真实缺失文件仍为 error（测试覆盖）。`verifier.ts` 零改动。

### 5. 红线与零迁移回归——通过（含 P1-1）

- `SCHEMA_VERSION = 10`，`migrations.ts` 在范围内零改动（14 个 version 条目基线/头部一致）。
- `src/core/scope/`、`src/core/config*`、`project.toml`、`docs/` 在范围内零改动 → 零 `project.toml` 新键。
- SECURITY.md C21："read-only commands such as `ac prime`, `ac events`, `ac stats`, and `ac doctor` never write into the repository tree"——实测四命令前后 `git status --porcelain` 均干净，属实。
- SECURITY.md C28：`shell: false`（`verifier.ts:406`）与 `computeWorktreeContentSnapshot` 调用点（`verify/workflow.ts:935`、`provenance/provenance.ts:269`）属实；**白名单列表不符，见 P1-1**。
- 测试可重复性：新增 `v161-hygiene-wave-a.test.ts`（448 行）、`wave-b.test.ts`（370 行）均为真实 CLI/SQLite/git/InMemory MCP client 行为驱动，未见 mock 自身或断言输入的伪覆盖；既有 `doctor-distill-import`/`handoff-verify`/`v160-m1-approval-queue` 的改动为合法适配。

---

## 已执行实测项汇总

| 项 | 方法 | 结果 |
| :--- | :--- | :--- |
| 范围核对 | `merge-base --is-ancestor`、`log --oneline`、7 文件 `rev-parse` | 通过，指纹全一致 |
| MCP 预算 | 直接序列化 `AGENTCARRY_MCP_TOOLS`；基线/头部各构建一次对照 | 7 工具；5161B（基线 4703B，增量 458B）；信封 5205B |
| MCP 校验 | `InMemoryTransport` 真实 client 调用 | `limit` 边界全部服务端拒绝；`UNKNOWN_MCP_ARGUMENT` 零回显；`FORBIDDEN_MCP_ARGUMENT` 仅回显静态禁止键名 |
| 估算器 | 直接调用 28 组边界样本 | 见 §3 |
| `staticPrefixSha256` / `content_hash` | 源码追踪 | 均与估算器解耦 |
| C02 | 真实 SQLite + `AgentCarryStore` | 复用 / 上限 32 / 拒后释放 / 过期不占位成立 |
| 交接报错 | CLI | `breakdown` 与估算器提示存在，零原文回显 |
| UI 脱敏 | `sanitizeHistoryRecord` 真实形态记录 | 哈希/UUID 零误判，晋升字段完好 |
| `ac events` 边界 | CLI | 非法值均 exit 2；参数化无注入；JSON 键增量 |
| `parseArgs` 报错形态 | 10 组输入 | Node 仅报旗标名不报值；大写/下划线/位置参数/缺值均泛化 |
| 密钥扫描第二层 | 13 组候选 | 仅 `sk-`/`xoxb-` 前缀命中，纯 hex/`token-` 不命中（→ P2-2） |
| C21 | 真实 git 仓库 | 四只读命令前后工作树干净 |
| Dialog 转义 | 源码 | `approval-dialog.ts:139` 统一转义 |
| 测试 | `node --test "test/**/*.test.ts"` 全量 | 268/268 通过 |
| C28 | 源码比对 | `shell:false`/快照调用点属实；白名单不符（→ P1-1） |
| 主仓完整性 | 复核前后比对 | HEAD 仍为 5d5cc21、工作树干净、`dist/` mtime 未变、未执行 `ac verify` |

## 未验证项 / 覆盖边界

- `carry_task_done` / `carry_memory_propose` 的 `destructiveHint:false`：按 MCP 规范"仅增量更新"语义判断合理（append-only、旧交接归档不删除），未做宿主侧行为实测。
- `ac prime` 在非默认参数（`paths` / `rules_page` / `focus_task_id`）下是否触碰仓库树：仅验证默认调用。
- 全量测试通过不等于零缺陷：P2-1 与 P2-2 均由本复核补充探针发现，现有测试未覆盖。
- 未对 `docs/reviews/2026-12-26-external-research-four-way-decision-card.md` §二–§四 与 `2026-12-28-dogfood-7d-checkpoint.md` 的需求原文逐条比对，仅以派单卡转述的 DoD 为准。

## 测试补强建议（非阻断）

1. `ac events --task T1 --limit 1` 文本模式断言续页提示含 `--task T1`（可捕获 P2-1）。
2. `ac handoff save` 密钥旗标用例改为可通过正则的样本（`--deadbeef…`、`--token-…`），正向覆盖第二层扫描（可捕获 P2-2）。
3. UI `/api/projects/:id` 响应中断言 `pendingApprovals[].details/actionHash` 与 `memories[].contentHash` 完整（当前仅断言脱敏生效）。
4. `carry_task_list` 补 `verificationSummary` 损坏 JSON 路径与 `status` + `limit` 组合下 `totalCount` 语义。
5. SECURITY.md 白名单与代码 Set 的集合相等断言（可捕获 P1-1）。

## 未决问题（非阻断）

1. P1-1 修复后是否需在 SECURITY.md 中同时说明 `MAX_VERIFY_RUNTIME_PROBES = 16` 与 14 工具白名单的关系（当前文档只提白名单）。
2. C02 复用是否应记录一条 `approval.reused` 审计事件——当前仅返回原 `approval.requested` 的 `eventId`，审计链上看不到"被复用 N 次"。
3. L-1 复用 TTL 语义：保持现状（仅提示）还是在复用时延长有效期，需产品侧裁决。
