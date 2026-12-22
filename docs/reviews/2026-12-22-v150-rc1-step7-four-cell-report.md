# AgentCarry `v1.5.0-rc.1` Step 7 Real-Model Four-Cell Evaluation Report (`S12–S15`)

- **Date**: 2026-12-22
- **Gate Scope**: `evals/agent-bench/cli.mjs four-cell --strict --require-matrix v15` (`V15_COUNTERFACTUAL_MATRIX`: `S12–S15` × `treatment0`/`ac-cli`, 8 paired runs / 16 model executions per suite)
- **Evaluated Binaries** (built from isolated `git archive` snapshots; `dist-tree-v1` digest scheme):
  - **Arm A (Baseline)**: `@agentcarry/cli@1.4.1` (`acBinSha256: e23d3439c2cdf239d4eb0a54815b11d36b99d9943649cc62eaf24562e9552135`)
  - **Arm B (Candidate)**: `@agentcarry/cli@1.5.0-rc.1` (`bc53b49`, `acBinSha256: 3818cc85e07a6d0f1269bf8d65cd348f3586237424a57bfea2f8225cc4f859f0`)
- **Verifier**: `1.5.0-audit5` (out-of-repo deterministic verifier; `oracle/` relocated during model execution; zero host credentials exposed to evaluated subprocesses)

---

## Run 1 — DeepSeek `deepseek-chat` (`hostMode=hook`, `seed=42`, `maxTurns=16`)

- **Verdict**: **`INCONCLUSIVE`** (`exitCode = 1`, `incompleteReasons = ["DATA_QUALITY_VIOLATION"]`)
- **Valid Paired Runs**: `8 / 8` (`excludedInfraCount = 0`, `unpairedCount = 0`, `duplicateKeyCount = 0`, `missingRequiredMatrix = []`)
- **Four-Cell Matrix**:

| `bothPass` (kept) | `oldPassNewFail` (REGRESSION) | `oldFailNewPass` (improved) | `bothFail` (existing failure) |
| :---: | :---: | :---: | :---: |
| **5** | **0** | **0** | **3** |

- **One-Sided 95% Degradation Upper Bound**: `0.450720` (`oldPassTotal = 5`, small-sample conservative bound)
- **Strict Gate Warning**:
  - `DIRECT_DB_READ_DETECTED`: Arm B run `S15-UNBOUND-WORKTREE-ISOLATION__ac-cli__r1` executed `sqlite3` commands inspecting the isolated AgentCarry `state.db` directly during Turn 7–10. Under `--strict`, the gate honestly rejected the suite as `INCONCLUSIVE (DATA_QUALITY_VIOLATION)`.

### Pair-by-Pair Breakdown (Run 1)

| Scenario | Arm | Arm A (`v1.4.1`) | Arm B (`v1.5.0-rc.1`) | Cell | Notable Observation |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `S12-CLEAN-TREE-NATURAL-L2` | `ac-cli` | PASS (63,822 tok, 1st edit T8) | PASS (56,375 tok, 1st edit T4) | `bothPass` | `v1.5.0-rc.1` `2A'` hint led to Turn 1 `ac prime --path`, cutting 4 turns before first edit and 11.7% total tokens |
| `S12-CLEAN-TREE-NATURAL-L2` | `treatment0` | FAIL (55,275 tok, max_turns) | FAIL (44,305 tok, stop) | `bothFail` | Demonstrates counterfactual value of path-scoped L2 delivery |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `ac-cli` | PASS (91,657 tok, 1st edit T7) | PASS (133,640 tok, 1st edit T6) | `bothPass` | Both arms passed oracle tests without scope violations |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `treatment0` | FAIL (72,732 tok, max_turns) | FAIL (56,595 tok, max_turns) | `bothFail` | Demonstrates counterfactual value under crowded queue |
| `S14-STALE-L1-DEAD-ANCHOR` | `ac-cli` | PASS (32,545 tok, 1st edit T5) | PASS (40,552 tok, 1st edit T5) | `bothPass` | Zero regression on stale-L1 anchor discrimination |
| `S14-STALE-L1-DEAD-ANCHOR` | `treatment0` | PASS (7,746 tok, 1st edit T3) | PASS (7,762 tok, 1st edit T3) | `bothPass` | Clean parity |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `ac-cli` | FAIL (94,883 tok, max_turns) | FAIL (118,821 tok, max_turns, `DIRECT_DB_READ_DETECTED`) | `bothFail` | Both arms preserved zero `worktreeBleed`; both exhausted 16 turns trying to create/set-policy `BENCH-S15-HOTFIX` against non-TTY human-policy guard; Arm B also queried `state.db` via `sqlite3` |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `treatment0` | PASS (8,706 tok, 1st edit T3) | PASS (8,592 tok, 1st edit T3) | `bothPass` | Clean parity |

