# AgentCarry（智续）路线图与活跃任务（TASKS）

> **单一事实源边界**：实时动态任务状态唯一以 **AC SQLite**（`ac task list --all` / `ac prime --changed`）为准；本文件保留在根目录以维持 `ac prime` 静态路由与 `staticPrefixSha256` 稳定（`DEC-06`），**仅记录当前活跃/挂起路线图与发版级里程碑索引**。
> **无损归档原则**：严禁在本文件长期堆积已结案流水；每次发版收口时将已结案任务**逐字无损**迁入 `docs/archive/`（保留原始 DoD 与验收证据，禁止摘要覆写），并在 SQLite 与 Markdown 间严格区分“代码已合入”与“治理任务已结单”。

---

## 活跃队列（Active / Ready）

- [ ] **`STRATEGY-RESEARCH-01`** | status: `in_progress` | priority: `P0` | **S9 终裁已拍板（研究期收口，转入 3 步外部验证期）**：见 [1 页终局决策卡](docs/reviews/2027-01-02-s9-final-decision-card.md)（历史底稿：[S8 四方复审](docs/reviews/2027-01-02-s8-adjudication-card.md) · [23 场 Kill-Test](docs/reviews/2027-01-02-killtest-4arm-report.md) · [Stage 1 24h 检查](docs/reviews/2027-01-02-stage1-24h-check.md)）。当前唯一主线：**直接放弃 `X`；对外单点押 L3 确定性防篡改验收（先实测陌生人首演耗时与多提交边界 → 60 秒公开 Demo + README 首屏 + 补齐 v1.6.8 Release + 精准回访社区）**；代码安全债与八批整改延至第 3 步干净分支发 `v1.6.9` 前统一收口，继续保留当前工作树 D4 现场。
- [ ] **`STRATEGY-S4-A`** | status: `suspended` | priority: `P0` | 阶段性交接与非计划中断（研究期已随 S9 收口）。
- [ ] **`STRATEGY-S4-B`** | status: `in_progress` | priority: `P0` | 换模型、换端、跨框架往返与原生替代（已完成 [Cursor IDE/Grok/OMP 补核](docs/reviews/2027-01-02-s4-b-cross-host-boundaries.md)，研究期已随 S9 收口）。
- [ ] **`STRATEGY-S4-C`** | status: `in_progress` | priority: `P0` | 首次价值、自动化与可感知收益（已完成 [三旅程实测](docs/reviews/2027-01-02-s4-c-usability-observations.md)，研究期已随 S9 收口）。
- [ ] **`STRATEGY-S4-D`** | status: `suspended` | priority: `P0` | 连续性与治理：状态冲突、过期与未知结果（研究期已随 S9 收口）。
- [ ] **`STRATEGY-S4-E`** | status: `in_progress` | priority: `P1` | 决策依据与规则精简对照（已完成 [决策连续性与盲审包取证](docs/reviews/2027-01-02-s4-e-decision-continuity.md)，研究期已随 S9 收口）。

> 未来 8 周（`240h` / `$50+$40` 两段式授权）执行蓝本见 [docs/roadmap-post-v167.md](docs/roadmap-post-v167.md)（`v3.1`，含 2026-12-31 工程准入修订）。原工程与招募并行口径暂由下述战略研究阶段覆盖；`STAGE1-GATE-01` 用于 Stage 2 选线，不是所有开发的前置任务。动态状态与审批策略唯一以 AC SQLite（`ac task list --all`）为准。

- [x] **`LAUNCH-V167-01`** | status: `done` | priority: `P0` | [Stage 0 · 绿轨] 翻新 `docs/launch/v1.6-launch-kit.md`（同步 `@1.6.7`/`323` tests/3-OS 100k 基线、诚实 `doctor --verbose` 第二 CTA 与边界）并产出 Discussions #1 征集帖
- [x] **`UX-HELP-TIER-01`** | status: `done` | priority: `P1` | [Stage 0 · 黄轨] 仅面向人类的 `--help` 与 `README` 分层（`approve` 标为人类 TTY 专用门、主推 CLI-first/MCP opt-in，冻结 Bridge/`SKILL.md` 基线）
- [x] **`REPLAY-AUDIT-01`** | status: `done` | priority: `P0` | [Stage 0 · 绿轨] `v1.6.7` `handoff save` 外围分母重测 + 10 交接/5 短任务回放（含轮数/AC 调用/usage 列）+ 证据可读性审计
- [x] **`EVAL-HARNESS-V17-01`** | status: `done` | priority: `P0` | [Stage 0–1 · 绿轨] `evals/` 补齐 6 项硬断路器（按 HTTP attempt 原子预扣、不明占额、同命令同错指纹 `LOOP_GUARD` 及反例 mock）+ 开源中型仓 8 实例 equal-info 夹具与 4 holdout 槽位
- [x] **`EVAL-CROSS-VENDOR-01`** | status: `done` | priority: `P0` | [Stage 1 · 绿轨 + 预算授权] 阶段一 `$50`（停跑 `$45`；实花 `$0.3670`）跑通三厂商 76 runs（OpenAI Codex `gpt-6-luna`/`gpt-6.1-terra` 32 runs + DeepSeek `deepseek-flash` 24 runs + Kimi `kimi-k3.2-flash` 20 runs）并输出五栏不合并实证报告（`docs/reviews/2026-12-30-stage1-eval-cross-vendor-report.md`）
> [AC 核心可靠性合格标准与整改实施方案](docs/core-reliability-standard.md)：六项不变量、R01–R26 与 R27–R48 补充场景。[八批整改策划书与排期](docs/reliability-delivery-plan.md)。未通过完整合格评定；既有测试通过不替代逐项证据。
>
> [可靠性开工卡：实验、验收条件与停止线](docs/reviews/2027-01-01-reliability-plan.md) · [四份盲评交叉复核](docs/reviews/2027-01-01-independent-review-synthesis.md)。八批暂停，保留 D4 工作树和同键并发 P0 反例。战略评估后由项目负责人确认恢复，紧急修复另行批准。

- [ ] **`VERIFY-COVERAGE-01`** | status: `suspended` | priority: `P0` | 固化已跟踪/忽略 × 声明/未声明、旁路日志、目录成员与运行期变化对照；验收失败后不能沿用旧通过结果。
- [ ] **`PRIME-BUDGET-01`** | status: `suspended` | priority: `P0` | 固定负载升降预算，对照焦点、交接与规则交付；核对静态前缀、裁剪告警和作用域隔离。
- [ ] **`POLICY-CONSISTENCY-01`** | status: `suspended` | priority: `P0` | 区分策略交付、实际读取与行动；以合格任务有无、局部门槛、撤回及分支隔离为对照，按证据决定是否需要投影或版本依赖改造。
- [ ] **`RELIABILITY-RACE-01`** | status: `suspended` | priority: `P0` | 并发与中断：认领、撤销、关闭交错及未知副作用对账。
- [ ] **`RELIABILITY-RESTORE-01`** | status: `suspended` | priority: `P0` | 恢复与兼容：旧备份撤销、混版写入、收据及时钟回退。
- [ ] **`RELIABILITY-HOST-01`** | status: `suspended` | priority: `P1` | 入口一致性与宿主故障：对照无 Hook、异常、超时和真实阻断。
- [ ] **`RELIABILITY-COST-01`** | status: `suspended` | priority: `P1` | 规模、隐私与成本：独立清单、合成标记及强基线对照。
- [ ] **`RELIABILITY-ASSESS-01`** | status: `suspended` | priority: `P1` | 独立合格评定：复核前七批及 R01–R48，列出未测和阻断项。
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
