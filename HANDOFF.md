# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-08 22:00 (+08:00)
- **Stage**: Phase 1 / `v0.1b` 双盲审计（Codex + GLM）全部缺陷 C1–C9 **闭环修复并本地提交（44/44 全绿）**
- **Branch / Commit**: `main`（已提交 `v0.1b`，领先 `origin/main` 2 次提交，未推送）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. 完成 **Codex + GLM `v0.1b` 双盲只读审计交叉裁决与全部 9 组缺陷（C1–C9）闭环修复**（归档 `docs/reviews/2026-12-08-v01b-audit.md`）：
   - **C1/C2**：全量写入面（`memory_entries` + `extraAnchors` + `idempotencyKey` + `actorId/sourceOrigin` + `reason` + `saveHandoff` + `createTask/updateTask`）密钥扫描零明文落盘与脱敏审计；移除宽泛 `example`/`dummy` 子串豁免。
   - **C3**：重构 `write-gate.ts`（删中性词引号抹除、`/g` 全量遍历、中英文分句防切路径、冒号/箭头子句边界、零宽字符 + 折叠单行双形态复扫、中文多修饰词正则 `{0,3}`、规范化后再扫）。
   - **C4**：`ac memory add/promote/quarantine` 审批预读并展示真实正文/理由/哈希，事务强校 `expectedRevision` + `expectedContentHash`；L4 人类 L1 规则隔离要求 `--human-approved-policy` 人类审批。
   - **C5/C6/C7/C8**：真分块有界 stdin（处理 `EAGAIN`）+ `O_NOFOLLOW` `--answer-file`；MCP `Object.hasOwn`、全字段漂移、`token_budget` 重试、空白幂等键拒收、`extra_anchors` 限额；`UPDATE changes === 1` + 幂等 `supersededEntryIds` 还原 + 中文全角锚点 + TOML 转义 + `delta` 静态路由 + `runMigrations` 条件切外键。
   - **C9**：采纳诚实裁决，将 `TASKS.md` 中 `AC-008` 标为 `in_progress`（工程实现与自动化回归 PASS，实机 2 次跨宿主切换/5 真实任务待用户实机签收）。

## 最近验证
- `npm run typecheck` → exit 0（零报错）
- `npm test` → exit 0（**44/44 全绿**，7 suites）
- `项目摘要.md` → 82 行（≤120 行硬上限，`_control` `§0–§4` 必填标题与核心 Tag 校验通过）
- `UNVERIFIED`：`AC-008` 真实 Claude Code + Codex 实机跨宿主 5 任务与人工纠错率（本机未装 `claude`，能力矩阵 `verified: false`）；真实 TTY 键入 `APPROVE`；Windows `cmd.exe` 与非 Linux `/proc/self/fd` 分支。

## 当前约束与待确认项
- **双盲审计纪律（`PROC-01`）**：后续阶段体检仅出任务卡交用户手动派单 Codex/GLM。
- **待确认（非阻塞）**：是否将本地 `main`（含 `v0.1a` + `v0.1b` 共 2 次提交）推送至 `origin/main`。

## 下一步第一动作（Next First Action）
按节奏完成 `AC-008` 实机跨宿主签收（或先启动 Phase 2 前置模块拆分 → `AC-009` 休眠唤醒与 `AC-011` `ac doctor`）。
