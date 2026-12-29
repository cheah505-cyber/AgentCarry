# v1.6.6 Setup Hardening, Multi-Host Diagnostics, Direct-API Prompt-Cache Probe & Large-Repo Perf Baseline · PROC-01 正式签收决议

audited_range=997358fb1ca3c1c1427422548bc0fa56763c01f2..44ac1f41d8950155d8cfb75713137e6b73c8fda9

**正式签收状态：`PASS`（已签收，锁定高风险代码提交 `44ac1f41d8950155d8cfb75713137e6b73c8fda9`）**

负责人于 2026-12-29 至 2026-12-30 完成对 `main`（`997358f..44ac1f4`）的分段无缝拼合双盲独立冷启动只读安全与工程代码审计及收敛验证：
- **前段（`997358f..ba83b1b`）**：获 **2 份独立冷启动外部红队实测 `PASS`**（`0 Blocker / 0 Should-Fix`）；
- **后段（`ba83b1b..44ac1f4`）**：经 3 轮冷启动独立审计闭环，最终提交 `44ac1f4` 获 **2 份独立冷启动外部红队实测 `PASS`**（`0 Blocker / 0 Should-Fix / 1 Nit`）、隔离 `git archive` 编译与全量 `323/323` 测试 + 长 `TMPDIR` `12/12 + 13/13` eval-gates + 6 幕沙箱演示全绿、全部红线零退化，达到 `PROC-01` 正式签收标准。

## 一、完整变更与分段无缝审计链（`997358f..44ac1f4`）

1. **纳入提交清单**：
   - `2e7f003`：同步 `v1.6.5` 发版工具包与风险台账文档（仅文档）。
   - `ba83b1b`：关闭 `v1.6.5` 审计 Nit-1 与 Nit-2——`src/adapters/setup-merge.ts` 对全部 4 个合并出口强制合并后 UTF-8 `<= 128 KiB`（`MAX_SETUP_MERGE_BYTES`）上限，并对围栏外的非规范 `agentcarry:bridge:start|end` 畸形标记 fail-closed 返回 `manual_merge_required`。
   - `477fdcf`：放宽 `test/v160-m4-local-only-and-profile.test.ts` 与 `test/v160-m5-security-hardening.test.ts` 的 Windows-only 计时/子进程超时预算（POSIX 不变、安全断言零弱化）。
   - `6e52d02`：关闭前段审计发现的紧凑 JSON 卸载膨胀 Nit——新增 `serializeJsonWithinSetupLimit`（`src/adapters/setup-merge.ts:923-937`），覆盖 `.claude/settings.local.json`、`mcpServers` 与 OpenCode 卸载，优先 2 空格 pretty、超 `128 KiB` 自动回退紧凑 JSON 并保留 BOM/EOL，仍超限则 fail-closed；同步细化 `src/adapters/setup.ts` 拒绝文案。
   - `5224f85` + `d64754a`：扩展 `evals/perf-benchmark.mjs`（streaming `git fast-import` + `--dirty`）与 `.github/workflows/perf-cross-os.yml`（`50/10k/50k/100k` 规模档位及严格 `env:` 参数校验），并在 GitHub Actions 实跑回填 10k+15（三平台 PASS）与 100k+15（Linux / Windows NTFS PASS）延迟基线至 `docs/ac-adoption-risk-register.md`。
   - `8d5d3f2`：在 `evals/agent-bench/` 新增零依赖直连 API Prompt-Cache 遥测解析（`extractProviderUsage` / `summarizePromptCacheTurns`）与受控对比探针 `cli.mjs cache-probe`（对比真实 `ac prime` 静态前缀 vs 等长易变头部基线，支持 OpenAI / DeepSeek / Anthropic / Gemini 与诚实 `provider_omitted`）。
   - `fc2fd58`：`ac doctor` 新增只读无 shell 运行时探测（`probeDoctorRuntime` / `parseGitVersionString` / `isGitVersionSupported`，校验 Node `>=24` 与 Git `>=2.31`）与 `--verbose / -v` 输出（展示 `Runtime` 与逐文件 `Rule Source Inventory`，默认仍紧凑）；`ac setup` 预览与 `--apply` 升级状态计数与分项排错引导。
   - `ffec540`：闭环后段 Round-1 全部 7 项审计发现与跨 OS 长 `TMPDIR` CI 失败（提升自检 loopback `minPrefixChars` 至 `8000`、`--provider custom` 回退读取 `API_KEY ?? CUSTOM_API_KEY` + CLI 子进程测试、修正 Anthropic `input_tokens` 语义并支持 Gemini REST camelCase、HTTP 错误体脱敏、`parseGitVersionString` 前置 `sanitizeTerminalInline`、`setup` 预览/apply 分项提示）。
   - `44ac1f4`：闭环后段 Round-2 全部 5 项审计发现（新增 `truncateRedactedErrorSnippet` 先完整脱敏再截断且保留完整 `[REDACTED]` 标记、`renderPromptCacheProbeMarkdown` 渲染 `## Infra Errors` 与 `` `error (<CODE>)` ``、`cli.mjs cache-probe` 在 `infraError` 时退出码 `1`、补齐 `CUSTOM_API_KEY` 报错提示与 README、统一 `src/adapters/setup.ts` 5 处超限/不可读拒绝文案）。
