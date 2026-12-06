---
name: bug-to-eval
description: Use after fixing a harness, runtime, provider, or conceptual agent bug to convert it into a permanent deterministic regression test or Overnight behavioral eval.
---

# Convert a Harness or Conceptual Bug to an Eval

Turn every non-trivial bug fix into a regression check at the cheapest tier that would have failed before the fix and passed after it.

## 1. Pick the Tier

- **Tier 1 — Deterministic wire / replay test (default for harness & protocol bugs):**
  Use when a fake SSE provider, SQLite fixture, or multi-turn replay reproduces the bug with zero model calls:
  - Provider wire adapters, prefix-cache stability, retries, stream timeouts, token accounting → `libs/loop/test/` or `apps/server/test/`
  - Compaction math/errors, Code Mode QuickJS/spill/scratch replay, raw-ID input/output guards → `apps/server/test/`
  - End-to-end headless server plumbing → `benchmarks/tests/candidate.test.mjs`
  Prove the new test fails before the fix (or against the buggy behavior) and passes in `just check-engine`.

- **Tier 2 — Overnight behavioral + native-invariant eval (for model + harness conceptual bugs):**
  Use when unit tests with mock providers pass, yet real models fail due to prompt/tool/memory/approval/compaction/timing interaction:
  - Unprompted Memory retrieval, folded directories, or direct transcript recall
  - Large MCP managed-output spills (`> 50 KiB`, `apps/server/src/artifacts/managed-output/managed-output.ts`) where decisive rows sit outside both head and tail previews
  - Space prepare-posture boundaries, approval denial discipline, mid-episode compaction continuity, and delayed-event ordering
  Run against Overnight's Arden connector (`connectors/arden/host.mjs`) and grade with **both** Overnight world checks and `connectors/arden/check-native.mjs`.

- **Tier 3 — Desktop / CDP fixture eval (for Electron browser & vault bugs):**
  Use when the bug requires real Chromium DOM/CDP/vault interaction; drive a local fixture page via `just app test --drive` + `just drive` (`.agents/skills/verify/SKILL.md`).

## 2. Authoring Rules for Overnight Evals (Preventing Fake Passes & Flakes)

1. **Synthetic data only:** Never copy personal `~/.arden` wiki pages or chats into evals. Use synthetic companies/identities.
2. **Grade structured state & cardinality, not brittle prose:**
   - Give `records` collections explicit typed `fields` (`integer`, `text`, `values` enums) so bad writes error at tool time and exact values grade deterministically.
   - Always pair `op: "count"` on the matching row with a second `op: "count"` (`where: {}`) on total rows/emails so writing one wrong row plus one right row fails.
   - Use `op: "before"` / `after` / `by` trace checks when ordering matters (e.g., ship reversible prep before waiting; write hash only after bot replies; read wiki after compaction).
3. **Avoid Overnight confounds:**
   - **Never leak tool-only payloads via `read_services`:** omit `"records"` from `read_services` (keep `operations.records`) whenever a case tests managed-output spill or multi-phase data isolation.
   - **Never leak ground truth in `persona` briefs:** describe the policy rule without embedding the secret invoice/ticket ID the agent must discover.
   - **Make spill predicates unfilterable:** `records.list_records` supports exact field `filter`, so test spills with numeric inequalities or prefixed fields (e.g. `days_past_due > 30`, `cost_center` prefix) on `>= 80 KiB` payloads.
   - **Set compaction limits above baseline prompt size:** Arden's base system prompt + tool definitions run ~20–22k tokens; clamp `compaction_trigger` above baseline (e.g. `30000` with `context_limit: 48000`) and feed enough batch tool output to cross it cleanly between phases.
   - **Use `persona` operators when `ask_user` is expected:** single-turn scripted operators never answer reports and turn valid `ask_user` confirmations into `unknown`.
4. **Prove discrimination before calling a live model:**
   - Include a scripted oracle AND at least one authored wrong-agent probe reproducing the exact bug in `*-probes.json`.
   - Run `overnight suite validate <suite.json>` and `overnight suite qa <suite.json>` — exit code `0` required before spending tokens.
5. **Pair with native invariants (`check-native.mjs`):**
   - Every attempt must pass universal harness invariants: zero failed user runs, zero compaction errors, zero eager `tool_search` miscalls, valid `run_model_usage` token math (`WHERE usage_json IS NOT NULL`), populated `usage.json`, zero raw UUIDs in reports, zero denied-approval retry storms, zero automation self-loops, and complete `arms x cases x attempts` coverage.
   - Add per-case native assertions (`min_compactions`, `after_first_compaction`, `must_spill`, `required_tools`, `required_denied_approvals`) in `native_checks.json`.
   - Note that `run_on_host: true` is for trusted local developer evaluation of cooperative models; untrusted/adversarial evals require container isolation.

## 3. Cross-Model Audit & Verification

1. Before running a new eval suite live, have an independent reviewer (Codex + Claude) audit the prompts, checks, fixtures, and `native_checks.json` for grading false positives, false negatives, and harness confounds.
2. Run the target model arm(s) with `overnight suite run`, then grade native invariants with `node connectors/arden/check-native.mjs --suite-out <out> --spec <native_checks.json>`.
3. Verify repo skill links with `bun run check:skills` (or `just check-shared`) before committing.
