#!/bin/bash
# Local CI — the same gates the GitHub workflows run, runnable without a git
# remote (this repo is not yet a checkout, so .github/workflows/ci.yml cannot
# fire locally; this script is its stand-in and the single command to run all
# gates before declaring "CI green"):
#
#   1. typecheck   tsc --noEmit (TS 7) over extensions/ + test/
#   2. tests       vitest run
#   3. lockfile integrity guard — fails if any package-lock entry is missing its
#      `resolved` URL or `integrity` hash (a lockfile regression / tamper shape;
#      the local closest-equivalent of the PR-based npmscan scan).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

echo "==> [1/3] typecheck (tsc --noEmit)"
npm run typecheck

echo "==> [2/3] tests (vitest run)"
npm test

echo "==> [3/3] lockfile integrity guard"
node -e '
const lock = JSON.parse(require("fs").readFileSync("package-lock.json", "utf8"));
const pkgs = lock.packages || {};
let bad = 0, n = 0;
for (const [key, p] of Object.entries(pkgs)) {
  if (!key) continue;            // root entry
  if (p.link) continue;          // workspace/symlink entries carry no tarball
  n++;
  if (!p.resolved)  { console.error("  missing resolved :", key); bad++; }
  if (!p.integrity) { console.error("  missing integrity:", key); bad++; }
}
if (bad) { console.error(`lockfile guard FAILED: ${bad}/${n} entries missing resolved/integrity`); process.exit(1); }
console.log(`  ok: ${n} lockfile entries, all carry resolved+integrity`);
'

echo "==> local CI green"