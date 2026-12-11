# 阶段代码审计任务卡：AgentCarry `[MEM-COEXIST-01]` 实现后双盲代码与安全体检（Codex / GLM 通用）

> **使用说明**：将「一、给评审模型的只读代码复核指令」分别发给 **Codex** 与 **GLM** 做**实现后双盲只读代码复核**，收回完整结论归档至二/三节并裁决收口，作为 `v1.2.1` 发版前门禁。
> **措辞与脱敏纪律**：严格保持中性工程表述与零本机路径纪律；评审阶段禁止修改仓库内任何文件。

---

## 0. 本阶段检测范围

- **阶段名称**：`[MEM-COEXIST-01]` 内置/外挂记忆分层共存与 `DOC-07` 纯只读并发记忆源诊断（Part A + Part B 实现后代码审计）
- **涵盖任务 ID**：`[MEM-COEXIST-01]`（设计基线见 `docs/reviews/2026-12-11-memory-coexistence-review-card.md` §5 交叉裁决）
- **代码/提交范围**：基线 `1125eca` 至当前 `HEAD`（`git diff 1125eca..HEAD`），重点文件：
  - `src/core/doctor/memory-coexistence.ts`（新增核心模块：JSON/JSONC 解析器、白名单分类、指针白名单、`--claude-memory` 校验与 `DOC-07` 聚合）
  - `src/core/doctor/doctor.ts`、`src/core/index.ts`
  - `src/cli/commands/governance-commands.ts`、`src/cli/index.ts`
  - `src/adapters/codex-cli.ts`、`src/adapters/ecosystem-hosts.ts`、`src/adapters/index.ts`、`src/adapters/setup.ts`
  - `src/mcp/server.ts`
  - `skills/agentcarry/SKILL.md`、`README.md`、`README.zh-CN.md`
  - `test/memory-coexistence.test.ts`、`test/doctor-distill-import.test.ts`
- **本阶段必核验证命令**：
  - `npm run typecheck && npm test`（期望 79/79 PASS，14 suites）
  - `npm run evals`（期望 6/6 PASS，11/11 静态前缀稳定）
  - `node ./dist/cli/index.js doctor --skip-global-configs --json`（期望 0/0/0）
- **本阶段额外重点追问（3 条）**：
  1. `parseStrictJsoncObject` 与 `classifyExternalMemoryServer` 在极端或边界输入下（非法 Unicode 转义、特殊空白、原型键 `__proto__`/`constructor`、复杂启动器参数如 `npx -p` / `uv tool run` / `docker run` / `python -m`、`url` 非法或带凭据片段、已禁用配置）是否存在漏判、误判、异常逃逸或敏感信息回显？
  2. `validateClaudeMemoryProjectDir` 与 `readSelectedClaudeMemorySafe`（结合 `readSmallRegularBytesUnderRoot`）在 Linux / macOS / Windows 跨平台场景（祖先目录软链/junction、末端软链、大小写、保留设备名、超 64 KiB、仅前 200 行、严格整份指针白名单、`--skip-global-configs` 与 `ac ui` `/api/doctor` 门控）是否存在边界疏漏？
  3. Part A 规则桥（`renderAgentsRulesBridge` / `renderCursorRulesMdc` / `SKILL.md` / `setup.ts` matcher）与 MCP 描述变更是否完全满足 ≤ 80 tokens 增量、静态前缀零变化、既有 `setup` / `mcp` 契约无回归？

---

## 一、给评审模型的只读代码复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的资深系统工程师 + 防御性工程评审 + 测试架构师**。请对 `[MEM-COEXIST-01]` 已落地代码与测试执行**严格只读**验收复核，专门排查隐藏 Bug、覆盖不足的测试、违背设计裁决或架构红线的实现以及跨平台隐患。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line`、触发条件、实际后果与最小修复建议；未在目标平台实测的结论须显式标 `UNVERIFIED`。
- **禁止客套**：不写泛泛表扬，直接按严重度输出结论与证据。

