# S1 独立研究 01｜找回对话、恢复会话与接续项目

2027-01-01 采集。依据[首轮取样协议](../strategy-research.md)。S1 进行中；这是研究者的第一份证据快照，未参考 Gemini 报告，不是市场排名、产品承诺或独立验收。

## 本轮判断

**先验证用户能否在正确的项目现场继续正确的工作。** 原生会话列表、重新打开对话、同平台跨端继续任务都有现成方案。单做一个新列表的增量价值还不明确。公开案例能找到“记得文件而找不到会话”“能看到会话但打开了错误现场”等不同问题。两者需要不同解法，不能一律归为上下文丢失。

**尚不能判定跨厂商迁移是首要痛点。** 使用多款 AI 产品、切换模型、在不同入口连接同一后端、把同一项目交给另一框架，是四种行为。现有调查缺最后一种的直接分母，问题单也不足以证明大众安装意愿。

## F01｜两组不同口径的近期调查

- [Stack Overflow 2026 方法](https://survey.stackoverflow.co/2026/methodology)：2026-06-23 至 08-05，169 国，30,903 份有效回答；网站、博客和邮件渠道自选。可选题 [AICodeAgent，Used](https://survey.stackoverflow.co/2026/ai/data/ai-code-agent.md) 问过去一年用过哪些编码 Agent 或助手及未来六个月意向；这里只取过去使用，n=12,255，可重复计入不同产品。
- [JetBrains 2026 年 8 月报告，Methodology notes](https://blog.jetbrains.com/research/2026/08/ai-coding-agent-adoption-2026/)：5–7 月，调查总规模超过 15,000 名职业开发者，八语、地区配额，按地区、就业、语言和 JetBrains 熟悉度加权；开发商亦出售同类产品。按报告的工作使用比例摘录。该文未给出逐项分母和完整原题，不能假定是主用、周活或与 SO 同口径，暂作交叉线索，仍需补原问卷。

| 产品标签 | SO 过去一年用过 | JetBrains 工作中使用，约 |
| --- | ---: | ---: |
| Claude Code | 65.5% | 39% |
| GitHub Copilot | 58.7% | 21% |
| OpenAI Codex | 29.5% | 16% |
| Cursor | 25.5% | 12% |
| Google Antigravity | 16.0% | 6% |

不要平均两列、按入口拆分品牌比例或将差额解释为流失。另据 [SO AIToolCount](https://survey.stackoverflow.co/2026/ai/data/ai-tool-count.md)，典型工作周主动使用 2 个或 3–5 个 AI 产品的回答为 (4,097 + 4,823) / 11,919 = 74.8%（按人数计算）。包含办公软件、搜索、聊天等，不把同一产品内的多个模型自动计为多个工具。这不是跨 Agent 切换率。

## F02｜九个入口的官方文档初筛

每层三个。优先两调查均出现的产品；终端补开源 OpenCode，云端补独立云产品 Devin 与 Jules（SO 分别为 2.9%、2.5%，用于结构对照，不冒称前三）。Copilot 跨层是为了观察同一品牌的能力差别，不累加人数。Gemini Code Assist、JetBrains AI 等留作候补，首轮不重复扩充相近 IDE 入口。样本偏英语文档，未证明区域代表性。选样前已接触 Claude 和 VS Code 的 Hook 试采，不能视作盲选。

以下均为公开文档所述，未登录、安装或实测。具体版本、套餐、平台、默认开关除注明外均待核；未写明的跨框架能力一律未知。不能据此宣称 AC 优于原生产品。

| 入口 | 文档支持的行为 | 不能由此推出的结论 |
| --- | --- | --- |
| CLI · [Claude Code](https://code.claude.com/docs/en/sessions) | 会话按项目目录保存；可恢复、分支，VS Code 扩展可共享 CLI 历史 | 另一仓库可安全原样接管 |
| CLI · [OpenAI Codex](https://developers.openai.com/codex/cli/features/) | `codex resume` 可重开当前仓库近期对话，亦可跨本地对话搜索 | 历史判断在最新代码上有效 |
| CLI · [OpenCode TUI](https://opencode.ai/docs/cli/tui/) | 最近会话与项目、项目的工作树列表 | 已经判定哪个分支应当续做 |
| IDE · [VS Code Copilot](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions) | 按工作区浏览、继续会话；[实验性历史同步](https://code.visualstudio.com/docs/agents/run/sessions/session-history)明确只读历史不等于远端续做 | 同步单独就可继续执行 |
| IDE · [Cursor 文档入口](https://cursor.com/docs/agent/agents-window) | 本次重定向到 [Grok Build Agents Window](https://docs.grok.com/build/agents-window/agent/agents-window)，描述按仓库和环境管理 Agent | 不能将目标页能力归给调查时期的 Cursor；品牌和版本映射待核，此行不计为已证实的 Cursor 能力 |
| IDE/工作区 · [Antigravity Projects](https://antigravity.google/docs/projects/) | 项目组织多目录、独立设置与会话历史，可选择工作树 | 所有界面和模式均提供相同隔离 |
| 云端 · [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents) | 云沙箱中的会话、文件与进度可跨客户端继续，含 CLI | 可脱离该托管环境由不同厂商还原 |
| 云端 · [Devin Cloud](https://docs.devin.ai/cli/cloud.md) | 可从终端恢复 Web、桌面或 CLI 启动的云会话 | 可原样迁移到另一执行后端 |
| 云端 · [Google Jules](https://jules.google/docs/running-tasks/) | 任务执行中反馈、暂停、再提示或继续 | 可跨框架重建任务现场 |

## F03｜第一批用户与维护者案例

GitHub Issues，创建日 2026-10-04 至 2027-01-01，按创建时间倒序。首轮分别在 `anthropics/claude-code` 查 `"resume" "session"`、`microsoft/vscode` 查 `"chat session"`、`github/copilot-cli` 查 `"cloud session"`，各看前 10、10、7 个标题。入选与找回、续做或分叉有关且正文有可辨行为的案例；不把计费、遥测、单纯启动失败算接续。另以 `"handoff" "session" in:title` 在 VS Code 查反例。以下按事件而非评论计，同一现象不重复推算人数。云端样本来自客户端反馈，不是云端用户抽样。所有状态仅代表采集时，未独立复现。

| 日期与原始来源 | 报告的场景与代价 | 反例或归因限制 |
| --- | --- | --- |
| 12-28 [Claude Code #121139](https://github.com/anthropics/claude-code/issues/121139) | 排障发现根因在另一仓库；能找到原会话，不能在新目录直接继续 | 跨仓不等于跨框架。目录隔离可能有意为之，不能推导出应绕过隔离 |
| 12-27 [Claude Code #120978](https://github.com/anthropics/claude-code/issues/120978) | 请求在另一终端已占用同一会话时提示，报告双写同一记录 | 功能请求，未核实损失规模 |
| 12-27 [Claude Code #120943](https://github.com/anthropics/claude-code/issues/120943) | 异常重启后残留状态导致后台恢复出副本 | 特定进程环境，可能应由宿主修复 |
| 12-31 [VS Code #355201](https://github.com/microsoft/vscode/issues/355201) | 分叉会话标完成后界面找不到，磁盘文件仍在 | 本地模型特定配置；界面不可见不等于数据删除 |
| 12-25 [VS Code #354843](https://github.com/microsoft/vscode/issues/354843) | 记得修改过的文件而非会话名，期望反查 | 需求陈述，尚无节时对照 |
| 12-22 [VS Code #354536](https://github.com/microsoft/vscode/issues/354536) | 重开后自定义 Agent 选择未恢复，新开可用 | 对话可见不代表运行配置延续 |
| 12-21 [VS Code #354459](https://github.com/microsoft/vscode/issues/354459) | 多日超长会话恢复成独立或摘要会话 | 极端长度，不能外推普通项目 |
| 11-25 [VS Code #350394](https://github.com/microsoft/vscode/issues/350394) | 容器交接链接失败，报告者可从原生列表打开 | 已按 completed 关闭；现有替代有效，不证明所有版本已修复 |
| 11-22 [Copilot #5553](https://github.com/github/copilot-cli/issues/5553) | Android 切后台后云连接中断，需强制重启应用 | 网络和移动端条件可能主导，不能归因为缺记忆 |
| 11-02 [Copilot #5319](https://github.com/github/copilot-cli/issues/5319) | 列表可见云会话但打不开；用户报告直连进了无关本地会话 | 特定 CLI 版本与配置；未证实云端成果丢失 |

除 #350394 外表内均为 open。补查 Claude Code 标题 `"Codex" "handoff"` 与 Copilot CLI 标题 `"claude code" "import"`，本轮未形成直接跨厂商接续案例。标题检索很窄，不能据此断言不存在。后续要补非 GitHub 渠道、成功迁移与放弃第三方工具的用户，避免把故障单当市场。

## I01｜先把两种候选价值分开测

1. **找得到**：给出相似项目、多个分支和会话，只提示曾改动的文件。比较原生搜索、Git 加短交接、当前 AC，计时到选对工作现场，记录误选和配置时间。若原生足够，放弃重复建设会话列表。
2. **接得对**：固定一份包含后续撤销决定、旧通过和未完工作的合成项目。分同框架换模型、同后端换客户端、跨框架三组，尽量固定模型与任务、交叉调换顺序。对照原生流程、简短交接和 AC；用预先写明的有效决定、版本和下一步判定首次行动是否正确，记录返工、人工纠正和总耗时。错项目、越权或误用失效证据均单列，不用速度抵消。

两项均为实验建议，尚未执行。若只在单一宿主缺陷上有收益，优先反馈上游；若计入准备成本后不优于短交接，不扩大实现。下一轮先核对实际迁移频率、直接竞品与原生成功案例，再决定是否值得投入试用。留待与 Gemini 独立比对：样本遗漏、厂商口径、跨框架实际损失和最强反证。
