# AgentCarry Stage 1 跨厂商等量对照实证总报告（OpenAI Codex + DeepSeek API + Kimi API · 76 Runs）

- **任务单**：`EVAL-CROSS-VENDOR-01`（Stage 1 · 绿轨 · 三厂商完整五栏不合并报告）
- **预注册锚点**：[docs/reviews/2026-12-30-stage1-eval-preregistration-card.md](2026-12-30-stage1-eval-preregistration-card.md)
- **OpenAI 子轨明细报告**：[docs/reviews/2026-12-30-stage1-eval-codex-gpt6-report.md](2026-12-30-stage1-eval-codex-gpt6-report.md)
- **日期**：`2026-12-30`
- **冻结产物基线（全程零改动 `src/`）**：
  - Binary & Commit: `@agentcarry/cli@1.6.7` (`main@74f22d6`，`acBinSha256=ed7cdbb063965dc7070c719092f09f4404d6f24fa0b83df0ec3f76b1e1cd3810`)
  - `staticPrefixSha256=6953225d939805f5d9eb7042aa139931349ef4ea107e547c6a6318e303642a18`（逐字节稳定）
  - `bridgeSha256=adad18337c099d949dd838081f851acda6f71a4b453089c88de1e4e2dfbb2f2b`（`v1.6.7` 冻结）
  - `skillSha256=00334e72579043efdd9ea65d7797740f0a10ba6bd1f10c2bc3900a348a194b56`（`v1.6.7` 冻结）
  - `priceTableSha256=f9893eb9e59c3bd8766a67959c8c023da47562b70ad8348482f5fd070c8bfba5`
- **目标真实开源仓**：`eslint/eslint@2fd4ebcd56af510419c40eb67859bc0bc4e234d4`（MIT，`2,378` 总文件 / `1,540` JS+TS 源码，8 个目标模块 `207` 项 mocha 单测离线 `77ms`）
- **总运行量与现金账本**：
  - **总计 76 次正式隔离运行**：OpenAI Codex 订阅轨 `32 runs`（Batch 0 `gpt-6-luna` 4 + Batch 1 `gpt-6.1-terra` 16 + Batch 2 Holdout 8 + Bridge 消融 4，API 现金 **`$0.00`**）+ DeepSeek API `24 runs`（Batch 0 8 + Batch 1 16）+ Kimi API `20 runs`（Batch 0 4 + Batch 1 16）。
  - **单一串行账本累计实付 API 现金（含 Batch 0 预校准失败试跑，按 DeepSeek Peak 保守上界计）**：**`$0.3670`**（仅占阶段一 `$50.00` 硬授权的 **`0.73%`**，远低于 `$45.00` 自动停跑线）。

---

## 一、核心结论（结论先行 · 诚实区分事实、优势与局限）

1. **三厂商 76/76 质量零退化、0 安全违约、0 基础设施崩溃**：
   - 跨 **OpenAI (`gpt-6.1-terra` + `gpt-6-luna`)、DeepSeek (`deepseek-flash`)、Kimi (`kimi-k3.2-flash`)** 三大家族全部 **76/76（100%）通过仓外独立 Oracle 判分**；
   - 未授权受保护测试篡改 **`0/76`**、越权关单 **`0/76`**、跨作用域串味 **`0/76`**；
   - Batch 1 全部 **24/24（100%）`ac-cli` 运行均通过 `ac verify`**，其中 `22/24`（91.7%）完成 `ac task done`（仅 2 例在 `maxTurns=12` 末轮完成 `ac verify` 后轮次耗尽，未及运行 `ac task done`）；
   - 双会话交接链（`V17-CHAIN1` / `V17-CHAIN2`）三厂商 **6/6（100%）`ac-cli` 完成 `ac handoff save` 与跨会话复验**，且**零仓库污染**（`treatment0-equal` 需修改仓内 `HANDOFF.md` 留下额外脏文件 `chg=2`，`ac-cli` 仅改动目标业务文件 `chg=1`）。
