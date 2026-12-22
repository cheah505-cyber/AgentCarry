# 单页决策卡：v1.5.0 跨模型盲审收口与 v1.6.0 打磨路线

- **决策日期**：2026-12-23
- **代码基线**：`v1.5.0`（`main` @ `c768555`）
- **盲审参与方**：DeepSeek Flash（`DS`）、Gemini、GLM-5.4（`GLM`）、GPT-6.3 Astra（`GPT`）
- **流程说明**：由纯客观输入包驱动 4 模型独立盲审，经中立跨模型汇总（呈现共识、分歧矩阵与单模型独有盲点），由项目作者逐条拍板定案。原始长报告留存仓外，本仓仅归档本单页决策卡（严格脱敏、不含本机路径或凭据）。

---

## 一、6 项核心决策最终定案

| 决策项 | 最终拍板方案 | 明确暂缓 / 不采纳项与回滚条件 |
| :--- | :--- | :--- |
| **1. 定位罗盘与推广节奏** | 产品打磨锚定 **“确定性跨宿主连续性 + `ac verify` 快照绑定防作弊验收”**；后续对外以诚实对比划清与后台 LLM 记忆的边界，仅发纯图文技术文 + 终端实录，首发兼顾中文与非 Claude 宿主（渠道选掘金/知乎/博客园/Dev.to/Hashnode/MCP 目录站）。**当前暂不急于公开推广，发文推迟至 v1.6.0 打磨完成且自用顺手后。** | 暂不录视频、不做 14 天排雷日记连载、不走发帖受限社区、停止多平台巡逻刷屏；保持 `AC-014` 挂起（不做云同步/团队版）。 |
| **2. 审批体验重做（根治非 TTY 割裂）** | **方案 B2**：① 底层建 **异步 `pending` 审批票据队列**（5 分钟 TTL + `action_hash`，非 TTY 写票据仍返回非 0，绝不静默放行）；② CLI 新增 `ac approve <code>` / `ac approvals watch`（`[y/N]`）；③ 扩展 `ac ui --enable-approvals` 全量覆盖 **Task 策略 + Memory**，废弃浏览器 `prompt("APPROVE")` 改为差异卡 + 按钮（严守带外 secret/`Origin`/`Host`/CSRF/乐观锁）；④ 新增用户端显式启动的 `ac approvals watch --dialog`（**先只打磨 Linux `zenity`/`kdialog`**，macOS/Win 走 Web/CLI 回退，**默认焦点在 [拒绝]** 防回车误触）。 | **暂缓验收命令白名单预设**（规避 `package.json`/依赖变更导致的同名命令语义漂移漏洞；待自用一周视实际打断频次再评估）。绝不做全局自动批准或把原生弹窗当唯一安全边界。 |
| **3. 部署边界与仓库零污染** | ① **共享 Skill 共存策略**：交互 TTY 预览路径后询问 `[Y/n]`；非交互/CI/Agent 调用严格 fail-closed 不写用户目录（须显式 `--with-skill`/`--global`）；② `ac setup --apply` 落盘前列出完整路径并标注 `[git-tracked]` / `[local-only]` 及可逆卸载说明；③ **严守 `DEC-02`**（不做仓内 Markdown 反向导入）；④ `ac init --local-only`（写 `.git/info/exclude`）与分层 `--profile` 作为审批/中断恢复/`ac restore` 磨顺后的收尾项补齐。 | 不做纯仓外无 `project.toml` 的 `--external` 绑定模式（避免目录移动/重克隆错绑旧记忆）；暂不降级 `Node >= 24` 门槛（留待后续外部试用实测安装阻塞占比后再议）。 |
| **4. 确定性零交接中断兜底** | 严守 `NO-04`（零后台 LLM）、`DEC-06`（不改 `staticPrefixSha256`）与 `mem_dec_readonly_secret`（`ac prime` 严格只读）：① **第 1 步**：在 `ac prime` 动态尾部新增只读三栏恢复视图（`曾经陈述 / 当前可证 / 未知`）+ **内容指纹与同名分支重建 `STALE` 新鲜度校验**；② **第 2 步**：在 `task claim`/`verify` 变化及 **主力宿主 Claude Code** 的 `PreCompact`/`Stop`/`SessionEnd` Hook（1 分钟幂等节流 + 短超时降级、绝不覆盖正式 handoff）写入独立确定性恢复槽位；③ 顺手增加同项目内纯只读 `ac task list --all-refs`。 | 同分支并发多 Agent 暂不引入会话租约/锁（维持乐观锁 + `ac prime` 提示拆 `git worktree`）；不盲目追齐其余 11 个宿主的退出 Hook。 |
| **5. 安全打磨硬门槛与 `ac restore`** | **分级硬门槛分两拍收口 + 极简安全版 `ac restore`**：① **第一拍（开工前）**：CI 接 CodeQL + `npm audit --omit=dev` + 版本号同步自动化测试（修 `README`/`SECURITY.md` `rc.1` 漂移）+ GitHub Actions `npm publish --provenance` workflow；② **极简 `ac restore`**：校验 manifest SHA-256 → 拒绝静默覆盖现有活跃库（需 `--force` 且先自动备份原库）→ 原子替换与完整性校验；③ **第二拍（M1–M4 改完后统一收口）**：一页威胁模型 + L0–L3 分级放行表 + **反向变异测试**（隔离副本删作用域/审批/验后失效检查，验证负面测试转红）+ 扩充 `secret-scanner.ts` 规则 + 人工签核 8 个 `child_process` 文件与新审批/Hook 写入面 + 3-OS 候选包干净安装与回滚实演 + 明确 Windows ConPTY 边界。 | 未通过完整恢复与红队复核前，`--global` 不作为默认主推入口；如任何高危负面测试失效则阻断发版。 |
| **6. 多模型评审与文档治理** | **极简人类唯一裁决者 + 轮换中立汇总人 + 单页决策卡**：日常可逆小改 = 自测 + 1 个新会话独立挑刺；架构/高危写入面 = 纯客观包 → 2–3 不同家族并行盲审 → 轮换非作者模型做“共识/分歧/盲点”三栏汇总（`Author ≠ 汇总人`，不代拍板）→ 作者拍板并仅归档 1 张单页决策卡。 | `docs/reviews/` 现有 48 张历史卡片**原地只读保留、绝不挪动**（避免 40+ 处文档/外链/记忆锚点 404）；不引入重型魔鬼代言人辩论与 Brier 预测打分表。 |

