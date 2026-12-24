#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""film.py - x264/x265 encoding from VapourSynth (without StaxRip).

A film is a folder with film.json, video.vpy, qpfile.txt, chapters.xml.

  film.py new "F:\\Downloads\\film.mkv" [--name NAME] [--codec x265|x264] [--crf N]
  film vpy                      regenerate video.vpy (and bake.vpy) from film.json
  film test [--crf 18,19,20]    30x250 frame sample, same settings as the final encode
  film.py encode [--crf N] [--preset P] [--limit N] [--no-bake] [--keep]
  film.py audio [--dry]            convert audio according to the plan in film.json
  film.py audio-defaults --json    Small/Clear audio defaults for new films
  film mux [--title "..."] [--clean]
  film view [script]            open VSView on video.vpy (or another script in the folder)
  film.py tags [imdb] [tmdb] [--tvdb X]   IMDB/TMDB/TVDB tags (id or link; empty = ask / from film.json)
  film.py compare [--crop L,R,T,B]  compare-tool: source + final encode (VSView, tabs)
  film.py status

Commands are run from the film folder (or with --dir PATH).
"""
from __future__ import annotations

import engine
from engine.cli import main


def __getattr__(name):
    """`import film; film.X` reads X from the engine module that owns it (read only: patch the engine module)."""
    return engine.lookup(name)


if __name__ == "__main__":
    main()
