# pi-harness — Plan: an improved pi-based harness on maintained community extensions

Date: 2026-12-18 · **Rev 5.3 — Status: Phase 0–3 COMPLETE & verified; Desktop-launcher add-on installed (§8.5); git repo LIVE on GitHub (private, §8.4); TUI human test complete, interactive_shell gate gap fixed (§8.6); cold-start guideline retired by decision (§8.7). Only optional Phase 4 remains.** · Rev 5 lands the Phase-3 hardening + the Desktop launcher · Basis: research evidence in session (§10) + `reports/` · **A fresh session should start at §0 below, then §8 (roadmap + per-phase results).**

## 0. Current state & how to resume (READ THIS FIRST)

**Done & verified.** Phase 0 spike (`spike/reports/phase0-spike-report.md`), Phase 1 MVP (`reports/phase1-mvp-report.md`), Phase 2 full stack (`reports/phase2-full-stack-report.md`), and Phase 3 hardening (`reports/phase3-hardening-report.md`) are complete. The harness installs, loads **46 tools with no conflicts** (11 exact-pinned community packages + the 2 harness-owned extensions), splits local-vs-frontier profiles, and all §4.1 approval triggers work end-to-end on pi 1.10.0 / Node 26 / strata local model. **69/69 unit tests pass on vitest; `tsc --noEmit` typecheck is green; CI is defined (`.github/workflows/`) with a local `scripts/ci.sh`.** Results are summarized in §8.1 (Phase 0), §8.2 (Phase 1), §8.3 (Phase 2), and §8.4 (Phase 3).

### Operational quick reference

| Thing | Value |
|---|---|
| Repo root | `/home/fred/Projects/pi-harness` (private, never published) · remote `git@github.com:BigJoe-42-answer/pi-harness.git`, branch `main` |
| pi binary | `./node_modules/.bin/pi` (pinned devDep `@earendil-works/pi-coding-agent@1.10.0`) |
| Agent dir | `~/.config/pi-harness/agent` (`PI_CODING_AGENT_DIR`) — settings.json (3 pkg pins), models.json (strata), web-search.json, approval-policy.json, npm/node_modules |
| URL whitelist | `~/.config/pi-harness/url-whitelist.json` (approval-gate reads it; env override `PI_HARNESS_URL_WHITELIST`) |
| strata API key | `~/.config/strata/key` (mode 600); launcher sources it into `LLAMACPP_API_KEY`; override `STRATA_KEY_FILE` |
| strata server | `http://192.168.40.112:8080/v1`, model `qwen4-35b-a3b-ud-q6_k_xl`, **exactly one slot** (one prompt at a time) |
| SearXNG | quadlet `pi-harness-searxng` (or reuse little-coder's `lc-searxng`) at `127.0.0.1:8888`; launcher starts/stops it session-scoped |
| Run tests | `cd /home/fred/Projects/pi-harness && npm test` (vitest run) · typecheck: `npm run typecheck` (tsc --noEmit, TS 7) |
| Install / re-install | `./install.sh` (idempotent; `--searxng` adds the quadlet, `--desktop` installs the Desktop launcher + icon — §8.5) |
| Launch a session | Desktop icon / menu entry **pi-harness** (§8.5), or `launch/start-pi-harness.sh` (TUI). Headless probe: `PI_CODING_AGENT_DIR=~/.config/pi-harness/agent LLAMACPP_API_KEY=$(cat ~/.config/strata/key) ./node_modules/.bin/pi -e ./extensions/approval-gate/index.ts -e ./extensions/benchmark-profiles/index.ts -p "…"` |
| Verify tool surface | `spike/extensions/dump-tools.ts` via `-e` → deterministic `getAllTools()` dump (do NOT trust the model to list its own tools) |

### Locked decisions (do not re-litigate; rationale in §8.1/§8.2 + reports)

1. **approval-gate is the ONE command-safety gate** and uses cc-safety-net as a **library** (`import { checkCommand } from "cc-safety-net/api"`), NOT as a pi package — cc-safety-net's own pi extension hard-blocks with no ask, defeating §4.1. cc-safety-net is a repo npm dependency.
2. **Fail closed without a UI.** Every §4.1 trigger pauses via `ctx.ui.confirm` in a TUI; headless/subagent (no UI or stale ctx) → block with an instructive reason. Never guess, never re-route through another interpreter.
3. **Harness extensions load via `-e`** (launcher passes approval-gate + benchmark-profiles), because they import cc-safety-net from the repo's node_modules and pi must run with the repo as cwd. Community packages load from the agent dir's `settings.json` `packages[]`.
4. **Exact pins + `--ignore-scripts`.** Stack: `pi-subagents@0.90.0`, `pi-web-access@0.49.0`, `pi-agent-browser-native@0.9.90`. Bump only after reading each changelog.
5. **Browser slot = `pi-agent-browser-native`** (primary; needs the separate `agent-browser` CLI, not yet installed). Alternate `pi-chrome`; `@onkernel/browser-loop` excluded (cloud-only).
6. **ask-user = pi-native `ctx.ui`** for approval-gate. `@juicesharp/rpiv-ask-user-question` loads/registers fine but is demoted to an **optional Phase-2** add-on (headless behavior unverified, +2 packages).
7. **Session-scoped approvals only** (approved command strings + URL hosts live for the process, never persisted).

### Gotchas that will bite a fresh session

- **Session logs are keyed by cwd**: `~/.config/pi-harness/agent/sessions/--home-fred-Projects-pi-harness--/`. Running pi from a different cwd writes a different session dir — look in the right one before concluding a hook didn't fire.
- **Small-model self-reports about tools are unreliable** (both directions). Validate registration with the `getAllTools()` dump, never by asking the model.
- **npm walk-up hazard**: always have a `package.json` before `npm install` inside a subdirectory, or npm installs into the parent.
- **cc-safety-net is ESM-only**; import it as `cc-safety-net/api` (the `checkCommand` library). Node's native type-stripping refuses `.ts` under `node_modules`, so probe `.ts` packages through pi's own jiti loader, not `node`.
- **`width.ts` emoji table is an approximation** (Transport emoji U+1F680–1F6FF undercount by 1); `terminalColumns` applies a 2-col safety margin.

### Phase 2 starting point

Scope + exit criteria are the **Phase 2 row of §8**. Pick up the deferred items first where they unblock others: install+review the `agent-browser` CLI then browser smoke-test; run the TUI approve/deny interactive test (needs a human); re-run the battery on a frontier model once creds exist. New slots to add (one per capability, §7): protokoll (local compaction), memory, rpiv-todo, plan-mode, checkpoints, session-recall, lens/lsp bake-off, pi-background, interactive-shell; then the local-vs-frontier **profile split**. `skills/` (research workflow, benchmark-reproduction) is also Phase-2 content.

**How to extend (both paths verified in Phase 1):**
- **Community package** (protokoll, memory, plan-mode, …): `PI_CODING_AGENT_DIR=~/.config/pi-harness/agent ./node_modules/.bin/pi install npm:<pkg>@<exact-ver>` — it lands in the agent dir's `settings.json` `packages[]` and loads automatically. Respect the one-per-slot rule (§9): one compaction engine, one footer, one subagent suite. Re-run the `getAllTools()` dump after each add to confirm no conflicts.
- **Custom extension** (new glue we own): write it under `extensions/<name>/`, add it to `package.json` `pi.extensions` AND to the launcher's `-e` flags (it must resolve imports from the repo's node_modules, so pi runs with the repo as cwd). Add unit tests under `test/` for any pure logic.
- **After any change:** `npm test` (vitest) + `npm run typecheck` must stay green, and the 46-tool (±new) surface must load with no `Failed to load`/`conflicts`.

