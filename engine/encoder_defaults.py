"""encoder_defaults.json in the tools folder: the encoder settings new Transparent films start with.

Only the values that differ from the built-in ones are saved. Films that exist keep their own settings, and Compact
films always start with the built-in ones."""
from __future__ import annotations

import json
import re

from . import paths
from .core import _read_json, atomic_write_text, die, num
from .config import default_tune

CODECS = ("x264", "x265")
LIMITS = {"aq-mode": (0, 5), "aq-strength": (0, 3), "psy-rd": (0, 5), "psy-rdoq": (0, 50), "ipratio": (1, 2), "pbratio": (1, 2),
          "bframes": (0, 16), "ref": (1, 16)}


def defaults_path():
    return paths.TOOLS / "encoder_defaults.json"


def _checked(codec, values):
    """The values with the right types; ValueError names the first wrong one."""
    built_in, out = default_tune(codec), {}
    for key, value in values.items():
        if key not in built_in:
            raise ValueError("%s has no setting %s" % (codec, key))
        text = str(value).strip()
        if isinstance(built_in[key], str):          # x264 psy-rd "1.0:0.0"
            if re.fullmatch(r"\d+(\.\d+)?", text):
                text += ":0.0"
            if not re.fullmatch(r"\d+(\.\d+)?:\d+(\.\d+)?", text):
                raise ValueError("%s %s: write it as 1.0:0.0" % (codec, key))
            number = float(text.split(":")[0])
        else:
            try:
                number = float(text)
            except ValueError:
                raise ValueError("%s %s is not a number: %s" % (codec, key, text)) from None
            if isinstance(built_in[key], int) and number != int(number):
                raise ValueError("%s %s must be a whole number" % (codec, key))
        low, high = LIMITS[key]
        if not low <= number <= (3 if (codec, key) == ("x264", "aq-mode") else high):
            raise ValueError("%s %s is out of range: %s" % (codec, key, text))
        out[key] = text if isinstance(built_in[key], str) else int(number) if isinstance(built_in[key], int) else number
    return out


def _saved(codec):
    try:
        return _checked(codec, _read_json(defaults_path()).get(codec) or {})
    except (ValueError, AttributeError) as exc:
        print("warning: encoder_defaults.json is not used for %s: %s" % (codec, exc))
        return {}


def new_film_tune(codec, tier):
    tune = default_tune(codec, tier)
    if tier == "transparent":
        tune.update(_saved(codec))
    return tune


def payload():
    return {codec: {"values": new_film_tune(codec, "transparent"), "built_in": default_tune(codec)} for codec in CODECS}


def save_defaults(data):
    """{codec: {key: value}} changes those values; {codec: null} removes all of that codec."""
    if not isinstance(data, dict) or not data or set(data) - set(CODECS):
        raise ValueError("expected {\"x264\": {...}} and/or {\"x265\": {...}}")
    result = {}
    for codec in CODECS:
        values = _saved(codec)
        if codec in data:
            if data[codec] is not None and not isinstance(data[codec], dict):
                raise ValueError("%s: expected an object" % codec)
            values = {} if data[codec] is None else dict(values, **_checked(codec, data[codec]))
        built_in = default_tune(codec)
        values = {k: v for k, v in values.items() if v != built_in[k]}
        if values:
            result[codec] = values
    atomic_write_text(defaults_path(), json.dumps(result, indent=2) + "\n")


def cmd_encoder_defaults(a):
    if a.set_json is not None:
        try:
            save_defaults(json.loads(a.set_json))
        except ValueError as exc:
            die("encoder-defaults: %s" % exc)
    data = payload()
    if a.json:
        print(json.dumps(data, ensure_ascii=False))
        return
    for codec in CODECS:
        values, built_in = data[codec]["values"], data[codec]["built_in"]
        print("%s: %s" % (codec, ", ".join("%s %s%s" % (k, v if isinstance(v, str) else num(v), "" if v == built_in[k] else " (yours)")
                                           for k, v in values.items())))
