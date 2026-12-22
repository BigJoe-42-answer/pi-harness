# Benchmark reproduction — pi-harness vs the little-coder baselines

**Status: baselines recorded; a full reproduction is deferred because of
verified environmental blockers, not because the work was skipped.** No numbers
here are fabricated. PLAN.md Phase 3 lists "benchmark reproduction (Aider
polyglot + terminal-bench per little-coder `docs/benchmark-*.md`)" with the exit
criterion "benchmark deltas vs little-coder baseline recorded"; this doc records
the baselines, the verified state of *this* machine, and exactly what a real run
would require.

---

## 1. The little-coder baselines (comparison targets)

Both come from `little-coder` — a different agent build (its own extensions +
`AGENTS.md` system prompt + small-model optimizations) — run on a dedicated
8 GB-VRAM laptop GPU. They are the reference points, **not** pi-harness results.

### 1.1 Aider Polyglot — 225 Exercism exercises, 7 languages

Source: `little-coder/docs/benchmark-qwen3.6-35b-a3b.md`.

| Model | Pass rate | Wall clock | Agent / context |
|---|---|---|---|
| **qwen3.6-35b-a3b** (UD-Q4_K_M) | **177 / 225 = 78.67 %** | ~26.8 h cumulative | little-coder v0.0.4, 32 768 ctx |
| qwen3.5-9b (run 1) | 104 / 225 = 46.22 % | — | little-coder, 16 K→32 K |
| qwen3.5-9b (run 2) | 101 / 225 = 44.89 % | — | little-coder |

Per-language (qwen3.6-35b-a3b): JavaScript 89.8 %, Python 88.2 %, C++ 84.6 %,
Java 76.6 %, Go 74.4 %, Rust 53.3 %. Hardware: i9-14900HX / 32 GB / RTX 5070
Laptop 8 GB, llama.cpp `-ngl 99 --n-cpu-moe 999 -c 32768`.

### 1.2 Terminal-Bench-Core v0.1.1 — 80 tasks

Source: `little-coder/docs/benchmark-terminal-bench-v0.1.1.md`.

| | |
|---|---|
| Model | llamacpp/qwen3.6-35b-a3b (UD-Q4_K_M, 22 GB) |
| Agent | little-coder v0.1.4 = **pi-coding-agent 0.68.1** + 16 TS extensions |
| Result | **32 / 80 = 40.0 %**, single attempt, **6 h 50 min** |
| Harness | `terminal-bench` 0.2.18, `--n-concurrent 1`, launched via `sg docker -c "tb run …"` |
| Turn cap / thinking / temp | 40 / 3000 / 0.2 |
| Failure modes | 35 genuinely-wrong, 12 agent_timeout, 1 parse_error |

---

## 2. How little-coder's benchmark harness works

`little-coder/benchmarks/aider_polyglot.py` drives one exercise per
`pi --mode rpc` subprocess through `rpc_client.py::PiRpc`. Three facts make this
**not** directly reusable for pi-harness:

1. **`PiRpc` is hardcoded to little-coder's repo.** `PI_BIN` =
   `little-coder/node_modules/.bin/pi`; extensions are enumerated from
   `little-coder/.pi/extensions/`; the system prompt is little-coder's
   `AGENTS.md` (via `--system-prompt` + `--no-context-files`).
2. **The tool names are little-coder's.** `ALLOWED_TOOLS` uses `glob` /
   `webfetch` / capitalized `Read`/`Write`/… — pi-harness's surface uses
   `find`, `web_search`, `fetch_content`, `ls` (no `glob`/`webfetch`).