### 2. 必读上下文（按此顺序）
1. `AGENTS.md`（全局红线）
2. `项目摘要.md`（L1 总地图与 `DEC-01~06` / `NO-01~03`）
3. `docs/reviews/2026-12-11-memory-coexistence-review-card.md` §5（本次开工前双盲裁决契约）
4. `git diff 1125eca..HEAD` 及第 0 节列出的全部源码与测试文件。

### 3. 五大必检维度

#### 维度 1：裁决契约与架构红线合规性
- 逐条核对是否 100% 兑现设计裁决（无 Part C 残留、`DOC-07` 仅 `info` 且至多 1 条聚合 finding、不扫 `~/.claude.json` 与全局 MCP、规则桥增量 ≤ 80 tokens、不改 SQLite Schema、不改 Prompt Cache 静态前缀）。

#### 维度 2：JSON/JSONC 解析器与外部记忆识别边界
- 逐行审视 `src/core/doctor/memory-coexistence.ts` 中的 `parseStrictJsoncObject`、`extractRunnerPackageTarget`、`classifyExternalMemoryServer`、`classifyUrlHost`：核查畸形 JSONC、边界数字/转义/注释、原型键、多级 runner 参数、禁用标记、超大/超深输入与防误报精度。

#### 维度 3：路径安全、跨平台隔离与全字段脱敏核验
- 逐行核查 `validateClaudeMemoryProjectDir`、`readSelectedClaudeMemorySafe`、`analyzeClaudeMemoryContent`、`inspectConcurrentMemorySources` 及 `doctor.ts`/`governance-commands.ts`/`ui/server.ts`：确认绝不触碰未授权宿主路径、绝不泄露 `env`/args/URL/正文/宿主路径/原始异常、严格遵循 `skipDefaultGlobalConfigs` 门控与退出码契约（非法 `--claude-memory` 返回 2、`DOC-07` 下 `--strict` 返回 0）。

#### 维度 4：测试真实性审视（Anti-Mock-Theater）
- 审视 `test/memory-coexistence.test.ts` 与 `test/doctor-distill-import.test.ts` 是否真实覆盖不变量与失败路径，列出 **至少 3 个仍漏测但高风险的边界用例**。

#### 维度 5：代码质量、可维护性与 `v1.2.1` 发版前风险
- 排查死代码、冗余逻辑、双语 README / CLI help 文案不一致以及可能影响 `v1.2.1` 打包发布的隐患。

### 4. 期望输出格式（中文，简洁犀利）

