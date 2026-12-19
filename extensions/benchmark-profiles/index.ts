/**
 * benchmark-profiles — per-model profile mapping for pi-harness.
 *
 * Port of little-coder's benchmark-profiles, slimmed per PLAN.md §5.2: pi now
 * has NATIVE thinking levels (Shift+Tab, /settings, --thinking), so the
 * little-coder skill/knowledge/turn budgets and required-tools scaffolding are
 * dropped. What is kept is the part with no pi equivalent and a hard-won lesson:
 *
 *   - per-model profile mapping (model_profiles / default_model_profile), and
 *   - the settings MERGE ORDER (baseline → user, field-by-field per profile), so
 *     a user raising one field does not have to restate the others and cannot
 *     accidentally drop them (little-coder issue #130), and
 *   - the env → profile → default override order, and
 *   - temperature injection for local servers that accept it (hosted reasoning
 *     models hard-reject `temperature` with a 400 — little-coder issue #33).
 *
 * Profiles live in the `harness` settings block. Candidates, lowest precedence
 * first: the agent dir's settings.json, then the XDG config-home settings.json.
 * Later (user-level) files win, merged field-by-field per profile.
 *
 * The pure resolver (mergeProfileSettings / normKey / resolveProfileFrom /
 * resolveContextLimit / providerAcceptsTemperature) is exported for unit tests;
 * the hooks only wire it to pi events.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface ModelProfile {
  context_limit?: number;
  max_tokens?: number;
  thinking_budget?: number;
  max_retries?: number;
  temperature?: number;
  prefer_text_tools?: boolean;
  benchmark_overrides?: Record<string, Partial<ModelProfile>>;
}

interface HarnessSettings {
  default_model_profile?: ModelProfile;
  model_profiles?: Record<string, ModelProfile>;
  [key: string]: unknown;
}

let settings: HarnessSettings | null = null;
let loaded = false;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Merge an overlay settings block over a base one, overlay winning field-wise.
 *
 *  Deliberately shallow-but-PER-PROFILE: `model_profiles["llamacpp/x"]` merges
 *  field by field, so a user raising `thinking_budget` does not have to restate
 *  `temperature` / `max_tokens` / `benchmark_overrides` (and cannot drop them by
 *  writing a partial profile). Unknown top-level keys pass through so a newer
 *  schema is not silently discarded. Exported for testing. */
