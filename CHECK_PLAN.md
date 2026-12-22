# pi-harness — CHECK_PLAN: redundancy, staleness & alternatives review

Date: 2026-12-22 · **Status: REVIEW COMPLETE — all findings dispositioned 2026-12-22 (see §6, WP-C6 memo).** A separate,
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
- The 3 harness-owned extensions (`extensions/approval-gate`, `extensions/benchmark-profiles`,
  `extensions/serving-model`)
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
| Served-model visibility | `extensions/serving-model` | **harness** |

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

_Filled by WP-C1…C5 on 2026-12-22. Baseline stayed green throughout
(`git status --short` clean; `bash scripts/ci.sh` → typecheck ok, 110/110 tests,
206/206 lockfile entries)._

### WP-C1 — Pin currency decision table (13 rows)

Changelogs read from the published tarballs (`npm pack` → `package/CHANGELOG.md`)
and GitHub releases; the `npm view` loop output matches §2.1 exactly (re-run 2026-12-22).

| Package | Pinned → latest | Delta class | Decision | Reason (evidence) |
|---|---|---|---|---|
| `pi-subagents` | 0.90.0 → 0.91.0 | **minor, BREAKING tool surface** | bump (follow-up) | CHANGELOG 0.91.0: one `subagent` tool → nine tools + tool-search-loaded extras. Harness refs the name `subagent` (`test/approval-gate.test.ts:45`; PLAN.md §0 count) → bump must re-dump tools and update §0 in the same change. |
| `pi-web-access` | 0.49.0 (current) | — | hold | Up to date; modified 2026-12-17. |
| `pi-agent-browser-native` | 0.9.90 → 0.9.92 | patch ×2 | bump (follow-up) | 0.9.91 test-daemon/host-compat fixes; 0.9.92 lazy browser/search tool loading + skip unused cleanup (PR #519). No `agent_browser` semantics change. |
| `pi-protokoll` | 0.9.14 (current) | — | hold | Up to date; modified 2026-11-29. |
| `pi-hermes-memory` | 0.13.0 → 0.14.2 | minor ×3, 2 breaking | bump (follow-up) | 0.14.0 write-verify-on-disk + shutdown fixes; 0.14.1 wide-char/oh-my-pi fixes; 0.14.2 **breaking**: lazy `session_search` no longer waits for history import (results flag incomplete history). Harness relies on `session_search` — acceptable, note at bump. |
| `@juicesharp/rpiv-todo` | 2.16.0 (current) | — | hold | Up to date; modified 2026-11-26. |
| `@narumitw/pi-plan-mode` | 0.67.0 → 0.68.0 | minor (UI only) | bump (follow-up) | 0.68.0 = Plan-widget compaction + scrollbar (PR #2349). No tool/contract change. |
| `pi-checkpoints` | 0.1.1 (current, quiet) | — | hold + watch | Last release 2026-10-24 (~2 months). Repo `pringled/pi-extensions` pushed 2026-12-22, 1 open issue → maintained, just stable. Not a finding. |
| `pi-background` | 0.4.19 (current) | — | hold | Up to date; modified 2026-12-17. |
| `pi-interactive-shell` | 0.18.0 (current, quiet) | — | hold + watch | Last release AND last push 2026-10-28 (~2 months silent); 7 open issues, newest 2026-11-23 (#100). Quietest repo in the stack → WP-C4 checked alternatives (none better). |
| `pi-lens` | 4.6.2 → 4.7.0 | patch (44 fixes) | bump (follow-up) | CHANGELOG-USER 4.7.0: "44 fixes, 3 other changes" (release v4.7.0). No new tools. |
| `@earendil-works/pi-coding-agent` | 1.10.0 → 1.11.0 | minor (devDep) | bump (follow-up) | CHANGELOG 1.11.0: no Breaking section (breaking was 1.10.0); Added/Changed/Fixed only. No tool-surface change. |
| `cc-safety-net` | 2.10.1 → 2.10.3 | patch ×2, **security** | **bump — priority** | 2.10.2 `git -C` path-resolution fix; 2.10.3 closes a secret-protection bypass: `find -P .env -type f -exec cat {} +` was **allowed** at 2.10.1 (measured live via `cc-safety-net/api checkCommand` → `allow`; v2.10.3 release notes deny it). approval-gate delegates destructive/secret checks to this library → highest-value bump. |

Supply-chain check: `npm view <p> scripts` for all 13 — **no
`preinstall`/`install`/`postinstall` lifecycle scripts** on any pinned package
(dev-only `prepare`/`prepublishOnly` exist in pi-lens, pi-agent-browser-native,
cc-safety-net; `prepare` does not run for registry installs). No maintainer or
license change observed in the changelogs read. `docs/PINNING.md`
`--ignore-scripts` posture holds.

SearXNG image: pin `2026.12.18-d370bd309` with digest recorded
(`launch/pi-harness-searxng.container:25,31,34`). Docker Hub API (2026-12-22)
shows newer date-commit tags — newest `2026.12.22-3d7dbb6a3` — so a bump
candidate exists; the pin is 4 days old and the bump procedure is documented in
the file. Not a defect.

### WP-C2 — Repo redundancy findings

| # | Finding (evidence) | Disposition |
|---|---|---|
| C2-1 | **Pin list duplicated with no sync guard** — `install.sh:48` `PACKAGES[]` and `settings/settings.json.example` → `packages[]` carry the same 11 pins (verified identical 2026-12-22); `grep -rn "PACKAGES\|packages\[\]" test/` → empty. `docs/PINNING.md:26-28` says the two "must stay in sync" by hand. | **Redundant (guard missing) — accepted.** Follow-up: add a vitest guard that parses both lists and asserts equality (cheapest fix; single-source refactor optional). |
| C2-2 | **Escalation logic NOT redundant** — `extensions/approval-gate/shell.ts:168,234` (`ESCALATION_BINARIES`, `detectEscalation`) vs `cc-safety-net` `checkCommand`: measured live on the pinned 2.10.1 — `sudo rm -rf /tmp/x`, `doas reboot`, `su - root`, `pkexec apt update` all → **allow**; only `rm -rf /home/fred` → deny. cc-safety-net covers destructive commands, not privilege escalation. | **Not redundant — keep both.** The split is deliberate and documented in `shell.ts:16-20`. |
| C2-3 | **PLAN.md §11 finding 14 closed** — `grep -rn "URL_TOOLS\|currentWhitelistPatterns\|clearSessionAllowed\|sessionAllowedHostList" extensions/ test/` → empty; all four declarations and uses are gone (WP-7 remediation, PLAN.md:593-595). | **Closed.** §11 table row 14 should say so (WP-C5 doc fix). |
| C2-4 | **Dead helper module** — `extensions/_shared/width.ts` (118 lines, 5 exports) has no importer: `grep -rn "width" extensions/ test/ --include="*.ts" -l` → only `width.ts` itself and `test/width.test.ts`. Its only consumer is its own 12-test file. | **Dead code — needs decision.** Delete both, or wire into TUI dialogs. Not deleted during review (read-only rule). |
| C2-5 | **Tracked bulk — clear.** Largest tracked file is `package-lock.json` (112 KB); `spike/pi` is 168 MB on disk but only `package.json` + `package-lock.json` are tracked; all 6 tracked spike files are cited by docs (`dump-tools.ts` in PLAN.md §0/README, `sudo-probe.ts` in PLAN.md/phase-1 report, `bakeoff-probe.ts` in phase-2 report). | **Not redundant — no action.** |
| C2-6 | **Config example sprawl — clear.** All 10 `settings/` files are materialised by `install.sh` (`copy_example`) or documented (`PROFILES.md` in README/PLAN). No orphan examples. | **Not redundant — no action.** |

### WP-C3 — pi-native overlap per slot

Method: `./node_modules/.bin/pi -e spike/extensions/dump-tools.ts -p noop` with
`PI_CODING_AGENT_DIR` pointed at a copy of the live agent dir. Full stack:
**244 tools = 49 non-MCP + 195 FreeCAD MCP**. With `packages[]` emptied and
`mcp.json` removed: **10 native tools** (`bash`, `codemode`, `edit`, `find`,
`grep`, `ls`, `powershell`, `read`, `tool_search`, `write`). pi 1.11.0's
CHANGELOG (read in full) adds no todo/plan/background/memory/checkpoint/subagent
tool.

| Slot | Verdict | Evidence |
|---|---|---|
| Todo (`rpiv-todo`) | package still needed | `todo` absent from the 10-tool native dump |
| Plan mode (`pi-plan-mode`) | package still needed | `plan_mode_complete`/`plan_mode_question` absent natively |
| Background (`pi-background`) | package still needed | `bg_run`/`bg_status`/`bg_kill`/`bg_wait` absent natively |
| Memory/session-search (`pi-hermes-memory`) | package still needed | `memory_*`, `session_search`, `skill_manage` absent natively |
| Checkpoints (`pi-checkpoints`) | package still needed (0 tools) | registers no tools; wraps pi's native `/tree` + file rewind — slot is a *workflow*, not a tool |
| Subagents (`pi-subagents`) | package still needed | `subagent*`, `contact_supervisor` absent natively |

**No removal candidates.** The 49-vs-46 delta is the 3 pi-native MCP-client tools
(`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`), which
appear because `mcp.json` is now materialised (PLAN.md §11 finding 27) — see C5-1.

### WP-C4 — Alternatives for weak slots

Only the two quiet packages qualified (WP-C1: no native partial coverage anywhere).

| Slot | Candidates (npm view, 2026-12-22) | Recommendation |
|---|---|---|
| Checkpoints | `pi-undo` 0.1.0 (last 2026-07-18, dead), `pi-session-checkpoint` (does not exist), `pi-pty` (does not exist) | **Keep `pi-checkpoints`** — no live alternative; its own repo is active (pushed 2026-12-22). |
| Interactive CLI | `pi-terminal` 0.1.1 (last 2026-03-13, dead), `pi-pty` (does not exist) | **Keep `pi-interactive-shell`** — quiet upstream (615 stars, 7 open issues) but no better candidate; re-check at next review. |

### WP-C5 — Documentation currency

| # | Finding (evidence) | Disposition |
|---|---|---|
| C5-1 | **"46 tools" is stale.** PLAN.md:7, README.md:14 and the `settings.json.example` `_comment` say 46; the live dump is **49 non-MCP + 195 MCP = 244** (delta = 3 native MCP-client tools from the materialised `mcp.json`, finding 27). | **Wrong — corrected in the review commit** (PLAN.md §0, README status, `_comment`). |
| C5-2 | **"11 exact-pinned community packages" correct** — both pin lists hold exactly 11 entries (verified via `python3 json.load` + `install.sh:48`). | Correct — no change. |
| C5-3 | **"110/110 tests" correct** — `bash scripts/ci.sh` → `Tests 110 passed (110)`. | Correct — no change. |
| C5-4 | **pi 1.10.0 claim correct** — devDep pinned 1.10.0 (`package.json`); 1.11.0 exists (WP-C1 bump candidate). | Correct — no change. |
| C5-5 | **§11 finding 14 status stale** — table row 14 (PLAN.md:376) still reads "Remove or wire them"; the four symbols are gone (C2-3). | **Corrected in the review commit** — marked closed. |
| C5-6 | `settings.json.example` `_comment` exclusions still accurate — pi-session-recall conflict and pi-lsp bake-off loss are historical facts still cited in README; "Phase 2 stack" list matches the 11 pins. | Correct — no change (except the 46-tool sentence, C5-1). |

## WP-C6 — Synthesis & decision memo (2026-12-22)

**Bump (follow-up commit after this review; all changelogs read):**
1. **`cc-safety-net` 2.10.1 → 2.10.3 — do first.** The pinned version has a live
   secret-protection bypass (`find -P .env -exec cat {} +` → allow, measured);
   2.10.3 closes it. Low risk (patch), high value (it is the approval-gate's parser).
2. **`pi-lens` 4.6.2 → 4.7.0** (44 fixes), **`pi-agent-browser-native` 0.9.90 →
   0.9.92** (lazy tool loading), **`@narumitw/pi-plan-mode` 0.67.0 → 0.68.0**
   (UI only), **`pi-hermes-memory` 0.13.0 → 0.14.2** (write-verify + shutdown
   fixes; note the lazy-`session_search` breaking change), **pi devDep 1.10.0 →
   1.11.0** (no breaking section). All low risk.
3. **`pi-subagents` 0.90.0 → 0.91.0 — bump last, deliberately.** It is a
   breaking tool-surface change (one `subagent` tool → nine); the bump must
   re-run the `getAllTools()` dump and update PLAN.md §0's tool count in the
   same change, and audit the `subagent` name in `test/approval-gate.test.ts:45`
   and any permission rules.

**Hold:** `pi-web-access`, `pi-protokoll`, `rpiv-todo`, `pi-background` (current);
`pi-checkpoints`, `pi-interactive-shell` (current but quiet — watch, no better
alternative exists, WP-C4). SearXNG image: newer tag `2026.12.22-3d7dbb6a3`
exists; bump per the documented procedure when convenient.

**Consolidate:** add a vitest guard asserting `install.sh` `PACKAGES[]` ==
`settings.json.example` `packages[]` (C2-1) — cheap, closes the only unguarded
duplication.

**Drop / decide:** `extensions/_shared/width.ts` + `test/width.test.ts` are dead
(C2-4) — delete both or wire into the TUI dialogs; needs an operator decision,
not applied in this review.

**Leave alone:** escalation detection vs cc-safety-net (complementary, measured);
spike tracking; settings examples; all six capability packages (no pi-native
overlap — native surface is 10 tools).

**Docs:** "46 tools" was stale (actual 49 non-MCP + 195 MCP); fixed in this
commit along with the §11 finding-14 closure.

### Follow-ups landed (after the review commit, 2026-12-22)

- `6926699` cc-safety-net 2.10.1 → 2.10.3 (security bypass closed, measured).
- `56c8160` pin-sync guard test (C2-1); suite now 112/112.
- `a626aa3` routine bumps: pi-agent-browser-native 0.9.92, pi-hermes-memory
  0.14.2, pi-plan-mode 0.68.0, pi-lens 4.7.0, pi devDep 1.11.0.
- `290c7be` pi-subagents 0.90.0 → 0.91.0; re-dumped live: **66 non-MCP /
  261 total** (23 subagent-family tools); PLAN §0 + README + `_comment`
  counts updated in the same change.

Landed after the memo: `023f6b6` removed dead `width.ts` + its test
(C2-4, suite 112 -> 100); SearXNG pin bumped to `2026.12.22-3d7dbb6a3`
after reviewing the 6-commit window (includes security fix #7078).
Landed after the memo: `serving-model` extension (2026-12-23) — the strata
server (llama.cpp + llamaswap) was serving `qwen3.8-flash-next-iq3_s` while
`models.json` pinned `qwen4-35b-a3b-ud-q6_k_xl`; pi's footer only shows the
CONFIGURED id, so the TUI named a model the server was not answering with. The
extension queries the active provider's `/models` (session start, model switch,
per turn, `/serving`) and shows the SERVED model in the footer, warning on
mismatch. Suite 100 → 111.
Landed after the memo: startup-freeze root cause found (2026-12-23, user
measured 91s frozen terminal before pi painted): quadlet's
`Wants=podman-user-wait-network-online.service` loops `until systemctl
is-active network-online.target` — never true here — so every COLD start of
pi-harness-searxng paid the full 90s TimeoutStartSec before the container
began (journal: stop 17:01:56 → wait-unit timeout 17:03:29 → container up
<1s). Fix: `launch/podman-wait-network-online.override.conf` caps the wait
unit at 2s (installed by install.sh) + launcher starts the unit with
`--no-block`; cold start re-measured at 3.1s. The earlier "70s" report was
the same penalty.
Landed after the memo: live agent dir reinstalled to the repo pins
(live `settings.json` packages[] == `settings.json.example`, verified);
tool surface re-dumped after the reinstall: still **66 non-MCP / 261
total**; SearXNG unit restarted on `2026.12.22-3d7dbb6a3`, JSON search
verified. Still open: watch `pi-interactive-shell` upstream activity.