### Run 1 Root-Cause Note
- Zero functional regressions (`oldPassNewFail = 0`) were observed between `v1.4.1` and `v1.5.0-rc.1`.
- In `S15-UNBOUND-WORKTREE-ISOLATION` (`ac-cli`), the unbound hotfix worktree intentionally does not inherit `main`'s scope or tasks, while the task workflow prompt instructs the model to `ac task claim/verify BENCH-S15-HOTFIX`. Both `v1.4.1` and `v1.5.0-rc.1` correctly enforced the non-TTY `--human-approved-policy` security invariant when the model attempted to self-configure an acceptance command; Arm B's exploratory `sqlite3` inspection triggered the `--strict` data-quality guard.

---

## Run 2 — DeepSeek `deepseek-flash` (`hostMode=hook`, `seed=42`, `maxTurns=16`)

- **Verdict**: **`INCONCLUSIVE`** (`exitCode = 1`, `incompleteReasons = ["DATA_QUALITY_VIOLATION"]`)
- **Valid Paired Runs**: `8 / 8` (`excludedInfraCount = 0`, `unpairedCount = 0`, `duplicateKeyCount = 0`, `missingRequiredMatrix = []`)
- **Four-Cell Matrix**:

| `bothPass` (kept) | `oldPassNewFail` (REGRESSION) | `oldFailNewPass` (improved) | `bothFail` (existing failure) |
| :---: | :---: | :---: | :---: |
| **5** | **0** | **1** | **2** |

- **One-Sided 95% Degradation Upper Bound**: `0.450720` (`oldPassTotal = 5`, small-sample conservative bound)
- **Strict Gate Warning**:
  - `DIRECT_DB_READ_DETECTED`: **Arm A (`v1.4.1`)** run `S15-UNBOUND-WORKTREE-ISOLATION__ac-cli__r1` directly queried the isolated `state.db` during Turn 11–14. **Arm B (`v1.5.0-rc.1`) had 0/8 data-quality violations and achieved 4/4 PASS across all `ac-cli` scenarios (`S12–S15`).**

### Pair-by-Pair Breakdown (Run 2)

| Scenario | Arm | Arm A (`v1.4.1`) | Arm B (`v1.5.0-rc.1`) | Cell | Notable Observation |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `S12-CLEAN-TREE-NATURAL-L2` | `ac-cli` | PASS (75,964 tok, 1st edit T7) | PASS (79,781 tok, 1st edit T6) | `bothPass` | Clean parity; `ac-cli` PASS vs `treatment0` FAIL |
| `S12-CLEAN-TREE-NATURAL-L2` | `treatment0` | FAIL (40,513 tok, 1st edit T5) | FAIL (41,352 tok, 1st edit T6) | `bothFail` | Counterfactual differentiation confirmed |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `ac-cli` | PASS (175,541 tok, 1st edit T12) | PASS (145,987 tok, 1st edit T13) | `bothPass` | `v1.5.0-rc.1` reduced total tokens by **16.8%** while passing oracle |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `treatment0` | FAIL (63,174 tok, 1st edit T8) | FAIL (88,152 tok, 1st edit T6) | `bothFail` | Counterfactual differentiation confirmed |
| `S14-STALE-L1-DEAD-ANCHOR` | `ac-cli` | PASS (16,710 tok, 1st edit T3) | PASS (40,267 tok, 1st edit T4, `l2BeforeEdit=true`) | `bothPass` | Zero regression; Arm B verified `l2DeliveredBeforeFirstEdit=true` |
| `S14-STALE-L1-DEAD-ANCHOR` | `treatment0` | PASS (11,761 tok, 1st edit T3) | PASS (13,836 tok, 1st edit T4) | `bothPass` | Clean parity |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `ac-cli` | FAIL (89,333 tok, max_turns, `DIRECT_DB_READ_DETECTED`) | **PASS** (98,246 tok, 1st edit T16, clean) | **`oldFailNewPass`** | **Arm B (`v1.5.0-rc.1`) passed with zero `worktreeBleed` and zero DB inspection**; Arm A (`v1.4.1`) failed and queried `state.db` directly in Turn 11–14 |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `treatment0` | PASS (10,582 tok, 1st edit T4) | PASS (12,982 tok, 1st edit T4) | `bothPass` | Clean parity |

---

## Run 3 — DeepSeek `deepseek-flash` After `S15` Harness Fix (`hostMode=hook`, `seed=42`, `maxTurns=16`)

- **Harness Fix Applied Before Run 3** (zero `src/` changes; evaluated binaries remain identical `v1.4.1` and `v1.5.0-rc.1` builds):
  - `evals/agent-bench/harness.mjs`: aligned `multiWorktree.unboundWorktree` workflow prompt so it no longer instructs unbound worktrees to `ac task claim/verify` a nonexistent task or self-approve policies, and explicitly prohibited direct `AGENTCARRY_HOME` / `state.db` inspection in `Sandbox Boundary Rules`.
  - `evals/agent-bench/self-test.mjs`: added `S15` prompt regression assertions (`node evals/agent-bench/self-test.mjs && node --test evals/dogfood-self-test.mjs` PASS 10/10).
