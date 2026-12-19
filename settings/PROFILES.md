# pi-harness profiles — local vs frontier

Phase 2 "profile split local vs frontier" (PLAN.md §8). Two documented profiles
share one installed stack; the split lives in the `harness` settings block
(resolved per-model by `benchmark-profiles`) plus two documented manual switches.

## Local profile — the default

Provider `strata` (llama.cpp, `http://192.168.40.112:8080/v1`), model
`qwen4-35b-a3b-ud-q6_k_xl`, **262,144** context window, **exactly one slot**
(one prompt in flight at a time).

| Concern | Setting | Why |
|---|---|---|
| Compaction | `pi-protokoll` (`compaction: "protocol"`) | Protocol-based tiered compaction, purpose-built for local models (PLAN §4). One compaction engine per profile (§9). |
| Memory background review | `pi-hermes-memory` `reviewEnabled:false`, `correctionDetection:false` | Both spawn a child pi request **on the session model**; on a one-slot server those queue behind (or ahead of) the user's turn. Explicit memory tools stay active. |
| Temperature | **set** (`0.2`) | Local servers accept the `temperature` field; `benchmark-profiles` injects it only for providers in its accept list (`llamacpp`/`ollama`/`lmstudio`/`strata`). 0.2 = conservative coding default (deterministic, not frozen); tunable. |
| Thinking | pi **native** levels (`Shift+Tab` / `--thinking`) | No profile override; the model is `reasoning:true`. |
| Context / max_tokens | from the model registry (`models.json`: 262144 / 16384) | `resolveContextLimit` uses the model's registered window when the profile doesn't override. Precedence (PLAN §11 finding 5): existing value set by another extension → profile `context_limit` → model's registered window → 32768 fallback. The hook fills `contextLimit` only when it is still `undefined` — it never overwrites. |

## Frontier profile — when Anthropic/OpenAI creds exist

Provider keys `anthropic/*` and `openai/*` (template entries in `model_profiles`).

| Concern | Setting | Why |
|---|---|---|
| Temperature | **must NOT be set** | Hosted reasoning models (OpenAI o-series, Copilot gpt-5.x) hard-reject `temperature` with a 400 (little-coder issue #33). `providerAcceptsTemperature` already gates injection; frontier profiles simply don't set it. |
| Memory background review | `reviewEnabled:true`, `correctionDetection:true` may be enabled | A frontier model (or `llmModelOverride` → a stronger model) can absorb background-review requests without contending with the user's slot. **Manual switch** — hermes config is global (agent dir), not per-model. |
| Compaction | `pi-protokoll` works; `billion-context`/`context-mode` are frontier-oriented alternates (PLAN §4) | One compaction engine per profile; swapping requires a changelog review (§7). |
| Context / max_tokens | model-specific; set `context_limit` in the profile if the registry default is wrong | — |

## How the split is wired

- `benchmark-profiles` resolves a per-model profile from the `harness` settings
  block: `model_profiles` keyed by `provider/model` (separator-insensitive, so
  `strata/*` matches every strata model), falling back to `default_model_profile`.
- The temperature split is enforced **twice**: frontier profiles don't set
  `temperature`, and `providerAcceptsTemperature` gates injection at the provider.
- The hermes `reviewEnabled` local-off / frontier-on distinction is a **documented
  manual switch** (hermes reads one global `hermes-memory-config.json`, not a
  per-model profile). Flip it when moving to a frontier model.

## Switching profiles

Local is the default (`defaultProvider: "strata"`). To move to frontier:
1. Add the provider creds and set `defaultProvider`/`defaultModel` to the frontier model.
2. Fill the frontier `model_profiles` entry (context_limit, thinking_budget as needed; **no temperature**).
3. Flip `hermes-memory-config.json` → `reviewEnabled:true`, `correctionDetection:true`.
4. Re-run the tool-surface dump + cold-start measurement (frontier tool specs may differ).