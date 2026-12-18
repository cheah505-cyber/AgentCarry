# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-17 22:08 (+08:00)
- **Stage**: **本机先行 Dogfooding（`DOGFOOD-14D`）— 多宿主采集已部署，OpenCode 会话留痕与 session↔launch 关联已打通；工作树未提交**
- **Branch / Commit**: `main`（领先 `origin/main` 15 个提交，尚未 `git push`；另有未提交改动，见「当前约束与未决项」）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-17）
> 以 `ac handoff show` 为准；完整实测记录在本机 `~/Documents/AgentCarry/`（不入库）。历史阶段里程碑见 `docs/reviews/`，低频静态地图见 `PROJECT_SUMMARY.md`，待办状态见 `TASKS.md`。

1. **已提交（`75f6cf2` → `baf3bc1`；尚未发版，本机与仓内 `ac` 均为 `1.4.1`）**：`ac backup` / `ac backup verify`（WAL 一致备份与 CAS 文件删除）；`ac setup` 无损合入 / `--uninstall` 与宿主原生全局 MCP CLI 接入；按真实 codex/agy/opencode/pi MCP 输出修正、修 Claude/Cursor 卸载并校验 Gemini CLI；`PROC-01` 5 轮审计 PASS 卡与报告归档规则入库。
2. **本机 Dogfood 采集（未入库：`evals/dogfood*.mjs`、`.omp/extensions/dogfood.js`）**：shell 包装器 launch 采集（`ac` 回执）、OMP/Pi 原生扩展、IDE hook、Herdr 窗格观察、OpenCode V2 插件；journal 为 `~/.agentcarry/dogfood-14d.jsonl`，`node ~/.agentcarry/dogfood/evals/dogfood.mjs report` 汇总；部署副本与仓内 `evals/` 逐字节一致，`~/.config/opencode/plugins/agentcarry-dogfood.js` 为纯 re-export。
3. **OpenCode 会话留痕打通**：原插件仅 V1 具名导出，OpenCode v2.5.1 报 `Missing key at ["default"]`、零留痕；改为 V2 原生 `setup`（`prompt` 钩子 + `event.subscribe`，失败隔离）后，真实消息落盘 `start`、删除会话落盘 `end`；经 shell 包装器启动的客户端会把 `AC_DOGFOOD_*` 与包装器 PATH 带入会话执行环境，launch 与 prime/handoff 回执可用。
4. **采集脚本加固**：`dogfood.mjs run` hold SIGHUP/SIGTERM/SIGINT 至 agent 退出并记 `end`（信号结束记 `signaled`，不计 `failed`）；launch `start` 带 pid/boot/启动 tick，`report` 对无 `end` 且进程不在的 launch 标 `ended+lost`（覆盖 SIGKILL/崩溃/关机，journal 不补写）。
5. **session↔launch 关联**：`sample()` 支持传入会话环境；OpenCode V2 插件在 `shell create.before` 后延迟读取被宿主写入的 `OPENCODE_SESSION_ID` 与 `AC_DOGFOOD_RUN`，以 `link` 记录关联根会话；包装器 `forward()` 对经 `ac` 的 OpenCode 调用（`OPENCODE_SESSION_ID` + `AC_DOGFOOD_*` 同处 shell 环境）做兜底关联。部署副本已同步，备份在 `~/.agentcarry/dogfood/original/pre-launch-link/`；包装器兜底已在当前真实会话实测，插件路径已在隔离的 OpenCode v2.5.1 干净环境服务中真实调用 `shell` 工具实测（服务进程无 `AC_DOGFOOD_*` 时 `start` 无 launch、`link` 为 `0a5ccf85…` 与预期摘要一致），探测会话已删、隔离 journal 已清理。当前共享服务仍缓存旧插件模块，下次重载/重启后日常采集生效。

## 最近验证（全部 PASS）
- `npm run typecheck` → exit 0；`npm test` → **157/157 PASS**（18 suites，0 fail，0 skipped；覆盖工作树内未提交的 `ac setup` 改动）
- `node --test evals/dogfood-self-test.mjs` → **8/8 PASS ×3**（OpenCode 插件 V2 契约 + 会话环境关联、包装器 OpenCode `link` 兜底、信号 hold、`report` 判活）
- 本机实测：OpenCode 共享服务 `agentcarry.dogfood state=active`；真实消息、会话删除、包装器启动的 launch 与回执均落盘；隔离真实 OpenCode 干净服务中 `shell` 工具触发插件 `link` 成功，探测会话/临时 journal 已清理

## 当前约束与未决项
- 严守 **`DEC-07`（质量零退化）**、Schema v8 零迁移、零 `project.toml` 新键、MCP 7 工具上限与公开仓库零本机路径纪律。
- **工作树未提交**：`src/adapters/host-native-mcp.ts`、`src/adapters/setup.ts`、`test/v151-setup-auto-native.test.ts`、`README.md`、`README.zh-CN.md`、`TASKS.md`、`.agentcarry/PROJECT_INDEX.md`（上一阶段）与未跟踪的 Dogfood 采集脚本；**未授权提交、推送或发布**。
- `DOGFOOD-14D`、`ONBOARD-BROWNFIELD-01` 仍 `in_progress` 且缺受信验收命令，无法 `ac verify` 结单。
- 待裁决/待办：其余宿主经 shell 包装器逐个真实实测与 `v1.5` 真模型 `four-cell --strict` 发布门禁的执行时机；`signaled` 是否计入 `failed`；修复前 3 条无 `end` 的旧格式 launch 与 3 个残留临时目录是否处理。当前 OpenCode 共享服务下次重载/重启后才会加载新插件模块（插件代码路径已在隔离真实服务验证；包装器 `ac` 兜底已在当前会话验证）。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`；`V16-M3` / `V16-M4` 待 `v1.5` 闭环后立项。

## 2026-12-17 本机 Dogfood 部署与注意事项
- Herdr 服务 active；OMP/Pi 用户扩展，另 8 宿主接 Hook/插件（沿用上一份交接，未复核：OMP、Pi 为真实隔离验证，其余宿主仅合成验证）。
- Herdr 窗格的 shell 若早于采集安装时间启动，没有 `opencode()` 包装函数：需重新 `source ~/.agentcarry/dogfood/interactive.sh` 或重开窗格。
- 会话执行环境随最近一次提交消息的客户端切换；同一会话不要混用包装器与非包装器启动的 TUI。
- journal 只追加、不补写样本；勿关闭用户窗格。

## 下一步第一动作（Next First Action）
- **AC Runtime Next**：`先 ac prime --changed；重启/重载 OpenCode 共享服务使新插件加载后，继续逐宿主经 shell 包装器真实实测并安排 v1.5 真模型 four-cell --strict 发布门禁。`
1. 下次重启/重载 OpenCode 共享服务后，在新会话确认日常采集已加载新插件（插件隔离实测已完成）。
2. 逐宿主经 shell 包装器做真实实测（其余宿主需确认模型调用授权/成本与交互方式）；`v1.5` 真模型 `four-cell --strict` 发布门禁待安排。
3. 提交仍需单独授权：Dogfood 采集脚本与上一阶段的已跟踪改动分开提交；推送另行授权。
