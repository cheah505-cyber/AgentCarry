# HANDOFF — AgentCarry（智续）

- **Updated**: 2026-12-11 09:26 (+08:00)
- **Stage**: **`@agentcarry/cli@1.2.1` 双端正式发布完成（npmjs `latest: 1.2.1` + GitHub Release `v1.2.1` + 3-OS CI `#48688405891` 全绿），进入社区巡检与观察期**
- **Branch / Commit**: `main`（tag `v1.2.1` @ `c2d1c49` + 本次发版交接同步）
- **Workspace**: `<repo-root>`

## 本次交接快照（2026-12-11 完成）
> 历史阶段里程碑已沉淀至 `项目摘要.md §2` 及 `docs/reviews/`。

1. **二轮全平台巡检与 Dev.to 互动闭环（2026-12-11 早）**：
   - **数据基线**：GitHub 1 Star / 0 Issues / Discussions #1 0 评论 / 25 Clones（13 uniq，截至 `12-08`）；npm `2026-12-09` 新增 **512** 下载（近 7 日累计 **871**，`12-10` 待出数）；Dev.to 3→4 评论（收到 `@autocatsol` 追评 `3ohf3` 再次点名 `attempts == 1` 与 ignored 输入闭包，已通过本机 Chrome 回复同步 `[VERIFY-01]`/`[VERIFY-03]` 落地进展）；掘金 14 阅读 / 1 赞 / 0 评论；CSDN 已过审 / 0 评论；Reddit `r/ClaudeAI` 仍「等待版主批准」（已 23 小时，仅 AutoModerator）；X 英文首条 22 浏览 / 3 赞 / 2 回复，中文单条 2 浏览 / 1 赞 / 0 回复。
2. **`[VERIFY-01]` 防重试洗绿 `attempts` 门禁与 `--seed` 落地（`18d0307`）**：
   - Migration v7 为 `tasks` 新增 `max_verify_attempts`（仅 human policy 可设）；在事务内从 append-only `audit_events` 按 `(contentTreeDigest, commandVersionDigest)` 原子计数（换 `--seed` 或 `suspend -> resume -> claim` 均无法重置同快照计数）；`ac task add --strict-first-pass` / `--max-attempts <n>`、`ac verify --seed <seed>`（子进程执行前前置密钥拦截并注入 `AGENTCARRY_VERIFY_SEED`）；`completeTask` 与 `ac provenance trailer` 同步强制拦截。
3. **`[VERIFY-03]` Submodule 递归摘要与 `ac wake` 漂移严格门禁落地（`da1be6e`）**：
   - `computeWorktreeContentSnapshot` 补齐 `160000` gitlink 递归内容摘要（含子模块内 `assume-unchanged` fail-closed 与 32 MiB 共享预算，无 submodule 仓零开销）；`wakeScopedProject` / `ac wake` 在 `HEAD` 相对休眠胶囊移动时拒绝静默唤醒，要求 rebase/checkout 或显式 `--allow-drift` 确认。
4. **`[VERIFY-02]` 输入闭包扩展、多生态 lockfile、运行时指纹与 `--isolated-worktree` 落地（`3073d9e`, `1125eca`）**：
   - `.agentcarry/project.toml` 支持可选 `verify_input_paths`（如 `.env`、`dist`，仅存 SHA-256 零明文落库）与白名单 `verify_runtime_probes`；自动纳入 13 类非 Node 生态 lockfile；`ac verify --isolated-worktree` 支持在干净工作树上用临时 detached `git worktree add` 执行不可变树验收并自动清理；同步修复 `[VERIFY-01]` 测试在 `windows-latest` CI 的 `cmd.exe` 引号转义问题（改用无引号相对路径 `node ../flaky-check.mjs`）。
5. **`[MEM-COEXIST-01]` 内置/外挂记忆分层共存与 `DOC-07` 纯只读诊断落地（2026-12-11 早）**：
   - 完成 Codex + GLM 开工前双盲设计评审与交叉裁决（`docs/reviews/2026-12-11-memory-coexistence-review-card.md`），Part C 外部记忆单向导入按共识延后 P3；
   - **Part A**：新增共享 `Memory Boundary` 条款（71 tokens ≤ 80 tokens）接入 `AGENTS.md`/`.cursor/rules/agentcarry.mdc`/`SKILL.md` 与 `ac setup` 识别；补强 MCP `carry_handoff_save`/`carry_memory_propose` 权威渠道提示；`DOC-02` 优先推荐 `@AGENTS.md`；双语 README 补齐 FAQ #6/#7 与 Known Limits；
   - **Part B**：新增 `src/core/doctor/memory-coexistence.ts` 接入 `DOC-07`（零依赖递归下降 JSON/JSONC 扫描 3 类仓内 MCP 配置 + 显式 `--claude-memory=<dir>` 单安全段根固定有界读 + 严格整行指针白名单降噪 + 全字段脱敏 + 仅聚合 `info` 不影响 `--strict`）；已完成 Codex + GLM 实现后双盲代码审计并 100% 关闭全部 B1/H1–H3/M1–M4/L1 与 M-1/L-1..L-9 项（归档 `docs/reviews/2026-12-11-mem-coexist-01-code-audit-card.md`），同步刷新本机 `SKILL.md` 与 `node@24.24.0` 全局 `ac@1.2.1`。
6. **`v1.2.1` 双端正式上线（2026-12-11）**：
   - `npm view @agentcarry/cli dist-tags` → `{ latest: '1.2.1' }`；GitHub Release `v1.2.1`（`https://github.com/cheah505-cyber/AgentCarry/releases/tag/v1.2.1`）已发布，整合 Hermes / Pi / OpenClaw 实机适配、`[VERIFY-01..03]` 与 `[MEM-COEXIST-01]`。

## 最近验证
- `npm view @agentcarry/cli dist-tags` → `{ latest: '1.2.1' }`；本机全局 `ac --version` → `1.2.1`
- **3-OS GitHub Actions CI（Run `#48688405891` / `c2d1c49`）**：`ubuntu-latest` / `macos-latest` / `windows-latest` **全部 PASS**
- `npm run typecheck && npm test` → exit 0（**79/79 全绿**，14 suites，含双盲代码审计全套回归与 `/api/doctor` HTTP 实测）
- `npm run evals` → exit 0（**6/6 PASS**，11/11 静态前缀稳定，`ac prime` 835 vs 1033 tokens 省 19.2%）
- `npm run demo` → exit 0；`ac doctor --skip-global-configs --json` → exit 0（0/0/0）
- `UNVERIFIED`：Cursor 桌面版 IDE、独立开源 `@google/gemini-cli` 二进制；各平台私信箱需人工查收。

## 当前约束与商业化测温原则
- 公开仓库后续提交须严守零本机路径纪律（不写入用户主目录绝对路径或本地临时目录）。
- 巡检仅由用户手动触发；社区反馈按三桶记录：**核心体验摩擦** / **路线 A（个人 E2EE 多机同步）** / **路线 B（团队共享规则审批与 CI 验收审计）**，待明确付费锚点且达 `AC-014` 唤醒门槛后再启动云端开发。
- `AC-014`（Pro E2EE 云同步）继续保持 `suspended`。

## 下一步第一动作（Next First Action）
1. 按需在 Dev.to 评论串补发 `v1.2.1` Release 链接，并按用户指令手动巡检 5 平台与跟踪 GitHub Stars / npm 自然下载趋势。
2. 约 1 周观察期后确认 `~/Projects/_control` 只读归档。