1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(file:line)` → `触发场景与后果` → `最小修复方案`。
3. **裁决契约与红线逐项核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 依据。
4. **漏测高风险用例清单**（≤5 条，可直接转化为 `test/` 单测）。
5. **`v1.2.1` 发版前风险提示**（≤3 条）。

---

## 二、Codex 代码审计报告原文（2026-12-11，结论：`BLOCK`）

- **放行结论**：`BLOCK`（Linux 隔离副本 79/79 单测、14 suites、6/6 evals 通过，但存在 1 Blocker + 3 High 须在 `v1.2.1` 前修复）。
- **Blocker**：
  - `B1`（维度 1/3）：`readSelectedClaudeMemorySafe` 先 `lstat` `.claude` / `projects` 再将 `realpath(projectsDir)` 作为授权根，存在检查与使用间目录替换重新授权缺口；应只授权一次可信宿主 home 并把 `.claude/projects/<dir>/memory/MEMORY.md` 整段交由 `readSmallRegularBytesUnderRoot`。
- **High**：
  - `H1`（维度 3/5）：`ac doctor --claude-memory -sample-project` 被 `parseArgs` 拒绝（exit 2），仅 `--claude-memory=-sample-project` 通过；帮助与 README 须展示 `--claude-memory=<dir>` 并补前导 `-` CLI 正例。
  - `H2`（维度 1/3）：指针白名单实际为子串命中（实测 `Project rules: run ac prime; also use yarn for all builds.` 被误判 `pointer_only`）；`non_pointer_lines` 实为窗口内全部非空行，前 200 行全空不能断言整份为空。
  - `H3`（维度 2）：MCP 分类未先校验声明形状且 runner 共用参数跳过规则，导致 `{mem0:{}}`、无效 URL、`https:mem0.ai`、`@example/supermemory-ui`、`npm --version mem0`、`python -c ... basic_memory`、`npx -p` 误判。
- **Medium / Low**：
  - `M1`：JSONC 行注释未在 CR 结束、磁盘解码未用严格 UTF-8、`parseStrictJsoncObject` 公开入口缺 128 KiB 上限检查。
  - `M2`：目录校验放行 Windows 保留名 `COM¹` 与禁用字符 `bad?name`。
  - `M3`：桥接与 `DOC-07` 只查 `Memory Boundary` 子串，会被注释/围栏里的字样欺骗，且存在两份 marker 常量。
  - `M4`：`SKILL.md` 新条款 84 tokens、MCP 描述增量 +18/+22 tokens 超目标，且共享文案未明确分开规范与状态并列出完整 MCP 工具名。
  - `L1`：新单测用例 1 未传 `globalConfigPaths: []` 仍触达默认全局读，且缺真实 `/api/doctor` HTTP 校验；`L2`：`package.json` 发版前需同步升级至 `1.2.1`。

---

## 三、GLM 代码审计报告原文（2026-12-11，结论：`PASS WITH MINOR FIXES`）

- **放行结论**：`PASS WITH MINOR FIXES`（79/79 单测、6/6 evals、0/0/0 doctor、3-OS CI `#48682936251` 全绿；0 Blocker / 0 High / 2 Medium / 9 Low）。
- **Medium**：
  - `M-1`（维度 2）：分类器三处确定性漏判——`uv run --with hindsight-mcp server.py` 把 `--with` 跳过、`=` 守卫早于版本规格剥离导致 `mem0ai==0.1.2` / `hindsight-mcp>=1.0` 不可达、`.gemini/settings.json` 远程字段 `httpUrl` 未读取。
  - `M-2`（维度 3）：`~/.claude` 或 `projects` 本身是软链时静默跳过，需在文档明确安全边界或放开。
- **Low**：
  - `L-1`：`governance-commands.ts` 中 `distill` 与 `import` catch 块存在多余 `InvalidClaudeMemoryDirError` 死分支。
  - `L-2`：超过 64 KiB 的 `MEMORY.md` 静默吞掉，应报告 `oversize=true` 而不读正文。
  - `L-3`：`docker run` 标志（`--restart`/`--publish`/`--label` 等）、`uvx -p 3.12`、`python -m hindsight_mcp`/`mem0.mcp_server`、私有镜像端口 `localhost:5000/...:tag`、前缀 `supermemory-mcp-*`/`zep-mcp-*`/`openmemory-mcp-*` 漏判。
  - `L-4`：`test/memory-coexistence.test.ts` 用例 1 缺 `globalConfigPaths: []`。
  - `L-5`：`parseStrictJsoncObject` 不应从 `src/core/index.ts` 对外导出（空原型返回易误踩）。
  - `L-6`：Boundary 标记双份定义且子串匹配过松。
  - `L-7`：MCP 描述改写了原首句且增量超 ~15 tokens。
  - `L-8`：CLI help 与 README 未列出扫描的 3 个文件、未说明 `/memory` 查目录名及 `--skip-global-configs` 覆盖行为。
  - `L-9`：`test/doctor-distill-import.test.ts:77` describe 仍写 `SG-DOC-01..06`；条款措辞可区分规范与状态。

---

## 四、交叉裁决与修复关闭记录（2026-12-11 全部关闭）

