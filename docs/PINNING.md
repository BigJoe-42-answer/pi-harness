# Pinning & supply-chain policy

How pi-harness keeps a fast-moving extension ecosystem from silently changing
agent behavior, and how a dependency gets bumped. This is the operational
counterpart of PLAN.md §7 (version policy) and §9 (risks); the runtime backstops
are the approval-gate + url-gate + cc-safety-net.

## Why exact pins

Community pi packages run **with full user permissions** (they are extensions
inside the agent). Two failure modes justify strict pinning:

1. **Supply chain.** A package update can introduce install scripts, swapped
   tarballs, or vulnerable versions. Extensions are trusted code by design, so
   the lockfile is the boundary.
2. **API drift.** pi and its ecosystem release fast. little-coder's patch
   incident (upstream #127 — a pi bump silently no-op'd a runtime patch) is the
   cautionary tale: an unpinned dependency changed behavior under a green suite.
   pi-harness does **no patching by design** (PLAN.md §5.4), so a bump can only
   change behavior through the package's own surface — which the regression suite
   must catch.

## The policy

- **Exact pins only.** Every community package is pinned to an exact version
  (`npm:pi-lens@4.6.2`, not `^4` or `latest`). Pins live in two places that must
  stay in sync: `settings/settings.json.example` → `packages[]`, and
  `install.sh` → `PACKAGES[]`.
- **Dev tooling is pinned too** (`typescript`, `vitest` in `package.json`
  `devDependencies`, installed `--save-exact`). The lockfile pins the full tree.
- **pi itself** (`@earendil-works/pi-coding-agent`) is an exact devDependency.
  It is bumped via the in-place update flow (poll npm, `--save-exact`, transcript
  log), never floated.
- **Bump a pin only after reading that package's changelog.** A version bump is a
  behavior change until proven otherwise. The regression suite (`npm test` +
  `npm run typecheck`) is the loud gate that must stay green across a bump; if a
  bump breaks a test, the bump is reverted or the breakage is understood first.
- **One per capability slot.** Bumping never means adding a second package for a
  slot that already has one (one compaction engine, one footer, one subagent
  suite — PLAN.md §7/§9).

## Install-time posture

- **`--ignore-scripts` everywhere.** `install.sh` runs `npm install
  --ignore-scripts`; the CI workflow runs `npm ci --ignore-scripts`; the
  `agent-browser` CLI was installed `--ignore-scripts` too. No lifecycle script
  (`preinstall`/`install`/`postinstall`) runs without an explicit, reviewed
  decision. (`pi install` also blocks install scripts by default.)
- **Source review before first install.** Before adopting a new package, fetch and
  read its tarball: lifecycle scripts, `child_process`/network usage, and native
  binaries. This was done for all 12 Phase-2 candidates and the `agent-browser`
  CLI (Phase 2 report §3) — e.g. confirming `zigpty` ships in-tarball prebuilt
  binaries and that `agent-browser`'s postinstall only links the platform binary.
- **npmscan in CI.** `.github/workflows/npmscan.yml` runs the commit-pinned
  `NPMscan/npmscan-action` (v1.4.1) on PRs touching `package.json` /
  `package-lock.json`. It flags newly added install scripts, repointed/swapped
  tarballs, `overrides` changes, and known vulnerabilities in newly introduced
  versions. The action version is itself pinned (do not float a security tool).
  `scripts/ci.sh` adds a local lockfile-integrity guard (every entry must carry
  `resolved` + `integrity`) for when no git remote exists.
- **npmscan runs in warn mode (intentional).** `mode: warn` +
  `fail-on-error: false`: findings comment on the PR but do not block the merge,
  matching little-coder's posture — a security scan should inform, not silently
  gate, while the pin set is small and hand-reviewed. To make it a hard gate, set
  `fail-on-error: true` in `.github/workflows/npmscan.yml` (PLAN.md §11 finding
  22). It is `pull_request`-triggered on manifest paths only, so it fires on the
  first PR touching `package.json`/`package-lock.json`, not on direct pushes.

## Runtime backstops (defense in depth)

Pinning is prevention; these are detection/response if something still goes wrong:

- **cc-safety-net** (`checkCommand`) parses commands and denies destructive
  patterns (`rm -rf /`, secret reads). It is a *parser*, not a sandbox.
- **approval-gate** owns the pause-and-ask triggers (sudo, missing app, denied,
  URL allowlist), fails closed headless, and treats re-routing the same effect
  through another interpreter as the same denial.
- **url-gate** judges the endpoint actually dialed and fails closed on unlisted
  hosts.
- **pi-sandbox** (OS-level bash sandbox) is an opt-in profile flag for untrusted
  repos, because the security tools above are not sandboxes (cc-safety-net's
  README says so explicitly).

## Bumping a pin — checklist

1. Read the package's changelog / release notes for the target version.
2. Confirm it still fits its capability slot (no second package for the slot).
3. Update the exact pin in **both** `settings/settings.json.example` and
   `install.sh` `PACKAGES[]` (and `package.json` for dev tooling).
4. `./install.sh` (reinstalls the pinned set). NOTE: agent-dir config files are
   **write-once** (PLAN.md §11 finding 6) — a new pin added to
   `settings.json.example` will NOT reach an existing `settings.json`; merge the
   new `packages[]` entry into the live file by hand (or delete it and re-run
   the installer to re-materialise defaults).
5. `npm test` + `npm run typecheck` green; re-run the `getAllTools()` dump to
   confirm the tool surface still loads with **no conflicts**.
6. If anything regresses, revert the pin and investigate before retrying.

The SearXNG container image is pinned the same way (date-commit tag, never
`latest`); its bump procedure lives in the header of
`launch/pi-harness-searxng.container` (PLAN.md §11 finding 7).