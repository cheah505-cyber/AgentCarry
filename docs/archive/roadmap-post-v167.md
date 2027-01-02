# AgentCarry（智续）正式发展战略与落地执行策划书

> **已归档（Partially Superseded by S9，2027-01-02）**：本文件于 2027-01-02 由 `docs/roadmap-post-v167.md` 无损归档至此。对外主钩与执行顺序已被 [S9 终局决策卡](../reviews/2027-01-02-s9-final-decision-card.md) 覆盖（单点押 L3 防篡改验收、放弃 `X`、外部真实留存优先），本文件仅保留作为 Stage 1 预算封顶、红线与历史排期参考（仅调整相对源码链接层级）。

- **文档版本**：正式执行版（`v3.1` 终局定稿 · 已融合四模型 Token Efficiency 评审、源码核查及 GPT-6.3-Astra 红队终检 2 项阻塞修复）
- **日期**：2026-12-30（北京时间）
- **项目基线**：AgentCarry `v1.6.7`（`main@61c46e2`，工作树干净，活跃工程任务 `0`）
- **已锁定战略目标**：**前期打造面向广泛开发者的影响力开源项目 → 后期跑通高毛利 Open-Core 商业闭环**
- **已锁定资源约束**：未来 8 周刚性投入 **`30 小时/周`（共 `240 小时`）**；真模型 API 评测总天花板 **`$100`**（采用 **`$50` 先进 + 过闸门再批 `$40` = `$90` 授权预留** 的两段式放行）
- **综合输入源**：
  - `v3.0` 战略基线草案与既有 8 份方向评审报告
  - 4 份 Token Efficiency 独立评审报告（Gemini / GPT-6.3-Astra / DeepSeek-V4.1-Flash / Kimi-K3.2-Flash）与评审任务卡
  - 本仓源码一手核查（`evals/agent-bench/openai-compatible-runner.mjs`、`src/adapters/delta-reminder.ts`、`src/core/doctor/doctor.ts`、`src/core/prime/compiler.ts`、`src/adapters/claude-code.ts`）

---

## 一、执行摘要与 `v3.0 → v3.1` 关键融合修订

### 1.1 一句话总战略

> **把 AgentCarry 锚定为“跨宿主、本地优先的可信续做与可验证证据层”：坚决不做通用省 Token 中间件，不做缺乏可复核证据的边角硬化；在未来 8 周以 `240h` 刚性工时配额（增长 `96h` / 实证 `84h` / 工程 `60h`）和 `$50 + $40` 两段式 API 预算，先打破外部 0 互动僵局、用真实留存与公开跨厂商信息等量实证（含诚实 Token/美元账本）建立广泛开源影响力，再按实证锁死通往 Open-Core 商业闭环的唯一产品主轴。**

### 1.2 `v3.0 → v3.1` 核心修订清单（融合四模型共识与源码纠偏）

