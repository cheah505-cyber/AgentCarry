# 阶段检测任务卡（多视角双盲代码复核）：AgentCarry v1.6.0 M4 + M5（OpenAI / GLM 通用）

> **使用说明**：本任务卡严格采用纯客观事实与中性工程措辞（不含引导结论、不含本机路径与凭据），用于同时分派 **OpenAI** 与 **GLM** 执行**独立双盲只读代码复核**。双方完成后，按决策卡第 6 项由非作者模型做“共识 / 分歧 / 独有盲点”三栏汇总，由项目作者最终拍板。

---

## 0. 本阶段检测范围

- **阶段名称**：`v1.6.0 M4`（零污染本地接入：`ac init --local-only` + `ac setup --apply --profile minimal|repo`）+ `v1.6.0 M5`（安全硬门槛第二拍收口：`SECURITY.md` 一页威胁模型与 L0–L3 分级表 + `secret-scanner.ts` 扩展 + 隔离副本反向变异测试 + 12 个 `child_process` 文件核查加固）
- **基线与变更范围**：
  - **M4 已提交范围**：`b00181b..bde4da0`（提交 `bde4da0`：`feat(m4): add ac init --local-only and ac setup --profile minimal|repo`）
  - **M5 当前工作树未提交变更**：`git diff HEAD` + 未跟踪文件（`test/v160-m5-security-hardening.test.ts`、`docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`）
  - **跨阶段联动参考（按需核对）**：`c768555..bde4da0`（M0–M4 全部本地提交）
- **本阶段涉及文件清单**：
  - **M4 源码与测试**：
    - `src/core/scope/local-exclude.ts`（新增）
    - `src/core/scope/init.ts`
    - `src/core/scope/path-safety.ts`
    - `src/core/index.ts`
    - `src/cli/commands/core-commands.ts`
    - `src/adapters/setup.ts`
    - `src/adapters/index.ts`
    - `src/cli/commands/setup-command.ts`
    - `test/v160-m4-local-only-and-profile.test.ts`（新增）
  - **M5 源码、文档与测试**：
    - `src/security/secret-scanner.ts`
    - `src/core/memory/anti-rot.ts`
    - `src/core/verify/verifier.ts`
    - `src/core/backup/backup.ts`
    - `SECURITY.md`
    - `test/v160-m5-security-hardening.test.ts`（新增）
    - `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`（新增）
  - **全仓 12 个 `node:child_process` 文件（M5 全量核查对象）**：
    - `src/adapters/host-native-mcp.ts`、`src/adapters/setup.ts`、`src/cli/approval-dialog.ts`、`src/core/backup/backup.ts`、`src/core/capsule/workflow.ts`、`src/core/doctor/doctor.ts`、`src/core/memory/anti-rot.ts`、`src/core/prime/recovery.ts`、`src/core/provenance/provenance.ts`、`src/core/scope/git-scope.ts`、`src/core/scope/local-exclude.ts`、`src/core/verify/verifier.ts`
- **必核验证命令（只读/隔离执行）**：
  - `git status --short && git log --oneline c768555..HEAD`
  - `npm run typecheck`
  - `npm test`
  - `npm run evals`
  - `npm run test:eval-gates`
  - `npm audit --omit=dev --audit-level=high`
- **本阶段额外重点追问（4 条）**：
  1. `src/core/scope/local-exclude.ts` 在并发初始化、`.gitignore` 覆盖回滚、软链/非 UTF-8/UTF-8 BOM/大小上限、linked `git worktree` 与 submodule 场景下，是否存在竞态、部分写入残留或误判？
  2. `ac setup [--apply] --profile minimal|repo` 与 `approvedPlan`/`planBinding`、交互 TTY、共享 Skill fail-closed、`--global`、`--uninstall` 的所有参数组合中，是否存在配置漂移、错误引导或意外改写仓库/用户目录的路径？
  3. `src/security/secret-scanner.ts` 新增正则是否存在回溯性能风险、合法凭证漏检边界、常见安全文本误报，以及与 `projectSafeVerificationOutput` 组合后的脱敏缺口？
  4. `test/v160-m5-security-hardening.test.ts` 的 5 项隔离副本反向变异测试是否真实有效（非空转/非语法报错伪通过/无工作区污染/跨 Linux-macOS-Windows 兼容），且 `SECURITY.md` 与 `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md` 的每条声明是否与磁盘源码逐条一致？

---

## 一、给评审模型的只读多视角复核指令

### 1. 角色与纪律
你是一名**严谨的系统架构师 + 防御性工程代码复核专家 + 测试架构师**。请对上述 M4 + M5 交付代码、测试与安全文档执行**严格只读**多视角代码复核，独立核查隐藏缺陷、边界条件遗漏、文档与代码不一致及测试盲区。

- **严格只读**：**禁止修改、创建或删除仓库内任何文件**，禁止执行 `git commit` / `git push` 或修改宿主全局配置。
- **事实优先与证据纪律**：每条结论必须基于磁盘源码与实测输出，给出精确 `file:line`、触发输入/状态、实际行为与最小修复方案；未实际运行验证的项必须明确标注 `UNVERIFIED`。
- **独立判断**：不要预设代码已通过检查，不要采信历史签收文档中的口头结论，全部对照当前磁盘代码重新核实；不写客套表扬。

### 2. 必读上下文（按顺序，切勿读取 `docs/sessions/*.transcript.jsonl`）
1. `AGENTS.md`（仓内红线与读序）
2. `docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（v1.6.0 M4/M5 正式决策与 DoD）
3. `git show bde4da0` 与当前工作树 `git diff HEAD` 及未跟踪文件
4. 上述第 0 节列出的 M4/M5 变更文件与 12 个 `node:child_process` 文件。

### 3. 四大独立复核视角

#### 视角 A：路径安全、子进程调用与并发回滚核验
- 逐文件核查全部 12 个 `node:child_process` 文件：确认 `shell: false`（以及 `ac verify` 人工审批验收命令的边界约束）、超时设置、环境变量净化（`buildSanitizedGitEnv` / `buildVerifiedHostChildEnv`）、位置参数 `--` 分隔与 Windows 工作目录解析行为。
- 逐行审视 `src/core/scope/local-exclude.ts`、`src/core/scope/init.ts` 与 `src/core/scope/path-safety.ts`：核查 `<commonGitDir>/info/exclude` 读写中的目录句柄固定、软链/FIFO 拦截、并发 `EEXIST` / `TARGET_MODIFIED_CONCURRENTLY` 收敛、SHA-256 验签回滚、UTF-8/BOM/CRLF/512 KiB 边界与失败时的零副作用保证。
- 核查 CLI 参数校验中是否严格执行“先做敏感信息扫描、后做错误输出”（防止未脱敏输入直接回显至 `stderr`）。

#### 视角 B：状态机、模式分层与跨模块一致性核验
- 核查 `ac init --local-only` 在干净仓、已追踪 `.agentcarry/`、暂存态、`.gitignore` 反向放行、unborn 仓、linked `git worktree` 下的状态转换，以及与 `ac verify`（含 `manifestDigest` 校验和 `--isolated-worktree`）、`ac prime`、`ac export-index`、`ac doctor`、`ac backup`、`ac restore` 的联动完整性。
- 核查 `ac setup` 的 `minimal` / `repo` 分层在只读预览、`--apply`、`--json`、交互 TTY、`--with-skill` / `--no-skill`、`--global`、`--uninstall`、`--host`、`--no-init` 全组合矩阵下的行为、`pathVisibility` 标注、`manualCommand` 建议及 `approvedPlan` / `planBinding` 一致性校验。
- 核查 `sanitizeSetupInspectForJson` 是否彻底剥离内部字段（`localOnlyInit`、`planBinding`、`contentToWrite`、`expectedSnapshot`、`nativeBinaryPath`、`nativeBinaryIdentity`）。

#### 视角 C：凭证扫描规则、反向变异测试真实性与文档事实一致性核验
- 核查 `src/security/secret-scanner.ts` 全部规则：检验正则线性复杂度（避免指数回溯）、前缀/后缀边界与豁免列表的漏检或误报、以及与 `projectSafeVerificationOutput` 组合后的脱敏效果。
- 核查 `test/v160-m5-security-hardening.test.ts`：确认 5 项变异测试是否真正验证了“基线通过 → 隔离副本精确移除门禁 → 原负面断言触发 `AssertionError`”，确认不存在工作区污染、伪通过或 Windows 兼容缺陷。
- 逐条对照源码核查 `SECURITY.md`（一页威胁模型、L0–L3 分级表、Windows ConPTY 边界、M1–M4 功能边界）与 `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`，找出任何过时、夸大或与代码实现不符的表述。

#### 视角 D：架构红线、防膨胀与发版前门禁核验
- 核查硬红线：`SCHEMA_VERSION` 保持 `10`（零迁移）、`ALLOWED_MANIFEST_KEYS` 零破坏性变更、`staticPrefixSha256` 逐字节稳定、MCP 保持 7 工具上限、零新生产依赖、`ac prime` 与只读 `ac setup` 零写盘。
- 审视代码是否存在冗余逻辑、死代码或会阻碍发版/3-OS CI 的隐患。
- 列出 **至少 3 个当前仍漏测但高价值的边界/故障用例**（可直接补入 `test/`）。

### 4. 期望输出格式（中文，简洁、结构化）

1. **总评结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + 3 句话内核心判断。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` / `Nit` 分级）**：每条必须包含 `视角` + `位置(file:line)` + `触发条件与实际后果` + `最小修复方案`。
3. **12 个 `child_process` 文件与硬红线核验表**：每项标 `PASS / PARTIAL / FAIL / UNVERIFIED` + 证据。
4. **文档与代码一致性差异清单**（`SECURITY.md` 与 M5 签收卡）。
5. **漏测高价值边界用例清单**（≥3 条）与 **推送 3-OS CI 前的风险提醒**（≤3 条）。

---

## 二、可直接复制发给 OpenAI / GLM 的独立双盲分派提示词

```text
请以严格只读模式对当前 AgentCarry 仓库执行 v1.6.0 M4 + M5 的独立多视角代码复核，严格遵循以下要求：
1. 先阅读 `docs/reviews/2026-12-25-v160-m4-m5-dual-blind-audit-card.md` 的第 0 节与第 1 节全部说明，按其中规定的必读顺序、四个复核视角（A 路径与子进程/并发回滚、B 状态机与 profile 分层一致性、C 凭证扫描/反向变异测试真实性/文档事实一致性、D 架构红线与发版门禁）及期望输出格式执行复核。
2. 禁止修改、创建或删除任何仓库文件，禁止执行 git commit / git push 或修改全局宿主配置。
3. 所有结论须对照磁盘实际代码（`git show bde4da0`、`git diff HEAD`、未跟踪的 M5 文件及全仓 12 个 `node:child_process` 文件）与只读测试/命令实测结果，给出精确 `file:line`、触发条件与最小修复方案；未实测项标 `UNVERIFIED`。
4. 不要参考或复述任何已有签收文档的口头结论，独立给出 `PASS` / `PASS WITH MINOR FIXES` / `BLOCK` 裁决及完整问题清单。
```

