"""Export Arden benchmark trial observations to standard ATIF trajectory JSON.

Reads the local files saved by candidate.mjs (session.json, child session-*.json,
profile.json, usage.json, result.json, declined-requests.json) and produces
ATIF-v1.8 trajectory documents that Harbor, local viewers, and offline scripts can
read directly without any live monitoring service.
"""

import json
import re
from pathlib import Path

from .openclaw_transcript import _archive, _input, _text

SCHEMA_VERSION = "ATIF-v1.8"


def _read_json(path):
    return json.loads(path.read_text()) if path.exists() else None


def _reasoning(envelope):
    for key in ("reasoning_content", "reasoning", "reasoning_text"):
        value = envelope.get(key)
        if isinstance(value, str) and value:
            return value
    content = envelope.get("content")
    if isinstance(content, list):
        parts = [
            block["text"]
            for block in content
            if isinstance(block, dict)
            and block.get("type") == "reasoning"
            and isinstance(block.get("text"), str)
            and block["text"]
        ]
        if parts:
            return "\n".join(parts)
    return None


def _tool_calls(envelope):
    raw = envelope.get("tool_calls")
    if not isinstance(raw, list):
        return []
    calls = []
    for call in raw:
        if not isinstance(call, dict):
            continue
        function = call.get("function") if isinstance(call.get("function"), dict) else {}
        call_id = call.get("id")
        name = call.get("name") or function.get("name")
        if not isinstance(call_id, str) or not isinstance(name, str):
            continue
        arguments = call.get("arguments", function.get("arguments", {}))
        calls.append(
            {
                "tool_call_id": call_id,
                "function_name": name,
                "arguments": _input(arguments),
            }
        )
    return calls


def _assistant_group(envelope):
    message_id = envelope.get("message_id")
    if not isinstance(message_id, str) or not message_id:
        return None
    return re.sub(r"-item-\d+$", "", message_id)


def _steps_from_archive(archive, children_by_call=None):
    children_by_call = children_by_call or {}
    records = archive["transcript"]["records"]
    completed_tool_calls = {
        record["envelope"]["tool_call_id"]
        for record in records
        if record["envelope"].get("role") == "tool"
        and not record["envelope"].get("superseded")
        and not record["envelope"].get("async_tool_launch")
        and isinstance(record["envelope"].get("tool_call_id"), str)
    }
    steps = []
    call_to_step = {}
    last_agent_step = None
    last_agent_group = None

    for record in records:
        envelope = record["envelope"]
        if envelope.get("superseded") or envelope.get("forked_from"):
            continue
        if (
            envelope.get("role") == "tool"
            and envelope.get("async_tool_launch")
            and envelope.get("tool_call_id") in completed_tool_calls
        ):
            continue
        role = envelope.get("role")
        timestamp = record.get("created_at") or envelope.get("created_at")

        if role in ("user", "interaction"):
            text = _text(envelope.get("content"))
            if not text:
                continue
            step = {
                "step_id": len(steps) + 1,
                "source": "user",
                "message": text,
            }
            if isinstance(timestamp, str):
                step["timestamp"] = timestamp
            if role == "interaction":
                step["extra"] = {"role": role}
            steps.append(step)
            last_agent_group = None

        elif role in ("system", "developer", "handoff"):
            text = _text(envelope.get("content"))
            if not text:
                continue
            step = {
                "step_id": len(steps) + 1,
                "source": "system",
                "message": text,
                "extra": {"role": role},
            }
            if isinstance(timestamp, str):
                step["timestamp"] = timestamp
            steps.append(step)
            last_agent_group = None

        elif role == "assistant":
            text = _text(envelope.get("content"))
            reasoning = _reasoning(envelope)
            calls = _tool_calls(envelope)
            if not text and not reasoning and not calls:
                continue
            group = _assistant_group(envelope)
            if (
                last_agent_step is not None
                and group is not None
                and group == last_agent_group
            ):
                if text:
                    last_agent_step["message"] = (
                        f'{last_agent_step["message"]}\n{text}'
                        if last_agent_step["message"]
                        else text
                    )
                if reasoning:
                    prev_reasoning = last_agent_step.get("reasoning_content")
                    last_agent_step["reasoning_content"] = (
                        f"{prev_reasoning}\n{reasoning}" if prev_reasoning else reasoning
                    )
                if calls:
                    last_agent_step.setdefault("tool_calls", []).extend(calls)
                    for call in calls:
                        call_to_step[call["tool_call_id"]] = last_agent_step
                continue
            step = {
                "step_id": len(steps) + 1,
                "source": "agent",
                "message": text,
            }
            if isinstance(timestamp, str):
                step["timestamp"] = timestamp
            if reasoning:
                step["reasoning_content"] = reasoning
            if calls:
                step["tool_calls"] = calls
            steps.append(step)
            last_agent_step = step
            last_agent_group = group
            for call in calls:
                call_to_step[call["tool_call_id"]] = step

        elif role == "tool":
            last_agent_group = None
            call_id = envelope.get("tool_call_id")
            if not isinstance(call_id, str):
                continue
            target = call_to_step.get(call_id) or last_agent_step
            if target is None:
                continue
            result = {
                "source_call_id": call_id,
                "content": _text(envelope.get("content")),
            }
            child_ids = children_by_call.get(call_id)
            if child_ids:
                result["subagent_trajectory_ref"] = [
                    {"session_id": child_id} for child_id in child_ids
                ]
            target.setdefault("observation", {"results": []})["results"].append(result)

    return steps


