"""Write a Rally server configuration file for test fixtures."""

import json


def value(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, list):
        return "[" + ", ".join(value(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ", ".join(f"{json.dumps(k)} = {value(x)}" for k, x in v.items()) + "}"
    return json.dumps(str(v))


def dump(settings):
    """TOML for `settings`: dictionaries become tables and lists of dictionaries arrays of tables."""
    lines, tables = [], []
    for key, v in settings.items():
        if isinstance(v, dict):
            tables.append(f"\n[{key}]")
            tables += [f"{k} = {value(x)}" for k, x in v.items()]
        elif isinstance(v, list) and v and all(isinstance(x, dict) for x in v):
            for item in v:
                tables.append(f"\n[[{key}]]")
                tables += [f"{k} = {value(x)}" for k, x in item.items()]
        else:
            lines.append(f"{key} = {value(v)}")
    return "\n".join(lines + tables) + "\n"


def write(path, settings):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(dump(settings))
    return path