---

## 三、OpenAI 独立复核报告原文（已脱敏归档）

# AgentCarry v1.6.0 M4 + M5 独立多视角代码复核报告

**裁决：`BLOCK`** · 基线 `bde4da0` · 范围为 M4 提交与 M5 未提交工作树

合成 Telegram Bot 凭证经默认验收输出进入 `tasks` 和 `audit_events`；两个 linked worktree 并发初始化时，失败方能回滚成功方正在依赖的共享排除规则。另有已批准计划与执行动作不一致、初始化失败残留及只读命令产生 SQLite 边车文件等问题。五项独立变异探针均转红，但两项仍由下游门禁拒绝，且原套件与三平台发版验证尚未完成。

## 1. 复核范围、方法与证据边界

| 项目 | 复核基线 |
|---|---|
| 审计任务卡 | `docs/reviews/2026-12-25-v160-m4-m5-dual-blind-audit-card.md` 第 0 节及第一部分 |
| 决策依据 | `AGENTS.md`；`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md:16-19,31-32,38` |
| 分支与 HEAD | `main`，`bde4da0130bc28dc961af3dc6ccde1eb101751d5` |
| M4 | `b00181b..bde4da0`，核对 `git show bde4da0` |
| M5 | `git diff HEAD`、未跟踪的 M5 测试与技术声明；无独立 M5 提交 |
| 工作树 | 6 个已跟踪文件变更，153 行新增、39 行删除；3 个未跟踪文件，含任务卡、M5 测试及签收卡 |
| 运行环境 | Linux，Node.js 26.13.1，npm 12.2.3，Git 2.56.1 |
| 生产子进程 | `src/` 下 12 个 `node:child_process` 文件，逐文件复点 **25 个** `spawnSync` / `execFileSync` 直接调用点 |

本报告以磁盘源码、Git 差异和独立运行结果为依据，不将既有签收意见当作证据。以下 `file:line` 均相对仓库根目录，行号对应复核时工作树；仅检出该 HEAD 无法还原未提交的 M5。`.agentcarry/PROJECT_INDEX.md` 的既存差异不作为业务事实源。

**只读约束。** `package.json:61-65` 的 npm 脚本会构建 `dist/`，多项测试还会提交临时 Git 夹具。因此构建与动态探针在仓外副本、隔离 HOME 和临时目录中执行，并拦截 Git 提交、推送及全局配置写入。未改动原仓库文件、原仓库历史或全局宿主配置，未写入任务、记忆或交接；复核前后 `git status --short` 一致。报告本身单独保存在仓外。

**证据标记。** `PASS` 表示所列检查成立；`PARTIAL` 表示部分成立或仅有特定环境证据；`FAIL` 表示存在反例；`UNVERIFIED` 表示没有完成相应动态验证。故障注入和模拟 TTY 不等同于自然调度压力测试或真实终端实演。

### 1.1 必核命令

| 检查 | 结果 | 证据与限制 |
|---|---|---|
| `git status --short`、`git log --oneline c768555..HEAD` | PASS | 初末状态一致；本地 5 个提交为 M0–M4 |
| `git show bde4da0`、`git diff HEAD`、未跟踪文件核对 | PASS | 对照当前源码、测试、文档；未以历史裁决作为依据 |
| `git diff --check HEAD` | PASS | 无输出；不涵盖未跟踪文件 |
| `npm run typecheck` | PASS | 隔离副本 exit 0 |
| `npm test` | UNVERIFIED | 实际运行 241 项，51 通过、190 失败、0 跳过。173 条失败段含策略拦截标志，余下 17 条为夹具提交命令失败；不能据此判断原套件通过或产品出现 190 项回归 |
| `npm run evals` | UNVERIFIED | `evals/run-benchmarks.mjs:62` 的夹具提交被拦截 |
| `npm run test:eval-gates` | UNVERIFIED | `evals/agent-bench/harness.mjs:83` 的夹具提交被拦截；后续串联步骤未完整执行 |
| `npm audit --omit=dev --audit-level=high` | PASS | exit 0；1 条 `hono` Low，GHSA-fchq-xxfc-3c5m；未执行自动修复 |
| 三平台 CI、候选包安装及回滚 | UNVERIFIED | 未推送或运行远程 CI，未独立完成三平台实演 |

额外检查采用无需提交的 Git 仓库，覆盖 288 组 setup 参数、5 个隔离变异、linked worktree 交错、故障注入、凭证投影和 SQLite 落盘、核心命令联动。原始测试中的提交步骤并未在原仓库或隔离环境执行；替代探针结果单独报告。

## 2. 问题清单

共 **26 项**：Blocker 2、High 8、Medium 8、Low 5、Nit 3。A 为路径、子进程与回滚；B 为状态机与 profile；C 为凭证、变异与文档；D 为架构与发版门禁。

### Blocker

#### B-01 · C｜Telegram 标准 API URL 中的凭证进入持久化记录

- **位置：** `src/security/secret-scanner.ts:98,287-319`；`src/core/verify/verifier.ts:859-865,1316`；`src/core/db/task-repo.ts:942-947,1005-1011`；`src/cli/commands/workflow-commands.ts:552-573`。
- **触发与实测：** 验收命令失败，输出标准 `/bot<token>/…` 路径的 Telegram API URL。数字 ID 前要求 `\b`，但紧邻的 `bot` 与数字之间没有单词边界。独立合成 token 被识别，放进 API URL 后未被识别，投影保留原文。默认文本、未指定 `--show-output` 的 JSON 均出现合成凭证；只读查询确认 `tasks` 与 `audit_events` 均存在该值。仅使用合成样本，没有访问 Telegram 服务。
- **最小修复：** 增加 API URL 专用识别并校正独立 token 前置边界。把普通文本、默认 JSON、任务证据及事件快照均不含样本原文作为同一端到端验收条件。

#### B-02 · A/B｜失败 worktree 能撤销成功 worktree 正在使用的排除规则

- **位置：** `src/core/scope/local-exclude.ts:181-198,319-357`；`src/core/scope/init.ts:128-163`。
- **触发与实测：** 两个 worktree 共享 `commonGitDir/info/exclude`。A 的 `.gitignore` 有目录反向放行，A 写入托管块后、最终检查前，注入 B 的真实初始化。B 成功，`gitExcludeUpdated=false`，Git 状态为空。A 随后以 `LOCAL_ONLY_EXCLUDE_OVERRIDDEN` 失败并回滚；B 的状态变为 `?? .agentcarry/project.toml`。这是确定性交错复现，不是概率推断。
- **根因：** SHA-256 相同只能证明内容未变化，不能证明其他 worktree 尚未采用该规则。
- **最小修复：** 以 `commonGitDir` 为粒度短期互斥，覆盖检查、规则发布、manifest 创建及失败补偿；持锁后重新检查状态，禁止使已成功初始化的 worktree 失去排除规则。

### High

#### H-01 · B｜`approvedPlan` 未绑定完整选项和实际动作

- **位置：** `src/adapters/setup.ts:191-202,1566-1582,1631-1678,1699-1709,1917-1932,2061-2104,2127-2194`。
- **触发与实测：** SDK 预览包含初始化，执行改为 `includeInit:false` 仍初始化；预览选择 Cursor，执行改为 `hosts:[]` 仍生成 Cursor 和 AGENTS.md。已配置的 minimal 计划在 manifest 被强制暂存后仍返回 `skipped_already_configured`，新预览则为 `blocked`。保留 minimal 绑定但误用 repo 动作集合时实际生成 `.cursor/`、`AGENTS.md`。SDK 使用 minimal 计划卸载可移除 Cursor 配置，尽管 CLI 已禁止显式 profile 与卸载组合。
- **最小修复：** 绑定规范化的 hosts、初始化、Skill、global、操作类型；执行前核对重新推导的动作集合和实时 Git 状态。minimal 在执行层再次拒绝仓内配置动作，卸载使用独立计划。

#### H-02 · A/B｜最终 Git 探针异常不回滚，且并发暂存未被拒绝

- **位置：** `src/core/scope/local-exclude.ts:319-370`。
- **触发与实测：** 写入后模拟第二次 `ls-files` 失败，抛出 `LOCAL_ONLY_GIT_PROBE_FAILED` 但 exclude 保留修改。最终检查前并发暂存 `.agentcarry/` 文件，初始化仍成功，状态为 `A  .agentcarry/staged`。最终探针在回滚保护之外，且只判断 `ignoredByGit`。
- **最小修复：** 将整个后置探针和 tracked/ignored 不变量纳入统一异常处理；在 B-02 的互斥范围内安全补偿，报告回滚未完成的情况。

#### H-03 · A/B｜初始化后半段失败及独占发布部分写入留下残留

- **位置：** `src/core/scope/init.ts:137-188,241-243`；`src/core/scope/path-safety.ts:502-529,548-556`。
- **触发与实测：** 以普通文件作为 HOME 路径，初始化返回 `ENOTDIR`，manifest 和 exclude 均已写入。首次发布 exclude 时模拟写入 3 字节后 `ENOSPC`，发现遗留 3 字节临时文件。现有临时文件清理主要覆盖 link 阶段，不覆盖此前写入异常。
- **最小修复：** 提前检查可确定的 HOME/DB 路径错误；用完整 `try/finally` 包围临时文件写入与发布。按阶段记录资源所有权，仅补偿本次创建且未被采用的内容，不删除已有或共享状态。

#### H-04 · C｜多类合法凭证边界漏检或只脱敏一部分

- **位置：** `src/security/secret-scanner.ts:41-57,92-119,132-168`。
- **触发与实测：** 达长度下限且以 `-` 结束的合成 GitLab token 完全漏检；超过下限时可能遗留末尾字符。带 API 版本的 Discord webhook、密码含 `$` 的数据库 URI、大写协议、超出密码长度窗口的 URI、标准 PGP 私钥块标题均未被识别。localhost URI 则因显式豁免保留原文，不能据此推断凭证必然安全。
- **最小修复：** 使用与字母表一致的边界；覆盖实际 URL 形式；区分模板占位符和密码中的合法字符；将写入阻断与展示脱敏的豁免策略分离，敏感输出优先遮蔽。

#### H-05 · A/C｜CLI 错误输出缺少去混淆复扫

