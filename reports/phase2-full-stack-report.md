# Phase 2 — Full Stack Report

**Project:** pi-harness · **Phase:** 2 (full stack, PLAN.md §8) · **Date:** 2026-12-18
**Environment:** pi `@earendil-works/pi-coding-agent@1.10.0` · Node 26.15.0 (native
type-stripping, `node --test`) · local model via strata
(`http://192.168.40.112:8080/v1`, model `qwen4-35b-a3b-ud-q6_k_xl`, single slot,
262,144-token context).

Phase 2 adopts the remaining community extension packages (one per capability slot,
§9), splits local-vs-frontier profiles, measures protokoll compaction, runs the
lens/LSP bake-off, smoke-tests the browser CLI, and lands `skills/`. Everything is
supply-chain reviewed before install, exact-version pinned, and evidence-backed.

**Headline:** 11 packages adopted, **46 tools, no conflicts**, 69/69 tests green,
two profiles documented + regression-tested, protokoll compaction measured on the
local model (outcome `protocol`), lens won the bake-off 8/9 vs 7/9, the browser
smoke-test passed end-to-end, and both Phase-2 skills are deployed + discovered.

---

## 1. Adopted stack (11 packages, exact pins)

One extension per capability slot (§7 loading policy: explicit pins, nothing
auto-loaded from a cwd). Pinned in `settings/settings.json.example` `packages[]`
and `install.sh` `PACKAGES[]`.

| Slot | Package | Pin |
|---|---|---|
| sub-agents | `pi-subagents` | 0.90.0 |
| web fetch/search | `pi-web-access` | 0.49.0 |
| browser | `pi-agent-browser-native` | 0.9.90 |
| compaction | `pi-protokoll` | 0.9.14 |
| memory + session-search | `pi-hermes-memory` | 0.13.0 |
| todo | `@juicesharp/rpiv-todo` | 2.16.0 |
| plan mode | `@narumitw/pi-plan-mode` | 0.67.0 |
| checkpoints | `pi-checkpoints` | 0.1.1 |
| background jobs | `pi-background` | 0.4.19 |
| interactive shell | `pi-interactive-shell` | 0.18.0 |
| code intelligence | `pi-lens` | 4.6.2 |

The harness's own extensions (`approval-gate`, `benchmark-profiles`) are **not**
pi packages — the launcher loads them with `-e` flags; `cc-safety-net` is a repo
npm dependency used as a library by `approval-gate`.

## 2. Exclusions (with evidence)

- **`@ogulcancelik/pi-session-recall@1.0.8` — rejected on a hard tool-name
  conflict.** Its `session_search` tool collides with `pi-hermes-memory`'s
  `session_search`. pi **aborts the entire session** on a tool-name conflict
  (fail-loud, no silent partial state) — verified by installing both. pi-hermes's
  FTS5-backed `session_search` already covers the recall slot, so session-recall
  was removed. (Evidence: batch-2 install failure → 38 tools after removal.)
- **`@narumitw/pi-lsp@0.49.14` — lost the lens/LSP bake-off (§6).** 7/9 vs
  pi-lens's 8/9 planted-error recall, plus a BYO-server setup burden (pi-lens
  self-manages typescript/Pyright/clang with zero setup). Removed via `pi remove`.

## 3. Supply-chain review (§9)

Policy: `--ignore-scripts` everywhere; review source before first install of any
new package.

- Fetched + extracted **12 candidate tarballs** into `/tmp/pkg-review` (no install
  anywhere; only `test`/`build`/`lint`/`prepack`, which don't run on a registry
  install). Scanned for `child_process`/network: only benign uses (`rg`/`grep`
  fallback in session-recall, `git rev-parse` in pi-memo, a detached watchdog
  child in hermes). No suspicious outbound calls.
- **`zigpty`** (native dep of `pi-interactive-shell`) ships **prebuilt `.node`
  binaries for all platforms in-tarball** → safe under `--ignore-scripts`.
- `pi install` blocks install scripts by default (npm warn / install-scripts
  review flow), so the `--ignore-scripts` posture holds for the pi packages.
- **`agent-browser@0.45.1`** (vercel-labs): reviewed `scripts/postinstall.js` —
  it only links the platform's prebuilt binary (optionalDependency
  `@agent-browser/cli-linux-x64-gnu`), with a GitHub-release fallback download
  *only if* that package is missing, and it **explicitly supports
  `--ignore-scripts`** (the launcher `bin/agent-browser.js` self-links on first
  run). Installed `--ignore-scripts` to `~/.local` (user space; the npm global
  prefix is `/usr`, which would need sudo). See §8.

## 4. Tool surface & conflict history

| Stage | Tools | Conflicts |
|---|---:|---|
| Phase 1 baseline (MVP) | 22 | none |
| Batch 1 installs | 34 | none |
| Batch 2 (with session-recall) | — | **hard failure** (`session_search` collision → pi aborts) |
| After removing session-recall | 38 | none |
| + pi-lens (15 tools) | 53 → trimmed | none after trim |
| **Final (lens trimmed by 5)** | **46** | **none** |

