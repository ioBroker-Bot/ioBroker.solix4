\
#!/usr/bin/env bash
set -euo pipefail

INSTANCE="${2:-0}"
BASE="/opt/iobroker/iobroker-data/solix4.${INSTANCE}"
VENV="$BASE/venv"
REQ="$(cd "$(dirname "$0")" && pwd)/python/requirements.txt"

find_python() {
    if [[ -n "${1:-}" ]]; then
        printf '%s\n' "$1"
        return 0
    fi

    local candidate
    for candidate in \
        /usr/local/bin/python3.13 \
        /usr/bin/python3.13 \
        /usr/local/bin/python3.12 \
        /usr/bin/python3.12 \
        python3.13 \
        python3.12 \
        /usr/local/bin/python3 \
        /usr/bin/python3 \
        python3
    do
        if [[ "$candidate" == */* ]] && [[ ! -x "$candidate" ]]; then
            continue
        fi

        if "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,12) else 1)' \
            >/dev/null 2>&1
        then
            command -v "$candidate" 2>/dev/null || printf '%s\n' "$candidate"
            return 0
        fi
    done

    return 1
}

PYTHON="$(find_python "${1:-}")" || {
    echo "Fehler: Python 3.12 oder 3.13 inklusive venv wird benötigt." >&2
    exit 12
}

echo "Verwende Python: $PYTHON ($("$PYTHON" --version 2>&1))"

mkdir -p "$BASE/cache" "$BASE/auth" "$BASE/log"
rm -rf "$VENV"

"$PYTHON" -m venv "$VENV"
"$VENV/bin/python" -m pip install --upgrade pip wheel
"$VENV/bin/python" -m pip install -r "$REQ"

echo "Python-Umgebung fertig: $VENV/bin/python"