- **位置：** `src/security/secret-scanner.ts:216-222,259-269,327-335`；`src/cli/commands/setup-command.ts:294-318,353-362`；`src/cli/shared.ts:28-29`。
- **触发与实测：** 合成凭证插入零宽字符后，verify 投影可遮蔽，非法 `--profile`、`--host` 的 stderr 却保留可还原内容。直接未拆分样本未回显；`init --slug` 和 `--budget` 的直接样本均在校验报错前被拦截。
- **最小修复：** 共享原文、清洗后、去混淆后三视图判定；参数、错误和写入路径一致使用，命中返回固定错误，不回显原输入。

#### H-06 · D｜`prime` 和只读 `setup` 不满足字面上的零文件写入

- **位置：** `src/core/scope/init.ts:260-264,325-328`；`src/core/db/node-sqlite-adapter.ts:59-75`；`src/core/prime/compiler.ts:1327`；`src/adapters/setup.ts:798-803`；`SECURITY.md:23`。
- **触发与实测：** 分别创建新的 WAL 项目，关闭初始化连接，确认初始没有边车文件。执行 `prime --changed --json` 或 `setup --profile minimal --json` 后，均新建 `state.db-wal`（0 B）和 `state.db-shm`（32768 B）。`readOnly:true` 确实存在；`init.ts:263-264` 也说明了 SQLite 读者协议的副作用。未据此认定业务数据被修改。
- **最小修复：** 若红线是严格零文件写入，采用能正确观察活跃 WAL 的一致只读快照方案并验证并发写者场景。若实际要求是零业务写入、零迁移，须作者明确批准语义并同步文档与测试。不能忽略活跃 WAL 换取表面零写盘。

#### H-07 · B｜minimal 允许状态数据库进入 Git 工作树

- **位置：** `src/core/scope/init.ts:72-95,169-186`；`src/adapters/setup.ts:529-531,928-938`；`src/cli/commands/setup-command.ts:153-173`。
- **触发与实测：** 指定仓内未被忽略的 `--home`，minimal 初始化返回成功，Git 列出 `state/projects/<id>/state.db` 及 `-shm`、`-wal`。预览不列实际数据库位置，存在误提交本地状态的风险。
- **最小修复：** 预检规范化后的有效 HOME、数据库与备份目录；默认拒绝会暴露给 Git 的仓内位置，在预览中显示实际状态存储目录。

#### H-08 · B/D｜minimal 失败或未初始化时仍给出整目录删除建议

- **位置：** `src/adapters/setup.ts:416-420`；`src/cli/commands/setup-command.ts:228-233`。
- **触发与实测：** `.agentcarry/` 已有暂存文件导致初始化被拒绝，输出仍提示手动删除整个 `.agentcarry/`。`--no-init` 同样出现提示，未区分既有文件及 linked worktree 的共享 exclude。未执行删除。
- **最小修复：** 按实际成功动作及所有权生成提示；仅提示处理确认属于本次创建的资源，不建议整目录删除，并标明共享规则可能被其他 worktree 依赖。

### Medium

#### M-01 · A｜已忽略快速路径跳过 exclude 安全检查

- **位置：** `src/core/scope/local-exclude.ts:181-198,205-218,241-272`。
- **触发与实测：** `.gitignore` 已忽略 `.agentcarry/` 时，即使 exclude 是软链或含非法 UTF-8，初始化仍成功；未观察到改写软链目标。与 `SECURITY.md:56` 无条件拒绝的表述不符。
- **最小修复：** 若要求始终拒绝，提前检查；否则限定为需要改写时拒绝，并区分忽略来源。

#### M-02 · A｜最后一次比较与替换、删除不是原子条件操作

- **位置：** `src/core/scope/path-safety.ts:651-652,679-681,740-741,754-755`。
- **触发与后果：** 并发编辑发生在最后的 inode/hash 检查与 `renameSync`、`unlinkSync` 之间，理论上可能覆盖或删除刚更新的文件。目录固定不等于目标文件原子比较替换。**UNVERIFIED：** 未动态复现这一微小窗口的数据损失。
- **最小修复：** 对自身写入实施共享锁，将外部编辑并发明确描述为乐观检查边界，不承诺绝对防护。

#### M-03 · B｜初始化失败后仍可能执行其他获授权的写入

- **位置：** `src/adapters/setup.ts:1725-1737,1796-1807,1810-1827,1917-1932`。
- **触发与实测：** minimal 初始化因暂存冲突失败，显式批准的共享 Skill 仍被安装，返回 `init-repo:failed` 和 `shared-skill:applied`。这不是未授权写入，而是部分成功语义；`repoInitFailed` 仅明确阻断全局 MCP 注册。
- **最小修复：** 对依赖初始化的动作设置失败阻断；若允许独立安装，要求显式 `--no-init` 或在预览中明确部分成功策略。

#### M-04 · B｜建议命令丢失原参数，改变执行范围

- **位置：** `src/cli/commands/setup-command.ts:138-148`；`src/adapters/setup.ts:1768-1774`。
- **触发与实测：** `setup --profile minimal --no-init --host cursor` 推荐 `ac setup --apply --profile minimal`，遗漏 `--no-init`、`--host`。生成逻辑也未保留 cwd、home、command 等选项。
- **最小修复：** 从规范化参数生成等价建议；无法安全重建时，仅提示应该增加哪个选项。

#### M-05 · B｜预览未列完整写入路径，非交互 global 预览仍调用外部探针

- **位置：** `src/cli/commands/setup-command.ts:153-173,367-377,545-547`；`src/adapters/setup.ts:928-938,1386-1399`。
- **触发与实测：** minimal 初始化动作只列 manifest，不独立显示实际 commonGitDir、实例标识和状态目录。隔离假宿主及拦截探针下，`setup --profile minimal --global --json` 返回 0，观察到一次宿主探测请求。未执行真实宿主修改。非 TTY 的 global 修改分支确实提前拒绝。
- **最小修复：** 列全写入目标，区分只读探测与审批后修改的权限及文档承诺。

#### M-06 · C｜变异测试只匹配通用断言错误

- **位置：** `test/v160-m5-security-hardening.test.ts:61-94`。
- **触发与后果：** 仅检查基线为 0、变异后非 0、无信号以及 stderr 含 `AssertionError`；其他准备阶段断言失败也可能满足条件。`includes` 不验证锚点唯一。当前五个实际锚点均唯一，未观察到语法错误伪通过。**UNVERIFIED：** 未另行制造无关断言错误来证明误判。
- **最小修复：** 对目标断言增加专用标识及实际/预期值校验；锚点必须恰好一次，显式检查子进程 error、signal 和退出码。

#### M-07 · C｜两项变异只证明错误码变化

- **位置：** `test/v160-m5-security-hardening.test.ts:207-244,329-382`；`src/mcp/server.ts:387-400`；`src/core/db/approval-repo.ts:1185`；`src/core/db/task-repo.ts:189-190`。
- **触发与实测：** 移除 MCP 参数禁用门禁后仍被未知参数门禁拒绝；移除审批 actor 检查后仍被下游策略门禁拒绝。测试确实转红，但不是跨域访问或非人审批实际成功的证据。
- **最小修复：** 保留错误码契约断言，另测跨作用域读取、审批回调执行和数据库状态变化。分列变异检出率与安全不变量覆盖率。

#### M-08 · A/D｜Windows 可执行文件及工作目录解析仍待补证

- **位置：** `src/adapters/setup.ts:564-598`；`src/adapters/host-native-mcp.ts:927-936`；`src/core/scope/git-scope.ts:55-87,103-107`；`src/core/verify/verifier.ts:404-410,1168-1172`。
- **触发与后果：** 运行时探针改为 `cwd:tmpdir()`，仍使用裸程序名和继承环境。宿主查找允许相对 PATH，Windows PATHEXT 可能选中不能直接由无 shell 调用的脚本入口。**UNVERIFIED：** 未在 Windows 复现错误解析或启动失败。
- **最小修复：** 统一可信绝对路径解析，分别处理原生程序与脚本入口，规范 Windows 环境变量名处理，补真实系统回归。

### Low

| 编号 | 视角与位置 | 触发及后果 | 最小修复 |
|---|---|---|---|
| L-01 | C · `src/security/secret-scanner.ts:57` | 实测 `docs/pypi-dependency-management-reproducibility-guide.md` 被识别为 PyPI token | 增加格式特征与安全文件名回归样本 |
| L-02 | A · `src/core/scope/local-exclude.ts:21-24,115-116` | 仅忽略 manifest 和导出索引就返回已忽略；实测其他 `.agentcarry/` 文件可见 | 区分两个核心文件和整个目录被忽略 |
| L-03 | A · `src/core/scope/local-exclude.ts:241-253,328-336` | 缺失 `info/` 且 `.gitignore` 反向放行时，回滚后新建空目录仍在 | 仅安全补偿本次创建且保持为空的目录 |
| L-04 | C · `test/v160-m5-security-hardening.test.ts:28-37,43-48,201-203` | 继承 TMPDIR、Git 环境并依赖 Windows junction；创建副本中途失败可能留目录。跨平台与中途失败动态表现 UNVERIFIED | 确保临时根在仓外，净化 Git 环境，扩大清理保护范围 |
| L-05 | B · `src/adapters/setup.ts:417-418,924-936` | 用户规则已忽略时仍显示由 `.git/info/exclude` 提供本地模式 | 按真实来源表述，不声称创建或拥有用户规则 |

### Nit

| 编号 | 视角与位置 | 实际问题及最小修复 |
|---|---|---|
| N-01 | C · `src/security/secret-scanner.ts:175-195` | 每条规则首次命中即 break，在当前唯一规则 ID 下 `seenRules` 重复防御；可改用规则 ID 唯一性测试 |
| N-02 | A · `src/core/scope/local-exclude.ts:183-187,223-227` | tracked 冲突逻辑与文案重复；统一检查及路径安全输出 |
| N-03 | B · `src/adapters/setup.ts:267` | 全局宿主注释只列部分宿主；改为引用正式支持集合 |

## 3. 十二个子进程文件核验表

下表 PASS 指所列源码调用契约，**不表示三个操作系统均已实演**。`execFileSync` 无显式 shell 时默认直接运行可执行文件；`ac verify` 明确把 shell 当作可执行文件，是另一个审批边界。

