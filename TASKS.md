# AgentCarry（智续）路线图与活跃任务（TASKS）

> **单一事实源边界**：实时动态任务状态唯一以 **AC SQLite**（`ac task list --all` / `ac prime --changed`）为准；本文件保留在根目录以维持 `ac prime` 静态路由与 `staticPrefixSha256` 稳定（`DEC-06`），**仅记录当前活跃/挂起路线图与发版级里程碑索引**。
> **无损归档原则**：严禁在本文件长期堆积已结案流水；每次发版收口时将已结案任务**逐字无损**迁入 `docs/archive/`（保留原始 DoD 与验收证据，禁止摘要覆写），并在 SQLite 与 Markdown 间严格区分“代码已合入”与“治理任务已结单”。

---

## 活跃队列（Active / Ready）

> **S9 战略终裁（当前唯一执行总控，2027-01-02）**：见 [1 页终局决策卡](docs/reviews/2027-01-02-s9-final-decision-card.md)（历史 S4 研究方案与 6 条研究任务已无损归档至 [strategy-research.md](docs/archive/strategy-research.md)、[strategy-s4.md](docs/archive/strategy-s4.md) 与 [tasks-s4-strategy-research.md](docs/archive/tasks-s4-strategy-research.md)；原 8 周策划书 `v3.1` 已无损归档至 [roadmap-post-v167.md](docs/archive/roadmap-post-v167.md) 仅作预算与 Stage 1 历史口径参考）。当前对外唯一主线：**放弃 `X`，单点押 L3 确定性防篡改验收**；第 1/2 步已上线，`fix/v169-safety-hygiene` 及全部 8 批可靠性整改与独立评定（[R01–R48 评定报告](docs/reviews/2027-01-02-reliability-assessment-report.md)）已落稳 `main`（零 Schema 变更，待外部反馈后由负责人拍板发 `v1.6.9`）。`STAGE1-GATE-01` 用于 Stage 2 选线，动态状态与审批策略唯一以 AC SQLite（`ac task list --all`）为准。

- [x] **`LAUNCH-V167-01`** | status: `done` | priority: `P0` | [Stage 0 · 绿轨] 翻新 `docs/launch/v1.6-launch-kit.md`（同步 `@1.6.7`/`323` tests/3-OS 100k 基线、诚实 `doctor --verbose` 第二 CTA 与边界）并产出 Discussions #1 征集帖
- [x] **`UX-HELP-TIER-01`** | status: `done` | priority: `P1` | [Stage 0 · 黄轨] 仅面向人类的 `--help` 与 `README` 分层（`approve` 标为人类 TTY 专用门、主推 CLI-first/MCP opt-in，冻结 Bridge/`SKILL.md` 基线）
- [x] **`REPLAY-AUDIT-01`** | status: `done` | priority: `P0` | [Stage 0 · 绿轨] `v1.6.7` `handoff save` 外围分母重测 + 10 交接/5 短任务回放（含轮数/AC 调用/usage 列）+ 证据可读性审计
- [x] **`EVAL-HARNESS-V17-01`** | status: `done` | priority: `P0` | [Stage 0–1 · 绿轨] `evals/` 补齐 6 项硬断路器（按 HTTP attempt 原子预扣、不明占额、同命令同错指纹 `LOOP_GUARD` 及反例 mock）+ 开源中型仓 8 实例 equal-info 夹具与 4 holdout 槽位
- [x] **`EVAL-CROSS-VENDOR-01`** | status: `done` | priority: `P0` | [Stage 1 · 绿轨 + 预算授权] 阶段一 `$50`（停跑 `$45`；实花 `$0.3670`）跑通三厂商 76 runs（OpenAI Codex `gpt-6-luna`/`gpt-6.1-terra` 32 runs + DeepSeek `deepseek-flash` 24 runs + Kimi `kimi-k3.2-flash` 20 runs）并输出五栏不合并实证报告（`docs/reviews/2026-12-30-stage1-eval-cross-vendor-report.md`）
> [AC 核心可靠性合格标准与整改实施方案](docs/core-reliability-standard.md)：六项不变量、R01–R26 与 R27–R48 补充场景。[八批整改策划书与排期](docs/reliability-delivery-plan.md)。未通过完整合格评定；既有测试通过不替代逐项证据。
>
> [可靠性开工卡：实验、验收条件与停止线](docs/reviews/2027-01-01-reliability-plan.md) · [四份盲评交叉复核](docs/reviews/2027-01-01-independent-review-synthesis.md) · [R01–R48 独立评定报告](docs/reviews/2027-01-02-reliability-assessment-report.md)。全部 8 批可靠性整改基线（`VERIFY-COVERAGE-01`、`PRIME-BUDGET-01`、`POLICY-CONSISTENCY-01`、`RELIABILITY-RACE-01`、`RELIABILITY-RESTORE-01`、`RELIABILITY-HOST-01`、`RELIABILITY-COST-01`、`RELIABILITY-ASSESS-01`）已于 2027-01-02 全部实测结单，同键并发 P0（`f4aa0e6`）、无 `--expected-revision` 同键重放（`adc8410`）与审批时钟回拨防复活（`28bd2b1`）均已合入 `main`；独立评定明确不签发 48 项完整合格认证（`30` 通过 / `11` 部分覆盖 / `7` 显式架构边界），并输出透明未测与阻断清单。

