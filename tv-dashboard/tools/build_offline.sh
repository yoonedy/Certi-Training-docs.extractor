#!/usr/bin/env bash
# 인터넷 없는 TV PC용 설치 묶음 만들기 (인터넷 되는 PC에서 실행)
#   bash tools/build_offline.sh [출력.zip]
# → tv-dashboard/ 안에 python/(Windows용 파이썬) + pylib/(엑셀·그림·음력 부품)까지 넣은 zip
set -euo pipefail
PYVER=3.12.8
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(realpath -m "${1:-tv-dashboard-offline.zip}")"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
APP="$WORK/tv-dashboard"
git -C "$HERE" archive --format=tar HEAD . | (mkdir -p "$APP" && tar -x -C "$APP")
curl -sSfL -o "$WORK/py.zip" "https://www.python.org/ftp/python/$PYVER/python-$PYVER-embed-amd64.zip"
mkdir -p "$APP/python" && (cd "$APP/python" && python3 -m zipfile -e "$WORK/py.zip" .)
# 이 프로그램 폴더와 pylib을 파이썬이 찾도록
PTH=$(ls "$APP"/python/python3*._pth)
printf '..\n../pylib\n' >> "$PTH"
pip download -q --only-binary=:all: --platform win_amd64 --python-version "${PYVER%.*}" --implementation cp \
  -d "$WORK/wheels" pyxlsb openpyxl Pillow korean_lunar_calendar
mkdir -p "$APP/pylib"
for w in "$WORK"/wheels/*.whl; do python3 -m zipfile -e "$w" "$APP/pylib"; done
rm -f "$OUT"; (cd "$WORK" && python3 -m zipfile -c "$OUT" tv-dashboard)
echo "만듦: $OUT ($(du -h "$OUT" | cut -f1))"