| 文件与调用位置 | 调用点 | 裁决 | 证据 |
|---|---:|---|---|
| `src/adapters/host-native-mcp.ts:930,1200,1478` | 3 | PARTIAL | `shell:false`、默认 10s、`buildVerifiedHostChildEnv`、身份复核；6/8 添加命令有 `--`，其余依赖命令校验。相对 PATH 与 Windows 待验证 |
| `src/adapters/setup.ts:465,487` | 2 | PARTIAL | `:457-460` 无 shell、3s、Git 净化、`--` 和 NUL 输入；`:564-598` 宿主路径未完全固定 |
| `src/cli/approval-dialog.ts:162` | 1 | PASS | `:41-43,101-114,141-149` 固定 argv、60s、`--no-markup`、`--default-cancel`、多视图扫描；继承桌面环境，仅 Linux zenity |
| `src/core/backup/backup.ts:349,1276` | 2 | PASS | 两处 `shell:false`、5s、净化环境、固定 Git 参数 |
| `src/core/capsule/workflow.ts:33,49` | 2 | PASS | 直接执行 Git，5s、固定参数、净化环境 |
| `src/core/doctor/doctor.ts:126` | 1 | PASS | 5s、净化环境，`:190-210` 调用参数固定 |
| `src/core/memory/anti-rot.ts:105` | 1 | PASS | `:24,105-111` 新增 5s 超时、净化环境、禁用自动 GC |
| `src/core/prime/recovery.ts:135,164` | 2 | PASS | 无 shell，共享 2s/1.5s 单调时间预算，`:307-312,350-358` 检查 ref、SHA 和终止符 |
| `src/core/provenance/provenance.ts:449,457,472,557` | 4 | PASS | 5s、净化环境，`:491-493` 将 limit 约束为 1–200 |
| `src/core/scope/git-scope.ts:103,367` | 2 | PARTIAL | 固定参数、5s 或剩余预算；`:55-87` 净化 Git 环境，Windows 大小写及程序解析待验证 |
| `src/core/scope/local-exclude.ts:72,91` | 2 | PARTIAL | `:53-59` 无 shell、5s、净化环境、`--` 和 NUL 输入；最终探针异常处置见 H-02 |
| `src/core/verify/verifier.ts:114,404,1204` | 3 | PARTIAL | Git 10s、14 个白名单运行时探针每项 3s、验收默认 120s + SIGKILL；人工批准命令明确经 shell，Windows 解析待验证 |
| **合计** | **25** | | **12 个生产文件** |

**验收路径核查：** `src/core/db/task-repo.ts:189-190,1045-1046` 限制策略写入；`src/core/verify/workflow.ts:592-617,634-675` 从已绑定任务读取策略并检查保护路径审批；`src/core/verify/verifier.ts:1115-1172,1204-1211,1250-1275` 在前置快照后通过 `/bin/sh -c` 或 `cmd.exe /d /s /c` 执行，随后重新采集快照。安全边界是可信策略与版本绑定，不是“所有验收命令均无 shell”。

## 4. 四个视角的专项证据与硬红线

### A. 路径、并发及故障

| 测试 | 结果 |
|---|---|
| 干净 unborn 仓初始化及重复初始化 | PASS，Git 状态为空，第二次不更新 exclude |
| 已暂存 `.agentcarry/` 文件 | PASS，拒绝；已提交 tracked 场景原样回归 UNVERIFIED |
| 根目录 `.gitignore` 反向放行 | PASS，普通情形恢复原 exclude；并发情形 FAIL，见 B-02 |
| 软链、非 UTF-8、NUL | PASS，普通写入路径拒绝；已忽略快速路径见 M-01 |
| FIFO | PARTIAL，拒绝，但先等待 Git 探针超时 |
| UTF-8 BOM、CRLF | PASS，保留原始字节及换行 |
| 追加后恰好 512 KiB / 超 1 字节 | PASS，分别成功 / 拒绝且原文件不变 |
| linked worktree 单独初始化 | PASS，使用无提交的 orphan worktree |
| 独立 Git 元数据目录 | PASS，单独 commonGitDir 生效，父仓 exclude 未变；不能替代真实 submodule 证明 |
| 已提交 submodule、隔离 HEAD 工作树完整链路 | UNVERIFIED |
| 跨 worktree 回滚、后置探针失败、部分写入清理 | FAIL，见 B-02、H-02、H-03 |

Linux 目录固定见 `src/core/scope/path-safety.ts:213-259,388-407`；非阻塞打开、普通文件和大小限制见 `:145-165,285-320`。主要问题是跨步骤互斥、所有权和失败补偿，不能据此否定已有的单文件防护。

### B. Profile、CLI 和业务联动

矩阵为 `2 profile × 2 JSON × 2 TTY × 3 Skill × 3 操作 × 2 global × 2 no-init = 288`。profile 为 minimal/repo，Skill 为默认、禁用或显式安装，操作为预览、应用或卸载。固定 `--host cursor`，隔离 HOME，模拟 TTY 拒绝响应；未使用真实宿主配置。exit 0 / 1 / 2 分别为 **144 / 24 / 120**。检查项内未发现未授权 Skill 写入、minimal 生成 Cursor 配置或内部字段泄漏。该矩阵不覆盖所有宿主、真实交互确认和 SDK 计划漂移。

`src/adapters/setup.ts:2566-2613` 的正常计划 JSON 投影实测未出现 `localOnlyInit`、`planBinding`、`contentToWrite`、`expectedSnapshot`、`nativeBinaryPath`、`nativeBinaryIdentity`。额外的拦截式 global 预览也未发现上述字段。

| 联动路径 | 结果 |
|---|---|
| local-only → prime，重复计算静态前缀 | PASS，摘要相同 |
| verify → 修改被忽略的 manifest → done | PASS，返回 1，证据过期；`src/core/verify/verifier.ts:499,534,757` |
| verify → 修改其他未纳入闭包的 ignored 文件 → done | 返回 0，说明并非任何文件变更都使证据失效 |
| export-index → Git 状态 | PASS，状态仍为空 |
| doctor、backup | PASS，命令返回 0 |
| 现有数据库恢复，无 `--force` | PASS，`RESTORE_TARGET_EXISTS` |
| 非交互 `restore --force` | 返回 0，正常恢复成功；与 L3 文档不符 |
| 已提交 HEAD 的 `verify --isolated-worktree`、真实 TTY 与 ConPTY | UNVERIFIED |

### C. 正则与反向变异

**性能抽样。** 使用近似匹配的长输入进行计时，不使用真实凭证。64 KiB、256 KiB、1 MiB 输入的扫描分别约 1、4、16 ms，输出投影约 2、9、35 ms。该输入未呈现指数回溯；这不是对全部正则、控制字符清洗及任意输入严格 O(n) 的证明。原 M5 的凭证样本与文档关键词测试在隔离副本运行通过。

**变异探针。** 原始测试在 `test/v160-m5-security-hardening.test.ts:234,280,317,353,418` 执行夹具提交，因此原样运行结果为 `UNVERIFIED`。另在仓外复制编译产物，复用原始变异、负面断言和探针逻辑，仅用无提交 Git 夹具替换对提交的依赖。五个锚点均恰好匹配一次，基线均为 0，变异后均为 1、无终止信号，并核对了实际 `AssertionError` 类型与观察值。

| 变异与测试行号 | 基线 → 变异 | 转红原因 | 裁决 |
|---|---|---|---|
| 禁止 MCP 参数 `:207-244` | 0 → 1 | 拒绝码变为 `UNKNOWN_MCP_ARGUMENT`，仍拒绝 | PARTIAL |
| 未绑定分支 `:256-283` | 0 → 1 | 未抛预期 `ScopeNotInitializedError` | PASS |
| setup 全局审批 `:291-321` | 0 → 1 | 未抛 `GLOBAL_WRITE_NOT_APPROVED` | PASS |
| 审批 actor `:329-382` | 0 → 1 | 拒绝码变为 `UNTRUSTED_ACCEPTANCE_POLICY`，仍拒绝 | PARTIAL |
| 验后失效 `:393-438` | 0 → 1 | 修改文件后，done 从预期 1 变成 0 | PASS |

**结论：** 无提交夹具中 5/5 检出指定源码变异，没有观察到语法错误冒充断言失败。两项是精确错误码契约变化，不能据此声称五项均已证明移除门禁后会发生越权。原测试跨 Linux/macOS/Windows 表现仍为 `UNVERIFIED`。

### D. 架构硬红线

| 项目 | 裁决 | 实际证据 |
|---|---|---|
| `SCHEMA_VERSION=10`、M4/M5 无新增迁移 | PASS | `src/core/db/migrations.ts:21`，与 `b00181b` 对比无差异 |
| manifest 白名单兼容 | PASS | `src/core/scope/manifest.ts:39-46`，仍为 6 个既有键 |
| `staticPrefixSha256` 稳定 | PASS | `src/core/prime/compiler.ts:454,814-821`，M4/M5 未改动该文件，同一输入摘要一致 |
| MCP 7 工具上限 | PASS | `src/mcp/server.ts:122,173,182,200,214,228,243` |
| 禁止模型自由切换项目 | PASS | `src/mcp/server.ts:58,387-400`，负面基线拒绝 |
| 零新生产依赖 | PASS | `package.json` 和 `package-lock.json` 无 M4/M5 差异 |
| 非交互共享 Skill 默认不写 | PASS | `src/adapters/setup.ts:1751-1775`，矩阵验证 |
| 非交互全局修改默认拒绝 | PASS | `src/cli/commands/setup-command.ts:383-390,558-565`，不等于预览不探测 |
| prime、只读 setup 严格零写盘 | FAIL | H-06，WAL 边车实测 |
| 高置信凭证不持久化 | FAIL | B-01，任务证据和审计事件均出现合成样本 |
| minimal 零仓库污染 | FAIL | B-02、H-01、H-07 |
| 三平台候选包干净安装和回滚 | UNVERIFIED | 无独立三平台运行结果 |

## 5. 文档与代码一致性差异

### 5.1 `SECURITY.md`

| 位置 | 磁盘事实及最小修订 |
|---|---|
| `:10` | “any post-verify edit”过宽。仅验证指纹和输入闭包覆盖的变更必然参与失效判断；普通 ignored 文件反例见第 4 节 B |
| `:13,35` | B-01、H-04 证明默认投影并非无遗漏；`src/cli/commands/workflow-commands.ts:179,552-564` 的 `--show-output` 显式允许原始流。区分默认投影、已知识别范围和原始输出 |
| `:14,43` | 目录句柄固定及乐观检查不是原子条件替换，见 M-02；注明非 Linux 回退能力差异 |
| `:23` | 绝不创建 sidecar 与 `src/core/scope/init.ts:263-264` 及实测冲突，见 H-06 |
| `:25` | `task done` 不是 CLI 独有；`src/mcp/server.ts:228,863-878` 的 `carry_task_done` 调用 `completeScopedTask`。区分执行验收命令与完成任务 |
| `:26,46` | L3 并非统一非交互非零退出。显式 `--with-skill` 可写，`restore --force` 非交互实测成功；`src/cli/commands/restore-command.ts:95,118` 直接传递 force。逐操作列出授权例外 |
| `:34` | 状态不全位于 HOME，另有仓库 manifest、Git 实例标识及 exclude；区分业务数据库与绑定元数据 |
| `:36` | 预览探针与修改操作的身份验证时机不同。`src/adapters/setup.ts:1387-1398` 即使预取身份为空仍调用探针，不能笼统声称所有探针都先完成身份验证 |
| `:42` | 如 manifest 包括项目 `project.toml`，则 0600 描述不准确。`src/core/scope/manifest.ts:539-543` 指定 0644，umask 022 下实测 0644。明确区分项目与备份 manifest |
| `:53` | `src/cli/commands/setup-command.ts:474-542` 在交互预览确认后可直接应用，非始终只读；实际计划也未逐一列出初始化目标 |
| `:55-56` | 已有 ignore 可跳过托管块及部分安全检查；跨 worktree 和后置失败存在回滚反例，见 B-02、H-02、M-01 |
| `:58` | 默认不写 Skill 成立，但非交互跳过可返回整体成功；区分 `manual_required` 和命令失败 |
| `:61` | 只有全局修改分支非 TTY 提前拒绝。`--global --json` 只读预览仍可请求探测，见 M-05 |

