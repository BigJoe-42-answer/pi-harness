// Unit tests for benchmark-profiles' pure resolver, including the §5.3
// settings-merge-order regression (user settings merge field-by-field over the
// baseline so raising one field cannot drop the others). Run: npm test (vitest)
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  mergeProfileSettings,
  normKey,
  resolveProfileFrom,
  resolveContextLimit,
  providerAcceptsTemperature,
  loadSettingsFrom,
  settingsCandidatePaths,
  CONTEXT_FALLBACK,
} from "../extensions/benchmark-profiles/index.ts";

// ── merge order (§5.3 regression) ─────────────────────────────────────────
test("merge: user raising one profile field keeps the baseline's others", () => {
  const baseline = {
    model_profiles: {
      "strata/qwen": { temperature: 0.3, max_tokens: 16384, thinking_budget: 4096 },
    },
  };
  const overlay = {
    model_profiles: {
      "strata/qwen": { thinking_budget: 8192 }, // user raises ONLY this
    },
  };
  const merged = mergeProfileSettings(baseline, overlay);
  const p = merged.model_profiles!["strata/qwen"];
  assert.equal(p.thinking_budget, 8192); // overlay wins
  assert.equal(p.temperature, 0.3); // baseline survives
  assert.equal(p.max_tokens, 16384); // baseline survives
});
test("merge: overlay profile not in baseline is added whole", () => {
  const merged = mergeProfileSettings(
    { model_profiles: { a: { temperature: 0.1 } } },
    { model_profiles: { b: { temperature: 0.9 } } },
  );
  assert.equal(merged.model_profiles!.a.temperature, 0.1);
  assert.equal(merged.model_profiles!.b.temperature, 0.9);
});
test("merge: default_model_profile merges field-wise", () => {
  const merged = mergeProfileSettings(
    { default_model_profile: { temperature: 0.2, max_tokens: 100 } },
    { default_model_profile: { temperature: 0.7 } },
  );
  assert.equal(merged.default_model_profile!.temperature, 0.7);
  assert.equal(merged.default_model_profile!.max_tokens, 100);
});
test("merge: unknown top-level keys pass through (newer schema not dropped)", () => {
  const merged = mergeProfileSettings({ future_key: { x: 1 } }, { other: 2 });
  assert.deepEqual((merged as any).future_key, { x: 1 });
  assert.equal((merged as any).other, 2);
});

// ── normKey ───────────────────────────────────────────────────────────────
test("normKey: colon becomes hyphen, dots preserved", () => {
  assert.equal(normKey("llamacpp/qwen3.6:35b"), "llamacpp/qwen3.6-35b");
  assert.equal(normKey("llamacpp/qwen3.6-35b"), "llamacpp/qwen3.6-35b");
});

// ── resolveProfileFrom ────────────────────────────────────────────────────
const S = {
  default_model_profile: { temperature: 0.5 },
  model_profiles: {
    "strata/qwen4-35b": { temperature: 0.3, thinking_budget: 4096 },
    "llamacpp/llama3": {
      temperature: 0.1,
      benchmark_overrides: { gaia: { temperature: 0.0, context_limit: 8192 } },
    },
  },
};
test("resolve: exact match wins", () => {
  const p = resolveProfileFrom(S, "strata/qwen4-35b");
  assert.equal(p.temperature, 0.3);
});
test("resolve: prefix match is separator-insensitive", () => {
  // runtime id uses a colon; the profile key uses a hyphen
  const p = resolveProfileFrom(S, "strata/qwen4-35b:q6");
  assert.equal(p.temperature, 0.3);
});
test("resolve: unknown model falls back to default_model_profile", () => {
  const p = resolveProfileFrom(S, "openai/gpt-9");
  assert.equal(p.temperature, 0.5);
});
test("resolve: benchmark_overrides apply when bench set", () => {
  const p = resolveProfileFrom(S, "llamacpp/llama3", "gaia");
  assert.equal(p.temperature, 0.0);
  assert.equal(p.context_limit, 8192);
});
test("resolve: benchmark_overrides ignored when bench unset", () => {
  const p = resolveProfileFrom(S, "llamacpp/llama3");
  assert.equal(p.temperature, 0.1);
  assert.equal(p.context_limit, undefined);
});
test("resolve: null settings yields empty profile", () => {
  assert.deepEqual(resolveProfileFrom(null, "x/y"), {});
});

