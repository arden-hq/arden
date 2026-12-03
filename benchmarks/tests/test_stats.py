import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from benchmarks.stats import (
    check_editable_globs,
    compare_candidates,
    holm_adjust,
    load_scores,
    matches_any_glob,
    stratified_permutation_test,
)


class BenchmarkStatsTests(unittest.TestCase):
    def test_exact_stratified_permutation_detects_clear_improvement(self):
        baseline = {f"t{i}": [0.0, 0.0] for i in range(6)}
        candidate = {f"t{i}": [1.0, 1.0] for i in range(6)}
        result = stratified_permutation_test(baseline, candidate)
        self.assertEqual(result["method"], "exact")
        self.assertEqual(result["shared_tasks"], 6)
        self.assertAlmostEqual(result["diff"], 1.0)
        self.assertLess(result["p_value"], 0.01)
        self.assertFalse(result["underpowered"])

    def test_monte_carlo_fallback_is_deterministic(self):
        baseline = {f"t{i}": [0.1, 0.2, 0.15] for i in range(10)}
        candidate = {f"t{i}": [0.8, 0.9, 0.85] for i in range(10)}
        first = stratified_permutation_test(baseline, candidate, max_exact=100, mc_draws=500, seed=42)
        second = stratified_permutation_test(baseline, candidate, max_exact=100, mc_draws=500, seed=42)
        self.assertEqual(first["method"], "monte_carlo")
        self.assertEqual(first["p_value"], second["p_value"])
        self.assertLess(first["p_value"], 0.01)

    def test_underpowered_flag_on_tiny_sample(self):
        result = stratified_permutation_test({"t1": [0.0], "t2": [0.0]}, {"t1": [1.0], "t2": [1.0]})
        self.assertTrue(result["underpowered"])

    def test_holm_adjust_preserves_order_and_monotonicity(self):
        adjusted = holm_adjust([0.04, 0.01, 0.03, 0.2])
        self.assertAlmostEqual(adjusted[1], 0.04)
        self.assertAlmostEqual(adjusted[2], 0.09)
        self.assertAlmostEqual(adjusted[0], 0.09)
        self.assertAlmostEqual(adjusted[3], 0.2)

    def test_compare_candidates_applies_holm_correction(self):
        baseline = {f"t{i}": [0.0, 0.0] for i in range(6)}
        strong = {f"t{i}": [1.0, 1.0] for i in range(6)}
        flat = {f"t{i}": [0.0, 0.0] for i in range(6)}
        rows = compare_candidates(baseline, {"strong": strong, "flat": flat})
        by_name = {row["candidate"]: row for row in rows}
        self.assertTrue(by_name["strong"]["significant"])
        self.assertFalse(by_name["flat"]["significant"])
        self.assertGreaterEqual(by_name["strong"]["p_holm"], by_name["strong"]["p_value"])

    def test_load_scores_supports_harbor_json_and_jsonl(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            harbor_json = root / "report.json"
            harbor_json.write_text(
                json.dumps(
                    {
                        "rows": [
                            {"task": "a", "reward": 1.0},
                            {"task": "a", "reward": 0.5},
                            {"task": "b", "reward": 0.0},
                        ]
                    }
                )
            )
            self.assertEqual(load_scores(harbor_json), {"a": [1.0, 0.5], "b": [0.0]})

            jsonl = root / "scores.jsonl"
            jsonl.write_text('{"id":"x","score":0.75}\n{"id":"y","score":0.25}\n')
            self.assertEqual(load_scores(jsonl), {"x": [0.75], "y": [0.25]})

    def test_editable_glob_guard_catches_grader_tampering(self):
        self.assertTrue(matches_any_glob("libs/loop/src/agent/run.ts", ["libs/loop/**"]))
        self.assertFalse(matches_any_glob("benchmarks/grade.py", ["libs/loop/**"]))
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@e.st"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "Test"], check=True)
            (repo / "src").mkdir()
            (repo / "src/a.py").write_text("x = 1\n")
            (repo / "grade.py").write_text("score = 1\n")
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)

            (repo / "src/a.py").write_text("x = 2\n")
            ok_verdict = check_editable_globs(repo, ["src/**"])
            self.assertTrue(ok_verdict["ok"])
            self.assertEqual(ok_verdict["violations"], [])

            (repo / "grade.py").write_text("score = 999\n")
            bad_verdict = check_editable_globs(repo, ["src/**"])
            self.assertFalse(bad_verdict["ok"])
            self.assertEqual(bad_verdict["violations"], ["grade.py"])


if __name__ == "__main__":
    unittest.main()
