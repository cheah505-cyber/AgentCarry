# 跨模型独立审查任务卡（DS / GLM / OpenAI）：`HANDOFF-CAS-01`、文档同步与 M1 审批体验

- **日期**：2026-12-26
- **基线提交**：`ce12957`（`v1.6.0` M0–M5 全绿基线）
- **待审范围**：
  1. `aa6e6bb`：`docs(m5,risk): check off 3-OS CI, archive M4/M5 audit cards, and update adoption risk register`
  2. `4322a81`：`feat(handoff): add optional --expected-handoff-id optimistic-lock guard (HANDOFF-CAS-01)`
  3. 当前工作区未提交文档改动（`README.md`、`README.zh-CN.md`、`docs/CAPABILITIES.md`、`docs/CAPABILITIES.zh-CN.md`）
  4. **Agent 行为与 M1 审批 UX 复盘**：为何 `HANDOFF-CAS-01` 关账时 Agent 给出了长命令让用户手动跑，而非主动调用 `ac task set-policy ... --human-approved-policy` 挂起 B2 异步票据（`ac approve <code>` / `zenity` 弹窗 / `ac ui --enable-approvals`）。

> **审查说明**：请严格按只读证据审查以下 4 个模块；区分**阻断缺陷（Must Fix）**、**重要建议（Should Fix）**与**可选优化（Nice to Have）**；每个问题必须给出 `file:line`、触发条件与最小修复建议。

---

## 一、`HANDOFF-CAS-01` 代码与安全审计（`4322a81`）

**涉及文件**：
- `src/core/db/types.ts`（`SaveHandoffInput.expectedHandoffId`）
- `src/core/db/handoff-repo.ts`（校验、`fingerprint`、事务内 CAS 比较）
- `src/core/verify/workflow.ts`（`saveScopedHandoff` / `saveScopedHandoffWithLessons` 透传）
- `src/cli/commands/workflow-commands.ts`（CLI `--expected-handoff-id` 解析与帮助文本）
- `test/handoff-cas.test.ts`（单测）

**必查点**：
1. **并发 / 事务语义**：`handoff-repo.ts` 中 `activeRows` 查询到 `UPDATE`/`INSERT` 是否完全处于同一 SQLite 事务内？是否存在多个 `active` 行（脏数据/历史异常）时 `activeRows.at(-1)` 与 `getActiveHandoff`（`ORDER BY created_at DESC LIMIT 1`）顺序不一致的风险？
2. **秘密扫描优先红线（`mem_dec_readonly_secret`）**：若调用方在 `--expected-handoff-id` 传入高置信度密钥（例如误把 token 贴进该参数），`validateEntityId` 与错误回显是否保证**零明文泄露**？是否需要补充前置密钥扫描或审计事件？
3. **幂等重放兼容性**：
   - 不传 `expectedHandoffId` 时，`fingerprint` 是否与历史提交逐字节一致？
   - 传 `expectedHandoffId: "none"` 并带 `--idempotency-key` 重试时，是否能正确命中 `findIdempotentEvent` 而不误报 `HANDOFF_CONFLICT`？
   - 同一个 `idempotencyKey` 换了不同的 `expectedHandoffId` 时，是否能被 `fingerprint` 冲突保护拦截？
4. **`saveHandoffWithLessons` 原子性**：当 `saveHandoffWithLessons` 传入不匹配的 `expectedHandoffId` 时，是否保证 handoff 与所有 lesson 条目全部回滚（零部分写入）？当前 `test/handoff-cas.test.ts` 是否缺少该回归用例？
5. **CLI 与 SDK 边界**：`--expected-handoff-id` 为空串、空白串、含控制符或 `""` 时退出码是否符合仓库规范（`2`）？`--json` 错误输出契约是否与其他命令一致？

---

## 二、`docs/ac-adoption-risk-register.md` 与 `aa6e6bb` 审计

**涉及文件**：
- `docs/reviews/2026-12-25-v160-m5-security-hardening-signoff-card.md`
- `docs/reviews/2026-12-25-v160-m4-m5-*.md`（4 张新增归档审计卡）
- `docs/ac-adoption-risk-register.md`
- `.agentcarry/PROJECT_INDEX.md`

**必查点**：
1. 4 张归档审计卡是否包含本机绝对路径、用户名、凭据或内部 token？
2. `docs/ac-adoption-risk-register.md` 顶部状态标注中声称“已落地”的能力，是否与 `ce12957` / `4322a81` 磁盘代码与实测证据完全一致（无夸大、无漏标未完成项）？
3. M5 签收卡勾选的 3-OS CI 与 CodeQL 运行记录（`51714860520` / `51714860504`）及本轮 `4322a81` 新运行记录（`51881212690` / `51881212752`）是否清晰无混淆？

---

## 三、双语 `README` 与 `CAPABILITIES` 未提交改动审查

**涉及文件**：
- `README.md`
- `README.zh-CN.md`
- `docs/CAPABILITIES.md`
- `docs/CAPABILITIES.zh-CN.md`

**必查点**：
1. 是否准确区分了 **已发布 npm 基线（`v1.5.0 / Schema v8`）** 与 **`main` 分支已实现能力（`Schema v9–v10` / M1–M5 + `HANDOFF-CAS-01`）**，避免误导外部用户以为 `npm install -g @agentcarry/cli` 已包含 `ac restore` / `HANDOFF-CAS-01`？
2. 中英文表述是否严格对等，是否存在过时描述（如正文中仍把 `ac restore` 写成手工唯一路径、或仍写 `Schema v8` 但未注明 `main` 是 `v10`）？
3. `package.json` 暂留 `1.5.0`、待 `DOGFOOD-14D` 到期后一次发 `v1.6.0` 的策略，是否在文档中清晰且无自相矛盾？

---

## 四、M1 异步审批体验与 Agent 引导改进点

**背景事实**：
- `HANDOFF-CAS-01` 建卡时 `acceptance_command` 为 `none`，随后 `ac verify HANDOFF-CAS-01` 按设计拦截（无受信任验收命令）。
- 仓库 M1（`src/cli/pending-approval.ts`）已实现非交互调用 `--human-approved-policy` 自动挂起 5 分钟 TTL 的 `approval_requests` 票据，提示用户执行 `ac approve <code>`、`ac approvals watch --dialog` 或 `ac ui --enable-approvals`。
- 但在本次会话中，Agent 直接输出了让用户手工粘贴的长命令 `ac task set-policy ... --human-approved-policy`，没有主动帮用户挂起审批票据。

**必查点**：
1. 当前 `AGENTS.md` / bridge 模板 / `SKILL.md` / CLI 错误提示是否缺少“非交互环境下应主动调用 `--human-approved-policy` 挂起审批票据”的指引？
2. 若想让 `ac verify` 报错更顺手，是否值得在“无受信任 `acceptanceCommand`”报错文案里提示两条路径（交互终端直接设政策 vs Agent 代挂待审批票据）？是否会触犯 `DEC-04` 或 `DEC-06`？

---

## 五、输出格式要求（请各审查模型按此返回）

1. **总体结论**：`PASS` / `PASS WITH NITS` / `CHANGES REQUIRED`
2. **发现清单**（表格：`严重度 | 模块 | file:line | 问题描述 | 触发条件 | 最小修复`）
3. **测试补强建议**（重点看 `HANDOFF-CAS-01` 是否缺 `saveHandoffWithLessons` 回滚、密钥输入、多 `active` 行或空白参数测试）
4. **文档与发版节奏建议**（是否直接提交 4 份文档，或需同步修改正文其他处后再提交）
