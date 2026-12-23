#!/bin/sh
# All three test suites. The script tests take the longest (several minutes).
set -eu
cd "$(dirname "$0")"
# The server tests also run the Python tools, so their libraries go in first, in a throwaway environment.
venv="$(mktemp -d)"
trap 'rm -rf "$venv"' EXIT
python3 -m venv "$venv"
"$venv/bin/pip" install --quiet -r agent/requirements.txt
PATH="$venv/bin:$PATH"
export PATH
(cd server && npm ci --no-audit --no-fund && npm test)
(cd userscript && npm ci --no-audit --no-fund && npm test)
(cd agent && python3 test/test_scan.py && python3 test/test_announce.py)
