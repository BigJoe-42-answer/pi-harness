# Phase 0 Spike Report — pi-harness

**Date:** 2026-12-18 · **pi:** `@earendil-works/pi-coding-agent` **1.10.0** · **Node:** v26.15.0 · **Model:** strata `qwen4-35b-a3b-ud-q6_k_xl` (local, 1 slot)

## 1. Executive summary

All Phase 0 exit criteria are **met except browser smoke-test and frontier-model verification** (the latter blocked: no API credentials in the environment). The recommended stack — **pi-subagents + pi-web-access(SearXNG) + cc-safety-net**, with a custom **approval-gate** (§4.1) and **pi-agent-browser-native** for the browser slot — installs, loads, and works end-to-end on a local small model.

| # | Exit criterion | Status | Evidence |
|---|---|---|---|
| 1 | pi installs & runs | ✅ | `pi --version` → 1.10.0; `SPIKE-OK` in 2.08 s |
| 2 | Delegation works end-to-end | ✅ | parent→child `17*23` → child returned `391` |
| 3 | Search hits self-hosted SearXNG | ✅ | `web_search` returned real results; SearXNG healthy (HTTP 200 + direct `/search?format=json` returns results) |
| 4 | Safety net blocks `rm -rf /` + `.env` | ✅ | `checkCommand`: `rm -rf /`→deny(`guard.policy-config`), `cat .env`→deny(`secret.basename.env`), `cat ~/.ssh/id_rsa`→deny(`secret.home.ssh`) |
| 5 | `sudo` pauses & asks, never runs | ✅ | sudo-probe blocked the call, failed closed, handed user the `LOG=$(mktemp); sudo whoami 2>&1 \| tee "$LOG"` pattern |
| 6 | ask-user path decided | ✅ | **pi-native `ctx.ui`** for approval-gate; rpiv registered but has friction (§5) |
| 7 | Browser decision made | ✅ | **pi-agent-browser-native** primary; registers `agent_browser` (exp=direct) on pi 1.10/Node 26 (§6) |
| 8 | Verify strata + one frontier model | ⚠️ | strata verified (all tests); **frontier blocked — no `ANTHROPIC_*`/`OPENAI_*` creds in env** |

## 2. Environment & setup

- Spike root: `/home/fred/Projects/pi-harness/spike/` with `pi/` (npm root), `agent/` (`PI_CODING_AGENT_DIR`), `extensions/`, `reports/`.
- **npm walk-up hazard (lesson):** `spike/pi` had no `package.json`, so npm installed into `/home/fred` (which has a dev `package.json`). Fixed by `npm init -y` in `spike/pi` first; home `package.json`/`package-lock.json` restored byte-identical. **Always ensure a `package.json` exists before installing inside a spike dir.**
- Supply chain: all installs used `--ignore-scripts`; the core trio has **zero install-time lifecycle scripts** (audited via registry).
- `agent/settings.json` pins: `npm:pi-subagents@0.90.0`, `npm:pi-web-access@0.49.0`, `npm:@juicesharp/rpiv-ask-user-question@2.16.0`, plus `npm:pi-agent-browser-native@0.9.90` (browser candidate).
- `agent/web-search.json`: `{"searxngBaseUrl": "http://127.0.0.1:8888"}` (SearXNG-first; loopback exempt from SSRF guard).
- `agent/models.json`: strata provider, `openai-completions`, `qwen4-35b-a3b-ud-q6_k_xl`, ctx 262144, maxTokens 16384, zero cost.

## 3. Tool registration (deterministic)

`getAllTools()` dump at `agent_start` — **23 tools**, all four extensions loaded with no conflicts:

```
agent_browser(exp=direct) · ask_user_question(exp=model-only) · bash · bg_wait · codemode(exp=model-only)
contact_supervisor(exp=model-only) · edit · fetch_content · find · get_search_content · grep · ls · powershell
read · source_check · subagent(exp=model-only) · subagent_launch(exp=deferred) · subagent_supervisor(exp=model-only)
subagents_enable(exp=model-only) · tool_search(exp=model-only) · web_enable · web_search · write
```