- [x] **`VERIFY-COVERAGE-01`** | status: `done` | priority: `P0` | 已固化 33 例验收范围对照（[evals/verify-coverage.mjs](evals/verify-coverage.mjs)，覆盖跟踪/忽略 × 声明/未声明、旁路/成员日志、目录结构 v2、跨版 `b1998f2`↔`f4aa0e6`、参考判定与同键串行/并发 `overlap` 0 重复执行）、[docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) D1–D4 证据与评审 B 追踪表，并通过 `ac verify VERIFY-COVERAGE-01`（`rev=13`）。
- [x] **`PRIME-BUDGET-01`** | status: `done` | priority: `P0` | 已固化摘要预算与裁剪对照基线（[test/prime-budget-baseline.test.ts](test/prime-budget-baseline.test.ts)，覆盖 R04/R05 预算交叉矩阵、升降对称与非单调样本、0 静默缺失、版本化 L2 分页与跨版游标拒绝、双 worktree 隔离及 CLI/MCP 逐字段一致）、[docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 评审 A 追踪表，并通过 `ac verify PRIME-BUDGET-01`（`rev=8`）。
- [x] **`POLICY-CONSISTENCY-01`** | status: `done` | priority: `P0` | 已固化纯离线交付与防越权基线（[test/policy-consistency-offline.test.ts](test/policy-consistency-offline.test.ts)，4/4 覆盖 R01–R03/R06/R17–R18/R36–R37 替代撤回、局部门槛 2×2×2、转述/MemoryTrap/跨分支隔离与审批票据失效）及 [docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 第三批记录，并通过 `ac verify POLICY-CONSISTENCY-01`（`rev=8`；明示离线夹具不代替真模型行为评测，暂不新建投影引擎）。
- [x] **`RELIABILITY-RACE-01`** | status: `done` | priority: `P0` | 已修补 `src/core/verify/workflow.ts` 4 条写路径无 `--expected-revision` 同键重放缺口（`adc8410`）、固化 6 组并发/屏障/撤权/索引产物换树/事务与只读故障注入/合成副作用服务对账基线（[test/reliability-race-baseline.test.ts](test/reliability-race-baseline.test.ts)，覆盖 R13/R27–R32/R34–R35）及 [docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 评审 C 追踪表，并通过 `ac verify RELIABILITY-RACE-01`（`rev=7`）。
- [x] **`RELIABILITY-RESTORE-01`** | status: `done` | priority: `P0` | 已修补 `src/core/db/approval-repo.ts` R43 审批时钟回拨防复活缺口（`28bd2b1`）、固化 5 组历史收据不可变/旧收据拒升格/备份撤销恢复与旧连接隔离/迁移中断回滚与未来 Schema 拒降级/时钟回拨与休眠重启基线（[test/reliability-restore-baseline.test.ts](test/reliability-restore-baseline.test.ts)，覆盖 R14/R16/R33/R42–R43）及 [docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 评审 E 追踪表，并通过 `ac verify RELIABILITY-RESTORE-01`（`rev=7`）。
- [x] **`RELIABILITY-HOST-01`** | status: `done` | priority: `P1` | 已固化 4 组多入口一致性（CLI/7 工具 MCP `<=5500B`/只读 UI）、不配合/伪报完成/重试上限、非 TTY 拒降级及 Hook 缺席/Pi 抛错/MCP `SIGKILL` 断开后核心关闭门守约基线（[test/reliability-host-baseline.test.ts](test/reliability-host-baseline.test.ts)，覆盖 R15/R25–R26/R38–R40/R44）及 [docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 评审 D 追踪表，并通过 `ac verify RELIABILITY-HOST-01`（`rev=7`）。
- [x] **`RELIABILITY-COST-01`** | status: `done` | priority: `P1` | 已固化 4 组规模噪声零遗漏/资源上限显式拒签/3 类合成隐私标记全链路零泄露/强脚本基线正面对照（[test/reliability-cost-baseline.test.ts](test/reliability-cost-baseline.test.ts)，覆盖 R41/R46–R48）及 [docs/reliability-delivery-plan.md](docs/reliability-delivery-plan.md) 评审 F 追踪表，并通过 `ac verify RELIABILITY-COST-01`（`rev=7`）。
- [x] **`RELIABILITY-ASSESS-01`** | status: `done` | priority: `P1` | 已产出 [R01–R48 独立评定报告](docs/reviews/2027-01-02-reliability-assessment-report.md)（30 通过 / 11 部分覆盖 / 7 显式架构边界，明示 `NOT_FULL_CERTIFICATION` 与阻断/未测清单，回填评审 G）并固化 R45 三向变异挑战与 48 项矩阵完备性自检（[test/reliability-assess-r45.test.ts](test/reliability-assess-r45.test.ts)），通过 `ac verify RELIABILITY-ASSESS-01`（`rev=7`）。
- [x] **`UX-VERIFY-INPUT-01`** | status: `done` | priority: `P2` | 两种 `verify --help` 显示精确路径配置和审批时机，仅改善可发现性。
- [ ] **`STAGE1-GATE-01`** | status: `ready` | priority: `P0` | [仅 Stage 2 选线] 汇总外部 8–12 人分组试用（含用户现状对照）与跨厂商实证，产出《Stage 1 决策卡》并确定 Stage 2 唯一主线（P-A/B/C/D 之一）
  - 2027-01-02 07:40（北京时间）后复查 [Reddit 新帖](https://www.reddit.com/user/Medium_Pomelo3166/submitted/)满 24 小时后的累计浏览与试用回访，注明采样时间；核对 GitHub / npm 统计覆盖日期，不将浏览或下载折算为试用人数。

---

## 挂起观察队列（Suspended）

- [ ] **`AC-014`** | status: `suspended` | priority: `P1` | `[Phase 3]` AgentCarry Pro E2EE 云同步（Event Log 加密增量 Relay + 按实体分治冲突）与订阅支付闭环
  - **唤醒条件（满足任一）**：GitHub Stars ≥300–500 或 npm 周下载稳定起量 / ≥5 位真实用户询问跨机同步或团队共享 / 明确付费意愿或重度多机自用刚需。
- [ ] **`TASK-REOPEN-01`** | status: `suspended` | priority: `P2` | 保留已 `done` 任务原 pass 证据不可变，新增面向 `HEAD` 复检 / `ac task reopen` 路径（来源：`u/magoo0707` + Terra `A1` 自证，见 [2026-12-31 反馈归档](docs/reviews/2026-12-31-community-feedback-synthesis.md)）
  - **唤醒条件**：`STAGE1-GATE-01` 进入 Stage 2，或 ≥2 位外部试用者遇到 done 后漂移需重验。
- [ ] **`UX-POLICY-SURFACE-01`** | status: `suspended` | priority: `P2` | 评估 Stage 2 推理模型合轮消融（`ac task claim` 前置展示已批准受保护路径已于 `UX-CLAIM-HINT-01` / `a973357` 落地；来源：`V17-H2` + `u/Skorupinski_Jomii` + 掘金 `AI福利情报局`，见 [2026-12-31 反馈归档](docs/reviews/2026-12-31-community-feedback-synthesis.md)）
  - **唤醒条件**：Stage 2 选中 P-B 减摩擦主线，或外部试用复现推理回合摩擦。
- [ ] **`SEC-CUSTOM-PROTECTED-01`** | status: `suspended` | priority: `P2` | 允许通过人类审批在 SQLite 作用域/任务策略中追加自定义受保护路径/模式（覆盖 runner config 导入的自定义 setup/mock 文件，严守 `DEC-06` 不向 `project.toml` 增破坏性新键；来源：`r/mcp` `u/milo_ashgrove` + `u/YieldinglyDistorted`，见 [2027-01-01 反馈增补](docs/reviews/2027-01-01-community-feedback-intake.md)）
  - **唤醒条件**：`STAGE1-GATE-01` 进入 Stage 2，或 ≥2 位真实试用者遇到自定义测试 helper/setup 文件绕过默认保护集。
- [ ] **`HANDOFF-BRANCH-01`** | status: `suspended` | priority: `P2` | 评估显式带入带来源的跨分支笔记；默认隔离，不迁移任务状态或验收证据，先做作用域安全评审（见 [Stage 1 巡检与反馈](docs/reviews/2027-01-01-stage1-patrol.md)）。
  - **唤醒条件**：至少 2 位独立外部试用者提供实际跨分支手动交接案例，说明现有流程及成本。
  - 2027-01-01：[Kith 维护者](https://www.reddit.com/r/SideProject/comments/1yygshq/comment/19uz8nms6bois/)也支持默认隔离、显式复制并标注来源分支和提交。两位评论者均未报告 AgentCarry 实测成本，维持挂起。
- [ ] **`MCP-NAMED-GATE-01`** | status: `suspended` | priority: `P3` | 评估面向无 Shell 纯 MCP 宿主的“按名触发人类预注册门禁（禁传命令串）并写入绑定 tree hash 收据”模式（严守 `DEC-06` 7 工具上限前置评审；来源：`r/mcp` `u/Zestyclose_Smoke526`，见 [2027-01-01 反馈增补](docs/reviews/2027-01-01-community-feedback-intake.md)）
  - **唤醒条件**：≥2 位真实无 Shell MCP 宿主用户提出直接触发预注册验收门禁需求。
  - 唤醒后评审[中断恢复](https://www.reddit.com/r/mcp/comments/1yygytw/comment/19uz9wmowaeow/)：先持久化运行 ID；子进程结果须校验来源及版本绑定，不凭文件或 PID 判定通过。失联且无可信结果时标为未知，不自动重跑。
  - 现有写工具的[重放建议](https://www.reddit.com/r/mcp/comments/1yygytw/comment/19uzioglkk0rn/)独立于按名验收：客户端发送前保存幂等键，重放返回原操作快照，不应用它覆盖较新的本地状态。若复现客户端回退，单独评估区分操作版本与当前版本，不改变原收据语义。
- [ ] **`AUDIT-AGENT-IDENTITY-01`** | status: `suspended` | priority: `P3` | 远期团队/合规审计观察：探索可验证 Agent 身份绑定与按 Agent 快照可用工具列表（来源：`r/mcp` `u/Embarrassed-Radio319`，见 [2027-01-01 反馈增补](docs/reviews/2027-01-01-community-feedback-intake.md)）
  - **唤醒条件**：与 `AC-014` 团队/企业治理同层唤醒，或出现真实合规审计团队需求。
- [ ] **`HOST-BREADCRUMB-01`** | status: `suspended` | priority: `P3` | 进程中断/强杀兜底的“未验证恢复面包屑（`UNVERIFIED_BREADCRUMB`）”，以标签与已验证状态严格解耦（来源：`u/AlbedoOfMissouri`，见 [2026-12-31 反馈归档](docs/reviews/2026-12-31-community-feedback-synthesis.md)）
  - **唤醒条件**：Stage 2 选中 P-C 宿主集成深化，或 ≥2 位真实用户反馈强杀丢 handoff。
- [ ] **`SEC-CUSTOM-RULES-01`** | status: `suspended` | priority: `P3` | 本地自定义敏感词/内部 Token 拦截规则（复用 `secret-scanner`，不做 LLM 代理）
  - **唤醒条件**：真实项目出现 ≥2 次非标准内部凭据漏扫，或有真实团队/企业用户提出自定义内网 Token/域名拦截需求。
- [ ] **`DOC-STALE-PLAN-01`** | status: `suspended` | priority: `P3` | 「2 时机 × 3 信号 × 0-byte-when-clean」纯只读确定性陈旧计划提醒（零 LLM、零 Schema、零 `project.toml` 新键、不自动移文件）：① 时机 A（`ac prime` 动态尾，正常 0 字节，绝不触碰 `staticPrefixSha256`）命中时吐 1 行事实——活跃任务 `adr_ref` 指向缺失/已归档文档，或 `in_progress` 任务超 7 天无事件且期间已有新提交/新交接；② 时机 B（`ac handoff save` 只读回执 + `ac doctor` `info`）命中同作用域活跃任务分叉引用多份 `docs/*.md` 时附 1 行清单提示整理。
  - **唤醒条件**：≥2 位外部真实试用者反馈旧方案/过期在研任务未清理导致跨工具续接跑偏，或 `STAGE1-GATE-01` 选线进入 Stage 2 治理深化。
- [ ] **`UX-TRY-SANDBOX-01`** | status: `suspended` | priority: `P2` | 单命令零污染 L3 弱化测试拦截体验（`npx @agentcarry/cli try`）：在隔离 `os.tmpdir()` 自动跑完 3 步交互演练（创建带边界 Bug 迷你仓并锁基线 → 模拟提交弱化测试被 ~0.25s 硬阻断 → 恢复测试并修复真代码 0 误报通过），退出自动清理临时目录并附 2 行真实项目无断崖起步指引（零 Schema、零新 MCP 工具、零 `staticPrefixSha256` 漂移；来源：[2027-01-02 社区反馈增补](docs/reviews/2027-01-02-community-feedback-intake.md) 对 `uvx cairnmind try` 的实测启发）
  - **唤醒条件**：`piotrwozn` 或 ≥1–2 位外部读者反馈 60s 手动复制脚本步骤偏多，或负责人拍板发 `v1.6.9` 前决定提升陌生人首试转化率。

---

## 已发布里程碑索引（无损历史账本见 `docs/archive/`）

| 版本 | 日期 | 关键交付 | 完整账本与证据 |
| :--- | :--- | :--- | :--- |
| **`v1.6.8`** | 2026-12-30 | `ac handoff save` 前导 `-` 正文值规范化（`74f22d6`）与 `ac verify --allow-protected-path` 报错直给策略命令纠偏；官方 MCP Registry 发布元数据（`package.json` `mcpName` + `server.json`）；双语 README 清理陈旧 `v1.5.0` 口径、升级 30 秒验后拒签 Quick Start、醒目 Node 24/非 TTY 审批指引及 76-run 诚实成本边界（零 Schema/安全面变更，`325/325` 单测全绿） | [CHANGELOG.md](CHANGELOG.md) · [76-run 实证](docs/reviews/2026-12-30-stage1-eval-cross-vendor-report.md) |
| **`v1.6.7`** | 2026-12-30 | 全仓 11 处死代码清理与 `tsconfig.json` `noUnusedLocals: true`；Web UI 未消费 body 提前拒绝与 413 真实 `Connection: close`（移除 `req.destroy()` 与测试 `.catch()` 掩盖，根治 Windows `ECONNRESET`）；零 SQLite 打开的纯文件系统只读 `ac backup list`（`resolveLocalProjectBinding` 支持 `chmod 0555` 只读目录、symlink fail-closed、512 项有界扫描、`parseManifestStrict` 全字段含嵌套 `scopes[]` 拒控制字符/空串）与 `ac doctor --verbose` / XSS-safe `ac ui` `stateHealth` 及只读目录保真；`evals/agent-bench` 非 2xx 有界流式读取与全非 EOF 路径无条件 `reader.cancel()`；全部 4 个 GitHub Actions 工作流升级 Node 24 原生 `@v7` 与 `release.yml` 最小权限收敛，以及 3 轮双盲 `PROC-01` 终审签收（`b1d0522..a24223f`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-30-v167-proc01-code-audit-card.md) |
| **`v1.6.6`** | 2026-12-30 | `ac setup` 合并后 `128 KiB` UTF-8 硬上限、围栏外畸形 bridge 标记 fail-closed、`serializeJsonWithinSetupLimit` 紧凑 JSON 卸载防膨胀与超限拒绝文案统一；`ac doctor` 只读无 Shell 运行时诊断（Node `>=24` / Git `>=2.31` 含 ANSI/Bidi 净化）与 `--verbose` 逐文件规则源清单、`ac setup` 预览/应用分项排错引导；零依赖直连 API Prompt-Cache 遥测与 `evals/agent-bench/cli.mjs cache-probe`（支持 OpenAI/DeepSeek/Anthropic/Gemini/`custom`、完整脱敏与错误披露）；3-OS 10k/100k 大仓流式 `fast-import` 性能基线回填，以及 `PROC-01` 全链双盲终审签收（`997358f..44ac1f4`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-30-v166-proc01-code-audit-card.md) |
| **`v1.6.5`** | 2026-12-29 | `ac setup` / `--uninstall` 既有次级宿主规则文件（`CLAUDE.md`/`GEMINI.md`/Copilot/Windsurf/Cline）可逆短指针桥接（永不新建缺失文件、`--profile minimal` 零宿主写入、`--host` 对称隔离、symlink/`>128 KiB` fail-closed、CRLF/BOM/空文件逐字节还原）、`ac stats` / `ac ui` 零迁移只读验证首通质量与编译期穷尽 5 桶拒绝归类（`sum === completeRejected`）及 XSS-safe 规则源面板、`ac doctor` 全局 L0 `>512 KiB` 截断披露与超 `512` 条目目录确定性跳过披露、6 幕 v1.6 沙箱演示升级，以及 `PROC-01` 双盲终审签收（`50b17ab..1c46ff1`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-29-v165-proc01-code-audit-card.md) |
| **`v1.6.4`** | 2026-12-29 | `ac doctor` 多宿主规则源清单与安全硬化 `DOC-02`（按宿主会话常驻预算、未桥接入口、跨源逐字重复行、反 ReDoS 线性剥离、有界 `opendirSync` + `2 MiB` 预算截断披露、默认 L0 逐段 symlink 拒绝、父目录 `lstat` 常规文件校验、Bidi/C1 与终端输出净化）、`ac stats` / `ac ui` 零迁移只读验证耗时分布（`avg`/`p50`/`p95`/`max`）与审批介入统计（兼容 pre-v9）、`verifier.ts` `tryRunGitUtf8` 严格仅放行 detached `exit 1`、`SKILL.md` `ac stats` 修正与 `v1.6.1`–`v1.6.3` 旧摘要原地升级、手动 3-OS 性能基准工作流与 Linux/macOS/Windows 延迟基线回填，以及 `PROC-01` 双盲终审签收（`58dfa83..66023be`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-29-v164-proc01-code-audit-card.md) |
| **`v1.6.3`** | 2026-12-29 | 150k+ 规模快照与流式 64 KiB 哈希加固（单次 `ls-files -v --stage -z`、`Buffer` `parsePorcelainZ`、纳秒 `mtimeNs`/`ctimeNs`、20s 共享预算确定性超时归类）、Monorepo `M5+L1/L4+SP1` 护栏（跨生态锁文件保护、128 保护路径与 160 行审批容量对齐、512 路径 `prime --changed` L2 召回与 5s 净化回退、零迁移人类策略闭包锚定与防 TOCTOU/降级、`verify_input_paths` 拒通配符/控制符/目录 symlink）、`ac restore` 表结构/外键/连续迁移校验、`doctor --workspace` 探测失败诚实报错（`dirtyCount: null` / 非 strict 退出码 1）及 `PROC-01` 双盲终审签收（`9e41803..606cdd7`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-29-v163-proc01-code-audit-card.md) |
| **`v1.6.2`** | 2026-12-29 | MCP standby/active 静态 7 工具 Schema 与中立 `instructions` 字节级一致（防共享缓存清空与 Glama `No tools`，调用仍严格 fail-closed `SCOPE_UNINITIALIZED`）、CI 纯文档/投影 `paths-ignore` + `workflow_dispatch` + PR `concurrency`、npm OIDC Trusted Publishing 零密钥自动发布与 `glama.json` 认领配置 | [CHANGELOG.md](CHANGELOG.md) |
| **`v1.6.1`** | 2026-12-28 | TTY 门禁跨项目桌面审批（`ac approvals watch --all --dialog` + 双重重绑防 TOCTOU + 瞬时指数退避防饥饿）、`ac prime` 动态尾 `pending_approvals` 提示、`ac doctor` 低噪声 `info` 检查（旧官版 `SKILL.md` 与 `HANDOFF.md > 80` 行）、`TASKS.md` 无损归档与 `HANDOFF.md` 永久导航桩收口、`PROC-01` 双盲终审签收（`d722fb6..05a62d6`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-28-v161-desktop-approvals-proc01-signoff.md) |
| **`v1.6.0`** | 2026-12-28 | 异步审批队列与 `ac approvals wait`、`ac ui --enable-approvals`、`ac backup`/`restore` 跨进程锁、Pi 原生扩展包、`C02`/`C23` 卫生加固、双语 README 与 26 条 CLI 对齐（`DOC-README-V160-01` 随版合入并于 SQLite 诚实 cancel 归档；3-OS CI `52241170633` 4/4 PASS） | [CHANGELOG.md](CHANGELOG.md) · [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
| **`v1.5.0`** | 2026-12-22 | 首写前 L2 交付闭环、`ac memory lint/revise/confirm/retire`、只读历史 CLI、`ac setup` 自动化、48 次真模型 `four-cell --strict` 0/16 回归 | [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
| **`v1.0` — `v1.4`** | 2026-12-08..14 | SQLite WAL + Event Log 核心、`ac prime`、版本绑定 `ac verify`、路径 L2、Commit Provenance、7 工具 MCP、`ac doctor`/`distill`/`import`/`stats`/`ui` | [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