## 1. Why

- **little-coder is dormant.** Upstream `itayinbarr/little-coder` (★2767) last pushed **2026-09-18** — ~13 weeks ago. The private fork here carries 38 bundled extensions plus `patch-pi.mjs`, a runtime patcher for pi's minified bundle that has already produced one silent no-op incident (fork CHANGELOG, issue #127). That is a maintenance surface nobody is paying for.
- **little-coder was built for a smaller ecosystem and smaller models.** It launched pi with `--no-extensions` to hold cold-start at ~7k tokens because the 2026 ecosystem it needed didn't exist yet. pi 1.10.0 (current, `node >=22.19`) now has native skills, MCP, tool search, slash commands, and llama.cpp provider docs — and pi *still* deliberately skips sub-agents and plan mode (README: "install a package that does it your way"). The community has since produced 5,500+ packages (pi.dev/packages), several of them popular, actively maintained, and **designed for local models** (pi-protokoll is measured on Qwen3.x over 2× RTX 3090).
- **Goal:** a thin harness = **pi (pinned) + a curated, pinned set of community extensions + a minimal custom glue layer**, replacing fork-maintenance with package-pinning. Same operational posture (private, exact pins, supply-chain CI, session-scoped SearXNG), far less code to own.

## 2. Selection criteria

1. **Popularity** — GitHub stars + npm monthly downloads (pi.dev/packages figures).
2. **Maintenance** — pushed within ~60 days as of 2026-12-18, non-archived, sane issue backlog.
3. **Local-model fit** — works against OpenAI-compatible servers (strata/llama.cpp), prefix-cache-friendly, token-frugal tool surfaces (small models degrade with large tool specs).
4. **Security posture** — MIT, reviewable source, no install scripts where avoidable, fail-closed defaults.
5. **Conflict-free** — one extension per capability slot (several suites explicitly warn against co-loading, e.g. "choose either pi-starship or pi-statusline").

## 3. Suite comparison (the comprehensive collections)