3. **The scaffold is Python-only.** `LANG_DESCRIPTORS` ships just the Python
   entry; go/rust/cpp/javascript/java are omitted ("copy them verbatim from the
   Python repo's aider_polyglot.py when running the full benchmark").

Terminal-Bench reproduction additionally requires the `terminal-bench` CLI and
Docker (`sg docker -c "tb run …"` — every task runs in a container).

---

## 3. Verified state of *this* machine (the hard blockers)

Checked during Phase 3, not assumed:

| Check | Result | Consequence |
|---|---|---|
| `docker --version` | **`docker: command not found`** | Terminal-Bench **cannot run** (every task is a container) |
| `terminal-bench` CLI | not installed | TB harness unavailable |
| `~/Documents/polyglot-benchmark/` | **does not exist** | Aider Polyglot **cannot run** (no exercise corpus) |
| strata server | **exactly one slot** (one prompt at a time) | A full run would monopolize the only model server for hours-to-days |
| `rpc_client.py::PiRpc` | hardcoded to little-coder | Not reusable without a port (see §4) |

The missing corpus and missing Docker are environmental facts — there is nothing
to run *against* here, independent of compute or adaptation effort.

---

## 4. What a real reproduction would require

Even with the blockers lifted, a clean comparison needs all of the following:

**Model identity**
- Verify the server actually serves the pinned model before and during the run:
  `extensions/serving-model` shows the served id in the footer and warns on
  mismatch (llamaswap can swap the model under a pinned `models.json`; observed
  2026-12-23: served `qwen3.8-flash-next-iq3_s` vs pinned
  `qwen4-35b-a3b-ud-q6_k_xl`). A benchmark run should also assert
  `GET /v1/models` before each task batch.

**Corpus & tooling**
- Aider: provision the Exercism polyglot corpus at the benchmark root and
  complete the five missing language descriptors (the scaffold is Python-only).
- TB: install Docker + `terminal-bench` 0.2.x + the `terminal-bench-core@0.1.1`
  dataset.

**Port the RPC harness to pi-harness** (a real `rpc_client.py` fork):
- `PI_BIN` → `pi-harness/node_modules/.bin/pi`.
- `PI_CODING_AGENT_DIR` → `~/.config/pi-harness/agent` so the 11 pinned packages
  + settings load.
- Drop the `AGENTS.md` system-prompt override (pi-harness uses pi's default
  prompt + `benchmark-profiles`), or supply a pi-harness system prompt.
- Map `ALLOWED_TOOLS` to pi-harness names (`read`/`write`/`edit`/`bash`/`grep`/
  `find`/`ls`/`web_search`/`fetch_content`).
- **Approval path:** pi-harness's `approval-gate` *fails closed* headless
  (PLAN.md §4.1). A headless benchmark run needs an explicit accept-all/benchmark
  mode for the gate (or to run with the gate disabled), else every gated command
  is blocked. little-coder sidesteps this with `LITTLE_CODER_PERMISSION_MODE=
  accept-all` + auto-confirming RPC `extension_ui` requests.

**Compute**
- Aider: ~26.8 h on a *dedicated* 8 GB GPU for the full 225; on the shared
  single-slot strata server it would be longer and would block all other use. A
  sample (20–30 exercises) is the realistic option, still hours.
- TB: 6 h 50 min for 80 tasks even on fast hardware, and it needs Docker.

**A fair baseline (the crux)**
- To isolate the *harness* effect, serve the **same** model little-coder used
  (qwen3.6-35b-a3b UD-Q4_K_M) on the same hardware with the same pi version —
  or explicitly label any delta as including model differences.

---

## 5. Why a "delta" right now would not be apples-to-apples

| Axis | little-coder baseline | pi-harness (strata) |
|---|---|---|
| Model | qwen3.6-35b-a3b **UD-Q4_K_M** / qwen3.5-9b | qwen4-35b-a3b-ud-**q6_k_xl** |
| Model generation | Qwen **3.6** / 3.5 | Qwen **4** |
| pi version | **0.68.1** (TB run) | **1.10.0** |
| Agent build | little-coder, 16 extensions + AGENTS.md + small-model opts | 46 tools, 11 packages, profiles |
| Hardware | dedicated RTX 5070 8 GB | shared single-slot strata |

A number produced here would conflate harness changes with model-generation,
quantization, pi-version, and hardware differences. Reporting it as "the
pi-harness vs little-coder delta" would be misleading — which is why no such
number is stated.

---

## 6. Honest status & recommendation

- **Baselines: recorded** (§1), with sources.
- **Full reproduction: not performed.** Blocked by a missing exercise corpus
  (aider), missing Docker (TB), single-slot compute, and a harness hardcoded to
  a different repo. These are verified environmental facts.
- **No deltas are claimed or fabricated.**
- **Recommendation:** treat benchmark reproduction as a future task with a
  budgeted window (Docker + corpus provisioning + an `rpc_client` port + a
  dedicated model server, ideally serving qwen3.6-35b-a3b UD-Q4_K_M to match the
  baseline). Until then, pi-harness's capability evidence is the Phase 0–2
  verification (tool-surface dumps, protokoll compaction measurements, the
  agent-browser smoke test) rather than a benchmark score.

## Sources

- `little-coder/docs/benchmark-qwen3.6-35b-a3b.md` — Aider Polyglot 78.67 %
- `little-coder/docs/benchmark-terminal-bench-v0.1.1.md` — Terminal-Bench 40.0 %
- `little-coder/docs/benchmark-reproduction.md` — methodology, qwen3.5 two-run
- `little-coder/benchmarks/aider_polyglot.py`, `rpc_client.py` — harness architecture