pi-lens registers 15 tools; five were disabled via `tools.<name>.enabled:false` in
the global config (`ast_grep_replace`, `ast_grep_outline`, `module_report`,
`project_report`, `effective_config`) to keep the surface lean. Skills add **zero**
tools (they are prompt content — §9). Final surface verified live on strata:
`TOOLS-DUMP [46]`, no conflicts.

## 5. Local-vs-frontier profile split

Documented in `settings/PROFILES.md`; enforced by the `benchmark-profiles`
extension reading the `harness` block of `settings.json`.

- `harness.model_profiles` uses **prefix keys** (not globs): `"strata/"` →
  `{ "temperature": 0.2 }`; `"anthropic/"` and `"openai/"` → `{}` (no temperature —
  hosted reasoning models **400** on it). Prefix match, verified.
- `settings/hermes-memory-config.json`: `reviewEnabled:false`,
  `correctionDetection:false`. Both features spawn child pi requests on the session
  model — unacceptable on a **one-slot** strata server (they would contend with the
  main prompt).
- **4 regression tests** pin the split + the prefix-match lesson
  (`test/benchmark-profiles.test.ts`).
- Live verification: strata accepts the injected `temperature: 0.2` (exit 0, no 400).

## 6. lens/LSP bake-off

**Method.** Planted-error fixtures — preserved in `spike/bakeoff/fixtures/` (`err.ts`
3 errors, `err.py` syntax+undefined, `err-lint.py` undefined+unused-import, `err.c`
2 errors) — plus a deterministic probe extension (`spike/extensions/bakeoff-probe.ts`)
that uses `ctx.executeTool`, so results don't depend on model compliance. Raw probe
output is preserved as evidence in `spike/bakeoff/results-lens.json` /
`results-lsp.json`.

**Result: pi-lens 8/9, pi-lsp 7/9** planted errors recalled.

- pi-lens **self-manages** typescript/Pyright/clang servers (zero setup) and is
  fault-tolerant on syntax-broken files.
- pi-lsp's ruff **bails on unparseable files**; it also hit a real incompatibility —
  TypeScript 7.x ships no `tsserver.js` (had to pin `typescript@5.9.3` for a fair
  test) — and carries a BYO-server setup burden.

**Decision: pi-lens wins.** pi-lsp removed via `pi remove`; lens surface trimmed
(§4) to land the 46-tool stack.

## 7. protokoll compaction — measured on the local model

**Mechanism.** pi's threshold auto-compaction (`context > contextWindow −
reserveTokens`, default reserve 16,384) fires in the post-run loop — including
headless `-p` mode — and protokoll hooks `session_before_compact` to take over
(`outcome: "protocol"`). There is **no lower-threshold knob in `protokoll.json`**;
the way to exercise it fast is to lower the provider `contextWindow` or raise
`reserveTokens` (tested by temporarily lowering strata's window to 50,000 / 47,000,
restored after each run).

**Measurements** (session JSONL `protokoll-compact` + `protokoll-compact-after`
entries):

| | Meas. 1 (single `-p` turn, 4 files, turn mid-flight) | Meas. 2 (4 turns via `pi -c`) |
|---|---|---|
| outcome | `protocol` | `protocol` |
| tokens before → after | 38,739 → 33,746 (**−4,993, 12.9%**) | 39,275 → 34,319 (**−4,956, 12.6%**) |
| duration | 4,450 ms | **2 ms** (fast path, `steps:[]`) |
| work | record-progress 3,212 ms + review-rules 1,232 ms (model calls — turn was still running) | none — assembled from existing protocol blocks |
| breakdown | systemPrompt 17,266 + summary 380 + keptVerbatim 16,100 | systemPrompt 17,266 + summary 246 + keptVerbatim 16,807 |

**Insights.**
- The **~17.3k system prompt (46 tools + injected context) is the fixed compaction
  floor.** The *conversation-portion* reduction is the meaningful metric: ~23% in
  meas. 1. Overall reduction stays modest because the system prompt can't shrink and
  `keepRecentTurns:3` keeps recent turns verbatim.
- The **2 ms fast path** (meas. 2) is the protocol approach's performance win: when
  turns already carry protocol blocks (inline mode), compaction assembles without
  re-summarizing — versus little-coder's context-watchdog, which triggered pi's
  from-scratch summarization.
- Folding scales with *old* history. These were 1–4-turn sessions (little foldable
  history); a genuinely long session folds many more turns (protokoll's README claims
  213k→35k on long Qwen3.x sessions). A 10+ turn session is expensive to produce on a
  one-slot strata server, so the long-session regime is extrapolated, not measured.
- **vs little-coder's context-watchdog:** the watchdog has **no numeric baseline**
  (behavioral only: 80% trigger, 5-pt margin, 4 chars/token estimate). The plan's
  "compare vs context-watchdog numbers" has no numeric counterpart; protokoll's
  measurement is strictly more informative (exact tokens, per-step timing, outcome,
  cache reads). This is reported honestly rather than forced into a fake comparison.

## 8. Browser smoke-test (agent-browser)

- **Install:** `agent-browser@0.45.1` via
  `npm install -g agent-browser@0.45.1 --ignore-scripts --prefix ~/.local` (user
  space — no sudo; the npm global prefix is `/usr`). Supply-chain reviewed (§3).
- **Runtime:** `agent-browser doctor` all-green — it found the **existing** Playwright
  Chromium (`chromium-1255`, Chrome for Testing 159.0.8154.6), so **no Chrome
  download and no sudo** were needed. Native binary (26 MB) self-linked on first run.
- **CLI standalone:** `open https://example.com` + `snapshot` (real accessibility
  tree) + `close` — all pass.
