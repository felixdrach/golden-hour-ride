#!/usr/bin/env bash
# Before every deploy (.github/workflows/deploy.yml), or by hand: every module can be read, serve.py too, and the rules in tests/ hold
set -euo pipefail
cd "$(dirname "$0")/.."
for f in js/*.js; do node --input-type=module --check < "$f" || { echo "cannot be read: $f"; exit 1; }; done
python3 -c "import ast; ast.parse(open('serve.py', encoding='utf-8').read())"
node --test tests/*.test.mjs
echo "all checks passed"
