#!/usr/bin/env bash
# Installs or updates enKode on Linux (x86-64), in your home folder. Films and settings are kept.
#
#   ./install.sh --group MYGROUP [--dee /path/to/dee]
#
#   --group NAME   the group at the end of your release names (asked for when it is missing)
#   --dee FOLDER   your own copy of DEE 6.7 for Linux (the folder with dee_ddp_encoder). Without it there is FLAC and
#                  Copy, but no DD+, DD, AAC or Atmos. It can be added later: run this again.
#   ENKODE_DIR     where to install (default: ~/enKode)
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
base=${ENKODE_DIR:-$HOME/enKode}
tools=$base/tools
work=$base/work
group=""
dee=""
while [ $# -gt 0 ]; do
  case $1 in
    --group) group=${2:?--group needs a name}; shift 2 ;;
    --dee) dee=${2:?--dee needs a folder}; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
[ "$(uname -s)-$(uname -m)" = Linux-x86_64 ] || fail "this package is for Linux on x86-64"
[ "$(id -u)" != 0 ] || fail "run this as your own user, not as root"
[ -z "$group" ] || [[ $group =~ ^[A-Za-z0-9_]+$ ]] || fail "a group name has only letters and digits"
if [ -n "$dee" ]; then
  dee=$(realpath "$dee")
  [ -f "$dee/dee_ddp_encoder" ] || fail "$dee has no dee_ddp_encoder. It must be DEE for Linux; the .exe files of the Windows version do not work"
fi

# ---------------------------------------------------------------- packages of the distribution
say "Checking system packages"
lacks=()
for tool in curl tar unzip mkvmerge flac; do command -v "$tool" >/dev/null || lacks+=("$tool"); done
libraries=$(PATH=$PATH:/sbin:/usr/sbin ldconfig -p)
for library in libayatana-appindicator3.so.1 libxcb-cursor.so.0; do
  grep -q "$library" <<<"$libraries" || lacks+=("$library")