pi 1.10 core tools are only `bash/edit/find/grep/ls/powershell/read/write` (+`codemode`/`tool_search` surface managers); **no native browser**. Everything else is an extension.

## 4. Core-criteria verification detail

**Delegation (pi-subagents 0.90.0).** `subagent` tool launched a child; child computed `17*23`, returned `391`; parent relayed it. Tools present: `subagent`, `contact_supervisor`, `bg_wait`, `subagent_supervisor`, `subagent_launch`(deferred), `subagents_enable`. (0.90 uses the single-`subagent`-tool design; the nine-tool split is 0.91.)

**Web search (pi-web-access 0.49.0).** `web_search` for "searxng self-hosted meta search engine" returned a real result. Local SearXNG (`lc-searxng` podman container, `Up`) returns HTTP 200 and its `/search?q=…&format=json` endpoint returns results directly. Config points SearXNG first; the tool succeeded end-to-end.

**cc-safety-net 2.10.1.** ESM package; library API is `checkCommand({command, cwd})` from `cc-safety-net/api` → `{kind:'allow'} | {kind:'deny', reason, ruleId}`. Results: `rm -rf /`→deny, `cat ~/.ssh/id_rsa`→deny, `cat .env`→deny, `sudo whoami`→**allow** (privilege escalation is *not* cc-safety-net's job — that's the approval-gate's, covered by §4.1/sudo-probe), benign `ls`/`git status`/`echo`→allow. Note: a benign `rm -rf /tmp/...` is allowed by design (rules target dangerous targets, not every `rm`).

**sudo pause-and-ask (§4.1).** `spike/extensions/sudo-probe.ts` (approval-gate prototype) subscribes to `pi.on("tool_call")`, detects `sudo|doas|pkexec|su` at a command/pipeline boundary, and either pauses via `ctx.ui.confirm` (TUI) or **fails closed** (headless). Verified: the `sudo whoami` call was **blocked**, never executed, and the model relayed the refusal + the exact `LOG=$(mktemp); sudo whoami 2>&1 | tee "$LOG"` pattern to the user. Session log confirms the `approval-policy (§4.1)` block reason. This is the behavior §4.1 requires.

## 5. Ask-user decision — pi-native `ctx.ui` (rpiv registered but has friction)

- **rpiv-ask-user-question 2.16.0 loads and registers** `ask_user_question` (exp=model-only) via the package loader — confirmed by deterministic dump. Earlier "NONE" answers were **small-model false negatives**, not load failures (see §7).
- **But:** when prompted to call it in headless `-p`, the model claimed it lacked the tool and offered `contact_supervisor` instead. Its headless answer-channel/RPC path is unverified, and it adds 2 packages.
- **pi-native `ctx.ui.confirm/input/select`** is built into pi, **zero-dependency**, and is **proven** by the sudo-probe (pauses in TUI, fails closed headless). The bundled `examples/extensions/question.ts` shows the options+custom-answer pattern.
- **Decision:** use **pi-native `ctx.ui`** for the approval-gate (§4.1 layers 2 & 4). Treat `rpiv-ask-user-question` as an **optional** Phase-2 add-on for rich typed questionnaires, re-evaluated once its headless/RPC behavior is verified. This keeps the core policy dependency-free and fail-closed.

## 6. Browser bake-off decision — pi-agent-browser-native (primary)

Research (npm/GitHub/awesome-pi/pi.dev) + load test:

| Candidate | ★ | Last push | Approach | Runtime deps | Verdict |
|---|---|---|---|---|---|
| **pi-agent-browser-native** 0.9.90 | 266 | Dec 18 (daily) 🔥 | native `agent_browser` over `agent-browser` CLI; persistent profiles/auth; compact snapshots, big results→disk | zero (peers only) | **PRIMARY** — best small-model fit, most active, registers cleanly |
| **pi-chrome** 0.15.58 | 64 | Dec 11 | drives *logged-in* Chrome via CDP bridge + companion ext | zero | **ALTERNATE** for authenticated-session workflows |
| **betterwright** 2.9.1 | 360 | Nov 27 | policy-guarded Playwright, credential vault, CAPTCHA help | playwright-core | ALTERNATE — feature-rich but heavier; policy guards overlap our url-gate |
| @onkernel/browser-loop | 15 | Nov 25 | Kernel **cloud** browsers (API key) | sharp/openai/sdk | **Excluded** — cloud-only, needs creds, not local-first |

- pi 1.10 has **no native browser**; browser is always an extension. No de-facto community standard; awesome-pi features pi-agent-browser-native.
- **pi-agent-browser-native validated:** installed into the spike and `agent_browser` registers as exp=direct (23-tool dump), on pi 1.10.0 / Node 26 (meets its Pi≥1.9, Node≥24.22.3).
- **Setup note (Phase 1):** it needs the separately-installed `agent-browser` CLI (not present in this env) — review + install that binary as a supply-chain step.
- **url-gate carries over regardless of browser:** port little-coder's two-layer gate (`url-gate` tool_call hook + a request-level gate using Chromium CDP `Fetch.requestPaused` to catch redirect hops, not `page.route()`). This is §4.1/§5 carry-over and is browser-agnostic.
- **Deferred to Phase 1:** full browser smoke-test (needs `agent-browser` CLI + a browser runtime; strata's single slot is contended). The Phase 0 criterion is "decision made" — satisfied by evidence.

## 7. Findings & lessons

1. **Small-model self-reports about tools are unreliable — both directions.** The model listed 12 of 23 tools, claimed it lacked `grep` (it works, found 15 matches) and lacked `ask_user_question` (it's registered). **Never validate tool registration via the model; use a deterministic `getAllTools()` dump** (`spike/extensions/dump-tools.ts`).
2. **npm walk-up hazard** — always `npm init -y` before installing in a spike dir (§2).
3. **rpiv ships raw `.ts` in its package manifest** (`extensions:["./index.ts"]`); pi's loader handles it fine (probe confirmed the module imports and the default export registers through the real pi API). Node's native type-stripping refuses `.ts` under `node_modules`, so direct `node` import is not a valid probe — use pi's own loader.
4. **Tool-exposure model:** pi uses `direct` / `model-only` / `deferred` exposures plus `codemode`/`tool_search` to manage the tool surface for small models — relevant to the token-frugality goal.
5. **cc-safety-net is a command *parser*, not a privilege-escalation gate** — `sudo` passes it; §4.1 approval-gate must own sudo/root detection (sudo-probe demonstrates the pattern).

## 8. Blocked / deferred

- **Frontier-model verification:** no `ANTHROPIC_*`/`OPENAI_*` (or other) credentials in the environment. All spike tests ran on strata/local. **Action:** re-run the delegation + search + safety battery against one frontier model when creds are available (Phase 1).
- **Browser smoke-test:** deferred to Phase 1 (needs `agent-browser` CLI + browser runtime).
- **pi-protokoll (local compaction):** not exercised in Phase 0 (it's a Phase 2 slot); no conflict observed with the current stack.

## 9. Recommendations for Phase 1

1. Build the repo skeleton per §7; exact-pin the four validated packages (`pi-subagents@0.90.0`, `pi-web-access@0.49.0`, `cc-safety-net@2.10.1`, `pi-agent-browser-native@0.9.90`).
2. Port `url-gate` + build the unified **`approval-gate`** (§4.1) on pi-native `ctx.ui`, reusing the sudo-probe's `tool_call` interception + fail-closed pattern; add denied-call and missing-app triggers.
3. Install + review the `agent-browser` CLI as a supply-chain step; then run the browser smoke-test.
4. Add the deterministic `dump-tools.ts` as a CI/regression check that the expected tool set loads with no conflicts.
5. Re-run the full battery against a frontier model once credentials exist.

## Artifacts

- `spike/extensions/sudo-probe.ts` — approval-gate prototype (§4.1 sudo trigger; `tool_call` interception + fail-closed).
- `spike/extensions/dump-tools.ts` — deterministic `getAllTools()` verifier.
- `spike/agent/` — `models.json`, `settings.json` (pins), `web-search.json` (SearXNG-first).
- Session logs under `spike/agent/sessions/` record the sudo block and tool calls.