其他核对：`:37` 的 zenity、默认拒绝和不采用 kdialog 与 `src/cli/approval-dialog.ts:94-114` 一致；`:60` 的 7 个自动写入宿主和 Grok Build 例外与 `src/adapters/host-native-mcp.ts:37-54` 一致。`:68` 的 MCP 数量和禁止参数有对应实现。`:69` 的回环地址、Host/Origin、CSRF、带外 secret 和乐观检查见 `src/ui/server.ts:42-44,155-172,220-231,695-696,832-837,985-1010`；未进行真实浏览器复验。`:71-72` 的正常备份、拒绝覆盖、强制恢复已验证，所有并发故障和回滚分支为 `UNVERIFIED`。

### 5.2 M5 技术声明逐项核对

核对文件：`docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`。仅核技术事实，不引用其裁决。

| 位置 | 独立核验结果 |
|---|---|
| `:16-27` | 12 文件数量正确，直接调用点复点为 25；Windows 解析、探针失败回滚和跨 worktree 并发不能由调用参数检查证明 |
| `:27` | 当前验收 shell 调用在 `src/core/verify/verifier.ts:1204`；`cwd:tmpdir()` 仅证明工作目录变化，不足以证明所有 Windows 解析风险已排除 |
| `:35` | `src/core/db/types.ts:93` 默认 TTL 300000 ms；`src/core/db/approval-repo.ts:1185,1421-1422` 存在 actor、revision 和 action hash 检查 |
| `:36` | Web UI 主要静态门禁存在；完整动态复验 UNVERIFIED |
| `:37` | `src/core/capsule/checkpoint.ts:28-30` 与 `src/adapters/claude-code.ts:202-204,289-297` 支持 Hook 一分钟节流，但 prime 严格零写盘与实测冲突 |
| `:38` | 默认拒绝覆盖和强制恢复正常路径成立，见 `src/core/backup/restore.ts:1355,1374,1459-1472,1527-1534`；全部异常路径 UNVERIFIED |
| `:39` | profile 字段绑定存在，但未覆盖选项、动作集合、实时 index 漂移和共享回滚问题 |
| `:46-51` | 无提交夹具 5 项均转红，其中 2 项仍由下游拒绝；原夹具未完整执行 |
| `:52` | 绝对的线性与零误报声明超出样本证据；安全文件名误报、凭证漏检均已实测 |
| `:53-54` | 既往候选包安装与回滚未独立重演，UNVERIFIED |
| `:55` | 依赖审计结果可复现，1 个 Low，无 High 门槛失败 |
| `:62` | 实际领先 `origin/main` 5 个提交（M0–M4），M5 尚未提交。三平台测试矩阵不包括所有发版任务 |
| `:63` | Dogfooding 及后续版本发布状态 UNVERIFIED |

`.github/workflows/ci.yml:17-29` 为三平台测试矩阵；`:32-41` 的 audit 和 `npm pack --dry-run` 是 Ubuntu 独立任务；`.github/workflows/codeql.yml:19` 也只运行于 Ubuntu。三平台测试、包内容预览、候选包安装与回滚是三类不同证据，不能相互替代。

## 6. 高价值漏测用例

优先补入 `test/v160-m4-local-only-and-profile.test.ts` 和 `test/v160-m5-security-hardening.test.ts`，保留原有负面断言。

| 优先级 | 用例 | 必须成立的断言 |
|---|---|---|
| P0 | Telegram 标准 API URL 经失败验收命令 | 文本、默认 JSON、tasks、audit_events 均无合成凭证原文 |
| P0 | 两个 linked worktree 交错初始化，一方有反向 ignore | 失败方不能撤销成功方所依赖的规则，成功方状态仍干净 |
| P0 | exclude 发布后探针异常或并发暂存 | 不误报成功；保留他人变更，安全恢复本次资源 |
| P0 | minimal 计划混入 repo 动作或执行参数漂移 | 写入前拒绝；AGENTS.md 和宿主配置均不变 |
| P0 | 预览后 manifest 被加入暂存区 | apply 拒绝过期状态，不返回已配置 |
| P1 | HOME 直接或经软链解析进入工作树 | 不产生可提交的数据库及备份文件 |
| P1 | manifest 发布后 DB 打开、迁移或注册失败 | 原有资源不变，仅补偿本次未被采用的资源 |
| P1 | 独占写入中途 ENOSPC | 无部分目标或临时文件残留 |
| P1 | 无边车的 WAL 库与活跃 WAL 写者 | 按批准的只读语义断言文件变化，同时验证数据新鲜度 |
| P1 | 变异探针准备阶段发生无关 AssertionError | 不得计为目标门禁被检出 |
| P1 | Windows PATHEXT、junction、带空格路径、ConPTY | 不错误解析程序、不绕过交互审批 |
| P2 | 已有 ignore、无初始化、失败和共享 worktree 的卸载提示 | 不建议删除无所有权的目录或共享规则 |

## 7. 推送三平台 CI 前的风险提醒

1. **先修复已复现的安全及一致性问题。** 优先 B-01、B-02、H-01 至 H-03，随后关闭其余 High；以上反例必须变为回归用例，并确认正常用户规则、并发成功方状态和既有数据保持不变。
2. **明确读写与审批边界。** 决定零写盘的精确定义、非交互例外和恢复授权模型，保持活跃 WAL 读取正确性；同步修正文档、行为及断言，不以弱化测试换取通过。
3. **补齐真实发版证据。** 在获准创建隔离提交夹具的环境重跑完整测试、evals 和 eval gates。三平台分别执行候选包安装、初始化、升级或回滚，覆盖真实 Windows 终端与宿主解析，并绑定最终审核提交范围。

**最终裁决：`BLOCK`。** 在阻断问题关闭且上述门禁获得可复核证据前，不建议签收或发版。此报告未执行代码修复、提交、推送或发布。

---

## 四、GLM 独立复核报告原文（已脱敏归档）

# v1.6.0 M4 + M5 独立双盲只读复核报告（GLM-5.4）

- **复核日期**：2026-12-25
- **复核模型**：GLM-5.4（`glm-5.4`，provider `zai-coding-cn`），独立于作者与其他评审模型
- **复核依据**：`docs/reviews/2026-12-25-v160-m4-m5-dual-blind-audit-card.md` 第 0、1 节（四视角 + 期望输出格式）
- **代码基线**：`HEAD = bde4da0`（M4 提交）+ 工作树未提交 M5 变更（`git diff HEAD` 6 文件 + 未跟踪 `test/v160-m5-security-hardening.test.ts`、M5 签收卡、本审计卡）
- **只读声明**：全程未修改/创建/删除仓库任何文件，未执行 `git commit/push`，未改全局宿主配置。为避免 rebuild 仓内 `dist/`，先以 `tsc --outDir <tmp>` 全量编译并 `diff -rq -x '*.map'` 确认现有 `dist/*.js` 与工作树**字节一致**后直接运行测试；所有探针仅写 `mkdtemp` 临时目录。复核前后 `git status --short`、`dist` mtime、`HEAD`、`git stash list` 均未变，临时目录 0 残留。
- **本报告不含本机路径与凭据**；所有 `file:line` 为仓内相对路径，对应上述基线。

---

## 1. 总评结论：**PASS WITH MINOR FIXES**

M4/M5 代码在路径安全、SHA-256 验签回滚、子进程边界、凭证扫描线性度与反向变异测试真实性上全部实测通过，五条硬红线零退化，未发现 Blocker/High。唯一 Medium 是 `SECURITY.md` L0 行"never writes … sidecar files"的**夸大表述**（实测每条只读命令都会创建/触碰 `state.db-shm`），属文档事实修正而非代码缺陷。其余为 UX/误报/Nit 级：`--profile minimal` 静默丢弃 `--host`、FIFO 排除文件导致 5–8 s 卡顿且错误归因偏差、URL 凭证规则对 docker-compose 默认串与 `*.example.com` 子域误报。

---

## 2. 实测命令与证据

| 命令 | 结果 |
| :--- | :--- |
| `tsc --noEmit -p tsconfig.typecheck.json` | PASS（exit 0） |
| `node --test "test/**/*.test.ts"`（等价 `npm test` 去 build；dist 已证字节一致） | **241/241 PASS**（0 fail / 0 skipped），含 M4 7 项、M5 3 项 |
| `node evals/run-benchmarks.mjs` | 6/6 PASS，静态前缀稳定 100%，10.5% saved |
| `node evals/agent-bench/self-test.mjs && node --test evals/dogfood-self-test.mjs` | 11/11 + 10/10 PASS |
| `npm audit --omit=dev --audit-level=high` | exit 0（0 Critical/High/Moderate；1 条传递依赖 `hono` Low） |
| 5 个变异锚点在 `dist/` 中出现次数 | 各恰 1 次（`mcp/server.js`、`core/scope/init.js`、`adapters/setup.js`、`core/db/approval-repo.js`、`core/db/task-repo.js`） |
| 独立手工变异复现（隔离副本删 `if (!scopeRow)`） | 探针以真实 `AssertionError: Missing expected exception (ScopeNotInitializedError)` 转红，非语法报错；同时证实去守卫后 `resolveBoundScope` 对未绑定分支直接返回成功 |
| 15 组 `local-exclude` 边界探针 | BOM/CRLF 往返、非 UTF-8 拒绝、软链文件/目录拒绝、512 KiB 精确边界、unborn、submodule、8 进程并发、3 条回滚路径、零副作用均通过（FIFO 见 L-2） |
| 14 条 1 MB 病态输入 ReDoS 计时 | 全部 ≤ 34 ms（`projectSafeVerificationOutput` ≤ 62 ms），线性 |
| 7 条 CLI 参数密钥回显测试（`--profile/--host/--cwd/--slug/--budget/--command`） | 高置信密钥均不回显原值（`--host` 输出 "Sensitive detail redacted"） |
| 3-OS 实演、`npm pack` 干净安装/回滚实演 | **UNVERIFIED**（本机仅 Linux；签收卡自身亦标为待推送后执行） |

