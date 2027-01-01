# Stage 1：跨分支交接反馈与推广基线（2027-01-01）

## 跨分支笔记：需求观察，不是试用结论

[原帖](https://www.reddit.com/r/SideProject/comments/1yygshq/)的[一位评论者](https://www.reddit.com/r/SideProject/comments/1yygshq/comment/19uz51ayjhmg5/)希望手动带入笔记并保留来源分支，担心自动跟随会把发布分支的上下文带入功能开发。对方没有报告已安装或完成任务。**不计入 `STAGE1-GATE-01` 的 8–12 次外部试用。**

已[公开回复并邀请试用](https://www.reddit.com/r/SideProject/comments/1yygshq/comment/19uz7hmynfug0/)，询问目标已有笔记时，想并排查看还是选择部分内容，以及实际需要手动搬运和刻意保留的内容。回复在下表快照之后。此前 [r/AgentsOfAI 试用邀请](https://www.reddit.com/r/AgentsOfAI/comments/1yx30r8/comment/19uz483p5dmyp/)在快照时未见跟帖。

`HANDOFF-BRANCH-01` 仅挂起评估。唤醒条件：至少 2 位独立外部试用者提供实际跨分支手动交接案例，说明现有流程及成本。届时先做作用域安全评审，不预设实现或发布版本。

- 现状：`ac handoff` 与当前 worktree/ref 绑定。保持默认隔离，不跨项目或跨工作树复制状态，不隐式切换作用域。
- 待验证设想（不是现有功能）：用户显式选择同一项目、同一工作树中的笔记片段，预览来源分支与提交；目标已有内容时不得静默覆盖。来源提交是维护者提议，不是评论者要求。
- 仅讨论未验证文本，不迁移任务状态、规则、授权、验收策略或通过证据。目标仍需独立验收。若无法满足现有安全边界，保留手动流程。

## 首次体验走查（维护者本机自测，非外部试用）

Linux，Node.js 26.13.1、npm 12.2.3、Git 2.56.1，npm 发布版 `@agentcarry/cli@1.6.8`。使用临时 HOME、独立 npm 缓存和安装前缀；没有修改宿主全局安装。耗时为单次观测，不代表其他网络或交互式安装耗时。

| 环节 | 观察 | 建议 |
| --- | --- | --- |
| 英中 README 第 13–25 行 | 首句提出跨工具信任问题，演示前已有试跑锚点；读者会先遇到实验、Hook 和受保护文件，再看到可以直接复制的体验命令 | 保留首句和演示，把「只试交接」入口与「验证何时过期」并列。4/4 与 0/4 的条件和限制随实验放在对照段落，不把样本漏放率说成通用效果。 |
| 安装与诊断 | 冷缓存 `npx @agentcarry/cli doctor --verbose --skip-global-configs` 约 3.13 秒，未初始化仓库也能运行，仓库未新增文件；npm 会下载和缓存包。临时前缀下安装约 0.89 秒（已热缓存），`ac --version` 为 1.6.8 | 「零写入」明确为不写项目；标明 Git、Node 24+、npm 首次下载提示。首次体验不必先全局安装或逐行替换 `ac`。 |
| 找到下一步 | 空仓库 `init --local-only` → `handoff save` → `prime` 和 `prime --changed` 均成功，下一步在第 38/38 行；`handoff show` 在第 4/5 行。Git 工作区干净 | 面向人的首次体验先用 `handoff show`，展示预期 `Next:`；面向 Agent 再介绍带规则和任务的 `prime`，不删减上下文。 |
| 首次验收 | 两版第 115–131 行把手动审批和故意失败放在同一代码块。本文未代替用户进行交互审批，不把验收环节算作已实测，也不验证「30 秒」承诺 | 拆成可选第二步，先解释 `node --version` 只演示证据过期，再分别展示预期失败、重验和成功。 |

已在第二个全新临时目录复跑下面的短路径，读到 `Next: Add a half-cent test`。该路径只演示同一分支下的本地交接，不证明自动宿主接入或任务验证。

```bash
git init -q ac-demo && cd ac-demo
npx @agentcarry/cli init --local-only
npx @agentcarry/cli handoff save --done "Reproduced the rounding bug" --next "Add a half-cent test"
npx @agentcarry/cli handoff show
```

建议下一轮让试用者不看提示找到 `Next:`，再隔天回访是否自主复用；记录卡住的步骤，不能从下载量推断留存。

随后已按该分析优化 `README.md` 与 `README.zh-CN.md`：保留首句问题、60 秒演示、`#try-it` 与 `#hook-comparison` 锚点；把无需全局安装的 `handoff show` 短路径、宿主接入和可选人工审批验收分段；将只读预览明确为 `ac setup --json`（交互式裸 `ac setup` 会询问是否应用），并保留原有证据与安全边界说明。优化后的四条 `npx` 命令与 `setup --json` 已在独立 npm `1.6.8` 环境实测通过，`handoff show` 中 `Done` / `Next` 逐行匹配且 `git status --porcelain` 为空。过期拦截逻辑由自动化测试通过；人工 TTY 输入 `APPROVE` 未由 Agent 代执行。

## 公开互动快照

2027-01-01 08:29 UTC+8，登录态复查。浏览量按平台显示，K 为约数；评论包含作者回复，不等于独立用户。不同发布时间不可直接比较转化率。

| Reddit 入口 | 浏览 | 评论 |
| --- | ---: | ---: |
| [AgentsOfAI](https://www.reddit.com/r/AgentsOfAI/comments/1yx30r8/) | 1.8K | 28 |
| [AI_Agents](https://www.reddit.com/r/AI_Agents/comments/1yx3qp3/) | 1.4K | 27 |
| [codex](https://www.reddit.com/r/codex/comments/1yygld9/) | 1.4K | 0 |
| [mcp：验收边界](https://www.reddit.com/r/mcp/comments/1yxpqtw/) | 950 | 13 |
| [LLMDevs](https://www.reddit.com/r/LLMDevs/comments/1yxnluu/) | 413 | 0 |
| [SideProject：旧帖](https://www.reddit.com/r/SideProject/comments/1yxpmc7/) | 337 | 3 |
| [ClaudeCoding](https://www.reddit.com/r/ClaudeCoding/comments/1yxpafe/) | 186 | 0 |
| [SideProject：分支](https://www.reddit.com/r/SideProject/comments/1yygshq/) | 116 | 2（可见 1 条） |
| [mcp：重试](https://www.reddit.com/r/mcp/comments/1yygytw/) | 61 | 0 |
| [个人置顶](https://www.reddit.com/user/Medium_Pomelo3166/comments/1yyh17t/) | 51 | 0 |
| [IMadeThis](https://www.reddit.com/r/IMadeThis/comments/1yygw5h/) | 43 | 0 |

- Karma：帖子 23、评论 2。r/ClaudeCode 展示评论未见回复。r/node `1yygsme`、r/indiehackers `1yygtmj` 显示移除；后者 10 karma 门槛来自用户反馈，不推定具体移除原因。
- 76-run 文章相对 07:19：掘金 22→25 阅读 / 4 评论、CSDN 274→280 / 0、OSCHINA 63→76 / 1。DEV.to 0 评论，X 可见主题串未见外部回复，HN `51082345` 仍为 `dead:true`。未检查私信。
- GitHub：1 star、0 forks、0 open issues，Discussion #1 有 4 条评论，`26a3cd8` CI 与 CodeQL 均通过。12 月 17–30 日 UTC 浏览 18（独立 14）、克隆 1,228（独立 300）。
- npm `@agentcarry/cli`：12 月 24–30 日下载 2,046，前 7 天 540；12 月 1–30 日 4,636。**滚动窗口尚未覆盖新帖**，不能用这些数字推断推广效果、安装人数或留存。待日期覆盖后再看引荐访问及真实试用回访。
