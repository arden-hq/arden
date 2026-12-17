# Arden benchmarks

Runs Arden's real server, tools, persistence, and headless HTTP API across
GAIA2, Terminal-Bench, WildClawBench, SWE-bench Pro, LongMemEval, BrowseComp,
and DeepResearch Bench. Upstream commits and datasets are pinned in
[upstreams.json](upstreams.json).

## GAIA2-mini results

We ran Meta's unmodified `gaia2-cli` at commit `a9fd2ed` across all 160
GAIA2-mini tasks, 32 per split and 128 untimed, at pass@1. Arden, OpenClaw, and
Hermes all used `gpt-6.2-sol` at medium effort over the OpenAI API with
`claude-sonnet-4-6` as the in-container judge.

| Agent | Search | Execution | Ambiguity | Adaptability | Time | Untimed | All tasks | Calls / task | Cache hit | Estimated cost / task |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Arden** | 97% | 94% | 72% | 66% | 0% | **82.0%** | **65.6%** | 9.5 | 81.0% | $0.046 |
| OpenClaw | 94% | 97% | 72% | 53% | 6% | 78.9% | 64.4% | 9.5 | 84.5% | $0.043 |
| Hermes | 97% | 94% | 66% | 63% | 0% | 79.7% | 63.8% | 9.8 | 72.3% | $0.056 |

![GAIA2-mini pass rates](../docs/media/gaia2-pass-rates.png)

![GAIA2-mini estimated cost and token efficiency](../docs/media/gaia2-cost.png)

### Reproducing GAIA2

[adapters/gaia2.Containerfile](adapters/gaia2.Containerfile) layers Arden onto a
stock `gaia2-hermes` image without modifying Meta's runner, simulator, apps,
prompts, timers, judge, or peer connectors. Only `/opt/entrypoint.sh` changes,
via [adapters/gaia2-arden.sh](adapters/gaia2-arden.sh), which starts
[adapters/gaia2.mjs](adapters/gaia2.mjs):

- Preserves Meta's restricted `PATH` with `unset SHELL`, sets `TZ=UTC`, and runs
  `exec_command` through Meta's `libfaketime` wrapper at `/home/agent/bin/bash`.
- Reads `/tmp/faketime.rc` dynamically for Arden's `clockFile` prompt clock
  while keeping HTTPS and TLS on real time.
- Maps `terminal` to `exec_command` in Arden's temporary `dataDirectory`
  `AGENTS.md`, leaving `/home/agent/AGENTS.md` untouched.
- Supports stock `openai`, `anthropic`, `openrouter`, `openai-compat`, and
  `openai-codex` providers.

Verify any image with `$kind` set to `hermes`, `openclaw`, or `arden` against a
clean archive of the pinned ARE commit before running:

```bash
git -C "$are" archive a9fd2edccb4bc7e22fbf45c8482a5fef30a2a5a4:gaia2-cli | \
  podman run --rm -i --entrypoint "" \
    -v "$PWD/benchmarks/tests/gaia2_stock.py:/tmp/gaia2_stock.py:ro" \
    "$image" /usr/local/bin/python3 /tmp/gaia2_stock.py "$kind"
```

## Build the benchmark image

Requires Bun 1.4.4+, Node 24+, Python 3.10+, and Docker. Run from the repo root:

```bash
bun run build:libs
bun run build:server
python3 benchmarks/package.py .arden-tmp/bench/runtime.tar.gz
docker build -t arden-bench -f benchmarks/Dockerfile .arden-tmp/bench
```

Copy a profile from `benchmarks/profiles/` (`example.json`, `research.json`,
`memory.json`, `wildclaw.json`, `llama-cpp.json`, `openrouter.json`) and set the
model, limits, and `apiKeyEnv`. Credentials are read from environment variables
only, never stored in JSON. Trials run with `approvalMode: "allow"`, shared home
skills disabled, and automations off (except Memory Capture during LongMemEval
history import).

For local `llama-server` trials without Docker:

```bash
python3 benchmarks/cli.py single --profile benchmarks/profiles/local-llama.json \
  --prompt-file prompt.txt --workspace /tmp/task --output /tmp/trial --id smoke --allow-model-calls
```

## Research and memory suites

Supports `browsecomp`, `longmemeval`, and `deepresearch` (download datasets
separately from [upstreams.json](upstreams.json)):

```bash
python3 benchmarks/cli.py inspect --suite browsecomp --data /path/to/browsecomp.csv
python3 benchmarks/cli.py run --suite browsecomp --data /path/to/browsecomp.csv \
  --profile benchmarks/profiles/local-research.json --image arden-bench \
  --output benchmarks/results/browsecomp-smoke --limit 3 --repeats 1 --allow-model-calls
python3 benchmarks/cli.py report --output benchmarks/results/browsecomp-smoke
```

Use `--ids` for explicit task IDs and `--resume` to continue an unchanged run.
Each trial runs in a disposable container with a fresh `ARDEN_DIR`; generation
and upstream grading stay separate (`benchmarks/grade.py`).

## Harbor suites

Install Harbor at the pinned commit in [upstreams.json](upstreams.json):

```bash
uv venv .arden-tmp/bench/venv
uv pip install --python .arden-tmp/bench/venv/bin/python \
  'harbor @ git+https://github.com/harbor-framework/harbor@5c364a538e0af19eb58a53fdb895d7c0f974cef5'
```

### Terminal-Bench

```bash
PYTHONPATH="$PWD" .arden-tmp/bench/venv/bin/harbor run \
  --dataset terminal-bench@2.0 --agent benchmarks.adapters.harbor:Arden \
  --agent-kwarg runtime_archive="$PWD/.arden-tmp/bench/runtime.tar.gz" \
  --agent-kwarg profile_path="$PWD/benchmarks/profiles/local-code.json" \
  --extra-docker-compose benchmarks/harbor-compose.yaml \
  --jobs-dir "$PWD/benchmarks/results/terminal-bench"
```

### WildClawBench

Download `internlm/WildClawBench-Harbor`, strip CRLF from its `.sh` scripts
once, load `wildclawbench-ubuntu:v1.3`, and pass `-p "$PWD/.arden-tmp/bench/wildclaw"`
plus `--agent-kwarg transcript=openclaw` to `harbor run` above:

```bash
hf download internlm/WildClawBench-Harbor --repo-type dataset --local-dir "$PWD/.arden-tmp/bench/wildclaw"
grep -lr $'\r' --include='*.sh' .arden-tmp/bench/wildclaw | xargs perl -pi -e 's/\r$//'
python3 benchmarks/cli.py harbor-report --jobs-dir benchmarks/results/wildclaw --prices prices.json
```

### SWE-bench Pro

Prepare a task against its official instance image, run Harbor with
`--disable-verification --agent-kwarg patch=true --agent-kwarg case_id=INSTANCE_ID`,
and grade the exported `agent/arden/prediction.json` with the official
evaluator:

```bash
python3 benchmarks/swe_task.py --data /path/to/public.csv --id INSTANCE_ID \
  --image OFFICIAL_INSTANCE_IMAGE --output .arden-tmp/bench/swe-instance
```

### Export traces

Harbor trials write ATIF `logs/trajectory.json` automatically. Export traces
from any trial or Harbor jobs folder:

```bash
python3 benchmarks/cli.py export-traces --input benchmarks/results/wildclaw --output .arden-tmp/traces.jsonl --format jsonl
```

## Tests

```bash
.arden-tmp/bench/venv/bin/python -m unittest discover -s benchmarks/tests -p 'test_*.py'
node --test benchmarks/tests/*.test.mjs
```
