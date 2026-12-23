#!/bin/sh
# All three test suites. The script tests take the longest (several minutes).
set -eu
cd "$(dirname "$0")"
(cd server && npm ci --no-audit --no-fund && npm test)
(cd userscript && npm ci --no-audit --no-fund && npm test)
venv="$(mktemp -d)"
python3 -m venv "$venv"
"$venv/bin/pip" install --quiet -r agent/requirements.txt
(cd agent && "$venv/bin/python" test/test_scan.py && "$venv/bin/python" test/test_announce.py)
rm -rf "$venv"
