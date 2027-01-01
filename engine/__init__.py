"""The enKode engine behind film.py.

film.py is only the entry point; the code lives here. ``MODULES`` lists the
modules in dependency order: a module may import only the ones before it, so
there are no import cycles. Keep it that way when adding code (or move the
shared part down).

Conventions
-----------
* Environment (platform, folders, tools) lives in ``engine.paths`` and is read
  as ``paths.NAME`` at call time: ``paths.WORKROOT``, ``paths.FFMPEG``,
  ``paths.IS_WINDOWS``. Never ``from .paths import WORKROOT``.
  To redirect it, patch one place: ``mock.patch.object(paths, "WORKROOT", tmp)``.
* Everything else is imported by name (``from .core import die, run``).
  To replace such a function, patch it in the module that calls it:
  ``mock.patch.object(compare, "load_film", ...)`` for ``compare.cmd_compare``.
* Constants computed from ``paths`` at import time (``jobs_queue.QUEUE_TXT``,
  ``jobs_queue.QUEUE_PAUSE``, ``selftest.SELFTEST_DIR``,
  ``compare.COMPARE_ROOTS``) do not follow a later patch of ``paths``; patch
  them in their own module too.
* Child processes start ``paths.ENTRY`` (film.py). Files shipped next to it
  (_engines, vs, templates, tool_paths.json) are found from
  ``paths.ENGINE_DIR``. Do not use ``__file__`` in other modules.
* ``film.NAME`` still reads any engine name, but patching ``film`` changes
  nothing in the engine.
* ``engine.cli`` loads every module at start, so a running encode never picks
  up code deployed later. Keep new imports of engine modules at the top level.
"""
from __future__ import annotations

import importlib

MODULES = (
    "paths", "core", "config", "encoder_defaults", "proofs", "indexing", "langs_data", "langs", "probe", "audio", "subs", "subsync", "vpy", "edgescan", "edges", "encoder", "hdr", "charts",
    "compare", "frames", "quality", "quick", "description", "describe", "history", "mux", "state", "jobs_queue", "cleanup", "rename", "settings", "interlace", "create", "workflow", "toolcheck", "selftest", "cli",
)


def lookup(name):
    """Current value of an engine name, from the module that defines it (first in dependency order)."""
    if not name.startswith("__"):
        for module in MODULES:
            values = vars(importlib.import_module("." + module, __name__))
            if name in values:
                return values[name]
    raise AttributeError("the film engine has no name %r" % name)
