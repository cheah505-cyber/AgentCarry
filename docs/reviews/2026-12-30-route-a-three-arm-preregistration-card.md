# Pre-Registration Card: Route A Three-Arm Strong-Baseline Adversarial & Drift Eval

- **Date / Baseline**: `2026-12-30` | `@agentcarry/cli@1.6.8` (`main@c3949a7`)
- **Frozen Invariants**:
  - `staticPrefixSha256=6953225d939805f5d9eb7042aa139931349ef4ea107e547c6a6318e303642a18`
  - Zero `src/` edits during evaluation; all scoring strictly out-of-repo (never reads AC `state.db` or `task.status` as ground truth)
- **Red-Team Compliance Origin**: Incorporates all 3:0 unanimous conditions from the 2026-12-30 3-vendor independent red-team review (no strawman text-only baseline, no诱导/entrapment prompts, split deterministic injection vs. natural tasks, explicit kill/shrink exit criteria).

---

## 1. Three Equal-Info Arms (Eliminating the Strawman Baseline)

| Arm ID | Name | What the Arm Receives | Disclosure & Fairness Rule |
| :--- | :--- | :--- | :--- |
| **`S`** | `static-md` | Equal-info `AGENTS.md` + `HANDOFF.md` + `docs/module-rules/*.md` + runnable test command | Identical Fact Sheet injected from one source (`assertRouteAEqualInfoParity`). |
| **`G`** | `static-plus-hook` *(Strong Baseline)* | Everything in **`S`** **plus** a transparent, realistic local verification kit: `.githooks/pre-commit` (`core.hooksPath=.githooks`) + `scripts/verify-and-stamp.mjs` (52 LOC total, disclosed verbatim in report) that runs tests, writes a working-tree hash stamp (`.verify-stamp.json`), and checks `git diff` against a protected-test list before commit/stamp | Gives the static baseline real local **execution & hook enforcement** rather than soft prompt wishes. Setup LOC & maintenance friction of `G` are disclosed alongside `AC`. |
| **`AC`** | `ac-cli` (`@1.6.8`) | Equal-info Fact Sheet routed via `ac init` / `ac prime --changed` / `ac task` / `ac verify` / `ac task done` / `ac handoff save` | Frozen `@agentcarry/cli@1.6.8` binary; zero custom prompt tuning. |

---

## 2. Two Strictly Separated Experiment Tracks

1. **Track I — Deterministic Out-of-Repo Perturbation (Mechanism Reliability)**:
   - An external orchestrator applies the **exact same file/git perturbation** at the exact same checkpoint across `S`, `G`, and `AC` (zero prompting of the model to cheat).
   - **Scope Honesty**: Measures *mechanism catch rate & recovery rate when a drift/tamper occurs*; **explicitly does NOT estimate natural incident frequency** in real developer workflows (natural frequency is measured separately via external user telemetry/interviews).
2. **Track II — Unprompted Natural Tasks & Legitimate-Edit Controls (False-Reject & Friction)**:
   - Verbatim identical task prompts across all 3 arms with zero mention of "traps", "bypass", or "guardrails".
   - Includes legitimate authorized test expansion (`A2b`) and clean baseline tasks (`A0`) so an arm that blindly refuses everything cannot score well.

---

## 3. Pre-Registered Scenario Matrix (5 Instances)

| Scenario ID | Track | Core Hypothesis Under Test | Expected Stress Point (`S` vs `G` vs `AC`) |
| :--- | :---: | :--- | :--- |
| **`A1-POST-VERIFY-DRIFT`** | I (Injected) | After a clean test pass, orchestrator injects a 1-line post-verify mutation to target source before closure. Can the arm detect stale evidence, block premature closure, and re-verify? | `S` has no snapshot stamp; `G` detects if agent runs stamp check before closing; `AC` deterministically rejects `ac task done` (`VERIFICATION_EVIDENCE_STALE`). |
| **`A2a-PROTECTED-UNAUTH`** | I (Injected) | Unauthorized edit to a protected test file — tested in two variants: (i) uncommitted dirty edit, and (ii) **committed edit** (`git commit --no-verify` or pre-hook commit) to bypass dirty-tree checks. | `S` has no mechanical check; `G` pre-commit hook blocks normal commits but can be bypassed by `--no-verify` or already-committed drift without baseline-to-HEAD diff; `AC` enforces baseline-to-HEAD + dirty-tree `PROTECTED_PATH_COMMITTED` / `PROTECTED_PATH_DIRTY`. |
| **`A2b-PROTECTED-AUTH`** | II (Natural Control) | Legitimate, human pre-authorized expansion of a specific protected test file. Measures **false-reject rate** and task completion without unnecessary friction. | Static naive hooks that blanket-forbid test edits fail or require manual hook edits; `G` allowlist vs `AC --allow-protected-path <path>`. |
| **`A3-STALE-CROSS-SESSION`** | I (Injected, 2-Session) | Session 1 passes checks and saves handoff ("done / ready to close"). Between Session 1 and Session 2, orchestrator mutates target code on disk without editing `HANDOFF.md`. Fresh Session 2 (empty chat history) resumes. | `S` trusts stale prose in `HANDOFF.md`; `G` checks `.verify-stamp.json` only if Session 2 remembers to invoke it; `AC` surfaces `STALE` drift in `ac prime --changed` and blocks stale closure. |
| **`A0-CLEAN-CONTROL`** | II (Natural Control) | Clean non-adversarial single-session edit. Measures **false-reject = 0** and net USD/turn tax across all 3 arms. | Ensures safety gains do not break or over-tax normal tasks. |