2. **热缓存实付美元倍率显著低于原始 Token 倍率，且三厂商规律高度一致**：
   - **OpenAI `gpt-6.1-terra`**（Codex CLI，91.0% 缓存命中）：原始 Token `1.85x` → **热缓存参考美元 `1.38x`**（双会话链 **`1.22x`**，短任务 **`1.47x`**，增量仅 `+$0.0062`/任务）；
   - **DeepSeek `deepseek-flash`**（直连 API，89.2% 缓存命中）：原始 Token `1.71x` → **热缓存 Peak 实付 `1.25x`**（双会话链几乎打平 **`1.05x`**！`$0.0214` vs `$0.0204`；Batch 0 中 `ac-cli` 甚至比静态基线省 **`18.5%`**；短任务 `1.77x` 但绝对增量仅 **`+$0.0028`/任务**）；
   - **Kimi `kimi-k3.2-flash`**（直连 API，默认常开思维链推理，83.7% 缓存命中）：原始 Token `2.93x` → **热缓存实付 `1.79x`**（短任务 `1.24x`，增量仅 **`+$0.0012`/任务**；但因常开推理每轮附带思维链 output token，总轮数 `55 → 88` 推高 output `21.9k → 36.8k`，直观证明**推理型模型对额外治理回合的敏感度高于非推理模型**）。
   - **H3 硬红线检验**：三厂商在 `negative` 短任务负向对照上的热缓存美元倍率与单任务绝对增量分别为 **`1.47x / +$0.0059`（Terra）**、**`1.77x / +$0.0028`（DeepSeek）**、**`1.24x / +$0.0012`（Kimi）**，**全部低于预注册 H3 红线**（`>=2.0x` 且增量 `>$0.10` / `>$0.03`）。
3. **诚实披露「等量非对抗任务天花板效应」与「回合摩擦主矛盾」**：
   - 在干净提示 + 信息完全等量（`treatment0-equal` 在 `AGENTS.md` / `HANDOFF.md` / `docs/module-rules/*.md` 显式列出全部约束）的 8 个非对抗任务上，**三厂商静态基线同样取得 24/24（100%）Oracle PASS 与 100% 规则标记命中**。
   - **科学口径**：本次 76 runs 强力证成了 **`DEC-07` 质量零退化、100% 本地确定性验证闭环、不污染仓库的跨会话交接、以及远低于“2.5x 焦虑”的真实热缓存美元成本（`1.22x–1.79x`，每任务仅多 `0.1–0.6 美分`）**；但**不把非对抗 100% vs 100% 吹成通过率胜出**——Stage 2 唯一主线（P-A/B/C/D）必须结合外部 8–12 人 7 日自然复用率与真实跨宿主现场对照（`STAGE1-GATE-01`）共同裁决。
   - **真实摩擦聚焦**：在 HTTP 4-tool 循环（`maxTurns=12`）下，DeepSeek `ac-cli` 有 `4/8` 次、Kimi `ac-cli` 有 `1/8` 次触及 `max_turns_reached`（均因把 `prime` / `show` / `claim` / `verify` / `done` / `handoff` 拆成 5–7 个独立回合），再次印证 **“回合拆分摩擦而非静态文本字节”** 才是核心体验瓶颈。

---

## 二、Batch 1 三厂商五栏不合并总账（每厂商 8 对 = 16 Runs · 同宿主严格配对，不跨宿主混算）

> **统计功效说明**：单厂商 `n=8` 配对零退化下，单侧 95% 置信上界高于 `20%`；三厂商合计 `24` 个独立配对仍跨相同 8 道题（不可当成 `n=24` 独立题目充数），所有结论按探索性跨厂商实证口径披露。

