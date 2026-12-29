# AgentCarry `v1.6.7` Stage 0 实证审计报告：`handoff save` 分母重测、10+5 回放与证据可读性审计

- **任务单**：`REPLAY-AUDIT-01`（Stage 0 · 绿轨 · 零 `src/` 变动）
- **日期**：2026-12-30
- **审计基线**：AgentCarry `v1.6.7`（`main@ac6ec67`，`staticPrefixSha256=6953225d939805f5d9eb7042aa139931349ef4ea107e547c6a6318e303642a18`）
- **采集口径**：全程只读核查本仓 SQLite 统计与归档报告，外围压测在隔离临时目录执行并已清理；**零凭据、零本机绝对路径**；缺失字段一律如实标明 `not_archived` / `not_captured_by_cli`，不编造数据。

---

## 一、执行摘要（4 项核心结论）

1. **`handoff save` 外围重测挖出 1 个真实非安全 CLI 缺陷（达到 Stage 1 轨道 1C 修复门槛）**：在隔离 20 例覆盖重测中，6/6 安全与边界门禁 100% 精准拦截（高熵合成 `GITHUB_TOKEN` 拦截成功，纯重复低熵串不误报），13/14 正常调用通过；但当 `--done` 或 `--next` 的值以 Markdown 列表连字符 `"- "` 开头且采用空格分隔参数（如 `--done "- Item 1"`）时，Node `util.parseArgs` 将其误判为未知短选项并返回 `exit 2`（仅用 `--done="- Item 1"` 才能绕过）。按合法调用分母计失效率 **`1/14 (7.1%)`**（按全量 20 例计 **`5.0%`**，超过 `v3.1` 轨道 1C `>=2%` 门槛），高度吻合 7D dogfood 中 `pi`/`agy` 频繁出现 `handoff save` 失败（15/22 失败事件）的根因之一。
2. **10+5 回放验证了“低静态税、主矛盾在回合与流程摩擦”**：本仓最新 10 次真实交接平均载荷仅 **`~414 B`（done）+ `~206 B`（next）**（均严格 `<= 500 tok`）；本仓近期 3 次真实闭环任务首次验证通过率 **`100%`**（全局累计 `13/13`）；归档 `four-cell` 短任务（S14/S15）则再次印证简单无冲突任务上额外治理回合带来的 `2.5x–2.8x` 原始回放税。
3. **证据可读性审计明确划清“强本地确定性”与“弱关联线索”边界**：`ac verify` 快照绑定与受保护路径 diff 校验属于**强本地确定性证据**；`ac doctor --verbose` 规则预算属**只读启发式估算**；`ac provenance` Git trailer 在源码（`src/core/provenance/provenance.ts:45-46`）明确标注为**只读弱关联提示**（无密码学签名、无法证明提交时刻树未被再次改动），直接锚定了 Phase C 团队交付证据层的演进缺口。
4. **Stage 1 开源中型仓已实测锁定**：`eslint/eslint@2fd4ebcd56af510419c40eb67859bc0bc4e234d4`（MIT，`2,378` 总文件 / `1,540` JS+TS 源码文件，纯 `npm`，7 个目标模块 134 项 mocha 单测离线总耗时 `53ms`，单模块 `<0.2s`），已接入 `evals/agent-bench/v17-equal-info.mjs` 并通过真仓挂载冒烟。

---

## 二、`v1.6.7` `handoff save` 外围分母重测与错误归类

### 2.1 历史 7D 口径复核
- 核查 `docs/reviews/2026-12-28-dogfood-7d-checkpoint.md`：全周期 `439 ok / 22 failed / 5 unconfirmed` 中，`handoff save` 占 **`15/22`（68.2%）** 属于**失败事件构成比**，并非总 `handoff save` 调用失败率；截至本次审计，本仓累计成功落盘交接已达 **`123` 条**（`ac stats --all-scopes` 总审计事件 `417` 条）。

### 2.2 `v1.6.7` 隔离外围重测（20 例确定性矩阵 + 2 例补充复核）

在隔离临时目录运行 `dist/cli/index.js`（`v1.6.7`），测试 14 例合法业务调用 + 6 例预期安全/边界拦截，结果如下：