- **pi-level smoke-test — PASSED end-to-end.** Full 46-tool stack on strata; the
  model invoked the `agent_browser` tool twice — `{"args":["open","https://example.com"]}`
  then `{"args":["get","title"]}` — and the get-title `toolResult` returned
  **"Example Domain" from the browser** (genuine tool use, not recall). The binary was
  located via the documented `PI_AGENT_BROWSER_BIN` env override. Tool names:
  `agent_browser`, `agent_browser_web_search`.

## 9. skills/

Two pi-native Agent Skills (dir + `SKILL.md` with `name`/`description` frontmatter),
ported from little-coder:

- **`skills/research-workflow/`** — evidence-first research workflow. Adapted from
  little-coder's `research_protocol.md` + `cite_before_answer.md`. little-coder's
  `EvidenceAdd`/`EvidenceList` id-ledger is GAIA-benchmark-specific and intentionally
  **not** used; the discipline is preserved via inline URL+snippet citation using the
  harness's actual tools (`websearch` → `webfetch` → `agent_browser`, plus local
  `read`/`grep`).
- **`skills/benchmark-reproduction/`** — reproducible-benchmark methodology distilled
  from little-coder's `docs/benchmark-reproduction.md` (pin the environment; guard
  inference-runner stability — the `keep_alive`/mid-run-replacement degradation that
  costs ~20 pp; sandbox the tests; run ≥2× and report variance; report honestly).

**Discovery (verified against pi source).** pi auto-discovers skills from
`<agent-dir>/skills` (user, `globalBaseDir = agentDir`), `<cwd>/.pi/skills` and
`.agents/skills` (project, needs trust). The settings `skills` array is an
**enable/disable filter** for those auto-discovered dirs (`!exclude` / `+include` /
`-exclude` patterns), **not a path source** — a bare relative path there is a no-op
(verified: it loaded nothing). So `install.sh` **deploys** the repo's `skills/` →
`<agent-dir>/skills` (the registration step). Verified live: both skills appear in
the system prompt's `<available_skills>` (9 total = 2 ours + 7 package-bundled from
pi-subagents/interactive-shell/pi-lens). **3 regression tests** pin existence + valid
frontmatter + name/dir match (`test/skills.test.ts`).

## 10. Cold-start cost

| Config | Prompt tokens | vs PLAN ≤10k guideline |
|---|---:|---|
| Phase 1 MVP (22 tools) | ~5.1k | under |
| Phase 2, 46 tools, no skills | ~17.4k | 1.7× over |
| **Phase 2, 46 tools + 2 skills** | **~17.7k** | **1.8× over** |

The two skills add only **~300 tokens** (~1.7%) — name+description+path go in the
system prompt; full text loads on demand. 17.7k is **6.8% of strata's 262k context**,
so it's comfortable in practice, but it is **~1.8× the PLAN's ≤10k guideline** (which
predates the full stack). Reported honestly, with levers: disable unused tools (lens
already trimmed by 5), rely on `tool_search`/codemode deferral (model-only tools are
already lazy), and frontier models with larger windows. The same ~17.3k system prompt
is also protokoll's compaction floor (§7) — trimming the tool surface improves both.

## 11. Verification status

- **69/69 tests pass** (`node --test test/`, Node 26 native type-stripping): 62
  Phase-1 + 4 profile-split + 3 skills.
- **46 tools, no conflicts**, verified live on strata (`TOOLS-DUMP [46]`).
- strata accepts the local-profile `temperature: 0.2` (no 400).
- protokoll compaction measured (§7); browser smoke-test passed (§8); skills
  discovered (§9).

## 12. Deferred / residual

- **TUI approve/deny interactive test** — needs a human at the keyboard.
- **Frontier battery** (re-run on a frontier model) — blocked on credentials.
- **Cold-start > ≤10k guideline** — documented with levers (§10); comfortable within
  strata's 262k window.
- **Search-provider endpoint gating** — a stated residual gap (PLAN.md §12).
- **Long-session protokoll regime** — extrapolated from 1–4-turn measurements; a
  10+ turn session is expensive on a one-slot server (§7).