2. **前段审计签收（`997358f..ba83b1b`）**：
   - **独立外部报告 A**：**`PASS`**（`0 Blocker / 0 Should-Fix / 0 Nit`）。
   - **独立外部报告 B**：**`PASS`**（`0 Blocker / 0 Should-Fix / 2 Nit`），所提 2 项既有边界 Nit（紧凑 JSON 卸载防膨胀、`AGENTS.md` 拒绝文案）均已于后段 `6e52d02` 与 `44ac1f4` 闭环解决。
3. **后段 3 轮收敛审计签收（`ba83b1b..44ac1f4`）**：
   - **Round-1（`ba83b1b..fc2fd58`）**：3 份独立评审定位 1 项长 `TMPDIR` 自检失败（与 macOS/Windows CI Run `52541828105` 同源）、2 项 Should-Fix（`--provider custom` 环境变量、`extractProviderUsage` Anthropic 口径）与 4 项边界/提示项，全部于 `ffec540` 修复。
   - **Round-2（`ba83b1b..ffec540`）**：独立评审 A 裁决 `PASS`（0B/0S/1N：`[REDACTED]` 在 800 字节处可能被截断）；独立评审 B 定位 2 项 Should-Fix（`cache-probe` Markdown/默认 CLI 吞掉 `infraError` 且退出 0；HTTP 错误体先 4096 预截断导致 4008 字符超长密钥残片泄露）与 2 项 Nit（`CUSTOM_API_KEY` 提示、`setup.ts` 5 处超限文案），全部于 `44ac1f4` 根因修复。
   - **Round-3 终审签收与多评审校准（`ba83b1b..44ac1f4`）**：
     - **独立外部终审报告 A（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 1 Nit`）。隔离 `git archive` + `npm ci` + `typecheck` + `323/323` 单测 + `6/6` evals + 长 `TMPDIR` `12/12 + 13/13` eval-gates + 6 幕演示全部退出 0；独立探针覆盖偏移 `788..822`（70/70）+ 完整报告（18/18）+ 超 4200 字符 JWT 密钥（2/2）+ 重复密钥（2/2）+ `catch` 分支（1/1）+ 异步 CLI 14/14 组合 + 4/4 超限 `setup` fail-closed + 紧凑 JSON 卸载 + ANSI/Bidi Git 版本净化 + `perf-cross-os.yml` 14 组校验 + MCP stdio 7 工具 + `ba83b1b` vs `44ac1f4` `staticPrefixSha256` 逐字节一致。
     - **独立外部终审报告 B（全量红队对抗探针实测）**：**`PASS`**（`0 Blocker / 0 Should-Fix / 1 Nit`）。隔离副本全量编译、测试与长 `TMPDIR` eval-gates 全部退出 0；独立探针实测 78/78 脱敏边界用例（含 4008 字符超长密钥与 `788..822` 全偏移零 8/12-gram 泄露）、7/7 CLI 模式退出码与错误披露、4/4 超限 `setup` 零字节变更、MCP stdio 7 工具（含 `carry_prime({project_id})` 拒绝）、`ba83b1b` vs `44ac1f4` `staticPrefixSha256` 逐字节一致与 `perf-cross-os.yml` 7 组非法输入全 exit 2。
     - **辅助评审记录 C（部分功能/契约复核，未执行密钥回显对抗探针）**：自报 `BLOCKED`（`1 Blocker / 0 Should-Fix / 0 Nit`），其中 `B-01` 明确标注为**自身验收证据缺口（未运行密钥回显对抗矩阵），非代码缺陷**；其已实测的全部范围（CLI 400/500/200 退出码与报告格式、`CUSTOM_API_KEY`、3/3 超限 `setup`、Schema 10、6 键 manifest、7 工具 MCP、`prime` 逐字节一致、Git 版本净化、`perf-cross-os.yml`、323/323、12/12+13/13、demo）均确认 0 代码缺陷。其未覆盖的密钥回显对抗矩阵已由终审报告 A（70+18+5 例）与终审报告 B（78 例）双盲独立完整实测并全部 `PASS`，故不构成放行阻断，特此透明留档。

## 二、非阻断 Nit 与既有观察项留档（供后续小版本按需跟进）

| 项 | 来源 | 代码锚点 | 说明与处置 |
| :--- | :--- | :--- | :--- |
| HTTP 非 2xx 错误响应体读取未设最大字节上限 | Round-3 报告 A（Nit-1）与报告 B（Nit-1） | `evals/agent-bench/openai-compatible-runner.mjs:621-640,661` | 为避免先截断再脱敏导致超长密钥残片泄露，`requestChatCompletion` 现对 `await response.text()` 先完整脱敏再截断至 800 字符；若用户显式配置的远端异常返回数百 MB 错误体可能造成瞬时内存占用。仅面向可选评测脚本中的显式配置端点，非安全阻断，留档供后续按需改为有界流式窗口脱敏。 |
| `src/adapters/setup.ts` 两处既有未使用符号（`oxlint` 诊断） | 负责人静态扫描复核（2026-12-30） | `src/adapters/setup.ts:20`（`readSmallRegularFileUnderRoot`）、`src/adapters/setup.ts:426`（`MAX_CONFIG_PROBE_BYTES`） | 经 `git blame` 核实均引入自历史提交 `f755936`（2026-12-09），属既有死代码、零运行时影响。为严守 `v1.6.6` 锁定提交 `44ac1f4` 零 `src/` 改动原则，按负责人决议留档至 `v1.6.7` 首次改 `src/` 时清理。 |
| `ac prime --json` 期间 SQLite 打开 WAL 伴生 `-wal`/`-shm` | Round-3 报告 B（非缺陷观察） | `test/v141-p0-verify-mcp-stats.test.ts:900` | `base` 与 `target` 行为完全一致，`state.db` 字节哈希与仓库工作区零变更，属 SQLite WAL 打开既有行为。 |

## 三、签收不变量快照（`44ac1f4`）

- **核心红线（`DEC-03`/`04`/`06`/`07`）**：
  - `src/core/db/`、`src/core/verify/`、`src/mcp/`、`src/ui/`、`src/core/prime/` 与 `.agentcarry/project.toml` 在 `ba83b1b..44ac1f4` 零改动；`SCHEMA_VERSION === 10`（`src/core/db/migrations.ts:21`）；`ALLOWED_MANIFEST_KEYS` 固定 6 键（`src/core/scope/manifest.ts:40-47`）；MCP 严格 7 个 `carry_*` 工具且无 `project_id` 参数；`ba83b1b` 与 `44ac1f4` 同夹具 `ac prime --json` `staticPrefixSha256` 逐字节一致。
  - `ac doctor` 运行时探测严格使用无 shell 只读 `execFileSync("git", ["--version"])` 并经 `sanitizeTerminalInline` 净化；`ac setup` 合并/卸载与超限文件全链路 fail-closed（`<= 128 KiB`）；评测缓存探针维持 `> 60%` 与 `delta > 60pp` 硬阈值，零弱化。
- **验证基线（本机 + 两份独立隔离副本 + GitHub Actions）**：
  - `npm run typecheck`：PASS
  - `node --test "test/**/*.test.ts"`：**323 / 323 PASS**（38 suites，0 fail）
  - `npm run evals`：**6 / 6 PASS**（100% 静态前缀稳定）
  - `npm run test:eval-gates`（含长 `TMPDIR` 模拟）：**12 / 12 + 13 / 13 PASS**
  - `node evals/demo-60s.mjs`：All 6 Scenes Verified Live（零清理残留）
  - GitHub Actions CodeQL Run `52564589811`（`44ac1f4`）：**PASS**；CI Run `52564590208`（`44ac1f4`）：`security-hygiene` **PASS**（12s）、`verify (ubuntu-latest)` **PASS**（3m2s）、`verify (windows-latest)` **PASS**（11m55s，含 `typecheck`/`test`/`evals`/`test:eval-gates` 全绿）；`verify (macos-latest)` 两次均因 GitHub Actions macOS arm64 容量排队 15m1s 超时未获分配（非代码失败；发版 Tag 将同步触发 `release.yml` 与 `ci.yml` 复验）。
- **后续约束**：`v1.6.6` 发版包装提交仅触碰版本号、文档、本签收卡与 `ac export-index` 投影，**零 `src/` 运行时代码改动**；后续若再修改 `PROC-01` 高风险文件，不得继承本签收。