---

## 3. 问题清单

### Medium

**M-1｜视角 C/D｜`SECURITY.md:23` L0 行 + 签收卡 §二"`ac prime` 零写盘"**
- **触发条件与实际后果**：声明 "never writes SQLite or sidecar files"。逐命令快照 `~/.agentcarry/projects/<pid>/` 实测：`ac prime --changed` 首次创建 `state.db-wal`(0 B) 并创建 `state.db-shm`(32768 B)；此后 `ac prime --json`、`ac setup`（只读）、`ac doctor`、`task list`、`handoff list`、`memory list`、`events`、`stats` **每次**均重写 `-shm` mtime。代码自身已在 `src/core/scope/init.ts:262-264` 如实注释 "may create transient `-shm`/`-wal` sidecar files"，文档却写成绝对零写。后果：安全文档夸大（违 DEC-04/07 "不夸大"）。
- **最小修复**：L0 行改为 "no logical DB rows / repo files written; SQLite WAL readers may create transient `-shm`/`-wal` sidecars under `~/.agentcarry/`"；签收卡同步措辞。

### Low

**L-1｜视角 B｜`src/adapters/setup.ts:1020,1087,1160,1283,1377,1503,1517,1531`**
- **触发条件与实际后果**：所有宿主动作以 `profile === "repo"` 门控，但 `selectedHosts` 仍原样上报（`src/cli/commands/setup-command.ts:371`）。`ac setup --profile minimal --host claude-code --json` → `selectedHosts:["claude-code"]`、宿主动作 0 条、无任何提示。用户显式指定的宿主被静默丢弃，错误引导。
- **最小修复**：`inspectSetup` minimal 分支在 `selectedHosts.length > 0` 时追加一条 `manual_only` 提示动作（"repo-local host configs are skipped in --profile minimal; re-run with --profile repo"），或 CLI 输出一行 stderr 通知。

**L-2｜视角 A｜`src/core/scope/local-exclude.ts:91-99`（git 探测先于路径安全守卫）**
- **触发条件与实际后果**：`info/exclude` 为 FIFO 时，`inspectLocalOnlyGitState` 的 `git check-ignore` 阻塞读 FIFO，仅靠 `spawnSync` 5 s 超时脱出：`ac init --local-only` 实测 **5015 ms** 后抛 `LOCAL_ONLY_GIT_PROBE_FAILED`（"spawnSync git ETIMEDOUT"）；`ac setup --profile minimal --json` 因 `setup.ts:487-491` 再挂 3 s，实测 **8233 ms**。`src/core/scope/path-safety.ts:145-173` 的 `O_NONBLOCK` FIFO 守卫从未被触达。结果 fail-safe（FIFO 原样、manifest 未创建），但慢且错误归因为"git 探测失败"而非"非普通文件"。
- **最小修复**：`ensureLocalOnlyGitExcludeWithRollback` / `inspectLocalOnlyGitState` 在 spawn git 前先以 `lstat`/`readSmallRegularBytesUnderRoot` 预检 `info/exclude`，非普通文件立即抛 `LOCAL_ONLY_EXCLUDE_UNSAFE`。

**L-3｜视角 C｜`src/security/secret-scanner.ts:117-119`（URL 规则）+ `:141-152`（占位符判定）**
- **触发条件与实际后果**：两类常见安全文本误报。① docker-compose 默认串 `postgres://postgres:postgres@db:5432`、`mysql://root:password@mysql`、`mongodb://admin:changeme@mongo`、`redis://default:password@cache` 均 FLAGGED（占位符豁免仅识别单字符重复密码）；② RFC 2606 保留域仅豁免裸 `example.com`，`amqp://user:password123@mq.example.com` FLAGGED 而 `…@example.com` 放行（M5 测试安全样本恰好未覆盖子域）。`ac handoff save` / `memory add` 对极常见开发默认串 fail-closed 阻断。
- **最小修复**：① lookahead 扩为 `(?:[A-Za-z0-9-]+\.)*example\.com(?![A-Za-z0-9.-])`（`example.com.evil.org`、`localhost.prod.internal`、`127.0.0.1.nip.io` 近失样本实测仍被拦）；② 可选：URL 规则加精确全匹配占位密码集（`postgres`/`password`/`changeme`/`guest`/`admin`），与现有 `KNOWN_SAFE_EXAMPLE_TOKENS` 精确匹配策略一致，不引入子串豁免。

**L-4｜视角 C｜`SECURITY.md:23` L0 行列 "`ac setup` (non-TTY)"**
- **触发条件与实际后果**：非 TTY `ac setup --apply [--with-skill]` 是 CI/Agent 主写路径（写 `AGENTS.md`/宿主配置/用户 Skill）。L2 行虽列 `--apply`，但 L0 以 "non-TTY" 作限定词误导。
- **最小修复**：改为 "`ac setup` (non-TTY, without `--apply`/`--uninstall`)"。

### Nit

| # | 视角 | 位置 | 事实 | 最小修复 |
| :---: | :---: | :--- | :--- | :--- |
| N-1 | D | `src/core/scope/local-exclude.ts:377-381` + `src/core/index.ts:220` | `ensureLocalOnlyGitExclude` 公开导出在 `src/`、`test/`、`evals/` 零引用（死代码） | 删除或补测 |
| N-2 | A | `local-exclude.ts:343-351` + `src/core/scope/init.ts:167-240` | fresh-create 回滚仅删文件、留下空 `.git/info/`（实测 R2）；manifest 创建后的 DB 阶段失败不回滚 exclude（实测 R5，状态自洽、重跑收敛） | JSDoc 注明"回滚仅覆盖 manifest 创建阶段" |
| N-3 | A | `local-exclude.ts:281-289` | marker 在而 `/.agentcarry/` 模式行被删时报 `EXCLUDE_OVERRIDDEN`，文案 "likely negation rule" 误导（实测 T10） | 文案补"或模式行被移除" |
| N-4 | C | 签收卡 §一 #12 "L1202" | M5 自身在 `verifier.ts:405-406` 加 2 行后，验收 shell 的 `spawnSync` 已移至 `src/core/verify/verifier.ts:1204` | 更新行号 |
| N-5 | B | `setup-command.ts:309-318` vs `setup.ts:96-106` | CLI 内联 profile 校验，未复用 `validateSetupProfile`（当前一致，双处维护） | CLI 复用 adapter 校验 |
| N-6 | A | `local-exclude.ts:72-99` | `spawnSync` 未设 `maxBuffer`（默认 1 MiB），`.agentcarry/` 下追踪文件超量时以 `GIT_PROBE_FAILED`(ENOBUFS) 而非 `TRACKED_CONFLICT` 失败（仍 fail-safe） | 显式 `maxBuffer` |
| N-7（信息） | C | `secret-scanner.ts:296-316` | 首轮脱敏在去混淆之前，控制符切分的 ≥20 字符前缀被替换、残余片段透传（实测 R2）；残余非可用凭证 | 无需动作，备注 |

---

## 4. 12 个 `node:child_process` 文件与硬红线核验表

全仓 `grep "shell:\s*true" src` = **0**。

| # | 文件 | `shell` | 超时 | env 净化 | `--`/参数边界 | 裁决 | 证据 |
| :---: | :--- | :---: | :---: | :---: | :--- | :---: | :--- |
| 1 | `src/adapters/host-native-mcp.ts` | `false`×3 | 10 s (`:80`) | `buildVerifiedHostChildEnv` 锁 HOME/USERPROFILE、拒 9 类重定向 (`:92-195`) | 6/8 宿主 `--`；`validateSetupCommand` 禁前导 `-`/空白/`..`/密钥 | PASS | `:930-936,:1200-1206,:1478-1484` |
| 2 | `src/adapters/setup.ts` | `false` (`:458`) | 3 s | `buildSanitizedGitEnv`+`LC_ALL=C` | `ls-files -z --`；stdin 为固定常量路径 | PASS | `:465-491` |
| 3 | `src/cli/approval-dialog.ts` | `false`（冻结 `:44-48`） | 60 s | 继承桌面会话 env（DISPLAY 所需，设计如此） | 绝对路径 `zenity`，固定 argv `--no-markup --default-cancel`；正文前置密钥扫描 | PASS | `:69-88,:100-115,:162` |
| 4 | `src/core/backup/backup.ts` | `false`×2（M5 补） | 5 s | sanitized+`LC_ALL=C` | 仅字面量 | PASS | `:349-355,:1276-1281` |
| 5 | `src/core/capsule/workflow.ts` | 默认 false | 5 s | sanitized | 字面量 | PASS | `:33-38,:49-58` |
| 6 | `src/core/doctor/doctor.ts` | 默认 false | 5 s | sanitized | 字面量 | PASS | `:126-131` |
| 7 | `src/core/memory/anti-rot.ts` | 默认 false | 5 s（M5 补） | sanitized（M5 补）+`gc.auto=0` | 字面量 | PASS | `:105-112` |
| 8 | `src/core/prime/recovery.ts` | `false`×2 | 2 s / 1.5 s 单调预算 (`:31-32`) | sanitized | `refs/heads/`+`--`+SHA 正则 | PASS | `:135-141,:164-170` |
| 9 | `src/core/provenance/provenance.ts` | 默认 false | 5 s | sanitized | `limit` 1..200 (`:492`)，无用户位置参数 | PASS | `:449-476,:557-576` |
| 10 | `src/core/scope/git-scope.ts` | 默认 false | 5 s / 剩余预算 | sanitized | 字面量 | PASS | `:103-108,:367-375` |
| 11 | `src/core/scope/local-exclude.ts` | `false` | 5 s | sanitized+`LC_ALL=C` | `ls-files -z -- .agentcarry`；stdin 常量 | PASS | `:52-60,:72-99` |
| 12 | `src/core/verify/verifier.ts` | git 默认 false；运行时探针 `false`+`cwd: tmpdir()`（M5）；验收命令 `:1168-1170` **有意** `/bin/sh -c` / `cmd.exe /d /s /c` | 10 s / 3 s / 120 s+SIGKILL (`:28-29,42`) | sanitized | 验收命令受 `src/core/verify/policy.ts:361` 校验（长度/控制符/生命周期/空操作）+ `src/cli/commands/workflow-commands.ts:1248-1252` `--human-approved-policy` TTY 门禁；快照/基线绑定 | PASS（Windows `.cmd` 探针行为 **UNVERIFIED**） | `:114-119,:404-411,:1204-1212` |

**硬红线**

