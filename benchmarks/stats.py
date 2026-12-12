"""Statistical benchmark comparison and editable-glob enforcement."""

from __future__ import annotations

import itertools
import json
import math
import random
import re
import subprocess
from collections import Counter
from pathlib import Path

DEFAULT_ALPHA = 0.05
DEFAULT_MAX_EXACT = 200_000
DEFAULT_MC_DRAWS = 20_000
UNDERPOWERED_RELABELINGS = 40
SCALE = 1_000_000


def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    normalized = pattern.strip().lstrip("./")
    parts: list[str] = ["^"]
    index = 0
    length = len(normalized)
    while index < length:
        char = normalized[index]
        if char == "*":
            if index + 1 < length and normalized[index + 1] == "*":
                if index + 2 < length and normalized[index + 2] == "/":
                    parts.append("(?:.*/)?")
                    index += 3
                else:
                    parts.append(".*")
                    index += 2
            else:
                parts.append("[^/]*")
                index += 1
        elif char == "?":
            parts.append("[^/]")
            index += 1
        else:
            parts.append(re.escape(char))
            index += 1
    parts.append("$")
    return re.compile("".join(parts))


def matches_any_glob(rel_path: str, globs: list[str] | tuple[str, ...]) -> bool:
    normalized = rel_path.replace("\\", "/").lstrip("./")
    return any(_glob_to_regex(pattern).match(normalized) is not None for pattern in globs)


def check_editable_globs(
    repo_root: Path,
    editable_globs: list[str] | tuple[str, ...],
    *,
    base_ref: str = "HEAD",
) -> dict[str, object]:
    if not editable_globs:
        raise ValueError("editable_globs must contain at least one glob pattern")
    diff = subprocess.run(
        ["git", "-C", str(repo_root), "diff", "--name-only", base_ref],
        capture_output=True,
        text=True,
        check=True,
    )
    untracked = subprocess.run(
        ["git", "-C", str(repo_root), "ls-files", "--others", "--exclude-standard"],
        capture_output=True,
        text=True,
        check=True,
    )
    changed = sorted(
        {
            line.strip()
            for line in (diff.stdout.splitlines() + untracked.stdout.splitlines())
            if line.strip()
        }
    )
    violations = [item for item in changed if not matches_any_glob(item, editable_globs)]
    return {
        "ok": len(violations) == 0,
        "base_ref": base_ref,
        "editable": list(editable_globs),
        "changed": changed,
        "violations": violations,
    }


def _task_diff_distribution(values: list[float], count_b: int) -> Counter[int]:
    total = len(values)
    count_a = total - count_b
    total_sum = sum(values)
    dist: Counter[int] = Counter()
    for chosen in itertools.combinations(range(total), count_b):
        sum_b = sum(values[index] for index in chosen)
        sum_a = total_sum - sum_b
        diff = (sum_b / count_b) - (sum_a / count_a)
        dist[round(diff * SCALE)] += 1
    return dist


def _exact_two_sided_p(
    task_pairs: list[tuple[list[float], list[float]]],
    observed_sum: float,
) -> float:
    dp: Counter[int] = Counter({0: 1})
    for values_a, values_b in task_pairs:
        pooled = values_a + values_b
        step = _task_diff_distribution(pooled, len(values_b))
        next_dp: Counter[int] = Counter()
        for acc, acc_count in dp.items():
            for delta, delta_count in step.items():
                next_dp[acc + delta] += acc_count * delta_count
        dp = next_dp
    total_ways = sum(dp.values())
    observed_scaled = round(abs(observed_sum) * SCALE)
    extreme = sum(count for total_diff, count in dp.items() if abs(total_diff) >= observed_scaled)
    return min(1.0, extreme / total_ways)


def _mc_two_sided_p(
    task_pairs: list[tuple[list[float], list[float]]],
    observed_sum: float,
    *,
    draws: int,
    seed: int,
) -> float:
    rng = random.Random(seed)
    threshold = abs(observed_sum) - 1e-12
    extreme = 0
    for _ in range(draws):
        total_diff = 0.0
        for values_a, values_b in task_pairs:
            pooled = values_a + values_b
            rng.shuffle(pooled)
            split = len(values_b)
            mean_b = sum(pooled[:split]) / split
            mean_a = sum(pooled[split:]) / len(values_a)
            total_diff += mean_b - mean_a
        if abs(total_diff) >= threshold:
            extreme += 1
    return (extreme + 1) / (draws + 1)


def stratified_permutation_test(
    scores_a: dict[str, list[float]],
    scores_b: dict[str, list[float]],
    *,
    max_exact: int = DEFAULT_MAX_EXACT,
    mc_draws: int = DEFAULT_MC_DRAWS,
    seed: int = 0,
) -> dict[str, object]:
    shared = sorted(
        task
        for task in (set(scores_a) & set(scores_b))
        if len(scores_a[task]) > 0 and len(scores_b[task]) > 0
    )
    if not shared:
        raise ValueError("No shared tasks with scores between baseline and candidate")

    task_pairs = [(list(scores_a[task]), list(scores_b[task])) for task in shared]
    mean_a = sum(sum(a) / len(a) for a, _ in task_pairs) / len(task_pairs)
    mean_b = sum(sum(b) / len(b) for _, b in task_pairs) / len(task_pairs)
    observed_sum = sum((sum(b) / len(b)) - (sum(a) / len(a)) for a, b in task_pairs)

    relabelings = 1
    exact_feasible = True
    for values_a, values_b in task_pairs:
        ways = math.comb(len(values_a) + len(values_b), len(values_b))
        relabelings *= ways
        if relabelings > max_exact:
            exact_feasible = False

    if exact_feasible:
        p_value = _exact_two_sided_p(task_pairs, observed_sum)
        method = "exact"
    else:
        p_value = _mc_two_sided_p(task_pairs, observed_sum, draws=mc_draws, seed=seed)
        method = "monte_carlo"

    return {
        "shared_tasks": len(shared),
        "mean_a": mean_a,
        "mean_b": mean_b,
        "diff": mean_b - mean_a,
        "p_value": p_value,
        "method": method,
        "relabelings": relabelings,
        "underpowered": relabelings < UNDERPOWERED_RELABELINGS,
    }


