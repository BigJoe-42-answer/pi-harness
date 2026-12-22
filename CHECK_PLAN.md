# pi-harness — CHECK_PLAN: redundancy, staleness & alternatives review

Date: 2026-12-22 · **Status: PLAN ONLY — no findings dispositioned yet.** A separate,
read-only review of the harness, distinct from `PLAN.md` (which plans *building* it)
and `PLAN.md` §11 (which reviewed *code quality & security*). This review asks three
different questions:

1. **Redundancy** — do we carry two things that do the same job, inside the repo or
   across the pinned stack?
2. **Staleness** — what is behind upstream, unmaintained, or simply no longer true
   in the docs?
3. **Alternatives** — is there a better or smaller way to fill a capability slot,
   including **pi-native features** that may now make a pinned package unnecessary?

**Rule for this review: read-only until every finding is dispositioned.** No pin
bumps, no package removals, no code deletion until the finding is written up and
accepted. `PLAN.md` §11's process (finding → fix → test → record) is the model.

---

## 0. How to run this review

```sh
cd /home/fred/Projects/pi-harness
git status --short                      # must be clean before starting
bash scripts/ci.sh                      # baseline: typecheck + 110 tests + lockfile
```

Every claim in a finding must carry **evidence**: a command and its output, a file
path and line, or an upstream URL. "Feels redundant" is not a finding.

Findings are recorded in a table at the bottom of this file using the same shape as
`PLAN.md` §11: `| # | Finding (with evidence) | Disposition |`.

---

## 1. Scope

**In scope**

- The 11 pinned community packages (`settings/settings.json.example` → `packages[]`).
- The 2 harness-owned extensions (`extensions/approval-gate`, `extensions/benchmark-profiles`)
  and `extensions/_shared`.
- The npm dependency used as a library (`cc-safety-net`).
- pi itself (`@earendil-works/pi-coding-agent` devDep) and dev tooling
  (`typescript`, `vitest`).
- The SearXNG container image pin (`launch/pi-harness-searxng.container`).
- Repo hygiene: tracked vs untracked bulk, duplicated config sources, dead code,
  docs that no longer match reality.

**Out of scope**

- Security posture and approval-gate *trigger correctness* — that is `PLAN.md` §11.
- Model/provider choices (`settings/PROFILES.md`).
- Anything under `spike/` and `reports/` except as evidence sources.

---

## 2. Baseline snapshot (captured 2026-12-22)

### 2.1 Pin currency — pinned vs upstream latest

| Package | Pinned | Upstream latest | Behind? | Upstream last modified |
|---|---|---|---|---|
| `pi-subagents` | 0.90.0 | **0.91.0** | **yes** | 2026-12-20 |
| `pi-web-access` | 0.49.0 | 0.49.0 | no | 2026-12-17 |
| `pi-agent-browser-native` | 0.9.90 | **0.9.92** | **yes** | 2026-12-20 |
| `pi-protokoll` | 0.9.14 | 0.9.14 | no | 2026-11-29 |
| `pi-hermes-memory` | 0.13.0 | **0.14.2** | **yes** | 2026-12-21 |
| `@juicesharp/rpiv-todo` | 2.16.0 | 2.16.0 | no | 2026-11-26 |
| `@narumitw/pi-plan-mode` | 0.67.0 | **0.68.0** | **yes** | 2026-12-21 |
| `pi-checkpoints` | 0.1.1 | 0.1.1 | no | **2026-10-24** |
| `pi-background` | 0.4.19 | 0.4.19 | no | 2026-12-17 |
| `pi-interactive-shell` | 0.18.0 | 0.18.0 | no | **2026-10-28** |
| `pi-lens` | 4.6.2 | **4.7.0** | **yes** | 2026-12-19 |
| `@earendil-works/pi-coding-agent` | 1.10.0 | **1.11.0** | **yes** | 2026-12-21 |
| `cc-safety-net` (library) | 2.10.1 | **2.10.3** | **yes** | 2026-12-22 |

Reproduce:

```sh
for p in pi-subagents pi-web-access pi-agent-browser-native pi-protokoll \
         pi-hermes-memory @juicesharp/rpiv-todo @narumitw/pi-plan-mode \
         pi-checkpoints pi-background pi-interactive-shell pi-lens \
         @earendil-works/pi-coding-agent cc-safety-net; do
  printf "%-34s latest=%-10s modified=%s\n" "$p" \
    "$(npm view "$p" version)" "$(npm view "$p" time.modified | cut -dT -f1)"
done
```

