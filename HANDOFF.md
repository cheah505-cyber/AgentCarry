# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-10 15:00 (+08:00)
- **Stage**: **`v1.2.0` 首轮全平台巡检完成（Dev.to / X 首批外部评论已回复，CSDN 过审，Reddit 待审，3 项门禁缺口入队 `TASKS.md`），继续观察期**
- **Branch / Commit**: `main`（`33a122f` + 文档待提交）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-10 完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **五大社区平台全部发布上线并登记（`c8be3f7`, `3667971`）**：
   - Dev.to、掘金、CSDN（已过审）、Reddit `r/ClaudeAI`（Flair: `Built with Claude`，待审）、X / Twitter（英文 3 条 Thread + 中文单条，均配 720p MP4）共 6 篇全部上线，永久链接已写入 `docs/launch/monitor-targets.json`。
   - 双语 README（`README.md` / `README.zh-CN.md`）已补齐 **FAQ #6**（RTK 及 `SessionStart`/`PreToolUse`/`PostToolUse`/`Stop` Hooks 共存说明），`TASKS.md` 中 `[DOC-FAQ-01]` 已勾选完成，`项目摘要.md` 状态栏已对齐（80 行）。
2. **Pi Coding Agent 接入 & Pi ↔ OpenClaw 实机跨宿主签收 PASS（`33a122f`）**：
   - 新增 `Pi Coding Agent`（`pi 1.8.0`）至 `src/adapters/setup.ts`、`src/adapters/index.ts` 与 `test/setup.test.ts`；并在隔离沙箱完成 **Pi `1.8.0` ↔ OpenClaw `2026.12.6`** 实机跨宿主签收（`ac setup --apply`、2/2 任务 `done`、17/17 单测全绿、路径作用域 L2 规则双宿主命中、低信任提案防自提权、0 纠错，归档 `docs/reviews/2026-12-10-pi-openclaw-live-signoff.md`）。
   - `pi` 与 `openclaw` 均已升级为 `verified: true`（当前 **9/10 宿主实机签收**）。
3. **首轮全平台巡检与首批社区互动闭环（2026-12-10 下午）**：
   - **数据基线**：GitHub 1 Star / 25 Clones（13 uniq）/ Discussions #1 0 评论；npm `2026-12-08` 单日 359 下载（`12-09`/`12-10` 待出数）；掘金 362 浏览 / 0 评论；CSDN 已过审；Reddit `r/ClaudeAI` 待审；X 英文首条 20 浏览 / 3 赞 / 1 外部回复，中文单条 2 浏览 / 1 赞 / 0 回复。
   - **评论已回复**：已通过本机 Chrome（`browse`）在 Dev.to 回复 `@autocatsol`（逐项对照源码回应输入闭包、不可变树、防刷绿、Detached HEAD/Submodule 与 `ac wake` 漂移），并在 X 回复 `@damonmakes`。
   - **反馈入队**：`@autocatsol` 提出的 3 项有效门禁缺口已记入 `TASKS.md` Backlog：`[VERIFY-01]`（`attempts` 防刷绿）、`[VERIFY-02]`（ignored 输入闭包/运行时版本/可选 `--isolated-worktree`）、`[VERIFY-03]`（Submodule 递归摘要与 `ac wake` 漂移门禁）。

## 最近验证
- `npm view @agentcarry/cli dist-tags` → `{ latest: '1.2.0' }`；本机全局 `ac --version` → `1.2.0`
- `npm run typecheck && npm test` → exit 0（**72/72 全绿**，13 suites）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀稳定，`ac prime` 835 vs 1033 tokens 省 19.2%）
- `node ./dist/cli/index.js setup --json` → **9/10 verified**；`node ./dist/cli/index.js doctor --json` → `ok: true, errors: 0, warns: 0, info: 0`
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制（个人免费 OAuth 已停用并迁移至已签收的 Antigravity）。

## 当前约束与商业化测温原则
- 公开仓库后续提交须严守零本机路径纪律（不写入用户主目录绝对路径或本地临时目录）。
- 巡检仅由用户手动触发；社区反馈按三桶记录：**核心体验摩擦** / **路线 A（个人 E2EE 多机同步）** / **路线 B（团队共享规则审批与 CI 验收审计）**，待明确付费锚点（带价格预期 Waitlist）且达 `AC-014` 唤醒门槛后再启动云端开发。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action — 2026-12-11）
1. 按用户指令复查 Reddit `r/ClaudeAI` 过审进展与 5 平台新评论 / GitHub / npm 新一日数据。
2. 优先推进 `[VERIFY-01]`（防重试洗绿 `attempts` 门禁）及视反馈推进 `[VERIFY-03]`，2–3 天后打包发 `v1.2.1`（含 Hermes / Pi / OpenClaw 接入、双语 README FAQ 与首批体验修复）；约 1 周后确认 `~/Projects/_control` 只读归档。
