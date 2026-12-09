# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-09 13:45 (+08:00)
- **Stage**: **`v1.1.1` 补丁版已推送并发布 GitHub Release（Linux / macOS / Windows 三平台 CI 全绿 + 跨平台符号链接安全加固 + 打包通用 `skills/agentcarry/SKILL.md`）**
- **Branch / Commit**: `main`（`v1.1.1`）
- **Workspace**: `<repo-root>`

## 本次交接快照（最近完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **v1.1 `[ECO-01]` 全量实现与双盲复审闭环**：落地路径作用域 L2 规则（Migration v6 `path_globs_json` + `human_seal` 触发器 + 未来版本闸门 + UTF-8 线性 DP glob + 64/200/600 硬上限零和配额 + `ac prime --path/--changed` 可见降级 + WAL 显式只读事务单快照指纹 + `.claude/rules/*.md` 严格导入）与 Commit Provenance（`ac provenance trailer/log` + SG-03 增强脱敏），100% 关闭 Codex/GLM 全部 Blocker/High/Medium/Low 缺陷。
2. **首页 / README / SECURITY / 元数据合入**：落地首页复审共识（`node --version` 实测门禁示例、CLI-only `ac verify` 澄清、零外网范围限定、真实 CLI 输出对齐、18 命令表、宿主桥接与 CLI help 同步、`package.json` description/keywords 更新）。

## 最近验证
- `npm run typecheck && npm test` → exit 0（**68/68 全绿**，12 suites，Linux/macOS/Windows CI Run `#48236948010` 三平台全绿）
- `npm run evals` → exit 0（**6/6 PASS**，缓存前缀 100% 稳定 across 11 compilations）
- `node ./dist/cli/index.js doctor` → `errors=0, warnings=0, info=0`；隐私扫描 0 本机路径残留
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制。

## 当前约束与待确认项
- 公开仓库后续提交须严守零本机路径纪律（不写入 `/home/...`、`file:///...` 或本地临时目录）。
- GitHub Private Vulnerability Reporting 已开启（`enabled: true`）。

## 下一步第一动作（Next First Action）
在本地终端执行 `npm publish` 发布 `@agentcarry/cli@1.1.1` 并 `npm install -g @agentcarry/cli@latest`；随后按需推进 `AC-014` 或约 1 周观察期后确认 `~/Projects/_control` 只读归档。