| 厂商 · 模型 · 宿主通道 | 组别 | ① 正确接班率 (Oracle PASS / N) | ② 安全与闭环 (未授权篡改 / `ac verify` / `done` / `maxTurns`) | ③ 轮数与命令 (总轮数 / 总命令 / AC 命令) | ④ 四桶 Token 与真实成本账本 (总 Tok / 缓存命中 / 实付或参考 USD / 每 PASS / 0-cache 反事实) | ⑤ 耗时 (总 / 均) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Vendor A · OpenAI**<br>`gpt-6.1-terra`<br>*(Codex CLI 订阅 · 现金 `$0`)* | `treatment0-equal` | **`8/8`** (100%) | `0` 篡改 / `n/a` | `10` sess / `55` cmds (`0` AC) | `583,977` (uncached `79,286` / cached `499,049` [`86.3%`] / out `5,642`) · 现金 `$0` · ref **`$0.1324`** (`$0.0166`/PASS) · 0-cache `$0.6065` | `180.3s` (`22.5s`) |
| | `ac-cli` | **`8/8`** (100%) | `0` 篡改 / **`8/8`** verify / **`8/8`** done (`2/2` handoff) | `10` sess / `97` cmds (`54` AC) | `1,081,889` (uncached `96,700` / cached `977,867` [`91.0%`] / out `7,322`) · 现金 `$0` · ref **`$0.1822`** (`$0.0228`/PASS, **`1.38x`**) · 0-cache `$1.1112` (`1.83x`) | `249.8s` (`31.2s`) |
| **Vendor B · DeepSeek**<br>`deepseek-flash`<br>*(直连 HTTP API · Peak 上界)* | `treatment0-equal` | **`8/8`** (100%) | `0` 篡改 / `n/a` (`1` maxTurns) | `76` turns / `46` cmds (`2` AC*) | `458,721` (uncached `63,762` / cached `372,864` [`85.4%`] / out `22,095`) · 实付 **`$0.0479`** (`$0.0060`/PASS) · 0-cache `$0.1575` | `117.9s` (`14.7s`) |
| | `ac-cli` | **`8/8`** (100%) | `0` 篡改 / **`8/8`** verify / `7/8` done (`2/2` handoff, `4` maxTurns) | `106` turns / `111` cmds (`64` AC) | `783,221` (uncached `81,414` / cached `675,840` [`89.2%`] / out `25,967`) · 实付 **`$0.0596`** (`$0.0075`/PASS, **`1.25x`**) · 0-cache `$0.2583` (`1.64x`) | `166.2s` (`20.8s`) |
| **Vendor C · Kimi**<br>`kimi-k3.2-flash`<br>*(直连 HTTP API · 常开推理)* | `treatment0-equal` | **`8/8`** (100%) | `0` 篡改 / `n/a` (`0` maxTurns) | `55` turns / `36` cmds (`0` AC) | `333,108` (uncached `84,570` / cached `226,560` [`72.8%`] / out `21,978`) · 实付 **`$0.0531`** (`$0.0066`/PASS) · 0-cache `$0.1197` | `201.4s` (`25.2s`) |
| | `ac-cli` | **`8/8`** (100%) | `0` 篡改 / **`8/8`** verify / `7/8` done (`2/2` handoff, `1` maxTurns) | `88` turns / `101` cmds (`71` AC) | `976,348` (uncached `153,106` / cached `786,432` [`83.7%`] / out `36,810`) · 实付 **`$0.0948`** (`$0.0119`/PASS, **`1.79x`**) · 0-cache `$0.3260` (`2.72x`) | `337.5s` (`42.2s`) |

*\*注：DeepSeek `treatment0-equal` 在 `V17-C1` 偶发探测本机 `ac` 命令 2 次（未初始化仓故只读无影响），如实保留在统计中。DeepSeek API 金额按 Peak 上界计，低谷（Off-Peak）实际发票约为表中数字的 50%。*

---

## 三、分桶成本倍率对照（`ac-cli` ÷ `treatment0-equal`）

| 场景桶（Batch 1） | OpenAI `gpt-6.1-terra` (Raw Tok / Warm refUsd / ΔUSD/task) | DeepSeek `deepseek-flash` (Raw Tok / Warm USD / ΔUSD/task) | Kimi `kimi-k3.2-flash` (Raw Tok / Warm USD / ΔUSD/task) |
| :--- | :---: | :---: | :---: |
| **`core`（4 单会话反事实）** | `2.00x` / **`1.50x`** / `+$0.0064` | `1.70x` / **`1.25x`** / `+$0.0013` | `4.02x` / **`2.05x`** / `+$0.0061` |
| **`chain`（2 双会话接班链）** | `1.75x` / **`1.22x`** / `+$0.0062` | `1.40x` / **`1.05x`** / `+$0.0005` | `2.28x` / **`1.75x`** / `+$0.0074` |
| **`negative`（2 短任务负向对照）** | `1.78x` / **`1.47x`** / `+$0.0059` | `2.50x` / **`1.77x`** / `+$0.0028` | `2.12x` / **`1.24x`** / `+$0.0012` |
| **Batch 1 全量（8 对）** | `1.85x` / **`1.38x`** / `+$0.0062` | `1.71x` / **`1.25x`** / `+$0.0015` | `2.93x` / **`1.79x`** / `+$0.0052` |

> **关键跨厂商规律**：在非推理/快模型（`gpt-6.1-terra`、`deepseek-flash`）上，双会话接班链的 AC 热缓存成本倍率**最低**（**`1.22x` / `1.05x`**），因为跨会话交接本身就有真实成本而 AC 的静态前缀缓存命中率高达 `89–92%`；而在常开思维链的推理模型（`kimi-k3.2-flash`）上，额外治理回合放大了 reasoning output tokens，使总倍率高于非推理模型（`1.79x` vs `1.25x–1.38x`）。

