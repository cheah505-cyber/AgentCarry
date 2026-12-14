# 公开文档与产品定位多视角双盲审查任务卡：`README` 强化 + 完整能力手册（Codex / GLM 通用）

> **使用说明**：将「二、给评审模型的只读文档复核指令」连同「一、待审文档变更清单」分别发给 **Codex** 与 **GLM** 执行**发布前双盲只读审查**；收回两份独立结论归档至三、四节并完成交叉裁决与收口修订后，再决定是否提交与推送。
> **纪律提示**：严格遵循零本机路径纪律与中性工程表述；评审阶段禁止修改仓库内任何文件。

---

## 0. 本次审查范围与基线

- **审查对象（共 4 份公开文档）**：
  1. `README.md`（新增「What AgentCarry Does (and Where It Excels)」能力速览与「Roadmap (Planned / Under Review)」区块，并同步更新 `v1.3.1` 实测测试计数）
  2. `README.zh-CN.md`（对应中文版同步更新）
  3. `docs/CAPABILITIES.md`（新建英文完整能力全景手册：7 大已实现能力域、代码强执行 vs 规则软引导对照表、刻意不做的事与已知边界、规划中路线图）
  4. `docs/CAPABILITIES.zh-CN.md`（新建简体中文完整能力全景手册）
- **当前代码基线**：`v1.3.1`（`main` / `785cc97` 之上当前工作树文档改动，零源码变更）。
- **核心核对依据（对照源码与实测，绝不凭印象放行）**：
  - `src/cli/index.ts`（实际注册 CLI 命令清单与子命令）
  - `src/core/db/types.ts`（`MAX_HANDOFF_TOKENS`、`DEFAULT_MAX_L1_MEMORY_SLOTS`、`DEFAULT_MAX_L1_MEMORY_TOKENS`、`DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS`、`DEFAULT_SCOPED_L2_PRIME_BUDGET` 等常量）
  - `src/mcp/server.ts`（7 个 MCP 工具名与 `FORBIDDEN_MCP_ARG_KEYS`）
  - `src/core/prime/compiler.ts`、`src/adapters/delta-reminder.ts`、`src/adapters/claude-code.ts`、`src/adapters/ecosystem-hosts.ts`
  - `src/core/stats/stats.ts`、`src/core/doctor/doctor.ts`、`src/core/verify/verifier.ts`、`src/ui/server.ts`
  - `evals/run-benchmarks.mjs` 与 `npm test` / `npm run evals` 实际输出
  - 历史文档定稿规范：`docs/reviews/2026-12-09-v1-public-docs-review.md`、`docs/reviews/2026-12-11-next-roadmap-p1-p3-review-card.md`

---

## 一、待审文档变更清单与设计意图

1. **为什么拆成 `README` 精炼亮点 + `docs/CAPABILITIES` 完整全景手册？**
   - `README.md` / `README.zh-CN.md` 是 GitHub 与 npmjs.com 首页，需要保持首屏紧凑与 30 秒上手流畅，不能堆砌成冗长说明书；
   - 因此在 README 中仅增加 6 条高密度「核心能力与突出优势」要点 + 精炼诚实的「Roadmap (Planned / Under Review)」小节，并引导想深入评估的开发者点进 `docs/CAPABILITIES.md` / `docs/CAPABILITIES.zh-CN.md`。
2. **诚实边界设计**：
   - 将 **v1.3.1 现网已实现能力** 与 **规划 / 评审中路线图** 物理分区隔离，明确标注“尚未包含在 `v1.3.1` 中”；
   - 在 `CAPABILITIES` §2 单独列出 **Code-Enforced（代码强执行）vs. Prompt-Guided（规则软引导）** 矩阵，不把软提示包装成硬安全保障。
3. **生态与发包细节**：
   - `README.md` / `README.zh-CN.md` 及 `CAPABILITIES` 中的仓内文档跳转统一使用 GitHub 绝对链接（`https://github.com/cheah505-cyber/AgentCarry/blob/main/...`），避免在 npmjs.com 渲染时产生相对路径 404；
   - 将 README 中过时的 `72` 测试数同步至 `v1.3.1` 当前实测的 `93`（Windows 跳过 1 项 POSIX 专用 PTY 用例，即 `92 pass / 1 skip`）。

---

## 二、给评审模型的只读文档复核指令

### 1. 角色与纪律
你是一名**严谨挑刺的开源开发者文档审计师 + 资深工程师（核查技术真实性）+ 开源项目增长/转化顾问**。请对上述 4 份文档执行**严格只读**复核，专门排查：与源码不一致的失实表述、把未实现路线图误写成已上线能力、中英双语漂移、README 信息过载或心智稀释、以及链接/包发布细节缺陷。