| 项 | 裁决 | 证据 |
| :--- | :---: | :--- |
| `SCHEMA_VERSION = 10` 零迁移 | PASS | `src/core/db/migrations.ts:21` |
| `ALLOWED_MANIFEST_KEYS` 零破坏性变更 | PASS | `git diff c768555 -- src/core/scope/manifest.ts` 为空；`:39-46` |
| `staticPrefixSha256` 逐字节稳定 | PASS（推断 + 实测） | `git diff b00181b -- src/core/prime/ src/core/scope/manifest.ts src/mcp/ AGENTS.md .agentcarry/project.toml` 为空，哈希输入未变；evals 11 次编译 `uniquePrefixHashes=1` |
| MCP ≤ 7 工具 | PASS | `carry_handoff_save/show`、`carry_memory_propose`、`carry_prime`、`carry_task_claim/done/list`，恰 7 |
| 零新生产依赖 | PASS | `git diff c768555 -- package.json` 为空；prod deps 仅 `@modelcontextprotocol/sdk` |
| `ac prime` / 只读 `ac setup` 零写盘 | **PARTIAL** | 仓内零写、DB 行零写；但每次创建/触碰 `~/.agentcarry/.../state.db-shm`（见 M-1） |
| 先扫描后输出 | PASS | `src/cli/commands/core-commands.ts:91-104`、`setup-command.ts:296-304` 均先 `scanFieldsForSecrets`；`parseBudgetFlag`/`rejectEmptyStringFlags`/`emitInvalidArgsError` 不回显原值 |
| `sanitizeSetupInspectForJson` 剥离内部字段 | PASS | 递归扫描 JSON 无 `planBinding/localOnlyInit/contentToWrite/expectedSnapshot/nativeBinaryPath/nativeBinaryIdentity/authorizedRoot/relativeTarget` |
| `approvedPlan`/`planBinding` 一致性 | PASS | `setup.ts:1632-1655` 双向 profile 绑定，实测两方向均 `APPROVED_PLAN_MISMATCH` |
| `--profile` × `--uninstall` / `--global` × 非 TTY / `--json` × `--global --apply` | PASS | `setup-command.ts:325-328,383-390,559-565`，实测均拒绝且零写 |
| 暂存态/已追踪 `.agentcarry/` | PASS | `ls-files` 列出 staged 文件 → `LOCAL_ONLY_TRACKED_CONFLICT` 并给出 `git rm --cached` 提示；untrack 后成功 |

---

## 5. 文档与代码一致性差异清单（`SECURITY.md` 与 M5 签收卡）

| # | 文档位置 | 文档表述 | 磁盘事实 | 级别 |
| :---: | :--- | :--- | :--- | :---: |
| 1 | `SECURITY.md:23` L0 | "never writes SQLite or sidecar files" | 每条只读命令创建/触碰 `-shm`（`init.ts:262-264` 已自述） | Medium |
| 2 | `SECURITY.md:23` L0 | "`ac setup` (non-TTY)" 只读 | 非 TTY `--apply` 写仓/用户 Skill | Low |
| 3 | 签收卡 §二 | "`ac prime` 零写盘" | 同 #1 | Medium（同 M-1） |
| 4 | 签收卡 §一 #12 | "L1202" | `verifier.ts:1204` | Nit |
| 5 | 签收卡 §一 #1–#12 超时/shell/env/参数声明 | — | 逐项核对一致：10 s / 3 s / 60 s / 5 s / 2 s·1.5 s / 5 s / 5 s / 5 s / 10·3·120 s；14 探针（`manifest.ts:22-37`）；6/8 `--`；9 类重定向变量；grok-build probe-only（`host-native-mcp.ts:53-55`）；"全仓零 `shell: true`" | PASS |
| 6 | `SECURITY.md` 威胁模型 / L1–L3 / ConPTY / Host Setup / MCP / UI / Backup 段 | `.ac-restore.lock`、`RESTORE_TARGET_EXISTS`、`consistent_snapshot\|raw_quarantine`、端口 47890、7 个自动写宿主、`--no-markup --default-cancel`、仅 zenity 排除 kdialog、`--show-output`、URL 规则范围 | 全部与 `src/core/backup/restore.ts:71,399,1185`、`src/ui/server.ts:42`、`approval-dialog.ts:100-115`、`workflow-commands.ts:452`、`secret-scanner.ts:25-121` 一致 | PASS |
| 7 | 签收卡 §三.4 / §四 | Linux pack 安装回滚实演 ALL_PASS；3-OS CI | 本复核未重跑 pack 演练（**UNVERIFIED**）；3-OS 待推送（**UNVERIFIED**，卡内已如实标注） | — |
| 8 | 签收卡 §三.2 "5/5 转红且 AssertionError，零改工作区" | — | 独立复现 1 项 + 全量运行 5/5；锚点各恰 1 处；`dist/` gitignored；探针仅写 `mkdtemp`；运行后 `git status` 不变、0 临时残留 | PASS |
| 9 | 决策卡 M5 DoD "作用域/审批/失效三项变异移除后测试 100% 转红" | — | 5 项变异（作用域 2、审批 2、失效 1）全红 | PASS |

---

## 6. 漏测高价值边界用例（≥3）与 3-OS CI 风险提醒

### 建议补入 `test/`（均已由本复核探针实证可行）

1. **FIFO at `.git/info/exclude`**：断言 < 1 s 内抛 `LOCAL_ONLY_EXCLUDE_UNSAFE`（现状 5 s `GIT_PROBE_FAILED`，对应 L-2）。
2. **真·跨进程并发**：N 个并行 `ac init --local-only`，断言恰 1 个 `gitExcludeUpdated:true`、marker 恰 1 次、用户规则保留、无 `.tmp` 残留、`git status` 为空（实测 8/8 通过，套件未覆盖）。
3. **两条写路径的回滚**：replace 路径（只读 `.agentcarry` → EACCES）与 fresh-create 路径（缺 `info/` → 回滚删 exclude）均断言字节级还原、无 `.tmp`、外部目录零写入；EEXIST-无赢家路径（`project.toml` 为目录）同样断言（实测 R1–R4）。
4. **unborn 仓 + submodule**（exclude 落 `.git/modules/<name>/info/exclude`，super 仓 `git status` 仍干净）+ **UTF-8 BOM / CRLF 混合往返**（实测 T3/T8/T9 通过；M4 套件仅覆盖 CRLF）。
5. **扫描器语义锚定**：将 `postgres://postgres:postgres@db:5432`、`*.example.com` 子域、`example.com.evil.org`、`localhost.prod.internal`、`127.0.0.1.nip.io` 作为显式 safe/unsafe 夹具，无论 L-3 如何拍板都固定下来。
6. **ReDoS 计时烟雾测试**：每规则 1 MB 病态输入 < 500 ms（实测 ≤ 34 ms），防止未来正则编辑退化。
7. **`ac setup --profile minimal --host <id>`**：断言输出显式提示宿主被跳过（对应 L-1）。
8. **只读 sidecar 不变量**：快照 `~/.agentcarry/projects/<pid>/` 前后，断言"零新文件"或将 `-shm` 预期写进测试（对应 M-1）。

### 推送 3-OS CI 前风险提醒（≤3）

1. **Windows `.cmd` 垫片 + `shell:false`**：`verifier.ts:404-411` 对 `npm/pnpm/yarn` 探针、`host-native-mcp.ts` 对 `findExecutableOnPath`（`setup.ts:583-605`，PATHEXT 含 `.CMD`）解析出的宿主二进制，在 Node ≥ 20.12（CVE-2024-27980 修复）下会 `EINVAL` → 探针恒 `ABSENT`、宿主注册 `execution_failed` 转 manual。预期 Windows 上 `verify_runtime_probes` 证据与 Linux 不同，CI 断言需容错。**UNVERIFIED**。
2. **非 Linux 路径安全回退分支**（`path-safety.ts` 便携分支：`lstat`+inode 复核、`linkSync`/`renameSync` 覆盖语义、`/tmp→/private/tmp` 规范化）本机仅 Linux `/proc/self/fd` 路径被执行；macOS/Windows 首次真实验证依赖 CI。
3. **M5 变异测试 Windows 细节**：junction `node_modules`、`git init -b main`（需 git ≥ 2.28）、SQLite 文件 `rmSync` 前须 `db.close()`（探针已做到）；若 runner 路径含空格/非 ASCII，`pathToFileURL` 已处理，建议 `ci.yml` 保留 stderr 可见性以区分 `AssertionError` 与其他失败类别。

---

## 7. 本复核未覆盖项（UNVERIFIED 汇总）

- 3-OS（ubuntu/macos/windows）GitHub Actions 实跑与 CodeQL。
- `npm pack` 隔离 tarball 干净安装 → `ac setup --apply --profile minimal` → `ac backup/restore --force` 回滚实演（签收卡声明 ALL_PASS，本复核仅重跑 `npm audit`）。
- Windows ConPTY 下 `isatty`/`cmd.exe /d /s /c` 引号行为、`.cmd` 探针 EINVAL 实际表现。
- `ac approvals watch --dialog` 真实 zenity 弹窗（无桌面会话）。
- 自用 Dogfooding 14 天复验（`DOGFOOD-14D` 进行中）。

---

## 8. 建议修复优先级

1. **立即（发版前）**：M-1、L-4（`SECURITY.md` 两处措辞，纯文档）；N-4（签收卡行号）。
2. **v1.6.0 内**：L-1（minimal 下 `--host` 提示）、L-2（FIFO 预检）、L-3（`*.example.com` 豁免 + 可选占位密码集）并同步补测用例 1/5/7。
3. **随手**：N-1 死导出、N-2 JSDoc、N-3 文案、N-5 复用校验、N-6 `maxBuffer`。

---

## 五、三栏交叉汇总（磁盘源码复核）与作者最终裁决

> 以下每一项均已对照当前磁盘源码（`bde4da0` + 未提交 M5 工作树）逐条核实；**项目作者为最终唯一裁决人**（决策卡第 6 项）。

### 5.1 总评对比

| 评审模型 | 裁决 | 问题统计 | 核心差异原因 |
| :--- | :--- | :--- | :--- |
| **OpenAI** | **`BLOCK`** | Blocker 2 / High 8 / Medium 8 / Low 5 / Nit 3（共 26 项） | 构造了 Telegram API `/bot<token>` 端到端实测、linked worktree 故障交错、SDK `approvedPlan` 漂移、`ENOSPC` 写入中断、零宽字符错误回显与文档逐句核对（注：其沙箱拦截了夹具 `git commit`，故原 `npm test` 标 `UNVERIFIED`） |
| **GLM-5.4** | **`PASS WITH MINOR FIXES`** | Blocker 0 / High 0 / Medium 1 / Low 4 / Nit 7（共 12 项） | 全量跑通 `241/241` 单测与 `evals`，重点验证了 15 组 `local-exclude` 边界、14 组 1 MB ReDoS 与 CLI 参数扫描；额外发现 `minimal --host` 静默丢弃、docker-compose/`*.example.com` 误报、死导出等 |

