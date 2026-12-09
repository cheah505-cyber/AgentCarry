# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 15:30 (+08:00)
- **Stage**: **`v1.2.0` 已完成开源体验与冷启动交付（`AC-015` `ac setup` 一键检测/安全接入 + `AC-016` 60 秒隔离沙箱 Demo 与中英宣发包），三平台 CI 全绿（Run `#48251893298`）**
- **Branch / Commit**: `main`（`v1.2.0`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **v1.2.0 开源上手与冷启动闭环（`AC-015` + `AC-016`）**：
   - 新增 `ac setup`（默认严格只读检测仓库初始化、7 大宿主与通用 `SKILL.md` 状态，含外部软链只读识别 `linked`；`--apply` 复用 `publishFileExclusiveUnderRoot` 防软链逃逸与防覆写，全局宿主配置 `manual_only` 绝不触碰），并同步双语 README（19 命令）。
   - 新增可复现 60 秒 5 幕隔离沙箱演示 `evals/demo-60s.mjs`（`npm run demo`，支持 `--slow` 录屏）与中英社区宣发包 `docs/launch/v1.2-launch-kit.md`；将 `AC-014`（Pro E2EE 云同步）挂起至 `TASKS.md` 并设定量化唤醒门槛。
2. **v1.1.1 双端发布与生态实机签收**：`@agentcarry/cli@1.1.1` 上线 npmjs，完成 OpenCode `v2.4.6` ↔ OMP `v19.4.9` 隔离沙箱实机签收（归档 `docs/reviews/2026-12-09-opencode-omp-live-signoff.md`）。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**72/72 全绿**，13 suites，Linux/macOS/Windows CI Run `#48251893298` 三平台全绿）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀 100% 稳定，`ac prime` 835 vs 1033 tokens 省 19.2%，稳态增量省 100%）
- `npm run demo` → exit 0（5 幕隔离沙箱演示全绿并自动清理）；`node ./dist/cli/index.js doctor` → `errors=0, warnings=0, info=0`
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制。

## 当前约束与待确认项
- 公开仓库后续提交须严守零本机路径纪律（不写入用户主目录绝对路径或本地临时目录）。
- GitHub Private Vulnerability Reporting 已开启（`enabled: true`）。

## 下一步第一动作（Next First Action）
在本地终端执行 `npm publish` 发布 `@agentcarry/cli@1.2.0` 并 `npm install -g @agentcarry/cli@latest`；按 `docs/launch/v1.2-launch-kit.md` 开启首波社区冷启动并收集真实用户反馈，达门槛后再唤醒 `AC-014`。
