"""Validate a proposed Paseo dispatch against local profiles. No agent is launched."""
import argparse
import json
import os
from pathlib import Path

CONFIG = Path(os.environ.get("PASEO_HOME") or "~/.paseo").expanduser() / "config.json"
ALIASES = {
    "claude-sonnet-5-5": "sonnet-5.5",
    "magpie/copilot/claude-sonnet-5.5": "sonnet-5.5",
    "claude-opus-5-5": "opus-5.5",
    "magpie/auto/gpt-6.2-sol": "gpt-6.2-sol",
    "magpie/copilot/gpt-6.2-sol": "gpt-6.2-sol",
    "magpie/openrouter/deepseek/deepseek-v4.1-flash-1017": "deepseek-v4.1-flash-1017",
    "gpt-6.3-astra": "gpt-6.3-astra",
}


def identity(model):
    key = model.lower().removeprefix("openai-codex/")
    if key not in ALIASES:
        raise ValueError(f"未识别的模型 {model}，核实别名后再派单")
    return ALIASES[key]


def check(profiles, worker, reviewer, validator=None, implemented=()):
    result = {}
    for role, name in (("Worker", worker), ("Reviewer", reviewer), ("Validator", validator)):
        if name is None:
            continue
        matches = [p for p in profiles if p["name"] == name]
        if len(matches) != 1 or not name.partition(" - ")[0].endswith(" " + role):
            raise ValueError(f"{role} 的 Profile 不存在、重名或职责不符：{name}")
        profile = matches[0]
        result[role] = {k: profile[k] for k in ("id", "name", "provider", "model")}
        result[role]["identity"] = identity(profile["model"])
    authors = {identity(m) for m in implemented} | {result["Worker"]["identity"]}
    if result["Reviewer"]["identity"] in authors:
        raise ValueError("Reviewer 与本票实现模型冲突，请重新选人")
    return result


def previous_models(batch_dir, ticket):
    if not batch_dir.is_dir() or not ticket.strip():
        raise ValueError("请核对批次目录和票号")
    log = batch_dir / "dispatch.jsonl"
    if not log.exists():
        return []
    models = []
    for line in log.read_text().splitlines():
        entry = json.loads(line)
        if str(entry["ticket"]) == ticket and entry["role"] == "Worker":
            models.append(entry["model"])
    return models


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", required=True)
    parser.add_argument("--reviewer", required=True)
    parser.add_argument("--validator")
    parser.add_argument("--implemented", action="append", default=[], help="本票实际参与实现的模型 ID，可重复")
    parser.add_argument("--batch-dir", type=Path)
    parser.add_argument("--ticket")
    args = parser.parse_args()
    batch_dir, ticket = args.batch_dir, args.ticket
    del args.batch_dir, args.ticket
    if (batch_dir is None) != (ticket is None):
        parser.error("--batch-dir 和 --ticket 必须一起使用")
    try:
        if batch_dir is not None:
            args.implemented.extend(previous_models(batch_dir, ticket))
        profiles = json.loads(CONFIG.read_text())["daemon"]["agentProfiles"]
        print(json.dumps(check(profiles, **vars(args)), ensure_ascii=False))
    except (KeyError, ValueError, OSError, TypeError, AttributeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