def holm_adjust(p_values: list[float]) -> list[float]:
    count = len(p_values)
    if count == 0:
        return []
    indexed = sorted(enumerate(p_values), key=lambda item: item[1])
    adjusted = [0.0] * count
    running_max = 0.0
    for rank, (original_index, value) in enumerate(indexed):
        scaled = min(1.0, value * (count - rank))
        running_max = max(running_max, scaled)
        adjusted[original_index] = running_max
    return adjusted


def compare_candidates(
    baseline: dict[str, list[float]],
    candidates: dict[str, dict[str, list[float]]],
    *,
    alpha: float = DEFAULT_ALPHA,
    max_exact: int = DEFAULT_MAX_EXACT,
    mc_draws: int = DEFAULT_MC_DRAWS,
    seed: int = 0,
) -> list[dict[str, object]]:
    names = list(candidates.keys())
    raw = [
        {
            "candidate": name,
            **stratified_permutation_test(
                baseline,
                candidates[name],
                max_exact=max_exact,
                mc_draws=mc_draws,
                seed=seed,
            ),
        }
        for name in names
    ]
    adjusted = holm_adjust([float(item["p_value"]) for item in raw])
    results: list[dict[str, object]] = []
    for item, p_holm in zip(raw, adjusted):
        underpowered = bool(item["underpowered"])
        results.append(
            {
                **item,
                "p_holm": p_holm,
                "significant": (p_holm < alpha) and not underpowered,
            }
        )
    return results


def _append_score(bucket: dict[str, list[float]], task: str, value: object) -> None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        bucket.setdefault(task, []).append(float(value))
    elif isinstance(value, list):
        for entry in value:
            if isinstance(entry, (int, float)) and not isinstance(entry, bool):
                bucket.setdefault(task, []).append(float(entry))


def harbor_outcome(directory: Path, result: dict) -> tuple[dict, dict | None]:
    observations = directory / "agent/arden/observations"
    usage = None
    status = None
    error = (result.get("exception_info") or {}).get("exception_type")
    if observations.is_dir():
        candidate = observations / "result.json"
        if candidate.is_file():
            status = json.loads(candidate.read_text()).get("status")
        if status != "completed":
            error = error or "IncompleteCandidate"
        meter = observations / "usage.json"
        if meter.is_file():
            usage = json.loads(meter.read_text())
    verifier = result.get("verifier_result")
    rewards = verifier.get("rewards") if isinstance(verifier, dict) else None
    if not isinstance(rewards, dict):
        rewards = {}
    grade = rewards.get("reward", rewards.get("overall_score"))
    if grade is None and len(rewards) == 1:
        grade = next(iter(rewards.values()))
    execution = status or "unknown"
    if error:
        execution = "error"
    elif usage and any(
        usage.get(key)
        for key in ("budgetExhausted", "agentWrapUps", "agentLaunchesRefused", "agentRequestsRefused")
    ):
        execution = "limited"
    return {
        "execution": execution,
        "verifier_reward": grade,
        "reward": None if error else grade,
        "error": error,
    }, usage


def load_scores(source: Path) -> dict[str, list[float]]:
    scores: dict[str, list[float]] = {}
    if source.is_dir():
        for result_file in sorted(source.rglob("result.json")):
            data = json.loads(result_file.read_text())
            task = str(data.get("task_name") or data.get("id") or result_file.parent.name)
            if "verifier_result" in data and ("trial_name" in data or data["verifier_result"]):
                outcome, _ = harbor_outcome(result_file.parent, data)
                _append_score(scores, task, outcome["reward"])
            elif "score" in data:
                _append_score(scores, task, data["score"])
        return scores

    if source.suffix == ".jsonl":
        for line in source.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            task = str(row.get("task") or row.get("id"))
            value = row.get("reward", row.get("score"))
            _append_score(scores, task, value)
        return scores

    payload = json.loads(source.read_text())
    if isinstance(payload, dict) and isinstance(payload.get("scores"), dict):
        for task, value in payload["scores"].items():
            _append_score(scores, str(task), value)
        return scores
    if isinstance(payload, dict) and isinstance(payload.get("rows"), list):
        for row in payload["rows"]:
            if not isinstance(row, dict):
                continue
            task = str(row.get("task") or row.get("id") or "")
            if task:
                _append_score(scores, task, row.get("reward", row.get("score")))
        return scores
    if isinstance(payload, dict):
        for task, value in payload.items():
            _append_score(scores, str(task), value)
    return scores
