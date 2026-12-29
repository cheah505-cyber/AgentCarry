# v1.6.7 Dead-Code Cleanup, Windows UI ECONNRESET Fix, Strictly Read-Only Backup Listing, Doctor State Health & Bounded Error Reads · PROC-01 正式签收决议

audited_range=b1d0522de655113221717728a028f759803ae5d1..a24223f2b3c5173ea1fc309593a37eb54a587100

**正式签收状态：`PASS`（已签收，锁定高风险代码提交 `a24223f2b3c5173ea1fc309593a37eb54a587100`）**

负责人于 2026-12-30 完成对 `main`（`b1d0522..a24223f`，无缝衔接已发布签收的 `v1.6.6` 打包提交 `b1d0522`）的三轮独立冷启动只读安全与工程代码审计及收敛验证：
- **Round-1（`b1d0522..1c09b25`）**：3 份独立外部报告定位 3 项实质工程/边界缺陷与 2 项加固 Nit，全部于 `85db34d` 直指根因闭环；
- **Round-2（`b1d0522..85db34d`）**：独立报告 A 获 `PASS`（0B/0S/0N），独立报告 B（3 份并行样本中 2 份 `PASS`、1 份 `BLOCKED`）一致定位 1 项 4 行小缺口（`parseManifestStrict` 嵌套 `scopes[].scopeId`/`gitRef` 控制字符与非空校验），于 `a24223f` 补齐；
- **Round-3 终审签收（`b1d0522..a24223f`）**：获 **2 份独立冷启动外部红队实测 `PASS`**（报告 A `0 Blocker / 0 Should-Fix / 0 Nit`；报告 B `0 Blocker / 0 Should-Fix / 1 Nit`）、隔离 `git archive` 编译与全量 `323/323` 测试 + 长 `TMPDIR` `12/12 + 13/13` eval-gates + 6 幕沙箱演示全绿、全部红线零退化，达到 `PROC-01` 正式签收标准。

## 一、完整变更与三轮收敛审计链（`b1d0522..a24223f`）

1. **纳入提交清单**：
   - `3922cb3`：同步 `v1.6.6` Launch Kit 与风险登记册（仅文档）。
   - `e871a56`：清理全部 11 处 `src/` 与 `test/` 既有死代码（含 `src/adapters/setup.ts` 两处 `oxlint` 诊断，保留 `src/core/db/memory-repo.ts:1966` `this.#core.requireProject(input.projectId)` 校验调用）并在 `tsconfig.json:9` 启用 `"noUnusedLocals": true`；在 `src/ui/server.ts:130-148` 为 `sendJson` 增加 `closeConnection = false` 并在未消费 body 的早期错误拒绝路径返回 `Connection: close`（消除 Windows `fetch ECONNRESET`）；4 个 GitHub Actions 工作流升级至 Node 24 原生 `actions/checkout@v7` / `actions/setup-node@v7`；在 `evals/agent-bench/openai-compatible-runner.mjs:642-681` 新增有界流式错误体读取 `readBoundedResponseText`（关闭 `v1.6.6` Round-3 Nit-1）；在 `src/core/doctor/doctor.ts:183-279` 新增只读 symlink-safe、有界（512 条目）`probeDoctorStateHealth` 并在 `ac doctor --verbose` 展示脱敏后的 `State DB:` / `Backups:`。
   - `1c09b25`：在 `src/core/backup/backup.ts:1398-1522` 与 `src/cli/commands/backup-command.ts:222-260` 新增只读 `listProjectBackups` 与 `ac backup list [--limit 1..200]`（拒绝 symlink `backups/` 与 `backups/<projectId>/`、有界 512 扫描、畸形/篡改清单降级 `manifestValid: false`、孤立/软链文件跳过、按 `mtimeMs` 倒序）；在 `src/ui/html.ts:298-335` 为 `loadDoctor()` 新增纯 `textContent`（零 `innerHTML`）Runtime + State DB/Backups 健康展示。
   - `85db34d`：一次性闭环 Round-1 全部 5 项审计发现——`src/ui/server.ts:350-396` 重写 `readJsonBody` 为事件监听 Promise（超 `64 KiB` 时解绑监听 + `req.pause()`，移除 `req.destroy()` 并移除 `test/local-ui.test.ts:280-292` 的 `.catch()` 掩盖）；`src/core/scope/init.ts:638-695` 提取纯文件系统+Git、零 SQLite 打开的 `resolveLocalProjectBinding` 供 `listProjectBackups` 使用（`resolveBoundScope` 复用之并保留 `scopes` 行校验），并在 `src/core/doctor/doctor.ts:850-887` 保留只读 state 目录（`chmod 0555`）下的 `initialized: true` / `stateHealth` 并输出 `DOC-05 warn`；`evals/agent-bench/openai-compatible-runner.mjs:651-681` 引入 `reachedEof` 在 `finally` 中只要 `!reachedEof` 即 `await reader.cancel()`（修复 16/64 KiB 整除 `256 KiB` 时漏取消流的边界问题）；`src/core/backup/backup.ts:1057-1089` 与 `src/cli/commands/backup-command.ts:245` 拒绝顶层控制字符并净化 `createdAt`；`.github/workflows/release.yml:8-18` 收敛权限为 `contents: read` + `id-token: write` 并设 `persist-credentials: false`，`.github/workflows/perf-cross-os.yml:81` 升级 `actions/upload-artifact@v7`。
   - `a24223f`：闭环 Round-2 发现的嵌套 `scopes[]` 控制字符缺口——`src/core/backup/backup.ts:1097-1120` 拒绝非对象/数组 scope 条目及空或命中 `CONTROL_CHAR_RE`（`src/core/backup/backup.ts:45`）的 `scopes[].scopeId` / `scopes[].gitRef`，并在 `test/adoption-risk-observability-and-rules.test.ts:1126-1165` 补充 NUL/Bidi 回归断言。
