# APPROVAL-WAIT-01：R1 / R2 定向增量复核任务卡

audited_range=c84e6e79aa559afb43e927a3b6a1e19ee15205dc..53f10e41539e84a2d799ca011a31f180c874f443

**状态：已绑定修复提交，待正式复核与签收。** [评审 B 预审报告](2026-12-27-v161-approval-wait-r1-r2-precheck-review-b.md)仅记录工作区指纹预审结果。 交给首轮提出阻断项的评审 B；本次不是重做全量双盲。只回答 R1、R2 是否关闭，以及本次修复是否引入直接回归。负责人保留最终裁决权。

## 1. 锁定候选版本

在仓库根目录运行下列只读检查，以固定提交而非工作树或当前 `HEAD` 为准。任一检查失败，停止并报告 `UNVERIFIED`，不要自行调整范围。

```sh
set -eu
base=c84e6e79aa559afb43e927a3b6a1e19ee15205dc
head=53f10e41539e84a2d799ca011a31f180c874f443
card=docs/reviews/2026-12-27-v161-approval-wait-audit-card.md
cli=src/cli/commands/approval-commands.ts
suite=test/v161-approval-wait-and-policy.test.ts
cli_blob=d80523b7d739d97e80818833c5b5f6cea80ab084
suite_blob=6cb13a8d2e693c4d52ccee1bdbf099e7ebab3505
git merge-base --is-ancestor "$base" "$head"
test "$(git rev-parse "$head:$cli")" = "$cli_blob"
test "$(git rev-parse "$head:$suite")" = "$suite_blob"
test "$(git diff --name-only "$base..$head" | LC_ALL=C sort)" = "$(printf '%s\n%s\n%s' "$card" "$cli" "$suite")"
git diff --check "$base..$head"
git diff "$base..$head" -- "$cli" "$suite"
```

区间内除修复和测试外，仅包含首轮派单卡（`7da55a0`）。请核对两个 blob 与预审报告首行一致，再确认原结论是否适用于本次提交范围。预审意见不得自动转为正式 PASS。

## 2. 复核清单

依据：[首轮 B 报告](2026-12-27-v161-approval-wait-review-b.md) F1/F2、[实施卡](2026-12-26-v161-approval-wait-01-implementation-task-card.md) B3/N09、[交叉复核](2026-12-27-v161-approval-wait-cross-review.md) R1/R2。以代码和实测为准。

- **R1 · 输出脱敏**：沿 `emitWaitResult` 核对文本、JSON 和两个输出流。确认等候结果使用既有脱敏投影；JSON 仅含契约字段，不展开票据、载荷或敏感信息。核对完成、超时、拒绝、过期、错误，以及正常 `execution` 和动作哈希的保真性。区分 JSON 转义和内容脱敏。
- **R2 · 机器可读错误**：沿 `runWaitFlow` 和 `handleApprovalsCommand` 核对绑定失败、数据库读取失败、无票、作用域或哈希不符、消费证据缺失或不匹配。`--json` 运行期 exit 1 时 stdout 恰好一个可解析对象，`schemaVersion:1`、安全的 `requestId`、`waitOutcome:"error"`、`execution:null`，不披露票据详情；stderr 保留脱敏诊断。非 JSON 模式不新增 stdout；参数错误保持 exit 2。
- **直接回归**：核对 0/3/4/5 既有语义、超时不重发、只读连接生命周期、新进程凭原回执恢复且不重复执行。核对测试断言是否实际经过对应分支，不把模拟时钟当作真实等待。不要重开首轮无关建议。

## 3. 执行与交付

只读审阅。不得修改原仓、日用构建、用户配置或任务状态，不执行 `ac verify`。需要复跑时用独立临时副本、临时用户目录和状态库，副本必须来自上述 `53f10e4` 提交。在副本内运行 `npm run typecheck` 后运行 `node --test test/v161-approval-wait-and-policy.test.ts`。可用同一测试文件对照基线实现。不得输出敏感样例或本机路径。

中文简报：首行原样写出卡头 `audited_range`，注明指纹核对结果。逐项给出 **R1 / R2：已关闭、未关闭或未验证**，各附 `file:line`、实测与未覆盖项。再列直接回归和最终建议（PASS / BLOCKED / UNVERIFIED）。区分本轮实测、静态推断与引用的历史结果；没有直接回归时明确写明。
