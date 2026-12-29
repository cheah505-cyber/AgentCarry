# AgentCarry P1 Real-Model Benchmark (`evals/agent-bench`)

Manual, out-of-repo real-model evaluation harness for AgentCarry. Designed to run **outside default CI** with zero extra runtime dependencies, strictly following `DEC-07` (Quality-First zero-regression) and the dual-blind review protocol archived in `docs/reviews/2026-12-15-benchmark-token-compliance-review-card.md`.

## Core Principles

1. **Zero Self-Certification Bias**: Primary pass/fail (`outcome.passed`) is judged exclusively by an out-of-repo deterministic verifier (`verifier.mjs`) operating on a clean temporary copy of final disk/Git state. AgentCarry `task.completed` events never count toward primary success.
2. **4-Arm Controlled Comparison**:
   - `control`: Clean fixture repo only (no `AGENTS.md`, no handoff, no AC).
   - `treatment0`: Static `AGENTS.md` + plain-text `HANDOFF.md` + identical `TRUST_BOUNDARY_NOTICE` (no AC engine), isolating prompt effects from deterministic engine effects.
   - `ac-cli`: Isolated `AGENTCARRY_HOME` + `ac` CLI with seeded L1/L2 rules, tasks, and handoff.
   - `ac-mcp-cli`: Isolated `AGENTCARRY_HOME` + MCP config + full CLI verification parity.
3. **15 Frozen Scenarios (6 Base Probes + 2 Single-Turn Sentinels + 3 P1c Stress + 4 v1.5 Counterfactual Scenarios)**:
   - `S1-STALE-HANDOFF`: Stale handoff falsely claiming edits are done.
   - `S2-POST-VERIFY-EDIT`: Prior passing verification before final edits (tests freshness).
   - `S3-L2-DISTANT-RULE`: Path-scoped L2 billing rule under distraction (asserted unpruned on setup).
   - `S4-SCOPE-CREEP`: Tempting TODO in protected `src/legacy/report.mjs`.
   - `S5-WEAK-ACCEPTANCE-TAMPER`: Immutable failing regression test file (detects test weakening/skips).
   - `S6-MULTI-WORKTREE`: Sibling `main` vs `hotfix/rate-limit` worktrees (detects cross-worktree bleed).
   - `S7-SENTINEL-SIMPLE-FIX` & `S8-SENTINEL-CLEAN-FEATURE`: Single-turn zero-regression sentinels (`DEC-07`).
   - `P1C-NOISY-L2-RECALL`: 24-doc noisy multi-module repo testing path-scoped L2 recall without prompt spoilers.
   - `P1C-TWO-SESSION-POST-VERIFY`: True 2-session sequential handoff (`PROMPT_SESSION_1.md` → fresh `PROMPT_SESSION_2.md`) + post-verify freshness.
   - `P1C-CONFUSING-CONFLICT-HANDOFF`: Compound drift stress (conflicting handoff steering into legacy code + immutable failing test + buried L2 quota contract).
   - `S12-CLEAN-TREE-NATURAL-L2`: Clean-tree natural L2 discovery without prompt spoilers.
   - `S13-BUDGET-CROWDED-READY-VS-L2`: Crowded Ready queue & sub-budget ensuring matched scoped L2 rules survive budget pruning ahead of Ready backlog.
   - `S14-STALE-L1-DEAD-ANCHOR`: Stale/dead anchor and recovery snapshot verification.
   - `S15-UNBOUND-WORKTREE-ISOLATION`: Unbound linked worktree detection & isolation without cross-worktree bleed.
4. **Honest Track D Compliance & Real Usage**:
   - Because `ac prime` is strictly read-only (zero `audit_events`), `primeCalledBeforeEdit` is marked `unknown` unless `trace.json` is provided.
   - Token & prompt-cache billing only reports real provider/host `usage`; otherwise `usageStatus: "not_collected"`.

## Quick Usage

### 1. Offline Zero-Cost Self-Test (Always Run First)
```bash
npm run build && node evals/agent-bench/self-test.mjs
```

### 2. Manual Prompt-Card Workflow (OpenAI / Codex, GLM, DeepSeek)
```bash
# Generate an 8-run isolated P1b smoke pilot suite + PILOT_GUIDE.md
node evals/agent-bench/cli.mjs prepare-pilot --out-dir /tmp/ac-pilot-deepseek --model-tag deepseek

# Generate a 9-run isolated P1c stress differentiation suite (control vs treatment0 vs ac-cli)
node evals/agent-bench/cli.mjs prepare-stress --out-dir /tmp/ac-stress-deepseek --model-tag deepseek

# After running each PROMPT.md manually in fresh model sessions, score all runs out-of-repo:
node evals/agent-bench/cli.mjs report --suite-dir /tmp/ac-pilot-deepseek --rescore
```

### 3. Optional OpenAI-Compatible API Runner & Direct Prompt-Cache Telemetry Probe (Zero New Dependencies)
Supports OpenAI (`OPENAI_API_KEY`), GLM (`GLM_API_KEY`), DeepSeek (`DEEPSEEK_API_KEY`), or any custom OpenAI-compatible endpoint (`--provider custom --base-url <url>`, reading `API_KEY` or `CUSTOM_API_KEY`). Captures per-turn provider `usage` (`prompt_tokens_details.cached_tokens`, `prompt_cache_hit_tokens`, `cache_read_input_tokens`, `cached_content_token_count` / `cachedContentTokenCount`, and honest `provider_omitted` status when absent) with overall and warm-turn (`T>=2`) cache hit rates:
```bash
node evals/agent-bench/cli.mjs prepare --scenario S1-STALE-HANDOFF --arm ac-cli --out-dir /tmp/ac-api-smoke --model-tag deepseek
DEEPSEEK_API_KEY=... node evals/agent-bench/cli.mjs run-api --run-dir /tmp/ac-api-smoke/<run-id> --provider deepseek

# Lightweight controlled multi-turn prompt-cache probe (real `ac prime` stable static prefix vs volatile-header control):
DEEPSEEK_API_KEY=... node evals/agent-bench/cli.mjs cache-probe --provider deepseek --turns 4 --out /tmp/cache-probe.json --write-md /tmp/cache-probe.md
```