- **严格只读**：**禁止修改、创建、删除仓库内任何文件**，禁止执行 `git commit` / `git push`。
- **只看证据说话**：每条问题必须给出精确 `file:line`（对照对应 `src/` 源码行号或另一语言文档行号）、触发后果与最小修改文案；无法确认的假设须标 `UNVERIFIED`。
- **禁止客套**：直接按严重度输出问题与可直接替换的精炼改写建议。

### 2. 必读上下文（按此顺序）
1. `AGENTS.md`、`PROJECT_SUMMARY.md`、`HANDOFF.md`
2. 4 份待审文档：`README.md`、`README.zh-CN.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md`
3. 核验所需的关键 `src/` 与 `evals/run-benchmarks.mjs`（以及 `git diff -- README.md README.zh-CN.md`）。

### 3. 六大必检维度

#### 维度 1：技术真实性与源码逐项核验（零夸大、零过时数字）
- 逐条对照 `src/` 核查 4 份文档中提到的命令名、子命令、MCP 工具名（7 个）、配额数字（`12` 槽 / `800` tokens / `200` tokens / `64` 槽 / `600` tokens / `500` tokens）、端口（`47890`）、检查编号（`DOC-01..07`、`WS-01..03`）、测试总数（`93`）与基准数字（`835` vs `1,033`、`11/11`、`6/6`）。
- 重点核查：`README` 与 `CAPABILITIES` 是否存在把“尚未实现的 Benchmark / Token Efficiency / Lifecycle Hook 提案”表述得像“已上线功能”的模糊措辞？
- 重点核查：`src/cli/index.ts` 的 `HELP_TEXT` 与文档列出的子命令（例如 `ac memory search`）是否存在不一致（若有，指出是文档问题还是顺带发现的源码 help 文案滞后）。

#### 维度 2：代码强执行 vs. 规则软引导边界的诚实度
- 逐行审查 `docs/CAPABILITIES.md` §2 与 `docs/CAPABILITIES.zh-CN.md` §2 保障边界表：
  - 每一行标为 `Code-Enforced` 的项是否真有不可绕过的受控代码/触发器支撑？有无隐蔽例外需要补充说明？
  - 每一行标为 `Prompt-Guided` 的项是否诚实准确，未夸大安全或服从度保证？

#### 维度 3：GitHub 首页转化力与核心心智聚焦
- 以第一次点开 GitHub 仓库的陌生开发者视角审视 `README.md` / `README.zh-CN.md`：
  - 新增的「What AgentCarry Does」6 条要点是否提升了“为什么要立刻装来试试”的吸引力，还是增加了首屏阅读负担、冲淡了「跨宿主接班 + 快照强验收」主线？
  - 对比 `How It Works`、`What AgentCarry Does`、`How It Compares`、`CLI Reference` 四个区块是否存在明显重复啰嗦，能否进一步精炼提纯？
  - Roadmap 放在底部是否恰当？措辞是否既能吸引潜在贡献者/早期用户，又不会给未来维护挖坑？

#### 维度 4：中英双语严格一致性与地道表达
- 逐段比对 `README.md` ↔ `README.zh-CN.md` 以及 `docs/CAPABILITIES.md` ↔ `docs/CAPABILITIES.zh-CN.md`：
  - 是否存在事实遗漏、数字不一致、结构不对齐、或中文直译生硬/英文营销腔过重的问题？

#### 维度 5：链接健壮性、npmjs.com 兼容与卫生合规
- 检查 4 份文档内所有 Markdown 链接（含指向尚未 push 到远端 `main` 的 `docs/CAPABILITIES.md` 链接的发版先后提醒！）：
  - `README.md` / `README.zh-CN.md` 是否全部使用 GitHub 绝对 URL（防止发布到 npmjs.com 404）；
  - 全文是否 100% 满足零本机绝对路径纪律、无内部私有目录泄露、无格式/表格错位。

#### 维度 6：能力亮点查漏补缺
- 对照 `v1.3.1` 全部已实现代码，检查是否有**已经做到且非常打动开发者、但文档漏写或写得不够清楚的亮点**，以及是否有**可删减的低价值细节**。

### 4. 互补侧重视角建议（派单时可选附）

> 两位评审仍须覆盖全部 6 个维度，以下侧重点用于最大化双盲视角互补：
> - **派给 Codex 时建议侧重**：维度 1（逐行核对 `src/` 常量/命令/行为与文档宣称的 100% 一致性）+ 维度 2（`Code-Enforced` vs `Prompt-Guided` 边界精确性）+ 维度 5（英文原生技术表达质量、npmjs.com 链接与发版顺序风险）。
> - **派给 GLM 时建议侧重**：维度 3（GitHub 开源转化率、首屏信息密度、核心心智是否被稀释、与原有区块去重精炼）+ 维度 4（中英双语严格对齐与中文去黑话润色）+ 维度 6（从真实多宿主开发者视角指出最打动用户的卖点排序与查漏补缺）。

