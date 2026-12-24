#!/usr/bin/env bash
# Builds x264 and x265 with Patman's changes (AQ mode 5, direct VapourSynth input) for Linux.
#   ./build-encoders.sh OUTPUT_FOLDER       needs git, gcc, g++, make, cmake and nasm
set -euo pipefail
x265_tag='4.3+22+73'
x264_tag='0.165.3223+44'
out=$(mkdir -p "${1:?output folder}" && cd "$1" && pwd)
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT

git -c advice.detachedHead=false clone -q --branch "$x265_tag" https://github.com/Patman86/x265-Mod-by-Patman.git "$build/x265"
cmake -S "$build/x265/source" -B "$build/b265" -DCMAKE_BUILD_TYPE=Release -DHIGH_BIT_DEPTH=ON -DENABLE_SHARED=OFF \
  -DENABLE_HDR10_PLUS=ON -DENABLE_LIBNUMA=OFF -DCMAKE_EXE_LINKER_FLAGS='-static-libstdc++ -static-libgcc' >"$build/log" 2>&1 ||
  { tail -n 40 "$build/log"; exit 1; }
make -C "$build/b265" -j"$(nproc)" cli >"$build/log" 2>&1 || { grep -n 'error' "$build/log" | head -n 40; exit 1; }
install -s -m 755 "$build/b265/x265" "$out/x265"

git -c advice.detachedHead=false clone -q --branch "$x264_tag" https://github.com/Patman86/x264-Mod-by-Patman.git "$build/x264"
cd "$build/x264"
chmod +x configure config.guess config.sub version.sh
./configure --enable-static --disable-opencl --disable-lavf --disable-swscale --disable-ffms --disable-gpac --disable-lsmash \
  >"$build/log" 2>&1 || { tail -n 40 "$build/log"; exit 1; }
# VapourSynth is opened when a script is read (--synth-lib), so nothing has to be linked.
sed -i 's/-lvapoursynth-script//g' config.mak
make -j"$(nproc)" x264 >"$build/log" 2>&1 || { grep -n -E 'error|cannot find' "$build/log" | head -n 40; exit 1; }
install -s -m 755 x264 "$out/x264"

"$out/x265" --version
"$out/x264" --version
# The help ends with an error code, and grep -q would close a pipe early: read it into variables first.
x265_help=$("$out/x265" --fullhelp 2>&1 || true)
x264_help=$("$out/x264" --fullhelp 2>&1 || true)
grep -q -- '- 5 : ' <<<"$x265_help" || { echo 'this x265 has no AQ mode 5'; exit 1; }
grep -q -- '--synth-lib' <<<"$x264_help" || { echo 'this x264 cannot read VapourSynth scripts'; exit 1; }
echo 'both encoders are ready'
