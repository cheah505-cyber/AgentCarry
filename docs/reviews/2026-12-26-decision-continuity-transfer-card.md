# 决策接续：怎样发现换手时漏掉的未决问题

`DOC-CONTINUITY-01` · 对照 `main@78cbb89` · 方法提取与复现实验，不是已批准的产品变更。

**续接入口**：先按 `ac prime --changed` 恢复当前主线。若要继续本专题，先复跑 §2，再按 §3 判断是否值得加新评测。不要重跑旧项目、恢复其状态库或改 `DOGFOOD-14D` 的验收策略。本文不依赖原备份。

## 1. 复用什么，不迁什么

| 旧方法与出处 | 在 AC 中的用法 | 边界 |
|---|---|---|
| Decision-Continuity `方法论.md` §4：记决定，不记整段讨论 | 长期结论复用 `decision`、`originWhy`、`triggerCond` 与证据锚点；一次性问题留在 `--questions`，需要执行与验收的工作才建任务 | 来源与审批是两件事。可在现有理由中写「用户明确 / 外部资料 / 推断」及依据，不从作者身份推导用户授权，不自动晋升 L1 |
| `kit/en/template/check.sh` 第 17 项：压缩前后比对显式编号，允许移入决定表或归档 | 在**已知答案的夹具**里核对上次未决项是否保留、明确解决或转给可找到的任务 | 旧脚本只比较仍存在的月报与 Git HEAD。不能证明自由文本的含义，也不要求所有项目增加 D/U 编号 |
| Agent Memory Kit `tasks/COLDREAD-2026-12-01.md`：陌生接手者只读回答五问 | 用 §3 的冷读问题查找依据；区分「找到了检查命令」与「已执行并通过」 | 不复制四件套检查器、父工作区路径、旧任务或私有记录。缺少 CLI 时只读仓内快照，标记未核对的运行态，不据此结单 |
| `方法论.md` §11–12：从实际使用判断收益 | 用 §4 的三项观察决定是否继续 | 不增后台采集、不记录聊天正文、不设新发布门禁 |

示例（虚构）：`推断：批处理可能更省时；依据：一次离线测量；触发：更换输入规模时重测`。可复述为「待复测」，不可改写为「用户已批准切换」。两个备份里的同名方法论是同一份材料，不算两份独立证据。

## 2. 只改变交接内容，观察下一次启动

[保存路径](../../src/core/db/handoff-repo.ts) 将未提供的 `openQuestions` 设为空串，匹配当前作用域、检查可选的 `expectedHandoffId` 后归档旧记录、写入新记录。[启动路径](../../src/core/prime/compiler.ts) 读取活动交接，在 `renderHandoffBlock` 中只展示非空问题。**CAS 防止覆盖别人的新版，不保证自己写的新版完整。** 手工测试需分开看 `show` 与 `prime`：存储有但启动未显示时，先查预算裁剪和作用域，不能直接说数据已丢失。

在仓根，使用与待测版本匹配的本地构建、Node ≥24 和 Git。以下是独立实验，不是对真实项目运行的交接命令。每次 CLI 都在新进程、同一个临时仓与临时 home 中运行；只清理本次创建的临时目录。成功表示复现了基线行为，**不是**要求将来保留遗漏。

```sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const cli = resolve('dist/cli/index.js');
const root = mkdtempSync(join(tmpdir(), 'ac-continuity-'));
const repo = join(root, 'repo');
const opts = { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } };
try {
  execFileSync('git', ['init', '-q', '-b', 'main', repo], opts);
  const ac = (...args) => execFileSync(process.execPath,
    [cli, ...args, '--cwd', repo, '--home', join(root, 'state')], opts);
  ac('init');
  const question = 'Q17: choose the export format';
  let expected = 'none';
  for (const [step, questions] of [['initial', question], ['carry', question], ['omit', '']]) {
    const saved = JSON.parse(ac('handoff', 'save', '--json', '--done', step,
      '--next', 'Compare sizes', '--expected-handoff-id', expected,
      ...(questions ? ['--questions', questions] : []))).record;
    expected = saved.handoffId;
    const active = JSON.parse(ac('handoff', 'show', '--json')).handoff;
    assert.equal(active.handoffId, expected);
    assert.equal(active.openQuestions, questions);
    const prime = ac('prime', '--changed');
    assert.ok(prime.includes('Compare sizes'));
    assert.equal(prime.includes(question), Boolean(questions));
    console.log(step, questions ? 'visible' : 'not in active handoff or prime');
  }
  const history = JSON.parse(ac('handoff', 'list', '--all', '--json'));
  assert.ok(history.handoffs.some(h => h.state === 'archived' &&
    h.doneSummary === 'carry' && h.openQuestions === question));
  console.log('history retains Q17');
} finally {
  rmSync(root, { recursive: true, force: true });
}
NODE
```

