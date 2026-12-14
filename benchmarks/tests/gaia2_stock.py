"""Read-only image check. Feed it git archive <pin>:gaia2-cli on stdin."""

import marshal
import sys
import sysconfig
import tarfile
from pathlib import Path


def check(image, source, root=Path("/"), site=None):
    if image not in ("hermes", "openclaw", "arden"):
        raise ValueError("expected hermes, openclaw or arden")
    site = site or Path(sysconfig.get_path("purelib"))
    backend = "hermes" if image == "arden" else image
    files = {
        "shared/gaia2_adapter_base.py": "opt/gaia2_adapter_base.py",
        "shared/render_agent_prompt.py": "opt/render_agent_prompt.py",
        "shared/AGENTS_TEMPLATE.md": "opt/AGENTS_TEMPLATE.md",
    }
    container = f"containers/{backend}"
    for name in ("gaia2_adapter.py", "gaia2-init-entrypoint.sh"):
        files[f"{container}/{name}"] = f"opt/{name}"
    if image != "arden":
        files[f"{container}/entrypoint.sh"] = "opt/entrypoint.sh"
    if backend == "hermes":
        files[f"{container}/hermes_worker.py"] = "opt/hermes_worker.py"
    else:
        files.update({
            "shared/tls_proxy.py": "opt/tls_proxy.py",
            f"{container}/launch.mjs": "opt/chatbot/launch.mjs",
            f"{container}/launch_request_utils.mjs": "opt/chatbot/launch_request_utils.mjs",
            f"{container}/openclaw_config.py": "opt/openclaw_config.py",
            f"{container}/openclaw-setup.sh": "etc/profile.d/openclaw-setup.sh",
        })
    for name, target in files.items():
        if (root / target).read_bytes() != source[name]:
            raise ValueError(f"{image}: {target} differs from upstream")
    if (root / "home/agent/bin/timer").exists():
        raise ValueError(f"{image}: custom timer installed")

    for package in ("cli", "core"):
        prefix = f"{package}/gaia2_{package}/"
        sources = {k: v for k, v in source.items() if k.startswith(prefix) and k.endswith(".py")}
        if not sources:
            raise ValueError(f"missing {prefix} in reference archive")
        for name, content in sources.items():
            path = site / name.removeprefix(f"{package}/")
            # Meta ships the CLI as Python 3.12 bytecode without source files.
            if path.is_file():
                matches = path.read_bytes() == content
            else:
                installed = marshal.loads(path.with_suffix(".pyc").read_bytes()[16:])
                matches = installed == compile(content, str(path), "exec", dont_inherit=True)
            if not matches:
                raise ValueError(f"{image}: {name} differs from upstream")
    print(f"{image}: verified Gaia2 CLI, core, adapter and instructions")


if __name__ == "__main__":
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|*") as archive:
        reference = {
            entry.name: archive.extractfile(entry).read()
            for entry in archive
            if entry.isfile() and entry.name.startswith(("containers/", "shared/", "cli/", "core/"))
        }
    check(sys.argv[1], reference)
