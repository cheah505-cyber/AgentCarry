# v1.6.5 Reversible Host Pointer Bridges, Verification Quality Breakdown & Doctor Hardening · PROC-01 正式签收决议

audited_range=50b17ab40f018244188e558376551769275066a2..1c46ff13c578d25c6a670188bb89d132dd249e0e

**正式签收状态：`PASS`（已签收，锁定高风险代码提交 `1c46ff13c578d25c6a670188bb89d132dd249e0e`）**

负责人于 2026-12-29 完成对 `main`（`50b17ab..1c46ff1`）的 2 轮独立冷启动只读安全与工程代码审计及收敛验证。最终提交 `1c46ff1` 获 **2 份独立冷启动外部全量红队实测 `PASS`**（`0 Blocker / 0 Should-Fix`、隔离 `git archive` 编译与全量 `319/319` 测试通过、全部红线零退化），达到 `PROC-01` 正式签收标准。

## 一、完整变更与审计链（`50b17ab..1c46ff1`）

1. **纳入提交清单**：
   - `c81fa72`：更新 `docs/launch/v1.6-launch-kit.md` 与 `.agentcarry/PROJECT_INDEX.md`（仅文档/投影）。
   - `bbca47b`：`ac stats` 新增只读验证质量指标（首通率、重试通过、未通过任务与 `>10s` 慢验计数）、`ac ui` 新增纯 `textContent` / `createTextNode` 规则源健康面板、`ac doctor` 与 `.github/workflows/perf-cross-os.yml` / `src/core/scope/skill-digests.ts` 关闭 `v1.6.4` 审计 Nit。
   - `414d798`：升级 `evals/demo-60s.mjs` 为 v1.6 六幕隔离沙箱实跑演示，并将 README / Pi 包视频链接指向 `v1.6.4` Release 资产。
   - `6648982`：`ac setup` / `ac setup --uninstall` 新增针对既有次级宿主规则文件（`CLAUDE.md`、`GEMINI.md`、`.github/copilot-instructions.md`、`.windsurfrules`、`.clinerules`）的可逆短指针桥接（永不新建缺失文件、`--profile minimal` 零宿主写入、`--host <id>` 申请/卸载对称隔离、symlink / `>128 KiB` fail-closed、普通 `.clinerules/` 目录安全跳过、CRLF/BOM/混合 EOL/空文件逐字节还原且 `removeFile: false`），并在 `ac doctor` 同步识别桥接状态。
   - `1c46ff1`：闭环第 1 轮审计全部 3 项 Should-Fix 并补齐自动化回归测试。
2. **第 1 轮审计（`50b17ab..6648982`）**：
   - 确认 `src/adapters/setup.ts` / `src/adapters/setup-merge.ts`、`src/ui/html.ts` 与 `DEC-03/04/06/07` 零 Blocker，定位 3 项 Should-Fix：
     1. `stats` 验证拒绝分桶初始实现存在不存在的错误码名称且未穷尽覆盖全部 21 个 `VerificationGateErrorCode`；
     2. `doctor` 全局 L0 指令文件超过 `512 KiB` 时被前置尺寸检查静默过滤，未置 `ruleSources.truncated = true` 并发出 `DOC-02` info；
     3. `doctor` 规则目录超过 `512` 条目时返回依赖 `readdir` 顺序的局部样本，存在跨文件系统不确定性。
   - 以上 3 项全部于 `1c46ff1` 根因修复：`REJECTION_CODE_CATEGORY` 改为编译期穷尽的 `Readonly<Record<VerificationGateErrorCode, RejectionCategoryKey>>`（`src/core/stats/stats.ts:111-133`）与 5 桶互斥守恒（`sum(rejectionCategories) === completeRejected`，且与 `verification.failed` 彻底解耦）；移除默认全局 L0 路径尺寸预筛并保留逐段 `lstat` symlink 拒绝，经 `readSmallExternalFileSafeDetailed` 捕获 `FILE_TOO_LARGE` 显式披露截断；规则目录扫描超 `512` 条目（`src/core/doctor/doctor.ts:25,484-489`）整目录跳过并明确披露于 `DOC-02` detail，`65..512` 条目按码点排序确定性截取前 `64` 个。