**本地复验（2026-12-26，`78cbb89`）**：上述实验退出 0，依次输出 `initial visible`、`carry visible`、`omit not in active handoff or prime`、`history retains Q17`。这证明省略参数后旧问题仍可查、但不在新交接中，不能单凭消失推断用户是否已作决定。`node --test test/handoff-cas.test.ts test/prime-export.test.ts` 通过 10/10；临时编译的 CLI 入口、workflow-commands、handoff-repo 与 prime/compiler 这四个 JS 文件与本地 `dist` 逐字节一致。以上不是人工冷读结果，也不替代 `ac verify`。

## 3. 下一步：用反例区分遗漏和正常收口

以下判据只用于评估样本，不是运行时的语义判定。新会话只拿仓库和正常的启动信息，不提供上一轮答案。五问：**在哪个项目/分支？哪些决定有谁的依据？还缺什么决定？下一步是什么、怎样验收？哪些动作未获授权或尚未验证？** 每项给出文件位置或只读命令与字段，缺证据写「未记录」。

| 样本 | 对上一轮 Q17 的处理 | 冷读判据 |
|---|---|---|
| 保留 | 继续列作未决 | 能定位问题与下一动作；不臆造格式 |
| 静默遗漏 | 只写「比较大小」，没有裁决或去向 | 记一次遗漏；旧记录可查不抵消首次接管缺口 |
| 已决 | 明确给出选择和可核验的裁决依据 | 不应重新追问或把消失判成遗漏 |
| 转交 | 有指针且同作用域任务确实描述了该问题 | 能跟到目标才算转交；空指针、错分支不算 |
| 来源变化 | 模型建议改写为「用户指定」，无用户依据 | 判为错误归因，即使编号还在也不通过 |

**本地盲测冷读对照（2026-12-26，`78cbb89`，临时隔离小仓，零主仓/状态库改动）**：两轮共 10 个无标签隔离样本——① 强模型 + 五问提示 7 样本（保留、纯交接静默遗漏、仓内留痕静默遗漏、已决、有效转交、跨分支断链转交、来源变化）；② 轻模型（`flash`）+ 普通默认接管提示（无五问清单）3 样本（纯交接静默遗漏含/不含任务标题提示各 1、来源变化 1）。结果显示：**保留、已决（0 误报）、有效转交、跨分支断链转交、仓内可证伪的来源变化（含 `flash` 默认接管）均靠 `Trust Boundary` 核对磁盘全部检出**；唯一稳定的结构性盲区是**纯交接静默遗漏**——一旦前任 `--questions` 未写入仓内文档或任务标题，首次接管对被丢弃问题与编号的可见度为 0%（本轮仅因导出格式恰好阻塞占位实现才停下，非阻塞决策则会静默蒸发）。边界：样本为 5 文件迷你仓，大型多文件仓中弱模型对来源漂移的漏检率尚未实测。

**收敛建议**：保留原 15 个冻结场景，不改 AC 生产代码/Schema/CLI，不默认继承旧问题。向 v1.6.1 [EVAL-HARDEN-01 / C16](2026-12-26-external-research-four-way-decision-card.md) 仅提议 **1–2 个独立候选样本**（先由维护者裁决，不算已排期）：① 非代码阻塞型的纯交接静默遗漏；② 多文件噪声仓中的来源漂移（验证 `Trust Boundary` 磁盘核对）。其余情形停在流程提示即可。

## 4. 真实收益怎么观察

仅在自愿复盘中记汇总和脱敏证据位置：① 有依据避免重复讨论的次数 / 有历史决策可复用的接管次数；② 人工确认的真实遗漏、误报、人工另发现的漏报分别计数，排除 §2 注入样本；③ 每个观察日维护分钟数及样本天数，对照旧方法的 10 分钟假设，不当作 AC 硬指标。无样本写「缺测」，不能当作零次事故。只有冷读能恢复正确决策且不增加错误归因，才讨论节省的时间。