export function mergeProfileSettings(
  base: HarnessSettings,
  overlay: HarnessSettings,
): HarnessSettings {
  const out: HarnessSettings = { ...base };
  for (const [key, value] of Object.entries(overlay ?? {})) {
    const baseVal = (base as Record<string, unknown>)[key];
    if (key === "model_profiles" && isRecord(baseVal) && isRecord(value)) {
      const profiles: Record<string, unknown> = { ...baseVal };
      for (const [pk, pv] of Object.entries(value)) {
        profiles[pk] = isRecord(pv) && isRecord(profiles[pk]) ? { ...(profiles[pk] as object), ...pv } : pv;
      }
      out.model_profiles = profiles as Record<string, ModelProfile>;
    } else if (key === "default_model_profile" && isRecord(baseVal) && isRecord(value)) {
      out.default_model_profile = { ...(baseVal as ModelProfile), ...(value as ModelProfile) };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Settings files, lowest precedence first. Both honour the env vars the
 *  launcher sets (PI_CODING_AGENT_DIR, XDG_CONFIG_HOME). The default agent dir
 *  is `${XDG_CONFIG_HOME:-~/.config}/pi-harness/agent` — the SAME location
 *  install.sh and the launcher use (PLAN.md §11 finding 9); hard-coding
 *  ~/.pi/agent would read a settings file the rest of the harness never writes.
 *  Exported for testing. */
export function settingsCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME ?? "";
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  const agentDir = env.PI_CODING_AGENT_DIR || join(configHome, "pi-harness", "agent");
  return [join(agentDir, "settings.json"), join(configHome, "pi-harness", "settings.json")];
}

/** Read + merge every candidate. Exported for testing. */
export function loadSettingsFrom(paths: string[]): HarnessSettings | null {
  let merged: HarnessSettings | null = null;
  for (const p of paths) {
    if (!existsSync(p)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(p, "utf-8"));
    } catch {
      // Loud, not silent: a malformed settings file used to be indistinguishable
      // from "your profile does not apply" (little-coder issue #130).
      console.error(`benchmark-profiles: ignoring malformed JSON in ${p}`);
      continue;
    }
    if (!isRecord(raw) || !isRecord(raw.harness)) continue;
    const block = raw.harness as HarnessSettings;
    merged = merged ? mergeProfileSettings(merged, block) : { ...block };
  }
  return merged;
}

function loadSettings(): void {
  if (loaded) return;
  loaded = true;
  settings = loadSettingsFrom(settingsCandidatePaths());
}

/** Normalize the separator between model-name segments so a profile key written
 *  with hyphens (`llamacpp/qwen3.6-35b`) matches a runtime model id using a colon
 *  (`llamacpp/qwen3.6:35b`) and vice-versa. Without this the prefix match silently
 *  fails and EVERY model falls back to default_model_profile (little-coder
 *  issue #8). Dots are preserved. Exported for testing. */
export function normKey(s: string): string {
  return s.replace(/:/g, "-");
}

/** Pure resolver: exact match → separator-insensitive prefix match →
 *  default_model_profile, then benchmark_overrides when `bench` is set.
 *  Exported for testing. */
export function resolveProfileFrom(
  s: HarnessSettings | null,
  providerSlashModel: string,
  bench?: string,
): ModelProfile {
  if (!s) return {};
  const profiles = s.model_profiles ?? {};
  const target = normKey(providerSlashModel);

  let base: ModelProfile | undefined = profiles[providerSlashModel];
  if (!base) {
    for (const [pattern, p] of Object.entries(profiles)) {
      if (target === normKey(pattern) || target.startsWith(normKey(pattern))) {
        base = p;
        break;
      }
    }
  }
  if (!base) base = s.default_model_profile ?? {};

  const { benchmark_overrides, ...basePlain } = { ...base };
  if (bench && benchmark_overrides && benchmark_overrides[bench]) {
    return { ...basePlain, ...benchmark_overrides[bench] };
  }
  return basePlain;
}

/** Last-resort context window when neither an explicit override nor the model's
 *  registered window is available. */
export const CONTEXT_FALLBACK = 32768;

/** Context budget follows the model's live registered window. Precedence: an
 *  explicit profile/benchmark context_limit wins, then the model's registered
 *  contextWindow, then CONTEXT_FALLBACK. A non-positive/non-finite window is
 *  treated as unknown and falls through. Exported for testing. */
export function resolveContextLimit(profileContextLimit?: number, modelWindow?: number): number {
  if (typeof profileContextLimit === "number" && profileContextLimit > 0) return profileContextLimit;
  if (typeof modelWindow === "number" && Number.isFinite(modelWindow) && modelWindow > 0) return modelWindow;
  return CONTEXT_FALLBACK;
}

function resolveProfile(providerSlashModel: string): ModelProfile {
  loadSettings();
  return resolveProfileFrom(settings, providerSlashModel, process.env.PI_HARNESS_BENCHMARK);
}

/** Providers whose servers accept a `temperature` field on chat-completions.
 *  Hosted reasoning models (OpenAI o-series, Copilot gpt-5.x) hard-reject it with
 *  a 400 (little-coder issue #33). Minimal list: llama.cpp-style local servers.
 *  Override via PI_HARNESS_TEMPERATURE_PROVIDERS=foo,bar. Exported for testing. */
const DEFAULT_TEMPERATURE_PROVIDERS = ["llamacpp", "ollama", "lmstudio", "strata"] as const;

export function providerAcceptsTemperature(provider: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const override = env.PI_HARNESS_TEMPERATURE_PROVIDERS;
  const list = override
    ? override.split(",").map((s) => s.trim()).filter(Boolean)
    : (DEFAULT_TEMPERATURE_PROVIDERS as readonly string[]);
  return list.includes(provider);
}

export default function (pi: ExtensionAPI) {
  let resolvedTemperature: number | undefined;
  let temperatureAccepted = false;

  pi.on("before_agent_start", async (event, ctx) => {
    const model = ctx.model;
    if (!model) return;
    const key = `${model.provider}/${model.id}`;
    const profile = resolveProfile(key);

    const opts: any = (event as any).systemPromptOptions ?? {};
    const existing = opts.harness ?? {};
    const resolved: Record<string, unknown> = {
      contextLimit: profile.context_limit,
      maxTokens: profile.max_tokens,
      thinkingBudget: profile.thinking_budget,
      maxRetries: profile.max_retries,
      temperature: profile.temperature,
      preferTextTools: profile.prefer_text_tools,
      benchmark: process.env.PI_HARNESS_BENCHMARK,
    };
    // Existing (set by other extensions earlier) wins, but undefined existing
    // values fall back to the resolved profile.
    opts.harness = { ...resolved, ...existing };
    for (const [k, v] of Object.entries(resolved)) {
      if (opts.harness[k] === undefined) opts.harness[k] = v;
    }

    // Context budget: fill ONLY when nothing set it yet. Precedence (PLAN.md
    // §11 finding 5): existing (set by another extension) → profile
    // context_limit → the model's registered window → CONTEXT_FALLBACK.
    // Unconditionally overwriting contradicted the documented "existing wins"
    // merge rule above.
    if (opts.harness.contextLimit === undefined) {
      const modelWindow = Number((model as any)?.contextWindow);
      opts.harness.contextLimit = resolveContextLimit(profile.context_limit, modelWindow);
    }

    resolvedTemperature = opts.harness.temperature;
    temperatureAccepted = providerAcceptsTemperature(model.provider);
  });

  // Inject the profile's temperature onto the outgoing provider payload. pi's
  // runner passes payload by reference but only adopts RETURNED values, so we
  // build a new payload object rather than mutating in place. Skipped for
  // providers whose servers reject `temperature`.
  pi.on("before_provider_request", async (event) => {
    if (!temperatureAccepted) return;
    if (resolvedTemperature === undefined) return;
    const payload: any = (event as any).payload;
    if (!payload || typeof payload !== "object") return;
    return { ...payload, temperature: resolvedTemperature };
  });
}
