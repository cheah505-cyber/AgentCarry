# v1.6.4 Rule-Source Governance, Verification/Approval Observability & Verifier Hardening · PROC-01 正式签收决议

audited_range=58dfa83944d336dc4f56b749d30c649c7950333c..66023bef3116efdf3db5587fa3458a91c7df290a

**正式签收状态：`PASS`（已签收，锁定高风险代码提交 `66023bef3116efdf3db5587fa3458a91c7df290a`）**

负责人于 2026-12-29 完成对 `main`（`58dfa83..66023be`）的 2 轮独立冷启动只读安全与工程代码审计及收敛验证。最终提交 `66023be` 获 **2 份独立冷启动外部全量红队实测 `PASS`**（`0 Blocker / 0 Should-Fix`、隔离 `git archive` 编译与全量 `317/317` 测试通过、全部红线零退化），达到 `PROC-01` 正式签收标准。

## 一、完整变更与审计链（`58dfa83..66023be`）

1. **纳入提交清单**：
   - `3c3c2ae`（`V164-HYGIENE-01`）：修正 `skills/agentcarry/SKILL.md` 两处 `ac status` → `ac stats`、登记 v1.6.1–v1.6.3 官方 Skill 规范化摘要、清理 `src/cli/pending-approval.ts` 未使用常量/导入、收窄 `src/core/verify/verifier.ts` `tryRunGitUtf8` 为仅 `!killed && !signal && status === 1` 返回 `null`（其余非 1 错误全部 fail-closed）。
   - `55cd9a9`（`ADOPTION-RISK-P1-P3` 切片 A+B）：`ac doctor` 新增只读多宿主规则源清单与 `DOC-02` 诊断；`ac stats` / `ac ui` 零迁移新增只读验证耗时分布（`durationStats`）与人工审批介入统计（`approvals`，兼容 pre-v9 旧库）；同步补齐双语 `CAPABILITIES` 文档验收边界。
   - `bb86833`（切片 C）：新增纯手动 `workflow_dispatch` 的 3-OS 跨平台延迟基准工作流 `.github/workflows/perf-cross-os.yml`（`contents: read`、`persist-credentials: false`）。
   - `bfb873b`：回填 3-OS GitHub Actions Run `52498471916`（Node `v24.24.0`，`iterations=15`）真实跨平台延迟基线至 `docs/ac-adoption-risk-register.md`。
   - `66023be`：闭环第 1 轮审计全部 Should-Fix 与 Nit。
2. **第 1 轮审计（`58dfa83..bfb873b`）**：
   - 确认 `src/core/verify/verifier.ts` 与 `DEC-03/04/06/07` 零 Blocker，定位 3 项 Should-Fix 与多项 Nit：`doctor.ts` 桥接块剥离回溯正则 ReDoS 与无界目录扫描（`S-1`，`BLOCKED`）、常驻 token 预算跨互斥宿主求和导致 `--strict` 误报（`SF-1`）、父目录向上渗透未做 `lstat` 普通文件校验且未跳过 `--skip-global-configs` 下的用户家目录（`SF-2`）、规则文件名与 CLI 输出的 Unicode Bidi/C1 控制字符防护（`N-1`）、默认 L0 全局路径父目录 symlink 逐段校验（`N-2`）、`durationStats` 上限与溢出/回退顺序（`N-2`/`N-4`）、工作流正则长度收紧（`N-3`）以及固化历史 `v1.6.3` Skill 测试夹具并覆盖 `applySetup` 升级路径（`N-3`）。
   - 以上全部于 `66023be` 根因修复并补齐自动化回归测试。
