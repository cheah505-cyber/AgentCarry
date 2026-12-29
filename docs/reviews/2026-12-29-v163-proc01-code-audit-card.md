# v1.6.3 Scale, Snapshot Integrity & Monorepo Hardening · PROC-01 正式签收决议

audited_range=9e4180390a47a991ec9dba78c77b8bdc835bd873..606cdd7b5c96848a5d087ddcbc037b1e5442e94e

**正式签收状态：`PASS`（已签收，锁定高风险代码提交 `606cdd7b5c96848a5d087ddcbc037b1e5442e94e`）**

负责人于 2026-12-29 完成对 `main`（`9e41803..606cdd7`）的 5 轮多视角独立冷启动只读代码审计与收敛验证。最终提交 `606cdd7` 获 **2 份独立冷启动外部全量实测 `PASS`**（`0 Blocker / 0 Should-Fix`、隔离编译与全量 `313/313` 测试通过、全部红线零退化），达到 `PROC-01` 正式签收标准。

## 一、完整决策与审计链

1. **前置架构与方案双盲评审（2026-12-29）**：
   - [大仓性能与 Monorepo 排序中立评审卡](2026-12-29-perf-scale-and-monorepo-sequencing-review-card.md) → [双盲裁决卡](2026-12-29-perf-scale-and-monorepo-sequencing-decision-card.md)（锁定 `R4` 优先、零临时文件 `diff` 缓冲、拒绝 unmerged gitlink、`16 MiB / 350 ms` reflog 子预算）
   - [Monorepo 目录作用域与锁文件中立评审卡](2026-12-29-monorepo-dir-scope-review-card.md) → [双盲裁决卡](2026-12-29-monorepo-dir-scope-decision-card.md)（锁定 `M5 + L1/L4 + SP1` 零 Schema / 零新 manifest 键 / 零 MCP 改动方案）
2. **代码与红队多轮独立审计（`9e41803..606cdd7`）**：
   - `77e9a21`：`fix(verify,prime,doctor): harden snapshot integrity, 150k+ scale capacity, and prime status dedup`
   - `171bbf3`：`feat(verify,restore,prime): enforce M5/L4 monorepo closure guards, restore table DDL checks, and 512-path L2 recall`
   - **第 1 轮审计（`9e41803..171bbf3`）**：双盲一致 `BLOCKED`，定位异步审批缺失闭包锚定/擦除、同步交互审批窗口 TOCTOU、`absentInputPaths` 控制/Bidi 字符、`prime --changed` 2s 超时丢 L2 召回、20s 快照 deadline 未贯通运行时探针及损坏 manifest 异常边界 → 全部于 `ba181b6` 闭环。
   - **第 2 轮复审（`171bbf3..ba181b6`）**：三视角复审（1 `PASS` + 2 `BLOCKED`），定位 `prime --changed` 回退失败分支 OSC/ANSI 注入、`verify_input_paths` 目录内 symlink 外部目标绕过、无冻结摘要旧票据静默补锚、探针超时/信号误记 `ABSENT`、HEAD 超时错归类及 symlink manifest 漏落 `task.complete_rejected` 审计 → 全部于 `9dac3a2` 闭环。
   - **第 3 轮复审（`ba181b6..9dac3a2`）**：三视角确认安全与红线零绕过，定位共享预算超时分类竞态（`Math.floor` 导致边界 flaky）、HEAD 信号/无预算进程异常分类、`policyClosureAnchorVersion === 1` 严格性、既有 `T_DRIFT` 测试假阳性及缺失子码断言 → 全部于 `21b8d0f` 闭环（60/60 次共享预算超时零 flaky）。
   - **第 4 轮终审（`9dac3a2..21b8d0f`）**：5 份独立复审获 **4/5 `PASS`**（0 安全绕过），定位 `MAX_DETAIL_LINES=64` 与 `MAX_ALLOWED_PROTECTED_PATHS=128` 错配、超时分支事后时钟 OR 兜底及子模块 `tryRunGitUtf8` 吞进程限制异常 → 全部于 `606cdd7` 闭环（+18/-10 源码行 + 128 路径非 TTY 端到端与 CLI stderr 回归测试）。
   - **第 5 轮最终签收（`9e41803..606cdd7`）**：
     - **独立外部终审报告 A（冷启动隔离实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 2 Nit`；隔离 `git archive` + `tsc` + `typecheck` + 全量 `313/313` 测试通过，全部红线零退化）。
     - **独立外部终审报告 B（冷启动隔离实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 1 Nit`；隔离 `git archive` + 干净 `tsc` + 定向 `44/44` + 全量 `313/313` 测试通过，全部红线零退化）。

