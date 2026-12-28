# DOGFOOD-14D 7 天检查点与只读校准记录（2026-12-28）

- **日期**：2026-12-28（第 7 天检查点；14 天观察窗 `2026-12-21..2027-01-03`，门禁 `>= 2027-01-04`）
- **基线提交**：`main@66a9b2c`（`APPROVAL-WAIT-01` 已于同日经隔离全量验收通过并结单，`Tree=1267829f36c1964e`）
- **采集口径**：全程只读（`ac stats --all-scopes --days 14`、`ac memory lint`、`ac doctor`、SQLite `readOnly: true` 跨 4 项目统计、本地 `dogfood-14d.jsonl` 汇总，以及隔离临时仓编译测算 `HEAD=66a9b2c` MCP `tools/list` 字节数）；未触碰 `ac verify DOGFOOD-14D`，未覆写主仓 `dist/`。

---

## 1. DOGFOOD-14D 采样与宿主闭环实测

按 `d14.mjs` 规则（基线窗 `2026-12-21..2026-12-25`、复盘窗 `2026-12-26..2027-01-03`）：

- **窗口样本**：基线窗 **237** 条、复盘窗 **229** 条、畸形 **0** 条（总计 **466** 条，连续 **8 个自然日** `12-21..12-28` 均有记录）。两窗口样本门禁均已满足，仅待日期门禁 `>= 2027-01-04`。
- **宿主闭环变化（基线窗 → 复盘窗）**：

| 宿主 | 总会话 | 基线 `prime→handoff` | 复盘 `prime→handoff` | 备注 |
| :--- | :---: | :---: | :---: | :--- |
| `agy` | 54 | 5/9 (55.6%) | 7/9 (77.8%) | 全部 `verify`(7) 与 `task done`(6) 均在此完成 |
| `pi` | 60 | 0/9 (0.0%) | 4/13 (30.8%) | 复盘期共 9 会话做交接（另含 5 会话直接 `handoff save`） |
| `omp` | 43 | 0/13 (0.0%) | 1/3 (33.3%) | 复盘期共 2 会话做交接（基线 1/36） |
| `opencode` | 1 | — | 0/0 | 仅启停记录 |
| Claude Code | 0 | — | — | 尚未进入本机 dogfood 采集样本 |

- **非 OK 分布**：全周期 `439 ok / 22 failed / 5 unconfirmed`。22 次 `failed` 中 **`handoff save` 占 15 次**（`pi` 8、`agy` 7），`prime` 4 次，`end` 2 次，`verify` 1 次。

---

## 2. 四方终裁卡 §五 参数校准（7D 实测）

对照 `docs/reviews/2026-12-26-external-research-four-way-decision-card.md` §五，汇总全部 4 个本地初始化项目（`agentcarry`、`oc-new`、`shiftgate`、`wangan`）：

| 校准项 | 7D 实测数据 | 阶段建议（`2027-01-04` 终核） |
| :--- | :--- | :--- |
| **`C02` 有效 pending 上限与复用** | 4 仓累计 `approval_requests = 2`（均已 `consumed`），当前 active pending = `0`，同 `action_hash` 重复组 = `0`。 | 硬上限建议取 **`32`**，保留同 `action_hash` 有效 pending 复用。 |
| **`C09` 同快照 `attempts >= 2` 提示** | 4 仓 `verify` 审计共 `8` 次（`8 passed / 0 failed`），`attempts >= 2` 为 **`0/8` (0%)**，`completeRejected = 0`。 | 若 `2027-01-04` 仍接近 0，建议**永久砍掉 `C09`**。 |
| **`C20` `audit_events` 规模与 `--limit`** | `agentcarry` 226 行（主 scope 196 行，DB 1.18 MB）；其余 3 仓 5–21 行。推算 14D 主 scope ~400 行。 | 保持默认向后兼容，新增可选 `--limit`/`--since-seq`/`--task` 切片。 |
| **MCP `tools/list` 字节预算** | 隔离编译 `HEAD=66a9b2c`（含 `C23`）实测：**严格 7 工具，`4703 B`**（距 `6144 B` 硬门余 **`1441 B`**，距 `5500 B` 目标余 **`797 B`**）。最大：`carry_prime` 1519B、`carry_memory_propose` 1218B。 | `V161-HYGIENE-01`（`C05 + C06(裁) + C07(裁)`）须控增量 `<= 797 B` 以守住 `<= 5500 B` 目标。 |
| **`v1.7` 需求阈值（`C18/C19/C22①`）** | 4 仓活跃记忆共 **4 条**（L1=3, L2=1），最大 DB 1.18 MB。 | 远未触发 FTS5 (`C22①`) 阈值，继续延后至 `v1.7+`。 |

---

## 3. 顺带检出的只读维护提醒（未修改）

1. `ac memory lint`（`0 error / 2 warn`）：`mem_dec_manifest_prefix`（`src/core/scope/manifest.ts:39` 行号移位至 40/373）与 `mem_dec_readonly_secret`（`src/core/verify/workflow.ts:77` 内容变更）报 `ANCHOR_DRIFTED`，后续按需 `confirm`/`revise`。
2. `ac doctor`（`0 error / 1 warn`）：`DOC-05` 提示 `.agentcarry/PROJECT_INDEX.md` 随 `APPROVAL-WAIT-01` 结单漂移，按需 `ac export-index` 刷新。

---

## 4. 是否继续观察至 14D 的评估

- **事实**：`d14.mjs` 硬性检查 `today >= 2027-01-04` 且 `DOGFOOD-14D` 配置 `max_verify_attempts = 1`；提前执行 `ac verify` 会失败并耗尽唯一尝试次数。
- **建议**：**保持被动自然跑到 `2027-01-04`（零额外打卡成本）**，期间补齐复盘窗后半段观察（`pi`/`omp` 闭环持续性、Claude Code 试点样本、`handoff save` 失败归因）；同时**不必因此冻结研发**——在独立 worktree 推进 `EVAL-HARDEN-01` / `V161-HYGIENE-01` / `feat/pi-package-v161` 即可，仅需保持不覆写主仓 `dist/`。