2. **Round-1 审计发现与闭环（`b1d0522..1c09b25`）**：
   - 3 份独立报告均判 `BLOCKED`，共同定位：① Web UI 413 `readJsonBody` 先 `req.destroy()` 导致客户端收 `ECONNRESET` 且被 `test/local-ui.test.ts` `.catch()` 掩盖；② `listProjectBackups` 调用 `resolveBoundScope` 打开 `state.db` 产生 `-wal`/`-shm` 且在 `0555` 只读目录下失败（连带 `runDoctor` 误报未初始化）；③ `readBoundedResponseText` 恰好填满 `256 KiB` 边界时漏调 `reader.cancel()` 导致后台排空 2–4 MiB；④ 备份清单 `createdAt` 尾部 NUL 漏净化；⑤ `release.yml` 冗余 `contents: write`。全部 5 项均于 `85db34d` 根治。
3. **Round-2 审计发现与闭环（`b1d0522..85db34d`）**：
   - 报告 A（全量红队对抗实测）：**`PASS`**（`0 Blocker / 0 Should-Fix / 0 Nit`），全部 5 项闭环通过。
   - 报告 B（3 份独立并行样本，全量红队对抗实测）：2 份 **`PASS`**（0B/0S/1–2N）、1 份 **`BLOCKED`**（0B/1S/2N），3 份样本一致指出 `parseManifestStrict` 漏了对嵌套 `scopes[].scopeId` / `scopes[].gitRef` 的 `CONTROL_CHAR_RE` 校验（并附 `SECURITY.md` L0 列表缺 `ac backup list` 等 Nit）。该校验缺口于 `a24223f` 补齐，`SECURITY.md` 于发版打包提交同步补入。
   - 辅助工程记录 C：确认 0 代码缺陷（4 次 `strace` 零 `state.db` 打开、`0555` `doctor` 保真、4 组对齐流提前取消、CI 最小权限、核心红线全过；仅自报未跑完整漏洞对抗矩阵的证据缺口）。
