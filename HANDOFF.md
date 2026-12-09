# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 16:33 (+08:00)
- **Stage**: **`v1.2.0` 双端正式发布与冷启动弹药全部就绪（npmjs `@agentcarry/cli@1.2.0` + GitHub Release 含 60s GIF/MP4 + Discussions #1 + 5 平台双盲定稿 + Hermes `v0.21.1` 实机签收），待用户指令分批代发帖**
- **Branch / Commit**: `main`（`211d88f`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **`v1.2.0` 发布与冷启动素材双盲收口**：
   - `@agentcarry/cli@1.2.0` 已上线 npmjs 且本机全局 `ac 1.2.0`；`v1.2.0` GitHub Release 已挂载 60 秒 720p MP4（408.7 KB）与 960×540 GIF（601 KB）并嵌入双语 README（`454d846`）；GitHub Discussions #1 已开启。
   - 完成 Codex + GLM 双盲宣发审查与交叉裁决（归档 `docs/reviews/2026-12-09-v1.2-launch-review-card.md`），定稿 **Dev.to、掘金、CSDN、Reddit (`r/ClaudeAI`)、X / Twitter** 五平台宣发终稿（`docs/launch/v1.2-launch-kit.md`），并建立手动巡检清单 `docs/launch/monitor-targets.json`（不设自动 cron，由用户手动提醒巡检）。
2. **Hermes Agent 实机签收 & OpenClaw 接入（`211d88f`）**：
   - 在隔离沙箱完成 **Hermes Agent `v0.21.1` ↔ Cursor CLI (`2026.12.04-3564be9`)** 实机跨宿主签收（`ac setup --apply` 初始化、2/2 任务 `done`、16/16 单测全绿、0 纠错，归档 `docs/reviews/2026-12-09-hermes-cursor-live-signoff.md`）。
   - `Hermes Agent` 已接入 `ac setup` 与能力矩阵并标 `verified: true`；`OpenClaw` 已接入 `ac setup`（诚实标 `verified: false`）。

## 最近验证
- `npm view @agentcarry/cli dist-tags` → `{ latest: '1.2.0' }`；本机全局 `ac --version` → `1.2.0`
- `npm run typecheck && npm test` → exit 0（**72/72 全绿**，13 suites，Linux/macOS/Windows CI Run `#48252506068` 三平台全绿）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀 100% 稳定，`ac prime` 835 vs 1033 tokens 省 19.2%，稳态增量省 100%）
- `npm run demo` → exit 0；`node ./dist/cli/index.js doctor` → `errors=0, warnings=0, info=0`；首次 5 平台基线巡检完成（Stars=1，Discussions #1=0 评论）
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制、OpenClaw 二进制。

## 当前约束与待确认项
- 公开仓库后续提交须严守零本机路径纪律（不写入用户主目录绝对路径或本地临时目录）。
- GitHub Private Vulnerability Reporting 已开启（`enabled: true`）。
- 用户约定：**后续发帖均由 Agent 代发**（限 Dev.to、掘金、CSDN、Reddit `r/ClaudeAI`、X / Twitter 五平台；登录/验证码/最终提交前须获用户确认，发完自动登记 URL 至 `docs/launch/monitor-targets.json`）；巡检仅手动触发。
- `AC-014`（Pro E2EE 云同步）处于 `suspended`，达 `TASKS.md` 唤醒门槛后再启动。

## 下一步第一动作（Next First Action）
等待用户指定首个要代发的平台（从 `docs/launch/v1.2-launch-kit.md` 选取 Dev.to / 掘金 / CSDN / Reddit `r/ClaudeAI` / X 之一），确认登录与页面后代发并把帖子 URL 写入 `docs/launch/monitor-targets.json`；后续按用户指令手动执行社区巡检与回复起草。