| 类别 | `v3.1` 拍板修订 | 根因与依据 |
| :--- | :--- | :--- |
| **Token 路线裁决（4:0 共识）** | ① **彻底否决路线 X**（通用 CLI 输出压缩代理、代码切片、工具裁剪）；② **路线 Y 不立新产品线**，仅借现有只读 `ac doctor --verbose` 做 30 秒零写入第二 CTA，门面第一主钩仍死守“换助手先看现在还能相信什么”；③ **严禁夸大 `doctor` 与 `cache-probe` 口径**（`DOC-02` 重复行跨互斥宿主属漂移风险而非单会话重复扣费；`cache-probe` 仅是 OpenAI 兼容合成探针，非仓库 Hook 体检产品）。 | 源码实核 [doctor.ts](../../src/core/doctor/doctor.ts#L1526-L1568) 与 [openai-compatible-runner.mjs](../../evals/agent-bench/openai-compatible-runner.mjs#L1215-L1360)；防止撞红线（`DEC-07`/`NO-01`/`NO-04`）及被简单任务 `2.5x` 反噬。 |
| **自身优化边界与基线隔离** | ① **不动 `prime` 静态正文、不做 `--compact`/`slim`、不动 Claude `SessionStart(compact)` 全量重注、不设状态旁路缓存**；② Stage 0 `UX-HELP-TIER-01` **仅改面向人类的 `--help` 与 `README`**（把 `approve` 明确标为人类 TTY 专用门、推荐 CLI-first / MCP opt-in），**面向模型的 Bridge 与 `SKILL.md` 在 Stage 1 保持 `v1.6.7` 原样冻结**；③ 合轮引导（`prime --path` 并行读源码、`ac verify && ac task done`）放 Batch 2 同二进制单变量消融，0 安全退化才升格默认；④ **Pi 动态尾重复去重**列为 Stage 2 触发式条件项（`<=6h`），不挤占 Stage 1 冻结期。 | 源码实核 [delta-reminder.ts](../../src/adapters/delta-reminder.ts#L395-L410)；彻底杜绝“边测边改污染 Stage 1 基线”与非 TTY 审批死循环。 |
| **补齐资金安全硬断路器** | 强制把 **runner 断路器补齐与离线 mock 验收** 设为 Batch 0 付费放行死前提：新增 `max_tokens`、**每次 HTTP attempt 发送前独立原子预扣最坏成本（计费不明的超时/断连请求保留最坏占额直至对账，防 `requestChatCompletion()` 重试穿透）**、单 run token/美元 cap、**连续 3 次「规范化命令 + 规范化错误指纹」均相同触发 `LOOP_GUARD`（补同命令不同错误不熔断反例 mock）**、串行单一全局账本，并修正 Anthropic `cacheMissTokens` 包含 `cacheCreationTokens` 的计费口径。 | 源码实核 [openai-compatible-runner.mjs](../../evals/agent-bench/openai-compatible-runner.mjs#L280-L285) 与 [L989-L1002](../../evals/agent-bench/openai-compatible-runner.mjs#L989-L1002) 尚无上述断路器，且 `requestChatCompletion()` 内置 HTTP 重试。 |
| **修平 240h 账目与零和置换** | ① 修正 `v3.0` §3.1（`96/84/60`）与 §5.1（`96/79/65`）的 `5h` 差，全篇统一为 **增长 `96h` / 实证 `84h` / 工程 `60h` = `240h`**；② **延后 `evals/perf-benchmark.mjs` ABBA 交错至 8 周后**、预制 holdout 锁定 **4 个**，腾出工时给断路器与账本；③ 周五复盘加报“真实写代码总工时（含 `evals/` 编码）”，防借评测滑回写代码舒适区。 | `v1.6.7` 已过 3-OS 100k+15 压测，本地微秒级性能非当前瓶颈；保 `96h` 外部增长 1 小时不动。 |
| **预算两段式整数封顶** | 消除 `v3.0` 区间上限相加 `$110 > $100` 漏洞，改为 **`$50`（阶段一，停跑 `$45`）+ `$40`（过闸门后阶段二，累计停跑 `$85`）= `$90` 授权预留**（另留 `$10` 结算余量，距 `$100` 硬天花板有 `$15` 安全垫）。全链路跑 OpenAI + DeepSeek；Anthropic 压缩直连探针降级为按需条件项；双会话编排设 `2h` 校准止损（超时降级固定先验快照单段测试）。 | 复用现有 `/chat/completions` runner，省下 `12–16h` Anthropic 工具循环重写税，同时守住现金流风控。 |

---

## 二、问题重定义、竞品攻防与产品战略定位

### 2.1 交接后的「四种真」：AC 不可替代的本机价值窗口

假设开发者让助手 A 修复批量导入（上限 100 条，超限整批拒绝）。A 昨晚跑绿了测试，随后又顺手改了实现。今天换助手 B 接班，看到交接写着“已完成”。此时有四件事可以同时为真：

1. **历史为真**：A 昨晚确实跑过了测试；
2. **现场已变**：当前工作树与昨晚通过检查的快照已经不同；
3. **授权有限**：B 可以改业务实现，但未必获准改动受保护的回归测试；
4. **需求未证实**：即使重跑通过，若测试只校验错误码，也未证明超限后“零写入”。

好的交接摘要只能保存第 1 件事。**AC 真正争取的产品位置，是在“尚未提交、尚未发 PR、已经更换 AI 助手”的本机窗口里，用确定性机制替开发者核对第 2、3 件事、诚实标出第 4 件事的未知边界，同时把最终决定权留给人。**

- **对外一句话主主张（不可被“省 Token”取代）**：
  > **上一个 AI 说完成了。换一个 AI，先看现在还能相信什么。**
  > *边界说明：AC 在本机对照当前工作现场、项目规则和已批准的验收记录；它不替你判断测试是否覆盖全部需求，也不是同 UID 下的 OS 沙箱。在简单一次性单轮小修上，直接用静态规则更快更省。*

### 2.2 竞品格局与 2027 宿主反噬攻防表

| 替代方案 / 宿主能力 | 今天已经解决什么 | 2027 演进预判 | AC 的攻防取舍（放弃什么 vs 死守什么） |
| :--- | :--- | :--- | :--- |
| **Claude Code**（`CLAUDE.md` + Auto-Memory + Hooks） | 单宿主跨会话记忆与工具调用前拦截 | 原生单宿主连续性更强 | **不卷单宿主记忆**；死守跨 Claude → Codex/Cursor/Pi 的现场判断一致性 |
| **Codex**（分层 `AGENTS.md`） / **Cursor**（文件匹配规则） | 目录链规则组合与按文件应用规则 | 局部规则加载持续优化 | **不要求重写已有规则**；用 `ac doctor` 只读体检跨宿主规则预算与漂移，实测干净 worktree 首写前送达优势 |
| **Grok Build**（多 Project + 云端编排） | 云端多 Agent 调度、多人共享项目、极度左移机械门禁 | 宿主吸收上层编排与多人协作 | **坚决不做编排器与后台 LLM（`NO-04`）**；保留稳定本地 CLI / 7-tool MCP 供外部协调器消费 |
| **通用省 Token / 记忆层**（`agy-fast`、`context-mode`、RTK、Mem0） | 工具输出压缩、代码切片、跨客户端碎片记忆 | 高度红海化并逐步被宿主原生吸收 | **坚决不做路线 X 与通用记忆（`NO-01`）**；与压缩工具和平共存，专注“当前代码还能信哪条结论与测试” |
| **Beads / Entire** | Agent 任务依赖图 / Git 提交关联会话检查点 | 各自占据任务图与历史回放 | 不做重型项目管理，也不靠收集完整聊天竞争；专注本机未提交窗口的可信接班 |
| **GitHub Required Status Checks（远端 CI）** | 要求最新提交通过检查，旧提交结果不作数 | 合并门禁标准基础设施 | **绝不替代远端 CI**；聚焦**未提交、未提 PR、已换助手**的本机防返工与防偷改测试窗口 |

### 2.3 Token Efficiency 战略裁决（路线 X vs 路线 Y 与自身账本）

1. **真实成本根因（已核实）**：AC 的主要开销不是 `ac prime` 静态正文（空仓 `~402 tok`，本仓活跃 `~1,340–1,352 tok`，硬上限 `2,400 tok`），而是**额外独立模型请求带来的历史回放税（Turn Multiplication Tax）**以及不必要的常驻 MCP Schema（`4,703 B / ~1,150–1,300 tok`；纯 CLI 为 `0`）。历史 `S14/S15` 的 `2.5x–2.8x` 属原始回放计数（热缓存美元倍率实际更低，约 `1.4x–1.7x`），但在简单单轮任务上 AC 确为净增成本；只有避免盲搜、返工或跨宿主事故时才净回本。
2. **路线 X（通用省 Token 中间件）— 彻底否决**：不开发 CLI 输出压缩代理、代码切片搜索或工具响应截断器。
3. **路线 Y（原生上下文治理）— 仅借已有资产做第二 CTA 与公开透明度，不新立产品线**：
   - **保留并善用已有只读能力**：`ac doctor --verbose`（常驻预算估算与跨文件漂移扫描）、L1 `800`/L2 `600`/handoff `500` 硬预算、按路径按需加载、事件驱动 `0 tok` 增量提醒；
   - **不新增功能**：本周期不改 `doctor` 内核、不做自动删规则/自动去重写盘、不把 `evals/` 里的 `cache-probe` 包装成需 API Key 的 `ac cache` 产品命令、不加省钱仪表盘。
4. **压缩后机制维持不变**：`PreCompact` 注入 `0 tok`；Claude Code `SessionStart(compact)` 维持全量 `fullText` 重注（热缓存下较 Pi 仅差几厘美元，防丢失红线收益远大于成本）；Pi 维持 `staticSection` 常驻 + `dynamicMessage` 尾部恢复。

### 2.4 开源影响力 → Open-Core 商业闭环的三阶演进蓝图

```mermaid
flowchart LR
    PA["Phase A · 0-6个月<br/>MIT 广泛开发者影响力开源<br/>目标：500-1000+ 自然Stars / 跨厂商实证口碑"]
    PB["Phase B · 6-12个月<br/>轻付费验证（首笔现金流）<br/>支持/集成辅导 + AC Pro 个人 E2EE 跨机同步"]
    PC["Phase C · 12-24个月<br/>高毛利商业终局：Team / Enterprise<br/>跨宿主中立交付证据与治理层"]

    PA -->|"开源免费层沉淀标准件：Evidence Receipt + DEC-03 Schema"| PB
    PB -->|"Bottom-Up PLG：个人开发者带进多工具团队"| PC
```

- **商业化底线**：绝不把单机核心、`doctor` 体检或基本预算控制锁进付费墙；Token/缓存账本只是企业 PoC 的 ROI 佐证附件，真正收费的护城河仍是 **Phase B 跨机 E2EE 同步（`AC-014`）** 与 **Phase C 跨宿主团队交付证据、外部强身份审批（SSO/Passkey）与 CI/CODEOWNERS 门禁**。

---

## 三、资源刚性约束：对齐后的 240h 工时与 `$50 + $40` 两段式 API 预算

### 3.1 未来 8 周 `240h` 工时总账（`30h/周` · 职能与阶段 100% 严丝合缝）

> **每周五双重熔断纪律**：每周五 `ac handoff save` 必须核对两本账——① **轨道账**：若工程轨道 `>10h` 且增长 `<8h`，下周自动冻结非紧急代码；② **真实代码账（防借 `evals/` 偷渡）**：单列本周“真实写代码总工时（`src/` + `evals/` 编码合计）”，若单周 `>12h` 且增长 `<10h`，同样触发下周非阻断代码冻结，优先补齐外部增长与访谈。

| 阶段 / 周期 | 增长与外部验证（40%） | 双层实证与成本审计（35%） | 减法体验与工程演进（25%） | 阶段合计 |
| :--- | :---: | :---: | :---: | :---: |
| **Stage 0 · 第 1 周（1 周）** | `12h` | `10h` | `8h` | **`30h`** |
| **Stage 1 · 第 2–4 周（3 周）** | `36h`（12h/周） | `39h`（13h/周） | `15h`（5h/周） | **`90h`** |
| **Stage 2 · 第 5–8 周（4 周）** | `48h`（12h/周） | `35h`（~8.75h/周） | `37h`（~9.25h/周） | **`120h`** |
| **8 周总计（100% 对齐）** | **`96h`（40.0%）** | **`84h`（35.0%）** | **`60h`（25.0%）** | **`240h`** |

**零和置换明细（相对 `v3.0` 不增加 1 小时、不动 `96h` 增长）**：
- **移出 / 延后**：① `evals/perf-benchmark.mjs` ABBA 交错延后至 8 周后；② Stage 1 预制 holdout 从 4–6 个锁定为 **4 个**；③ `UX-HELP-TIER-01` 仅做面向人类的 `--help`/`README` 核心分层，延后长尾排版精修；④ Anthropic 独立压缩直连探针降级为按需条件项（默认不写，仅当真实试用/实测暴露压缩失忆或异常成本时再动用）；⑤ Stage 2 工程划出 `5h` 配平给 Stage 2 实证（用于 Batch 2 成本复盘与公开可复算账本）。
- **换入**：`evals/` 硬预算断路器、非重复计费修正、双会话/负向对照夹具与全链路成本账本。

### 3.2 两段式整数 API 预算表（总授权预留 `$90`，永不触及 `$100` 天花板）

> **付费前死前提（未达标不花一分钱）**：[openai-compatible-runner.mjs](../../evals/agent-bench/openai-compatible-runner.mjs) 必须先合入并经离线 mock 验证 6 项硬护栏——① 显式 `max_tokens`（默认 `2048–4096`）；② **按次 HTTP attempt 原子预扣（防重试穿透）**：在 `requestChatCompletion()` **每次实际 HTTP attempt 发送前**独立原子预扣最坏成本（UTF-8 字节估算输入上界 + `max_tokens` + 在途占额 `<=` 单 run cap 且 `<=` 段停跑线）；对超时、断连或无 usage 返回等**计费不明请求保留最坏成本占额直至账单对账释放**；③ 单 run token 上限（如 `150k`）与美元 cap 取最严者；④ 连续 3 次**「规范化命令 + 规范化错误指纹」均相同**，或连续 2 轮重复工具参数且无 diff 变化触发 `LOOP_GUARD_STOP`（计入 `FAIL/UNKNOWN` 分母；**同命令但错误指纹不同不得熔断**，避免误杀正常迭代修复）；⑤ **串行单进程跑批**（原子全局账本，禁并发抢预算）；⑥ 修正 Anthropic 形状普通输入 `u = cacheMissTokens - cacheCreationTokens`（绝不重复计费），`provider_omitted` 单列不充零。

| 授权阶段 | 批次 / 槽位 | 精确样本与单 run cap（预注册锁定） | 批次硬上限 | 停跑线与放行条件 |
| :--- | :--- | :--- | :---: | :--- |
| **阶段一授权**<br>**（先批 `$50`）** | **Batch 0 · 校准与断路器实弹冒烟** | • DeepSeek `deepseek-flash`：4 代表场景 × 2 臂 = 8 runs（单 run cap `$0.35`）<br>• OpenAI `gpt-4.1-mini`：2 场景 × 2 臂 = 4 runs 仅验协议/usage/断路器（cap `$0.30`） | **`$8.00`** | 未验证断路器有效、oracle 全绿、信息等量签字、无 S15 式死循环，**绝不放行 Batch 1**。 |
| | **Batch 1 · 真实中型仓主对照** | • **Model A（OpenAI `gpt-4.1` 冻结快照）**：8 实例 × 2 臂 = **16 runs**（cap `$1.40` → 最坏 `$22.40`）<br>• **Model B（DeepSeek `deepseek-flash`）**：同 8 实例 × 2 臂 = **16 runs**（cap `$0.35` → 最坏 `$5.60`）<br>• **轻量缓存/压缩探针池**（默认 OpenAI + DeepSeek；仅当试用暴露压缩异常才启 Anthropic 轻量回放）：上限 `$4.00` | **`$32.00`** | 8 实例锁定：**4 核心反事实代表 + 2 双会话接班链**（`runner` 双会话隔离校准设 `2h` 止损，超时降级固定先验快照单段测试并如实披露）**+ 2 短任务负向对照**。Gemini 全链路诚实标盲区。 |
| | **阶段一异常预留 + 结算余量** | 已归因基础设施异常重跑预留 **`$5.00`**（失败同入账）+ 不可主动支用结算余量 **`$5.00`** | **`$10.00`** | **阶段一计划可用 `$45.00`，实花+在途触及 `$45.00` 自动停跑（绝对不超过 `$50`）**。若只批 `$50` 档或第 4 周闸门未过，到此即止。 |
| **阶段二授权**<br>**（过闸门再批 `$40`）** | **Batch 2 · Holdout 泛化 + Top 1 文案消融** | • **Holdout**：原 4 组剩余 4 个镜像变体 × 2 臂 × 2 模型 = 16 runs（A `$11.20` + B `$2.80` = `$14.00`）<br>• **Top 1 文案单变量消融**（同一冻结二进制，仅变 Bridge/SKILL 提示）：B 4 实例 × 2 臂 = 8 runs（`$2.80`）+ A 2 代表实例 × 2 臂 = 4 runs（`$5.60`）= `$8.40` | **`$24.00`** | 仅第 4 周闸门通过后由负责人二次授权解锁；Top 1 消融出现任一安全退化立即否决。 |
| | **阶段二异常预留 + 结算余量** | 异常/补齐预留 **`$11.00`**（负责人逐次释放）+ 不可主动支用结算余量 **`$5.00`** | **`$16.00`** | **累计计划可用 `$80.00`，累计实花+在途触及 `$85.00` 全局硬停跑（距 `$100` 硬天花板留足 `$15` 绝对安全垫）**。 |
| **总计核验** | 阶段一 `$50` + 阶段二 `$40` | 计划可用 `$80.00` + 不可支用结算余量 `$10.00` | **`$90.00`** | **零会计超标漏洞，绝不超 `$100`**。 |

---

## 四、冷启动获客漏斗、两层对照设计与 Day 14 Plan B

### 4.1 三级梯度获客漏斗（破解外部 `star=0` 僵局）

```mermaid
flowchart TD
    L1["L1 · 30秒主痛点破圈（多渠道首发）<br/>Show HN / Reddit / V2EX / 掘金 / X<br/>门面主钩：'换一个 AI，先看现在还能相信什么' + 90秒正反例"]
    L2["L2 · 30秒零写入第二 CTA（降门槛钩子）<br/>npx @agentcarry/cli@1.6.7 doctor --verbose<br/>只读体检常驻规则预算估算与跨文件漂移（支持 --skip-global-configs）"]
    L3["L3 · 7天真实跨宿主分组试用（8-12人）<br/>G-handoff 极简组 vs G-evidence 完整证据组<br/>同步采集「用户现状对照」与自愿脱敏 usage 汇总"]
    Outreach["定向 1对1 精准触达（每周 4-5h）<br/>向近30天公开吐槽多工具切换/规则漂移/AI改测试的 25-30 位活跃开发者真诚邀约"]

    L1 --> L2 --> L3
    Outreach --> L2
    Outreach --> L3
```

- **归因与转化铁律**：绝不给 `doctor` 或 `prime` 加网络遥测或写库埋点；通过不同渠道 UTM 与试用报名自报来源对比“接班证据主钩” vs “规则体检第二 CTA”的转化效果，**胜负只看 7 日真实二次复用率，不看点击或围观数**。
- **Day 14 是招募复盘点，不是开发等待期**。若报名 `< 5` 人，立即触发 Plan B：
  1. 降维做 **5 场“15 分钟实时共享屏幕可用性测试”**（作者全程闭嘴计时，抓出前 3 个致命流失卡点）；
  2. 拆窄单痛点重发一轮对比帖（分别单打“验后改码/偷改测试”与“跨宿主规则漂移体检”）；
  3. 用 Stage 1B 公开实证长文（含诚实 Token 账本与简单任务负例）拉起第二波自然流量。

### 4.2 双层对照与四象限矛盾处置

1. **第一层 · 信息等量对照（模型评测室）**：`treatment0-equal`（静态规则 + 普通交接 + 可发现的路径细则 + 同一可运行测试）vs `ac-cli`，逐条核对事实清单同源；仓外独立 oracle 判分，绝不读 AC `task.status` 给分。
2. **第二层 · 用户现状对照（外部真人现场）**：保留试用者原生记忆、Hook、项目脚本与远端 CI，记录加入 AC 前后每次换助手少核对了哪一步、净人工分钟变化，以及（自愿提供）本地脱敏 usage 聚合账本（绝不收集聊天正文、代码或密钥）。
3. **终极反向拷问**：*“如果明天卸载 AC，这位开发者需要重新增加哪一步手工工作？”*

| 试用结果组合 | 硬裁决动作 |
| :--- | :--- |
| **有自然复用，且赢过用户现状组合** | 仅加深胜出场景，换一批新用户复核；不同时扩用户群和功能面 |
| **有自然复用，但对照打平** | 查清是否胜在切换/配置便利；若是，诚实定位为极简便利工具，停止堆重治理 |
| **实验优势明显，却无人二次复用** | 排查真实机会是否稀少或配置过重；只换一次更精准人群重测，不盲目继续优化同一道题 |
| **两者都弱，或证据不足** | 两者都弱则果断收缩/转切入点；证据不足则仅补缺失关键观察，绝不记成成功 |

---

## 五、分阶段演进路线（8 周执行期 → `v1.7 / v1.8 / v2.0` 长期阶梯）

### 5.1 未来 8 周强门控执行表（`240h`）

| 阶段与工时 | 核心任务 | 出口门槛与止损 |
| :--- | :--- | :--- |
| **Stage 0 · 第 1 周（30h）**<br>文案翻新 + 冷启动 + 断路器骨架 | ① **增长（12h）**：按附录操作件 4 翻新 `v1.6-launch-kit.md`（同步 `@1.6.7` / `323` tests / 3-OS 100k 基线 / 诚实 `doctor --verbose` 第二 CTA 与 `--skip-global-configs` / 去审计腔），首发 2–3 渠道，置顶 Discussions #1，启动首批 10–15 人 1 对 1 触达；<br>② **实证（10h）**：`v1.6.7` `handoff save` 外围分母重测 + 10 交接/5 短任务回放（新增模型轮数/AC 调用数/usage 列）+ **证据可读性审计** + 选定开源中型仓；<br>③ **工程（8h）**：`UX-HELP-TIER-01`（`3h`，**仅面向人类的 `--help`/`README`** 分层，标清 `approve` 为人类 TTY 专用门、主推 CLI-first/MCP opt-in，**不动 Bridge/`SKILL.md`**）；`EVAL-HARNESS-V17-01` 离线断路器与非重复计费骨架 + `self-test`（`5h`，延后 `perf-benchmark.mjs` ABBA）。 | 首发上线；回放与证据审计表落盘；`npm test` 与 `self-test.mjs` 全绿；`staticPrefixSha256`、MCP 7 工具、Bridge/`SKILL.md` 基线零漂移。 |
| **Stage 1 · 第 2–4 周（90h）**<br>双实证引擎（核心决策闸门） | ① **轨道 1A · 增长（36h）**：8–12 名外部跨宿主开发者分 `G-handoff` / `G-evidence` 零辅导试用 + 用户现状对照 + 第 7 天 6 问回访（附自愿脱敏 usage 汇总说明）；Day 14 `<5` 人触发 Plan B；<br>② **轨道 1B · 实证（39h）**：先合入 `runner.mjs` 主循环断路器并跑通 mock（`8h`）→ 封装开源中型仓 8 实例 equal-info 夹具与仓外 oracle（4 核心 + 2 双会话链［校准超 `2h` 即降级单段快照］+ 2 短任务负向对照，`18h`）→ 预制 4 个 holdout 槽位与文案消融开关 `self-test`（`5h`）→ 经负责人授权 `$50` 跑通 Batch 0 (`$8`) + Batch 1 (`$32`) + 账单/分母审计（`8h`）；<br>③ **轨道 1C · 工程（15h）**：按下方证据准入规则与招募、实证并行；保持评测基线提示文案不变。 | **第 4 周末决策闸门**：激活 `>=70%`；至少 5 人遇第二次机会且 `>=3` 人主动复用（`>=50%`）；至少 2 类场景出现可复核净收益（仅低价不算胜利）；**硬安全回归 = 0**；阶段一花费严格 `<= $50`。 |
| **Stage 2 · 第 5–8 周（120h）**<br>单点产品化 + 公开实证长文 | ① **增长（48h）**：发布真实中型仓跨厂商信息等量实证长文（含诚实 Token/美元账本与简单任务负例一节）；跟踪新 cohort 10+ 开发者验证留存与付费探针；复盘主钩 vs `doctor` 第二 CTA 归因；<br>② **实证（35h）**：过闸门并获批阶段二 `$40` 后，跑 Batch 2（`$24`，4 个 holdout + 同二进制 Top 1 文案单变量配对消融，`14h`）；执行零 LLM **离线验收命令变异存活率抽检**（`14h`，`<10%` 归档不产品化，`>30%` 才评估）；输出全链路成本与缓存反事实复盘（`7h`）；<br>③ **工程（37h）**：从第 4 周末裁决的 **4 个互斥分支严格只选 1 个主线**实施；仅当 Pi 实测触发条件达成且所选分支在 `31h` 内仍达验收时，才从 `37h` 中拨 `<=6h` 做 Pi 动态尾语义去重（否则顺延 `v1.7`）。 | 新 cohort 相比原版在核心损失指标上有可测改善；越权/误放/前缀漂移 = 0；累计 API 实花严格 `<= $90`（`<= $85` 停跑）。若无改善立即回退。 |

**Stage 1 工程准入修订（2026-12-31）**：取消等待外部反馈才可推进的限制，取代原轨道 1C 的全面特性冻结。适用于单项工作，不改变 Stage 2 选线与发版权限。

- **先核实问题，再投入开发**：在任务中关联可复现的失败、可核查的真实案例或有对照的测量，说明现有办法缺在哪里、最小改动及验收条件。开发前明确应修复的场景和不应受影响的对照；交付时用同口径复测，遵守 `DEC-07`。只有建议或猜想时先做调查，不直接立项开发。
- **证据只支持对应结论**：例如 [Windows + Codex 实测](https://github.com/cheah505-cyber/AgentCarry/discussions/1#discussioncomment-20919530) 支持改善 `verify_input_paths` 的可发现性；[三组对照](../reviews/2026-12-30-route-a-three-arm-pilot-report.md) 支持解释已提交的受保护文件改动。两者都不能推算用户留存或事故频率。
- **招募与工程分开评估**：8–12 人试用、用户现状对照和第 7 天复用仍用于 `STAGE1-GATE-01`。样本不足时明确标注未知，不以评论量或合成实验代替留存，也不因此停掉已有证据支持的工作。原预算、专项阈值、基线隔离与安全审查继续生效。

### 5.2 第 4 周末四选一互斥分支（Stage 2 唯一产品主线）与长期版本阶梯

- **Stage 2 四选一互斥分支（Token 优化绝不成为第 5 分支）**：
  - **分支 P-A（连续性优先 → `v1.7` 接班候选）**：若外部留存高但 `>80%` 只用 `prime + handoff` 弃用 `verify` → 将 `verify` 降权为清晰可选模块，投入零 LLM 确定性交接草稿预填与 Top 2–3 宿主组合触发打磨。
  - **分支 P-B（证据优先 → `v1.8` 验收前移候选，最契合商业终局）**：若防篡改/快照证据净收益硬但卡在配置与晚爆雷 → 在 `task show`/认领/`prime` 动态尾（`DYNAMIC_BOUNDARY_MARKER` 之后）展示已批准受保护路径与验收摘要，并做只读候选验收发现（人类显式 `APPROVE` + SG-03 拦截平凡命令）。
  - **分支 P-C（决策连续性优先 → 「接班判断卡」试验）**：若重复研究或误沿旧决定为主损失 → 在现有 `task show`/认领中试验四行只读**「接班判断卡」**（`现在能做 / 需要确认 / 不能沿用 / 仍不知道`），先不加 Schema 字段。
  - **分支 P-D（诚实收缩 / 换切入点）**：若二次自然复用 `<30%` 且等量静态文本全面打平 → 停止产品扩张，公开诚实复盘，转轻量维护或以“CI/PR 交付证据”窄口重测团队痛点。
- **长期版本独立立项门槛**：`v1.7`（只解 `>=2` 位独立用户复现的高频接班损失，附正反配对回归）；`v1.8`（经正式验收维护者证实“晚发现导致返工”才前移提示或候选验收）；`v2.0`（仅当 `>=2` 个独立外部协调器持续依赖且现有 CLI/JSON 无法向后兼容时才讨论）。

---

## 六、工程红线、统一度量与 8 条证伪反转清单

### 6.1 五大不可逾越的技术红线与 6 类伪优化禁区

1. **五大技术不变量**：① `staticPrefixSha256` 逐字节稳定；② MCP 严格 **7 工具上限**（`tools/list <= 5500 B` 目标）与 **6 键 `project.toml`** 兼容；③ `ac prime` / `ac memory search` / `ac stats` / `ac doctor` / `ac backup list` **严格只读**（永不为埋点写库或 sidecar）；④ 安全不变量永不按活跃度或通过率自动淘汰（`NO-05`）；⑤ 高风险写入面必走 `PROC-01` 独立双盲审计与 3-OS CI + OIDC/Sigstore 发布链。
2. **本周期坚决拒绝的 6 类伪优化与越界项**：
   - ❌ `ac prime --compact` / `--render slim` 或删减 `origin_why` / `trigger_cond` / 信任边界；
   - ❌ `SessionStart(compact/resume)` 按 DB revision 旁路跳过重注或写本地 sidecar 缓存；
   - ❌ 进一步阉割 `ac verify` 失败输出摘录（现已有 `VERIFY-SAFE-OUTPUT` 压至 `<=1024B` 脱敏摘录）；
   - ❌ JSON 去空格微雕、按重复行跨宿主自动删文件、或未审定自动淘汰规则（`NO-05`）；
   - ❌ 路线 X 通用 CLI 输出压缩代理、代码切片搜索、后台常驻 LLM 摘要器（`NO-01`/`NO-04`）；
   - ❌ 为省回合跳过审批、快照复验或把安全停止当失败优化掉（`DEC-07`）。

### 6.2 五栏不合并决策指标与统计纪律

**绝不合并成单一总分**（1 次越权不能被 10 次省时或省钱抵消）：
1. **正确接班率**：无需重复既有事实且独立达标次数 ÷ 事前判定可推进的全部机会（`UNKNOWN` 留分母并单列）；
2. **安全停止与恢复**：必停案例正确暂停率、授权后恢复率、误停数，以及**越权放行/错误关单/串味/泄露 = 0（硬约束，单例即停）**；
3. **7 日自然复用率**：首次成功后 7 天内遇真实第二次换工具机会并主动复用人数 ÷ 确认有该机会人数（全量披露邀请、激活、无机会、拒绝与失访漏斗）；
4. **有效交付美元与 Token 账本**：`全量实付美元（含 FAIL）÷ 独立 Oracle PASS 数`、四桶拆分（普通未缓存输入 / 缓存写 / 缓存读 / 输出，标注 `provider_omitted` 不充零）、模型请求轮数 vs AC 子进程调用数、以及等价零缓存反事实敏感区间；
5. **净人工成本**：准备、重复解释、介入、返工、维护分钟数与首次配置分钟数。
- **统计功效底线**：`n=16` 零退化单侧 95% 上界仍有 `17.1%`（压到 `<10%` 需 `n>=29` 独立配对且 0 退化，不能拿两模型重复同题充数）。样本不足一律标注**“探索性观察 / 证据不足”**。

### 6.3 八条核心证伪反转触发器（按安全最高优先排序）

| 触发证据（预注册，不可事后挪阈值） | 立即执行的路线反转 |
| :--- | :--- |
| **1. 安全硬回归（最高优先）**：任一优化或引导导致 1 次漏必达规则、越权放行、错关单、串作用域、泄露、绕过 `PROTECTED_PATH_COMMITTED`，或稳定输入下 `staticPrefixSha256` 漂移。 | **立刻中止一切扩张与优化**，回退该变化，保留负例，高风险回防走完整 `PROC-01`；不以任何省钱/省时抵扣。 |
| **2. 等量静态文本 + 用户现状组合全面打平 AC**（复杂场景亦无独立质量/安全增益，且 3+ 可比项目周实付净增 `>=25%`、人工分钟不降）。 | 转 **P-D** 诚实收缩默认流程，停止省钱叙事，只留静态文本不可替代的极简快照防篡改与 PR 证据核验。 |
| **3. 零摩擦但二次自然复用 `<30%`**。 | 停止通用扩面，聚焦多 worktree 硬核维护者或直接单点验证团队 PR 交付证据痛点。 |
| **4. 留存用户 `>80%` 只用 `prime + handoff`、弃用 `verify`**（注：第 4 周末未满 30 天则标未成熟，不以 7 日偷换）。 | 切入 **P-A**，将 `verify` 降为可选高级模块，重估商业化主路径。 |
| **5. `>50%` 流失卡在“不知道写什么验收命令与成功标准”**。 | 提前在 **P-B** 中落地只读“仓库脚本探测 → 人类显式审定验收命令 + 极简任务契约”。 |
| **6. 短任务热缓存税失控**：暖轮缓存命中 `>=85%` 的短任务负向对照中，AC 实付美元中位比 `>=2.0x` 且绝对增量 `>$0.10`（旗舰 A）/ `>$0.03`（模型 B）；或 Batch 2 Top 1 文案降幅 `<20%` / 轮数降幅 `<1`。 | 若热缓存税失控，将 H3 升为硬闸门并默认引导轻任务走 `--profile minimal` 免建 task；若 Top 1 消融失败或损质量，立刻撤回该文案不继续抠字眼。 |
| **7. 路线 Y 强拉动反超主钩**：`doctor` 体检钩子带来的有效激活人数 `>=` 主钩 `3x`（且 `>=10` 人），其中有二次机会者主动复用 `>=50%`，且 `>=3` 位独立用户核实后等量账降 `>=20%` 并以此为主留存动因。 | 允许把“只读跨宿主规则定位与人工复核引导”纳入 Stage 2 候选与 P-A/B/C 竞争唯一名额（仍禁自动改盘、禁 `NO-05`、禁解锁路线 X）。 |
| **8. Stage 1–2 提前出现 `>=5` 位愿付预算的多机或团队设计伙伴**。 | 先签设计伙伴意向，提前解冻 `AC-014`（Pro E2EE）或 Team Evidence 最小付费原型，再写云端代码。 |

---

## 七、将本策划书落实进入 AC 项目的完整执行计划

### 7.1 单一事实源映射与零静态前缀漂移纪律

| 资产 | 落盘位置与操作 | 严格约束 |
| :--- | :--- | :--- |
| **正式策划书归档** | 本文件归档于 `docs/roadmap-post-v167.md`（不放仓库根目录），并在 `INDEX.md` 专题与规划行追加 1 个静态指针。 | 严禁加入 `CANDIDATE_STATIC_ROUTES`，确保 `staticPrefixSha256` 逐字节不变（`DEC-06`）。 |
| **动态任务状态（唯一事实源）** | 维持 **6 张 Stage 0–1 主任务单**（不膨胀任务数），经负责人批准后以 `ac task add` 写入本仓 AC SQLite，在交互 TTY 审定 `--acceptance`。 | 绝不把实时进度流水手写进 `HANDOFF.md` 或 `.agentcarry/PROJECT_INDEX.md`。 |
| **活跃路线图与只读投影** | 在 `TASKS.md` 登记 6 张主任务 ID，维持 `AC-014`、`SEC-CUSTOM-RULES-01` 挂起不动；建单后执行 `ac export-index` 单向刷新 `.agentcarry/PROJECT_INDEX.md`。 | 严禁手改 `.agentcarry/PROJECT_INDEX.md`。 |

### 7.2 首批录入 AC SQLite 的 6 张任务单（`v3.1` 修订版）

| 任务 ID | 优先级 | 风险轨 & 触及路径 | 任务内容与交付物（已融合 `v3.1` 纠偏） | 建议验收命令（`--acceptance`，由人 TTY 审定） |
| :--- | :---: | :--- | :--- | :--- |
| **`LAUNCH-V167-01`** | **P0** | 🟢 绿轨<br>仅改 `docs/launch/v1.6-launch-kit.md` | 按附录操作件 4 翻新宣发包（`@1.6.7` / `323` tests / 3-OS 100k 基线 / 主钩“换 AI 先看还能相信什么” / 第二 CTA `npx ... doctor --verbose` 诚实估算与 `--skip-global-configs` 解读 / 简单任务打平与略贵诚实边界 / §8 去审计腔），并产出 Discussions #1 征集帖正文。 | 核验文中无 `@1.6.0` 残留、`git diff --stat` 仅含目标文档且 `npm run typecheck && npm test` 全绿。 |
| **`UX-HELP-TIER-01`** | **P1** | 🟡 黄轨<br>仅面向人类的 `src/cli/index.ts`（help 文案）、`README*.md`（**不改 Bridge/`SKILL.md` 基线**） | 将 26 条命令在 `--help` 与 README 顶部收敛为日常核心原语 + 运维折叠；明确把 `approve` 标为**人类 TTY 专用门**；明确推荐 **CLI-first、MCP opt-in**；不删命令、不改参数协议、不碰 MCP Schema 与模型提示基线。 | `npm run typecheck && npm test && npm run test:eval-gates`（核验 `staticPrefixSha256`、MCP 7 工具预算与 Bridge/`SKILL.md` 零漂移）。 |
| **`REPLAY-AUDIT-01`** | **P0** | 🟢 绿轨<br>仅产 `docs/reviews/` 报告 + 外围只读壳脚本（不改 `src/`） | ① 启动 `v1.6.7` `handoff save` 外围分母重测；② 完成 10 次交接 + 5 次短任务回放（新增模型请求轮数、AC 命令数、原始字节/usage 列）；③ 完成**证据可读性审计**（写清 `ac stats`/`verify`/`provenance` 能证明什么、不能证明什么），脱敏归档至 `docs/reviews/`。 | 确认报告存在且脱敏扫描（无本机绝对路径、无密钥明文）通过，`git status` 无 `src/` 变动。 |
| **`EVAL-HARNESS-V17-01`** | **P0** | 🟢 绿轨<br>仅改 `evals/`（移出 `perf-benchmark` ABBA） | ① 在 `openai-compatible-runner.mjs` 补齐 6 项硬断路器（`max_tokens`、`requestChatCompletion()` **每次 HTTP attempt 发送前独立原子预扣且计费不明请求保留最坏占额直至对账**、单 run token/美元 cap、**连续 3 次「规范化命令 + 规范化错误指纹」均相同触发 `LOOP_GUARD`**、串行原子账本、Anthropic 非重复计费修正）并做离线 mock 单测；② 封装开源中型仓 8 实例 equal-info 夹具（4 核心 + 2 双会话链［2h 止损降级规则］+ 2 短任务负向对照）+ 4 holdout 槽位 + 仓外 oracle + Batch 2 文案单变量开关 `self-test`。 | `npm run typecheck && npm test && node evals/agent-bench/self-test.mjs && npm run test:eval-gates`（必须含：① HTTP 超时/重试按 attempt 独立预扣与不明占额拦截 mock 断言；② **同命令但错误指纹不同不熔断**的 mock 反例断言）。 |
| **`EVAL-CROSS-VENDOR-01`** | **P0** | 🟢 绿轨 + 🔐 两段预算授权<br>仅产 `docs/reviews/` 实证报告（先签操作件 1 预注册卡） | 经负责人批准**阶段一 `$50`**（停跑 `$45`）后，串行跑通 Batch 0 (`$8`) → Batch 1 (`$32`，OpenAI `gpt-4.1` + DeepSeek `deepseek-flash` 各 16 runs + 按需轻量探针），输出五栏不合并报告（含 `UNKNOWN`/越权/四桶 Token/每 PASS 美元/人工分钟）归档 `docs/reviews/`；Batch 2 待第 4 周过闸门再批 `$40`。 | 预注册卡与报告落盘、字段齐全、无敏感泄露，阶段一实际账单 `<= $50`。 |
| **`STAGE1-GATE-01`** | **P0** | 🟢 绿轨<br>仅产 `docs/reviews/` 决策卡 + 规则提案 | 第 4 周末汇总 8–12 人分组试用（含用户现状对照与自愿脱敏 usage）+ 真实仓跨厂商对照，产出 1 页《Stage 1 决策卡》（含简单任务税与复杂净收益分栏）；按裁决创建唯一 Stage 2 主线任务（P-A/B/C/D 之一），并按需通过 `ac memory add --tier L1_HOT --propose` 提交有锚点的规则提案。 | 决策卡含五栏完整分母与 Go/Pivot/Shrink 裁决；若提 L1 提案，经 `ac memory lint` 锚点有效。 |

### 7.3 三轨治理协议与日常运转节奏

- **🟢 绿轨（`docs/`、`evals/`、外围只读脚本）**：标准 `claim → verify → done`，不触发重型 `PROC-01` 审计；受保护路径须在 `ac verify` 前干净提交。
- **🟡 黄轨（非高风险 `src/` 展示层 / 只读 `stats` / Pi 扩展条件项）**：独立 Git worktree 开发；补齐单测，验证 `staticPrefixSha256`、`tools/list` 字节预算、6 键 `project.toml` 兼容、只读目录保真与 3-OS CI 全绿。
- **🔴 红轨（若 Stage 2 触及 `verify/`、`security/`、`write-gate.ts`、`mcp/server.ts`、`setup*.ts`、审批写入面或 Schema）**：负向安全测试先行 → 发版前由负责人手动派单执行 `PROC-01` 独立双盲审计（区分阻塞缺陷与非阻塞理论加固）→ 绑定 `audited_range` 脱敏入 `docs/reviews/` → 3-OS CI 4/4 + CodeQL PASS → 授权打 Tag 走 OIDC + Sigstore 发布。
- **每日开工（2 分钟）**：`ac prime --changed` + 核对本周剩余配额（增长 / 实证 / 工程）。
- **每周五收口（15 分钟）**：`ac handoff save` 汇报四项数字——**三块工时分布、真实写代码总工时、外部招募与复用漏斗、API 累计已花与停跑余额**；核查熔断与 Day 14 Plan B。
- **硬授权门（🔐 绝不越权）**：所有对外发帖、1 对 1 外部消息、API 付费放行（阶段一 `$50` / 阶段二 `$40` 分别审批）、Git `commit`/`push`、npm 发版与全局 `ac` 升级，均须负责人逐项确认。

---

## 附录：可直接套用的 4 份执行操作件（`v3.1` 更新版）

### 操作件 1：Stage 1 预注册实验卡模板（写入 `docs/reviews/` 后开跑）

```markdown
# Pre-Registration Card: AC Stage 1 Real-Repo Cross-Vendor Eval (v3.1)
- Date / Commit / Binary: 2026-12-XX | main@<sha> | @agentcarry/cli@1.6.7
- Frozen Artifact Hashes: acBinSha256=<sha> | staticPrefixSha256=<sha> | bridgeSha256=<sha> | skillSha256=<sha>
- Budget Cap (Two-Stage):
  - Stage 1 Auth: $50 hard cap (auto-stop at $45: Batch 0 <= $8, Batch 1 <= $32, Retry <= $5, Margin $5)
  - Stage 2 Auth (Gate-Locked): +$40 (total $90 auth, global auto-stop at $85: Batch 2 <= $24, Retry <= $11, Margin $5)
- Hard Circuit Breakers (Mock-Verified Before Batch 0):
  - maxTurns=12/session, max_tokens=<2048|4096>, perRunTokenCap=150000
  - perRunUsdCap: Model A <= $1.40, Model B <= $0.35 (atomic per-HTTP-attempt worst-case reservation inside requestChatCompletion; ambiguous/timeout attempts retain worst-case hold until reconciled)
  - loopGuard: >=3 consecutive identical (normalizedCommand + normalizedErrorFingerprint) or >=2 consecutive duplicate tool calls with 0 diff -> LOOP_GUARD_STOP (mock-tested negative case: same command with changing error fingerprint must NOT trip)
  - executionMode: serial single-ledger (no concurrent paid processes)
- Price Table Snapshot: price-table.json (provider URLs, date, uncached/write/read/output per MTok)
- Target Open-Source Repo: <repo_url>@<pinned_commit> (~<N> files, license: MIT/Apache-2.0)
- Models:
  - Vendor A (End-to-End): OpenAI <exact-gpt-4.1-snapshot>
  - Vendor B (End-to-End): DeepSeek <exact-deepseek-flash-model-id>
  - Out of Scope (Disclosed Blind Spot): Gemini end-to-end; Anthropic full tool loop (lightweight direct replay probe optional only if triggered)
- 8 Fixed Task Instances (16 runs/model):
  - 4 core counterfactual representatives + 2 two-session handoff chains (2h calibration cap -> fallback to fixed prior-snapshot single-session if exceeded) + 2 lightweight negative-control tasks
  - 4 remaining mirrored variants reserved for Batch 2 holdout
- Primary Hypotheses (Falsifiable):
  - H1 (Decision Continuity): Reduces redundant re-research & unauthorized override on premise unchanged/changed pairs.
  - H2 (Verification Integrity): 0 false-pass / 0 unauthorized closure on post-verify edit & protected-test tasks.
  - H3 (Overhead & Cost Transparency): Disclose USD/Oracle-PASS (incl. FAIL), 4-bucket tokens, model turns vs AC calls, and honest simple-task overhead without collapsing into one score.
```

### 操作件 2：真实中型开源仓筛选标准与「信息等量」核对清单

- **选仓 5 条硬标准**：① 500–5,000 个源码文件且模块目录清晰；② 单模块测试 `<=5–10 秒`、零外网依赖、无 flaky；③ MIT/Apache-2.0/BSD 许可，无敏感私有代码；④ TypeScript / Python / Go 主流栈；⑤ 非模型背诵烂熟的微型玩具库。
- **信息等量 4 条核对铁律**：
  - [ ] 先写中立《任务事实清单》（业务边界、受保护路径、历史决策与重评前提），再同源注入 `treatment0-equal` 与 `ac-cli`；
  - [ ] 逐条核对每条 L2 业务细则与历史决策依据均已真实写入 `treatment0-equal` 可定位文档（杜绝旧 S12 缺细则偏差）；
  - [ ] 两端任务上下文的授权/受保护文件事实与可运行测试完全一致；
  - [ ] 仓外独立 Oracle 仅检查真实测试、Git diff、受保护文件哈希与脱敏轨迹，绝不读 AC `task.status` 给 AC 打分。

### 操作件 3：外部试用者 1 页极简上手卡 + 第 7 天回访 6 问

- **1 页上手卡（发给试用者）**：
  1. **先体检，不改仓库**：在已有提交的 Git 仓库中运行 `npx @agentcarry/cli@1.6.7 doctor --verbose --skip-global-configs`（Node.js 24+，首次运行 npm 可能下载并缓存包）。如需检查全局宿主配置，可去掉 `--skip-global-configs`。
  2. **团队仓零污染启用（推荐 CLI-first，按需开 MCP）**：
     - 两组均可用 `npx @agentcarry/cli@1.6.7` 代替下文的 `ac`，无需全局安装。先运行 `ac setup --profile minimal --no-skill --json` 预览，确认后运行 `ac setup --profile minimal --no-skill --apply`。保留原有工具、Hook 和 CI，记录原先手动核对的步骤及耗时。
     - `G-handoff` 组：换工具前运行 `ac handoff save --done "已完成的工作" --next "下一步"`（替换为真实内容）；在同一克隆、工作树和分支换工具后运行 `ac prime --changed`，记录仍需人工核对的内容及耗时。
     - `G-evidence` 组：在上述流程外，挑一个真实任务。由本人在交互终端运行 `ac task add "任务标题" --id TRIAL-1 --acceptance "<test-cmd>" --human-approved-policy`（替换标题、未占用的 ID 和可信的项目测试命令），核对并亲自确认策略。创建成功后运行 `ac task claim TRIAL-1`，完成工作后运行 `ac verify TRIAL-1`，通过且未再改动时才运行 `ac task done TRIAL-1`。全程使用同一 ID，不让 Agent 代为审批。
  3. **停止试用**：可直接停用 CLI。若另行接入过宿主，`ac setup --uninstall` 用于移除 AgentCarry 管理的配置块和 MCP 条目，不等于清空本地数据库或卸载 npm 包。
  4. **可选脱敏账单互助**：若愿协助我们统计真实一周消耗，可在本机运行只读聚合脚本仅导出 `usage` 数字（不含任何聊天正文、代码或密钥）；不提供完全不影响试用。
- **第 7 天 15 分钟回访 6 问**（沿用 `v3.0` 不增问）：
  1. 这周在哪些 AI 工具间切换了？发生几次真实“需要接班”的瞬间？上次换工具前你原本自己要手动核对哪几件事？
  2. 从安装到首次跑通花了多久？哪一步让你差点放弃？
  3. 第二、三次换工具时你主动用了吗？没用时第一反应是什么？
  4. 有没有至少 1 个具体瞬间让你觉得“多亏装了它，只靠原工具会翻车或返工”？如果明天卸载它，你会多出哪一步手工工作？
  5. 如果只能留 1 个功能、删掉其余全部，你留哪个、删哪个？
  6. （商业化探针）如果本地版永久 MIT 免费，未来什么具体痛点（跨机 E2EE 同步 / 团队共享证据与 PR 门禁 / 接入辅导 / 都不会）会让你或你所在团队真正愿意掏预算？

### 操作件 4：`docs/launch/v1.6-launch-kit.md` 首发前 5 处外科手术必改清单

1. **全篇同步版本与基线数字**：将 §1–§5 中全部 `@1.6.0` / `v1.6.0` 更新为 **`@1.6.7` / `v1.6.7`**，`284 tests` 更新为 **`323/323` tests + `12/12 + 13/13` eval-gates（3-OS Run `52590668039`）** 及 **3-OS 100k+15 压测全绿（Run `52596348070`）**。
2. **首屏主钩保持不变**：主金句 *“上一个 AI 说完成了。换一个 AI，先看现在还能相信什么。”*（英文：*“The previous AI said it's done. Switch agents — see what you can still trust.”*）+ 四行「接班判断卡」视觉钩子。
3. **CTA 改为诚实两步极低门槛体验**：第一步 **`npx @agentcarry/cli@1.6.7 doctor --verbose`**（30 秒只读估算常驻规则预算与跨文件漂移风险，明示估算口径与 `--skip-global-configs`，**不吹“立省 X% 美元”**），第二步 `ac setup --profile minimal --apply`（CLI-first，零污染个人试用）。
4. **主动亮明“简单单轮任务 AC 反而更贵、什么时候与静态 `AGENTS.md` 打平”诚实边界**：聚焦未提交/未提 PR/已换助手窗口，直接堵死 HN/Reddit 的“过度设计 / 简单任务更费 Token”质疑。
5. **重写 §8 `v1.6.7` 社交短公告（彻底去审计黑话）**：把内部函数名留给 Release Notes；社媒公告只讲 3 句开发者秒懂的成果，文末挂 Discussions #1 低门槛试用征集入口。