3. **第 2 轮终审签收与多评审校准（`50b17ab..1c46ff1`）**：
   - **独立外部终审报告 A（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 0 Nit`）。隔离 `git archive` + `npm ci` + `npm run typecheck` + 全量 `319/319` 测试 + 6 幕沙箱演示（零残留）全部通过；独立探针实测真实业务流触发 5 类拒绝码 + 全量 21 码 + 畸形 payload + `__proto__` / ESC 注入守恒、`0444`/SHA-256 只读库不变、显式/默认 `600 KiB` 截断披露与 3 类 symlink 不误报、600 文件正逆序两仓深相等与 65/200/512/513 边界、5 宿主桥接 755 组 CRLF/BOM/混合 EOL/空文件逐字节还原与 symlink/`>128 KiB`/`approvedPlan` 篡改及并发漂移拦截、HTML 零 XSS、`perf-cross-os.yml` 正则防八进制与注入、`50b17ab` vs `1c46ff1` `staticPrefixSha256` 逐字节一致、实时 stdio MCP `tools/list` 严格 7 个 `carry_*` 工具。
   - **独立外部终审报告 B（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 2 Nit`）。隔离 `git archive` + `npm ci` + `npm run typecheck` + 全量 `319/319` 测试 + 6 幕沙箱演示全部通过；独立 4 套专项探针复核全部第 1 轮阻断项、桥接安全边界、工作流校验、HTML 零危险 sink、`0444` 只读库与两端点 `staticPrefixSha256` 逐字节一致；记录 2 项低概率边界 Nit 留档（见第二节）。
   - **辅助评审记录 C（部分功能/回归复核，未执行完整安全探针）**：自报 `BLOCKED`（`1 Blocker / 0 Should-Fix / 0 Nit`），其中 `B-01` 明确标注为**自身流程证据缺口（未执行对抗性安全探针与 XSS/桥接边界核验），非代码缺陷、无缺陷行号**；该记录已独立实测部分（21 码映射一致、真实 5 类拒绝触发、全局 `600 KiB` 截断、600 文件正逆序及 65/512 边界、`319/319` 测试、6 幕演示与两端点 `staticPrefixSha256` 一致）均确认 0 产品缺陷。该记录未覆盖的安全探针面已由独立终审报告 A、B 双盲独立完整实测并全部 `PASS`，故不构成放行阻断，特此透明留档。

## 二、非阻断 Nit 与设计边界留档（供后续小版本按需跟进）

| 项 | 来源 | 代码锚点 | 说明与处置 |
| :--- | :--- | :--- | :--- |
| 接近 `128 KiB` 既有宿主文件合并后超出单文件读取上限 | 报告 B（Nit-1） | `src/adapters/setup-merge.ts:29,467-526,1348-1365`；`src/adapters/setup.ts:718-738,1535,2871` | 原始文件距 `128 KiB` 上限不足一个 bridge 块大小（如 `131042 B`）时，首轮 `apply` 合并后超过 `128 KiB`，导致后续 `inspect`/`uninstall` fail-closed（文件内容完好未被破坏，但需手动移除管理块）。与既有 `AGENTS.md` 合并路径共享同一上限模式；留档供后续小版本在合并前校验合并后字节数或放宽卸载读取上限。 |
| 极端非规范残缺注释文本未触发 `manual_merge_required` | 报告 B（Nit-2） | `src/adapters/setup-merge.ts:178-245,467-526` | 仅整行精确 `<!-- agentcarry:bridge:start|end -->` 视为管理标记；缺少闭合 `-->`、行尾附多余文本或大小写不符的注释文本在 merge 时视为普通文本追加管理块（正常单侧/重复/倒序标记、自定义块、未闭合围栏与无尾换行均已 fail-closed）。留档供后续按需扩展非规范标记检测或文档化。 |
| 规则目录 `>512` 条目跳过与卸载实时重检设计边界 | 报告 A（非缺陷观察 1–2） | `src/core/doctor/doctor.ts:25,484-489`；`src/adapters/setup.ts:2853-2885` | `>512` 条目整目录跳过并披露于 `DOC-02` 为消除 `readdir` 顺序不确定性的有意设计；卸载对仓内指针桥基于实时快照重检，预览后并发外部修改会拦截为 `manual_required` 或 `not_present` 而绝不覆盖用户编辑（动作集篡改仍抛 `APPROVED_PLAN_MISMATCH`）。 |

## 三、签收不变量快照（`1c46ff1`）

- **核心红线（`DEC-03`/`04`/`06`/`07`）**：
  - `src/core/db/` 与 `src/ui/server.ts` 区间零改动；`SCHEMA_VERSION === 10`（`src/core/db/migrations.ts:21`）；`ALLOWED_MANIFEST_KEYS` 固定 6 键（`src/core/scope/manifest.ts:40-47`）；MCP 严格 7 个 `carry_*` 工具；`50b17ab` 与 `1c46ff1` 同夹具 `staticPrefixSha256` 逐字节相等。
  - `ac stats` 严格以 `{ readOnly: true }` + `BEGIN DEFERRED` / `ROLLBACK` 读取；`ac ui` 新增面板仅经 `textContent` / `createTextNode` 渲染，零 XSS 面；宿主短指针桥接全程 fail-closed（symlink / `>128 KiB` / `approvedPlan` 篡改与并发漂移零写入）。
- **验证基线（本机 + 两份独立隔离副本 + GitHub Actions）**：
  - `npm run typecheck`：PASS
  - `node --test "test/**/*.test.ts"`：**319 / 319 PASS**（38 suites，0 fail）
  - `npm run evals`：**6 / 6 PASS**（100% 静态前缀稳定）
  - `npm run test:eval-gates`：**11 / 11 + 13 / 13 PASS**
  - `node evals/demo-60s.mjs`：All 6 Scenes Verified Live（零清理残留）
  - GitHub Actions CodeQL Run `52516153191`：PASS；CI Run `52516152992`：**4 / 4 PASS**（`security-hygiene` + `ubuntu-latest` + `macos-latest` + `windows-latest`）。
- **后续约束**：`v1.6.5` 发版包装提交仅触碰版本号、文档、本签收卡与 `ac export-index` 投影，**零 `src/` 运行时代码改动**；后续若再修改 `PROC-01` 高风险文件，不得继承本签收。