### 5. 期望输出格式（中文，简洁犀利）

1. **放行结论（三选一）**：`PASS` / `PASS WITH MINOR FIXES` / `BLOCK` + ≤ 3 句话总体评价。
2. **问题清单（按 `Blocker` / `High` / `Medium` / `Low` 分级）**：每条包含 `位置(file:line)` → `问题说明与影响` → `可直接落地的最小修改建议`。
3. **双语一致性与真实性逐项核对表**：覆盖常量/命令/测试数/强弱保障表/路线图隔离/链接卫生，标 `PASS / WARN / FAIL`。
4. **最具提升价值的 2–3 条文案精炼建议**（直接给出改前 → 改后对比，控制篇幅）。

---

## 三、Codex 审查报告摘要归档（双盲 · 严格只读复核）

- **放行结论**：`BLOCK`（2 Blocker / 7 High / 7 Medium / 4 Low）——修正文档后再发布。
- **核心发现（全部带源码行号）**：
  - **B-01（Blocker · 密钥零落库过宽）**：`verifier.ts:597-602,789-797` 的 `buildOutputSnippet()` 直接截取验收命令原始输出落库且未被 `task-repo.ts` 密钥扫描覆盖，不能宣称“所有明文零落库”；须收紧为“对受支持的受控写入字段执行高置信度密钥扫描，拒绝命中内容且不在拒绝事件中记录其明文”。
  - **B-02（Blocker · 口头宣称完成与溯源误述）**：结单门禁无法阻止模型在聊天中直接宣称完成；`CAPABILITIES` §1.2 与 §2 自相矛盾，且 §2 第 9 行把只读 `ac provenance` 误列为强制结单渠道。
  - **H-01 ~ H-07（7 项重要真实性收紧）**：
    - H-01：任务与交接按 clone/worktree/branch 隔离，但已批准 L1 与路径 L2 规则在**项目内共享**（FAQ #4 也须同步准确化）；
    - H-02：`ac hook delta` 指纹匹配时不输出提醒正文，而 MCP `carry_prime(last_fingerprint)` 仍返回 `changed: false` 元数据（非 0 token），且单快照事务为 MCP 路径特性；
    - H-03：验后改动在**请求结单时**重查并拒绝（受保护文件变脏可能先触发 `PROTECTED_PATH_DIRTY`，审计记录失败会显式报告）；
    - H-04：`ac setup --apply` 除创建缺失仓库文件外，默认还可安装用户级共享 `~/.agents/skills/agentcarry/SKILL.md`（可用 `--no-skill` 跳过）；
    - H-05：L1/路径 L2 配额由仓储层校验（非 SQLite 触发器），且 Agent 可直接记录普通非路径 L2 笔记；
    - H-06：静态前缀稳定前提是静态输入不变，Token 为估算值，正文交接告警取决于剩余预算（结构化结果始终标记）；
    - H-07：英文 `embeds` 应改为 `generates`；`provenance log` 是基于本机证据的审计辅助，不构成提交内容的密码学真实性证明。
  - **M-01 ~ M-07 / L-01 ~ L-04 & 转化建议**：建议压缩 README 新增 6 条亮点为极简使用结果体并移至 `Quick Start` 之后；删去 `CAPABILITIES` 导语“outperforms / 比传统方案做得更好”未实证自我背书；补入 `ac import --dry-run` 与 `ac verify --isolated-worktree` 两项漏写能力；修复 `README` FAQ #7 嵌套反引号；提示 4 份文档须先合入 `main` 再发布新 npm 包。

---

## 四、GLM 审查报告摘要归档（双盲 · 只读 + 隔离重跑 `evals`）

- **放行结论**：`PASS WITH MINOR FIXES`（0 Blocker / 3 High / 6 Medium / 9 Low）。本机只读重跑 `evals/run-benchmarks.mjs` 逐字复现 `835 / 1,033 / 19.2% / 11/11 / 6/6 / 0 tok`，20 CLI 命令 / 7 MCP 工具 / 全部配额 / 93 测试声明与源码一致，0 相对链接、0 本机路径。
- **核心发现（全部带源码行号）**：
  - **H-1（README 新区块位置与重复稀释转化）**：6 条长清单插在 `How It Works` 与 `Quick Start` 之间打断“说服 → 行动”动线，与既有区块重复度高；建议大幅精简并下移。
  - **H-2（宿主与压缩后接续过度宣称）**：8 宿主并列但 `pi`/`Zcode` 实为标准协议接入未实测；自动压缩后重注仅限配置了 `SessionStart` Hook 的 Claude Code。
  - **H-3（CAP §2 第 6 行触发器失实）**：同 Codex H-05，SQLite 触发器不执行 12/800 配额，实际由同事务仓储工作流校验执行，触发器兜底结构不变量。
  - **M-1 ~ M-6 / L-1 ~ L-9**：EN `strips` 应改 `rejects` 并补 `actor`；`src/cli/index.ts:67` help 漏 `search`（文档正确，源码另行修）；Roadmap 口径须与同日设计评审对齐（轨迹为主 + `audit_events` 交叉校验、`Adding` → `Proposing / 拟将`、显式纳入 `DEC-07` 质量零退化前提）；补入 4 项已实现反篡改亮点（`--isolated-worktree`、`VERIFICATION_MUTATED_CONTENT`、隐藏 Git 索引标志检测、`--seed`）；统一双语术语（`动态尾部`、`乐观修订锁`）并精简 README 中低价值内部编号。