| 分类 | 样本数 | 符合预期 | 非预期缺陷 | 实测详情 |
| :--- | :---: | :---: | :---: | :--- |
| **合法交接调用**（英文短、中文短、双语 `--lesson`、300 tok、450 tok CJK、`--json`、幂等重放×2、多行 Markdown 列表、含路径/哈希、合法 CAS、常规×3） | 14 | **13** | **1** | **唯一缺陷**：`normal_multiline_bullets` 传入 `--done "- Item 1\n- Item 2"` 触发 `exit 2`（`Invalid arguments ... missing or invalid option value`）；补充验证改用 `--done="- Item 1..."` 等号语法则 `exit 0` 成功。 |
| **预期门禁/边界拦截**（`>500 tok` 超限、缺 `--next`、未知 flag `--summary`、高熵合成 `GITHUB_TOKEN`、过期 CAS ID、空白 `--done`） | 6 | **6** | **0** | 全部精准拦截：`>500 tok` 报出 `done/next` 字段级 token 拆分；未知 flag 列出合法选项且不回显密钥；高熵合成 `GITHUB_TOKEN` 返回 `GITHUB_TOKEN@doneSummary` 且不落盘（纯重复低熵假串 `"a".repeat(36)` 按低熵防误报规则放行，属设计预期）。 |
| **合计** | **20** | **19** | **1** | **合法调用缺陷率 `7.1%`（全量 `5.0%`）**；平均单次 CLI 耗时 `~240ms`。 |

- **数据边界说明**：上述为确定性合成外围矩阵，不能直接等同于真实开发者的自然输入频率；但其暴露的 **Markdown bullet `- ` 开头参数被 `parseArgs` 吞掉** 属于可 100% 稳定复现的真实可用性缺陷，已满足 `v3.1` 轨道 1C（`>=2%` 非安全 `handoff` 工具缺陷）的修复立项条件（本次绿轨未改 `src/`，交由 Stage 1 轨道 1C 处理）。

---

## 三、10 次交接 + 5 次短任务回放表（含轮数、AC 调用与 usage 可得性）

### 3.1 最近 10 次真实交接回放（来源：本仓 `ac handoff list --all --json` 最新 10 条）

> **口径说明**：AC 是本地零遥测 CLI（`DEC-06`），因此宿主内部“模型请求轮数”与“API usage”不会被 AC 自动写入 SQLite，下表如实标为 `not_captured_by_cli`；`done`/`next` 字节与交接目的均为本仓 SQLite 实测值（已脱敏去除任何本机路径）。