---

## 二、v1.6.0 纯打磨分阶段执行顺序（零推广干扰）

| 阶段 | 核心交付 | 完成验收标准（DoD） |
| :--- | :--- | :--- |
| **M0：CI 护栏第一拍**（0.5–1d） | CodeQL + `npm audit --omit=dev` + 版本同步测试（修 `rc.1` 漂移）+ GitHub Actions `npm publish --provenance` workflow | CI 全绿且 CodeQL 0 High；版本同步测试拦截文档漂移；核实本机 pinned 与正式版一致 |
| **M1：审批体验重做 B2**（3–4d） | `pending` 票据表与状态机 + `ac approve`/`ac approvals watch` + Web 全量支持 Task 策略与 Memory（去 `prompt()`）+ Linux `watch --dialog`（默认聚焦拒绝） | 非交互调用写 `pending` 且绝不静默通过；CLI/Web/Linux 弹窗三端共享队列、防重放/跨源/过期；日常不再需要复制长命令切终端重跑 |
| **M2：确定性中断兜底**（2–3d） | Step 1：`ac prime` 动态尾部只读恢复视图 + 内容指纹/同名分支重建 `STALE` 校验 + `ac task list --all-refs`；Step 2：事件打点 + Claude Code `PreCompact`/`Stop`/`SessionEnd` 自动打点 | `staticPrefixSha256` 逐字节不变、`ac prime` 零写盘；`kill -9` 与“HEAD/dirty 数量不变但内容改动”均正确提示 `STALE`；Hook 1 分钟幂等、断网可用且超时不阻塞宿主 |
| **M3：极简 `ac restore` + 部署透明化**（1–1.5d） | `ac restore`（SHA-256 验签 + 防误覆写自动备份 + 原子恢复）+ `setup` 路径 `[git-tracked]`/`[local-only]` 标注 + 共享 Skill 交互 `[Y/n]` / 非交互 fail-closed | 隔离目录备份→篡改拒绝→正常恢复计数与隔离完全一致；非交互 `setup --apply` 零写用户目录 |
| **M4：收尾增强**（1d，待 M1–M3 顺手后） | `ac init --local-only`（写 `.git/info/exclude`）+ `ac setup --apply --profile minimal\|repo` | 已有仓库执行 `--local-only` 后 `git status --porcelain` 为空，核心链路全通 |
| **M5：安全硬门槛第二拍收口**（2–3d） | 一页威胁模型 + L0–L3 放行表 + 反向变异负面测试 + 扩充 `secret-scanner.ts` + 高危模块人工签核 + 3-OS 候选包安装/回滚实演 + 自用 Dogfooding 复验 | 作用域/审批/失效三项变异移除后测试 100% 转红；`secret-scanner` 覆盖新增凭据样本；3-OS 实演全绿。收口后再择机按决策 1 启动纯图文技术文发布 |

---

## 三、不可违反的红线与禁区提醒
- 严守 `DEC-02`（SQLite 单向事实源）、`DEC-04`（确定性边界，不夸大成 OS 沙箱）、`DEC-06`（静态前缀稳定、无破坏性 `project.toml` 新键、MCP ≤7 工具）、`DEC-07`（质量零退化）、`NO-04`（无后台 LLM/Key）、`NO-06`（不生成多规划文档脚手架）、`AC-014`（暂不做云同步/团队版）。
- M1–M4 涉及高风险写入面（`ui/server.ts`、`setup.ts`、Hook `protocolOutput`、`verify/`、`security/`、Schema 迁移），发版前须按 `PROC-01` 与决策 6 完成独立盲审并绑定 `audited_range`。
