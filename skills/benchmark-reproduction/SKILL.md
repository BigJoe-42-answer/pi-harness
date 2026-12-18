---
name: benchmark-reproduction
description: >-
  Methodology for running coding-agent benchmarks/eval batteries reproducibly and
  reporting the numbers honestly: pin the environment, guard inference-runner
  stability, run more than once to measure variance, and separate model capability
  from infrastructure noise. Use when launching, re-running, reproducing, or
  reporting any benchmark, eval, or score battery (e.g. GAIA, terminal-bench,
  Aider polyglot, or an internal harness battery).
---

# Benchmark reproduction

A benchmark number is only meaningful if you can say *what produced it* and
*how stable it is*. Most bad benchmark results are infrastructure artifacts, not
model capability. Treat reproduction as an experiment with controls.

## 1. Pin the environment before the first run

Record, in the run's artifacts, the exact:
- model id, weights revision, and **quantization** (e.g. Q4_K_M) — a different
  quant is a different model.
- inference runtime + version (llama.cpp / ollama / vLLM build), and the
  serving parameters that matter: context window, `temperature`, thinking/reasoning
  budget, and any `keep_alive`-style timeout.
- harness commit/version and the tool surface (which extensions/packages are
  loaded). A changed system prompt or tool list changes results.
- hardware that could throttle (GPU model, VRAM, ambient/thermal notes).

If any of these change between runs, the runs are **not** comparable — say so.

## 2. Guard inference-runner stability (the big one)

Long agent runs interleave inference calls with multi-minute tool executions
(builds, test suites, installs). Two failure modes silently corrupt results:

- **Idle-unload timeout.** If the runtime unloads the model between calls (e.g.
  ollama's default 5-minute `keep_alive`), the next call spawns a *fresh* runner.
  Set the timeout to "never" for the duration of a benchmark (e.g.
  `keep_alive: -1`), or keep tool steps under the timeout.
- **Mid-run runner replacement/crash.** After hours of sustained inference a
  runner can die and be silently replaced. Replacement runners — inheriting
  fragmented GPU state and thermal load — often produce a **sharp ~20 pp drop**
  on the tracks they serve, concentrated in consecutive-fail clusters rather
  than scattered.

Controls: watch for a sudden pre/post pass-rate cliff on a single track; if you
see one, mark the run **contaminated** and discard it rather than averaging it
into the headline. A fresh runner started *before* the benchmark is fine; a
replacement mid-benchmark is not equivalent to a cold start.

## 3. Sandbox the tests under test

A buggy generated program can OOM or hang the whole box and take the benchmark
down with it. Run each exercise's tests under a memory/time limit (e.g.
`systemd-run --scope -p MemoryMax=4G`, `ulimit`, or a container) so one bad
exercise fails in isolation instead of corrupting the run.

## 4. Run more than once; measure variance

One run is an anecdote. Run the battery at least twice under identical pins and
report:
- headline pass rate **per run** and the **mean ± spread** (do not report a
  single number as "the" result).
- **deterministic vs flaky** split: exercises with the same outcome across runs
  vs those that flip. The run-to-run variance lives entirely in the flaky set;
  say how big it is.
- per-language / per-category breakdown, and whether tracks reproduced exactly.

A small gap between two clean runs (a few exercises) is stochastic variance at
the sampling temperature — report it as such, not as a regression.

## 5. Report honestly

- Publish contaminated runs and explain why they were excluded; do not quietly
  drop them.
- Distinguish **model capability** from **scaffold/tooling** effects (e.g. a
  write-guard or retry path may be worth several points — quantify it if you
  can, but label it).
- Save per-exercise results as artifacts (JSON) alongside the report, with the
  run configuration table, so anyone can re-run and compare.
- If wall-clock degraded (thermal throttling) but pass rates held, say so —
  slower inference is not worse results.

---
*Provenance: distilled from little-coder `docs/benchmark-reproduction.md`
(Aider Polyglot, 225 exercises, two clean runs ≈45.6%, plus the runner-replacement
degradation post-mortem). The harness battery here targets strata/local and
frontier models; the same controls apply.*