// ── resolveContextLimit ───────────────────────────────────────────────────
test("context limit: explicit profile override wins", () => {
  assert.equal(resolveContextLimit(4096, 262144), 4096);
});
test("context limit: falls back to the model's registered window", () => {
  assert.equal(resolveContextLimit(undefined, 262144), 262144);
});
test("context limit: non-positive/non-finite window is unknown → CONTEXT_FALLBACK", () => {
  assert.equal(resolveContextLimit(undefined, 0), CONTEXT_FALLBACK);
  assert.equal(resolveContextLimit(undefined, NaN), CONTEXT_FALLBACK);
  assert.equal(resolveContextLimit(undefined, undefined), CONTEXT_FALLBACK);
});

// ── providerAcceptsTemperature ────────────────────────────────────────────
test("temperature: local providers accept it by default", () => {
  assert.ok(providerAcceptsTemperature("llamacpp", {}));
  assert.ok(providerAcceptsTemperature("ollama", {}));
  assert.ok(providerAcceptsTemperature("strata", {}));
});
test("temperature: hosted reasoning providers reject it by default", () => {
  assert.equal(providerAcceptsTemperature("openai", {}), false);
  assert.equal(providerAcceptsTemperature("copilot", {}), false);
});
test("temperature: env override adds a provider", () => {
  assert.ok(providerAcceptsTemperature("mylocal", { PI_HARNESS_TEMPERATURE_PROVIDERS: "mylocal,other" }));
});

// ── loadSettingsFrom (multi-file merge + malformed handling) ──────────────
test("loadSettingsFrom: later file overrides earlier, field-wise", () => {
  const dir = mkdtempSync(join(tmpdir(), "ph-profiles-"));
  const a = join(dir, "a.json");
  const b = join(dir, "b.json");
  writeFileSync(a, JSON.stringify({ harness: { model_profiles: { "x/y": { temperature: 0.1, max_tokens: 50 } } } }));
  writeFileSync(b, JSON.stringify({ harness: { model_profiles: { "x/y": { temperature: 0.9 } } } }));
  const merged = loadSettingsFrom([a, b])!;
  const p = merged.model_profiles!["x/y"]; // model_profiles exists — we just wrote it
  assert.equal(p.temperature, 0.9); // overlay wins
  assert.equal(p.max_tokens, 50); // baseline survives
});
test("loadSettingsFrom: malformed JSON is skipped, valid file still loads", () => {
  const dir = mkdtempSync(join(tmpdir(), "ph-profiles-"));
  const bad = join(dir, "bad.json");
  const good = join(dir, "good.json");
  writeFileSync(bad, "{ not json");
  writeFileSync(good, JSON.stringify({ harness: { default_model_profile: { temperature: 0.4 } } }));
  const merged = loadSettingsFrom([bad, good])!;
  assert.equal(merged.default_model_profile!.temperature, 0.4);
});
test("loadSettingsFrom: missing files are ignored", () => {
  const merged = loadSettingsFrom(["/nonexistent/x.json", "/nonexistent/y.json"]);
  assert.equal(merged, null);
});
test("settingsCandidatePaths honours PI_CODING_AGENT_DIR and XDG_CONFIG_HOME", () => {
  const paths = settingsCandidatePaths({
    HOME: "/home/u",
    PI_CODING_AGENT_DIR: "/custom/agent",
    XDG_CONFIG_HOME: "/custom/cfg",
  } as NodeJS.ProcessEnv);
  assert.equal(paths[0], join("/custom/agent", "settings.json"));
  assert.equal(paths[1], join("/custom/cfg", "pi-harness", "settings.json"));
});
// WP-4 / finding 9: with NO env vars, the default agent dir must be the same
// location install.sh + the launcher use — not ~/.pi/agent.
test("settingsCandidatePaths: default agent dir is the harness agent dir (finding 9)", () => {
  const paths = settingsCandidatePaths({ HOME: "/home/u" } as NodeJS.ProcessEnv);
  assert.equal(paths[0], join("/home/u", ".config", "pi-harness", "agent", "settings.json"));
  assert.equal(paths[1], join("/home/u", ".config", "pi-harness", "settings.json"));
});

