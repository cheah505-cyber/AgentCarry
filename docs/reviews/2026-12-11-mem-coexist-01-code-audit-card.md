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

## 二、Codex 代码审计报告原文（待补录）

> 归档 Codex 完整输出。

---

## 三、GLM 代码审计报告原文（待补录）

> 归档 GLM 独立双盲完整输出。

---

## 四、交叉裁决与修复关闭记录（待补录）

- **共识缺陷（立即修复）**：
- **分歧辨析与否决项（附 `origin_why`）**：
- **修复提交与复测证据**：