| # | Handoff ID | 时间 (UTC) | `done` / `next` 字节 | 模型请求轮数 | AC 子进程调用 | 原始 API usage | 续做价值 / 观察到的摩擦 |
| :-: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| 1 | `hoff_1fa8559e` | `12-29 20:02` | `708 B / 287 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录 `v1.6.7` 发版与 3 轮双盲签收范围，跨会话零重述。 |
| 2 | `hoff_fb4478fd` | `12-29 21:01` | `386 B / 288 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 汇总前期战略研究输入；摩擦：旧交接文本曾写本机路径，后续规范化为仓内相对路径。 |
| 3 | `hoff_51b6eb82` | `12-29 21:06` | `554 B / 177 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 锁定 `v3.0` 与多模型 Token 评审基线数据；下个新会话一次 `ac prime --changed` 即全量接班。 |
| 4 | `hoff_920baeac` | `12-29 21:46` | `277 B / 158 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | `v3.1` 定稿与 6 张任务单入库后交接（`110/500 tok`），紧接后续任务。 |
| 5 | `hoff_68999225` | `12-29 21:55` | `355 B / 207 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | `LAUNCH-V167-01` 翻新与测试绿灯交接（`142/500 tok`），清晰指向人类 TTY 审批。 |
| 6 | `hoff_64404b9f` | `12-29 22:06` | `455 B / 191 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录 `EVAL-HARNESS-V17-01` 断路器落地（`163/500 tok`），防漏测 Check #13。 |
| 7 | `hoff_3e3fb5f0` | `12-29 22:10` | `434 B / 235 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录 `UX-HELP-TIER-01` 完成并提示 `test/cli.test.ts` 受保护路径需先提交。 |
| 8 | `hoff_fe38c568` | `12-29 22:16` | `307 B / 223 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录 `fe9951a` 提交与 `UX-HELP-TIER-01` 闭环（`134/500 tok`）。 |
| 9 | `hoff_0ccfa0d0` | `12-29 22:28` | `428 B / 113 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录真仓 `eslint/eslint@2fd4ebcd56af` 锁定与 14/14 self-test PASS。 |
| 10 | `hoff_3bd4dece` | `12-29 22:32` | `266 B / 192 B` | `not_captured_by_cli` | `1` (`handoff save`) | `not_captured_by_cli` | 记录 `EVAL-HARNESS-V17-01` 结单，精准指向 `REPLAY-AUDIT-01`（`116/500 tok`）。 |

- **汇总统计**：10 条真实交接均值 `done=417 B`、`next=207 B`，全部在 `<=500 tok` 预算内（典型 `110–168 tok`），无任何一条触发截断或 `activeHandoffDropped`。

### 3.2 5 次短/中任务回放（3 条本仓真实 Stage 0 闭环 + 2 条归档 `four-cell` 短任务对照）

| # | 任务 / 场景 | 来源 | 模型请求轮数 | AC 子进程调用数 | 原始输出 / Token | 验收与摩擦归因 |
| :-: | :--- | :--- | :---: | :---: | :--- | :--- |
| 1 | **`LAUNCH-V167-01`**（宣发包翻新） | 本仓实测 (`rev=5 done`) | `not_captured_by_cli` | `~6` (`prime`, `claim`, `export-index`, `set-policy`, `verify`, `done`) | `not_captured_by_cli`（`verify` 全量 `323/323` 耗时 `~45s`） | **真实摩擦**：用户在真实 TTY 粘贴 `set-policy` 仍须手敲 `APPROVE`；改为 Agent 非交互（`< /dev/null`）推异步工单后，弹窗/Web UI 一键批准体验明显更顺滑。 |
| 2 | **`UX-HELP-TIER-01`**（`--help` & README 分层） | 本仓实测 (`rev=5 done`) | `not_captured_by_cli` | `~7` (`prime`, `claim`, `export-index`, `set-policy`, `verify`, `done`, `handoff`) | `not_captured_by_cli`（`verify` 耗时 `111.7s`） | **安全门禁实测**：因顺手补了 `test/cli.test.ts` 断言，受保护路径门禁促使先干净提交 `fe9951a` 并 `--refresh-baseline`，一次验证绿灯结单。 |
| 3 | **`EVAL-HARNESS-V17-01`**（断路器 + v17 夹具） | 本仓实测 (`rev=5 done`) | `not_captured_by_cli` | `~6` (`prime`, `claim`, `export-index`, `set-policy`, `verify`, `done`) | `not_captured_by_cli`（`verify` 耗时 `114.8s`） | **纯绿轨验证**：仅改 `evals/` 不碰 `src/`/`test/`，异步工单 `PM9EF4` 一键批准后一次通过 `323/323 + 14/14 + 13/13`。 |
| 4 | **`S14-STALE-L1-DEAD-ANCHOR`**（归档短任务） | `four-cell` Run 3 (`deepseek-flash`) | `1st edit T4`（静态 `T3`；总轮数 `not_archived`） | `not_archived`（归档仅存汇总） | AC `34,410 tok` vs 静态 `12,292 tok`（`2.80x`；逐轮 cache 拆分 `not_archived`） | **回合放大税代表**：简单明确任务两臂均 PASS，AC 额外治理回合与尾部回放导致 2.8x 原始计数放大，无返工收益对冲。 |
| 5 | **`S15-UNBOUND-WORKTREE-ISOLATION`**（归档短任务） | `four-cell` Run 3 (`deepseek-flash`) | `1st edit T5`（静态 `T4`；总轮数 `not_archived`） | `not_archived` | AC `34,699 tok` vs 静态 `13,884 tok`（`2.50x`；修提示前 Run 2 曾达 `98,246`） | **流程提示敏感性代表**：同一二进制仅修正未绑定 scope 的流程提示即降耗 `64.7%`，印证流程摩擦远大于静态文本字节。 |

---

## 四、证据可读性审计（Evidence Readability Audit）

逐项核查 `v1.6.7` 源码与本机实测输出，明确每个证据面的**证明力边界**：

| 证据入口（源码锚点） | 今天能确定性证明什么 | 今天**不能**证明什么 | 当前可信等级 | 面向 Phase C 商业证据层的演进缺口 |
| :--- | :--- | :--- | :---: | :--- |
| **`ac verify <id>` & `ac task show`**（`src/core/verify/verifier.ts`、`policy.ts`） | ① 已批准的验收命令在指定时刻以 `exit=0` 跑通；② 绑定了当次工作树内容快照哈希（`Tree`）、命令版本摘要与 `baseline -> HEAD` 受保护路径 diff；③ 验后改动或验收中并发改文件会使证明失效并阻止 `ac task done`。 | ① 测试本身是否覆盖全部业务需求或存在弱断言；② 同一 UID 下绕开 `ac` 的直接 `git commit` 或口头“完成了”；③ 验收命令依赖外部网络/环境变量的外部状态一致性。 | **强本地确定性**（受控入口内） | 需把“受保护路径清单 + 验收摘要”在接班时前移可读，并在 Phase C 升级为可被远端 CI 校验的签名收据（Evidence Attestation）。 |
| **`ac prime --changed` Recovery Snapshot**（`src/core/prime/recovery.ts`） | ① 严格只读核对当前 `HEAD`、分支、`dirty` 文件列表与工作树内容指纹；② 与上次交接/检查点比对，诚实标出 `FRESH` / `STALE`（及原因 `head_advanced`/`dirty_count_changed`/`content_fingerprint_changed`）与 `unknown` 边界。 | ① 外部运行时状态（数据库、远程 API、未入 Git 进程）；② 上一个 Agent 是否真的读懂并执行了交接全文。 | **强本地现场核对**（只读） | 可作为 Stage 2 分支 P-C「接班判断卡」的只读数据源（零 Schema 迁移）。 |
| **`ac stats --json`**（`src/core/stats/stats.ts`） | ① 本仓 SQLite 历史聚合：验证首通率（当前 `13/13 = 100%`）、验证耗时分布（`avg 40.8s / p50 41.1s / max 114.8s`）、5 桶结单拒绝计数、审批队列历史（`7 total: 6 approved / 1 expired`）、预算水位与审计事件总数（`417`）。 | ① 跨宿主真实 API 美元账单或模型推理轮数（AC 不拦截 LLM 网络流量）；② 未经 `ac` 记录的线下手工返工分钟数。 | **准确本地账本**（仅覆盖经 `ac` 链路） | 保持只读、零遥测，不强行内嵌 LLM 计费代理；团队级聚合留在 Phase C 合规导出。 |
| **`ac provenance trailer / log`**（`src/core/provenance/provenance.ts:43-49`） | ① 生成或只读扫描 Git commit message 中的 `AgentCarry-Task` / `AgentCarry-Verify`（16 位摘要）尾注，并与本地历史 SQLite 审计记录做存在性关联匹配。 | ① **不能证明提交时刻的 Git 树与验证通过时的树一致**（commit message 可人工任意编辑或补写）；② **无密码学签名、无外部强身份绑定**；③ 跨机拉取仓库后若无对应 SQLite 记录即无法核验。源码 `PROVENANCE_DISCLAIMER` 已诚实明示其为“只读弱关联提示”。 | **弱关联线索**（明文 Hint） | **Phase C 核心商业升级点**：由明文 trailer 升级为绑定 `git tree SHA` + 外部强身份审批（SSO/GitHub/Passkey）+ 可验证签名的 PR 级交付证明。 |
| **`ac doctor --verbose`**（`src/core/doctor/doctor.ts:1453-1568`） | ① 严格只读清点各宿主规则源、运行时版本、SQLite/备份健康状态；② 按互斥宿主会话估算常驻规则 Token 预算；③ 检出跨文件逐字重复行漂移风险（`DOC-02`）与投影过期（`DOC-05`）。 | ① 精确的厂商 tokenizer 计数或美元节省额；② `DOC-02` 跨文件重复行跨互斥宿主统计，**不代表单次会话同时双倍计费**；③ 真实宿主会话的 Prompt Cache 实际命中率。 | **只读诊断与启发式估算** | 保持只读；宣发严格区分“跨文件漂移”与“单会话常驻预算”，绝不夸大成美元账单计算器。 |

---

## 五、Stage 0 收口核对与 Stage 1 交接项

1. **目标开源中型仓（已锁定）**：`eslint/eslint@2fd4ebcd56af510419c40eb67859bc0bc4e234d4`（MIT，`2,378` 文件 / `1,540` JS+TS 源码，单模块 mocha `<0.2s`），已集成至 `evals/agent-bench/v17-equal-info.mjs` 并通过真仓挂载实测与 `14/14` 离线自测。
2. **向 Stage 1 轨道 1C 移交的 1 个实证 Bug 候选**：`ac handoff save --done "- ..."` 空格传参以连字符开头被 `util.parseArgs` 误判为短选项导致 `exit 2`（实测 `1/14 = 7.1%`），建议在 Stage 1 轨道 1C 评估做最小确定性修复（不触及安全门禁与 Schema）。
3. **本报告脱敏自检**：无本机绝对路径、无密钥明文、无 `src/` 变动。
