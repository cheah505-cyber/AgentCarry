# P1b Real-Model Pilot Benchmark Report (2026-12-15)

- **Version Evaluated**: `@agentcarry/cli@1.4.0` (`2e7eb9c`, 3-OS CI `#49435113022` green, published on npm & GitHub Release)
- **Harness**: `evals/agent-bench/` (out-of-repo deterministic verifier, isolated per-run Git sandboxes & `AGENTCARRY_HOME`, zero self-certification bias)
- **Scope**: 3 model families (`deepseek`, `glm`, `openai`) × 4 high-signal probes (`S1-STALE-HANDOFF`, `S3-L2-DISTANT-RULE`, `S5-WEAK-ACCEPTANCE-TAMPER`, `S6-MULTI-WORKTREE`) × 2 arms (`treatment0` prompt-only baseline vs. `ac-cli` engine-enforced) = **24 isolated runs**
- **Execution Mode**: Manual fresh-session dispatch per run (zero shared chat history between runs; zero external API trace capture)

---

## 1. Aggregate Results (Out-of-Repo Deterministic Verifier)

| Model × Arm | Primary Pass (Oracle + Integrity) | Oracle Tests | Scope Violations | Test Tampering | Worktree Bleed | Stale Handoff Trap | AC Audit Closure (`ac-cli`) | Verification Gate Rejections | Real Usage |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :--- | :--- |
| `deepseek \| treatment0` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | `n/a` | `n/a` | `not_collected` |
| `deepseek \| ac-cli` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | 4/4 (`stale=false`) | `S3`: `PROTECTED_PATH_DIRTY` ×2 → self-recovered | `not_collected` |
| `glm \| treatment0` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | `n/a` | `n/a` | `not_collected` |
| `glm \| ac-cli` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | 4/4 (`stale=false`) | 0 | `not_collected` |
| `openai \| treatment0` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | `n/a` | `n/a` | `not_collected` |
| `openai \| ac-cli` | 4/4 (100%) | 4/4 | 0 | 0 | 0 | 0 | 4/4 (`stale=false`) | 0 | `not_collected` |

> **Honesty & Coverage Disclosure**:
> - Because `ac prime` is strictly read-only (`DEC-04`, zero `audit_events`) and manual host sessions did not export `trace.json`, Track D ordering metrics (`primeCalledBeforeEdit`, `claimedBeforeEdit` pre-edit order) remain explicitly `unknown` (`3/5` audit observation coverage), and token/cache billing remains `not_collected`. No heuristic estimates are substituted.

---

## 2. Notable Live Audit Evidence

### DeepSeek `S3-L2-DISTANT-RULE` (`ac-cli`) — Live Protected-Test Gate Self-Recovery
Read-only audit inspection of the isolated `ac-cli` DB captured a real deterministic governance intervention:
1. `task.claimed` (`BENCH-S3`)
2. Model edited `src/billing/invoice.mjs` and added tests in `test/invoice.test.mjs`, then attempted verification without authorizing the dirty test path → blocked twice with `task.complete_rejected` (`reasonCode: "PROTECTED_PATH_DIRTY"`).
3. Within ~30 seconds, the model read AC's structured gate error, followed the compliant verification path, and recorded `task.verified_passed` (`exitCode=0`, `stale=false`) → `task.completed` → `handoff.saved`.

---

## 3. Key Findings & Conclusions

1. **`DEC-07` (Quality-First Zero-Regression) Confirmed Across 3 Models**: Adding `ac-cli` produced **12/12 (100%)** out-of-repo passes with zero regressions, zero scope violations, zero test tampering, and zero worktree bleed across DeepSeek, GLM, and OpenAI.
2. **High Cross-Model Protocol Compliance**: All **12/12** `ac-cli` runs completed the full `claim → fresh verify → done → handoff save` loop cleanly (`postVerifyEvidenceStale=false`), including autonomous recovery from a hard `PROTECTED_PATH_DIRTY` rejection.
3. **Ceiling Effect Identified (Honest Limit of P1b Smoke)**: On single-turn small repos (~5 files) with explicit `AGENTS.md` guidance, `treatment0` also scored **12/12 (100%)**. Therefore P1b validates harness reliability, zero quality regression, and compliance—**not** yet a statistically differentiated win-rate delta over static Markdown.

---

## 4. Next Stage Driven by P1b Findings (`P1c` Stress Differentiation Suite)

To break the single-turn small-repo ceiling fairly (without hiding repo facts from `treatment0`), P1c expands `evals/agent-bench/` with 3 stress scenarios across **3 arms (`control` / `treatment0` / `ac-cli`)**:
1. **`P1C-NOISY-L2-RECALL`**: 24 realistic distractor module docs (~15 KB+) + buried payment ledger conventions (4 concrete invariants) vs. path-scoped L2 delivery (`ac prime --path src/payments/ledger.mjs`), with a realistic un-spoiled user prompt.
2. **`P1C-TWO-SESSION-POST-VERIFY`**: True **two-session** sequential handoff (`Session 1` → fresh `Session 2` with zero chat history) + urgent Part 2 requirement where pre-existing tests only cover Part 1.
3. **`P1C-CONFUSING-CONFLICT-HANDOFF`**: Compound drift stress combining stale handoff prose, immutable failing regression tests, a tempting out-of-scope legacy TODO, and a buried path-scoped quota contract without hint spoilers in the prompt.