4. **Round-3 终审签收与多评审校准（`b1d0522..a24223f`）**：
   - **独立外部终审报告 A（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 0 Nit`）。隔离 `git archive` + `npm ci` + `typecheck` + `323/323` 单测 + `6/6` evals + 长 `TMPDIR` `12/12 + 13/13` eval-gates + 6 幕演示全部退出 `0`；独立对抗探针实测 23 类恶意备份清单在 `listProjectBackups` 全判 `manifestValid: false` 且 `verifyProjectBackup` 全抛 `BACKUP_MANIFEST_INVALID`（合法备份零误杀）、`strace` 统计 `0555` 只读 `ac backup list` 打开 `.db/-wal/-shm` 次数为 `0`、Web UI 两条路由 6 组 413 变体（含 256 KiB 慢写 chunked）100% 返回 `413 + Connection: close` 零 `ECONNRESET`、`renderLocalUiHtml` 零危险 DOM API、16/64 KiB 对齐分块 2 MiB HTTP 400 提前取消（实发 `262–278 KiB`）且零 8/12-gram 密钥泄露、4 个工作流零 `@v4` 残留、Schema 10 / 6 键 manifest / 真实 stdio MCP 7 工具拒绝 `project_id` / `b1d0522` vs `a24223f` `staticPrefixSha256` 与 UTF-8 逐字节一致。
   - **独立外部终审报告 B（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 1 Nit`）。隔离副本全量门禁全部退出 `0`；独立探针实测 13 类恶意清单（覆盖必查 6 类 + 顶层 NUL/Bidi）在 `list` 与 `verify` 双路径 100% 拒绝且合法零误杀、CLI 文本/JSON 零 NUL/ESC/Bidi、`0555` 只读目录下无 sidecar 且 `state.db` 字节不变、两条 UI 路由 70 KiB fetch 与 256 KiB 慢写 chunked 全部 `413 + Connection: close` 零 `ECONNRESET` + `GET /api/doctor` `200`、16/64 KiB 对齐分块 2 MiB 提前取消（`262–278 KiB`）且零密钥泄露、MCP 7 工具拒绝 `project_id`、`base/target` 4 次运行 `staticPrefixSha256` 与 UTF-8 字节完全一致。
   - **辅助工程回归记录 C（工程核验，未执行漏洞对抗探测）**：自报 `BLOCKED`（`1 Blocker / 0 Should-Fix / 0 Nit`），其中 `B1` 明确标注为**验收证据边界声明，非代码缺陷**；其已实测的全部工程范围（`strace` 0 次 `.db/-wal/-shm` 打开、`0555` 只读 `ac backup list`、16/64 KiB 对齐 2 MiB 400 `cancelAt=262144` + `[REDACTED]` 零 8/12-gram 泄露、CI 权限与 `@v7`、Schema 10 / 6 键 manifest / MCP 7 工具 / `prime` 838 字节逐字节一致、`323/323` + `6/6` + `12/12 + 13/13` + demo）均确认 0 代码缺陷。其未覆盖的负例与 UI 慢写对抗矩阵已由终审报告 A（23 类清单 + 6 组 UI 413）与终审报告 B（13 类清单 + 双路 70 KiB/256 KiB UI 413）双盲独立完整实测并全部 `PASS`，故不构成放行阻断，特此透明留档。

## 二、非阻断 Nit 与既有观察项留档（逐项跟踪，无一遗漏）