3. **第 2 轮终审签收（`58dfa83..66023be`）**：
   - **独立外部终审报告 A（冷启动隔离实测 + 专项红队探针）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 5 Nit`；隔离 `git archive` + `npm run typecheck` + 连续两次全量 `317/317` 测试通过；独立实测 `verifier` 7 态 fail-closed 分类、4×~467 KiB 反 ReDoS 83.1ms、2 MiB 截断披露、三宿主预算隔离与 `@AGENTS.md` 叠加、默认 L0/仓内 symlink 拒绝、Bidi/C1 与 CLI 净化、`0444` 只读库与边界 `durationStats`、`58dfa83` vs `66023be` `staticPrefixSha256` 逐字节相等、全部 6 个历史 Skill 升级备份一致）。
   - **独立外部终审报告 B（冷启动隔离实测 + 专项红队探针）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 3 Nit`；隔离 `git archive` + `npm ci` + `npm run typecheck` + 全量 `317/317` 测试通过；独立实测 4×500 KiB 反 ReDoS 93ms、全部安全与红线核验通过）。
   - **辅助工程验证记录 C（冷启动隔离回归 + A/B 字节对比）**：0 代码缺陷，全量 `317/317` 通过、`58dfa83` vs `66023be` `ac prime --json` 逐字节 `cmp` 相等、历史 Skill 摘要复算精确一致。

## 二、非阻断 Nit 留档（供后续小版本按需跟进）

| 项 | 位置 | 说明 |
| :--- | :--- | :--- |
| 单文件 >512 KiB 跳过未单独标 `truncated` / 目录超 64 项排序截断顺序 | `src/core/doctor/doctor.ts:439-488` | 目录项上限（512）、文件数上限（64）与总字节上限（2 MiB）均已披露截断；单文件超 512 KiB 静默跳过与超 64 项确定性排序可后续顺手完善。 |
| 默认 L0 全局路径逐段 `lstat` 后的理论本地 TOCTOU | `src/core/doctor/doctor.ts:290-312` | 静态父/叶 symlink 均已拒绝；并发翻转用户家目录超出恶意仓库威胁面，属纵深防御 Nit。 |
| 手动性能工作流 `set -o pipefail` 与 action SHA 固定 | `.github/workflows/perf-cross-os.yml` | 仅手动 `workflow_dispatch` + `contents: read` + `persist-credentials: false`；无注入或范围绕过，后续可补 `set -o pipefail` 与固定 SHA。 |
| `skill-digests.ts` 注释版本标签微调 | `src/core/scope/skill-digests.ts:13-14` | 仅注释文本（`v1.3.0-v1.5.0` vs `2a19fe8c0473`），运行时仅比较规范化 SHA-256 集合，无行为影响。 |
| 既有 `chmod 0444` WAL sidecar 行为与并行测试首次抖动观察 | 既有测试套件 | 属 SQLite WAL 只读协议既有语义及非本次改动测试的并行环境抖动，复测连续 317/317 全绿。 |

## 三、签收不变量快照（`66023be`）

- **核心红线（`DEC-03`/`04`/`06`/`07`）**：
  - `src/core/db/`、`src/mcp/`、`src/core/prime/` 区间零改动；`SCHEMA_VERSION === 10`；`ALLOWED_MANIFEST_KEYS` 固定 6 键；MCP 严格 7 个 `carry_*` 工具；`58dfa83` 与 `66023be` `staticPrefixSha256` 逐字节相等。
  - `ac stats` 严格以 `{ readOnly: true }` + `BEGIN DEFERRED` / `ROLLBACK` 读取，兼容 pre-v9 缺表/缺列数据库；`ac ui` 仅经 `textContent` / `createTextNode` 渲染新增字段，零 XSS 面。
- **验证基线（本机 + 两份隔离副本 + GitHub Actions CI 一致）**：
  - `npm run typecheck`：PASS
  - `node --test "test/**/*.test.ts"`：**317 / 317 PASS**（37 suites，0 fail）
  - `npm run evals`：**6 / 6 PASS**（100% 静态前缀稳定）
  - `npm run test:eval-gates`：**11 / 11 + 13 / 13 PASS**
  - GitHub Actions CodeQL Run `52503186500`：PASS；CI Run `52503186692`：**4 / 4 PASS**（`security-hygiene` + `ubuntu-latest` + `macos-latest` + `windows-latest`）。
- **后续约束**：`v1.6.4` 发版包装提交仅触碰版本号、文档、本签收卡与 `ac export-index` 投影，**零 `src/` 运行时代码改动**；后续若再修改 `PROC-01` 高风险文件，不得继承本签收。