**Reading:** 7 of 13 are behind, none by a major. Two are *current but quiet*
(`pi-checkpoints` 0.1.1, `pi-interactive-shell` 0.18.0 — last touched ~2 months ago).
Being behind is **not** automatically a defect: `docs/PINNING.md` requires reading
the changelog before any bump. WP-C1 turns "behind" into a per-package decision.

### 2.2 Capability slots currently filled

| Slot | Filled by | Owned by |
|---|---|---|
| Delegation / subagents | `pi-subagents` | community |
| Web search + fetch | `pi-web-access` (+ SearXNG quadlet) | community |
| Browser automation | `pi-agent-browser-native` | community |
| Compaction | `pi-protokoll` | community |
| Memory + session search | `pi-hermes-memory` | community |
| Todo | `@juicesharp/rpiv-todo` | community |
| Plan mode | `@narumitw/pi-plan-mode` | community |
| Checkpoints | `pi-checkpoints` | community |
| Background jobs | `pi-background` | community |
| Interactive CLI | `pi-interactive-shell` | community |
| Code intelligence | `pi-lens` | community |
| Command safety | `extensions/approval-gate` (+ `cc-safety-net` as a library) | **harness** |
| Per-model profiles | `extensions/benchmark-profiles` | **harness** |

Tool surface baseline: **46 tools, no conflicts** (`PLAN.md` §0). Re-measure with
`spike/extensions/dump-tools.ts` — do not ask the model to list its own tools.

---

## 3. Work packages

### WP-C1 — Pin currency & maintenance health (staleness)

For each of the 13 entries in §2.1, produce one row: **bump / hold / replace**, with
the changelog URL read and the reason.

- Read the changelog for the 7 behind packages. Classify each delta: patch (deps,
  fixes), minor (new tools/flags), or behavior change to a tool the harness relies on.
- Flag any package whose upstream has **moved to a different maintainer, changed
  license, or added install scripts** (`npm view <p> scripts`, `dist.tarball`
  review) — supply-chain, per `docs/PINNING.md`.
- For the two quiet packages (`pi-checkpoints`, `pi-interactive-shell`) record
  open-issue age and last release age; a slot filled by an abandoned package is a
  finding even while the pin is current.
- Check the SearXNG image tag `2026.12.18-d370bd309` against
  <https://hub.docker.com/r/searxng/searxng/tags>; record whether a newer
  date-commit tag exists and whether its digest is recorded.

**Exit:** a 13-row decision table appended to §6. No bumps applied yet.

### WP-C2 — Redundancy inside the harness (repo-level)

Known candidates to confirm or clear, each with file:line evidence:

1. **Two copies of the pin list.** `settings/settings.json.example` → `packages[]`
   and `install.sh` → `PACKAGES[]` (line 48) must stay in sync by hand
   (`docs/PINNING.md` says so explicitly). **Verified 2026-12-22: no test guards the
   sync** — `grep -rn "PACKAGES\|packages\[\]" test/` returns nothing. A single
   source of truth (installer reads the example, or a shared `packages.json`) is a
   candidate; the missing guard is a finding on its own.
2. **Escalation logic in two places.** `extensions/approval-gate/shell.ts`
   (`ESCALATION_BINARIES`, `detectEscalation`) vs the `cc-safety-net` library
   approval-gate already calls for destructive commands. Map which checks each
   one actually performs and where they overlap; decide whether one should own it.
3. **Dead/unused exports — CLEARED.** `PLAN.md` §11 finding 14 listed `URL_TOOLS`,
   `currentWhitelistPatterns`, `clearSessionAllowed`, `sessionAllowedHostList` as
   exported-but-unused. **Verified 2026-12-22: all four are gone** — no declaration
   and no use anywhere in `extensions/` or `test/`. Finding 14 is closed; §11 should
   say so (WP-C5).
4. **Dead helper module — CONFIRMED.** `extensions/_shared/width.ts` (118 lines,
   5 exports: `stripAnsi`, `charWidth`, `visibleWidth`, `truncateLineToWidth`,
   `terminalColumns`) is imported by **nothing** — `grep -rn "width"
   extensions/approval-gate/*.ts extensions/benchmark-profiles/*.ts` is empty; its
   only consumer is `test/width.test.ts`. Dead code kept alive by its own test.
   Decide: delete both, or wire it into the TUI dialogs that need width handling.
