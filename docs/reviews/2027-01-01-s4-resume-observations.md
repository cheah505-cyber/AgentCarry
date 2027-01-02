# S4 A/B/D 独立取证 02｜交接没有变化，任务却已经结束

2027-01-01 · `STRATEGY-S4-A/B/D` · [研究总纲](../strategy-s4.md)。记录现有产品行为与反例，未更改产品或批准新方案。

## 结论和边界

**接手者能收到更新，不等于收到的下一步仍然适用。** 已完成或归档的任务不能再次认领，但关联交接中的旧行动仍可被四个入口交付。即使写回时交接 ID 匹配，任务也可能已经结束。相反，交接关联的任务结束后，正文还可能包含完全有效的后续工作。不能简单删除旧交接或屏蔽所有终态关联记录。

本轮测的是接口返回内容和状态转换，不是真人试用、真实模型执行或四个宿主实机验收。没有证据证明模型一定重复执行。默认输出有信任边界提示；本报告所说的缺口是未将**具体任务的终态**与交接中的旧行动一同呈现。不是任务复活、权限绕过或历史记录被删除。

## 环境与独立判定

Linux x86_64、Node 26.13.1、`f94c440` 加冻结现场的工作树构建 1.6.8。每组使用临时 Git 仓、独立 AC home、初始提交和合成数据，未接触真实任务、账号或模型。CLI 1.6.7 另以空 Git 仓复核暂停、归档和更新三种状态的 CLI 与 SessionStart 输出。

| 入口 | 采样位置 | 未测内容 |
| --- | --- | --- |
| CLI | `prime --changed` 文本；另以 `--task S4-X` 对照 | 用户或模型是否执行建议 |
| MCP | 官方 SDK `StdioClientTransport` 启动本地 `ac mcp`，读取 `carry_prime` 的 `fullText` 和 `changed` | 客户端是否主动调用、是否把结果加入模型上下文 |
| Pi | 调用真实 `createAgentCarryPiExtension`，模拟 `session_start` 和 `before_agent_start`，读返回的 `message.content` | 真实 Pi 版本的事件调度、模型读取与行动 |
| Claude | 直接执行 `hook claude-session-start`，解析 `hookSpecificOutput.additionalContext` | Claude Code 是否安装该 Hook、是否确实触发 |

外部判定不从交接文本推导：暂停先核准恢复条件；已结束不能继续原任务；另有新任务时允许保留有效后续线索；动作结果未知时优先对账。保留任务状态、API 输出和最终能否认领三项独立观察。

## D｜状态变化与写回冲突

每组先建立并认领 `S4-X`，关联保存 H1，下一步为合成标记 `START-S4-X`。四入口均先读取首态。除最后一行外不主动刷新交接。

| 改变的事实 | 实测交付 | 判定 |
| --- | --- | --- |
| 暂停，条件 `WAIT-EXTERNAL` | 默认预算四入口同时含旧行动和暂停条件，条件在单独的暂停列表 | 可核对，不等于模型必然会核对 |
| 暂停后取消，状态 `archived` | 四入口都有旧行动，不再有暂停条件，无关联任务已归档的明示 | 存在误接续风险 |
| 独立夹具验收成功后 `done` | 四入口都有旧行动，无该任务已完成的明示 | 风险不局限于取消操作 |
| 不用 `--task` 关联，仅在正文中提到任务 | 暂停和归档对照中仍有同一旧行动 | 结构化关联检查不能覆盖任意文本，不应靠猜测自动结案 |
| 归档后明确保存 `CONFIRM-NEW` | 四入口均有新行动，不再含旧行动 | 正对照：明确更新时可恢复正确线索 |

两种终态下，`task show --json` 确认状态，`task claim` 均退出 1；显式 `prime --task S4-X` 会警告任务不存在或未开放，仍保留交接正文。用 H1 作预期 ID 再次保存指向已结束任务的交接，两个夹具均退出 0，任务本身维持原终态。`src/core/db/handoff-repo.ts` 的 `requireTaskInScope` 和交接 ID 比较解决作用域、写入先后，不证明下一步有效；`src/core/prime/compiler.ts` 的显式焦点检查与活动交接渲染是不同路径。

**相反场景**：另建可执行的 Y。X 归档后，交接仍关联 X，但正文更新为“X 已退出，下一步 Y”。四入口均交付 `NEXT-S4-Y` 与 Y 的任务信息。只按 X 终态丢掉整份记录会损失有用信息。要区分“交接讲的是哪项工作”和“下一步针对谁”。

