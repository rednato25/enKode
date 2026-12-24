# enKode

Desktop app for the film release workflow: create, test, encode, audio, subtitles, mux, description. The work is done by the engine in this repository (`film.py` + `engine/`); the app shows it, checks it and starts it.

New here? Start with the [main README](../README.md). To change a setting, a default or the look of the app, see the [guide](../docs/GUIDE.md).

## Repository

| Path | What |
|---|---|
| `film.py`, `engine/` | Engine. `film.py` is the entry point and needs `engine/` next to it |
| `_engines/`, `vs/`, `compare-tool.ps1` | Verifier, VapourSynth scripts, comparison tool |
| `tests/` | Engine unit tests; `tests/manual/x265_flow.py` is the end-to-end x265 check |
| `app/src/` | React UI: `app/` hooks, `screens/`, `components/`, `lib/` (pure logic) |
| `app/src-tauri/` | Rust shell |
| `app/demo/` | The interface on invented films, for development and the pictures |

Branches: `dev` is where work happens, `master` is what runs in `_tools`. `film deploy` moves dev to live.

## Daily use

1. **Create film** (Ctrl+N, or drop files). Several files become a table with title, season and episode. Tests can be queued; an encode never starts from tests.
2. **Tests**: `Auto` measures 2 or 3 CRFs. You pick the CRF; the numbers for the full film follow what you type.
3. **Batch** (Ctrl+B): the same for many films in one table. `Queue encodes` shows every film with its CRF once, then queues.
4. **Queue**: finish times, failures with reason, Retry.
5. **Final**: description form, comparisons, tags, checks. `Copy BBCode` when done.
6. **Storage**: frees the video and test files of verified films. Nothing is ticked by default.

`?` lists the keyboard shortcuts. Closing the window keeps the app in the tray; Exit can keep jobs running.

## Setup

Windows 10/11 x64 with WebView2, Python 3.14 with VapourSynth, FFmpeg, MKVToolNix, x264/x265, VSView. Settings shows what is missing. Linux: see [linux/README.md](../linux/README.md).

## Development

```powershell
cd app
npm ci
npm run typecheck; npm test; npm run build
cargo test --lib --locked --manifest-path src-tauri/Cargo.toml
cd ..
python -B -m unittest discover -s tests -p "test_*.py"
python film.py selftest        # about 8 minutes, real encodes on short clips
```

Release: `scripts\release.ps1 -Version 0.9.1` checks, bumps, builds and writes hashes. It publishes only with `-Publish`.
