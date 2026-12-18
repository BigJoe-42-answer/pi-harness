# Phase 3 — Hardening Report

**Project:** pi-harness · **Phase:** 3 (hardening, PLAN.md §8) · **Date:** 2026-12-18
**Environment:** pi `@earendil-works/pi-coding-agent@1.10.0` · Node 26.15.0 ·
TypeScript **7.1.2** · vitest **5.1.2** · local model via strata
(`http://192.168.40.112:8080/v1`, model `qwen4-35b-a3b-ud-q6_k_xl`, single slot).

Phase 3 hardens the harness for maintenance: a typecheck gate, a real test
runner, CI (GitHub workflows + a local equivalent), the exact-pin /
supply-chain policy doc, a README, and an honest benchmark-reproduction
assessment. All new tooling is exact-pinned and installed `--ignore-scripts`.

**Headline:** typecheck green (`tsc --noEmit`, TS 7, one strict fix), **69/69
tests on vitest**, CI defined (`ci.yml` + `npmscan.yml`) with a local
`scripts/ci.sh` that runs the identical gates plus a lockfile-integrity guard
(**206/206** entries carry `resolved`+`integrity`), exact-pin policy documented
(`docs/PINNING.md`), README written, and benchmark reproduction assessed
honestly — baselines recorded, full run blocked by **verified** environmental
facts (no Docker, no polyglot corpus, single-slot strata, harness hardcoded to
little-coder), **no deltas fabricated**.

---

## 1. Typecheck (`tsc --noEmit`, TypeScript 7.1.2)

`tsconfig.json` is **typecheck-only** (`noEmit` — nothing is emitted; pi runs the
`.ts` extensions directly via Node type-stripping):

- `target: ES2022`, `module: preserve`, `moduleResolution: bundler`,
  `strict: true`, `esModuleInterop`, `skipLibCheck`, `resolveJsonModule`,
  `allowImportingTsExtensions`.
- `include`: `extensions/**/*.ts` + `test/**/*.ts`. `exclude`: `node_modules`,
  `spike/` (Phase-0/2 experimental scratch is not held to the gate).

`npm run typecheck` → **exit 0, no errors**. One strict-mode issue was found and
fixed: `test/benchmark-profiles.test.ts` indexed the optional
`harness.model_profiles` block without a non-null assertion
(`merged.model_profiles["x/y"]` → `merged.model_profiles!["x/y"]`).

## 2. Test runner: `node --test` → vitest 5.1.2

All four test files migrated by swapping the `test` import source
(`node:test` → `vitest`); assertions stay on `node:assert/strict` (vitest runs
them unchanged), so the migration was import-only — no test bodies rewritten.

- `npm test` = `vitest run` → **4 files, 69/69 pass, ~100 ms**.
- `vitest.config.ts` pins `include: ["test/**/*.test.ts"]`, `environment:
  "node"` — `spike/` scratch is never discovered.
- `node --test test/` is **retired** (the `vitest` import does not load under the
  Node runner — expected; vitest is now the single runner). Test-file header
  comments and PLAN.md's current-guidance lines were updated to `npm test`.

`typescript@7.1.2` and `vitest@5.1.2` were added as exact devDependencies
(`--save-exact --ignore-scripts`).

## 3. CI

### 3.1 GitHub workflows (`.github/workflows/`)

| File | Trigger | Steps |
|---|---|---|
| `ci.yml` | push to `main` + PRs | checkout@v5 → setup-node@v5 (node **22** = `engines` floor, npm cache) → `npm ci --ignore-scripts` → `npm run typecheck` → `npm test` |
| `npmscan.yml` | PRs touching `package.json` / `package-lock.json` | commit-pinned `NPMscan/npmscan-action@e2ff8c9…# v1.4.1` (warn mode, comment-on-findings) — flags new install scripts, swapped tarballs, `overrides` changes, new-version vulns |

Both mirror little-coder's CI patterns. **Caveat:** this repo is not yet a git
checkout in the build environment, so these are the CI *definition*; they fire
once a git remote exists (§8).

### 3.2 Local CI (`scripts/ci.sh`)

Because the workflows can't run without a git remote, `scripts/ci.sh` runs the
**identical gates locally** and is the single command for "CI green":

1. `npm run typecheck`
2. `npm test` (vitest)
3. **lockfile-integrity guard** — fails if any `package-lock.json` entry is
   missing its `resolved` URL or `integrity` hash (a lockfile-regression /
   tamper shape; the local closest-equivalent of the PR-based npmscan).

Result: **green** — typecheck ✓, 69/69 ✓, `206/206` lockfile entries carry
`resolved`+`integrity` ✓.

