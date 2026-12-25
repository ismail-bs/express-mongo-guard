#!/usr/bin/env bash
# Every check before a release, in one script, the same locally and in CI.
# It never publishes. Stops at the first check that fails. Needs no database.
#
#   npm run gates              # all checks
#   npm run gates -- --quick   # without the installs in fresh projects
set -euo pipefail
cd "$(dirname "$0")/.."

gate() {
  echo
  echo "▶ $1"
  shift
  "$@"
}

gate "format" npx prettier --check .
gate "lint" npx eslint .
gate "types" npm run -s test:types
gate "tests on Express 4 and 5, coverage >= 95%" npm run -s test:coverage
gate "publint + arethetypeswrong" npm run -s lint:package
gate "files and size of the tarball" node scripts/check-pack.mjs

if [[ "${1:-}" != "--quick" ]]; then
  gate "packed tarball in fresh projects" node scripts/runtimes.mjs --only node,node-require,bun,esbuild,nest12,next16
fi

echo
echo "✔ all gates passed"