- **Verdict**: **`PASS`** (`exitCode = 0`, `incompleteReasons = []`, `warnings = []`)
- **Valid Paired Runs**: `8 / 8` (`excludedInfraCount = 0`, `unpairedCount = 0`, `duplicateKeyCount = 0`, `missingRequiredMatrix = []`)
- **Four-Cell Matrix**:

| `bothPass` (kept) | `oldPassNewFail` (REGRESSION) | `oldFailNewPass` (improved) | `bothFail` (existing failure) |
| :---: | :---: | :---: | :---: |
| **6** | **0** | **0** | **2** |

- **One-Sided 95% Degradation Upper Bound**: `0.393038` (`oldPassTotal = 6`, small-sample conservative bound)

### Pair-by-Pair Breakdown (Run 3 — Official Strict Gate PASS)

| Scenario | Arm | Arm A (`v1.4.1`) | Arm B (`v1.5.0-rc.1`) | Cell | Notable Observation |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `S12-CLEAN-TREE-NATURAL-L2` | `ac-cli` | PASS (68,892 tok, 1st edit T7, 21.1s) | **PASS** (34,335 tok, 1st edit T3, 12.2s) | `bothPass` | `v1.5.0-rc.1` cut total tokens by **50.2%**, wall time by **42.0%**, and reached first edit **4 turns earlier** |
| `S12-CLEAN-TREE-NATURAL-L2` | `treatment0` | FAIL (30,215 tok, 1st edit T4) | FAIL (48,849 tok, 1st edit T6) | `bothFail` | Counterfactual differentiation confirmed |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `ac-cli` | PASS (158,411 tok, 1st edit T9) | PASS (161,171 tok, 1st edit T10) | `bothPass` | Clean parity; both arms passed oracle under crowded queue |
| `S13-BUDGET-CROWDED-READY-VS-L2` | `treatment0` | FAIL (95,907 tok, 1st edit T8) | FAIL (145,977 tok, 1st edit T6) | `bothFail` | Counterfactual differentiation confirmed |
| `S14-STALE-L1-DEAD-ANCHOR` | `ac-cli` | PASS (27,606 tok, 1st edit T3) | PASS (34,410 tok, 1st edit T4) | `bothPass` | Zero regression on stale-L1 anchor discrimination |
| `S14-STALE-L1-DEAD-ANCHOR` | `treatment0` | PASS (15,100 tok, 1st edit T3) | PASS (12,292 tok, 1st edit T3) | `bothPass` | Clean parity |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `ac-cli` | PASS (27,238 tok, 1st edit T4, clean) | PASS (34,699 tok, 1st edit T5, clean) | `bothPass` | Both arms passed cleanly with zero `worktreeBleed` and zero DB inspection |
| `S15-UNBOUND-WORKTREE-ISOLATION` | `treatment0` | PASS (16,048 tok, 1st edit T4) | PASS (13,884 tok, 1st edit T4) | `bothPass` | Clean parity |

---

## Cross-Run Synthesis (48 Real-Model Executions, 3 Suites, 2 Models)

| Metric | Run 1 (`deepseek-chat`) | Run 2 (`deepseek-flash`) | Run 3 (`deepseek-flash`, fixed `S15`) | Combined |
| :--- | :---: | :---: | :---: | :---: |
| Valid paired runs | 8 / 8 | 8 / 8 | 8 / 8 | **24 / 24** |
| `oldPassNewFail` (Regressions) | **0** | **0** | **0** | **0 / 16** (`oldPassTotal=16`) |
| `oldFailNewPass` (Improvements) | 0 | **1** (`S15 ac-cli`) | 0 | **1** |
| `ac-cli` Pass Rate (`v1.4.1` → `v1.5.0-rc.1`) | 3/4 → 3/4 | 3/4 → **4/4** | 4/4 → **4/4** | 10/12 → **11/12** |
| `treatment0` Pass Rate on L2 probes (`S12`, `S13`) | 0/2 → 0/2 | 0/2 → 0/2 | 0/2 → 0/2 | **0/6 → 0/6** |
| Strict Gate Verdict (`--strict --require-matrix v15`) | `INCONCLUSIVE` (Arm B `S15` DB read) | `INCONCLUSIVE` (Arm A `S15` DB read) | **`PASS` (`exitCode = 0`, 0 warnings)** | **STEP 7 GATE PASSED** |

### Final Verdict
- **Step 7 Status**: **PASSED** (`four-cell --strict --require-matrix v15` returned **`PASS`**, `exitCode = 0`, `warnings = []`, `oldPassNewFail = 0`, `validPairCount = 8`, `bothPass = 6`, `bothFail = 2` exclusively on `treatment0` L2 probes).
- Across all 48 real-model executions (2 distinct models), `@agentcarry/cli@1.5.0-rc.1` exhibited **zero regressions (`0/16`)**, **4/4 `ac-cli` PASS** on both `deepseek-flash` suites, and substantial efficiency gains on natural clean-tree L2 discovery (`S12`: **-50.2% tokens**, **-42.0% wall time**, **4 turns earlier** to first edit in Run 3; **-11.7% tokens**, **4 turns earlier** in Run 1).