## 4. Exact-pin & supply-chain policy (`docs/PINNING.md`)

Documents the policy PLAN.md §7/§9 imply: **exact pins only** (kept in sync
between `settings/settings.json.example` `packages[]` and `install.sh`
`PACKAGES[]`; dev tooling pinned too); **bump only after reading the
changelog**, with the regression suite as the loud gate; **`--ignore-scripts`
everywhere**; **source review before first install**; **npmscan in CI** (the
action version itself pinned); runtime backstops (cc-safety-net, approval-gate,
url-gate, opt-in pi-sandbox); and a step-by-step **bump checklist**. Grounded in
the supply-chain risks of PLAN.md §9 and little-coder's patch incident (#127) as
the cautionary tale for API drift.

## 5. README

`README.md` written: what the harness is (and is *not* — not a pi fork), design
principles (one-per-slot, explicit pins, supply-chain discipline, local-first),
quick start, architecture table, the 11-package stack, the 46-tool surface (+ the
`getAllTools()` dump command — "do not trust the model to list its own tools"),
the local-vs-frontier profile split, testing/CI, layout, and doc pointers.

## 6. Benchmark reproduction — honest assessment

PLAN.md Phase 3 lists benchmark reproduction with the exit criterion "benchmark
deltas vs little-coder baseline recorded". Full detail:
[`docs/benchmark-reproduction.md`](../docs/benchmark-reproduction.md). Summary:

**Baselines recorded** (little-coder, dedicated 8 GB GPU):

| Benchmark | Model | Result | Wall clock |
|---|---|---|---|
| Aider Polyglot (225 ex.) | qwen3.6-35b-a3b | **177/225 = 78.67 %** | ~26.8 h |
| Aider Polyglot (225 ex.) | qwen3.5-9b | 45.6 % (mean of 2 runs) | — |
| Terminal-Bench-Core v0.1.1 (80 tasks) | qwen3.6-35b-a3b | **32/80 = 40.0 %** | 6 h 50 min |

**Why a full run is not performed here — verified, not assumed:**

- `docker --version` → **command not found** → Terminal-Bench cannot run (every
  task is a container); the `terminal-bench` CLI is also absent.
- `~/Documents/polyglot-benchmark/` **does not exist** → Aider Polyglot has no
  exercise corpus to run against.
- strata is **single-slot** → a full run would monopolize the only model server
  for hours-to-days.
- little-coder's `rpc_client.py::PiRpc` is **hardcoded to little-coder** (its pi
  binary, `.pi/extensions/`, `AGENTS.md` prompt, `glob`/`webfetch` tool names) —
  not reusable without a real port; the scaffold runner is Python-only.

**Why no delta is claimed:** strata serves qwen**4**-35b-a3b-**ud-q6_k_xl** vs
the baselines' qwen**3.6**-35b-a3b-**ud-q4** / qwen3.5-9b, on pi **1.10.0** vs
little-coder's **0.68.1**, different agent build and hardware. A number here
would conflate harness changes with model-generation, quantization, and
pi-version differences — reporting it as "the delta" would be misleading. The
reproduction is therefore **deferred with its prerequisites documented** (Docker +
corpus + an `rpc_client` port + an accept-all benchmark mode for the
fail-closed approval-gate + ideally serving qwen3.6-35b-a3b UD-Q4_K_M to match
the baseline). pi-harness's capability evidence remains the Phase 0–2
verification, not a benchmark score.

## 7. Verification

- `bash scripts/ci.sh` → **green** (typecheck + 69/69 vitest + lockfile guard).
- Tool surface re-dumped via `spike/extensions/dump-tools.ts` → **46 tools, no
  `Failed to load` / `conflicts`** (unchanged from Phase 2 — Phase 3 adds no
  runtime packages).
- `settings/settings.json.example` + live `settings.json` remain valid JSON with
  the 11 pinned packages; `bash -n install.sh` clean.

## 8. Residuals / deferred

- **No git repo** → the GitHub workflows are definitions only until `git init` +
  a remote (a user decision); `scripts/ci.sh` covers the gates locally.
- **Benchmark reproduction** deferred — environmental blockers above (§6).
- **No eslint** — out of Phase 3 scope (plan lists npmscan/vitest/typecheck/pinning/
  benchmark/README); add if a lint gate is wanted.
- **TUI approve/deny interactive test** still needs a human at the keyboard.
- **Frontier-model battery** still blocked on frontier credentials.
- **Cold-start ~17.7k prompt tokens** (1.8× the ≤10k guideline) is unchanged from
  Phase 2 — a candidate for future trimming via `tool_search`/codemode deferral.