done
while read -r library; do lacks+=("$library"); done < <(ldd "$here/app/enkode" | awk '/not found/ {print $1}' | sort -u)
if [ ${#lacks[@]} -gt 0 ]; then
  echo "Missing: ${lacks[*]}"
  if grep -q GLIBC_ <<<"${lacks[*]}" || ! ldd "$here/app/enkode" >/dev/null 2>&1; then
    echo "If a GLIBC version is listed, this distribution is too old: Ubuntu 24.04, Debian 13, Fedora 40 or newer is needed."
  fi
  if command -v apt-get >/dev/null; then
    install="sudo apt-get install -y curl tar unzip mkvtoolnix flac libwebkit2gtk-4.1-0 libayatana-appindicator3-1 libxdo3 libxcb-cursor0"
  elif command -v dnf >/dev/null; then
    install="sudo dnf install -y curl tar unzip mkvtoolnix flac webkit2gtk4.1 libayatana-appindicator-gtk3 libxdo xcb-util-cursor"
  elif command -v pacman >/dev/null; then
    install="sudo pacman -S --needed curl tar unzip mkvtoolnix-cli flac webkit2gtk-4.1 libayatana-appindicator xdotool xcb-util-cursor"
  else
    fail "install these with the package manager of your distribution, then run this again"
  fi
  printf '\n  %s\n\n' "$install"
  answer=n
  if [ -t 0 ]; then read -r -p "Run this now? [y/N] " answer; fi
  [[ $answer =~ ^[Yy] ]] || fail "run that command, then this script again"
  $install
fi

# ---------------------------------------------------------------- enKode itself
say "enKode in $base"
mkdir -p "$tools/bin" "$tools/audio" "$tools/felbaker" "$tools/vsplugins" "$work"
rm -rf "$tools/engine" "$tools/_engines" "$tools/vs" "$tools/app"
cp -r "$here/tools/." "$tools/"
cp -r "$here/app" "$tools/app"
install -m 755 "$here/bin/x264" "$here/bin/x265" "$tools/bin/"
[ -f "$tools/description_template.txt" ] || [ -f "$tools/descriere_template.txt" ] ||
  cp "$here/description_template.txt" "$tools/description_template.txt"

if [ -z "$group" ] && [ ! -f "$tools/groups.json" ] && [ -t 0 ]; then
  read -r -p "Your release group, for names like Film.2020.1080p.BluRay.x264-GROUP: " group
  [[ $group =~ ^[A-Za-z0-9_]+$ ]] || fail "a group name has only letters and digits"
fi
if [ -n "$group" ]; then printf '{"%s": "any"}\n' "$group" >"$tools/groups.json"; fi
[ -f "$tools/groups.json" ] || printf '{"NoGroup": "any"}\n' >"$tools/groups.json"

# ---------------------------------------------------------------- downloads
get() { curl -fL --retry 5 --retry-all-errors --connect-timeout 20 --speed-limit 1024 --speed-time 20 -sS -o "$2" "$1" || fail "could not download $1"; }
# asset REPOSITORY PATTERN: address of a file of the newest release
asset() {
  local list
  list=$(curl -fsSL --retry 3 "https://api.github.com/repos/$1/releases/latest") || fail "GitHub did not answer for $1; try again later"
  grep -o '"browser_download_url": *"[^"]*"' <<<"$list" | cut -d'"' -f4 | awk -v wanted="$2" '$0 ~ wanted && !found { print; found = 1 } END { exit !found }' || fail "$1 has no file for Linux"
}
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT

say "Python, VapourSynth and VSView (about 700 MB the first time)"
get "$(asset astral-sh/uv 'uv-x86_64-unknown-linux-gnu[.]tar[.]gz$')" "$temp/uv.tar.gz"
tar -xzf "$temp/uv.tar.gz" -C "$temp"
install -m 755 "$temp/uv-x86_64-unknown-linux-gnu/uv" "$tools/bin/uv"
export UV_PYTHON_INSTALL_DIR=$tools/python UV_NO_CONFIG=1
[ -x "$tools/venv/bin/python" ] || "$tools/bin/uv" venv -q --python 3.14 --managed-python "$tools/venv"
"$tools/bin/uv" pip install -q --upgrade --python "$tools/venv/bin/python" vapoursynth numpy 'vsview[recommended]' \
  awsmfunc vs-rekt vs-placebo vapoursynth-mvtools vapoursynth-znedi3
ln -sfn "$(find "$tools/venv/lib" -name libbestsource.so -print -quit)" "$tools/vsplugins/libbestsource.so"
placebo=$(find "$tools/venv/lib" -name 'libvs_placebo*.so' -print -quit)
if [ -n "$placebo" ]; then ln -sfn "$placebo" "$tools/vsplugins/libvs_placebo.so"; fi

say "Audio tools (deew, dee_shim, truehdd, ffmpeg)"
get https://github.com/pcrlnd/deew/releases/latest/download/deew "$temp/deew"
install -m 755 "$temp/deew" "$tools/audio/deew"
(cd "$tools/audio" && ./deew -np -gt) >"$temp/deew.log" 2>&1 || tail -n 5 "$temp/deew.log"
# deew takes FFmpeg from a release that is not always there; the same builds have dated releases too.
if [ ! -x "$tools/audio/ffmpeg" ] || [ ! -x "$tools/audio/ffprobe" ]; then
  get "$(asset BtbN/FFmpeg-Builds 'ffmpeg-n(9|[1-9][0-9])[.].*linux64-gpl-[0-9.]+[.]tar[.]xz$')" "$temp/ffmpeg.tar.xz"
  mkdir "$temp/ffmpeg"
  tar -xJf "$temp/ffmpeg.tar.xz" -C "$temp/ffmpeg"
  for name in ffmpeg ffprobe; do install -m 755 "$(find "$temp/ffmpeg" -type f -name "$name" -print -quit)" "$tools/audio/$name"; done
fi
[ -x "$tools/audio/ffmpeg" ] && [ -x "$tools/audio/dee_shim" ] && [ -x "$tools/audio/truehdd" ] || fail "deew did not download all of its tools"
ln -sfn "$(command -v flac)" "$tools/audio/flac"
if [ -n "$dee" ]; then
  [ -L "$tools/audio/dee" ] || [ ! -e "$tools/audio/dee" ] || fail "$tools/audio/dee is a folder of its own; remove it to use $dee"
  ln -sfn "$dee" "$tools/audio/dee"
fi

say "Dolby Vision and HDR10+ tools"
get "$(asset quietvoid/dovi_tool 'x86_64-unknown-linux-musl[.]tar[.]gz$')" "$temp/dovi.tar.gz"
get "$(asset quietvoid/hdr10plus_tool 'x86_64-unknown-linux-musl[.]tar[.]gz$')" "$temp/hdr10plus.tar.gz"
get "$(asset bbeny123/felbaker 'linux-x64-avx2[.]zip$')" "$temp/felbaker.zip"
mkdir "$temp/hdr"
tar -xzf "$temp/dovi.tar.gz" -C "$temp/hdr"
tar -xzf "$temp/hdr10plus.tar.gz" -C "$temp/hdr"
unzip -qo "$temp/felbaker.zip" -d "$temp/hdr"
install -m 755 "$(find "$temp/hdr" -type f -name dovi_tool -print -quit)" "$tools/dovi_tool"
install -m 755 "$(find "$temp/hdr" -type f -name hdr10plus_tool -print -quit)" "$tools/bin/hdr10plus_tool"
install -m 755 "$(find "$temp/hdr" -type f -name '*felbaker*.so' -print -quit)" "$tools/felbaker/libfelbaker.so"

# ---------------------------------------------------------------- start menu
[ -f "$tools/tool_paths.json" ] || printf '{\n  "tools_dir": "%s",\n  "work_dir": "%s",\n  "python": "%s",\n  "vsview": "%s"\n}\n' \
  "$tools" "$work" "$tools/venv/bin/python" "$tools/venv/bin/vsview" >"$tools/tool_paths.json"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/256x256/apps"
cat >"$HOME/.local/bin/enkode" <<END
#!/bin/sh
export ENKODE_TOOLS_DIR="$tools" ENKODE_WORK_DIR="$work"
exec "$tools/app/enkode" "\$@"
END
chmod 755 "$HOME/.local/bin/enkode"
cp "$here/app/enkode.png" "$HOME/.local/share/icons/hicolor/256x256/apps/enkode.png"
cat >"$HOME/.local/share/applications/enkode.desktop" <<END
[Desktop Entry]
Type=Application
Name=enKode
Comment=Encode films with x264 and x265
Exec="$HOME/.local/bin/enkode"
Icon=enkode
Terminal=false
Categories=AudioVideo;Video;
StartupWMClass=enkode
END

# ---------------------------------------------------------------- does it work?
say "Trying every tool on a few seconds of picture and sound"
checks=(x264 x265 vapoursynth vsview flac truehdd felbaker)
if [ -f "$tools/audio/dee/dee_ddp_encoder" ]; then checks+=(deew dee_shim); fi
works=yes
"$tools/venv/bin/python" -B "$tools/film.py" tool-check "${checks[@]}" || works=no
if [ ! -f "$tools/audio/dee/dee_ddp_encoder" ]; then
  printf '\nDEE is not installed, so there is no DD+, DD, AAC or Atmos yet; FLAC and Copy work.\n'
  printf 'With your own copy of DEE 6.7 for Linux: ./install.sh --dee /path/to/dee\n'
fi
[ $works = yes ] || fail "enKode is installed, but the tools marked FAILED do not work"
printf '\nReady. Start enKode from the menu or with: %s\nFilms go to %s\n' "$HOME/.local/bin/enkode" "$work"
