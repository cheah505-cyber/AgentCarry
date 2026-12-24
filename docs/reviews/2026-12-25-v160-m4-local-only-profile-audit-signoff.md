# 独立代码审计签收卡：v1.6.0 M4（`ac init --local-only` + `ac setup --apply --profile minimal|repo`）

- **日期**：2026-12-25
- **关联任务卡**：`docs/reviews/2026-12-25-v160-m4-local-only-profile-task-card.md`
- **关联决策卡**：`docs/reviews/2026-12-23-v160-cross-model-polish-decision-card.md`（决策 3，执行顺序 M4）
- **基线范围**：`b00181b`（M3）之上的工作区增量改动
- **终审结论**：**PASS（全部 1 High / 5 Medium / 2 Low / 1 Nit + R2-M1 / R2-L1 清零）**

---

## 一、交付摘要
1. **`ac init --local-only`**：
   - 新增 `src/core/scope/local-exclude.ts`（只读 `inspectLocalOnlyGitState`、安全写入 `ensureLocalOnlyGitExclude` / `ensureLocalOnlyGitExcludeWithRollback`），严格限定于 `<commonGitDir>/info/exclude`（主仓与 linked `git worktree` 通用），保留用户既有规则、换行风格与 UTF-8 BOM；
   - 对已追踪/暂存 `.agentcarry/`（`LOCAL_ONLY_TRACKED_CONFLICT`）、被 `.gitignore` 反向规则覆盖（`LOCAL_ONLY_EXCLUDE_OVERRIDDEN` + SHA-256 验签回滚）、软链逃逸、NUL/非 UTF-8 字节与超上限（`512 KiB`）全部 fail-closed 拦截；
   - 保持 `ac verify` 的 `manifestDigest` 校验不降级：即使 `.agentcarry/project.toml` 被 `.git/info/exclude` 忽略，验后篡改仍确定性触发 `VERIFICATION_EVIDENCE_STALE`。
2. **`ac setup [--apply] --profile minimal|repo`**：
   - 新增 `SetupProfile = "minimal" | "repo"`（默认 `"repo"` 100% 兼容既有行为）；
   - `--profile minimal` 仅执行 `localOnly: true` 初始化（`git status --porcelain` 保持为空），跳过 `AGENTS.md` 与全部仓内宿主配置，严守 M3 共享 Skill fail-closed 规则（跳过提示准确带上 `--profile minimal --with-skill`），且仅在显式 `--global` 时探测全局宿主；
   - `approvedPlan` 与 `planBinding` 双向绑定 `profile` 防漂移；`sanitizeSetupInspectForJson` 保留 `profile` 并剥离内部字段。

---

## 二、两轮独立只读代码审计清零记录

| 编号 | 级别 | 问题摘要 | 修复落点与复核结论 |
| :--- | :--- | :--- | :--- |
| **H-1** | High | `.git/info/exclude` 失败回滚未校验写入内容 SHA-256，并发写入下可能误删/覆写用户规则 | `src/core/scope/local-exclude.ts` 绑定 `writtenSha256`，仅在当前文件哈希与本次写入完全一致时执行删/还（R2 **VERIFIED FIXED**） |
| **M-1** | Medium | 并发 `EEXIST` / `TARGET_MODIFIED_CONCURRENTLY` 未重查 `inspectLocalOnlyGitState` 误报 `OVERRIDDEN` | `src/core/scope/local-exclude.ts` 增加 `recheckConcurrentConvergence()` 收敛（R2 **VERIFIED FIXED**） |
| **M-2** | Medium | `--profile minimal` 跳过 Skill 时提示 `ac setup --apply --with-skill` 未带 `--profile minimal` | `src/adapters/setup.ts` 按 `inspect.profile` 输出 `ac setup --apply --profile minimal --with-skill`（R2 **VERIFIED FIXED**） |
| **M-3** | Medium | 非 UTF-8 文件静默损毁；临近 `512 KiB` 追加后超限破坏回滚 | `src/core/scope/local-exclude.ts` 改为严格 `TextDecoder` 校验 + 写前字节上限门禁（R2 **VERIFIED FIXED**） |
| **M-4** | Medium | `initProject({ localOnly: true })` 在校验 `homeDir`/`tokenBudget` 前改写 `.git/info/exclude`，且建 manifest 失败未回滚 | `src/core/scope/init.ts` 前置参数校验并接入已验签 `excludeRollback?.()`（R2 **VERIFIED FIXED**） |
| **M-5** | Medium | `ac init --budget` 非法输入回显原文且未做前置密钥扫描 | `src/cli/commands/core-commands.ts` 将 `budget` 纳入 `initFlagSecrets` 并改用 `parseBudgetFlag`（R2 **VERIFIED FIXED**） |
| **L-1** | Low | `approvedPlan.profile` 顶层字段未与 `planBinding.profile` 交叉核对 | `src/adapters/setup.ts` 在 `applySetup` 与 `uninstallSetup` 中双向核验（R2 **VERIFIED FIXED**） |
| **L-2** | Low | `readExistingModeOrDefault` 额外非 pinned `lstatSync`；已忽略文案归因不准 | `src/core/scope/path-safety.ts` 复用 pinned `fstatSync(fd).mode`；CLI 输出 `already ignored by Git`（R2 **VERIFIED FIXED**） |
| **N-1** | Nit | `minimal` 模式下 Apply 摘要仍输出 `ac setup --uninstall` | `src/cli/commands/setup-command.ts` 区分 `minimal` 与 `repo` 退出/撤销提示（R2 **VERIFIED FIXED**） |
| **R2-M1** | Medium | 新回归测试用 `tokenBudget: 1`（合法下界 `MIN_TOKEN_BUDGET = 1`） | `test/v160-m4-local-only-and-profile.test.ts` 修正为 `tokenBudget: 0` 并实测通过 |
| **R2-L1** | Low | `TextDecoder` 默认剥离前导 UTF-8 BOM | `src/core/scope/local-exclude.ts` 启用 `ignoreBOM: true` 保留用户 BOM |

---

## 三、红线与不变量核验
- Schema 版本：保持 **v10**（零迁移） — **PASS**
- `ALLOWED_MANIFEST_KEYS`：零新增/破坏键 — **PASS**
- `staticPrefixSha256`：逐字节稳定 — **PASS**
- MCP 工具数量：保持 **7** 工具上限 — **PASS**
- 生产依赖：零新增（仅 `@modelcontextprotocol/sdk`） — **PASS**
- 子进程执行：零 `shell: true` — **PASS**