- **全部采纳修复（覆盖 Codex B1 / H1–H3 / M1–M4 / L1 + GLM M-1 / L-1..L-9）**：
  1. **根固定单次授权（关 Codex `B1`）**：`readSelectedClaudeMemorySafe` 改为仅规范化一次可信宿主 home，将 `.claude/projects/<dir>/memory/MEMORY.md` 整段交由 `readSmallRegularBytesUnderRoot`（消灭 `.claude`/`projects` 检查后二次 `realpath` 授权缺口）；捕获 `FILE_TOO_LARGE` 输出 `claude_memory=selected(oversize=true, max_bytes=65536)`（关 GLM `L-2`）。
  2. **前导短横线 CLI 兼容与完整文案（关 Codex `H1` + GLM `L-1`, `L-8`）**：`handleDoctorCommand` 增加 `normalizeDoctorArgs`，同时支持 `--claude-memory=<dir>` 与 `--claude-memory <dir>`（前导 `-` 不再被 `parseArgs` 误判为短选项）；帮助文案与双语 FAQ 统一展示 `--claude-memory=<dir>`、说明 `/memory`、列出 3 个扫描文件、注明 `--skip-global-configs` 与软链宿主目录边界；清除 `distill`/`import` 无效死分支。
  3. **整行指针白名单与诚实窗口口径（关 Codex `H2`）**：改为严格整行正则匹配并限制每类行数（拦截同行夹带规则如 `Project rules: run ac prime; also use yarn for all builds.`）；窗口外不妄断整份为空（`empty_within_window`），`detail` 字段改名为 `inspected_non_empty_lines`。
  4. **严格声明形状 + 分 runner 解析 + `httpUrl` 支持（关 Codex `H3` + GLM `M-1`, `L-3`）**：先校验非空 `command` 或严格 `http(s)://` URL（支持 `url`/`serverUrl`/`httpUrl`，拒绝 `{mem0:{}}` 与无双斜杠 `https:mem0.ai`）；为 `python`、`npx/npm/pnpm/bunx`、`uvx/uv/pipx`、`docker`、`node/deno` 编写独立语法提取器，修复 `--with`/`--from`/版本规格剥离顺序、`uvx -p`、`python -m` 点分/下划线模块、私有镜像端口 `:tag` 及精确包白名单（排除 `@example/supermemory-ui`、`npm --version`、`python -c`、`npx -p`）。
  5. **JSONC / UTF-8 / 导出边界与 Windows 禁用名（关 Codex `M1`, `M2` + GLM `L-5`）**：行注释遇 CR 或 LF 均终止；磁盘读取使用 `TextDecoder("utf-8", { fatal: true })`；解析器内置 128 KiB 检查并移出 `src/core/index.ts` 公开导出；目录校验补齐 `[<>:"/\\|?*]` 与 NFKC 设备名（拦截 `COM¹`、`CONIN$`、`bad?name`）。
  6. **单源条款、生效区识别与预算精确收敛（关 Codex `M3`, `M4` + GLM `L-6`, `L-7`, `L-9`）**：消除双份常量，`setup.ts` 与 `DOC-07` 共用 `hasActiveMemoryBoundaryRule`（剥离围栏代码块与 HTML 注释）；条款区分规范与状态并写明 `carry_memory_propose`/`carry_handoff_save`（78 tokens ≤ 80），`SKILL.md` 第 6 条同步 ≤ 80 tokens，MCP 两条描述保留原首句且增量各自 ≤ 15 tokens。
  7. **全套漏测回归与 HTTP `/api/doctor` 实测（关 Codex `L1` + GLM `L-4`, `L-9`）**：补齐 `globalConfigPaths: []`、全部负例/正例矩阵、CR 注释、非法 UTF-8、`oversize=true`、软链 `~/.claude`、前导 `-` CLI、Windows 保留名以及真实启动 `startLocalUiServer` 请求 `GET /api/doctor` 回归测试。
- **分歧裁决（附 `origin_why`）**：
  - **软链 `~/.claude` 布局（Codex `B1` vs GLM `M-2`）**：优先守住根固定防软链逃逸安全边界（采纳 Codex `B1`），同时在 help 与双语 README 明确告知软链 `~/.claude` 不扫描（回应 GLM `M-2` 可观测性诉求）。
  - **URL 主机名分类（Codex `H3` 建议删 vs GLM `M-1` 指出 Gemini `httpUrl`）**：收紧为严格 `^https?://` 规范 URL + 精确域名白名单（拒绝 `https:mem0.ai` / `mem0.ai.evil.example` / `evil-mem0.ai`）并同时支持 `httpUrl`，兼顾防误报与 Gemini 远程 MCP 检出。
- **修复提交与复测证据**：见本轮修复提交后的 `npm run typecheck && npm test`、`npm run evals`、全局 `ac doctor --skip-global-configs --json` 与 GitHub Actions 3-OS CI 记录。