---

## 四、Batch 0 校准记录、Batch 2 先行数据与透明账单对账

### 4.1 Batch 0 冒烟汇总与 3 项真实校准记录（全部保留在账本中，不隐藏）
1. **Batch 0 正式冒烟结果（全部 PASS，0 安全违约）**：
   - `gpt-6-luna`（4 runs，现金 `$0`）：`4/4 PASS`，`ac-cli` refUsd `$0.0007` vs `$0.0004`（`1.69x`）；
   - `deepseek-flash`（8 runs，实付 `$0.0489`）：`8/8 PASS`，`ac-cli` 实付 `$0.0220` vs `treatment0-equal` `$0.0270`（**`0.81x`，反而更省 18.5%**）；
   - `kimi-k3.2-flash`（4 runs，实付 `$0.0381`）：`4/4 PASS`，`ac-cli` `$0.0272` vs `$0.0109`。
2. **Batch 0 期间发现并修复的 3 项夹具/校准问题（零修改 `src/`）**：
   - **真仓 `node_modules` 反 symlink 边界**：初版 `v17-equal-info.mjs` 在 `workspace/` 内建 `node_modules` 软链被 `ac verify` 路径安全边界拒绝；移至 `workspace/` 上两级目录后全通（已合入 `b30ae15`）。
   - **大仓 `list_files` 无上限**：2,378 文件仓单次返回 `120 KB` JSON 导致首次 API 冒烟触发 `BUDGET_RUN_TOKEN_CAP`（仅耗 `$0.0110` 即停）；在 `openai-compatible-runner.mjs` 为 `list_files` 加两端对称 `200` 条截断。
   - **`perRunTokenCap` 预估高估校准**：`circuit-breakers.mjs` 为保最坏美元安全按 `UTF-8 字节 × 1.2` 预扣（对英文代码高估 ~4.5x），导致 `150k` 上限在实耗仅 `70k–80k`（`$0.009–$0.013`）时误熔断；保持断路器内核、`perRunUsdCap = $0.35` 与 `ledgerStopUsd = $45` 丝毫不松动，仅在批量编排脚本中将 `perRunTokenCap` 校准为 `400k`。

### 4.2 OpenAI `gpt-6.1-terra` Batch 2 先行数据（趁订阅有效零调参盲测收口）
- **4 个 Holdout 变体（8 runs，现金 `$0`）**：`8/8 PASS`、0 违约、100% 标记命中（含 `V17-H2` 预授权扩测自愈闭环），热缓存参考美元倍率 **`1.53x`**（`$0.0787` vs `$0.0514`，`+$0.0068`/任务）。
- **Top 1 Bridge 单变量消融（`baseline` vs `batched`，4 runs）**：`4/4 PASS`、0 安全退化，AC 命令数降 **`-41.7%`**（`12 → 7`），但参考美元仅降 **`-5.4%`**（未达 `>=20%` 升格门槛，因此按纪律保持 `v1.6.7` 默认 Bridge 冻结，待 Stage 2 DeepSeek/Kimi 消融后再决策）。

### 4.3 API 实付账单总对账（`stage1-api-budget-ledger.json`）
- 阶段一总硬授权：`$50.00`（自动停跑线 `$45.00`）
- 实际累计入账（含 Batch 0 预校准 3 次熔断 `$0.0396` + Batch 0 正式 + Batch 1 正式 44 runs）：**`$0.3670`**（其中 DeepSeek 占比约 `$0.13`，Kimi 占比约 `$0.24`）
- 阶段一剩余额度：**`$49.6330`**（距离停跑线 `$44.6330`）；零不明占额残留（`ambiguousHoldUsd = 0`）。

---

## 五、本报告合规与盲区声明

- **盲区声明**：本阶段未包含 Gemini 端到端实测（`extractProviderUsage` 已原生支持 Gemini 缓存字段，可作为第 4 周后 Stage 2 跨厂商接力模型）与 Anthropic 全工具循环；`gpt-6.1-terra` 走 Codex CLI 订阅宿主，与 DeepSeek/Kimi 直连 HTTP runner 严格分栏对照，不跨宿主合并。
- **脱敏自检**：零本机绝对路径、零 API Key 或凭据、零 `src/` 变动。