### 5.2 共识项（双方均指出，100% 磁盘实证，优先处理）

1. **`SECURITY.md:23` L0 与签收卡 §二“零 sidecar 写盘”表述夸大**（OpenAI `H-06` + GLM `M-1`）
   - 事实核对：`src/core/scope/init.ts:262-264` 已如实注释 WAL 读者协议会产生瞬态 `-shm`/`-wal` 边车文件；`SECURITY.md:23` 写成 `never writes SQLite or sidecar files` 与实测矛盾。
2. **`.git/info/exclude` 为 FIFO 时先触发 `git check-ignore` 阻塞 5–8 s 超时**（OpenAI §4.A + GLM `L-2`）
   - 事实核对：`src/core/scope/local-exclude.ts:91-99` 在调用 `path-safety.ts` 的 `O_NONBLOCK` 守卫前先执行了 `git check-ignore`，导致 FIFO 报 5 s 超时（`LOCAL_ONLY_GIT_PROBE_FAILED`）而非秒级 `LOCAL_ONLY_EXCLUDE_UNSAFE`。
3. **非 Linux 路径回退与 Windows `.cmd` / `PATHEXT` / ConPTY 实演仍为 `UNVERIFIED`**（OpenAI `M-08` + GLM §6 风险 1–3）
   - 事实核对：当前仅 Linux 本地实演，Windows/macOS 需待授权推送后在 3-OS GitHub Actions CI 补证；`verifier.ts:404-410` 与 `setup.ts:564-598` 在 Windows Node ≥ 20.12 下 `.cmd` 垫片 + `shell: false` 需注意 `EINVAL` 行为。
4. **M5 签收卡细节与 L0 `ac setup` 措辞偏差**（OpenAI §5.1/5.2 + GLM `L-4`/`N-4`）
   - 事实核对：`src/core/verify/verifier.ts` 验收 `spawnSync` 现位于 `:1204`（非 `L1202`）；`SECURITY.md:23` L0 行的 `ac setup (non-TTY)` 未限定 `without --apply/--uninstall`。
5. **fresh-create 回滚遗留空 `.git/info/` 目录**（OpenAI `L-03` + GLM `N-2`）
   - 事实核对：`src/core/scope/local-exclude.ts:343-351` 仅删除新建的 `exclude` 文件，不清理本次新建且仍为空的 `info/` 目录。

### 5.3 分歧项（双方判断不同，附 `file:line` 核实结论）

1. **安全扫描与 CLI 脱敏是否已达标**（OpenAI `B-01`/`H-04`/`H-05`/`L-01` vs GLM PASS + `L-3`）
   - **磁盘核实（OpenAI 命中真实漏洞，GLM 补充真实误报）**：
     - `src/security/secret-scanner.ts:98`：`TELEGRAM_BOT_TOKEN` 前置 `` 导致标准 API URL `https://api.telegram.org/bot<id>:AA.../`（`t` 与数字无词边界）**100% 漏检并落盘**（**真实 Blocker**）。
     - `src/security/secret-scanner.ts:25,42,52,57,93,119`：缺 `PGP PRIVATE KEY BLOCK`；`API_SECRET_KEY`/`GITLAB_TOKEN`/`PYPI_TOKEN`/`SLACK_TOKEN`/`DISCORD_WEBHOOK_URL`/`JWT_TOKEN` 尾边界用 `` 导致以 `-` 结尾的合法令牌漏检；Discord 漏 `/api/v\d+/webhooks/`；`PYPI_TOKEN` 误报 `docs/pypi-dependency-management-reproducibility-guide.md`。
     - `src/security/secret-scanner.ts:327-335`：`sanitizeSafeErrorMessage` 未做零宽/控制符去混淆复扫，拆分密钥可经 `--profile`/`--host` 报错回显（**真实 High**）。
     - GLM `L-3` 补充：`mq.example.com` 等 RFC 2606 子域与 `postgres://postgres:postgres@db` 常见本地串当前被拦截，需作者拍板豁免边界。
2. **M4 并发回滚与 `approvedPlan` 绑定是否完备**（OpenAI `B-02`/`H-01`/`H-02`/`H-03`/`H-07`/`H-08` vs GLM PASS）
   - **磁盘核实（OpenAI 全部 6 项均已对照代码确认成立）**：
     - `B-02`（`src/core/scope/local-exclude.ts:319-357`）：共享 `commonGitDir/info/exclude` 无互斥锁；worktree A 写入后被 worktree B 采用并成功初始化，随后 A 因自身 `.gitignore` 放行触发 `rollback()`，SHA-256 一致从而撤销了 B 正在依赖的排除块（**真实 Blocker**）。
     - `H-01`（`src/adapters/setup.ts:191-202,1631-1678,2061-2104`）：`planBinding` 未绑定规范化 `hosts`/`includeInit`/`includeSkill`/`includeGlobal`/操作类型，未在执行层再次阻断 `minimal` 的仓内配置动作，且 `uninstallSetup` 允许传入 `minimal` 计划（**真实 High**）。
     - `H-02`（`src/core/scope/local-exclude.ts:355-364`）：后置 `inspectLocalOnlyGitState` 未在 `try/catch` 回滚保护内，且未校验 `postState.trackedPaths.length > 0`（**真实 High**）。
     - `H-03`（`src/core/scope/path-safety.ts:502-529,548-556` + `src/core/scope/init.ts:137-188`）：`publishFileExclusiveUnderRoot` 写入中途异常未清理临时文件；`init.ts` 未提前校验 `homeDir` 非普通文件，后半段失败遗留已创建的 manifest 与 exclude（**真实 High**）。
     - `H-07`（`src/core/scope/init.ts:72-95`）：`minimal`/`--local-only` 允许 `--home` 指向当前 Git 工作树内未被忽略目录，导致 `state.db` 暴露给 `git status`（**真实 High**）。
     - `H-08`（`src/cli/commands/setup-command.ts:228-233`）：`minimal` 失败或 `--no-init` 时仍无条件打印“删除整个 `.agentcarry/`”建议（**真实 High**）。
3. **5 项反向变异测试覆盖度**（OpenAI `M-06`/`M-07` vs GLM PASS）
   - **磁盘核实**：5 项锚点确各唯一且均真实转红，但 OpenAI 指出其中 2 项（`scope-mcp-forbidden-args` 与 `approval-ticket-human-actor-gate` 经真实执行路径时）下游还有纵深防线，且 `assertMutationKillsNegativeTest` 仅匹配通用 `AssertionError`；收紧为精确错误码/状态校验 + 锚点唯一断言可进一步消除误判空间。

### 5.4 单模型独有高价值盲点汇总

- **OpenAI 独有高价值发现**：
  - `B-01`（Telegram `/bot<token>` URL 漏检落盘）
  - `B-02`（linked worktree 共享 exclude 并发回滚破坏成功方）
  - `H-01`（`approvedPlan` 选项/动作集合/卸载漂移）
  - `H-02`（后置探针异常不回滚 + 并发 `git add` 未复检）
  - `H-03`（`publishFileExclusiveUnderRoot` 写入中途 `ENOSPC` 临时文件泄漏 + `init` 后半段失败残留）
  - `H-04`/`L-01`（PGP BLOCK / 尾 `-` 边界 / Discord `/api/v10/` / `PYPI_TOKEN` 误报安全文件名）
  - `H-05`（`sanitizeSafeErrorMessage` 缺零宽字符去混淆复扫）
  - `H-07`/`H-08`（`minimal` 下仓内 `--home` 污染工作树、失败仍建议删整个 `.agentcarry/`）
  - `M-01`/`M-03`/`M-04`/`M-05`/`M-06`/`M-07` + `SECURITY.md` 逐项精确对齐（`project.toml` 0644 vs 备份 0600、`ac restore --force` L3 非交互事实、`carry_task_done` MCP 可调、`ac verify` 失效闭包精确措辞等）
- **GLM-5.4 独有高价值发现**：
  - `L-1`（`ac setup --profile minimal --host <id>` 静默忽略用户显式指定的 `--host`，无提示）
  - `L-3`（RFC 2606 `*.example.com` 子域与常见 docker-compose 本地串误报边界）
  - `N-1`（`ensureLocalOnlyGitExclude` 公开导出全仓零引用死代码）
  - `N-3`/`N-5`/`N-6`（marker 存在但模式行被删的提示文案、`setup-command.ts` 复用 `validateSetupProfile`、`spawnSync` 显式 `maxBuffer`）

### 5.5 作者最终拍板与修复关闭记录

- **决策 1（L0 零写盘语义）**：`[x]` **选项 A** —— 保留 `readOnly: true` + SQLite WAL 读者协议，已同步修正 `SECURITY.md` 与 M5 签收卡措辞（明确“零业务行与仓内文件写入；WAL 读者可能在 `~/.agentcarry/` 下产生瞬态 `-shm`/`-wal` 边车”）。
- **决策 2（URL 凭证豁免边界）**：`[x]` **选项 A 精化版** —— 写入门禁豁免完整 RFC 2606 保留域（`*.example.com/.org/.net`、`*.invalid`、`*.test`）与本地回环，不豁免任意主机弱口令词典；验收输出脱敏（`projectSafeVerificationOutput`）连同回环隧道 URL 一并遮蔽。
- **决策 3（`ac restore --force` 分级）**：`[x]` **选项 B** —— 升级为交互 TTY 确认门禁（非 TTY 返 `HUMAN_APPROVAL_REQUIRES_TTY` 退出码 `1`，禁止 `--force --json` 退出码 `2`，SDK 强制要求 `forceApproved: true`，否则抛 `RESTORE_FORCE_NOT_APPROVED`）；空库无 `--force` 冷恢复保持不变。
- **修复关闭验证（全量本地门禁已通过）**：
  - `npm run typecheck`：PASS
  - `npm test`：**245/245 PASS**（0 fail / 0 skipped；含 `B-01`、`B-02`、`H-01..H-08`、`3B`、GLM `L-1..L-3` 回归用例与 6 项隔离变异测试）
  - `npm run evals`：**6/6 PASS**（`925` tokens，`10.5% saved`，`uniquePrefixHashes=1`）
  - `npm run test:eval-gates`：**11/11 + 10/10 PASS**
  - `node dist/cli/index.js doctor --strict --json`：**0 errors / 0 warnings / 0 infos**
  - `npm audit --omit=dev --audit-level=high`：exit `0`（0 Critical/High/Moderate）
  - 后续：待外部模型按 `docs/reviews/2026-12-25-v160-m4-m5-delta-reaudit-card.md` 完成增量复核转 `PASS` 后再人工签收提交 M5。