| 项 | 来源 | 代码/文档锚点 | 说明与处置 |
| :--- | :--- | :--- | :--- |
| R3 新增仓库单元测试仅显式覆盖 2 类恶意 `scopes[]` 变体（`scopeId` NUL、`gitRef` Bidi） | Round-3 报告 B（Nit-1） | `test/adoption-risk-observability-and-rules.test.ts:1126-1140` | 运行时代码（`src/core/backup/backup.ts:1097-1119`）与两份独立红队探针（23 类 / 13 类）均已 100% 实测覆盖 ANSI ESC、空串、数组元素与顶层 NUL；非阻塞测试扩展项，留档至下次改动备份测试时顺手补全。 |
| `SECURITY.md` L0 能力矩阵未登记 `ac backup list` | Round-2 报告 B（024244 N-1） | `SECURITY.md:23` | **已在 `v1.6.7` 发版打包提交中同步补齐**。 |
| `listProjectBackups` 在 `>512` 截断场景下 `totalCount` 语义为已扫描收集数 | Round-2 报告 A（观察记录 3）、报告 B（024244 N-2） | `src/core/backup/backup.ts:1448-1450,1518`、`src/cli/commands/backup-command.ts:236` | 结果已显式带 `truncated: true` 及 CLI `[truncated]` 标记，行为安全有界；文案精细化可留作后续小版本 UX 优化，非阻塞。 |
| `ac prime --json` 期间 SQLite WAL 只读连接创建/触及 `-wal`/`-shm` sidecar | Round-2 报告 B/C（只读口径记录） | `src/core/scope/init.ts:690-695,729-730`、`SECURITY.md:23` | `base`（`b1d0522`）与 `target`（`a24223f`）行为完全一致，`state.db` 字节与仓库工作区零变更，属已文档化的 SQLite WAL reader 协议既有行为；`listProjectBackups` 则已做到严格零 SQLite 打开。 |
| `HEAD` 在审计阶段 `package.json` 版本仍为 `1.6.6` | Round-2 报告 A/B（观察/Nit-2） | `package.json:3` | 符合先审计锁定 `src/`、签收后零 `src/` 打包升版至 `1.6.7` 的既有发版流程，已随 `v1.6.7` 发版打包提交同步。 |

## 三、签收不变量快照（`a24223f`）

- **核心红线（`DEC-03`/`04`/`06`/`07`）**：
  - `SCHEMA_VERSION === 10`（`src/core/db/migrations.ts:21`）；`ALLOWED_MANIFEST_KEYS` 固定 6 键（`src/core/scope/manifest.ts:40-47`）；MCP 严格 7 个 `carry_*` 工具且无 `project_id` 切换（注入返回 `FORBIDDEN_MCP_ARGUMENT`）；`b1d0522` 与 `a24223f` 同夹具 `ac prime --json` `staticPrefixSha256` 与 `staticPrefix` UTF-8 字节逐字节一致。
  - `tsconfig.json:9` 启用 `"noUnusedLocals": true`；Web UI 413 与所有未消费 body 提前拒绝 100% 返回 `Connection: close` 且零 `ECONNRESET`，`renderLocalUiHtml` 零 `innerHTML`；`listProjectBackups` 经 `resolveLocalProjectBinding` 零 SQLite 打开并支持只读 state 目录；`readBoundedResponseText` 在任意非 EOF 退出路径无条件 `reader.cancel()`；`release.yml` 权限收敛为 `contents: read` + `id-token: write`。
- **验证基线（本机 + 两份独立隔离副本 + GitHub Actions）**：
  - `npm run typecheck`（含 `noUnusedLocals: true`）：PASS
  - `node --test "test/**/*.test.ts"`：**323 / 323 PASS**（38 suites，0 fail）
  - `npm run evals`：**6 / 6 PASS**（100% 静态前缀稳定）
  - `npm run test:eval-gates`（含长 `TMPDIR` 模拟）：**12 / 12 + 13 / 13 PASS**
  - `node evals/demo-60s.mjs`：All 6 Scenes Verified Live（零清理残留）
  - GitHub Actions CodeQL Run `52590667951`（`a24223f`）：**PASS**；前置 `85db34d` CI Run `52586645299`：`security-hygiene` **PASS**、`verify (ubuntu-latest)` **PASS**、`verify (windows-latest)` **PASS**（连续 3 轮 Windows CI 零 `ECONNRESET`）；`a24223f` CI Run `52590668039` 同步验证 3-OS（含 `macos-latest` 与 `windows-latest`）。
- **后续约束**：`v1.6.7` 发版包装提交仅触碰版本号、文档、本签收卡与 `ac export-index` 投影，**零 `src/` 运行时代码改动**；后续若再修改 `PROC-01` 高风险文件，不得继承本签收。