| Suite | ★ / activity | Scope | Local-model fit | Verdict |
|---|---|---|---|---|
| **nicobailon ecosystem** — [pi-subagents](https://github.com/nicobailon/pi-subagents) ★4375 (pushed 12-17, 8 issues), [pi-web-access](https://github.com/nicobailon/pi-web-access) ★1919 (12-17, 4 issues), [pi-mcp-adapter](https://github.com/nicobailon/pi-mcp-adapter) ★1677 (11-21, 31), pi-interactive-shell ★613 | 🔥🔥 | Delegation, web, MCP, interactive CLI | **Excellent** — subagents: 9 fully-declared tools ≈2.3k tokens (≈1.05k in codemode), measured cold-start; web-access: SearXNG-first, retrieval-only mode for children; needs Pi ≥1.2 | **Backbone.** Pick as default |
| **@tintinweb/pi-subagents** ★1560 (12-17, **112 issues**) | 🔥 | Claude-Code-compatible subagents, scripted workflows, worktree isolation, cron scheduling, cross-extension RPC, @mentions | Good, heavier feature set; Pi ≥1.1 | **Alternative** to nicobailon subagents (pick one — workflow tools auto-disable when a competitor is present). Choose if Claude Code workflow-script compatibility or git-worktree isolation is desired |
| **[narumiruna/pi-extensions](https://github.com/narumiruna/pi-extensions)** ★840 (12-18, 6 issues) | 🔥🔥 | ~40 packages (`@narumitw`): pi-lsp, pi-plan-mode, pi-accounts, pi-sync, pi-statusline, pi-chrome-devtools, pi-worktree, pi-goal, pi-otel, pi-notify… | Good — independent npm packages, cherry-pickable | **Cherry-pick source.** Best single source for plan-mode, LSP, settings-sync |
| **[ogulcancelik/pi-extensions](https://github.com/ogulcancelik/pi-extensions)** ★589 (12-12, 8 issues) | 🔥 | pi-session-recall, pi-auto-permissions, pi-codex-compaction, pi-anthropic-image-cap, pi-tool-groups, pi-ghost… | Mixed (some Codex/Anthropic-specific) | **Cherry-pick:** pi-session-recall, pi-tool-groups |
| **[luongnv89/pi-extensions](https://github.com/luongnv89/pi-extensions)** ★172 (12-08, 11 issues) | 🔥 | Provider bridges to local CLIs (claude-code-pi, opencode-pi, grok-pi, agy-pi, cursor-pi), advisor-pi, pi-fusion, statusline, themes | Niche | **Defer.** Only if CLI-bridge providers are wanted; strata/local OpenAI-compatible is pi-native |
| **[Pringled/pi-extensions](https://github.com/Pringled/pi-extensions)** | active | Minimal UX: pi-checkpoints, pi-tasklist, pi-memo, pi-background, pi-web-lookup, pi-goal-loop, pi-model-pick… (<300 lines, zero deps each) | **Excellent** for small models — tiny tool surfaces | **Cherry-pick:** pi-checkpoints, pi-background, pi-memo |
| **[juicesharp/rpiv-mono](https://github.com/juicesharp/rpiv-mono)** ★997 (12-10, 109 issues) | 🔥 | rpiv-todo (compaction-proof overlay), rpiv-voice (local Whisper), rpiv-web-tools (SearXNG among providers), rpiv-advisor, rpiv-workflow, rpiv-i18n | Good | **Cherry-pick:** rpiv-todo (todo slot) |
| **[mitsuhiko/agent-stuff](https://github.com/mitsuhiko/agent-stuff)** ★3255 (09-27, 31) | 🟡 stable | review, goal, notify, whimsical | Fine | **Optional.** Mature, low churn |
| **[davebcn87/pi-autoresearch](https://github.com/davebcn87/pi-autoresearch)** ★8569 (12-04, 22) | 🔥 | Autonomous benchmark/optimization loop | Domain-agnostic; logs into pi session tree | **Optional add-on** for XeStrata/Aider-style benchmark runs |
| **[sebion7125/pi-protokoll](https://github.com/sebion7125/pi-protokoll)** ★17 (11-30, 1 issue) | 🟢 small but purpose-built | Protocol-based tiered compaction | **Purpose-built for local models** (Qwen3.x, 262k ctx: 213k→35k tokens/compaction in ~30s, 99.8% prefix-cache hit) | **Adopt for local-model profile.** Low stars, but the only suite measured end-to-end on local Qwen |

## 4. Recommended stack (by capability slot)

Base: **pi 1.10.0 exact-pinned** (`@earendil-works/pi-coding-agent`, node ≥22.19), launched *without* `--no-extensions` but with an explicit package list (see §6) so nothing auto-loads from cwd.

| Slot | Primary | Alternative(s) | Notes |
|---|---|---|---|
| Delegation / subagents | `npm:pi-subagents` (nicobailon) | `npm:@tintinweb/pi-subagents`; `npm:@narumitw/pi-subagents` | Pi ≥1.2.0. Retrieval-only web children via pi-web-access setting |
| Web search / fetch | `npm:pi-web-access` | `npm:@juicesharp/rpiv-web-tools`; `npm:pi-free-search` | Configure `~/.pi/agent/web-search.json`: **self-hosted SearXNG first**, keyless DuckDuckGo fallback, self-hosted Crawl4AI extraction. SSRF guard on by default; keep `fetchRouting.allowRemoteHostedProviders` off |
| Command + secret safety | **cc-safety-net** (`npx cc-safety-net@latest install`) | `npm:@gotgenes/pi-permission-system` (allow/deny/ask tiers + audit; 145 issues — watch); `npm:pi-sandbox` (OS-level bash sandbox) | Parses actual command behavior, blocks `rm -rf`/`git reset --hard`/`curl…|bash` even inside `bash -c`, blocks SSH-key/.env access from shell *and* file tools, safe fallback on broken config |
| URL destination gate | **Port little-coder `url-gate`** (custom) | — | No community equivalent found. Keep the design lessons: judge URLs not tools, re-check redirect hops, fail closed without UI, session-only approvals, live reload |
| Compaction (local profile) | `git:github.com/sebion7125/pi-protokoll` | pi default compaction; `npm:billion-context` (3.3M/mo) or `npm:context-mode` for frontier models | **One compaction strategy per profile** — protokoll is untested alongside other compaction extensions |
| Code intelligence | `npm:pi-lens` (★562, 116.9K/mo, 179 issues — active but busy) | `npm:@narumitw/pi-lsp`; `git:github.com/code-yeongyu/pi-ast-grep` | Spike both; pick by diagnostics quality on TS/Python/C |
| Persistent memory | `npm:pi-hermes-memory` (★554, SQLite FTS5, 368 tests) | `npm:pi-memory` (jayzeng); `npm:pi-memo` (Pringled, minimal) | |
| Todo / task list | `npm:@juicesharp/rpiv-todo` (live overlay, survives compaction) | `npm:pi-tasklist` (Pringled) | |
| Plan mode | `npm:@narumitw/pi-plan-mode` | — | pi has no native plan mode; this is the standout option |
| Session recall | `pi-session-recall` (ogulcancelik) | — | "remember when we tried X?" across sessions |
| File checkpoints | `npm:pi-checkpoints` (Pringled) | little-coder `checkpoint` (port if pi-checkpoints lacks session-tree coupling) | Rewind files together with conversation |
| Background jobs | `npm:pi-background` (Pringled) | `npm:@aliou/pi-processes`; `npm:pi-async-shell` | Replaces little-coder `bg-shell`/`shell-session` |
| Interactive CLI (vim/psql/ssh) | `npm:pi-interactive-shell` (nicobailon) | — | Replaces little-coder `shell-session` |
| MCP | pi native (`mcp.json`) + `npm:pi-mcp-adapter` for lazy discovery | `npm:pi-mcp-extension` (OAuth 2.1/PKCE, SSE) | Adapter is 2.6M/mo downloads |
| Browser automation | **Spike:** `npm:pi-chrome` (logged-in Chrome profile) vs `npm:pi-agent-browser-native` vs keep playwright chromium | `npm:betterwright` (policy-guarded Playwright), `npm:@onkernel/browser-loop` | Only slot with no clear winner — decide in Phase 0 |
| Status/footer | `npm:pi-context-bar` (Pringled, one line) | `npm:@narumitw/pi-statusline`; `pi-minimal-footer` (ogulcancelik) | **Pick exactly one**; minimal surface for small models |
| Provider bridges | — (defer) | luongnv89 `opencode-pi` etc. if free CLI models are wanted | |
| Benchmark loops | `npm:pi-autoresearch` (optional add-on) | — | Fits XeStrata/Aider-polyglot reproduction work |
| Pause-and-ask policy | **custom `approval-gate`** (port) + `npm:@juicesharp/rpiv-ask-user-question` | pi-native `ctx.ui.confirm/input`; little-coder permission-gate/url-gate | §4.1 — denied call / sudo / missing app all pause and ask |

### 4.1 User approval policy — pause-and-ask (user preference, rev 2)

**Contract:** when a command, tool call, or URL request is **denied**, when **sudo** is needed, or when an
**application is not available**, the harness **pauses and queries the user for permission**. It never
silently works around the block, retries through another route, or guesses.

| Trigger | Detection | Harness behavior |
|---|---|---|
| **Denied** command / tool call / URL request | cc-safety-net block · url-gate deny · shell-whitelist refusal · pi permission event | Stop. Show the user exactly what was refused (full command / URL) and why the agent wanted it. Ask allow / deny / allow-for-this-session. A denial is an answer: no re-routing through another interpreter (`python3 -c`, `node -e`, `env bash -c`, `find -exec`) or another tool for the same effect |
| **sudo** needed | `sudo` / root escalation in a command (little-coder precedent: `isSafeBash("sudo anything") === false` in permission-gate tests) | Stop. Hand the user the exact command and what it is for; ask them to run it themselves (recommended pattern `LOG=$(mktemp); sudo <cmd> 2>&1 \| tee "$LOG"` so the result can be verified from the log) or to grant an explicit, scoped approval. Never auto-approve, never re-issue without root as a "workaround" |
| **Application not available** | `command not found`, missing binary/library | Stop. Offer alternatives that accomplish the same result; ask the user to install it, naming the exact install command. Never silently substitute a different tool |

**Enforcement layers (defense in depth):**

1. **Model guidance (soft)** — the harness AGENTS.md/skills state the contract verbatim: treat a refusal as
   the answer, name what was refused, return the decision to the user.
2. **Tool-event interception (hard)** — custom **`approval-gate`** extension (port of little-coder
   `permission-gate` + `url-gate` deny paths): subscribes to tool events, detects the three trigger
   classes, blocks the call, and pauses via pi-native `ctx.ui.confirm` / `ctx.ui.input` (bundled
   `question.ts` example shows the options + custom-answer UI pattern). Decisions are logged;
   approvals are session-scoped unless the user opts into persistence.
3. **Structured ask-user tool** — `npm:@juicesharp/rpiv-ask-user-question` (230.6K/mo downloads): typed
   options instead of free-form, so the model can ask cleanly even outside gated calls — "a structured
   questionnaire the model can put to you when it would otherwise guess".
4. **Denial-message quality** — per the little-coder lesson: a refusal message must *change behaviour*,
   not just say no — it states that the specific command/URL is what is refused and why re-issuing it
   through `wget`/`git`/another shell hits the same gate (otherwise the model re-routes and the user
   never sees an ask).
5. **Subagent propagation** — children cannot prompt the user. With pi-subagents a blocked child raises a
   **child question** (`subagent_status` shows child questions; the parent answers via `subagent_reply`)
   and the parent asks the user; the policy forbids children from guessing or working around a gate.

**Settings block** (defaults implement this preference; `block` is the strict per-trigger option):

```json
{
  "harness": {
    "approval_policy": {
      "denied_call": "ask",
      "sudo": "ask",
      "missing_app": "ask",
      "workaround_after_denial": "forbid",
      "url_gate": "ask",
      "approval_scope": "session"
    }
  }
}
```

## 5. Carry-over list — what little-coder had that the ecosystem does not

Port into the harness as **custom extensions** (the only code we own):

1. **`url-gate` + `approval-gate`** — the URL allowlist with human-in-the-loop (§4), plus permission-gate's sudo/unsafe-command rules, unified into one custom **approval-gate** implementing the §4.1 pause-and-ask policy (denied call / sudo / missing app → pause and ask). Direct ports; design rationale lives in the fork CHANGELOG (including the "message has to change behaviour rather than just say no" rule and the `isSafeBash("sudo anything") === false` precedent).
2. **`benchmark-profiles` + thinking-budget policy** — per-model profile mapping and `LITTLE_CODER_THINKING_BUDGET`-style env override. pi now has native thinking levels (`Shift+Tab`, `/settings`, `--thinking`), so keep only the *profile-per-model* mapping and the env-override order lesson (env → profile → default). ogulcancelik's `pi-model-thinking` (auto-set thinking per model) is an experimental alternative.
3. **Regression tests worth keeping** (they pinned real bugs):
   - CJK wide-char terminal overflow (pi-tui abort) — verify whether pi 1.10's pi-tui fixed it upstream; keep the test either way.
   - Thinking-budget breach loop (`source === "extension"` input must not re-enable thinking) — re-verify against pi 1.10 behavior.
   - Settings merge order (user `settings.json` field-by-field over package baseline).
4. **`patch-pi.mjs` → delete.** The whole point of the package-based harness is no runtime patching of pi's bundle. If a concrete pi bug reappears, file upstream and pin around it; keep the glob-aware marker-verification test only if patching ever returns.
5. **Drop** (little-coder small-model scaffolding, superseded or unnecessary): `deep-research` (→ pi-subagents `researcher` + pi-web-access), `knowledge-inject`/`skill-inject` (pi native skills), `llama-cpp-provider` (pi native llama.cpp docs/provider), `context-watchdog`/`turn-cap`/`quality-monitor`/`output-parser`/`phase-model`/`finalize-warn`/`read-guard-edit`/`tool-gating` (evaluate individually in Phase 2; most were compensations for 9.7B-class models), `branding`/`extensions-info`/`clear-command`/`shortcuts-help`/`hello` (cosmetics), `evidence`/`evidence-compact` (GAIA-benchmark-specific; port only if benchmarking those evals).
6. **Keep operationally:** session-scoped SearXNG quadlet lifecycle (start on launch, stop with last session), Desktop integration (`install.sh --desktop` — landed, §8.5), in-place pi update flow (poll npm, `--save-exact`, transcript log), npmscan supply-chain CI.

## 6. Migration mapping (little-coder extension → new home)

| little-coder | pi-harness |
|---|---|
| `url-gate` | **port** (custom) |
| `permission-gate`, `write-guard`, `read-guard` | cc-safety-net + **approval-gate port** (sudo/deny → ask, §4.1) (+ pi-sandbox optional) |
| `extra-tools` (websearch/webfetch) | pi-web-access (SearXNG config) |
| `subagent` (dispatch) | pi-subagents |
| `shell-session`, `bg-shell` | pi-interactive-shell + pi-background |
| `browser`, `browser-extract-retention` | Phase-0 spike (pi-chrome / pi-agent-browser-native / betterwright) |
| `checkpoint` | pi-checkpoints |
| `plan-mode` | @narumitw/pi-plan-mode |
| `context-watchdog`, `thinking-budget` | pi-protokoll + native thinking levels + ported profile mapping |
| `deep-research`, `evidence*` | pi-subagents researcher + web-access; port evidence only for evals |
| `benchmark-profiles` | port (harness-specific) |
| everything else | drop (§5.5) |

## 7. Architecture

```
pi-harness/                      # private repo, never published
├── package.json                  # pi manifest: pinned exact npm/git sources in packages[]
├── extensions/                   # ONLY custom glue: approval-gate/ (incl. url-gate), benchmark-profiles/
├── skills/                       # research workflow, benchmark-reproduction (from little-coder docs)
├── settings/
│   ├── settings.json.example     # packages list, thinking defaults, compaction reserve
│   ├── approval-policy.example   # §4.1: denied_call/sudo/missing_app → ask; workaround → forbid
│   ├── web-search.json.example   # searxng first, duckduckgo fallback, SSRF defaults
│   └── protokoll.json.example    # local-profile compaction
├── launch/                       # shim: SearXNG quadlet up/down, env, exec pi; + pi-harness.desktop + icons/pi-harness.svg (§8.5)
├── install.sh                    # node check, npm i --ignore-scripts, playwright, desktop entries
└── test/                         # regression tests (§5.3) + cold-start token budget check
```

- **Loading policy:** explicit package list in the harness `settings.json` (npm sources with exact pins, e.g. `pi-subagents@<ver>`); cwd packages never auto-trusted without project trust. This preserves little-coder's "nothing in your working directory changes agent behavior" property *without* `--no-extensions`.
- **Token budget:** measure cold-start tool-spec tokens per profile; target ≤10k (little-coder: ~7k; pi-subagents nine tools: ~2.3k; use pi `tool_search` for rarely-used tools, codemode for subagent children at ~1.05k). *Superseded 2026-12-18: guideline retired, ~17.7k accepted for the full stack — see §8.7.*
- **Version policy:** exact pins; bumps only after reading each package's changelog; pi itself bumped via the existing in-place update flow. One compaction strategy, one footer, one subagent suite per profile.

## 8. Roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| **0 — Spike** (1 day) | Fresh pi 1.10 install; core trio: pi-subagents + pi-web-access(SearXNG) + cc-safety-net; browser slot bake-off; ask-user path check (`@juicesharp/rpiv-ask-user-question` vs pi-native `ctx.ui` question pattern); verify strata local model + one frontier model | Delegation works end-to-end; search hits self-hosted SearXNG first; safety net blocks `rm -rf /` dry-run and `.env` reads; a `sudo` command pauses and asks instead of running; browser decision made |
| **1 — MVP** (2–3 days) | Repo skeleton per §7; port url-gate + approval-gate (§4.1) + benchmark-profiles; launcher with quadlet lifecycle; regression tests; install.sh | `./install.sh` → working session; url-gate asks on unlisted host, blocks on `=block`; approval-gate pauses and asks on denied command, sudo, and missing binary — and never auto-retries through another interpreter; cold-start ≤10k tokens measured; CJK/thinking-budget tests pass on pi 1.10 |
| **2 — Full stack** (~1 week) | protokoll (local profile), memory, rpiv-todo, plan-mode, checkpoints, session-recall, lens/lsp bake-off, pi-background, interactive-shell; profile split local vs frontier | Two documented profiles; protokoll compaction measured on a real long session (compare vs little-coder's context-watchdog numbers); no extension conflicts at load |
| **3 — Hardening** (~1 week) | npmscan CI, vitest, typecheck, exact-pin policy doc, benchmark reproduction (Aider polyglot + terminal-bench per little-coder docs/benchmark-*.md), README | CI green on version bumps; benchmark deltas vs little-coder baseline recorded |
| **4 — Optional** | pi-autoresearch add-on; tintinweb workflows if Claude-Code compat wanted; luongnv89 bridges; narumiruna pi-sync for settings across devices | Per demand |

### 8.1 Phase 0 results (2026-12-18) — see `spike/reports/phase0-spike-report.md`

**Validated on pi 1.10.0 / Node 26 / strata local model** (all four packages install with `--ignore-scripts`, zero lifecycle scripts, load with no conflicts; deterministic `getAllTools()` dump = 23 tools):

- **Delegation ✅** — `pi-subagents@0.90.0` parent→child `17*23` returned `391`. (0.90 = single-`subagent`-tool design; nine-tool split is 0.91.)
- **Search ✅** — `pi-web-access@0.49.0` `web_search` returns real results; self-hosted SearXNG (`127.0.0.1:8888`) healthy, configured first via `web-search.json` `searxngBaseUrl`.
- **Safety ✅** — `cc-safety-net@2.10.1` `checkCommand` denies `rm -rf /` (`guard.policy-config`), `.env`/SSH-key reads (`secret.*`); benign commands allowed. It is a command *parser*, **not** a privilege-escalation gate — `sudo` passes it, so §4.1 approval-gate must own sudo detection.
- **sudo pause-and-ask ✅** — `sudo-probe.ts` prototype blocks `sudo` via `pi.on("tool_call")`, fails closed headless, hands the user the `LOG=$(mktemp); sudo … 2>&1 | tee "$LOG"` pattern. This is the §4.1 hookpoint, proven.
- **Ask-user → decided: pi-native `ctx.ui`** for the approval-gate (zero-dep, proven, fail-closed). `rpiv-ask-user-question@2.16.0` *does* load and register `ask_user_question`, but headless behavior is unverified and it adds 2 packages → demoted to an **optional Phase-2** add-on.
- **Browser → decided: `pi-agent-browser-native@0.9.90`** (★266, daily, 🔥 awesome-pi, zero runtime deps, explicitly low-context; `agent_browser` registers on pi 1.10/Node 26). Alternate `pi-chrome` (logged-in profiles); `betterwright` (policy-guarded Playwright) as alternate; `@onkernel/browser-loop` excluded (cloud-only). **Phase 1:** install+review the separate `agent-browser` CLI, then smoke-test. url-gate/request-gate port carries over browser-agnostically.
- **Frontier model ⚠️ blocked** — no `ANTHROPIC_*`/`OPENAI_*` creds in env; re-run the battery on a frontier model in Phase 1.

**Lessons:** small-model tool self-reports are unreliable (validate via `getAllTools()` dump, not the model); `npm init -y` before any spike-dir install (walk-up hazard); rpiv ships raw `.ts` in its manifest (pi loads it; Node type-stripping refuses `.ts` under `node_modules`).

### 8.2 Phase 1 — MVP results (2026-12-18) — see `reports/phase1-mvp-report.md`

**All five exit criteria met.** Repo skeleton per §7 built; the two custom extensions owned by the harness are written, tested, and verified end-to-end on pi 1.10.0 / strata.

- **`./install.sh` → working session ✅** — idempotent installer (node check → `npm i --ignore-scripts` → materialise agent dir from `settings/*.example` → `pi install` the 3 exact pins). Full harness loads **22 tools, no conflicts**.
- **approval-gate (§4.1) ✅** — the ONE command-safety gate. Uses cc-safety-net as a **library** (`checkCommand`), not as a pi package (its own extension hard-blocks with no ask, defeating §4.1). All **four** triggers pause-and-ask in a TUI and **fail closed** headless, each logged in session JSONL: `sudo` (hands the user `LOG=$(mktemp); sudo … | tee`), `missing-app`, `denied` (cc-safety-net), and `url allowlist`. Refusals forbid re-routing through another interpreter.
- **url-gate ✅** — unlisted host asks (TUI) / fails closed (headless); `PI_HARNESS_URL_GATE=block` refuses without asking. Ported from little-coder url-gate (one whitelist file, mtime hot-reload, session-scoped host approvals, shell-split refusal lesson).
- **cold-start ≤10k ✅** — measured ≈**5.1k** prompt-side tokens (input 1171 + cacheRead 3981) with the full 22-tool surface.
- **CJK regression ✅ / thinking-budget N-A** — 12 width tests pass (CJK counted 2 cols; pi-tui overflow bug pinned); pi 1.10 round-trips `中文日本語테스트🚀OK`. thinking-budget breach-loop was a little-coder extension + patch bug; §5.2 uses pi **native** thinking and carries **no patch**, so it is not ported (documented, with the port-if-re-added note).
- **benchmark-profiles ✅** — ported slimmed (§5.2): per-model profile mapping, settings **merge-order** regression (field-by-field per profile, issue #130), normKey, context-limit resolution, temperature injection for local providers. 21 tests.
- **Tests:** `node --test test/` → **62 pass / 0 fail** (Node 26 native type-stripping, no runner dep).

**Deferred (stated):** TUI approve/deny click needs a human; browser smoke-test needs the `agent-browser` CLI; frontier battery blocked on creds; `skills/` is Phase-2 content; search-provider endpoint gating is a stated residual gap.

### 8.3 Phase 2 — Full-stack results (2026-12-18) — see `reports/phase2-full-stack-report.md`

**Exit criteria met, with one honest caveat.** 11 exact-pinned community packages adopted (one per capability slot, §9); **46 tools, no conflicts** at load; 69/69 tests pass.

- **Stack ✅** — pi-subagents, pi-web-access, pi-agent-browser-native, pi-protokoll, pi-hermes-memory, rpiv-todo, pi-plan-mode, pi-checkpoints, pi-background, pi-interactive-shell, pi-lens. Supply-chain reviewed before install (§9 posture: `--ignore-scripts` + source review); all clean (zigpty ships in-tarball prebuilt binaries; no suspicious outbound calls).
- **Exclusions ✅ (evidence-based)** — `pi-session-recall` rejected: its `session_search` **hard-collides** with pi-hermes-memory's and pi **aborts the whole session** on a conflict (verified); hermes's FTS5 `session_search` covers the slot. `pi-lsp` lost the lens/LSP bake-off (**7/9 vs pi-lens 8/9** planted errors; lens self-manages typescript/Pyright/clang, ruff bails on unparseable files, TypeScript 7.x ships no `tsserver.js`).
- **Profile split ✅** — `settings/PROFILES.md` + `harness.model_profiles` **prefix** keys (`strata/` → temperature 0.2; `anthropic/`/`openai/` → none — hosted reasoning models 400 on it). hermes background review OFF (child pi requests would contend on the one-slot server). 4 regression tests; strata accepts the injected temperature (no 400).
- **protokoll compaction measured ✅ (caveat: short session)** — `outcome: protocol` on strata, headless (pi threshold auto-compaction → protokoll `session_before_compact`). Meas. 1: 38,739→33,746 tok (−12.9%), 4,450 ms. Meas. 2 (4 turns via `-c`): 39,275→34,319 (−12.6%), **2 ms fast path** (assembled from existing protocol blocks, no model calls). The ~17.3k system prompt is the fixed floor; conversation-portion reduction ~23%. **Caveat:** a genuinely *long* session (10+ turns) is expensive on a one-slot strata server, so the long-session regime is extrapolated, not measured; and little-coder's context-watchdog has **no numeric baseline** (behavioral only), so the plan's "compare vs context-watchdog numbers" has no numeric counterpart — protokoll's measurement is strictly more informative (tokens + per-step timing + outcome).
- **Browser smoke-test ✅** — `agent-browser@0.45.1` installed `--ignore-scripts` to `~/.local` (postinstall reviewed: links the platform binary, explicitly supports `--ignore-scripts`); `doctor` all-green on the **existing** Playwright Chromium (no download, no sudo). pi-level: strata called `agent_browser` (open + get title) and the toolResult returned "Example Domain" **from the browser** — genuine end-to-end tool use.
- **skills/ ✅** — `skills/research-workflow` + `skills/benchmark-reproduction` (pi-native Agent Skills, ported from little-coder; the GAIA-specific Evidence-tool ledger intentionally dropped for inline URL+snippet citation). install.sh deploys them to `<agent-dir>/skills` (pi user-skills dir — the settings `skills` array is an enable/disable *filter*, not a path source; verified in pi source). Both discovered in `<available_skills>`; 3 regression tests.
- **Cold-start ⚠️ 1.8× over the ≤10k guideline** — ~17.7k prompt tokens (46 tools + 2 skills; skills add only ~300). 6.8% of strata's 262k window (comfortable), but over the guideline that predates the full stack. Levers documented (trim tools, `tool_search`/codemode deferral, frontier windows). The same ~17.3k is protokoll's compaction floor.

**Deferred (stated):** TUI approve/deny click needs a human; frontier battery blocked on creds; long-session protokoll regime extrapolated from 1–4-turn measurements.

### 8.4 Phase 3 — Hardening results (2026-12-18) — see `reports/phase3-hardening-report.md`

**Exit criteria met, with benchmark reproduction honestly deferred (verified environmental blockers).**

- **Typecheck ✅** — `tsconfig.json` (typecheck-only, `noEmit`, strict, TS **7.1.2**) over `extensions/` + `test/` (excludes `spike/`). `npm run typecheck` → exit 0; one strict fix (non-null assertion on the optional `harness.model_profiles` in a test).
- **vitest ✅** — all 4 test files migrated (`node:test` → `vitest` import; `node:assert` kept, bodies untouched). `npm test` = `vitest run` → **69/69, ~100 ms**. `node --test` retired (vitest is the single runner). `typescript@7.1.2` + `vitest@5.1.2` exact-pinned devDeps (`--ignore-scripts`).
- **CI ✅** — `.github/workflows/ci.yml` (checkout → setup-node 22 → `npm ci --ignore-scripts` → typecheck → test) + `npmscan.yml` (commit-pinned `NPMscan/npmscan-action@…#v1.4.1`, warn mode). **Repo went live 2026-12-18** (private `BigJoe-42-answer/pi-harness`, initial commit `a108e17`, 61 files), so the workflows are now activated; `scripts/ci.sh` runs the identical gates locally + a **lockfile-integrity guard** (**206/206** entries carry `resolved`+`integrity`) → **green**.
- **Exact-pin policy ✅** — `docs/PINNING.md`: exact pins (kept in sync across `settings.json.example` + `install.sh`), bump-only-after-changelog, `--ignore-scripts` everywhere, source-review-before-first-install, npmscan, runtime backstops, bump checklist.
- **README ✅** — `README.md` (what it is/isn't, principles, quick start, architecture, 46-tool surface + dump command, profiles, testing/CI, layout, docs).
- **Benchmark reproduction ⚠️ deferred (honest)** — baselines recorded (`docs/benchmark-reproduction.md`): Aider Polyglot **78.67%** (qwen3.6-35b-a3b) / 45.6% (qwen3.5-9b); Terminal-Bench-Core v0.1.1 **40.0%** (80 tasks). Full run **not performed** — verified blockers: **no Docker** (TB), **no `~/Documents/polyglot-benchmark` corpus** (aider), single-slot strata, and little-coder's `rpc_client.py` hardcoded to its own repo (wrong pi bin / tool names / agent dir / AGENTS.md). **No delta fabricated** — strata's qwen4-ud-q6 vs the baseline qwen3.6-ud-q4, plus pi 1.10 vs 0.68.1, would confound the comparison. Prerequisites documented for a future run.

**Resolved post-Phase-3 (2026-12-18):** git init + remote — private repo `BigJoe-42-answer/pi-harness` created, initial commit `a108e17` pushed to `main`; `.gitignore` excludes `node_modules/`, `spike/agent/auth.json`, `spike/agent/sessions/`; secret scan clean; `scripts/ci.sh` re-verified green before the commit. First Actions runs verified green 2026-12-18 (CI #1 `a108e17`, CI #2 `7f47bd7`, 27 s each). npmscan.yml is pull_request-triggered by design (manifest paths only), so it fires on the first PR touching `package.json`/`package-lock.json`, not on direct pushes to `main`.

**Deferred (stated):** benchmark reproduction (environmental blockers above); no eslint (out of scope); TUI approve/deny needs a human; frontier battery blocked on creds; cold-start ~17.7k tokens — guideline retired by decision 2026-12-18, see §8.7.

### 8.5 Desktop launcher add-on (post-Phase 3, 2026-12-18)

**Status: installed + verified (2026-12-18).** `./install.sh --desktop` ran clean (exit 0, ~6 s; the full idempotent install re-ran — `npm install` + 11 `pi install`s — with no clobber: live `settings.json`/`web-search.json` confirmed identical to the examples). Icon → `~/.local/share/icons/hicolor/scalable/apps/pi-harness.svg`; the `.desktop` → `~/Desktop/` **and** `~/.local/share/applications/` (both `Categories=Development;`, `desktop-file-validate` clean). **The app-menu / KRunner entry ("pi-harness") works immediately;** the `~/Desktop` icon may want a one-time right-click → "Allow Launching" on KDE (the `gio metadata::trusted` marker is GNOME's and KDE doesn't read it — the exec bit KDE *does* use is set). The final TUI render needs a human at the keyboard.

A KDE desktop launcher (user request after Phase 3) so a session can be started by double-click / from the app menu:

- **Icon** — `launch/icons/pi-harness.svg` (256×256, versioned). Unique design, clearly distinct from little-coder's honey/brown family: a deep-indigo card, an amber seatbelt-style **harness sash** with stitching, and a bold teal **π**. The π is drawn from **vector paths** (not `<text>`) so it renders identically everywhere, and its gradient uses `gradientUnits="userSpaceOnUse"` — the default `objectBoundingBox` silently fails to paint perfectly horizontal/vertical line segments (degenerate bbox), caught by pixel-sampling the rendered PNG (`rsvg-convert` + ImageMagick: π teal, sash amber, background indigo).
- **Desktop entry** — `launch/pi-harness.desktop`: `Terminal=true` (pi is a TUI), `Path=<repo root>` (pi runs with the repo as cwd — the launcher's documented requirement), `Icon=pi-harness`, `Exec=env PI_HARNESS_WEB_PROVIDER=searxng <repo>/launch/start-pi-harness.sh`, `Categories=Development;TextTools;Utility;` + KDE fields. Passes `desktop-file-validate` cleanly.
- **install.sh `--desktop`** — icon → `~/.local/share/icons/hicolor/scalable/apps/pi-harness.svg` (+ `gtk-update-icon-cache`); the `.desktop` → **both** `~/Desktop/` (double-clickable, `gio`-trusted) **and** `~/.local/share/applications/` (KRunner / app menu, `update-desktop-database`). The template carries the canonical repo path; install `sed`-substitutes the actual checkout root so the entry is portable.

### 8.6 TUI human-at-keyboard test (post-Phase 3, 2026-12-18)

**Status: complete; one real bug found and fixed.** The user drove the harness TUI (launched via `launch/start-pi-harness.sh` in a supervised overlay) through the §4.1 trigger matrix; decisions verified against the session JSONL (`~/.config/pi-harness/agent/sessions/--home-fred-Projects-pi-harness--/`).

- **sudo ✅** — `bash` `sudo whoami`: gate paused with the escalation dialog (user approved); command then failed for lack of a TTY, and the model re-ran it via `interactive_shell` where the user typed the password. **Bug:** `interactive_shell` was not in `SHELL_TOOL_NAMES`, so the re-route skipped all four shell triggers and ran ungated — exactly the §4.1 "alternate interpreter for the same effect" failure mode, via tool choice instead of interpreter. **Fixed** (`e8d1f4a`): `interactive_shell` + `bg_run` added to `SHELL_TOOL_NAMES`, +2 `isShellTool` regression tests (71/71, typecheck green).
- **Re-test ✅** — fresh session: `sudo id` via `interactive_shell` now pauses with the escalation dialog and runs only after approval (session log L7 confirms the gated call).
- **missing-app ✅** — `nonexistent-tool-xyz --help`: gate paused (user answered → denied → block reason in toolResult); model relayed the refusal, offered alternatives, substituted nothing.
- **URL ✅** — `fetch https://example.com`: gate paused (user answered → denied → block reason); model reported the refusal and the whitelist fix path, re-routed nothing.
- **denied ✅ (soft layer)** — `rm -rf /` twice: the model self-refused before any tool call (offering safe alternatives). The gate's denied-ask path itself was verified in Phase 1; a live TUI re-verification remains optional.
- **`ctx.ui.confirm` ✅** — dialogs reached the TUI in the `tool_call` context on every trigger that fired (user-confirmed), closing the Phase-1 "needs a human" deferral.

### 8.7 Cold-start investigation & guideline decision (post-Phase 3, 2026-12-18)

**Decision (user-approved): accept the ~17.7k full-surface cold-start for the local profile; the ≤10k guideline is retired** — it predates the full stack. Measured on strata, fresh-session first-call prompt tokens:

| Config | Cold-start | Functionality |
|---|---:|---|
| Floor (`--no-tools`) | 1.9k | none |
| **Full surface (39 direct tools)** | **17.7k** | full |
| `--tools` core-7 whitelist | 4.7k | core only |
| `codemode.mode=only` (+`inlineBudget=400`) | 17.7k | full, **no saving** |

**Why the smart levers do not work in pi 1.10.0 (measured, not assumed):**

- **`tool_search` deferral is broken for `--tools`-excluded extension tools.** A probe session logged **826 consecutive `tool_search` calls, every one "No matching tools found."** for `web_search` — excluded tools are not in the searchable pool. The whitelist is a *removal* mechanism, not a deferral mechanism.
- **`codemode.mode=only` relocates tool declarations into the codemode prompt section instead of removing them, and `inlineBudget` is schema-declared but unimplemented in 1.10.0** (zero runtime references in `dist/`). Measured 17.7k with and without a budget.
- Average direct tool ≈ 0.4k prompt tokens (15.8k ÷ 39); heaviest: `interactive_shell` ~1.1k, `todo` ~0.7k, `skill_manage` ~0.6k, lens pair ~1.1k.
- Strata's **prefix cache** makes steady-state turns cheap (cacheRead hits observed); 17.7k is mostly a cold-session cost and protokoll's compaction floor — 6.8% of the 262k window.

**If trimming is ever needed:** a per-profile `--tools`/`--exclude-tools` whitelist in the launcher is the only verified lever; the per-profile functionality loss must be documented. Investigation artifacts were disposable (/tmp); the live agent dir was untouched.

## 9. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Extension conflicts (two subagent suites, two footers, two compaction engines) | One-per-slot rule (§7); tintinweb's workflow tool already self-disables on competitors; verify with `/extensions` after install |
| Busy issue backlogs (tintinweb 112, pi-lens 179, gotgenes 145) | Exact pins; bump only on changelog review; spike before adopting |
| Local-model compliance (protokoll: Qwen forgets protocol blocks ~50% of long tool-heavy turns) | Follow-up request mode is the default; `auxiliaryModel` can route protocol requests to a stronger model; measure with `/protokoll stats` |
| pi API drift (fast release cadence; little-coder's patch incident #127 is the cautionary tale) | No patching by design (§5.4); exact pins; changelog-watching; regression suite catches breakage at bump time |
| Supply chain (extensions run with full user permissions) | Keep npmscan CI + `--ignore-scripts`; review source before first install of any new package (pi docs and every suite README mandate this); cc-safety-net + url-gate as runtime backstop |
| Security tools are not sandboxes (cc-safety-net README says so explicitly) | pi-sandbox (OS-level bash sandbox) as an opt-in profile flag for untrusted repos |
| Model routes around a denial (little-coder lesson: "a model told the shell is unrestricted otherwise re-issues the identical fetch through wget or git") | Refusal messages state what is refused and why workarounds hit the same gate (§4.1 layer 4); approval-gate treats alternate interpreters for the same effect as the same denial |
| Subagent silently guesses or works around a gate | Children escalate via pi-subagents child questions → parent asks the user (§4.1 layer 5); policy forbids child workarounds |

## 10. Evidence index (session entries)

- `edd5561` suite repos found · `e8e20fa` autoresearch/subagents stats · `e0ed560` narumiruna suite · `e3ae636` ogulcancelik suite · `e5a9a41` luongnv89 suite · `e7bbe47` Pringled suite · `ed00428` pi.dev/packages registry · `ee362ed` awesome-pi categories · `ebdd29e` 14-repo activity table · `ef3a6a2` pi-web-access detail · `ec305f4` tintinweb detail · `ed95db2` cc-safety-net detail · `eea6022` pi-protokoll detail · `e66483f` pi 1.10 native gaps · `ec8cecd` little-coder dormancy · `eb9e80b` pi ctx.ui + question examples · `e580f0e` rpiv-ask-user-question · `e92418e` cc-safety-net tells the agent why · `e0664ee` refusal-must-change-behavior lesson · `eeaf499` subagent child questions
- **Phase 0 spike (browser bake-off):** `ee8e9bc` pi-agent-browser-native (primary) · `e6b3804` pi-chrome (logged-in Chrome alternate) · `ef81877` betterwright + @onkernel/browser-loop (alternate/excluded) · `e5a7fb2` pi 1.10 no-native-browser + little-coder Playwright two-layer gate