def _trajectory_from_archive(
    archive,
    *,
    model_name=None,
    agent_version=None,
    usage=None,
    children_by_call=None,
    subagent_trajectories=None,
    extra=None,
):
    snapshot = archive.get("snapshot") if isinstance(archive.get("snapshot"), dict) else {}
    session_id = snapshot.get("session_id") or (extra or {}).get("trial_id") or "unknown"
    resolved_model = model_name or snapshot.get("chat_model")
    steps = _steps_from_archive(archive, children_by_call=children_by_call)
    agent = {
        "name": "arden",
        "version": agent_version or "unknown",
    }
    if isinstance(resolved_model, str) and resolved_model:
        agent["model_name"] = resolved_model

    trajectory = {
        "schema_version": SCHEMA_VERSION,
        "session_id": session_id,
        "agent": agent,
        "steps": steps,
    }
    if usage:
        prompt_tokens = int(usage.get("promptTokens", 0))
        cache_read = int(usage.get("cacheReadTokens", 0))
        cache_write = int(usage.get("cacheWriteTokens", 0))
        completion_tokens = int(usage.get("completionTokens", 0))
        trajectory["final_metrics"] = {
            "total_prompt_tokens": prompt_tokens + cache_read + cache_write,
            "total_completion_tokens": completion_tokens,
            "total_cached_tokens": cache_read,
            "total_steps": len(steps),
            "extra": {
                "model_requests": int(usage.get("modelRequests", 0)),
                "uncached_prompt_tokens": prompt_tokens,
                "cache_write_tokens": cache_write,
            },
        }
    if subagent_trajectories:
        trajectory["subagent_trajectories"] = subagent_trajectories
    if extra:
        trajectory["extra"] = extra
    return trajectory


def from_observations(observations_dir, *, agent_version=None):
    """Build one ATIF-v1.8 trajectory dict from a trial's observations/ directory."""
    folder = Path(observations_dir).resolve()
    session_path = folder / "session.json"
    if not session_path.exists():
        raise FileNotFoundError(f"Missing session.json in {folder}")

    main_archive = _archive(json.loads(session_path.read_text()))
    profile = _read_json(folder / "profile.json") or {}
    usage = _read_json(folder / "usage.json")
    result = _read_json(folder / "result.json") or {}
    declined = _read_json(folder / "declined-requests.json") or []
    model_name = profile.get("model")

    child_archives = []
    for child_path in sorted(folder.glob("session-*.json")):
        try:
            child_archives.append(_archive(json.loads(child_path.read_text())))
        except (ValueError, KeyError, json.JSONDecodeError):
            continue

    children_by_call = {}
    for child in child_archives:
        snapshot = child.get("snapshot") if isinstance(child.get("snapshot"), dict) else {}
        parent_call_id = snapshot.get("parent_tool_call_id")
        child_session_id = snapshot.get("session_id")
        if isinstance(parent_call_id, str) and isinstance(child_session_id, str):
            children_by_call.setdefault(parent_call_id, []).append(child_session_id)

    subagent_trajectories = []
    for child in sorted(
        child_archives,
        key=lambda item: (
            (item.get("snapshot") or {}).get("started_at") or "",
            (item.get("snapshot") or {}).get("session_id") or "",
        ),
    ):
        child_snapshot = child.get("snapshot") or {}
        child_extra = {
            key: child_snapshot[key]
            for key in ("parent_session_id", "parent_run_id", "parent_tool_call_id", "session_type")
            if child_snapshot.get(key) is not None
        }
        subagent_trajectories.append(
            _trajectory_from_archive(
                child,
                model_name=child_snapshot.get("chat_model") or model_name,
                agent_version=agent_version,
                extra=child_extra or None,
            )
        )

    extra = {}
    if isinstance(result.get("id"), str):
        extra["trial_id"] = result["id"]
    if isinstance(result.get("status"), str):
        extra["status"] = result["status"]
    if isinstance(result.get("error"), str):
        extra["error"] = result["error"]
    if declined:
        extra["declined_requests"] = declined

    return _trajectory_from_archive(
        main_archive,
        model_name=model_name,
        agent_version=agent_version,
        usage=usage,
        children_by_call=children_by_call,
        subagent_trajectories=subagent_trajectories or None,
        extra=extra or None,
    )