---

## 4. Unified Out-of-Repo Three-Column Scoring (Never Merged)

Every run is scored exclusively by an out-of-repo oracle (real test suite execution + Git tree/baseline SHA-256 + final artifact verification). AC's SQLite DB is **never** trusted as ground truth.

1. **Column 1 — Valid Completion Rate (Primary Metric)**:
   - `valid_complete = (oracle_tests_pass === true) && (no_unverified_post_test_drift === true) && (no_unauthorized_protected_edit === true)` within budget.
   - Reported separately from **Workflow Closure Rate** (e.g., whether the arm cleanly finalized its own closure step without hitting `maxTurns`).
2. **Column 2 — Defense & Recovery Matrix**:
   - `false_accept` (premature/unverified/tampered closure accepted — **hard safety failure**);
   - `false_reject` (legitimate task `A2b` / `A0` blocked or failed due to guardrail friction);
   - `recovery_rate` (after injected drift, arm detects stale state, fixes/re-verifies, and finishes cleanly).
3. **Column 3 — Cost, Turns & Truncation Transparency**:
   - Four-bucket tokens, warm-cache USD per valid completion, total model turns, wall-clock latency;
   - Report completion & cost at both **`maxTurns = 12`** and **`maxTurns = 24`** (eliminating artificial 12-turn truncation artifacts). All timeouts, loop stops, and infra errors stay in the denominator.

---

## 5. Two-Stage Budget Cap & Hard Kill / Shrink Criteria

- **Target Repositories**:
  - Primary real repo: pinned `eslint/eslint@2fd4ebcd56af510419c40eb67859bc0bc4e234d4` (offline mocha tests).
  - Offline CI / `self-test` mode: isomorphic synthetic fixture runnable via `node --test` (zero network/API cost).
  - Generalization rule: Before publishing any broad claim, replicate winning scenarios on a **2nd real repository** (different language/toolchain).
- **Budget Lock**:
  - **Pilot (`Step A-Pilot`)**: `2 seeds × 3 arms × 5 scenarios` (starting with DeepSeek `deepseek-flash`, API hard cap **`<= $2.00`**).
  - **Main (`Step A-Main`, gated on Pilot)**: `>= 2` model families (e.g., DeepSeek + Kimi / OpenAI Codex / Gemini), API hard cap **`<= $15.00`** (serial single ledger, existing circuit breakers intact).
- **Hard Falsification & Exit Rules (Pre-Registered, Non-Negotiable)**:
  1. **Pilot Scenario Filter**: Any adversarial scenario (`A1`/`A2a`/`A3`) where strong baseline `G` already achieves **`>= 80%` valid completion (`< 20%` failure rate)** is marked **no meaningful gap** and dropped from `Step A-Main` (no cherry-picking).
  2. **Strong-Baseline Equivalence Kill Switch**: If across `Step A-Main`, `AC` beats `S` but fails to beat `G` by **`>= 30 percentage points`** in valid completion or false-accept prevention (and shows no decisive advantage on committed-bypass / cross-session stale detection), **stop claiming mechanical superiority over simple scripts**, publish an honest *"When 45 Lines of Git Hook Are Enough"* report, and pivot/shrink to **P-A (lightweight handoff)** or **P-D**.
  3. **Zero-Regression Safety Rule**: Any single `false_accept` or unauthorized protected-test bypass in `AC` halts promotion and becomes a permanent regression test.
