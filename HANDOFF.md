# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 15:08 (+08:00)
- **Stage**: **`v1.1.1` 已完成双端发布（npmjs `@agentcarry/cli@1.1.1` + GitHub Release）及 OpenCode ↔ OMP 实机跨宿主签收，进入 v1.2 开源演进与 Phase 3（`AC-014` Pro E2EE 云同步）规划期**
- **Branch / Commit**: `main`（`79bc819`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **v1.1.1 双端发布与生态实机签收**：`@agentcarry/cli@1.1.1` 已上线 npmjs 且本机全局 `ac` 已升至 `1.1.1`；完成 **OpenCode `v2.4.6` ↔ OMP `v19.4.9`** 隔离沙箱实机跨宿主签收（2/2 任务 `done`、首步正确率 100%、0 纠错、通用 `SKILL.md` 自动加载、路径作用域 L2 命中与 Commit Provenance 均 PASS，归档 `docs/reviews/2026-12-09-opencode-omp-live-signoff.md`），并同步对齐双语 README 基准与 3-OS CI 指标（`79bc819`）。
2. **v1.1 `[ECO-01]` 全量实现与双盲复审闭环**：落地路径作用域 L2 规则（Migration v6 `path_globs_json` + `human_seal` 触发器 + 未来版本闸门 + UTF-8 线性 DP glob + 64/200/600 硬上限零和配额 + `ac prime --path/--changed` 可见降级 + WAL 显式只读事务单快照指纹 + `.claude/rules/*.md` 严格导入）与 Commit Provenance（`ac provenance trailer/log` + SG-03 增强脱敏），100% 关闭 Codex/GLM 全部缺陷。

## 最近验证
- `npm view @agentcarry/cli version` → `1.1.1`；全局 `ac --version` → `1.1.1`
- `npm run typecheck && npm test` → exit 0（**68/68 全绿**，12 suites，Linux/macOS/Windows CI Run `#48236948010` 三平台全绿）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀 100% 稳定，`ac prime` 835 vs 1033 tokens 省 19.2%，稳态增量省 100%）
- `node ./dist/cli/index.js doctor` → `errors=0, warnings=0, info=0`；隐私扫描 0 本机路径残留
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制。

## 当前约束与待确认项
- 公开仓库后续提交须严守零本机路径纪律（不写入用户主目录绝对路径或本地临时目录）。
- GitHub Private Vulnerability Reporting 已开启（`enabled: true`）。

## 下一步第一动作（Next First Action）
评审并拍板 **v1.2 开源迭代候选范围** 与 **`AC-014`（Phase 3：AgentCarry Pro E2EE 云同步）架构方案与排期**，确认开工优先级后再切分支执行；约 1 周观察期后确认 `~/Projects/_control` 只读归档。