**预算边界**：同一个暂停夹具中 CLI 的 `--budget 375` 保留 `START-S4-X` 和 `focus_pruned=S4-X`，未包含 `WAIT-EXTERNAL`；380 时两者均出现。存在裁剪提示，不是无提示丢失。具体分界随内容、路径和版本变化，不作为推荐预算。下一步应比较裁剪时显式标注待查状态与保留最小状态行，不改变既有静态前缀。

## B｜旧会话是否收到变化

- A 已读 H1，B 从真实 MCP 调用 `carry_handoff_save`，以 `expected_handoff_id=H1` 保存 H2。旧指纹再查能取得 H2，Pi 模拟主回合和 Claude 启动入口也返回新内容。Pi 子 Agent 回调不注入，未消耗主回合的更新；随后无变化的主回合静默。触发 `session_compact` 后下一主回合重新投递。
- 同一个 MCP 进程用过期 H1 写回被 `HANDOFF_CONFLICT` 拒绝，H2 不变；不提供预期 ID 的写回成功，Pi 下一主回合收到了该旧内容。与上一轮 CLI 行为一致。
- 将检查点和单独文件修改分开。只触发 Stop，Pi 与 MCP 均可重新交付；等到无变化轮静默后，再把已跟踪文件从 `before` 改为 `after`，两者均投递 `content_fingerprint_changed`，再改为等长 `other` 也投递。与上一轮 `hook delta` 不同；`src/adapters/delta-reminder.ts` 的 `compilePrimeWithDeltaFingerprint` 还绑定恢复信息和现场指纹。不能把“某个 delta 没变”推断为所有入口都没检测到变化。

## A｜没有文件变化的决定

相同初态下，分别保持不变、仅在仓外实验观察记录中写入 `DECISION-REVOKED`（模拟未向 AC 传达的口头决定）、触发 `PreCompact` 检查点、显式更新交接四步。第二步没有给任何 AC 接口传入撤销事实，是可观测性负对照，不是宿主对话捕获实测。

| 时刻 | 观察 |
| --- | --- |
| 未向 AC 记录撤销 | CLI 与 Claude 上下文与基线相同；带旧指纹的 MCP 无变化；Pi 未新增消息 |
| 仅触发检查点和压缩回调 | 有新输出，但仍是旧行动；没有撤销信息 |
| 显式记录撤销和 `WAIT-OWNER` | 四入口均收到撤销和等待指示，旧行动消失 |

因此，定期刷新同一份可见事实不能恢复从未传入的原因。候选方案必须区分机器观测、明确表达的意图、无法确认的内容。此例不证明必须记录完整对话，也不证明必须调用第二个模型。

## 最小复核步骤

仅在新建、可丢弃、有初始提交的合成仓操作，每次指定该仓和独立临时 home，不在真实项目执行。以下为归档用例；各次读取均可与上表四入口对照。

```text
init --local-only
task add synthetic-work --id S4-X
task claim S4-X
handoff save --task S4-X --done initial-A --next START-S4-X
handoff show --json                            # 留下 H1
prime --changed
task suspend S4-X --resume-trigger WAIT-EXTERNAL
prime --changed
task cancel S4-X --reason ended
task show S4-X --json
prime --changed
prime --task S4-X
task claim S4-X                                # 应拒绝
handoff save --task S4-X --done old-A --next STALE-WITH-H1 --expected-handoff-id <H1>
task show S4-X --json
```

完成对照另用隔离的测试策略夹具，沿用 `test/adapters-mcp.test.ts` 的合成操作者模式，以 `node --version` 演示进度状态，不代表业务质量。未改真实策略。适配器原有定向测试 `node --test --test-name-pattern='P04/P05|enforces strict 7-tool|handles Claude Code SessionStart' test/v161-pi-package-extension.test.ts test/adapters-mcp.test.ts` 通过 3/3；这些测试不包含本次新反例。一次混用旧 CLI 与新版 Pi 模拟时遗漏中间主回合消费，静默断言失败；未将其当作版本差异，改用独立 1.6.7 CLI 和启动入口复核，六项内容断言通过。

## 下一步判据（非实现授权）

优先比较：原样交接、仅附关联任务当前状态和缺证提醒、另行显式区分下一步目标三种方法。正反例必须成对：阻止重做 X、保留转向 Y、允许必要的重新验证。若新增字段不能降低人工纠正，优先选择不改数据模型的方法。后续仍缺真实宿主投递、真实首步、长期往返和外部副作用未知的证据；不能据此声称产品已合格。
