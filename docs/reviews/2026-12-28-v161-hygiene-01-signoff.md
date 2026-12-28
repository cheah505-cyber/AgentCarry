# V161-HYGIENE-01 · PROC-01 正式签收决议

audited_range=5d5cc216e7a74e68e84b8867d370f348edc4823e..76bc4070009914080f477cbf935da63e7550a3d3

**正式签收状态：PASS（已签收，锁定代码提交 `76bc4070009914080f477cbf935da63e7550a3d3`）**

负责人于 2026-12-28 完成两轮独立只读复核与交叉裁决，正式签收 `feat/v161-hygiene-01` 上 `5d5cc21..76bc407` 的全部代码、文档与测试变更。本签收文件自身及前序评审归档提交均位于 `docs/reviews/`，不改动已验代码树。

## 完整审计链

1. **首轮双盲复核（`5d5cc21..11f7c78`）**：
   - [派单卡](2026-12-28-v161-hygiene-01-audit-card.md)（`8b02e21`）
   - [首轮报告 A](2026-12-28-v161-hygiene-01-review-a.md)（PASS，附 P1 文档修正）
   - [首轮报告 B](2026-12-28-v161-hygiene-01-review-b.md)（BLOCKED，3×P1 + 5×P2）
   - [交叉复核裁决卡](2026-12-28-v161-hygiene-01-cross-review.md)（`a580e8e`，裁定 BLOCKED 并锁定 R1–R9 与 4 组 Low/覆盖补强）
2. **R1–R9 整改提交（`76bc407`）与定向增量复核（`11f7c78..76bc407`）**：
   - [增量复核派单卡](2026-12-28-v161-hygiene-01-r1-r9-reaudit-card.md)（`93d4598`）
   - [增量复核报告 1](2026-12-28-v161-hygiene-01-r1-r9-reaudit-1.md)（R2–R9 与全部 Low 通过；仅就 R1 `v1.5.0` 历史折叠哈希边界提请负责人裁定契约例外）
   - [增量复核报告 2](2026-12-28-v161-hygiene-01-r1-r9-reaudit-2.md)（R1–R9 与全部 Low 已关闭，隔离回归 271/271 PASS，建议 PASS）

## 负责人契约裁定（R1 历史兼容边界）

- **核实事实**：
  1. `v1.5.0` 写入的历史 `audit_events.request_fingerprint` 为单向 SHA-256，将 `Math.max(legacyEst, declaredTokenCount ?? 0)` 折叠为单一数值，信息论上无法从旧哈希反推原始 `declaredTokenCount` 为未声明还是 `<= legacyEst`；且在 `v1.5.0` 自身中，二者原本即折叠为同一指纹并重放。
  2. 全仓源码确认，CLI（`ac handoff save`）、MCP（`carry_handoff_save`）与 `saveScopedHandoff` 均不暴露 `tokenCount` 参数，仅底层 `AgentCarryStore.saveHandoff` 接受该可选参数。
  3. 两份增量复核报告均独立实测确认：`76bc407` 新主指纹严格绑定 `declaredTokenCount`，新写入事件从未声明改为显式 `1` 严格抛 `IdempotencyConflictError`；修改正文、actor、taskId、CAS 或 `tokenCount > legacyEst` 均严格冲突；历史审计事件在重放与冲突下均逐字节不变（且受 SQLite append-only 触发器硬保护）。
- **正式裁定**：负责人正式确认并接受上述 **`v1.5.0` 历史哈希信息论兼容例外**——仅保留与 `v1.5.0` 等价的历史折叠哈希兼容，新写入严格区分全部显式入参。无需改动 `76bc407` 代码或测试树，R1–R9 全部关闭。

## 签收基线快照（`76bc407`）

- 13 个关键文件 Blob 指纹 13/13 经双份独立复核验证一致，零后续代码差异。
- MCP 工具严格 `=== 7`，`tools/list` 序列化 **`5158 B`**（`<= 5500 B` 目标、`< 6144 B` 硬门）；写工具 `destructiveHint` 与真实副作用一致。
- Schema 保持 v10 零迁移，零 `project.toml` 新键，`src/core/verify/` 零改动，`staticPrefixSha256` 逐字节稳定。
- 隔离全量验证：`typecheck` PASS、`npm test` **271/271 PASS**、`evals` **6/6 PASS**、`test:eval-gates` **11/11 + 13/13 PASS**、`demo` **5/5 PASS**。

## 后续合流门禁

- 本分支保持待合流状态，不触碰主仓 `main` 与日用 `dist/`（`1.5.0`），直至 `2027-01-04` 完成 `DOGFOOD-14D` 14 天验收后再统一合流 `feat/v161-hygiene-01` 与 `feat/v161-eval-harden-01` 并决定 `v1.6.1` 发版。
- 若后续对 `src/mcp/server.ts` 或其他 `PROC-01` 高风险文件引入新代码改动，不得继承本签收。
