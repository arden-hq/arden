import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters.trace import SCHEMA_VERSION, export_traces, from_observations  # noqa: E402


def _record(sequence, **envelope):
    return {
        "sequence": sequence,
        "message_id": f"m{sequence}",
        "role": envelope["role"],
        "created_at": f"2026-12-02T10:00:0{sequence}Z",
        "envelope": {"message_id": f"m{sequence}", **envelope},
    }


def _archive(session_id, records, **snapshot):
    return {
        "format": "arden.session.archive",
        "version": 1,
        "snapshot": {"session_id": session_id, **snapshot},
        "transcript": {"through_sequence": len(records) - 1, "records": records},
    }


class TraceExport(unittest.TestCase):
    def test_from_observations_maps_steps_tools_subagents_and_usage(self):
        main_archive = _archive(
            "sess-main",
            [
                _record(0, role="user", content="Check status"),
                _record(
                    1,
                    role="assistant",
                    content="Checking.",
                    reasoning_content="Need to inspect files first.",
                    tool_calls=[
                        {
                            "id": "call-1",
                            "type": "function",
                            "function": {"name": "spawn_agent", "arguments": '{"task": "inspect"}'},
                        }
                    ],
                ),
                _record(
                    2,
                    role="tool",
                    tool_call_id="call-1",
                    async_tool_launch={"call_id": "call-1"},
                    content="This is still running in the background.",
                ),
                _record(3, role="tool", tool_call_id="call-1", content="all clean"),
                _record(4, role="assistant", content="stale", superseded=True),
                _record(5, role="assistant", content="Done."),
            ],
            chat_model="gpt-5.4",
        )
        child_archive = _archive(
            "sess-child",
            [
                _record(0, role="user", content="inspect"),
                _record(1, role="assistant", content="all clean"),
            ],
            started_at="2026-12-02T10:00:01Z",
            parent_session_id="sess-main",
            parent_tool_call_id="call-1",
            session_type="agent",
        )
        with tempfile.TemporaryDirectory() as temporary:
            obs = Path(temporary) / "observations"
            obs.mkdir()
            (obs / "session.json").write_text(
                json.dumps({"format": "archive", "content": json.dumps(main_archive)})
            )
            (obs / "session-sess-child.json").write_text(
                json.dumps({"format": "archive", "content": json.dumps(child_archive)})
            )
            (obs / "profile.json").write_text(json.dumps({"model": "openai/gpt-5.4"}))
            (obs / "usage.json").write_text(
                json.dumps(
                    {
                        "modelRequests": 3,
                        "promptTokens": 100,
                        "cacheReadTokens": 40,
                        "cacheWriteTokens": 10,
                        "completionTokens": 25,
                    }
                )
            )
            (obs / "result.json").write_text(json.dumps({"id": "task-1", "status": "completed"}))

            trace = from_observations(obs)
            self.assertEqual(trace["schema_version"], SCHEMA_VERSION)
            self.assertEqual(trace["session_id"], "sess-main")
            self.assertEqual(trace["agent"]["name"], "arden")
            self.assertEqual(trace["agent"]["model_name"], "openai/gpt-5.4")
            self.assertEqual(len(trace["steps"]), 3)
            self.assertEqual(trace["steps"][0]["source"], "user")
            self.assertEqual(trace["steps"][1]["reasoning_content"], "Need to inspect files first.")
            self.assertEqual(trace["steps"][1]["tool_calls"][0]["function_name"], "spawn_agent")
            self.assertEqual(trace["steps"][1]["tool_calls"][0]["arguments"], {"task": "inspect"})
            obs_result = trace["steps"][1]["observation"]["results"][0]
            self.assertEqual(obs_result["source_call_id"], "call-1")
            self.assertEqual(obs_result["content"], "all clean")
            self.assertEqual(obs_result["subagent_trajectory_ref"], [{"session_id": "sess-child"}])
            self.assertEqual(trace["steps"][2]["message"], "Done.")
            self.assertEqual(len(trace["subagent_trajectories"]), 1)
            self.assertEqual(trace["subagent_trajectories"][0]["session_id"], "sess-child")
            self.assertEqual(trace["final_metrics"]["total_prompt_tokens"], 150)
            self.assertEqual(trace["final_metrics"]["total_cached_tokens"], 40)
            self.assertEqual(trace["final_metrics"]["total_completion_tokens"], 25)
            self.assertEqual(trace["final_metrics"]["total_steps"], 3)
            self.assertEqual(trace["extra"]["trial_id"], "task-1")

    def test_export_traces_discovers_harbor_and_batch_runs_and_cli_works(self):
        archive = _archive("sess-1", [_record(0, role="user", content="hi"), _record(1, role="assistant", content="ok")])
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            harbor_obs = root / "jobs/task_a__1/agent/arden/observations"
            harbor_obs.mkdir(parents=True)
            (harbor_obs / "session.json").write_text(json.dumps(archive))
            batch_obs = root / "jobs/task_b__2/agent/arden/observations"
            batch_obs.mkdir(parents=True)
            (batch_obs / "session.json").write_text(json.dumps(archive))

            out_dir = root / "exported"
            summary = export_traces(root / "jobs", out_dir, fmt="json")
            self.assertEqual(summary["exported"], 2)
            self.assertTrue((out_dir / "task_a__1.trajectory.json").exists())
            self.assertTrue((out_dir / "task_b__2.trajectory.json").exists())

            jsonl_path = root / "all.jsonl"
            completed = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "benchmarks/cli.py"),
                    "export-traces",
                    "--input",
                    str(root / "jobs"),
                    "--output",
                    str(jsonl_path),
                    "--format",
                    "jsonl",
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            report = json.loads(completed.stdout)
            self.assertEqual(report["exported"], 2)
            rows = [json.loads(line) for line in jsonl_path.read_text().splitlines()]
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[0]["schema_version"], SCHEMA_VERSION)

    def test_from_observations_groups_parallel_assistant_items_into_one_step(self):
        first = _record(
            1,
            role="assistant",
            content="",
            tool_calls=[
                {
                    "id": "call-a",
                    "type": "function",
                    "function": {"name": "file_read", "arguments": '{"path": "a.txt"}'},
                }
            ],
        )
        first["message_id"] = "resp-1-turn-1"
        first["envelope"]["message_id"] = "resp-1-turn-1"
        second = _record(
            2,
            role="assistant",
            content="",
            tool_calls=[
                {
                    "id": "call-b",
                    "type": "function",
                    "function": {"name": "file_read", "arguments": '{"path": "b.txt"}'},
                }
            ],
        )
        second["message_id"] = "resp-1-turn-1-item-1"
        second["envelope"]["message_id"] = "resp-1-turn-1-item-1"
        archive = _archive(
            "sess-parallel",
            [
                _record(0, role="user", content="Read both files"),
                first,
                second,
                _record(3, role="tool", tool_call_id="call-a", content="alpha"),
                _record(4, role="tool", tool_call_id="call-b", content="beta"),
                _record(5, role="assistant", content="Both read."),
            ],
        )
        with tempfile.TemporaryDirectory() as temporary:
            obs = Path(temporary) / "observations"
            obs.mkdir()
            (obs / "session.json").write_text(json.dumps(archive))
            trace = from_observations(obs)
            self.assertEqual(len(trace["steps"]), 3)
            self.assertEqual(
                [c["tool_call_id"] for c in trace["steps"][1]["tool_calls"]],
                ["call-a", "call-b"],
            )
            self.assertEqual(
                [r["source_call_id"] for r in trace["steps"][1]["observation"]["results"]],
                ["call-a", "call-b"],
            )


if __name__ == "__main__":
    unittest.main()