---

## 五、交叉裁决与文档收口记录

### 1. 双盲共识问题（全部立即采纳修订）
1. **彻底修正全部安全与技术边界表述（Codex B-01/B-02/H-01~H-07 + GLM H-2/H-3/M-1）**：
   - 收紧密钥扫描表述（限定受支持写入字段 + 拒绝事件零明文），取消“所有明文零落库”的过宽承诺；
   - 明确结单门禁仅约束 `ac task done` / `carry_task_done`，不拦截聊天口头宣称；`ac provenance` 定位为基于本机验收证据的辅助追溯，不构成提交内容密码学证明（EN `embeds` → `generates`）；
   - 明确任务/交接按 `(clone, worktree, branch)` 隔离，已批准 L1 / 路径 L2 规则在项目内共享（同步修 FAQ #4）；
   - 区分 `ac hook delta`（无提醒正文）与 MCP `carry_prime(last_fingerprint)`（返回精简 `changed: false` 元数据）；
   - 明确验后改动在请求结单时重查快照与摘要（可能触发 `PROTECTED_PATH_DIRTY` 或 `VERIFICATION_EVIDENCE_STALE`，审计失败显式报告）；
   - 明确 `ac setup --apply` 除创建缺失项目文件外还可安装用户级共享 `SKILL.md`（可用 `--no-skill` 跳过）；
   - 修正 `CAPABILITIES` §2 第 6 行机制描述（仓储层同事务校验强制 12/800 与人类晋升，SQLite 触发器兜底结构不变量），并补充普通非路径 L2 笔记；为 §2 顶部增补总限定说明；
   - 区分 6 个实机验证宿主 vs `pi`/`Zcode` 标准协议接入，限定自动压缩后重注仅限配置了 `SessionStart` Hook 的 Claude Code；EN `strips` → `rejects` 并补 `actor`。
2. **重排并精简 README 新区块（Codex §3.5/§4-2 + GLM H-1）**：
   - 将新增能力速览下移至 `Quick Start` 之后（紧邻 `Connect Your AI Tools` 之前），保持“痛点 → 30 秒上手”首屏零断点；
   - 改写为 6 条极简结果体（`## Why AgentCarry?` / `## 为什么使用 AgentCarry？`）+ 完整能力手册跳转，彻底消除与 `How It Works` / `How It Compares` / `CLI Reference` 的重复。
3. **补齐已实现亮点并统一口径（Codex §3.5 + GLM M-3/M-4/M-5/L-8）**：
   - 在 `CAPABILITIES` §1.2 / §1.4 补入 `ac verify --isolated-worktree`（说明隔离检出目录而非 OS 沙箱）、`VERIFICATION_MUTATED_CONTENT`（验收期间改动树即判失败）、隐藏 Git 索引标志检测（`skip-worktree` / `assume-unchanged`）、`--seed` 确定性复播以及 `ac import --dry-run` 预览；
   - 在 Roadmap 中同步对齐同日设计评审结论（会话轨迹 + `audit_events` 交叉校验、显式纳入 `DEC-07` 质量零退化前提、`Adding` → `Proposing / 拟将`），删去 `CAPABILITIES` 导语未实证“outperforms”自我背书；
   - 修复 `README` FAQ #7 嵌套反引号、细化胶囊摘要 500 上限 / UI 启动密钥表述 / `offline SQLite search with no additional dependencies` / `验收尝试通过率` / 双语术语统一。

### 2. 发版与留存事项
- **发版顺序提醒（Codex M-07 + GLM M-6）**：`README.md`、`README.zh-CN.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md` 必须同批提交并推送至 GitHub `main` 后，再执行后续 npm 发包，确保绝对链接零 404。
- **源码顺带发现（本次不改源码）**：`src/cli/index.ts:67` 顶层 `HELP_TEXT` 漏列 `memory search`，留待下次代码改动一并顺手补齐。
- **最终收口验证**：见下方工作树核验结果（`ac doctor`、`git diff --check`、零本机路径扫描全部 PASS）。
