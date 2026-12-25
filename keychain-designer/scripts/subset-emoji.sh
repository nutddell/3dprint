#!/usr/bin/env bash
# Rebuild public/fonts/NotoEmoji-Bold.ttf from the Noto Emoji variable font, keeping only the
# emoji listed in src/emojis.ts. Needs: pip install fonttools
# Usage: scripts/subset-emoji.sh path/to/NotoEmoji[wght].ttf
set -euo pipefail
cd "$(dirname "$0")/.."
src="$1"
tmp="$(mktemp -d)"
fonttools varLib.instancer "$src" wght=700 -o "$tmp/bold.ttf" -q
chars="$(grep -o "'[^']*'" src/emojis.ts | tr -d "'\n")"
pyftsubset "$tmp/bold.ttf" --text="$chars" --output-file=public/fonts/NotoEmoji-Bold.ttf --layout-features='' --no-hinting --desubroutinize
rm -rf "$tmp"
ls -l public/fonts/NotoEmoji-Bold.ttf
