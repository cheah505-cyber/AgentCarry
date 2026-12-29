# AgentCarry（智续）路线图与活跃任务（TASKS）

> **单一事实源边界**：实时动态任务状态唯一以 **AC SQLite**（`ac task list --all` / `ac prime --changed`）为准；本文件保留在根目录以维持 `ac prime` 静态路由与 `staticPrefixSha256` 稳定（`DEC-06`），**仅记录当前活跃/挂起路线图与发版级里程碑索引**。
> **无损归档原则**：严禁在本文件长期堆积已结案流水；每次发版收口时将已结案任务**逐字无损**迁入 `docs/archive/`（保留原始 DoD 与验收证据，禁止摘要覆写），并在 SQLite 与 Markdown 间严格区分“代码已合入”与“治理任务已结单”。

---

## 活跃队列（Active / Ready）

- [ ] **`ADOPTION-RISK-P1-P3`** | status: `ready` | priority: `P2` | discovered_from: `ADOPTION-RISK-01`
  - **目标**：推进 P1–P3 采用风险剩余项（多人协作与外部审批身份、实验原型成熟度；100k–150k+ 规模压测与 Monorepo `M5+L1/L4+SP1` 护栏已随 `v1.6.3` 交付）；详见 [docs/ac-adoption-risk-register.md](docs/ac-adoption-risk-register.md)。

---

## 挂起观察队列（Suspended）

- [ ] **`AC-014`** | status: `suspended` | priority: `P1` | `[Phase 3]` AgentCarry Pro E2EE 云同步（Event Log 加密增量 Relay + 按实体分治冲突）与订阅支付闭环
  - **唤醒条件（满足任一）**：GitHub Stars ≥300–500 或 npm 周下载稳定起量 / ≥5 位真实用户询问跨机同步或团队共享 / 明确付费意愿或重度多机自用刚需。
- [ ] **`SEC-CUSTOM-RULES-01`** | status: `suspended` | priority: `P3` | 本地自定义敏感词/内部 Token 拦截规则（复用 `secret-scanner`，不做 LLM 代理）
  - **唤醒条件**：真实项目出现 ≥2 次非标准内部凭据漏扫，或有真实团队/企业用户提出自定义内网 Token/域名拦截需求。

---

## 已发布里程碑索引（无损历史账本见 `docs/archive/`）

| 版本 | 日期 | 关键交付 | 完整账本与证据 |
| :--- | :--- | :--- | :--- |
| **`v1.6.3`** | 2026-12-29 | 150k+ 规模快照与流式 64 KiB 哈希加固（单次 `ls-files -v --stage -z`、`Buffer` `parsePorcelainZ`、纳秒 `mtimeNs`/`ctimeNs`、20s 共享预算确定性超时归类）、Monorepo `M5+L1/L4+SP1` 护栏（跨生态锁文件保护、128 保护路径与 160 行审批容量对齐、512 路径 `prime --changed` L2 召回与 5s 净化回退、零迁移人类策略闭包锚定与防 TOCTOU/降级、`verify_input_paths` 拒通配符/控制符/目录 symlink）、`ac restore` 表结构/外键/连续迁移校验、`doctor --workspace` 探测失败诚实报错（`dirtyCount: null` / 非 strict 退出码 1）及 `PROC-01` 双盲终审签收（`9e41803..606cdd7`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-29-v163-proc01-code-audit-card.md) |
| **`v1.6.2`** | 2026-12-29 | MCP standby/active 静态 7 工具 Schema 与中立 `instructions` 字节级一致（防共享缓存清空与 Glama `No tools`，调用仍严格 fail-closed `SCOPE_UNINITIALIZED`）、CI 纯文档/投影 `paths-ignore` + `workflow_dispatch` + PR `concurrency`、npm OIDC Trusted Publishing 零密钥自动发布与 `glama.json` 认领配置 | [CHANGELOG.md](CHANGELOG.md) |
| **`v1.6.1`** | 2026-12-28 | TTY 门禁跨项目桌面审批（`ac approvals watch --all --dialog` + 双重重绑防 TOCTOU + 瞬时指数退避防饥饿）、`ac prime` 动态尾 `pending_approvals` 提示、`ac doctor` 低噪声 `info` 检查（旧官版 `SKILL.md` 与 `HANDOFF.md > 80` 行）、`TASKS.md` 无损归档与 `HANDOFF.md` 永久导航桩收口、`PROC-01` 双盲终审签收（`d722fb6..05a62d6`） | [CHANGELOG.md](CHANGELOG.md) · [PROC-01 签收](docs/reviews/2026-12-28-v161-desktop-approvals-proc01-signoff.md) |
| **`v1.6.0`** | 2026-12-28 | 异步审批队列与 `ac approvals wait`、`ac ui --enable-approvals`、`ac backup`/`restore` 跨进程锁、Pi 原生扩展包、`C02`/`C23` 卫生加固、双语 README 与 26 条 CLI 对齐（`DOC-README-V160-01` 随版合入并于 SQLite 诚实 cancel 归档；3-OS CI `52241170633` 4/4 PASS） | [CHANGELOG.md](CHANGELOG.md) · [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
| **`v1.5.0`** | 2026-12-22 | 首写前 L2 交付闭环、`ac memory lint/revise/confirm/retire`、只读历史 CLI、`ac setup` 自动化、48 次真模型 `four-cell --strict` 0/16 回归 | [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
| **`v1.0` — `v1.4`** | 2026-12-08..14 | SQLite WAL + Event Log 核心、`ac prime`、版本绑定 `ac verify`、路径 L2、Commit Provenance、7 工具 MCP、`ac doctor`/`distill`/`import`/`stats`/`ui` | [tasks-v0.1-v1.6.md](docs/archive/tasks-v0.1-v1.6.md) |
