# 2027-01-01 社区巡检新增工程信号归档与吸纳裁决

- **采集窗口**：`2026-12-31` – `2027-01-01`（承接 [2026-12-31-community-feedback-synthesis.md](./2026-12-31-community-feedback-synthesis.md)，不修改历史只读评审）
- **来源覆盖**：Reddit（`r/mcp` `1yxpqtw`、`r/AgentsOfAI` `1yx30r8`、`r/AI_Agents` `1yx3qp3`、`r/SideProject` `1yxpmc7`）、GitHub（Discussion #1）、X（`@sedibuilds`）、掘金（`7724729406769594368`）
- **裁决纪律**：严格遵循 `DEC-06`（防膨胀：禁往 `project.toml` 塞破坏旧版的未知键、坚守 MCP 7 工具冻结面与 `staticPrefixSha256` 稳定）、`DEC-07`（质量零退化）与证据驱动准入。

---

## 一、新增 4 条有效工程信号与代码核对裁决

| 序号 | 来源与用户 | 核心工程信号 | 代码现状核对 | 裁决与落点 |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **`r/mcp` `1yxpqtw`**<br>`u/milo_ashgrove` + `u/YieldinglyDistorted` | 仅保护测试文件与默认 runner 配置文件时，被 `vitest`/`jest` 等配置 `import` 的自定义 setup/mock helper（如 `scripts/test-setup.ts`）仍可被修改绕过；仓内可写哈希表也会被 Agent 一并重算。 | [src/core/verify/policy.ts](../../src/core/verify/policy.ts) 已内置保护 `package.json`、常见 lockfiles、runner configs、`setupTests.*`、`conftest.py`、`.github/workflows/*`，且基线记录落在 SQLite + 人类审批门禁；但 [src/core/scope/manifest.ts](../../src/core/scope/manifest.ts) 当前**不支持用户自定义追加受保护路径**（只有反向任务级放行白名单 `allowed_protected_paths`）。 | **登记挂起候选（`SEC-CUSTOM-PROTECTED-01`，P2）**：支持人类审批追加自定义受保护路径/模式，**存放于 SQLite 作用域/任务策略中（零 `project.toml` 破坏性新键）**；同步在双语 README 诚实明示当前边界。 |
| **2** | **`r/mcp` `1yxpqtw`**<br>`u/Zestyclose_Smoke526` | 无 Shell 权限的纯 MCP 客户端无法直接跑 `ac verify`；建议允许 Agent 按名称触发人类预注册门禁（禁传命令字符串），由 runner 写入绑定 git tree hash 的收据。 | [src/mcp/server.ts](../../src/mcp/server.ts) 恪守 `DEC-06` 7 工具上限，不含执行类工具；CLI 仍是第一执行面。 | **登记挂起观察（`MCP-NAMED-GATE-01`，P3）**：Stage 1 保持 7 工具冻结与 CLI-first；仅当出现 `>=2` 位真实无 Shell MCP 宿主用户需求时，再评估是否以严格按名触发、零命令串入参的门禁模式承接。 |
| **3** | **`r/mcp` `1yxpqtw`**<br>`u/Embarrassed-Radio319` | ① 验收命令与策略须版本化写入闭环证据；② `claim` 绑定真实 Agent 身份并按 Agent 快照当时可用工具列表，便于数月后审计回溯。 | [src/core/verify/workflow.ts](../../src/core/verify/workflow.ts) **已实现**验收命令摘要（`commandVersionDigest`）、关闭策略摘要与 append-only 审计日志；[src/core/db/migrations.ts](../../src/core/db/migrations.ts) `claimed_by_actor_id` 当前仅记录调用渠道标签，暂无 Agent 身份认证与工具列表快照。 | **登记远期观察（`AUDIT-AGENT-IDENTITY-01`，P3）**：属团队/企业合规审计向，个人本地优先阶段不做（守 `DEC-06`），归入与 `AC-014` 同层的远期观察队列。 |
| **4** | **`r/AgentsOfAI` `1yx30r8`** (`u/30DaysEarlyOfficial`) + **`r/SideProject` `1yxpmc7`** (`u/Special_6097`) + **X** (`@sedibuilds`) | ① 开发者关心基线锚定本身是否消耗 Token（实测本地 Git + SQLite 计算为 0 LLM token，增量成本来自额外治理工具回合）；② 高度认可 README 首个示例旁明示 `"what won't it check"` 边界；③ 再次印证“已提交 `--no-verify` 基线到 HEAD 校验”是核心分水岭。 | 无核心代码缺口；双语 README 已有 `verify_input_paths` 与成本倍率，但尚未点破“基线校验本身 0 LLM token”与“未列出 gitignored/自定义导入 setup 模块默认不自动监控”的边界。 | **立即吸纳（双语 README 精炼微调，零 `src/` 改动）**：在 `README.md` 与 `README.zh-CN.md` 补齐 0-LLM-token 基线机制说明与诚实监控边界一句。 |

---

## 二、明确不吸纳与无需处理项

- **掘金 `用户049013541008`**（缓存读突降伴随降智体感）：属上游模型厂商路由/推理层现象，非本地治理引擎职责，不吸纳。
- **OSCHINA 简短评论**：用户确认无需回复，无产品改动信号。
- **已完成前序追踪**：`UX-CLAIM-HINT-01`（`a973357`）已落地 `ac task claim` 展示已批准受保护路径提示，`UX-POLICY-SURFACE-01` 仅保留“推理模型合轮消融评估”观察项。

---

## 三、脱敏自检

- 全文零本机绝对路径、零凭据/Token，所有引用均使用仓库相对路径与公开社区编号。
