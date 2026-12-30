#!/usr/bin/env bash
# Puts the Linux package together:  ./package.sh APP_BINARY ENCODER_FOLDER OUTPUT_FOLDER
set -euo pipefail
app=$(realpath "$1")
encoders=$(realpath "$2")
out=$(mkdir -p "$3" && cd "$3" && pwd)
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
version=$(sed -n 's/.*"version": "\([0-9.]*\)".*/\1/p' app/package.json | head -n 1)
name=enKode-$version-linux-x64
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
top=$stage/$name

mkdir -p "$top/app" "$top/bin" "$top/tools/_engines"
install -m 755 "$app" "$top/app/enkode"
cp app/src-tauri/icons/128x128@2x.png "$top/app/enkode.png"
install -m 755 "$encoders/x264" "$encoders/x265" "$top/bin/"
cp -r film.py film_notify.py compare_tool.py tags-film.xml tags-series.xml engine vs "$top/tools/"
cp _engines/verify_final.py "$top/tools/_engines/"
find "$top/tools" -name __pycache__ -type d -prune -exec rm -rf {} +
{ git rev-parse HEAD 2>/dev/null || echo "${GITHUB_SHA:-unknown}"; } >"$top/tools/commit.txt"
printf '{"version": "%s"}\n' "$version" >"$top/tools/enkode-package.json"
cp description_template.txt "$top/"
install -m 755 linux/install.sh linux/build-encoders.sh "$top/"
cp linux/README.md downloads.sha256 "$top/"

tar -C "$stage" --owner=0 --group=0 -czf "$out/$name.tar.gz" "$name"
(cd "$out" && sha256sum "$name.tar.gz" >"$name.tar.gz.sha256")
ls -l "$out"