## 二、已明示设计边界与非阻断 Nit 留档

| 项 | 类型 | 处置与说明 |
| :--- | :--- | :--- |
| `MAX_PAYLOAD_JSON_BYTES = 48 KiB` | 设计边界（负责人裁决保留） | 覆盖 128 条常规 Monorepo 路径（实测 ~5–8 KiB，6 倍以上余量），同时作为合理 DoS 载荷护栏；极端 128 条长多字节 UTF-8 路径超限时显式 `INVALID_APPROVAL_REQUEST`（fail-closed），不追溯影响存量票据。 |
| `rethrowIfSnapshotBudgetOrProcessLimit` 预算优先语义 | 设计边界（负责人裁决保留） | 非超时类进程异常若同时撞上共享预算到期，优先报告 `SNAPSHOT_DEADLINE_EXCEEDED`（同样为 `VERIFICATION_SNAPSHOT_REJECTED` fail-closed）；已定性的超时 `VerificationGateError` 优先原样透传、不被二次改判。 |
| `src/cli/pending-approval.ts:22-23` 未引用常量 | Nit（登记留档） | `MAX_DETAIL_LINES` / `MAX_DETAIL_LINE_LENGTH` 在该文件仅声明未引用（权威上限统一由 `approval-repo.ts` 强制），无行为或安全影响，后续小版本顺手清理。 |
| `tryRunGitUtf8` 子模块 `symbolic-ref` 退出码 `1` vs `128` | Nit（登记留档） | 进程限制/超时/信号/ENOBUFS 已由 `rethrowIfSnapshotBudgetOrProcessLimit` 严格上抛；普通非零退出仍回退 `detached:<subHead>`（`subHead` 前一步已校验且内容哈希正常纳入 `contentTreeDigest`），后续小版本可进一步收窄为仅 `status === 1`。 |

## 三、签收不变量快照（`606cdd7`）

- **核心红线（`DEC-03`/`04`/`06`/`07`、`NO-03`）**：
  - `SCHEMA_VERSION === 10`（零 Schema 迁移；`restore.ts` 新增表结构签名、`UNIQUE`、外键与连续 `1..10` 迁移校验，经历史 `v1→v4→v5→v10` 增量迁移备份恢复验证 0 误拒）。
  - `ALLOWED_MANIFEST_KEYS` 固定 6 键（零破坏性新键）；闭包锚点存 `audit_events.payload_json`（`policyClosureAnchorVersion: 1` + `policyManifestClosureDigest`），支持纯存量无锚旧任务兼容与单调不可降级。
  - MCP 严格保持 7 个 `carry_*` 工具，零改动；`ac prime` / `search` 保持只读，`staticPrefixSha256` 跨常规/512 召回/超时回退路径逐字节稳定。
- **验证基线（本机 + 两份隔离副本实测一致）**：
  - `npm run typecheck`：PASS
  - `node --test "test/**/*.test.ts"`：**313 / 313 PASS**（0 fail）
  - `npm run evals`：**6 / 6 PASS**（`ac prime` 924 tokens，节省 10.6%）
  - `npm run test:eval-gates`：**13 / 13 PASS**
  - `ac doctor`：`errors=0, warnings=0, info=0`
- **未验证环境边界**：Linux（Node `v26.13.1`）真机实测通过；Node 24 CI、macOS 非 `/proc/self/fd` 回退分支、Windows/ConPTY 真机及真实桌面/浏览器交互待 CI 矩阵与后续跨平台实测覆盖。
- **后续约束**：发版包装改动（`package.json`、`package-lock.json`、`CHANGELOG.md`、`TASKS.md`、本签收卡与 `.agentcarry/PROJECT_INDEX.md`）不触碰任何 `src/` 运行时代码；后续若再修改 `PROC-01` 高风险文件，不得继承本签收。