5. **Tracked vs bulk artifacts.** `spike/` is 261 MB on disk (168 MB `spike/pi`,
   93 MB `spike/agent`) but only 6 files are tracked; `.gitignore` already excludes
   `spike/agent/` and `spike/bakeoff/`. Confirm nothing else large is tracked and
   that the 6 tracked spike files are still referenced by the docs
   (`spike/extensions/dump-tools.ts` is cited in `PLAN.md` §0).
6. **Config example sprawl.** 10 files in `settings/`. For each: is it
   materialised by `install.sh`, read by something at runtime, and documented?
   An example nothing reads is a finding.

**Exit:** each candidate marked **redundant / not redundant / needs decision**, with
evidence.

### WP-C3 — pi-native features vs pinned packages (alternatives)

The highest-value question: **does pi 1.11 now provide natively what a pinned
package provides?** For each slot in §2.2, check the pi changelog and
`getAllTools()` dump for a native equivalent, and record: *package still needed /
native covers it / native partially covers it*.

Priority order (largest pin mass and most likely native overlap first):

1. **Todo** — `@juicesharp/rpiv-todo`. Does pi ship a native todo/task tool?
2. **Plan mode** — `@narumitw/pi-plan-mode`. Native plan-mode contract?
3. **Background jobs** — `pi-background`. Native backgrounding?
4. **Memory / session search** — `pi-hermes-memory`. Native memory?
5. **Checkpoints** — `pi-checkpoints` (0.1.1, quietest package in the stack).
   Native checkpoint/undo?
6. **Subagents** — `pi-subagents`. Native delegation?

Method: dump the tool surface with only the package removed
(`-e` the harness extensions, drop one pin) and diff against the 46-tool baseline.
A package is a removal candidate only if **no harness skill, doc, or test references
the tools it provides** — grep `skills/`, `PLAN.md`, `test/` for each tool name.

**Exit:** per-slot verdict with the tool-name diff attached. Removals are *proposed*,
not executed.

### WP-C4 — Better alternatives for weak slots (alternatives)

Only for slots where WP-C1 found the package quiet/abandoned or WP-C3 found native
partial coverage. For each, list 2–3 real candidates with stars, last-push, and
license — the same evidence shape as `PLAN.md` §3 — and run the existing bake-off
method (`spike/bakeoff/`) if a swap is plausible. Do not adopt anything in this
review; produce a recommendation table.

### WP-C5 — Documentation currency (staleness)

Docs drift is a redundancy: two documents claiming different truths.

- `PLAN.md` is 650+ lines with phase reports and a remediation log. Does the
  **§0 quick reference** still match reality (pi version, tool count, test count,
  agent-dir contents, package count)? It currently says "11 exact-pinned community
  packages" and "46 tools" — re-verify both.
- `README.md` status line vs `PLAN.md` §0 status line — same numbers?
- `docs/PINNING.md` claims pins live in two places that "must stay in sync" —
  cross-check against WP-C2 item 1.
- Any finding in `PLAN.md` §11 marked fixed that is not, or marked open that was
  fixed since (findings 26–28 are the newest; check 1–25 for stale status).
- `settings/settings.json.example` `_comment` block: it documents exclusions
  (`pi-session-recall`, `pi-lsp`) and a "Phase 2 stack" — still accurate?

**Exit:** a list of doc statements that are wrong, each with the correct value and
the command that proves it.

### WP-C6 — Synthesis & decision memo

Merge WP-C1…C5 into one short memo: what to bump, what to drop, what to consolidate,
what to leave alone and why. Order by (risk of change) × (value of change). This is
the only output the user has to read.

---

## 4. Explicit non-goals

- No pin bumps, package removals, or refactors during the review.
- No new capability slots.
- No re-litigating `PLAN.md` §2 selection criteria or the locked decisions in §0.
- No benchmarking of models.

---

## 5. Verification gates

A finding is only accepted if it survives:

```sh
bash scripts/ci.sh                     # baseline stays green throughout
./node_modules/.bin/pi -e spike/extensions/dump-tools.ts   # tool surface diff for WP-C3
grep -rn "<tool name>" skills/ PLAN.md test/ extensions/   # before proposing any removal
```

If a proposed removal changes the tool count, `PLAN.md` §0's "46 tools" must be
updated in the same change that lands the removal.

---

## 6. Findings

_Empty — to be filled by WP-C1…C5._

| # | Finding (evidence) | Disposition |
|---|---|---|