def _safe_label(text):
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", text).strip("._")
    return cleaned or "trial"


def _label_for(root, observations_dir):
    if observations_dir == root or observations_dir.parent == root:
        result = _read_json(observations_dir / "result.json") or {}
        if isinstance(result.get("id"), str) and result["id"]:
            return _safe_label(result["id"])
        return _safe_label(observations_dir.parent.name if observations_dir.name == "observations" else observations_dir.name)
    relative_parts = list(observations_dir.relative_to(root).parts)
    if relative_parts and relative_parts[-1] == "observations":
        relative_parts.pop()
    if relative_parts and relative_parts[-1] == "arden":
        relative_parts.pop()
    if relative_parts and relative_parts[-1] == "agent":
        relative_parts.pop()
    if relative_parts and relative_parts[0] == "trials":
        relative_parts.pop(0)
    return _safe_label("__".join(relative_parts))


def discover_observation_dirs(root):
    """Find every trial observations directory under a single trial, cli.py run, or Harbor jobs dir."""
    base = Path(root).resolve()
    if not base.exists():
        raise FileNotFoundError(f"Input path does not exist: {base}")
    if (base / "session.json").exists():
        return [(_label_for(base, base), base)]
    if (base / "observations/session.json").exists():
        obs = base / "observations"
        return [(_label_for(base, obs), obs)]
    found = []
    seen_labels = {}
    for session_file in sorted(base.rglob("session.json")):
        obs = session_file.parent
        label = _label_for(base, obs)
        count = seen_labels.get(label, 0)
        seen_labels[label] = count + 1
        unique_label = label if count == 0 else f"{label}_{count + 1}"
        found.append((unique_label, obs))
    return found


def export_traces(input_path, output_path, *, fmt="json", agent_version=None):
    """Export all trials found under input_path as ATIF-v1.8 JSON files or one JSONL file."""
    if fmt not in ("json", "jsonl"):
        raise ValueError('format must be "json" or "jsonl"')
    discovered = discover_observation_dirs(input_path)
    if not discovered:
        raise ValueError(f"No session.json trial observations found under {Path(input_path).resolve()}")

    target = Path(output_path).resolve()
    written = []
    if fmt == "jsonl":
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        lines = []
        for label, obs in discovered:
            trace = from_observations(obs, agent_version=agent_version)
            trace.setdefault("extra", {})["export_label"] = label
            lines.append(json.dumps(trace, ensure_ascii=False) + "\n")
        target.write_text("".join(lines))
        target.chmod(0o600)
        written.append(str(target))
    elif target.suffix == ".json" and len(discovered) == 1:
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        trace = from_observations(discovered[0][1], agent_version=agent_version)
        target.write_text(json.dumps(trace, indent=2, ensure_ascii=False) + "\n")
        target.chmod(0o600)
        written.append(str(target))
    else:
        target.mkdir(parents=True, exist_ok=True, mode=0o700)
        for label, obs in discovered:
            trace = from_observations(obs, agent_version=agent_version)
            out_file = target / f"{label}.trajectory.json"
            out_file.write_text(json.dumps(trace, indent=2, ensure_ascii=False) + "\n")
            out_file.chmod(0o600)
            written.append(str(out_file))

    return {"exported": len(discovered), "format": fmt, "files": written}
