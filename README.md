# pi-harness

A coding harness built on [pi](https://pi.dev) (`@earendil-works/pi-coding-agent`),
assembled from **maintained community extensions** plus three harness-owned
extensions, config, and an installer. **Private — never published**
(`license: UNLICENSED`).

It is *not* a pi fork. pi stays unmodified (no patching — see PLAN.md §5.4);
pi-harness is an explicit, exact-pinned composition of community packages, a
command-safety gate, per-model profiles, and a reproducible install.

> **Status:** Phases 0–3 are complete and verified, and the §11 code-quality
> remediation (8 work packages, 25 findings) is implemented. The live harness
> loads **66 non-MCP tools with no conflicts** on pi 1.11.0 / Node 26 / the strata local
> model, with **111/111 tests** green. Full detail in [`PLAN.md`](PLAN.md) §8 and
> [`reports/`](reports/).

## Design principles

- **One extension per capability slot** — no two packages fighting over the same
  job (one compaction engine, one footer, one subagent suite). Conflicts are
  fail-loud: pi aborts the session on a tool-name collision.
- **Explicit exact pins, nothing auto-loaded from a cwd** — the agent dir's
  `settings.json` `packages[]` is the source of truth; a random directory on disk
  never changes agent behavior.
- **Supply-chain discipline** — `--ignore-scripts` everywhere, source review
  before the first install of any new package, exact pins bumped only after
  reading each changelog, and an npmscan lockfile scan in CI. See
  [`docs/PINNING.md`](docs/PINNING.md).
- **Local-first** — designed around a single-slot local model server (strata /
  llama.cpp): background features that would spawn extra model requests are off
  by default, and the local profile injects `temperature` where frontier models
  would reject it.

## Quick start

```sh
./install.sh                 # node check → npm i --ignore-scripts → agent dir → pinned packages
launch/start-pi-harness.sh   # TUI session (owns a session-scoped SearXNG, sets env, execs pi)
```

Requirements: **node ≥ 22.19** (pi's floor) and **python3** (install.sh uses it
for JSON stripping and `.desktop` substitution), a strata API key at
`~/.config/strata/key` (mode 600), and optionally a SearXNG instance at
`127.0.0.1:8888` (the launcher starts/stops a quadlet session-scoped, or reuses
one). Agent-dir config files are **write-once**: re-running `install.sh` never
clobbers your edits — delete a file to re-materialise its defaults. Headless
probe (no TUI):

```sh
PI_CODING_AGENT_DIR=~/.config/pi-harness/agent \
LLAMACPP_API_KEY=$(cat ~/.config/strata/key) \
./node_modules/.bin/pi \
  -e ./extensions/approval-gate/index.ts \
  -e ./extensions/benchmark-profiles/index.ts \
  -e ./extensions/serving-model/index.ts \
  -p "…"
```

## Architecture

| Piece | What it is |
|---|---|
| `extensions/approval-gate` | The **one** command-safety gate (§4.1). Uses `cc-safety-net` as a *library* (`checkCommand`), not as a pi package. Four triggers pause-and-ask in the TUI and **fail closed** headless, each logged to the session JSONL: `sudo` (hands the user the `LOG=$(mktemp); sudo … 2>&1 \| tee "$LOG"` pattern), missing binary, cc-safety-net `denied`, and URL-allowlist. Refusals forbid re-routing the same effect through another interpreter. |
| `extensions/benchmark-profiles` | Per-model profile resolution (§5.2): `harness.model_profiles` **prefix** keys, settings merge-order regression, context-limit resolution, and `temperature` injection for local providers only. |
| `extensions/serving-model` | Shows the model the local server **actually serves** in the footer. pi's footer prints the configured id from `models.json`; llamaswap can swap the served model underneath it. Queries the active provider's `/models` (session start, model switch, after each turn, `/serving`) and warns on mismatch. |
| Community packages (11) | One per capability slot, exact-pinned in `settings.json` + `install.sh` — see the table below. |
| `settings/` | `*.example` configs materialised into the agent dir by `install.sh` (settings, web-search, models, approval-policy, protokoll, pi-lens, hermes-memory, `mcp.json` — MCP registrations, e.g. the FreeCAD bridges); `PROFILES.md` documents the local-vs-frontier split. |
| `skills/` | pi-native Agent Skills (`research-workflow`, `benchmark-reproduction`), deployed to the agent dir's `skills/`. |
| `launch/start-pi-harness.sh` | Launcher: session-scoped SearXNG lifecycle (non-blocking start — see the 90s podman wait-unit cap in `launch/podman-wait-network-online.override.conf`), agent-dir/env setup, sources the strata key, execs pi with the harness extensions via `-e`. |

### Community stack (exact pins)

| Slot | Package |
|---|---|
| sub-agents | `pi-subagents@0.90.0` |
| web fetch/search | `pi-web-access@0.49.0` |
| browser | `pi-agent-browser-native@0.9.90` |
| compaction | `pi-protokoll@0.9.14` |
| memory + session-search | `pi-hermes-memory@0.13.0` |
| todo | `@juicesharp/rpiv-todo@2.16.0` |
| plan mode | `@narumitw/pi-plan-mode@0.67.0` |
| checkpoints | `pi-checkpoints@0.1.1` |
| background jobs | `pi-background@0.4.19` |
| interactive shell | `pi-interactive-shell@0.18.0` |
| code intelligence | `pi-lens@4.6.2` |

Two candidates were **excluded with evidence** (PLAN.md §8.3): pi-session-recall
(its `session_search` hard-collides with pi-hermes-memory's — pi aborts the whole
session) and pi-lsp (lost the lens/LSP bake-off, 7/9 vs 8/9 planted errors).

## Tool surface

**66 non-MCP tools, no conflicts** (63 from the pinned stack + 3 native
MCP-client tools once `mcp.json` is materialised; 261 total with the FreeCAD
MCP servers; pi-subagents 0.91.0 declares 23 subagent-family tools). Verify
with the deterministic `getAllTools()` dump —
do *not* trust the model to list its own tools (small-model self-reports are
unreliable):

```sh
PI_CODING_AGENT_DIR=~/.config/pi-harness/agent ./node_modules/.bin/pi \
  -e ./extensions/approval-gate/index.ts -e ./extensions/benchmark-profiles/index.ts \
  -e ./spike/extensions/dump-tools.ts -p "Reply with exactly: OK"
```

The surface spans file ops (`read`/`write`/`edit`/`ls`/`find`/`grep`), shell
(`bash`/`powershell`/`interactive_shell`), web (`web_search`/`fetch_content`/
`get_search_content`/`agent_browser`), code intelligence (pi-lens: `read_symbol`/
`symbol_search`/`lsp_navigation`/`lens_diagnostics`/`ast_grep_search`/…), memory
(`memory_*`/`session_search`/`protocol_*`), sub-agents, todo, plan-mode,
checkpoints, background jobs, `skill_manage`, and `tool_search`. Cold-start is
~17.7k prompt tokens (6.8% of strata's 262k window).

## Security model (read this)

The approval-gate is a **tool-layer** gate, not a network boundary. It judges every URL a tool
names in its input (`url`, `urls[]`), every URL inside a shell command, fetch-capable flags
(`includeContent`/`fetchContent`), sudo/root escalation, missing applications, and destructive
commands (via cc-safety-net as a library). It **cannot** see:

- **Browser-internal navigation.** `agent_browser` clicks, JS/meta redirects, and form submits
  happen inside the Chromium the `agent-browser` CLI drives; neither pi nor the CLI exposes a
  request-interception hook (verified against pi-agent-browser-native 0.9.90 + agent-browser
  0.45.1, 2026-12-18). Treat browser sessions as trusted-navigation contexts, or add a
  network-layer boundary. The decision logic exists (`browserRequestAllowed` in
  `extensions/approval-gate/gate.ts`) and is ready to wire if a hook ever appears.
- **Scripts and package-manager traffic.** A script making its own HTTP calls, or `npm install`
  reaching the registry, never passes through a tool input.
- **Redirect hops.** `curl -L` follows redirects the gate never judged.
- **Search-provider endpoints.** pi-web-access's SearXNG endpoint lives in `web-search.json`;
  the gate does not judge it.

cc-safety-net is a command **parser, not a sandbox** (its README says so explicitly); when it
fails to load, the gate fails closed and blocks shell commands. For untrusted repos, the
opt-in OS-level backstop is `pi-sandbox` (PLAN §9).

## Profiles (local vs frontier)

`benchmark-profiles` reads the `harness` block of `settings.json`:

- `strata/` (local) → `{ "temperature": 0.2 }` — local servers accept it.
- `anthropic/`, `openai/` (frontier) → `{}` — hosted reasoning models **400** on
  `temperature`, so it is never injected.

Keys are **prefixes**, not globs. Full split + rationale:
[`settings/PROFILES.md`](settings/PROFILES.md).

## Testing & CI

```sh
npm test               # vitest run (111 tests)
npm run typecheck      # tsc --noEmit (TS 7) over extensions/ + test/
bash scripts/ci.sh     # local CI: typecheck + tests + lockfile integrity guard
```

`.github/workflows/ci.yml` (typecheck + tests on push to main / PR) and
`.github/workflows/npmscan.yml` (commit-pinned lockfile supply-chain scan,
PR-triggered on lockfile changes) are the GitHub CI definitions — the repo is
**live on GitHub** (private), so CI runs on every push. `scripts/ci.sh` runs the
identical gates locally plus a lockfile-integrity guard. Tests use vitest with
plain `node:assert` (migrated from `node --test` in Phase 3).

## Layout

```
pi-harness/
├── extensions/          # harness-owned: approval-gate, benchmark-profiles, serving-model
├── settings/            # *.example configs + PROFILES.md (materialised to agent dir)
├── skills/              # pi-native skills (research-workflow, benchmark-reproduction)
├── launch/              # start-pi-harness.sh + SearXNG quadlet
├── docs/                # PINNING.md + benchmark-reproduction.md
├── .github/workflows/   # ci.yml + npmscan.yml (GitHub CI)
├── scripts/ci.sh        # local CI
├── test/                # vitest suite
├── spike/               # Phase-0/2 experimental artifacts + evidence (bake-off)
├── reports/             # phase0/1/2/3 reports
├── install.sh           # idempotent installer
├── PLAN.md              # the plan (read §0, then §8 roadmap)
└── CHECK_PLAN.md        # standing review plan: redundancy, stale pins, alternatives
```

## Documents

- [`PLAN.md`](PLAN.md) — the full plan; a fresh session starts at §0, then §8 (roadmap).
- [`CHECK_PLAN.md`](CHECK_PLAN.md) — a separate standing review: redundancies, stale pins, and better/native alternatives to the pinned stack (plan only; findings table starts empty).
- [`reports/`](reports/) — phase0 spike, phase1 MVP, phase2 full-stack, phase3 hardening.
- [`settings/PROFILES.md`](settings/PROFILES.md) — local-vs-frontier profile split.
- [`docs/PINNING.md`](docs/PINNING.md) — exact-pin & supply-chain policy.