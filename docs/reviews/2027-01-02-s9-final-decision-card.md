# S9 终局决策卡（研究期收口，转入 3 步外部验证期）

- **日期**：2027-01-02
- **基线**：`main` @ `f94c440`（`v1.6.8`）
- **复核输入（独立跨厂商红队，均判 `修改后执行`，已二次核实磁盘代码）**：
  - DeepSeek V4.1 Flash 红队报告（SHA-256: `3e06f58d0d55d46ba0fbe185f41ca3c7b7d863b0969d4045edcfdcfae5206072`）
  - Kimi K3.2 Flash 红队报告（SHA-256: `fa10e74dbceff482a728b6e34ddb5205f3852772d5a722346f0431ac7b3eca7f`）
  - 内部三视角只读审计 + 23 场实模测试（[killtest 报告](2027-01-02-killtest-4arm-report.md)）+ Stage 1 24h 外部数据（[24h 检查](2027-01-02-stage1-24h-check.md)）

---

## 1. 终局裁决（已由项目负责人拍板）

1. **正式收口战略研究期**：停止继续产出长篇战略分析文档，立刻切入外部真实留存验证。
2. **彻底放弃 `X`（只读 JSONL 尾救援）**：因 Pi JSONL 树结构错支/并发串台风险、429 截断窗口副作用重放风险、不可信工具输出绕过密钥与 MemoryTrap 闸门风险及多宿主格式维护税，直接止损不做。
3. **坚持极简克制**：不做 4 步手工 `SUPERSEDED` 仪式，不增第 8 个 MCP 工具，不加 `PreToolUse` 主通道，不做 17 宿主私有适配器，不上后台 LLM，不把未验 handoff 或未提交 Markdown 标头升格为高权作废指令。
4. **对外楔子单点收束为 L3 确定性防篡改验收**：放弃“最后 30% 偏差”双拼叙事；盲审包降级为效率演示钩子（待多文件真实 PR 验证后再评估是否产品化）。对外核心承诺唯一聚焦：**测试全绿、`git status` 干净下，代码级硬阻断已提交弱化测试 + 零误报 + 预授权例外日志**。
5. **用零代码协作规则缓解“人忘记归档旧方案”**：在 `AGENTS.md`、`skills/agentcarry/SKILL.md` 及全局规范加入“策略转向或交接前主动一句询问是否归档旧方案文档/任务/规则，未经确认不静默移动旧文件”。

---

## 2. 经磁盘复核的工程纠偏（留作第 3 步发 `v1.6.9` 清单）

- **Pi 扩展（`src/pi/extension.ts`）**：**砍掉 `model_select` 强制重注**（`before_agent_start` 返回持久消息，切模型不丢历史，重注会造成新旧多份冲突摘要堆积）；仅修 `session_tree` 跳转后闭包 `lastFingerprint` 未回退问题，并验证往返后有效摘要唯一。
- **`--lesson` 纠偏位置（`src/cli/commands/workflow-commands.ts:621`）**：优先改保存回执文案（明示 `NOT visible in next ac prime until promoted`），而非仅改 `--help`。
- **跨作用域 `pending_approvals`（`src/core/prime/compiler.ts:1397-1399`、`src/pi/runtime.ts:223-225`）**：仅在两处计数调用点按 `bound.scopeId` 过滤，严禁修改 `listApprovalRequests` 全局语义（保留 `approval-commands.ts:310` 跨 worktree 审批流），且必须附 `PRIME-BUDGET-01` 最小回归与 `staticPrefixSha256` 字节稳定断言。
- **同键并发 P0（`RELIABILITY-RACE-01`）**：单列独立安全任务，利用 `audit_events.idempotency_key TEXT UNIQUE` 短事务派生键占位 + 崩溃孤儿 fail-closed + 多进程/SIGKILL 测试完整交付，严禁把读前预检当修复。

---

## 3. 授权执行的 3 步版路线（顺序不可颠倒）

1. **第 1 步（今日立刻完成，零产品代码）**：删除本机旧 `agentcarry-dogfood.js` Pi shim；上线“主动询问归档旧方案”规则（仓库 Skill + 仓库规范 + 全局规范）；落地本 1 页终局决策卡并更新 `TASKS.md` 与 AC 状态。
2. **第 2 步（80% 精力，唯一生死线：L3 真实外部闭环）**：
   - 先扮演陌生人在干净 `/tmp` 真跑 L3 弱化测试拦截（含单提交与多提交/squash 边界），实测步数、耗时与首演卡点；
   - 基于实测结果制作 60 秒可复现公开 L3 Demo + 重写 README 首屏聚焦 L3；
   - 经授权补齐 GitHub Release `v1.6.8`、清理陈旧 `npm next: 1.5.0-rc.1`；
   - 精准回访已深度互动的社区开发者，验证能否拿到首批 5–10 个真实二次复用者。
3. **第 3 步（发 `v1.6.9` 前统一清偿代码安全债）**：待第 2 步跑出真实外部信号（或实测 Demo 暴露阻塞缺陷）后，先归位当前 `main` 上未提交的 D4 现场，从干净基线切分支一次性交付第 2 节全部安全与体验修补并通过 `ac verify`。
