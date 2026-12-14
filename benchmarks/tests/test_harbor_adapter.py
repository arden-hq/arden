"""Exercise the installed Harbor adapter with a disposable task environment."""

import asyncio
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path

from harbor.models.task.config import MCPServerConfig

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from benchmarks.adapters.harbor import Arden  # noqa: E402


class Result:
    return_code = 0
    stdout = "/task\n"
    stderr = ""


class Environment:
    """Fails the run and the copy, like a trial Harbor stopped in a broken container."""

    def __init__(self, observations=None):
        self.commands = []
        self.uploads = {}
        self.observations = observations

    async def exec(self, command, **options):
        self.commands.append(command)
        if "cli.py single" in command:
            raise RuntimeError("run failed")
        return Result()

    async def upload_file(self, source, target):
        self.commands.append(f"upload {target}")
        self.uploads[target] = Path(source).read_bytes()

    async def download_dir(self, source, target):
        if self.observations is None:
            raise OSError("copy failed")
        self.copied = source
        folder = Path(target) / "observations"
        folder.mkdir(parents=True, exist_ok=True)
        for name, value in self.observations.items():
            (folder / name).write_text(json.dumps(value))


class HarborAdapter(unittest.TestCase):
    def agent(self, root, **options):
        (root / "runtime.tar.gz").write_bytes(b"")
        (root / "profile.json").write_text(json.dumps({"model": "m", "apiKeyEnv": "KEY"}))
        return Arden(
            logs_dir=root / "logs",
            extra_env={"KEY": "fixture"},
            runtime_archive=str(root / "runtime.tar.gz"),
            profile_path=str(root / "profile.json"),
            **options,
        )

    def test_a_failed_copy_does_not_hide_the_run_error(self):
        with tempfile.TemporaryDirectory() as temporary:
            environment = Environment()
            with self.assertRaisesRegex(RuntimeError, "run failed"):
                asyncio.run(self.agent(Path(temporary)).run("task", environment, None))
            stop = [command for command in environment.commands if "candidate.pid" in command]
            self.assertEqual(len(stop), 1)
            self.assertIn("kill -TERM", stop[0])
            self.assertIn("driver.pid", stop[0])

    def test_each_run_has_its_own_folder_and_the_database_is_not_copied(self):
        with tempfile.TemporaryDirectory() as temporary:
            agent = self.agent(Path(temporary))
            folders = []
            for _ in range(2):
                environment = Environment({})
                with self.assertRaisesRegex(RuntimeError, "run failed"):
                    asyncio.run(agent.run("task", environment, None))
                folders.append(agent.trial)
                run = next(c for c in environment.commands if "cli.py single" in c)
                self.assertIn(f"--output {agent.trial} ", run)
                self.assertIn("--keep-home", run)
                self.assertIn(f"rm -rf {agent.trial}/state {agent.trial}/home", environment.commands)
                self.assertEqual(environment.copied, agent.trial)
            self.assertNotEqual(*folders)

    def test_transcript_and_tokens_are_collected_after_a_failed_run(self):
        archive = {
            "format": "arden.session.archive",
            "transcript": {
                "records": [{"sequence": 0, "envelope": {"role": "assistant", "content": "hi"}}]
            },
        }
        usage = {
            "promptTokens": 10,
            "cacheReadTokens": 30,
            "cacheWriteTokens": 5,
            "completionTokens": 7,
        }
        with tempfile.TemporaryDirectory() as temporary:
            environment = Environment({"session.json": archive, "usage.json": usage})
            agent = self.agent(Path(temporary), transcript="openclaw")
            self.assertTrue(agent.capabilities.atif)
            with self.assertRaisesRegex(RuntimeError, "run failed"):
                asyncio.run(agent.run("task", environment, None))
            self.assertIn("upload /tmp/arden-chat.jsonl", environment.commands)
            trajectory_file = Path(temporary) / "logs/trajectory.json"
            self.assertTrue(trajectory_file.exists())
            trajectory = json.loads(trajectory_file.read_text())
            self.assertEqual(trajectory["schema_version"], "ATIF-v1.8")
            self.assertEqual(trajectory["steps"][0]["message"], "hi")
            self.assertEqual(trajectory["final_metrics"]["total_prompt_tokens"], 45)
            context = types.SimpleNamespace()
            agent.populate_context_post_run(context)
            self.assertEqual(
                (context.n_input_tokens, context.n_cache_tokens, context.n_output_tokens),
                (45, 30, 7),
            )

    def test_harbor_http_mcp_servers_are_uploaded_and_passed_to_single(self):
        with tempfile.TemporaryDirectory() as temporary:
            environment = Environment({})
            mcp = MCPServerConfig(
                name="company", transport="streamable-http", url="http://company:8000/mcp"
            )
            agent = self.agent(Path(temporary), mcp_servers=[mcp])
            if hasattr(agent.capabilities, "mcp_servers"):
                self.assertTrue(agent.capabilities.mcp_servers)
            with self.assertRaisesRegex(RuntimeError, "run failed"):
                asyncio.run(agent.run("task", environment, None))
            self.assertEqual(
                json.loads(environment.uploads["/opt/arden-mcp.json"]),
                [{"name": "company", "url": "http://company:8000/mcp"}],
            )
            run = next(c for c in environment.commands if "cli.py single" in c)
            self.assertIn("--mcp-servers /opt/arden-mcp.json", run)


if __name__ == "__main__":
    unittest.main()
