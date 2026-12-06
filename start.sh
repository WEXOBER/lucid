#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${LUCID_PORT:-4789}"
URL="http://127.0.0.1:${PORT}"

cd "$DIR"

echo "✨ Lucid başlatılıyor: $URL"
echo "   Durdurmak için Ctrl+C tuşlarına basabilirsin."

# Open in default browser shortly after server starts
(sleep 1.2 && open "$URL" >/dev/null 2>&1 || true) &

exec /usr/bin/python3 -m backend.server
