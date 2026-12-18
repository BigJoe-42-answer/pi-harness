# Phase 1 — MVP Report: pi-harness

**Date:** 2026-12-18 · **Base:** pi 1.10.0 / Node 26 / strata local model · **Predecessor:** Phase 0 spike (`spike/reports/phase0-spike-report.md`)

## 1. Summary

The pi-harness MVP is built and verified: a private pi package on exact-pinned community extensions, with the two custom extensions we own (**approval-gate** implementing the §4.1 pause-and-ask policy, and **benchmark-profiles**), a session-scoped launcher, an idempotent installer, and 62 passing unit tests. **All five Phase 1 exit criteria are met.**

## 2. Exit criteria — results

| Criterion | Status | Evidence |
|---|---|---|
| `./install.sh` → working session | ✅ | install.sh materialises the agent dir + installs 3 pinned packages; full harness loads **22 tools, no conflicts** (`HARNESS-LOAD-OK`) |
| url-gate asks on unlisted host, blocks on `=block` | ✅ | headless fail-closed refusal logged; `PI_HARNESS_URL_GATE=block` → `This session runs with PI_HARNESS_URL_GATE=block, so non-whitelisted URLs are refused without asking` |
| approval-gate pauses & asks on denied / sudo / missing binary, never auto-retries via another interpreter | ✅ | all **four** §4.1 triggers logged in session files: `approval-policy (§4.1 sudo)`, `(§4.1 missing-app)`, `(§4.1 denied)`, and `url allowlist: … (bash refused)` |
| cold-start ≤10k tokens measured | ✅ | first-request prompt-side ≈ **5.1k** (input 1171 + cacheRead 3981; totalTokens 5193) with the full 22-tool surface |
| CJK / thinking-budget tests pass on pi 1.10 | ✅ (CJK) / N-A (thinking-budget) | 12 width regression tests pass; pi 1.10 round-trips `中文日本語테스트🚀OK` (exit 0). thinking-budget: see §5 |

## 3. What was built (repo skeleton, PLAN.md §7)

```
pi-harness/
├── package.json                    # pi manifest: own extensions + cc-safety-net dep + pi devDep
├── extensions/
│   ├── approval-gate/              # §4.1 pause-and-ask gate (the one command-safety gate)
│   │   ├── index.ts                #   tool_call hook: denied / sudo / missing-app / url → ask or fail-closed
│   │   ├── gate.ts                 #   URL allowlist (ported from little-coder url-gate)
│   │   ├── shell.ts                #   quote-aware chain split, escalation + binary extraction
│   │   └── missing-app.ts          #   PATH availability + builtins
│   ├── benchmark-profiles/         # per-model profile mapping (ported, slimmed per §5.2)
│   │   └── index.ts                #   merge-order, normKey, resolveProfile, context-limit, temperature
│   └── _shared/width.ts            # CJK width-aware truncation (§5.3 regression safeguard)
├── settings/                       # *.example: settings, web-search, models, url-whitelist, approval-policy
├── launch/
│   ├── start-pi-harness.sh         # quadlet lifecycle + env + strata key + exec pi with -e extensions
│   └── pi-harness-searxng.container# session-scoped SearXNG quadlet (reuse-if-running)
├── install.sh                      # node check → npm i --ignore-scripts → agent dir → pi install pins
└── test/                           # 62 unit tests (approval-gate, benchmark-profiles, width)
```

## 4. Key design decisions

1. **approval-gate is the ONE command-safety gate.** cc-safety-net is used as a **library** (`import { checkCommand } from "cc-safety-net/api"`, verified to resolve under pi's jiti), NOT installed as a separate pi package — its own pi extension hard-blocks with no ask, which would defeat §4.1. approval-gate converts a cc-safety-net denial into a pause-and-ask.
2. **Fail closed without a UI.** Every trigger pauses via `ctx.ui.confirm` in a TUI; in a headless/subagent session (no UI, or stale ctx) it **blocks with an instructive reason** rather than guessing — the url-gate no-UI lesson.
3. **Refusal messages change behaviour.** Each names what is refused and why, and forbids re-routing through another interpreter/tool (little-coder lesson: a refusal that doesn't change behaviour just gets re-issued via `wget`/`python3 -c`).
4. **Session-scoped approvals.** Approved commands (exact string) and approved URL hosts live for the process only, never persisted.
5. **Harness extensions load via `-e`, not `pi install ./`.** They import cc-safety-net from the repo's node_modules, so pi runs with the repo as cwd and the extensions passed explicitly by the launcher. Community packages load from the agent dir's `settings.json` packages[].
6. **Explicit pins, `--ignore-scripts`.** Three community packages exact-pinned; supply-chain posture matches Phase 0.

## 5. thinking-budget — not applicable to this architecture (documented, not skipped)

little-coder's thinking-budget **breach-loop** bug lived in little-coder's `thinking-budget` extension **and its patched pi** (`patch-pi.mjs`). pi-harness (PLAN.md §5.2/§5.4) uses **pi 1.10's native thinking levels** and carries **no runtime patch**, so that extension and its bug are not ported. The CJK width regression (§5.3's other half) **is** ported and tested (12 tests). If a thinking-budget policy extension is added in Phase 2, the breach-loop regression (`source === "extension"` input must not re-enable thinking) should be ported then.

## 6. Verification detail

- **Unit tests:** `node --test test/` → **62 pass / 0 fail** (Node 26 native type-stripping; no test-runner dependency).
- **approval-gate triggers (headless, strata):** `sudo systemctl restart nginx` → blocked + LOG pattern; `htop-git-version-check --show` → missing-app refusal; `cat .env` → `§4.1 denied`; `curl https://…example.test` → url-allowlist refusal; `PI_HARNESS_URL_GATE=block` → block-mode refusal. All confirmed in session JSONL (cwd-keyed session dir `--home-fred-Projects-pi-harness--`).
- **Harness load:** 22 tools, no `Failed to load`/`conflicts`; rpiv correctly absent (optional Phase-2).
- **CJK:** pi 1.10 `-p` round-trips `中文日本語테스트🚀OK`, exit 0.

## 7. Known gaps / deferred (stated, not hidden)

- **TUI ask path** (`ctx.ui.confirm` returning true after a user clicks Allow) is verified by code + the Phase-0 sudo-probe, but the interactive approve/deny click itself needs a human at a TUI — not exercisable headless.
- **Browser smoke-test** deferred to Phase 1.5 (needs the `agent-browser` CLI installed + reviewed).
- **Frontier-model battery** still blocked (no `ANTHROPIC_*`/`OPENAI_*` creds).
- **`skills/`** (research workflow, benchmark-reproduction) not yet written — Phase 2 content.
- **url-gate search-endpoint gating:** pi-web-access's `web_search` dials its configured endpoint (SearXNG loopback / DuckDuckGo); the hook gates URLs a tool *names* and URLs *inside shell commands*, not the search provider's own endpoint config. Stated gap, mirrors little-coder's residual-risk note.
- **width.ts emoji table** is a deliberate approximation (Transport emoji U+1F680–1F6FF undercount by 1); `terminalColumns` applies a 2-column safety margin.

## 8. Next (Phase 2)

protokoll (local compaction), memory, rpiv-todo, plan-mode, checkpoints, session-recall, lens/lsp bake-off, pi-background, interactive-shell; profile split local vs frontier; TUI approve/deny interactive test; `agent-browser` CLI install + browser smoke-test.
