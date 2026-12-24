# enKode for Linux

For x86-64 with Ubuntu 24.04, Debian 13, Fedora 40, a current Arch, or newer.

## Install or update

```bash
tar -xzf enKode-*-linux-x64.tar.gz
cd enKode-*-linux-x64
./install.sh --group MYGROUP
```

Everything goes to `~/enKode` (`tools` for the program, `work` for your films). The script says which packages of your
distribution are missing and shows the command for them. At the end it tries every tool on a few seconds of picture and
sound. For an update, run `install.sh` of the new package; films and settings stay.

## DEE (for DD+, DD, AAC and Atmos)

DEE is a paid program of Dolby and is not included. You need your own copy of **DEE 6.7 for Linux**; the Windows
version does not work. Give its folder, the one with `dee_ddp_encoder` in it, to the script:

```bash
./install.sh --dee /path/to/dee
```

The script links it as `~/enKode/tools/audio/dee`, where deew and dee_shim look for it. You can also choose the folder in
Settings > Dependencies. Without DEE, enKode makes FLAC and copies tracks, and says so before an encode that needs DD+.

## x265 and x264

The package brings both encoders with Patman's changes, because the x265 of the distributions has no AQ mode 5, which
is the default here. They are built from the public sources with `build-encoders.sh`:

- https://github.com/Patman86/x265-Mod-by-Patman (GPL-2.0)
- https://github.com/Patman86/x264-Mod-by-Patman (GPL-2.0)

## Group names

`~/enKode/tools/groups.json` holds your release groups. `any` uses a group for both tiers:

```json
{"MYGROUP": "any"}
{"SMALLGRP": "compact", "BIGGRP": "transparent"}
```

## Not there on Linux

- Updates of enKode and of the tools from inside the app: run `install.sh` again.
- Moving files to the Recycle Bin in Storage.
- The nlq plugin. FEL baking uses felbaker instead.

## Problems

- **The window stays empty** (often with an NVIDIA card): start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 enkode`.
- **A tool does not work:** `~/enKode/tools/venv/bin/python ~/enKode/tools/film.py tool-check` says which one and why.
- **Remove enKode:** delete `~/enKode/tools`, `~/.local/bin/enkode` and
  `~/.local/share/applications/enkode.desktop`. Your films are in `~/enKode/work`.