// ── WP-4 / finding 5: contextLimit precedence in the before_agent_start hook ──
// Precedence: existing (another extension) → profile context_limit → the model's
// registered window → CONTEXT_FALLBACK. The hook must FILL, never overwrite.
import profilesExtension from "../extensions/benchmark-profiles/index.ts";

test("hook: contextLimit — existing wins, undefined fills from profile, then model window", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ph-wp4-"));
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ harness: { model_profiles: { "testprov/m1": { context_limit: 12345 } } } }),
  );
  const prev = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    let handler: ((event: any, ctx: any) => Promise<void>) | undefined;
    profilesExtension({ on: (evt: string, h: any) => {
      if (evt === "before_agent_start") handler = h;
    } } as any);
    if (!handler) throw new Error("benchmark-profiles did not register before_agent_start");

    // (a) existing contextLimit (set by another extension) survives.
    const ev1: any = { systemPromptOptions: { harness: { contextLimit: 777 } } };
    await handler(ev1, { model: { provider: "testprov", id: "m1", contextWindow: 999 } });
    assert.equal(ev1.systemPromptOptions.harness.contextLimit, 777);

    // (b) undefined → the profile's context_limit fills it.
    const ev2: any = { systemPromptOptions: {} };
    await handler(ev2, { model: { provider: "testprov", id: "m1", contextWindow: 999 } });
    assert.equal(ev2.systemPromptOptions.harness.contextLimit, 12345);

    // (c) undefined + no profile limit → the model's registered window.
    const ev3: any = { systemPromptOptions: {} };
    await handler(ev3, { model: { provider: "other", id: "m2", contextWindow: 555 } });
    assert.equal(ev3.systemPromptOptions.harness.contextLimit, 555);

    // (d) undefined + no profile limit + no window → CONTEXT_FALLBACK.
    const ev4: any = { systemPromptOptions: {} };
    await handler(ev4, { model: { provider: "other", id: "m3" } });
    assert.equal(ev4.systemPromptOptions.harness.contextLimit, CONTEXT_FALLBACK);
  } finally {
    if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prev;
  }
});

// ── profile split: the shipped settings.json.example (local vs frontier) ───
// Pins the Phase-2 profile split AND the issue-#8 prefix-match lesson against
// the real config keys: "strata/" (a PREFIX, not a glob) must match every
// strata model; frontier keys must NOT carry a temperature.
const EXAMPLE_SETTINGS = join(import.meta.dirname, "../settings/settings.json.example");
test("profile split: strata (local) resolves the temperature lever", () => {
  const s = loadSettingsFrom([EXAMPLE_SETTINGS])!;
  const p = resolveProfileFrom(s, "strata/qwen4-35b-a3b-ud-q6_k_xl");
  assert.equal(p.temperature, 0.2);
});
test("profile split: strata/ prefix matches every strata model (issue #8)", () => {
  const s = loadSettingsFrom([EXAMPLE_SETTINGS])!;
  assert.equal(resolveProfileFrom(s, "strata/anything:q8").temperature, 0.2);
  assert.equal(resolveProfileFrom(s, "strata/").temperature, 0.2);
});
test("profile split: frontier providers do NOT set temperature", () => {
  const s = loadSettingsFrom([EXAMPLE_SETTINGS])!;
  assert.equal(resolveProfileFrom(s, "anthropic/claude-x").temperature, undefined);
  assert.equal(resolveProfileFrom(s, "openai/gpt-x").temperature, undefined);
});
test("profile split: unknown provider falls back to the empty default_model_profile", () => {
  const s = loadSettingsFrom([EXAMPLE_SETTINGS])!;
  assert.deepEqual(resolveProfileFrom(s, "copilot/gpt-5"), {});
});
